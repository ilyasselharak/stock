import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { defineTool, pageArgs, productArgs } from '@/lib/mcp/tool'
import {
  averagePrice, getPurchaseLines, getSoldPrices, hiddenFields, loadProducts, productSummary, resolveProduct, stockView, unitProfit,
} from '@/lib/mcp/catalog'
import { ToolError } from '@/lib/mcp/errors'
import { cancelPreview } from '@/lib/mcp/previews'
import { PRODUCT_PREVIEWS, confirmNewProduct, confirmProductEdit, previewNewProduct, previewProductEdit } from '@/lib/mcp/product-editor'
import { identifyProduct } from '@/lib/mcp/identify'
import { searchProducts } from '@/lib/mcp/search'
import { CURRENCY, paginate } from '@/lib/mcp/format'
import { getProductSales } from '@/lib/mcp/sales-data'
import { lastDays, localDate } from '@/lib/mcp/time'

const NO_LIST_PRICE = 'The app stores no list selling price: the price is entered at each sale. lastSoldPrice is the most recent real one.'

const nameArg = z.string().trim().min(3).max(200)
const codeArg = z.string().trim().min(2).max(60)
const barcodeArg = z.string().trim().max(14).describe('Digits under the bars, exactly as read.')
const priceArg = z.number().min(0).max(1_000_000)
const previewIdArg = z.object({ previewId: z.string().max(100) })
const confirmArg = previewIdArg.extend({ acknowledgeWarnings: z.boolean().default(false).describe('True only if the user accepted the warnings that have requiresAcknowledgement.') })
const quantityArg = z.number().int().min(0).max(100_000)

export const productTools = [
  defineTool({
    name: 'search_products',
    title: 'Chercher des produits',
    description:
      'Find products by name, SKU/reference, brand, category or size, in French, Arabic, Darija or Arabizi, with spelling variations. Use it first to get a productId. Examples: "دايكو 105 لتر", "ماكينة التصبين 7 كيلو", "Itimat 45L", "frigo". Sizes and references match exactly: 45L never returns 60L. If several products match, ask the user which one. For a photo or a label, use identify_product.',
    input: z.object({ query: z.string().trim().min(1).max(200), inStockOnly: z.boolean().default(false), ...pageArgs }),
    scopes: ['products:read'],
    run: async ({ query, inStockOnly, page, pageSize }, { principal }) => {
      const hits = searchProducts(await loadProducts(), query).filter((h) => !inStockOnly || h.product.quantity + h.product.warehouseQuantity > 0)
      const { items, pagination } = paginate(hits, page, pageSize)
      return {
        query,
        products: items.map((h) => ({ ...productSummary(h.product, principal.scopes), matchScore: h.score, exactMatch: h.exact })),
        pagination,
      }
    },
  }),

  defineTool({
    name: 'identify_product',
    title: 'Identifier un produit (photo, étiquette)',
    description:
      'Find the product of a photo, label, model number or barcode. Read the label yourself and send what is printed, exactly; leave out what you cannot read, never complete or correct a code. IDENTIFIED: one certain product. NEEDS_CHOICE: show the candidates and ask the user, even if there is only one. NOT_FOUND: ask for a photo of the label or the name; never use the nearest product. If the user says it is new, use preview_product.',
    input: z.object({
      model: z.string().trim().max(80).optional().describe('Model number, e.g. RT38K5400S8.'),
      reference: z.string().trim().max(80).optional().describe('Another reference or SKU, if any.'),
      barcode: z.string().trim().max(30).optional().describe('Digits under the bars.'),
      brand: z.string().trim().max(60).optional(),
      category: z.string().trim().max(60).optional().describe('What the photo shows, e.g. réfrigérateur, ثلاجة.'),
      capacity: z.string().trim().max(30).optional().describe('With its unit, e.g. 384L, 7kg, 43 pouces.'),
      labelText: z.string().trim().max(2000).optional().describe('All the text of the label, as printed.'),
    }),
    scopes: ['products:read'],
    run: async (input, { principal }) => {
      if (!Object.values(input).some(Boolean)) throw new ToolError('INVALID_INPUT', 'Send at least one thing read on the label or seen on the photo.')
      const [products, lines] = await Promise.all([loadProducts(), getPurchaseLines({})])
      const { status, hits, misreadBarcode } = identifyProduct(products, lines, input)
      const candidates = hits.map((h) => ({ ...productSummary(h.product, principal.scopes), model: h.product.model, barcode: h.product.barcode, matchedOn: h.matchedOn, ...(h.conflicts.length ? { doesNotMatch: h.conflicts } : {}) }))
      return {
        status,
        ...(status === 'IDENTIFIED' ? { product: candidates[0] } : { candidates }),
        ...(misreadBarcode ? { misreadBarcode, barcodeNote: 'The check digit is wrong: a digit was misread. The barcode was ignored.' } : {}),
      }
    },
  }),

  defineTool({
    name: 'get_product_details',
    title: 'Fiche produit',
    description:
      'Everything known about one product: purchase price, last real selling price, margin, stock per location, supplier and last purchase. Null means the app does not record it; hiddenFields lists values this user may not see. Never guess either.',
    input: z.object(productArgs),
    scopes: ['products:read'],
    run: async (args, { principal, can }) => {
      const p = await resolveProduct(args)
      const [sold, purchases] = await Promise.all([
        can('prices:read') ? getSoldPrices([p.id]) : new Map(),
        can('costs:read') || can('suppliers:read') ? getPurchaseLines({ productIds: [p.id] }) : [],
      ])
      const last = sold.get(p.id)?.[0] ?? null
      const lastPurchase = purchases[0] ?? null
      const profit = can('costs:read') && can('financial:read') ? unitProfit(last?.price ?? null, p.basePrice) : { grossProfitPerUnit: null, grossMarginPercent: null }
      return {
        productId: p.id,
        name: p.name,
        sku: p.sku,
        brand: p.brand,
        barcode: p.barcode ?? purchases.find((x) => x.barcode)?.barcode ?? null,
        model: p.model,
        category: null,
        purchasePrice: can('costs:read') ? p.basePrice : null,
        sellingPrice: null,
        lastSoldPrice: last?.price ?? null,
        lastSoldAt: last ? localDate(last.date) : null,
        wholesalePrice: null,
        minimumSellingPrice: null,
        ...profit,
        profitBasis: 'lastSoldPrice - purchasePrice',
        ...(can('stock:read')
          ? { ...stockView(p), availableStock: p.quantity + p.warehouseQuantity, physicalStock: p.quantity + p.warehouseQuantity }
          : { availableStock: null, physicalStock: null }),
        reservedStock: null,
        supplier: can('suppliers:read') && lastPurchase ? { supplierId: lastPurchase.supplierId, name: lastPurchase.supplierName } : null,
        lastPurchaseDate: can('costs:read') && lastPurchase ? localDate(lastPurchase.invoiceDate) : null,
        lastPurchasePrice: can('costs:read') && lastPurchase ? { ht: lastPurchase.unitCostHT, ttc: lastPurchase.unitCostTTC } : null,
        imageUrl: p.imageUrl,
        status: null,
        updatedAt: p.updatedAt,
        currency: CURRENCY,
        hiddenFields: hiddenFields(principal.scopes, {
          'costs:read': ['purchasePrice', 'lastPurchaseDate', 'lastPurchasePrice'],
          'prices:read': ['lastSoldPrice', 'lastSoldAt'],
          'financial:read': ['grossProfitPerUnit', 'grossMarginPercent'],
          'stock:read': ['availableStock', 'physicalStock', 'locations'],
          'suppliers:read': ['supplier'],
        }),
        notes: [NO_LIST_PRICE, 'Orders from ElectroDarna leave the stock immediately, so no stock is reserved.'],
      }
    },
  }),

  defineTool({
    name: 'get_product_price',
    title: 'Prix d’un produit',
    description:
      'Live prices of one product. Use for "شحال الثمن ديال…", "شحال شرينا…", "combien coûte…". lastSoldPrice is what customers really paid last time; purchasePrice is what the shop pays. Say clearly which one you are giving.',
    input: z.object(productArgs),
    scopes: ['prices:read'],
    run: async (args, { principal, can }) => {
      const p = await resolveProduct(args)
      const sold = (await getSoldPrices([p.id])).get(p.id) ?? []
      const recent = sold.filter((s) => s.date >= lastDays(30).gte)
      return {
        productId: p.id,
        name: p.name,
        sku: p.sku,
        sellingPrice: null,
        lastSoldPrice: sold[0]?.price ?? null,
        lastSoldAt: sold[0] ? localDate(sold[0].date) : null,
        averageSoldPriceLast30Days: averagePrice(recent),
        lowestSoldPriceLast30Days: recent.length ? Math.min(...recent.map((s) => s.price)) : null,
        highestSoldPriceLast30Days: recent.length ? Math.max(...recent.map((s) => s.price)) : null,
        purchasePrice: can('costs:read') ? p.basePrice : null,
        currency: CURRENCY,
        hiddenFields: hiddenFields(principal.scopes, { 'costs:read': ['purchasePrice'] }),
        note: NO_LIST_PRICE,
      }
    },
  }),

  defineTool({
    name: 'get_product_stock',
    title: 'Stock d’un produit',
    description: 'Live stock of one product in each location: Magasins (both stores together) and Entrepôt (warehouse). Use for "شحال بقا عندي فالستوك ديال…".',
    input: z.object(productArgs),
    scopes: ['stock:read'],
    run: async (args) => {
      const p = await resolveProduct(args)
      return { productId: p.id, name: p.name, sku: p.sku, ...stockView(p), reservedStock: null, note: 'The two stores are counted together by the app.' }
    },
  }),

  defineTool({
    name: 'get_product_history',
    title: 'Historique d’un produit',
    description: 'History of one product: purchases and their prices, suppliers, real selling prices, stock movements and last inventory. Purchases exist only since invoices are recorded through this integration.',
    input: z.object({ ...productArgs, limit: z.number().int().min(1).max(50).default(15).describe('Entries per section.') }),
    scopes: ['products:read'],
    run: async (args, { principal, can }) => {
      const p = await resolveProduct(args)
      const [sold, purchases, movements, inventory] = await Promise.all([
        can('prices:read') ? getSoldPrices([p.id]) : new Map(),
        can('costs:read') || can('suppliers:read') ? getPurchaseLines({ productIds: [p.id] }) : [],
        can('stock:read')
          ? prisma.stockMovement.findMany({ where: { productId: p.id }, orderBy: { date: 'desc' }, take: args.limit, include: { user: { select: { name: true } } } })
          : [],
        can('stock:read') ? prisma.stockMovement.findFirst({ where: { productId: p.id, type: 'ADJUSTMENT' }, orderBy: { date: 'desc' } }) : null,
      ])
      const suppliers = new Map(purchases.map((x) => [x.supplierId, x.supplierName]))
      return {
        productId: p.id,
        name: p.name,
        sku: p.sku,
        purchases: can('costs:read')
          ? purchases.slice(0, args.limit).map((x) => ({
              date: localDate(x.invoiceDate), invoiceId: x.invoiceId, invoiceNumber: x.invoiceNumber,
              supplier: can('suppliers:read') ? x.supplierName : null, quantity: x.quantity, unitCostHT: x.unitCostHT, unitCostTTC: x.unitCostTTC,
              purchasePriceBefore: x.previousBasePrice, purchasePriceAfter: x.newBasePrice,
            }))
          : null,
        suppliers: can('suppliers:read') ? [...suppliers].map(([supplierId, name]) => ({ supplierId, name })) : null,
        soldPrices: can('prices:read') ? (sold.get(p.id) ?? []).slice(0, args.limit).map((s: { date: Date; price: number; quantity: number }) => ({ date: localDate(s.date), price: s.price, quantity: s.quantity })) : null,
        movements: can('stock:read') ? movements.map(movementView) : null,
        lastInventoryUpdate: inventory ? movementView(inventory) : null,
        currency: CURRENCY,
        hiddenFields: hiddenFields(principal.scopes, { 'costs:read': ['purchases'], 'suppliers:read': ['suppliers'], 'prices:read': ['soldPrices'], 'stock:read': ['movements', 'lastInventoryUpdate'] }),
      }
    },
  }),

  defineTool({
    name: 'compare_products',
    title: 'Comparer des produits',
    description: 'Compare 2 to 10 products side by side: purchase price, real selling price, stock, units sold and profit per unit.',
    input: z.object({ productIds: z.array(z.string()).min(2).max(10), days: z.number().int().min(1).max(365).default(90).describe('Sales period.') }),
    scopes: ['products:read'],
    run: async ({ productIds, days }, { principal, can }) => {
      const products = await Promise.all([...new Set(productIds)].map((productId) => resolveProduct({ productId })))
      const period = lastDays(days)
      const [sold, sales] = await Promise.all([
        can('prices:read') ? getSoldPrices(products.map((p) => p.id)) : new Map(),
        can('reports:read') ? getProductSales({ gte: period.gte, lt: period.lt }) : new Map(),
      ])
      return {
        salesPeriod: { from: period.from, to: period.to },
        products: products.map((p) => {
          const last = sold.get(p.id)?.[0]?.price ?? null
          return {
            ...productSummary(p, principal.scopes),
            lastSoldPrice: last,
            unitsSold: can('reports:read') ? sales.get(p.id)?.units ?? 0 : null,
            ...(can('costs:read') && can('financial:read') ? unitProfit(last, p.basePrice) : { grossProfitPerUnit: null, grossMarginPercent: null }),
          }
        }),
        currency: CURRENCY,
        hiddenFields: hiddenFields(principal.scopes, { 'costs:read': ['purchasePrice'], 'prices:read': ['lastSoldPrice'], 'reports:read': ['unitsSold'], 'financial:read': ['grossProfitPerUnit', 'grossMarginPercent'], 'stock:read': ['totalStock'] }),
      }
    },
  }),

  defineTool({
    name: 'preview_product',
    title: 'Préparer un nouveau produit',
    description:
      'Step 1 of creating a product ("زيد منتج جديد", "créer un produit"). First use identify_product or search_products: it may already exist. Take the values from the user or the label, never invent a reference, price or quantity. A used reference, model or barcode is refused, similar products are listed for the user to check. Nothing is created yet.',
    input: z.object({
      name: nameArg.describe('Like the other products: brand, type, size. E.g. "Samsung Machine à laver 7kg".'),
      sku: codeArg.optional().describe('Shop reference. If the user gives none, the model is used.'),
      brand: z.string().trim().max(80).optional(),
      model: codeArg.optional().describe('Model printed on the label.'),
      barcode: barcodeArg.optional(),
      purchasePrice: priceArg.optional().describe('What the shop pays for one, in MAD (not the selling price, which the app does not store). Ask; leave out if unknown.'),
      magasins: quantityArg.optional().describe('Units in the stores now, only if the user said so.'),
      entrepot: quantityArg.optional().describe('Units in the warehouse now, only if the user said so.'),
    }),
    scopes: ['products:write'],
    effect: 'draft',
    run: async (a, { principal }) => previewNewProduct(a, principal),
  }),

  defineTool({
    name: 'confirm_product',
    title: 'Créer le produit',
    description: 'Step 2: creates the previewed product. Only after the user explicitly said yes. Safe to repeat.',
    input: confirmArg,
    scopes: ['products:write'],
    effect: 'commit',
    run: async ({ previewId, acknowledgeWarnings }, { principal }) => {
      const { result, alreadyProcessed } = await confirmNewProduct(previewId, acknowledgeWarnings, principal)
      return { ...(result as object), alreadyProcessed }
    },
  }),

  defineTool({
    name: 'preview_product_edit',
    title: 'Préparer la modification d’un produit',
    description:
      'Step 1 of editing a product ("بدل السمية", "modifie le prix d’achat"): name, reference, brand, model, barcode or purchase price. Send only what the user asked to change. Quantities are changed with preview_inventory. Nothing is changed yet.',
    input: z.object({
      productId: z.string().describe('From search_products or identify_product, never guessed.'),
      name: nameArg.optional(),
      sku: codeArg.optional().describe('Shop reference, also used by ElectroDarna orders.'),
      brand: z.string().trim().max(80).nullable().optional().describe('null removes it.'),
      model: codeArg.nullable().optional().describe('null removes it.'),
      barcode: barcodeArg.nullable().optional().describe('null removes it.'),
      purchasePrice: priceArg.optional().describe('What the shop pays, in MAD. If the user just says "price", ask: the app stores no selling price.'),
    }),
    scopes: ['products:write'],
    effect: 'draft',
    run: async (a, { principal }) => previewProductEdit(a, principal),
  }),

  defineTool({
    name: 'confirm_product_edit',
    title: 'Modifier le produit',
    description: 'Step 2: applies the previewed changes. Only after the user explicitly said yes. Safe to repeat.',
    input: confirmArg,
    scopes: ['products:write'],
    effect: 'commit',
    run: async ({ previewId, acknowledgeWarnings }, { principal }) => {
      const { result, alreadyProcessed } = await confirmProductEdit(previewId, acknowledgeWarnings, principal)
      return { ...(result as object), alreadyProcessed }
    },
  }),

  defineTool({
    name: 'cancel_product_preview',
    title: 'Annuler la demande sur un produit',
    description: 'Cancel a product creation or edit that was not confirmed. Nothing is changed.',
    input: previewIdArg,
    scopes: ['products:write'],
    effect: 'draft',
    run: async ({ previewId }, { principal }) => cancelPreview(previewId, PRODUCT_PREVIEWS, principal.user.id),
  }),
]

type Movement = {
  id: string; date: Date; type: string; quantity: number; location: string | null; reason: string | null; reference: string | null
  source: string | null; previousQuantity: number | null; newQuantity: number | null; user?: { name: string } | null; product?: { id: string; name: string; sku: string } | null
}

export function movementView(m: Movement) {
  return {
    movementId: m.id,
    date: m.date,
    type: m.type,
    // Older movements have no location: they were all in the stores.
    location: m.location ?? 'STORE',
    quantity: m.quantity,
    quantityMeaning: m.type === 'ADJUSTMENT' ? 'new stock after the adjustment' : m.type === 'TRANSFER' ? 'units moved to location' : 'units moved',
    previousQuantity: m.previousQuantity,
    newQuantity: m.newQuantity,
    reason: m.reason,
    reference: m.reference,
    user: m.user?.name ?? null,
    source: m.source,
    ...(m.product !== undefined ? { product: m.product ? { productId: m.product.id, name: m.product.name, sku: m.product.sku } : null } : {}),
  }
}
