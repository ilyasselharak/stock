import { beforeEach, describe, expect, it } from 'vitest'
import type { Principal } from '@/lib/mcp/oauth'
import { SCOPES } from '@/lib/mcp/scopes'
import { call, createProduct, principalFor, prisma, resetDatabase } from './helpers'

const BARCODE = '4006381333931'
let admin: Principal
let fridge: Awaited<ReturnType<typeof createProduct>>
beforeEach(async () => {
  await resetDatabase()
  admin = { ...(await principalFor()), clientId: 'https://chatgpt.com/oauth/client.json' }
  fridge = await createProduct({ name: 'Samsung Réfrigérateur 384L', sku: 'RT38K5400S8', brand: 'Samsung', basePrice: 4000, quantity: 5 })
})
const create = (x: object = {}) => call(admin, 'preview_product', { name: 'Bosch Lave-vaisselle 12 couverts', brand: 'Bosch', model: 'SMS25AW00', purchasePrice: 3200, ...x })
const edit = (x: object) => call(admin, 'preview_product_edit', { productId: fridge.id, ...x })
const confirm = (tool: string, previewId: string, acknowledgeWarnings = false) => call(admin, tool, { previewId, acknowledgeWarnings })
const current = () => prisma.product.findUniqueOrThrow({ where: { id: fridge.id } })

describe('new product', () => {
  it('is created once, after confirmation, with its stock in the history', async () => {
    const p = await create({ magasins: 2, entrepot: 1, barcode: BARCODE })
    expect(p).toMatchObject({ product: { sku: 'SMS25AW00', purchasePrice: 3200 }, initialStock: { Magasins: 2, Entrepôt: 1 }, warnings: [] })
    expect(await prisma.product.count()).toBe(1)
    const done = await Promise.all([1, 2, 3].map(() => confirm('confirm_product', p.previewId)))
    expect(done.filter((d) => !d.alreadyProcessed)).toHaveLength(1)
    expect(await prisma.product.findUnique({ where: { sku: 'SMS25AW00' } })).toMatchObject({ basePrice: 3200, quantity: 2, warehouseQuantity: 1, model: 'SMS25AW00', barcode: BARCODE })
    expect((await prisma.stockMovement.findMany()).map((m) => [m.location, m.previousQuantity, m.newQuantity, m.source])).toEqual([['STORE', 0, 2, 'ChatGPT'], ['WAREHOUSE', 0, 1, 'ChatGPT']])
    expect((await call(admin, 'identify_product', { model: 'SMS25AW00' })).status).toBe('IDENTIFIED')
  })

  it('refuses a code that exists, also when created twice at the same time', async () => {
    for (const x of [{ sku: 'rt38k-5400s8' }, { model: 'RT38K5400S8', sku: 'X-1' }]) expect((await create(x)).failed).toBe('DUPLICATE_PRODUCT')
    const both = [await create(), await create({ name: 'Bosch autre nom' })]
    const done = await Promise.all(both.map((p) => confirm('confirm_product', p.previewId, true)))
    expect(done.map((d) => d.status ?? d.failed).sort()).toEqual(['CONFIRMED', 'DUPLICATE_PRODUCT'])
    expect(await prisma.product.count()).toBe(2)
  })

  it('asks about similar products and never invents a missing value', async () => {
    const p = await create({ name: 'Samsung Réfrigérateur 384L', model: 'RT38K5400S8/MA' })
    expect(p.warnings[0]).toMatchObject({ code: 'SIMILAR_PRODUCT_EXISTS', products: [{ productId: fridge.id }] })
    expect((await confirm('confirm_product', p.previewId)).failed).toBe('WARNINGS_NOT_ACKNOWLEDGED')
    expect((await create({ model: undefined })).failed).toBe('REFERENCE_MISSING')
    expect((await create({ barcode: '4006381333932' })).failed).toBe('INVALID_BARCODE')
    expect((await create({ purchasePrice: undefined })).product.purchasePrice).toBeNull()
    expect((await create({ magasins: -1 })).failed).toBe('INVALID_INPUT')
  })
})

describe('product edit', () => {
  it('changes only the given fields, and never the stock', async () => {
    const p = await edit({ name: 'Samsung Réfrigérateur 384L inox', purchasePrice: 4200, barcode: BARCODE, brand: 'Samsung' })
    expect(p.changes).toEqual([
      { field: 'name', previous: 'Samsung Réfrigérateur 384L', new: 'Samsung Réfrigérateur 384L inox' },
      { field: 'barcode', previous: null, new: BARCODE },
      { field: 'purchasePrice', previous: 4000, new: 4200 },
    ])
    expect((await current()).basePrice).toBe(4000)
    expect((await confirm('confirm_product_edit', p.previewId)).status).toBe('CONFIRMED')
    expect(await current()).toMatchObject({ basePrice: 4200, barcode: BARCODE, sku: 'RT38K5400S8', brand: 'Samsung', quantity: 5 })
    await confirm('confirm_product_edit', (await edit({ barcode: null })).previewId)
    expect((await current()).barcode).toBeNull()
    expect(await prisma.stockMovement.count()).toBe(0)
  })

  it('refuses used codes, outdated previews and empty changes', async () => {
    const oven = await createProduct({ name: 'Itimat Four 45L', sku: 'IT-45' })
    expect((await edit({ model: 'IT-45' })).failed).toBe('DUPLICATE_PRODUCT')
    expect((await edit({ brand: 'Samsung' })).failed).toBe('NOTHING_TO_CHANGE')
    expect((await edit({ productId: 'f'.repeat(24), name: 'Autre' })).failed).toBe('PRODUCT_NOT_FOUND')
    const p = await edit({ purchasePrice: 4200 })
    await prisma.product.update({ where: { id: fridge.id }, data: { basePrice: 4100 } })
    expect((await confirm('confirm_product_edit', p.previewId)).failed).toBe('STALE_PREVIEW')
    const q = await edit({ model: 'NEW-MODEL' })
    await prisma.product.update({ where: { id: oven.id }, data: { model: 'NEW-MODEL' } })
    expect((await confirm('confirm_product_edit', q.previewId, true)).failed).toBe('DUPLICATE_PRODUCT')
    expect(await current()).toMatchObject({ basePrice: 4100, model: null })
  })

  it('warns that changing the reference affects ElectroDarna', async () => {
    const p = await edit({ sku: 'FR-384' })
    expect(p.warnings.map((w: { code: string }) => w.code)).toContain('REFERENCE_CHANGE')
    expect((await confirm('confirm_product_edit', p.previewId)).failed).toBe('WARNINGS_NOT_ACKNOWLEDGED')
    expect((await confirm('confirm_product_edit', p.previewId, true)).status).toBe('CONFIRMED')
  })
})

it('needs the right permissions', async () => {
  const without = (...no: string[]) => principalFor('ADMIN', SCOPES.filter((s) => !no.includes(s)))
  expect((await call(await without('products:write'), 'preview_product', { name: 'Test', sku: 'T-1' })).failed).toBe('FORBIDDEN')
  expect((await call(await without('stock:write'), 'preview_product', { name: 'Test', sku: 'T-1', magasins: 1 })).failed).toBe('FORBIDDEN')
  expect((await call(await without('costs:read'), 'preview_product_edit', { productId: fridge.id, purchasePrice: 1 })).failed).toBe('FORBIDDEN')
})
