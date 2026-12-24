import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import * as holds from '@/app/api/public/stock-holds/route'
import * as levels from '@/app/api/public/stock-levels/route'
import * as applyRoute from '@/app/api/inventory/apply/route'
import * as productRoute from '@/app/api/products/[id]/route'
import { codesInText } from '@/lib/mcp/identify'
import type { Principal } from '@/lib/mcp/oauth'
import { SCOPES } from '@/lib/mcp/scopes'
import { isValidBarcode } from '@/lib/product-codes'
import { call, createProduct, principalFor, prisma, resetDatabase } from './helpers'

const session = vi.hoisted(() => ({ user: null as null | { id: string; role: string } }))
vi.mock('next-auth/next', () => ({ getServerSession: async () => (session.user ? { user: session.user } : null) }))

const BARCODE = '4006381333931'
type P = Awaited<ReturnType<typeof createProduct>>
let admin: Principal
let fridge: P
let oven: P
beforeEach(async () => {
  await resetDatabase()
  admin = { ...(await principalFor()), clientId: 'https://chatgpt.com/oauth/client.json', clientName: 'ChatGPT' }
  session.user = { id: admin.user.id, role: 'ADMIN' }
  fridge = await createProduct({ name: 'Samsung Réfrigérateur 384L', sku: 'RT38K5400S8', brand: 'Samsung', quantity: 5, warehouseQuantity: 4 })
  oven = await createProduct({ name: 'Itimat Four 45L', sku: 'IT-45', brand: 'Itimat', quantity: 8, warehouseQuantity: 0 })
})

type Change = { action: 'SET' | 'ADD' | 'REMOVE'; quantity: number }
const set = (quantity: number): Change => ({ action: 'SET', quantity })
const add = (quantity: number): Change => ({ action: 'ADD', quantity })
const remove = (quantity: number): Change => ({ action: 'REMOVE', quantity })
const item = (p: { id: string }, x: object, userWords = 'كلام المستخدم') => ({ productId: p.id, userWords, ...x })
const preview = (items: object[], over: object = {}) => call(admin, 'preview_inventory', { items, ...over })
const confirm = (previewId: string, acknowledgeWarnings = false) => call(admin, 'confirm_inventory', { previewId, acknowledgeWarnings })
const stock = async (p: { id: string }) => {
  const x = await prisma.product.findUniqueOrThrow({ where: { id: p.id } })
  return [x.quantity, x.warehouseQuantity]
}
const hold = (ref: string, sku: string, quantity: number) => {
  vi.stubEnv('STOCK_SHARE_KEY', 'k')
  return (holds.POST as (r: NextRequest) => Promise<Response>)(new NextRequest('http://localhost:3000/api/x', { method: 'POST', headers: { authorization: 'Bearer k' }, body: JSON.stringify({ ref, sku, quantity }) }))
}

describe('physical inventory', () => {
  it('"بقات وحدة فالمخزن": sets the warehouse only, and says what is not modified', async () => {
    const p = await preview([item(fridge, { entrepot: set(1) }, 'بقات وحدة فالمخزن')])
    expect(p.items[0]).toMatchObject({ changes: [{ location: 'Entrepôt', previousQuantity: 4, newQuantity: 1, difference: -3 }], notModified: [{ location: 'Magasins', quantity: 5 }] })
    expect(await stock(fridge)).toEqual([5, 4])
    expect(await confirm(p.previewId)).toMatchObject({ status: 'CONFIRMED', items: [{ stockNow: { Magasins: 5, Entrepôt: 1 } }] })
    expect(await stock(fridge)).toEqual([5, 1])
    expect(await prisma.stockMovement.findMany()).toMatchObject([
      { type: 'ADJUSTMENT', location: 'WAREHOUSE', previousQuantity: 4, newQuantity: 1, source: 'ChatGPT', userId: admin.user.id, reason: 'Inventaire : بقات وحدة فالمخزن', date: expect.any(Date) },
    ])
    expect((await call(admin, 'get_stock_movements', { productId: fridge.id })).movements[0]).toMatchObject({ source: 'ChatGPT', user: admin.user.name, previousQuantity: 4, newQuantity: 1 })
  })

  it('"كاينين 3 فالمحل و 2 فالمخزن": both locations with one confirmation, applied once', async () => {
    const p = await preview([item(fridge, { magasins: set(3), entrepot: set(2) })])
    const done = await Promise.all([1, 2, 3].map(() => confirm(p.previewId)))
    expect(done.filter((d) => !d.alreadyProcessed)).toHaveLength(1)
    expect(await stock(fridge)).toEqual([3, 2])
    expect(await prisma.stockMovement.count()).toBe(2)
  })

  it('adds and removes, several products in one session', async () => {
    const p = await preview([item(fridge, { magasins: remove(1), entrepot: add(2) }), item(oven, { magasins: add(3) })])
    await confirm(p.previewId)
    expect([await stock(fridge), await stock(oven)]).toEqual([[4, 6], [11, 0]])
    const moves = await prisma.stockMovement.findMany()
    expect(moves.map((m) => [m.type, m.quantity, m.previousQuantity, m.newQuantity]).sort()).toEqual([['IN', 2, 4, 6], ['IN', 3, 8, 11], ['OUT', 1, 5, 4]])
    expect(new Set(moves.map((m) => m.reference)).size).toBe(1)
    // A correction is neither a sale nor an ElectroDarna order.
    expect((await call(admin, 'get_best_selling_products')).products).toEqual([])
  })

  it('grows photo after photo, and replaces a line only when asked', async () => {
    const first = await preview([item(fridge, { entrepot: set(1) })])
    const second = await preview([item(oven, { magasins: set(6) }), item(fridge, { magasins: set(2) })], { addToPreviewId: first.previewId })
    expect(second.productCount).toBe(2)
    expect((await confirm(first.previewId)).failed).toBe('PREVIEW_CANCELLED')
    expect((await preview([item(oven, { magasins: set(7) })], { addToPreviewId: second.previewId })).failed).toBe('ALREADY_IN_SESSION')
    const third = await preview([item(oven, { magasins: set(7), replace: true })], { addToPreviewId: second.previewId })
    expect((await call(admin, 'get_pending_inventories')).inventories).toMatchObject([{ previewId: third.previewId, approved: false }])
    await confirm(third.previewId)
    expect([await stock(fridge), await stock(oven)]).toEqual([[2, 1], [7, 0]])
    expect((await preview([item(oven, { magasins: set(1) })], { addToPreviewId: third.previewId })).failed).toBe('SESSION_CLOSED')
    expect((await call(await principalFor(), 'preview_inventory', { items: [item(oven, { magasins: set(1) })], addToPreviewId: third.previewId })).failed).toBe('PREVIEW_NOT_FOUND')
  })

  it('refuses what is missing, impossible or meaningless', async () => {
    expect((await preview([item(fridge, {})])).failed).toBe('LOCATION_MISSING')
    expect((await preview([item(fridge, { entrepot: remove(5) })])).failed).toBe('INSUFFICIENT_STOCK')
    expect((await preview([item(fridge, { entrepot: set(-1) })])).failed).toBe('INVALID_INPUT')
    expect((await preview([item(fridge, { entrepot: add(0) })])).failed).toBe('INVALID_INPUT')
    expect((await preview([item(fridge, { entrepot: set(1) }), item(fridge, { magasins: set(1) })])).failed).toBe('INVALID_INPUT')
    expect((await preview([item({ id: 'f'.repeat(24) }, { entrepot: set(1) })])).failed).toBe('PRODUCT_NOT_FOUND')
    expect(await preview([item(fridge, { magasins: set(5) })])).toMatchObject({ failed: 'NOTHING_TO_CHANGE', alreadyCorrect: [{ location: 'Magasins', quantity: 5 }] })
    const reader = await principalFor('ADMIN', SCOPES.filter((s) => s !== 'stock:write'))
    expect((await call(reader, 'preview_inventory', { items: [item(fridge, { entrepot: set(1) })] })).failed).toBe('FORBIDDEN')
    expect(await prisma.stockMovement.count()).toBe(0)
  })

  it('applies all lines or none', async () => {
    const p = await preview([item(oven, { magasins: add(1) }), item(fridge, { magasins: set(3) }), item(await createProduct({ name: 'TV', quantity: 2 }), { magasins: set(9) })])
    await hold('ed-sale-1', 'RT38K5400S8', 1)
    expect(await confirm(p.previewId)).toMatchObject({ failed: 'STALE_PREVIEW', outdated: [{ location: 'Magasins', quantityAtPreview: 5, quantityNow: 4 }] })
    expect([await stock(oven), await stock(fridge)]).toEqual([[8, 0], [4, 4]])
  })

  it('an order in the meantime does not block an addition, and is not lost', async () => {
    const p = await preview([item(fridge, { magasins: add(2) })])
    await hold('ed-sale-1', 'RT38K5400S8', 1)
    expect((await confirm(p.previewId)).items[0].changes[0]).toMatchObject({ previousQuantity: 4, newQuantity: 6 })
    expect(await stock(fridge)).toEqual([6, 4])
  })

  it('stops the same addition sent twice', async () => {
    const [a, b] = [await preview([item(fridge, { magasins: add(2) })]), await preview([item(fridge, { magasins: add(2) })])]
    const both = await Promise.all([a, b].map((p) => confirm(p.previewId)))
    expect(both.map((r) => r.status ?? r.failed).sort()).toEqual(['CONFIRMED', 'DUPLICATE_TRANSACTION'])
    const again = await preview([item(fridge, { magasins: add(2) })])
    expect(again.warnings[0].code).toBe('POSSIBLE_DUPLICATE_CHANGE')
    expect((await confirm(again.previewId)).failed).toBe('WARNINGS_NOT_ACKNOWLEDGED')
    expect((await confirm(again.previewId, true)).status).toBe('CONFIRMED')
    expect(await stock(fridge)).toEqual([9, 4])
  })

  it('saves the model and barcode of a confirmed label, unless another product has them', async () => {
    await prisma.product.update({ where: { id: fridge.id }, data: { barcode: BARCODE } })
    expect((await preview([item(oven, { barcode: BARCODE })])).failed).toBe('CODE_ALREADY_USED')
    expect((await preview([item(oven, { barcode: '4006381333932' })])).failed).toBe('INVALID_BARCODE')
    const p = await preview([item(oven, { magasins: set(6), model: 'FE-45X2' })])
    expect(p.items[0].model).toEqual({ previous: null, new: 'FE-45X2' })
    await confirm(p.previewId)
    expect(await call(admin, 'identify_product', { labelText: 'MODEL: FE-45X2 220-240V~ 50/60Hz 1500W S/N 99X12' })).toMatchObject({ status: 'IDENTIFIED', product: { productId: oven.id, matchedOn: 'model' } })
  })
})

describe('identifying a label', () => {
  const identify = (x: object) => call(admin, 'identify_product', x)
  const label = 'SAMSUNG Refrigerator MODEL RT38K5400S8 220-240V~ 50Hz R600a 58g Net 384L S/N 0B2X4PAK300123'

  it('finds the exact model among the rest of the label', async () => {
    expect(await identify({ labelText: label })).toMatchObject({ status: 'IDENTIFIED', product: { productId: fridge.id, matchedOn: 'sku' } })
    expect(await identify({ model: 'rt38k 5400 s8', brand: 'سامسونغ', capacity: '384 لتر' })).toMatchObject({ status: 'IDENTIFIED' })
    expect(codesInText('220-240V~ 50/60Hz 1.5kW 45L 58g 2024')).toEqual([])
  })

  it('never decides on a variant, a lookalike or a description', async () => {
    for (const x of [{ model: 'RT38K5400S8/MA' }, { model: 'RT38K5400SB' }, { model: 'RT38K54' }, { brand: 'Samsung', category: 'ثلاجة' }]) {
      expect(await identify(x)).toMatchObject({ status: 'NEEDS_CHOICE', candidates: [{ productId: fridge.id }] })
    }
    expect((await identify({ model: 'RB34T600ESA' })).status).toBe('NOT_FOUND')
    expect((await identify({ brand: 'LG', category: 'réfrigérateur', capacity: '384L' })).status).toBe('NOT_FOUND')
  })

  it('asks when several products match or when the label contradicts the product', async () => {
    const twin = await createProduct({ name: 'Samsung Réfrigérateur 384L inox', sku: 'FR-2', brand: 'Samsung' })
    await prisma.product.update({ where: { id: twin.id }, data: { model: 'RT38K5400S8' } })
    expect((await identify({ model: 'RT38K5400S8' })).candidates).toHaveLength(2)
    expect(await identify({ model: 'IT-45', capacity: '60L' })).toMatchObject({ status: 'NEEDS_CHOICE', candidates: [{ doesNotMatch: ['capacity'] }] })
    expect((await call(admin, 'get_product_stock', { query: 'RT38K5400S8' })).failed).toBe('AMBIGUOUS_PRODUCT')
  })

  it('reads barcodes and detects a misread digit', async () => {
    await prisma.product.update({ where: { id: fridge.id }, data: { barcode: BARCODE } })
    expect([isValidBarcode(BARCODE), isValidBarcode('4006381333932'), isValidBarcode('96385074'), isValidBarcode('123')]).toEqual([true, false, true, false])
    for (const x of [{ barcode: BARCODE }, { labelText: 'EAN 4 006381 333931' }]) expect(await identify(x)).toMatchObject({ status: 'IDENTIFIED', product: { matchedOn: 'barcode' } })
    expect(await identify({ barcode: '4006381333932' })).toMatchObject({ status: 'NOT_FOUND', misreadBarcode: '4006381333932' })
    expect((await call(admin, 'search_products', { query: BARCODE })).products[0]).toMatchObject({ sku: 'RT38K5400S8', exactMatch: true })
  })
})

describe('Electro Darna', () => {
  it('orders keep working during an inventory, none is lost or counted twice', async () => {
    const p = await preview([item(fridge, { entrepot: add(5) }), item(oven, { magasins: add(1) })])
    const answers = await Promise.all([confirm(p.previewId), ...Array.from({ length: 6 }, (_, i) => hold(`ed-sale-${i}`, 'RT38K5400S8', 1)), hold('ed-sale-0', 'RT38K5400S8', 1)])
    expect(answers[0].status).toBe('CONFIRMED')
    expect(answers.slice(1).map((r) => r.status)).toEqual(Array(7).fill(200))
    // 5 + 4 + 5 received - 6 ordered; the stores are used first.
    const [store, warehouse] = await stock(fridge)
    expect(store + warehouse).toBe(8)
    expect((await (await hold('ed-sale-0', 'RT38K5400S8', 0)).json()).quantity).toBe(9)
    expect(await prisma.stockMovement.count({ where: { source: 'Electro Darna' } })).toBe(7)
    const res = await (levels.POST as (r: NextRequest) => Promise<Response>)(new NextRequest('http://localhost:3000/api/x', { method: 'POST', headers: { authorization: 'Bearer k' }, body: JSON.stringify({ skus: ['RT38K5400S8'] }) }))
    expect((await res.json()).items).toEqual([{ sku: 'RT38K5400S8', quantity: 9 }])
  })
})

describe('app pages', () => {
  it('record the source and both quantities, and keep model and barcode', async () => {
    await (applyRoute.POST as (r: NextRequest) => Promise<Response>)(new NextRequest('http://localhost:3000/api/x', { method: 'POST', body: JSON.stringify({ location: 'WAREHOUSE', counts: { [fridge.id]: 2 } }) }))
    expect(await prisma.stockMovement.findFirst()).toMatchObject({ source: 'App', previousQuantity: 4, newQuantity: 2, reference: expect.stringMatching(/^inventory:/) })
    const put = (body: object) => (productRoute.PUT as (r: NextRequest, c: object) => Promise<Response>)(new NextRequest('http://localhost:3000/api/x', { method: 'PUT', body: JSON.stringify({ name: 'Frigo', sku: 'RT38K5400S8', basePrice: 100, ...body }) }), { params: Promise.resolve({ id: fridge.id }) })
    expect((await put({ model: 'M-1234', barcode: '' })).status).toBe(200)
    expect((await put({})).status).toBe(200)
    expect(await prisma.product.findUnique({ where: { id: fridge.id } })).toMatchObject({ model: 'M-1234', barcode: null, quantity: 5, warehouseQuantity: 2 })
  })
})
