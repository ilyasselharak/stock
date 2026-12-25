import type { Prisma, Product } from '@prisma/client'
import { getPurchaseLines, loadProducts, stockView } from '@/lib/mcp/catalog'
import { ScopeError, ToolError } from '@/lib/mcp/errors'
import { LOCATION_NAMES, money, type Location } from '@/lib/mcp/format'
import { identifyProduct } from '@/lib/mcp/identify'
import { contentId, isObjectId } from '@/lib/mcp/ids'
import { sourceOf, type Principal } from '@/lib/mcp/oauth'
import { confirmPreview, createPreview } from '@/lib/mcp/previews'
import { normalizeReference, searchProducts } from '@/lib/mcp/search'
import { isValidBarcode } from '@/lib/product-codes'
import { INVENTORY_REFERENCE } from '@/lib/stock-references'
import { applyStockChange } from '@/lib/stock-service'

// Creates and edits products. Quantities of an existing product are changed with an inventory.

const FIELDS = ['name', 'sku', 'brand', 'model', 'barcode', 'basePrice'] as const
type Field = (typeof FIELDS)[number]
type Values = Pick<Product, Field>
type Codes = Partial<Pick<Values, 'sku' | 'model' | 'barcode'>>
type NewProduct = { data: Values; stock: { location: Location; quantity: number }[]; acknowledge: string[] }
type Edit = { productId: string; name: string; before: Partial<Values>; after: Partial<Values>; acknowledge: string[] }

const KINDS = { NEW: 'PRODUCT', EDIT: 'PRODUCT_EDIT' } as const
const outside = (field: Field) => (field === 'basePrice' ? 'purchasePrice' : field)
const text = (v: string | number | null | undefined) => (v == null ? null : String(v))

function checkBarcode(barcode: string | null | undefined) {
  if (barcode && !isValidBarcode(barcode)) throw new ToolError('INVALID_BARCODE', `The barcode ${barcode} is not valid, a digit was probably misread. Ask for a clearer photo, or leave it out.`)
}

/** A reference, model or barcode already used by another product means it is that product. */
function refuseUsedCodes(products: Product[], codes: Codes, exceptId?: string) {
  const mine = [codes.sku, codes.model, codes.barcode].map((c) => normalizeReference(c ?? '')).filter(Boolean)
  const same = products.filter((p) => p.id !== exceptId && [p.sku, p.model, p.barcode].some((c) => c && mine.includes(normalizeReference(c))))
  if (!same.length) return
  throw new ToolError('DUPLICATE_PRODUCT', 'Another product already has this reference, model or barcode. Nothing was changed. Show it to the user.', {
    products: same.slice(0, 5).map((p) => ({ productId: p.id, name: p.name, sku: p.sku, model: p.model, barcode: p.barcode })),
  })
}

/** Products the user may have meant, by name or by a nearly identical code. */
async function similarTo(products: Product[], x: Partial<Values>, exceptId?: string): Promise<Product[]> {
  const others = products.filter((p) => p.id !== exceptId)
  const found = [
    ...(x.name ? searchProducts(others, x.name).map((h) => h.product) : []),
    ...(x.model || x.sku ? identifyProduct(others, await getPurchaseLines({}), { model: x.model ?? undefined, reference: x.sku }).hits.map((h) => h.product) : []),
  ]
  return [...new Map(found.map((p) => [p.id, p])).values()].slice(0, 5)
}

const similarWarning = (similar: Product[]) => ({
  code: 'SIMILAR_PRODUCT_EXISTS', requiresAcknowledgement: true, message: 'Similar products exist. Ask the user if it is one of them.',
  products: similar.map((p) => ({ productId: p.id, name: p.name, sku: p.sku, model: p.model })),
})

function requireAccepted(codes: string[], accepted: boolean) {
  if (codes.length && !accepted) throw new ToolError('WARNINGS_NOT_ACKNOWLEDGED', 'The user must first accept the warnings. Then confirm with acknowledgeWarnings: true.', { warnings: codes })
}

export type NewProductInput = { name: string; sku?: string; brand?: string; model?: string; barcode?: string; purchasePrice?: number; magasins?: number; entrepot?: number }

export async function previewNewProduct(input: NewProductInput, principal: Principal) {
  const sku = input.sku || input.model
  if (!sku) throw new ToolError('REFERENCE_MISSING', 'A product needs a reference (SKU). Ask the user for it or for the model on the label. Never invent one.')
  const stock = ([['STORE', input.magasins], ['WAREHOUSE', input.entrepot]] as const).flatMap(([location, quantity]) => (quantity ? [{ location, quantity }] : []))
  if (stock.length && !principal.scopes.includes('stock:write')) throw new ScopeError(['stock:write'])
  checkBarcode(input.barcode)
  const products = await loadProducts()
  const data: Values = {
    name: input.name, sku, brand: input.brand || null, model: input.model || null, barcode: input.barcode || null, basePrice: money(input.purchasePrice ?? 0),
  }
  refuseUsedCodes(products, data)

  const similar = await similarTo(products, data)
  const warnings = [
    ...(similar.length ? [similarWarning(similar)] : []),
    ...(data.basePrice ? [] : [{ code: 'NO_PURCHASE_PRICE', requiresAcknowledgement: false, message: 'No purchase price: the profit on this product will be unknown. Ask the user if they know it.' }]),
  ]
  const payload: NewProduct = { data, stock, acknowledge: warnings.filter((w) => w.requiresAcknowledgement).map((w) => w.code) }
  const preview = await createPreview({
    kind: KINDS.NEW, principal, title: `Nouveau produit — ${data.name}`, payload,
    summary: {
      fields: { ...data, basePrice: data.basePrice ? `${data.basePrice} MAD` : null },
      products: stock.map((s) => ({ name: data.name, sku, place: LOCATION_NAMES[s.location], currentStock: 0, projectedStock: s.quantity })),
      similar: similar.map((p) => `${p.name} (${p.sku})`),
      warnings: warnings.map((w) => w.code),
    },
  })
  const { basePrice, ...shown } = data
  return {
    status: 'READY', ...preview, productCreated: false,
    product: { ...shown, purchasePrice: basePrice || null },
    initialStock: Object.fromEntries((['STORE', 'WAREHOUSE'] as const).map((l) => [LOCATION_NAMES[l], stock.find((s) => s.location === l)?.quantity ?? 0])),
    warnings,
    nextStep: 'Show every value to the user. Call confirm_product only after they clearly say yes.',
  }
}

export function confirmNewProduct(previewId: string, accepted: boolean, principal: Principal) {
  return confirmPreview(previewId, KINDS.NEW, principal, 'confirm_product', async (tx, row) => {
    const { data, stock, acknowledge } = row.payload as unknown as NewProduct
    requireAccepted(acknowledge, accepted)
    refuseUsedCodes(await tx.product.findMany(), data)
    // The id comes from the reference, so two simultaneous creations collide. It may still be
    // taken by a product whose reference was changed since: then the next one is used.
    const key = normalizeReference(data.sku) || data.sku
    let id = contentId('product', key)
    for (let n = 1; await tx.product.findUnique({ where: { id } }); n++) id = contentId('product', key, String(n))
    let product = await tx.product.create({ data: { id, ...data } })
    for (const s of stock) {
      product = (await applyStockChange(tx, {
        productId: id, quantity: s.quantity, type: 'IN', location: s.location, userId: principal.user.id,
        reason: 'Stock initial du nouveau produit', reference: `${INVENTORY_REFERENCE}${contentId('inventory', row.id)}`, source: sourceOf(principal),
      })).product
    }
    return { status: 'CONFIRMED', productId: id, name: product.name, sku: product.sku, ...stockView(product) }
  })
}

export type ProductEditInput = { productId: string; name?: string; sku?: string; brand?: string | null; model?: string | null; barcode?: string | null; purchasePrice?: number }

export async function previewProductEdit({ productId, purchasePrice, ...rest }: ProductEditInput, principal: Principal) {
  // The preview shows the current purchase price.
  if (purchasePrice !== undefined && !principal.scopes.includes('costs:read')) throw new ScopeError(['costs:read'])
  checkBarcode(rest.barcode)
  const products = await loadProducts()
  const product = isObjectId(productId) ? products.find((p) => p.id === productId) : undefined
  if (!product) throw new ToolError('PRODUCT_NOT_FOUND', 'Unknown productId. Use search_products or identify_product first.')

  const wanted: Partial<Values> = { ...rest, ...(purchasePrice !== undefined ? { basePrice: money(purchasePrice) } : {}) }
  const changed = FIELDS.filter((f) => wanted[f] !== undefined && (wanted[f] || null) !== (product[f] || null))
  if (!changed.length) throw new ToolError('NOTHING_TO_CHANGE', 'The product already has these values. For quantities use preview_inventory.')
  const pick = (from: Partial<Values>) => Object.fromEntries(changed.map((f) => [f, f === 'basePrice' ? from[f] : from[f] || null])) as Partial<Values>
  const [before, after] = [pick(product), pick(wanted)]
  refuseUsedCodes(products, after, product.id)

  const similar = await similarTo(products, { name: after.name, model: after.model, sku: after.sku }, product.id)
  const warnings = [
    ...(similar.length ? [similarWarning(similar)] : []),
    ...(after.sku ? [{ code: 'REFERENCE_CHANGE', requiresAcknowledgement: true, message: 'ElectroDarna orders find the product by its reference (SKU). It must be changed there too, otherwise its orders no longer reach this stock.' }] : []),
  ]
  const payload: Edit = { productId, name: product.name, before, after, acknowledge: warnings.map((w) => w.code) }
  const preview = await createPreview({
    kind: KINDS.EDIT, principal, title: `Modifier — ${product.name}`, payload,
    summary: {
      codes: changed.map((f) => ({ name: product.name, field: f, before: text(before[f]), after: text(after[f]) })),
      similar: similar.map((p) => `${p.name} (${p.sku})`),
      warnings: payload.acknowledge,
    },
  })
  return {
    status: 'READY', ...preview, productChanged: false, productId, name: product.name,
    changes: changed.map((f) => ({ field: outside(f), previous: before[f], new: after[f] })),
    warnings,
    nextStep: 'Show previous and new values. Call confirm_product_edit only after the user clearly says yes.',
  }
}

export function confirmProductEdit(previewId: string, accepted: boolean, principal: Principal) {
  return confirmPreview(previewId, KINDS.EDIT, principal, 'confirm_product_edit', async (tx: Prisma.TransactionClient, row) => {
    const { productId, name, before, after, acknowledge } = row.payload as unknown as Edit
    requireAccepted(acknowledge, accepted)
    const products = await tx.product.findMany()
    const product = products.find((p) => p.id === productId)
    if (!product) throw new ToolError('STALE_PREVIEW', `"${name}" was deleted since the preview. Nothing was changed.`)
    const changed = FIELDS.filter((f) => f in after)
    if (changed.some((f) => (product[f] || null) !== (before[f] || null))) {
      throw new ToolError('STALE_PREVIEW', `"${name}" was edited since the preview. Nothing was changed. Create a new preview.`)
    }
    refuseUsedCodes(products, after, productId)
    await tx.product.update({ where: { id: productId }, data: after })
    return { status: 'CONFIRMED', productId, name: after.name ?? product.name, changes: changed.map((f) => ({ field: outside(f), previous: before[f], new: after[f] })) }
  })
}

export const PRODUCT_PREVIEWS = [KINDS.NEW, KINDS.EDIT]
