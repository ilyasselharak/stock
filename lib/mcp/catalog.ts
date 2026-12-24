import type { Product } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import type { Scope } from '@/lib/mcp/scopes'
import { ToolError } from '@/lib/mcp/errors'
import { isObjectId } from '@/lib/mcp/ids'
import { searchProducts } from '@/lib/mcp/search'
import { ACTIVE_INVOICE } from '@/lib/mcp/purchase-status'
import { LOCATION_NAMES, money, percent } from '@/lib/mcp/format'

// The catalog is small (the inventory page already loads all of it), and searching it in
// memory is what allows Arabic/French/Darija matching that MongoDB can't do.
export function loadProducts(): Promise<Product[]> {
  return prisma.product.findMany({ orderBy: { name: 'asc' } })
}

export type ProductRef = { productId?: string; query?: string }

/** Finds one product by id, exact SKU, or a name that matches a single product. */
export async function resolveProduct(ref: ProductRef): Promise<Product> {
  if (ref.productId) {
    const product = isObjectId(ref.productId) ? await prisma.product.findUnique({ where: { id: ref.productId } }) : null
    if (!product) throw new ToolError('PRODUCT_NOT_FOUND', 'No product has this productId.')
    return product
  }
  if (!ref.query) throw new ToolError('INVALID_INPUT', 'Give productId or query.')
  const hits = searchProducts(await loadProducts(), ref.query)
  if (!hits.length) throw new ToolError('PRODUCT_NOT_FOUND', `No product matches "${ref.query}".`)
  if (hits.length === 1 || (hits[0].exact && !hits[1].exact)) return hits[0].product
  throw new ToolError('AMBIGUOUS_PRODUCT', `${hits.length} products match "${ref.query}". Ask the user which one, then call again with its productId.`, {
    candidates: hits.slice(0, 10).map((h) => ({ productId: h.product.id, name: h.product.name, sku: h.product.sku })),
  })
}

export function stockView(p: Product) {
  return {
    totalStock: p.quantity + p.warehouseQuantity,
    locations: [
      { location: 'STORE', name: LOCATION_NAMES.STORE, quantity: p.quantity },
      { location: 'WAREHOUSE', name: LOCATION_NAMES.WAREHOUSE, quantity: p.warehouseQuantity },
    ],
  }
}

export function productSummary(p: Product, scopes: readonly Scope[]) {
  return {
    productId: p.id,
    name: p.name,
    sku: p.sku,
    brand: p.brand,
    ...(scopes.includes('stock:read') ? stockView(p) : {}),
    ...(scopes.includes('costs:read') ? { purchasePrice: p.basePrice } : {}),
  }
}

export type SoldPrice = { price: number; date: Date; quantity: number }

/** Prices products were really sold at, newest first. The app stores no list price. */
export async function getSoldPrices(productIds: string[], since?: Date): Promise<Map<string, SoldPrice[]>> {
  const items = await prisma.saleItem.findMany({
    where: { productId: { in: productIds } },
    select: { productId: true, price: true, quantity: true, saleId: true },
  })
  const sales = await prisma.sale.findMany({
    where: { id: { in: [...new Set(items.map((i) => i.saleId))] } },
    select: { id: true, createdAt: true },
  })
  const dates = new Map(sales.map((s) => [s.id, s.createdAt]))
  const map = new Map<string, SoldPrice[]>()
  for (const i of items) {
    const date = dates.get(i.saleId)
    if (!date || (since && date < since)) continue
    const list = map.get(i.productId!) ?? []
    list.push({ price: i.price, quantity: i.quantity, date })
    map.set(i.productId!, list)
  }
  for (const list of map.values()) list.sort((a, b) => b.date.getTime() - a.date.getTime())
  return map
}

export function averagePrice(sold: SoldPrice[]): number | null {
  const units = sold.reduce((s, x) => s + x.quantity, 0)
  return units ? money(sold.reduce((s, x) => s + x.price * x.quantity, 0) / units) : null
}

export type PurchaseLine = {
  productId: string
  invoiceId: string
  invoiceNumber: string
  invoiceDate: Date
  supplierId: string
  supplierName: string
  location: string
  quantity: number
  unitCostHT: number
  unitCostTTC: number
  previousBasePrice: number
  newBasePrice: number
  supplierReference: string | null
  barcode: string | null
}

/** Invoiced purchases of these products, newest first. */
export async function getPurchaseLines(where: { productIds?: string[]; supplierId?: string }): Promise<PurchaseLine[]> {
  const items = await prisma.purchaseInvoiceItem.findMany({
    where: {
      ...(where.productIds ? { productId: { in: where.productIds } } : {}),
      invoice: { is: { ...ACTIVE_INVOICE, ...(where.supplierId ? { supplierId: where.supplierId } : {}) } },
    },
    include: { invoice: { include: { supplier: true } } },
  })
  return items
    .map((i) => ({
      productId: i.productId,
      invoiceId: i.invoiceId,
      invoiceNumber: i.invoice.invoiceNumber,
      invoiceDate: i.invoice.invoiceDate,
      supplierId: i.invoice.supplierId,
      supplierName: i.invoice.supplier.name,
      location: i.invoice.location,
      quantity: i.quantity,
      unitCostHT: i.unitCostHT,
      unitCostTTC: i.unitCostTTC,
      previousBasePrice: i.previousBasePrice,
      newBasePrice: i.newBasePrice,
      supplierReference: i.supplierReference,
      barcode: i.barcode,
    }))
    .sort((a, b) => b.invoiceDate.getTime() - a.invoiceDate.getTime())
}

/** Profit per unit at a real selling price. Null when a cost of 0 means "not entered". */
export function unitProfit(sellingPrice: number | null, cost: number) {
  if (sellingPrice === null || cost <= 0) return { grossProfitPerUnit: null, grossMarginPercent: null }
  return { grossProfitPerUnit: money(sellingPrice - cost), grossMarginPercent: percent(sellingPrice - cost, sellingPrice) }
}

/** Restricted values are listed instead of being shown as if they did not exist. */
export function hiddenFields(scopes: readonly Scope[], fields: Partial<Record<Scope, string[]>>): string[] {
  return Object.entries(fields).flatMap(([scope, names]) => (scopes.includes(scope as Scope) ? [] : names))
}
