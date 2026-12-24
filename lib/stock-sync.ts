import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { ApiError } from '@/lib/permissions'
import { audit } from '@/lib/mcp/audit'
import { runStockTransaction } from '@/lib/stock-service'
import { INVENTORY_REFERENCE, PURCHASE_REFERENCE } from '@/lib/stock-references'

const BATCH_SIZE = 5

// The only part that depends on the external system: returns the stock it reports for
// each SKU. SKUs that fail or are unknown are left out of the map, so their stock is
// kept as it is (never reset to 0).
// Adjust the URL, auth header and quantity field to match the external API. If it can
// return every product in one call (e.g. GET /stock -> [{ sku, qty }]), make a single
// request here instead of one per SKU.
async function fetchExternalStock(skus: string[]): Promise<Map<string, number>> {
  const baseUrl = process.env.STOCK_API_URL
  const apiKey = process.env.STOCK_API_KEY
  if (!baseUrl || !apiKey) throw new Error('STOCK_API_URL / STOCK_API_KEY are not configured')

  async function fetchOne(sku: string): Promise<number | null> {
    try {
      const res = await fetch(`${baseUrl}/products/${encodeURIComponent(sku)}`, {
        headers: { Authorization: `Bearer ${apiKey}` },
        cache: 'no-store',
      })
      if (!res.ok) return null
      const data = await res.json()
      const qty = Number(data.quantity) // field holding the stock in their response
      return Number.isFinite(qty) ? Math.max(0, Math.trunc(qty)) : null
    } catch {
      return null
    }
  }

  const stock = new Map<string, number>()
  // Small batches so the external API is not flooded.
  for (let i = 0; i < skus.length; i += BATCH_SIZE) {
    const batch = skus.slice(i, i + BATCH_SIZE)
    const results = await Promise.all(batch.map(fetchOne))
    batch.forEach((sku, j) => {
      if (results[j] !== null) stock.set(sku, results[j])
    })
  }
  return stock
}

const LOCAL_ONLY = { OR: [PURCHASE_REFERENCE, INVENTORY_REFERENCE].map((startsWith) => ({ reference: { startsWith } })) }

/** Invoices, counts and corrections the external system may not know yet. */
async function localChangesSince(tx: Prisma.TransactionClient, productId: string, since: Date | null | undefined) {
  return tx.stockMovement.count({
    where: { productId, ...LOCAL_ONLY, ...(since ? { date: { gt: since } } : {}) },
  })
}

type SyncedProduct = { id: string; sku: string; quantity: number; warehouseQuantity: number }
type Outcome = 'unchanged' | 'updated' | 'held' | 'retry'

async function writeTotal(tx: Prisma.TransactionClient, p: SyncedProduct, total: number, userId: string, reason: string) {
  const warehouse = Math.max(0, total - p.quantity)
  const store = total - warehouse
  await tx.product.update({ where: { id: p.id }, data: { quantity: store, warehouseQuantity: warehouse } })
  const parts = [
    { location: 'STORE' as const, prev: p.quantity, next: store },
    { location: 'WAREHOUSE' as const, prev: p.warehouseQuantity, next: warehouse },
  ].filter((x) => x.prev !== x.next)
  for (const x of parts) {
    await tx.stockMovement.create({
      data: {
        productId: p.id, quantity: x.next, type: 'ADJUSTMENT', location: x.location, userId,
        reason: `${reason} (${x.prev} → ${x.next})`, previousQuantity: x.prev, newQuantity: x.next, source: 'Synchro',
      },
    })
  }
}

async function syncProduct(seen: SyncedProduct, external: number, userId: string): Promise<Outcome> {
  return runStockTransaction(async (tx) => {
    const now = new Date()
    const [p, state] = await Promise.all([
      tx.product.findUnique({ where: { id: seen.id } }),
      tx.stockSyncState.findUnique({ where: { id: seen.id } }),
    ])
    // Sold, received or counted while the external system was answering: its figure is
    // already out of date. The next synchronization will compare again.
    if (!p || p.quantity !== seen.quantity || p.warehouseQuantity !== seen.warehouseQuantity) return 'retry'

    const local = p.quantity + p.warehouseQuantity
    const localChanges = await localChangesSince(tx, p.id, state?.reconciledAt)
    if (external === local) {
      if (localChanges || state?.conflict) {
        // The external system caught up. Writing the product makes a simultaneous invoice conflict.
        await tx.product.update({ where: { id: p.id }, data: { quantity: p.quantity } })
        const data = { conflict: false, externalQuantity: external, localQuantity: local, reconciledAt: now }
        await tx.stockSyncState.upsert({ where: { id: p.id }, create: { id: p.id, ...data }, update: data })
      }
      return 'unchanged'
    }
    if (localChanges) {
      const known = state?.conflict && state.externalQuantity === external && state.localQuantity === local
      if (!known) {
        const data = { conflict: true, externalQuantity: external, localQuantity: local }
        await tx.stockSyncState.upsert({ where: { id: p.id }, create: { id: p.id, reconciledAt: null, ...data }, update: data })
        await audit({ category: 'ADMIN', action: 'stock_sync_held', status: 'OK', userId, details: { product: p.name, sku: p.sku, localQuantity: local, externalQuantity: external } }, tx)
      }
      return 'held'
    }
    await writeTotal(tx, p, external, userId, 'Synchro externe')
    return 'updated'
  })
}

// Reads every product's SKU from the external system, which reports the total stock
// (stores + warehouse), and makes the local total match it. The difference goes to the
// warehouse; only when the warehouse would drop below 0 is the rest taken from the
// stores. Each change is logged as an ADJUSTMENT movement whose quantity is the new
// absolute stock of that location (same meaning as in /api/stock and /api/inventory/apply).
//
// A product changed here by a purchase invoice, a count or a manual correction is left alone
// until the external total agrees, or until an admin accepts the external total.
export async function syncStockFromExternal(userId: string) {
  const products = await prisma.product.findMany({
    select: { id: true, sku: true, quantity: true, warehouseQuantity: true },
  })
  const [external, states] = await Promise.all([
    fetchExternalStock(products.map((p) => p.sku)),
    prisma.stockSyncState.findMany({ where: { conflict: true }, select: { id: true } }),
  ])
  const inConflict = new Set(states.map((s) => s.id))
  const changedHere = new Set(
    (await prisma.stockMovement.findMany({ where: LOCAL_ONLY, select: { productId: true }, distinct: ['productId'] })).map((m) => m.productId)
  )
  const toCheck = products.filter(
    (p) => external.has(p.sku) && (external.get(p.sku) !== p.quantity + p.warehouseQuantity || inConflict.has(p.id) || changedHere.has(p.id))
  )

  const count = { unchanged: 0, updated: 0, held: 0, retry: 0 }
  for (let i = 0; i < toCheck.length; i += BATCH_SIZE) {
    const outcomes = await Promise.all(toCheck.slice(i, i + BATCH_SIZE).map((p) => syncProduct(p, external.get(p.sku)!, userId)))
    for (const o of outcomes) count[o]++
  }
  return { checked: products.length, found: external.size, updated: count.updated, held: count.held, changedMeanwhile: count.retry }
}

export async function listSyncConflicts() {
  const states = await prisma.stockSyncState.findMany({ where: { conflict: true }, orderBy: { updatedAt: 'desc' } })
  const products = new Map((await prisma.product.findMany({ where: { id: { in: states.map((s) => s.id) } } })).map((p) => [p.id, p]))
  return states.flatMap((s) => {
    const p = products.get(s.id)
    return p ? [{ productId: p.id, name: p.name, sku: p.sku, localQuantity: p.quantity + p.warehouseQuantity, externalQuantity: s.externalQuantity }] : []
  })
}

/** An admin confirms that the external total, as shown to them, is the right one. */
export async function acceptExternalTotal(input: { productId: string; externalQuantity: number; localQuantity: number }, userId: string) {
  await runStockTransaction(async (tx) => {
    const now = new Date()
    const [p, state] = await Promise.all([
      tx.product.findUnique({ where: { id: input.productId } }),
      tx.stockSyncState.findUnique({ where: { id: input.productId } }),
    ])
    if (!p || !state?.conflict) throw new ApiError(404, 'This difference no longer exists')
    if (state.externalQuantity !== input.externalQuantity || p.quantity + p.warehouseQuantity !== input.localQuantity) {
      throw new ApiError(409, 'The stock changed in the meantime. Check the new figures.')
    }
    await writeTotal(tx, p, input.externalQuantity, userId, 'Total externe accepté')
    await tx.stockSyncState.update({ where: { id: p.id }, data: { conflict: false, localQuantity: input.externalQuantity, reconciledAt: now } })
    await audit({ category: 'ADMIN', action: 'accept_external_stock', status: 'OK', write: true, userId, details: { product: p.name, sku: p.sku, before: input.localQuantity, after: input.externalQuantity } }, tx)
  })
}
