import type { Product } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { defineTool, dateArg, locationArg, pageArgs, productArgs } from '@/lib/mcp/tool'
import { getPurchaseLines, loadProducts, productSummary, resolveProduct } from '@/lib/mcp/catalog'
import { getProductSales, stockValue } from '@/lib/mcp/sales-data'
import { CURRENCY, LOCATION_NAMES, money, pageInfo, paginate } from '@/lib/mcp/format'
import { addDays, lastDays, localDate, startOfDay } from '@/lib/mcp/time'
import { confirmInventory, pendingInventories, previewInventory } from '@/lib/mcp/inventory'
import { confirmTransfer, previewTransfer } from '@/lib/mcp/stock-operations'
import { cancelPreview } from '@/lib/mcp/previews'
import { movementView } from '@/lib/mcp/tools/products'

const scopeOf = z.enum(['STORE', 'WAREHOUSE', 'TOTAL'])
const quantityIn = (p: Product, where: z.infer<typeof scopeOf>) =>
  where === 'STORE' ? p.quantity : where === 'WAREHOUSE' ? p.warehouseQuantity : p.quantity + p.warehouseQuantity
const daysArg = (d: number) => z.number().int().min(1).max(365).default(d)
const reasonArg = z.string().trim().min(3).max(200).describe('Why, in the user’s words. Ask if not given.')
const changeArg = z.object({ action: z.enum(['SET', 'ADD', 'REMOVE']), quantity: z.number().int().min(0).max(100_000) })
const previewIdArg = z.object({ previewId: z.string().min(1).max(100) })

export const stockTools = [
  defineTool({
    name: 'get_low_stock_products',
    title: 'Produits bientôt épuisés',
    description: 'Products still in stock but nearly finished ("المنتجات اللي قربو يساليو"). By default, 5 units or fewer in the stores, the same rule as the dashboard; warehouse stock is shown so you can suggest a transfer.',
    input: z.object({ threshold: z.number().int().min(1).max(1000).default(5), location: scopeOf.default('STORE'), ...pageArgs }),
    scopes: ['stock:read'],
    run: async ({ threshold, location, page, pageSize }, { principal }) => {
      const low = (await loadProducts()).filter((p) => quantityIn(p, location) > 0 && quantityIn(p, location) <= threshold)
      low.sort((a, b) => quantityIn(a, location) - quantityIn(b, location))
      const { items, pagination } = paginate(low, page, pageSize)
      return { threshold, location, products: items.map((p) => productSummary(p, principal.scopes)), pagination }
    },
  }),

  defineTool({
    name: 'get_out_of_stock_products',
    title: 'Produits en rupture',
    description: 'Products with no unit left. By default nowhere at all (stores + warehouse); use STORE for products missing in the stores only.',
    input: z.object({ location: scopeOf.default('TOTAL'), ...pageArgs }),
    scopes: ['stock:read'],
    run: async ({ location, page, pageSize }, { principal }) => {
      const { items, pagination } = paginate((await loadProducts()).filter((p) => quantityIn(p, location) <= 0), page, pageSize)
      return { location, products: items.map((p) => productSummary(p, principal.scopes)), pagination }
    },
  }),

  defineTool({
    name: 'get_stock_value',
    title: 'Valeur du stock',
    description: 'Total value of the stock at purchase price, per location ("عطيني قيمة الستوك كامل").',
    input: z.object({}),
    scopes: ['stock:read', 'costs:read'],
    run: async () => ({ ...stockValue(await loadProducts()), currency: CURRENCY }),
  }),

  defineTool({
    name: 'get_stock_movements',
    title: 'Mouvements de stock',
    description: 'Stock movements, newest first: entries (IN), exits (OUT), corrections (ADJUSTMENT) and transfers, with user and reason.',
    input: z.object({
      ...productArgs,
      type: z.enum(['IN', 'OUT', 'ADJUSTMENT', 'TRANSFER']).optional(),
      location: locationArg.optional(),
      from: dateArg.optional(),
      to: dateArg.optional(),
      ...pageArgs,
    }),
    scopes: ['stock:read'],
    run: async (a) => {
      const product = a.productId || a.query ? await resolveProduct(a) : null
      const where = {
        ...(product ? { productId: product.id } : {}),
        ...(a.type ? { type: a.type } : {}),
        ...(a.location ? { location: a.location } : {}),
        ...(a.from || a.to ? { date: { ...(a.from ? { gte: startOfDay(a.from) } : {}), ...(a.to ? { lt: startOfDay(addDays(a.to, 1)) } : {}) } } : {}),
      }
      const [rows, total] = await Promise.all([
        prisma.stockMovement.findMany({
          where, orderBy: { date: 'desc' }, skip: (a.page - 1) * a.pageSize, take: a.pageSize,
          include: { user: { select: { name: true } }, product: { select: { id: true, name: true, sku: true } } },
        }),
        prisma.stockMovement.count({ where }),
      ])
      return { movements: rows.map(movementView), pagination: pageInfo(total, a.page, a.pageSize) }
    },
  }),

  defineTool({
    name: 'get_dead_stock',
    title: 'Stock dormant',
    description: 'Products in stock with no sale at all during the last N days ("المنتجات اللي ما تباعوش هادي 30 يوم"). Products created during the period are left out.',
    input: z.object({ days: daysArg(30), ...pageArgs }),
    scopes: ['stock:read'],
    run: async ({ days, page, pageSize }, { principal, can }) => {
      const period = lastDays(days)
      const [products, sales] = await Promise.all([loadProducts(), getProductSales()])
      const unsold = products.filter((p) => {
        const last = sales.get(p.id)?.lastSoldAt
        return p.quantity + p.warehouseQuantity > 0 && (!last || last < period.gte)
      })
      const dead = unsold.filter((p) => p.createdAt < period.gte).map((p) => ({ p, value: money((p.quantity + p.warehouseQuantity) * p.basePrice) }))
      dead.sort((a, b) => b.value - a.value)
      const { items, pagination } = paginate(dead, page, pageSize)
      return {
        period: { from: period.from, to: period.to },
        products: items.map(({ p, value }) => {
          const last = sales.get(p.id)?.lastSoldAt
          return { ...productSummary(p, principal.scopes), lastSoldAt: last ? localDate(last) : null, neverSold: !last, ...(can('costs:read') ? { stockValue: value } : {}) }
        }),
        ...(can('costs:read') ? { totalValue: money(dead.reduce((s, d) => s + d.value, 0)), currency: CURRENCY } : {}),
        excludedRecentProducts: unsold.length - dead.length,
        pagination,
      }
    },
  }),

  defineTool({
    name: 'get_best_selling_products',
    title: 'Meilleures ventes',
    description: 'Products that sold the most units over the last N days, counting store sales, credit sales and ElectroDarna orders.',
    input: z.object({ days: daysArg(30), ...pageArgs }),
    scopes: ['stock:read', 'reports:read'],
    run: async ({ days, page, pageSize }, { principal, can }) => {
      const period = lastDays(days)
      const [products, sales] = await Promise.all([loadProducts(), getProductSales({ gte: period.gte, lt: period.lt })])
      const ranked = products.filter((p) => (sales.get(p.id)?.units ?? 0) > 0).sort((a, b) => sales.get(b.id)!.units - sales.get(a.id)!.units)
      const { items, pagination } = paginate(ranked, page, pageSize)
      return {
        period: { from: period.from, to: period.to },
        products: items.map((p) => {
          const s = sales.get(p.id)!
          return {
            ...productSummary(p, principal.scopes),
            unitsSold: s.units, storeUnits: s.cashUnits, creditUnits: s.creditUnits, electroDarnaUnits: s.externalUnits,
            revenue: money(s.cashRevenue + s.creditRevenue),
            ...(can('financial:read') ? { grossProfitOnStoreSales: money(s.cashProfit), grossProfitOnCreditSales: s.creditUnits > 0 && s.creditUnitsWithoutCost === s.creditUnits ? null : money(s.creditProfit) } : {}),
          }
        }),
        note: 'revenue excludes ElectroDarna orders: their price is not sent to this app.',
        currency: CURRENCY,
        pagination,
      }
    },
  }),

  defineTool({
    name: 'get_slow_moving_products',
    title: 'Produits à rotation lente',
    description: 'Products that do sell, but slowly: at the pace of the last N days their stock would last longer than minDaysOfStock. For products with no sale at all use get_dead_stock.',
    input: z.object({ days: daysArg(60), minDaysOfStock: z.number().int().min(7).max(3650).default(90), ...pageArgs }),
    scopes: ['stock:read'],
    run: async ({ days, minDaysOfStock, page, pageSize }, { principal }) => {
      const period = lastDays(days)
      const [products, sales] = await Promise.all([loadProducts(), getProductSales({ gte: period.gte, lt: period.lt })])
      const slow = products
        .map((p) => ({ p, units: sales.get(p.id)?.units ?? 0, stock: p.quantity + p.warehouseQuantity }))
        .filter((x) => x.units > 0 && x.stock > 0)
        .map((x) => ({ ...x, daysOfStock: Math.round((x.stock / x.units) * days) }))
        .filter((x) => x.daysOfStock >= minDaysOfStock)
        .sort((a, b) => b.daysOfStock - a.daysOfStock)
      const { items, pagination } = paginate(slow, page, pageSize)
      return { period: { from: period.from, to: period.to }, products: items.map((x) => ({ ...productSummary(x.p, principal.scopes), unitsSold: x.units, daysOfStockLeft: x.daysOfStock })), pagination }
    },
  }),

  defineTool({
    name: 'get_inventory_summary',
    title: 'Résumé du stock',
    description: 'Overview of the inventory: number of products and units per location, out of stock and low stock counts, value.',
    input: z.object({}),
    scopes: ['stock:read'],
    run: async (_args, { can }) => {
      const products = await loadProducts()
      const store = products.reduce((s, p) => s + p.quantity, 0)
      const warehouse = products.reduce((s, p) => s + p.warehouseQuantity, 0)
      return {
        productCount: products.length,
        units: { total: store + warehouse, store, warehouse },
        outOfStockEverywhere: products.filter((p) => p.quantity + p.warehouseQuantity <= 0).length,
        outOfStockInStoresButInWarehouse: products.filter((p) => p.quantity <= 0 && p.warehouseQuantity > 0).length,
        lowInStores: products.filter((p) => p.quantity > 0 && p.quantity <= 5).length,
        stockValue: can('costs:read') ? { ...stockValue(products), currency: CURRENCY } : null,
      }
    },
  }),

  defineTool({
    name: 'get_warehouse_stock',
    title: 'Stock par emplacement',
    description: 'Products available in one location: WAREHOUSE (entrepôt, "المخزن", "الديبو") or STORE (magasins, "المحل", "الحانوت").',
    input: z.object({ location: locationArg.default('WAREHOUSE'), ...pageArgs }),
    scopes: ['stock:read'],
    run: async ({ location, page, pageSize }, { principal, can }) => {
      const list = (await loadProducts()).filter((p) => quantityIn(p, location) > 0).sort((a, b) => quantityIn(b, location) - quantityIn(a, location))
      const { items, pagination } = paginate(list, page, pageSize)
      return {
        location: { location, name: LOCATION_NAMES[location] },
        units: list.reduce((s, p) => s + quantityIn(p, location), 0),
        ...(can('costs:read') ? { value: money(list.reduce((s, p) => s + quantityIn(p, location) * p.basePrice, 0)), currency: CURRENCY } : {}),
        products: items.map((p) => productSummary(p, principal.scopes)),
        pagination,
      }
    },
  }),

  defineTool({
    name: 'get_restock_recommendations',
    title: 'Que faut-il racheter ?',
    description: 'What to buy ("شنو خاصني نشري هاد السيمانة؟"): products whose stock will not cover coverDays at the pace they sold over the last N days. An estimate from past sales only; it ignores season, promotions and goods on the way.',
    input: z.object({ days: daysArg(30).describe('Sales period used.'), coverDays: z.number().int().min(1).max(180).default(14), ...pageArgs }),
    scopes: ['stock:read', 'reports:read'],
    run: async ({ days, coverDays, page, pageSize }, { principal, can }) => {
      const period = lastDays(days)
      const [products, sales] = await Promise.all([loadProducts(), getProductSales({ gte: period.gte, lt: period.lt })])
      const needs = products
        .map((p) => {
          const units = sales.get(p.id)?.units ?? 0
          const stock = p.quantity + p.warehouseQuantity
          const perDay = units / days
          return { p, units, perDay, suggested: Math.ceil(perDay * coverDays - stock), daysLeft: perDay > 0 ? Math.floor(stock / perDay) : null }
        })
        .filter((x) => x.units > 0 && x.suggested > 0)
        .sort((a, b) => a.daysLeft! - b.daysLeft! || b.units - a.units)
      const { items, pagination } = paginate(needs, page, pageSize)
      const purchases = can('suppliers:read') ? await getPurchaseLines({ productIds: items.map((x) => x.p.id) }) : []
      return {
        period: { from: period.from, to: period.to },
        coverDays,
        products: items.map((x) => ({
          ...productSummary(x.p, principal.scopes),
          unitsSold: x.units,
          averagePerDay: money(x.perDay),
          daysOfStockLeft: x.daysLeft,
          suggestedQuantity: x.suggested,
          ...(can('costs:read') ? { estimatedCost: money(x.suggested * x.p.basePrice) } : {}),
          ...(can('suppliers:read') ? { lastSupplier: purchases.find((l) => l.productId === x.p.id)?.supplierName ?? null } : {}),
        })),
        ...(can('costs:read') ? { estimatedTotalCost: money(needs.reduce((s, x) => s + x.suggested * x.p.basePrice, 0)), currency: CURRENCY } : {}),
        pagination,
      }
    },
  }),

  defineTool({
    name: 'preview_inventory',
    title: 'Préparer un inventaire',
    description:
      'Step 1 of a physical inventory or a stock correction, for one or many products. magasins = stores (المحل، الحانوت، الماگازان, l7anout). entrepot = warehouse (المخزن، الديبو، لمخزن, makhzen, dépôt). SET = exact quantity there now: "كاينين 3", "بقات وحدة" = 1, "بقاو جوج" = 2, "ما بقا والو / تسالا" = 0. ADD = "زيد 2", "دخلو 5". REMOVE = "نقص 1", "حيد جوج", "تهرسات وحدة". Fill only the locations the user named; the other one is never modified. If no location or no number was said, ask. Units going from one location to the other are a transfer, not this tool. A sale is not a REMOVE. Stock is NOT modified yet.',
    input: z.object({
      items: z
        .array(
          z.object({
            productId: z.string().describe('From identify_product or search_products, never guessed.'),
            magasins: changeArg.optional().describe('Only if the user named the stores.'),
            entrepot: changeArg.optional().describe('Only if the user named the warehouse.'),
            userWords: z.string().trim().min(1).max(200).describe('What the user said for this product, word for word. The admin sees it next to the change.'),
            model: z.string().trim().min(3).max(60).optional().describe('Model read on the label, to find the product next time. Only after the user confirmed that the label is this product.'),
            barcode: z.string().trim().max(14).optional().describe('Barcode digits read on the label. Same condition.'),
            replace: z.boolean().optional().describe('True if the user said this replaces an earlier change of the same product in this inventory.'),
          })
        )
        .min(1)
        .max(50),
      addToPreviewId: z.string().max(100).optional().describe('previewId of the inventory in progress, to add products to it. A new previewId is returned and the approval starts again.'),
    }),
    scopes: ['stock:write'],
    effect: 'draft',
    run: async (args, { principal }) => previewInventory(args, principal),
  }),

  defineTool({
    name: 'confirm_inventory',
    title: 'Appliquer l’inventaire',
    description: 'Step 2: applies a previewed inventory, all lines or none. Only after the user explicitly said yes. Refused if an exact count is outdated by a sale or an order. Safe to repeat.',
    input: previewIdArg.extend({ acknowledgeWarnings: z.boolean().default(false).describe('True only if the user accepted the warnings that have requiresAcknowledgement.') }),
    scopes: ['stock:write'],
    effect: 'commit',
    run: async ({ previewId, acknowledgeWarnings }, { principal }) => {
      const { result, alreadyProcessed } = await confirmInventory(previewId, acknowledgeWarnings, principal)
      return { ...(result as object), alreadyProcessed }
    },
  }),

  defineTool({
    name: 'get_pending_inventories',
    title: 'Inventaires en attente',
    description: 'Inventories the user prepared but did not apply yet, and whether an admin approved them. Use it to continue one from another conversation.',
    input: z.object({}),
    scopes: ['stock:read'],
    run: async (_args, { principal }) => pendingInventories(principal),
  }),

  defineTool({
    name: 'preview_warehouse_transfer',
    title: 'Préparer un transfert',
    description: 'Step 1 of moving units between the warehouse and the stores. destination STORE = entrepôt (المخزن، الديبو) → magasins (المحل، الحانوت), WAREHOUSE = the opposite. Stock is NOT modified.',
    input: z.object({
      destination: locationArg,
      reason: reasonArg,
      items: z.array(z.object({ productId: z.string(), quantity: z.number().int().positive().max(1_000_000) })).min(1).max(50),
    }),
    scopes: ['stock:write'],
    effect: 'draft',
    run: async (args, { principal }) => previewTransfer(args, principal),
  }),

  defineTool({
    name: 'confirm_warehouse_transfer',
    title: 'Effectuer le transfert',
    description: 'Step 2: performs a previewed transfer. Only after the user explicitly said yes. Refused if the source no longer has enough units.',
    input: previewIdArg,
    scopes: ['stock:write'],
    effect: 'commit',
    run: async ({ previewId }, { principal }) => {
      const { result, alreadyProcessed } = await confirmTransfer(previewId, principal)
      return { ...(result as object), alreadyProcessed }
    },
  }),

  defineTool({
    name: 'cancel_stock_preview',
    title: 'Annuler une opération de stock en attente',
    description: 'Cancel an inventory or transfer preview that was not confirmed. Stock is not modified.',
    input: previewIdArg,
    scopes: ['stock:write'],
    effect: 'draft',
    run: async ({ previewId }, { principal }) => cancelPreview(previewId, ['INVENTORY', 'WAREHOUSE_TRANSFER'], principal.user.id),
  }),
]
