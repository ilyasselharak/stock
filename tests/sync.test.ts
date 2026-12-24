import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Principal } from '@/lib/mcp/oauth'
import { acceptExternalTotal, listSyncConflicts, syncStockFromExternal } from '@/lib/stock-sync'
import { call, createProduct, principalFor, prisma, resetDatabase } from './helpers'

let admin: Principal
let external: Record<string, number>
let during: null | (() => Promise<unknown>)
let product: Awaited<ReturnType<typeof createProduct>>

beforeEach(async () => {
  await resetDatabase()
  admin = await principalFor()
  product = await createProduct({ name: 'Daiko 105L', sku: 'DK-105', basePrice: 1400, quantity: 2, warehouseQuantity: 3 })
  external = { 'DK-105': 5 }
  during = null
  vi.stubEnv('STOCK_API_URL', 'http://external.test')
  vi.stubEnv('STOCK_API_KEY', 'test')
  vi.stubGlobal('fetch', async (url: string) => {
    await during?.()
    const sku = decodeURIComponent(String(url).split('/').pop()!)
    return sku in external ? Response.json({ quantity: external[sku] }) : new Response('', { status: 404 })
  })
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const sync = () => syncStockFromExternal(admin.user.id)
const total = async () => {
  const p = await prisma.product.findUniqueOrThrow({ where: { id: product.id } })
  return p.quantity + p.warehouseQuantity
}
async function receive(invoiceNumber = 'F1') {
  const p = await call(admin, 'preview_purchase_invoice', {
    supplierName: 'Atlas', invoiceNumber, invoiceDate: '2026-12-01', destination: 'WAREHOUSE', tvaRate: 0, totalTTC: 13500,
    lines: [{ description: 'Daiko 105L', reference: 'DK-105', quantity: 10, unitPrice: 1350 }],
  })
  return call(admin, 'confirm_purchase_invoice', { previewId: p.previewId, acknowledgeWarnings: true })
}

describe('external synchronization', () => {
  it('never overwrites a count made with the assistant or in the app', async () => {
    const p = await call(admin, 'preview_inventory', { items: [{ productId: product.id, entrepot: { action: 'SET', quantity: 1 }, userWords: 'بقات وحدة فالمخزن' }] })
    expect((await call(admin, 'confirm_inventory', { previewId: p.previewId })).status).toBe('CONFIRMED')
    const counted = await total()
    expect(await sync()).toMatchObject({ updated: 0, held: 1 })
    expect(await total()).toBe(counted)
    expect(await listSyncConflicts()).toMatchObject([{ localQuantity: counted, externalQuantity: external['DK-105'] }])
    external['DK-105'] = counted
    expect(await sync()).toMatchObject({ updated: 0, held: 0 })
    external['DK-105'] = counted + 2
    expect(await sync()).toMatchObject({ updated: 1 })
    expect(await prisma.stockMovement.findFirst({ where: { source: 'Synchro' } })).toMatchObject({ location: 'WAREHOUSE', previousQuantity: 1, newQuantity: 3 })
  })

  it('still updates products without invoices', async () => {
    external['DK-105'] = 4
    expect(await sync()).toMatchObject({ checked: 1, updated: 1, held: 0 })
    expect(await prisma.product.findUnique({ where: { id: product.id } })).toMatchObject({ quantity: 2, warehouseQuantity: 2 })
  })

  it('never overwrites an invoice, says so, and resumes once both agree', async () => {
    await receive()
    for (let i = 0; i < 2; i++) expect(await sync()).toMatchObject({ updated: 0, held: 1 })
    expect(await total()).toBe(15)
    expect(await listSyncConflicts()).toMatchObject([{ localQuantity: 15, externalQuantity: 5 }])
    expect(await prisma.mcpAuditLog.count({ where: { action: 'stock_sync_held' } })).toBe(1)

    external['DK-105'] = 15
    expect(await sync()).toMatchObject({ updated: 0, held: 0 })
    expect(await listSyncConflicts()).toEqual([])
    external['DK-105'] = 12
    expect(await sync()).toMatchObject({ updated: 1 })
    expect(await total()).toBe(12)
    await receive('F2')
    expect(await sync()).toMatchObject({ held: 1 })
    expect(await total()).toBe(22)
  })

  it('protects a reversal too', async () => {
    const { invoiceId } = await receive()
    external['DK-105'] = 15
    await sync()
    const { previewId } = await call(admin, 'preview_invoice_reversal', { invoiceId, reason: 'erreur' })
    await call(admin, 'confirm_invoice_reversal', { previewId })
    expect(await sync()).toMatchObject({ held: 1 })
    expect(await total()).toBe(5)
  })

  it('takes the external total only when an admin accepts the figures shown', async () => {
    await receive()
    external['DK-105'] = 14
    await sync()
    const accept = (localQuantity: number) => acceptExternalTotal({ productId: product.id, externalQuantity: 14, localQuantity }, admin.user.id)
    await expect(accept(99)).rejects.toThrow('changed')
    await accept(15)
    expect(await total()).toBe(14)
    expect(await sync()).toMatchObject({ held: 0, updated: 0 })
    expect(await prisma.mcpAuditLog.findFirst({ where: { action: 'accept_external_stock' } })).toMatchObject({ details: { before: 15, after: 14 } })
  })

  it('keeps what happened while the external system was answering', async () => {
    external['DK-105'] = 4
    let done = false
    during = async () => {
      if (!done) await receive()
      done = true
    }
    expect(await sync()).toMatchObject({ updated: 0, changedMeanwhile: 1 })
    expect(await total()).toBe(15)
  })
})
