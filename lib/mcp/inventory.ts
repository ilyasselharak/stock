import type { McpPreview, Prisma, Product } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { ToolError } from '@/lib/mcp/errors'
import { LOCATION_NAMES, type Location } from '@/lib/mcp/format'
import { contentId, isObjectId } from '@/lib/mcp/ids'
import { sourceOf, type Principal } from '@/lib/mcp/oauth'
import { approvalUrl, cancelPreview, confirmPreview, createPreview, ownPreview } from '@/lib/mcp/previews'
import { ApiError } from '@/lib/permissions'
import { assertCodesFree, isValidBarcode } from '@/lib/product-codes'
import { INVENTORY_REFERENCE } from '@/lib/stock-references'
import { applyStockChange } from '@/lib/stock-service'

// A physical inventory: several products, each with a change in the stores, in the warehouse
// or in both. One preview, one approval, one confirmation; everything is saved or nothing.

type Action = 'SET' | 'ADD' | 'REMOVE'
export type Change = { action: Action; quantity: number }
export type InventoryItem = {
  productId: string
  magasins?: Change
  entrepot?: Change
  model?: string
  barcode?: string
  userWords: string
  replace?: boolean
}
type PlannedChange = Change & { previous: number; next: number }
type PayloadItem = { productId: string; name: string; userWords: string; changes: Partial<Record<Location, PlannedChange>>; model: string | null; barcode: string | null }
type Payload = { items: PayloadItem[]; acknowledge: string[] }
type Db = Prisma.TransactionClient | typeof prisma

const LOCATIONS: Location[] = ['STORE', 'WAREHOUSE']
const MAX_PRODUCTS = 100
const DUPLICATE_WINDOW_MS = 24 * 60 * 60 * 1000
const MOVEMENT_TYPE = { SET: 'ADJUSTMENT', ADD: 'IN', REMOVE: 'OUT' } as const

const stockAt = (p: Product, l: Location) => (l === 'STORE' ? p.quantity : p.warehouseQuantity)
const label = (location: Location) => LOCATION_NAMES[location]

function result(p: Product, location: Location, c: Change): number {
  const current = stockAt(p, location)
  if (c.action === 'SET') return c.quantity
  if (c.quantity === 0) throw new ToolError('INVALID_INPUT', `"${p.name}": 0 units to ${c.action === 'ADD' ? 'add' : 'remove'}. Use SET for an exact quantity.`)
  if (c.action === 'REMOVE' && c.quantity > current) {
    throw new ToolError('INSUFFICIENT_STOCK', `"${p.name}": ${c.quantity} to remove but only ${current} in ${label(location)}. Ask the user for the exact quantity.`, { productId: p.id, available: current })
  }
  return c.action === 'ADD' ? current + c.quantity : current - c.quantity
}

/** The same units already added or removed: probably the same message sent twice. */
function sameMovements(db: Db, productId: string, location: Location, c: Change, since: Date) {
  return db.stockMovement.count({
    where: { productId, location, type: MOVEMENT_TYPE[c.action], quantity: c.quantity, reference: { startsWith: INVENTORY_REFERENCE }, date: { gte: since } },
  })
}

async function openSession(previewId: string, principal: Principal): Promise<PayloadItem[]> {
  const row = await ownPreview(previewId, ['INVENTORY'], principal.user.id)
  if (row.status !== 'PENDING' || row.expiresAt < new Date()) throw new ToolError('SESSION_CLOSED', 'This inventory was already applied, cancelled or has expired. Start a new one without addToPreviewId.')
  return (row.payload as unknown as Payload).items
}

export async function previewInventory(input: { items: InventoryItem[]; addToPreviewId?: string }, principal: Principal) {
  const session = new Map((input.addToPreviewId ? await openSession(input.addToPreviewId, principal) : []).map((x) => [x.productId, x]))
  if (new Set(input.items.map((i) => i.productId)).size !== input.items.length) throw new ToolError('INVALID_INPUT', 'The same product appears twice. Put both locations in one item.')

  for (const i of input.items) {
    const asked = { STORE: i.magasins, WAREHOUSE: i.entrepot }
    const changed = LOCATIONS.filter((l) => asked[l])
    if (!changed.length && !i.model && !i.barcode) throw new ToolError('LOCATION_MISSING', 'Give magasins, entrepot or both. If the user did not say where, ask: never choose a location.')
    if (i.barcode && !isValidBarcode(i.barcode)) throw new ToolError('INVALID_BARCODE', `The barcode ${i.barcode} is not valid, a digit was probably misread. Ask for a clearer photo.`)
    const before = session.get(i.productId)
    const twice = changed.filter((l) => before?.changes[l])
    if (twice.length && !i.replace) {
      throw new ToolError('ALREADY_IN_SESSION', `"${before!.name}" already has a change for ${twice.map(label).join(' and ')} in this inventory. Ask the user whether the new one replaces it, then send replace: true with the final change.`, { existing: before!.changes })
    }
    session.set(i.productId, {
      productId: i.productId, name: '', userWords: [before?.userWords, i.userWords].filter(Boolean).join(' / ').slice(-300),
      changes: { ...before?.changes, ...Object.fromEntries(changed.map((l) => [l, asked[l]])) } as PayloadItem['changes'],
      model: i.model ?? before?.model ?? null, barcode: i.barcode ?? before?.barcode ?? null,
    })
  }
  if (session.size > MAX_PRODUCTS) throw new ToolError('TOO_MANY_PRODUCTS', `At most ${MAX_PRODUCTS} products per inventory. Confirm this one, then start another.`)
  const ids = [...session.keys()]
  if (!ids.every(isObjectId)) throw new ToolError('PRODUCT_NOT_FOUND', 'Unknown productId. Use identify_product or search_products first.')
  const products = new Map((await prisma.product.findMany({ where: { id: { in: ids } } })).map((p) => [p.id, p]))

  const items: PayloadItem[] = []
  const lines = []
  const alreadyCorrect: { name: string; location: string; quantity: number }[] = []
  const repeated: string[] = []
  for (const x of session.values()) {
    const p = products.get(x.productId)
    if (!p) throw new ToolError('PRODUCT_NOT_FOUND', `No product has the productId ${x.productId}.`)
    const changes: PayloadItem['changes'] = {}
    for (const l of LOCATIONS) {
      const c = x.changes[l]
      if (!c) continue
      const next = result(p, l, c)
      if (next === stockAt(p, l)) {
        alreadyCorrect.push({ name: p.name, location: label(l), quantity: next })
        continue
      }
      if (c.action !== 'SET' && (await sameMovements(prisma, p.id, l, c, new Date(Date.now() - DUPLICATE_WINDOW_MS)))) repeated.push(`${p.name} (${label(l)})`)
      changes[l] = { action: c.action, quantity: c.quantity, previous: stockAt(p, l), next }
    }
    const model = x.model && x.model !== p.model ? x.model : null
    const barcode = x.barcode && x.barcode !== p.barcode ? x.barcode : null
    if (!Object.keys(changes).length && !model && !barcode) continue
    try {
      await assertCodesFree(prisma, { model, barcode }, p.id)
    } catch (err) {
      if (err instanceof ApiError) throw new ToolError('CODE_ALREADY_USED', `${err.message}. Ask the user which product this really is.`)
      throw err
    }
    items.push({ productId: p.id, name: p.name, userWords: x.userWords, changes, model, barcode })
    lines.push({
      productId: p.id, name: p.name, sku: p.sku, userWords: x.userWords,
      changes: LOCATIONS.flatMap((l) => {
        const c = changes[l]
        return c ? [{ location: label(l), action: c.action, quantity: c.quantity, previousQuantity: c.previous, newQuantity: c.next, difference: c.next - c.previous }] : []
      }),
      notModified: LOCATIONS.filter((l) => !changes[l]).map((l) => ({ location: label(l), quantity: stockAt(p, l) })),
      ...(model ? { model: { previous: p.model, new: model } } : {}),
      ...(barcode ? { barcode: { previous: p.barcode, new: barcode } } : {}),
    })
  }
  if (!items.length) throw new ToolError('NOTHING_TO_CHANGE', 'The app already has these quantities. Nothing to correct.', { alreadyCorrect })

  const warnings = repeated.length
    ? [{ code: 'POSSIBLE_DUPLICATE_CHANGE', requiresAcknowledgement: true, message: `The same quantity was already added or removed in the last 24 hours: ${repeated.join(', ')}. Ask if this is really another one.` }]
    : []
  const payload: Payload = { items, acknowledge: warnings.map((w) => w.code) }
  const preview = await createPreview({
    kind: 'INVENTORY',
    principal,
    title: `Inventaire — ${items.length} produit(s)`,
    payload,
    summary: {
      warnings: payload.acknowledge,
      products: lines.flatMap((x) => x.changes.map((c) => ({ name: x.name, sku: x.sku, place: c.location, words: x.userWords, currentStock: c.previousQuantity, projectedStock: c.newQuantity }))),
      codes: lines.flatMap((x) => (['model', 'barcode'] as const).flatMap((field) => (x[field] ? [{ name: x.name, field, before: x[field].previous, after: x[field].new }] : []))),
    },
  })
  if (input.addToPreviewId) await cancelPreview(input.addToPreviewId, ['INVENTORY'], principal.user.id)
  return {
    status: 'READY', ...preview, stockChanged: false, productCount: items.length, items: lines, alreadyCorrect, warnings,
    nextStep: 'Show every line with its previous and new quantity. The user may add products: call preview_inventory again with addToPreviewId. When they clearly say yes, call confirm_inventory.',
  }
}

export function confirmInventory(previewId: string, accepted: boolean, principal: Principal) {
  return confirmPreview(previewId, 'INVENTORY', principal, 'confirm_inventory', async (tx, row) => {
    const p = row.payload as unknown as Payload
    if (p.acknowledge.length && !accepted) {
      throw new ToolError('WARNINGS_NOT_ACKNOWLEDGED', 'The user must first accept that the same quantity was already added or removed. Then confirm with acknowledgeWarnings: true.', { warnings: p.acknowledge })
    }
    await refuseIfOutdated(tx, p, row)
    const items = []
    for (const item of p.items) {
      const changes = []
      let product: Product | null = null
      for (const l of LOCATIONS) {
        const c = item.changes[l]
        if (!c) continue
        const done = await applyStockChange(tx, {
          productId: item.productId, quantity: c.quantity, type: MOVEMENT_TYPE[c.action], location: l, userId: principal.user.id,
          reason: `Inventaire : ${item.userWords}`, reference: `${INVENTORY_REFERENCE}${contentId('inventory', row.id)}`, source: sourceOf(principal),
        })
        product = done.product
        changes.push({ location: label(l), action: c.action, previousQuantity: done.movement.previousQuantity, newQuantity: done.movement.newQuantity, movementId: done.movement.id })
      }
      if (item.model || item.barcode) {
        await assertCodesFree(tx, item, item.productId)
        product = await tx.product.update({ where: { id: item.productId }, data: { ...(item.model ? { model: item.model } : {}), ...(item.barcode ? { barcode: item.barcode } : {}) } })
      }
      items.push({
        productId: item.productId, name: item.name, changes, ...(item.model ? { model: item.model } : {}), ...(item.barcode ? { barcode: item.barcode } : {}),
        stockNow: { [LOCATION_NAMES.STORE]: product!.quantity, [LOCATION_NAMES.WAREHOUSE]: product!.warehouseQuantity },
      })
    }
    return { status: 'CONFIRMED', productCount: items.length, items }
  })
}

/** An exact count made before a sale would erase that sale: all outdated lines are reported. */
async function refuseIfOutdated(tx: Prisma.TransactionClient, p: Payload, row: McpPreview) {
  const products = new Map((await tx.product.findMany({ where: { id: { in: p.items.map((i) => i.productId) } } })).map((x) => [x.id, x]))
  const outdated = []
  for (const item of p.items) {
    const product = products.get(item.productId)
    if (!product) throw new ToolError('STALE_PREVIEW', `"${item.name}" was deleted since the preview. Nothing was changed.`)
    for (const l of LOCATIONS) {
      const c = item.changes[l]
      if (!c) continue
      if (c.action === 'SET' && stockAt(product, l) !== c.previous) outdated.push({ productId: item.productId, name: item.name, location: label(l), quantityAtPreview: c.previous, quantityNow: stockAt(product, l) })
      if (c.action !== 'SET' && (await sameMovements(tx, item.productId, l, c, row.createdAt))) {
        throw new ToolError('DUPLICATE_TRANSACTION', `The same change of "${item.name}" was recorded since the preview. Nothing was changed. Ask the user before preparing it again.`)
      }
    }
  }
  if (outdated.length) {
    throw new ToolError('STALE_PREVIEW', 'The stock of some products changed since the preview (a sale or an order). Nothing was changed. Ask the user to check these products again, then call preview_inventory with addToPreviewId and replace: true for them.', { outdated })
  }
}

/** Inventories this user prepared and has not applied yet, for instance in another conversation. */
export async function pendingInventories(principal: Principal) {
  const rows = await prisma.mcpPreview.findMany({ where: { userId: principal.user.id, kind: 'INVENTORY', status: 'PENDING', expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' }, take: 10 })
  return {
    inventories: rows.map((r) => ({
      previewId: r.id, createdAt: r.createdAt, expiresAt: r.expiresAt, approved: r.approvedAt !== null,
      lines: (r.summary as { products: { name: string; place: string; currentStock: number; projectedStock: number }[] }).products.map((x) => ({ name: x.name, location: x.place, previousQuantity: x.currentStock, newQuantity: x.projectedStock })),
    })),
    approvalUrl: approvalUrl(),
  }
}
