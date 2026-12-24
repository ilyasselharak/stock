import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { getSettings } from '@/lib/mcp/config'
import { ToolError } from '@/lib/mcp/errors'
import { CURRENCY, LOCATION_NAMES, money } from '@/lib/mcp/format'
import { isObjectId } from '@/lib/mcp/ids'
import { sourceOf, type Principal } from '@/lib/mcp/oauth'
import { confirmPreview, createPreview } from '@/lib/mcp/previews'
import { ACTIVE_INVOICE } from '@/lib/mcp/purchase-status'
import { PURCHASE_REFERENCE } from '@/lib/stock-references'
import { applyStockChange } from '@/lib/stock-service'

type Db = Prisma.TransactionClient | typeof prisma
type ReversalPayload = { invoiceId: string; reason: string; products: { productId: string; priceBefore: number; priceAfter: number }[] }

type CostNote = 'UNCHANGED' | 'RESTORED' | 'RECALCULATED' | 'KEPT'

/** What undoing an invoice does to each product, computed on the current stock and prices. */
async function plan(db: Db, invoiceId: string, costBasis: string) {
  const invoice = isObjectId(invoiceId) ? await db.purchaseInvoice.findUnique({ where: { id: invoiceId }, include: { supplier: true, items: true } }) : null
  if (!invoice) throw new ToolError('INVOICE_NOT_FOUND', 'No invoice has this invoiceId. Use list_purchase_invoices.')
  if (invoice.status === 'REVERSED') throw new ToolError('ALREADY_REVERSED', 'This invoice was already reversed.')

  const ids = [...new Set(invoice.items.map((i) => i.productId))]
  const [current, laterItems] = await Promise.all([
    db.product.findMany({ where: { id: { in: ids } } }),
    db.purchaseInvoiceItem.findMany({
      where: { productId: { in: ids }, invoice: { is: { ...ACTIVE_INVOICE, createdAt: { gt: invoice.createdAt } } } },
      select: { productId: true, newBasePrice: true, invoice: { select: { createdAt: true } } },
    }),
  ])
  const products = ids.map((id) => {
    const items = invoice.items.filter((i) => i.productId === id)
    const p = current.find((x) => x.id === id)
    if (!p) throw new ToolError('PRODUCT_NOT_FOUND', `"${items[0].productName}" was deleted, so its stock cannot be corrected.`)
    const quantity = items.reduce((s, i) => s + i.quantity, 0)
    const available = invoice.location === 'STORE' ? p.quantity : p.warehouseQuantity
    const total = p.quantity + p.warehouseQuantity

    const { previousBasePrice, newBasePrice } = items[0]
    const latest = laterItems.filter((i) => i.productId === id).sort((a, b) => b.invoice.createdAt.getTime() - a.invoice.createdAt.getTime())[0]
    let priceAfter = p.basePrice
    let cost: CostNote = 'KEPT'
    // 0: the product was created by this invoice, or had no price to go back to.
    if (previousBasePrice === newBasePrice || previousBasePrice <= 0) cost = 'UNCHANGED'
    else if (!latest && p.basePrice === newBasePrice) {
      // Nothing else changed the price since: it was simply the one before.
      priceAfter = previousBasePrice
      cost = 'RESTORED'
    } else if (invoice.costMethod === 'WEIGHTED_AVERAGE' && latest?.newBasePrice === p.basePrice && invoice.costBasis === costBasis) {
      // Later invoices were averaged with this one: take its amount out of the stock value.
      const paid = items.reduce((s, i) => s + (invoice.costBasis === 'TTC' ? i.totalTTC : i.totalHT), 0)
      const average = total > quantity ? money((total * p.basePrice - paid) / (total - quantity)) : 0
      if (average > 0) {
        priceAfter = average
        cost = 'RECALCULATED'
      }
    }
    return { product: p, quantity, available, total, priceBefore: p.basePrice, priceAfter, cost }
  })
  return { invoice, products }
}

export async function previewReversal(invoiceId: string, reason: string, principal: Principal) {
  const { costBasis } = await getSettings()
  const { invoice, products } = await plan(prisma, invoiceId, costBasis)
  const place = LOCATION_NAMES[invoice.location]
  const view = products.map((x) => ({
    productId: x.product.id, name: x.product.name, sku: x.product.sku, removedQuantity: x.quantity, from: place,
    currentStock: x.total, projectedStock: x.total - x.quantity, availableThere: x.available,
    purchasePriceBefore: x.priceBefore, purchasePriceAfter: x.priceAfter, purchasePriceChange: x.cost,
  }))
  const details = {
    invoice: { invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, supplier: invoice.supplier.name, invoiceDate: invoice.invoiceDate.toISOString().slice(0, 10), totalTTC: invoice.totalTTC, currency: CURRENCY },
    reason,
    products: view,
    notes: [
      'Profit already recorded on past sales does not change.',
      ...(products.some((x) => x.cost === 'KEPT') ? ['KEPT: the purchase price was changed by something else since this invoice, so it is left as it is. Ask the user to check it.'] : []),
    ],
  }
  const missing = products.filter((x) => x.available < x.quantity)
  if (missing.length) {
    return {
      status: 'BLOCKED', previewId: null, canConfirm: false, stockChanged: false,
      blockers: missing.map((x) => ({
        code: 'INSUFFICIENT_STOCK', productId: x.product.id,
        message: `"${x.product.name}": ${x.quantity} units came with this invoice but only ${x.available} are left in ${place}. The others were sold or moved. Transfer them back first, or correct the stock with an adjustment instead.`,
      })),
      ...details,
    }
  }
  const payload: ReversalPayload = {
    invoiceId: invoice.id, reason,
    products: products.map((x) => ({ productId: x.product.id, priceBefore: x.priceBefore, priceAfter: x.priceAfter })),
  }
  const preview = await createPreview({
    kind: 'INVOICE_REVERSAL',
    principal,
    title: `Annulation facture ${invoice.invoiceNumber} — ${invoice.supplier.name}`,
    payload,
    documentId: invoice.documentId,
    summary: {
      reason, totalTTC: invoice.totalTTC, warnings: products.some((x) => x.cost === 'KEPT') ? ['PRICE_NOT_RESTORED'] : [],
      products: view.map((v) => ({ name: v.name, sku: v.sku, quantity: -v.removedQuantity, currentStock: v.currentStock, projectedStock: v.projectedStock, previousPrice: v.purchasePriceBefore, newPrice: v.purchasePriceAfter })),
    },
  })
  return { status: 'READY', ...preview, canConfirm: true, stockChanged: false, blockers: [], ...details, nextStep: 'Show this to the user. Call confirm_invoice_reversal only after they clearly say yes.' }
}

export async function confirmReversal(previewId: string, principal: Principal) {
  const { costBasis } = await getSettings()
  return confirmPreview(previewId, 'INVOICE_REVERSAL', principal, 'confirm_invoice_reversal', async (tx, row) => {
    const payload = row.payload as unknown as ReversalPayload
    const { invoice, products } = await plan(tx, payload.invoiceId, costBasis)
    const updated = []
    for (const x of products) {
      if (x.available < x.quantity) throw new ToolError('INSUFFICIENT_STOCK', `"${x.product.name}": only ${x.available} left in ${LOCATION_NAMES[invoice.location]}. Nothing was changed.`)
      const seen = payload.products.find((p) => p.productId === x.product.id)
      if (!seen || seen.priceBefore !== x.priceBefore || (seen.priceAfter !== x.priceAfter && x.cost !== 'RECALCULATED')) {
        throw new ToolError('STALE_PREVIEW', `The purchase price of "${x.product.name}" changed since the preview. Create a new preview.`)
      }
      const { product, movement } = await applyStockChange(tx, {
        productId: x.product.id, quantity: x.quantity, type: 'OUT', location: invoice.location,
        reason: `Annulation facture ${invoice.invoiceNumber} : ${payload.reason}`, reference: `${PURCHASE_REFERENCE}${invoice.id}`, userId: principal.user.id, source: sourceOf(principal),
      })
      if (x.priceAfter !== x.priceBefore) await tx.product.update({ where: { id: x.product.id }, data: { basePrice: x.priceAfter } })
      updated.push({
        productId: x.product.id, name: x.product.name, removedQuantity: x.quantity, previousStock: x.total, newStock: product.quantity + product.warehouseQuantity,
        previousPurchasePrice: x.priceBefore, newPurchasePrice: x.priceAfter, movementId: movement.id,
      })
    }
    await tx.purchaseInvoice.update({
      where: { id: invoice.id },
      data: { status: 'REVERSED', reversedAt: new Date(), reversedById: principal.user.id, reversalReason: payload.reason },
    })
    return { status: 'REVERSED', invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, reason: payload.reason, products: updated }
  })
}
