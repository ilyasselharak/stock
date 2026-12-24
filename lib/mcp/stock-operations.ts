import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { ToolError } from '@/lib/mcp/errors'
import { isObjectId } from '@/lib/mcp/ids'
import { LOCATION_NAMES, type Location } from '@/lib/mcp/format'
import { confirmPreview, createPreview } from '@/lib/mcp/previews'
import type { Principal } from '@/lib/mcp/oauth'
import { applyStockChange } from '@/lib/stock-service'

type AdjustmentPayload = { location: Location; reason: string; items: { productId: string; name: string; previousQuantity: number; newQuantity: number }[] }
type TransferPayload = { destination: Location; reason: string; items: { productId: string; name: string; quantity: number }[] }

async function loadItems(items: { productId: string }[]) {
  const ids = items.map((i) => i.productId)
  if (new Set(ids).size !== ids.length) throw new ToolError('INVALID_INPUT', 'The same product appears twice.')
  if (!ids.every(isObjectId)) throw new ToolError('PRODUCT_NOT_FOUND', 'Unknown productId. Use search_products first.')
  const products = new Map((await prisma.product.findMany({ where: { id: { in: ids } } })).map((p) => [p.id, p]))
  return ids.map((id) => {
    const p = products.get(id)
    if (!p) throw new ToolError('PRODUCT_NOT_FOUND', `No product has the productId ${id}.`)
    return p
  })
}

const stockAt = (p: { quantity: number; warehouseQuantity: number }, l: Location) => (l === 'STORE' ? p.quantity : p.warehouseQuantity)

const NEXT = (tool: string) => `Show this preview to the user. Call ${tool} only after they clearly say yes.`

export async function previewAdjustment(
  input: { location: Location; reason: string; items: { productId: string; newQuantity: number }[] },
  principal: Principal
) {
  const products = await loadItems(input.items)
  const items = products
    .map((p, i) => ({ productId: p.id, name: p.name, sku: p.sku, previousQuantity: stockAt(p, input.location), newQuantity: input.items[i].newQuantity }))
    .map((x) => ({ ...x, difference: x.newQuantity - x.previousQuantity }))
  const changed = items.filter((i) => i.difference !== 0)
  if (!changed.length) throw new ToolError('NOTHING_TO_CHANGE', 'The stock already has these quantities.')
  const payload: AdjustmentPayload = {
    location: input.location,
    reason: input.reason,
    items: changed.map(({ productId, name, previousQuantity, newQuantity }) => ({ productId, name, previousQuantity, newQuantity })),
  }
  const location = { location: input.location, name: LOCATION_NAMES[input.location] }
  const preview = await createPreview({
    kind: 'STOCK_ADJUSTMENT',
    principal,
    title: `Ajustement ${location.name} — ${changed.length} produit(s)`,
    payload,
    summary: { location: input.location, reason: input.reason, products: changed.map((i) => ({ name: i.name, sku: i.sku, currentStock: i.previousQuantity, projectedStock: i.newQuantity })) },
  })
  return { status: 'READY', ...preview, stockChanged: false, location, reason: input.reason, items: changed, nextStep: NEXT('confirm_stock_adjustment') }
}

export function confirmAdjustment(previewId: string, principal: Principal) {
  return confirmPreview(previewId, 'STOCK_ADJUSTMENT', principal, 'confirm_stock_adjustment', async (tx, row) => {
    const p = row.payload as unknown as AdjustmentPayload
    const items = []
    for (const item of p.items) {
      const { before, movement } = await applyStockChange(tx, {
        productId: item.productId, quantity: item.newQuantity, type: 'ADJUSTMENT', location: p.location,
        reason: `${p.reason} (${item.previousQuantity} → ${item.newQuantity})`, userId: principal.user.id,
      })
      // An adjustment replaces the quantity: applying it to another one would hide a sale.
      if (stockAt(before, p.location) !== item.previousQuantity) {
        throw new ToolError('STALE_PREVIEW', `The stock of "${item.name}" changed since the preview (now ${stockAt(before, p.location)}). Create a new preview.`)
      }
      items.push({ productId: item.productId, name: item.name, previousQuantity: item.previousQuantity, newQuantity: item.newQuantity, movementId: movement.id })
    }
    return { status: 'CONFIRMED', location: LOCATION_NAMES[p.location], reason: p.reason, items }
  })
}

export async function previewTransfer(
  input: { destination: Location; reason: string; items: { productId: string; quantity: number }[] },
  principal: Principal
) {
  const source: Location = input.destination === 'STORE' ? 'WAREHOUSE' : 'STORE'
  const products = await loadItems(input.items)
  const items = products.map((p, i) => {
    const quantity = input.items[i].quantity
    const available = stockAt(p, source)
    if (quantity > available) {
      throw new ToolError('INSUFFICIENT_STOCK', `"${p.name}": only ${available} in ${LOCATION_NAMES[source]}, ${quantity} requested.`, { productId: p.id, available })
    }
    const target = stockAt(p, input.destination)
    return { productId: p.id, name: p.name, sku: p.sku, quantity, source: { previousQuantity: available, newQuantity: available - quantity }, destination: { previousQuantity: target, newQuantity: target + quantity } }
  })
  const payload: TransferPayload = {
    destination: input.destination,
    reason: input.reason,
    items: items.map(({ productId, name, quantity }) => ({ productId, name, quantity })),
  }
  const preview = await createPreview({
    kind: 'WAREHOUSE_TRANSFER',
    principal,
    title: `Transfert ${LOCATION_NAMES[source]} → ${LOCATION_NAMES[input.destination]} — ${items.length} produit(s)`,
    payload,
    summary: { location: input.destination, reason: input.reason, products: items.map((i) => ({ name: i.name, sku: i.sku, quantity: i.quantity, currentStock: i.destination.previousQuantity, projectedStock: i.destination.newQuantity })) },
  })
  return { status: 'READY', ...preview, stockChanged: false, from: LOCATION_NAMES[source], to: LOCATION_NAMES[input.destination], reason: input.reason, items, nextStep: NEXT('confirm_warehouse_transfer') }
}

export function confirmTransfer(previewId: string, principal: Principal) {
  return confirmPreview(previewId, 'WAREHOUSE_TRANSFER', principal, 'confirm_warehouse_transfer', async (tx: Prisma.TransactionClient, row) => {
    const p = row.payload as unknown as TransferPayload
    const items = []
    for (const item of p.items) {
      const { before, product, movement } = await applyStockChange(tx, {
        productId: item.productId, quantity: item.quantity, type: 'TRANSFER', location: p.destination, reason: p.reason, userId: principal.user.id,
      })
      items.push({
        productId: item.productId, name: product.name, quantity: item.quantity, movementId: movement.id,
        store: { previousQuantity: before.quantity, newQuantity: product.quantity },
        warehouse: { previousQuantity: before.warehouseQuantity, newQuantity: product.warehouseQuantity },
      })
    }
    return { status: 'CONFIRMED', to: LOCATION_NAMES[p.destination], reason: p.reason, items }
  })
}
