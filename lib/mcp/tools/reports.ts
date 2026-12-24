import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { defineTool, dateArg, pageArgs, productArgs } from '@/lib/mcp/tool'
import { averagePrice, getPurchaseLines, getSoldPrices, loadProducts, resolveProduct, unitProfit, type PurchaseLine } from '@/lib/mcp/catalog'
import { NET_PROFIT_UNAVAILABLE, getProductSales, getSalesReport, stockValue } from '@/lib/mcp/sales-data'
import { ToolError } from '@/lib/mcp/errors'
import { isObjectId } from '@/lib/mcp/ids'
import { CURRENCY, money, paginate, percent } from '@/lib/mcp/format'
import { dayPeriod, isValidDate, lastDays, localDate, monthPeriod, period, weekPeriod, type Period } from '@/lib/mcp/time'
import { ACTIVE_CREDIT } from '@/lib/credit-service'
import { ACTIVE_INVOICE } from '@/lib/mcp/purchase-status'
import { findSuppliers } from '@/lib/mcp/purchases'

function checked(day: string | undefined): string | undefined {
  if (day !== undefined && !isValidDate(day)) throw new ToolError('INVALID_DATE', `${day} is not a real date.`)
  return day
}

function rangeOf(a: { from?: string; to?: string }): Period {
  const to = checked(a.to) ?? localDate()
  const from = checked(a.from) ?? monthPeriod(to.slice(0, 7)).from
  if (from > to) throw new ToolError('INVALID_DATE', 'from is after to.')
  return period(from, to)
}

const rangeArgs = {
  from: dateArg.optional().describe('First day. Default: first day of the month.'),
  to: dateArg.optional().describe('Last day, included. Default: today.'),
}

async function resolveSupplier(value: string) {
  if (isObjectId(value)) {
    const s = await prisma.supplier.findUnique({ where: { id: value } })
    if (s) return s
  }
  const found = await findSuppliers(value)
  if (found.length === 1) return found[0]
  if (!found.length) throw new ToolError('SUPPLIER_NOT_FOUND', `No supplier matches "${value}". Suppliers exist only once an invoice of theirs was recorded.`)
  throw new ToolError('AMBIGUOUS_SUPPLIER', 'Several suppliers match. Ask the user which one.', { candidates: found.slice(0, 10).map((s) => ({ supplierId: s.id, name: s.name })) })
}

const supplierArg = z.string().trim().min(1).max(150).describe('supplierId or name.')

function lineView(l: PurchaseLine) {
  return { date: l.invoiceDate.toISOString().slice(0, 10), invoiceId: l.invoiceId, invoiceNumber: l.invoiceNumber, quantity: l.quantity, unitCostHT: l.unitCostHT, unitCostTTC: l.unitCostTTC }
}

/** Latest price of each supplier for one product, cheapest first. Lines are newest first. */
function bySupplier(lines: PurchaseLine[]) {
  const map = new Map<string, PurchaseLine[]>()
  for (const l of lines) map.set(l.supplierId, [...(map.get(l.supplierId) ?? []), l])
  return [...map.values()]
    .map((list) => ({
      supplierId: list[0].supplierId,
      name: list[0].supplierName,
      lastPriceTTC: list[0].unitCostTTC,
      lastPriceHT: list[0].unitCostHT,
      lastPurchaseDate: list[0].invoiceDate.toISOString().slice(0, 10),
      lowestPriceTTC: Math.min(...list.map((l) => l.unitCostTTC)),
      unitsBought: list.reduce((s, l) => s + l.quantity, 0),
    }))
    .sort((a, b) => a.lastPriceTTC - b.lastPriceTTC)
}

export const reportTools = [
  defineTool({
    name: 'search_suppliers',
    title: 'Chercher des fournisseurs',
    description: 'Find suppliers by name; without a query, list them all. Suppliers come from recorded purchase invoices.',
    input: z.object({ query: z.string().trim().max(150).default(''), ...pageArgs }),
    scopes: ['suppliers:read'],
    run: async ({ query, page, pageSize }) => {
      const { items, pagination } = paginate(await findSuppliers(query), page, pageSize)
      return { suppliers: items.map((s) => ({ supplierId: s.id, name: s.name })), pagination }
    },
  }),

  defineTool({
    name: 'get_supplier_details',
    title: 'Fiche fournisseur',
    description: 'One supplier: number of invoices, last purchase and products bought. Phone, address and tax ids are not recorded by the app.',
    input: z.object({ supplier: supplierArg }),
    scopes: ['suppliers:read'],
    run: async ({ supplier }, { can }) => {
      const s = await resolveSupplier(supplier)
      const [invoices, lines] = await Promise.all([
        prisma.purchaseInvoice.findMany({ where: { ...ACTIVE_INVOICE, supplierId: s.id }, orderBy: { invoiceDate: 'desc' }, select: { invoiceDate: true, totalTTC: true } }),
        getPurchaseLines({ supplierId: s.id }),
      ])
      return {
        supplierId: s.id,
        name: s.name,
        phone: null,
        address: null,
        invoiceCount: invoices.length,
        lastPurchaseDate: invoices[0]?.invoiceDate.toISOString().slice(0, 10) ?? null,
        totalPurchasedTTC: can('costs:read') ? money(invoices.reduce((t, i) => t + i.totalTTC, 0)) : null,
        distinctProducts: new Set(lines.map((l) => l.productId)).size,
        currency: CURRENCY,
      }
    },
  }),

  defineTool({
    name: 'get_supplier_purchase_history',
    title: 'Achats chez un fournisseur',
    description: 'Everything bought from one supplier, line by line, newest first, with prices.',
    input: z.object({ supplier: supplierArg, ...pageArgs }),
    scopes: ['suppliers:read', 'costs:read'],
    run: async ({ supplier, page, pageSize }) => {
      const s = await resolveSupplier(supplier)
      const { items, pagination } = paginate(await getPurchaseLines({ supplierId: s.id }), page, pageSize)
      const names = new Map((await prisma.product.findMany({ where: { id: { in: items.map((l) => l.productId) } }, select: { id: true, name: true } })).map((p) => [p.id, p.name]))
      return { supplierId: s.id, name: s.name, purchases: items.map((l) => ({ productId: l.productId, productName: names.get(l.productId) ?? null, ...lineView(l) })), currency: CURRENCY, pagination }
    },
  }),

  defineTool({
    name: 'compare_supplier_prices',
    title: 'Comparer les fournisseurs',
    description: 'Which supplier is cheapest ("شكون الفورنيسور اللي كيعطيني أرخص ثمن؟"). With a product: every supplier’s latest price for it. Without: all products bought from at least two suppliers.',
    input: z.object({ ...productArgs, ...pageArgs }),
    scopes: ['suppliers:read', 'costs:read'],
    run: async (a) => {
      if (a.productId || a.query) {
        const p = await resolveProduct(a)
        const suppliers = bySupplier(await getPurchaseLines({ productIds: [p.id] }))
        return { productId: p.id, name: p.name, suppliers, cheapest: suppliers[0] ?? null, currency: CURRENCY, note: suppliers.length ? 'Ranked by latest price TTC.' : 'No purchase invoice recorded for this product yet.' }
      }
      const byProduct = new Map<string, PurchaseLine[]>()
      for (const l of await getPurchaseLines({})) byProduct.set(l.productId, [...(byProduct.get(l.productId) ?? []), l])
      const products = (await loadProducts()).flatMap((p) => {
        const suppliers = bySupplier(byProduct.get(p.id) ?? [])
        return suppliers.length < 2 ? [] : [{ productId: p.id, name: p.name, sku: p.sku, cheapest: suppliers[0].name, priceGap: money(suppliers.at(-1)!.lastPriceTTC - suppliers[0].lastPriceTTC), suppliers }]
      })
      const wins = new Map<string, number>()
      for (const p of products) wins.set(p.cheapest, (wins.get(p.cheapest) ?? 0) + 1)
      const { items, pagination } = paginate(products, a.page, a.pageSize)
      return {
        timesCheapest: [...wins].map(([name, count]) => ({ name, products: count })).sort((x, y) => y.products - x.products),
        products: items,
        currency: CURRENCY,
        note: products.length ? 'Ranked by latest price TTC.' : 'No product has been bought from two different suppliers yet.',
        pagination,
      }
    },
  }),

  defineTool({
    name: 'get_daily_sales',
    title: 'Ventes du jour',
    description: 'Sales of one day in Morocco ("شحال بعت اليوم", and "شحال ربحت اليوم؟" if profit is allowed). Profit is gross. Store and credit sales are separate; do not add them together without saying so.',
    input: z.object({ date: dateArg.optional().describe('Default: today.') }),
    scopes: ['reports:read'],
    run: async ({ date }, { can }) => salesResult(await getSalesReport(dayPeriod(checked(date)), { profit: can('financial:read'), byDay: false }), can('financial:read')),
  }),

  defineTool({
    name: 'get_weekly_sales',
    title: 'Ventes de la semaine',
    description: 'Sales of a week, Monday to Sunday, with the detail per day. Profit is gross.',
    input: z.object({ date: dateArg.optional().describe('Any day of the week wanted. Default: this week.') }),
    scopes: ['reports:read'],
    run: async ({ date }, { can }) => salesResult(await getSalesReport(weekPeriod(checked(date)), { profit: can('financial:read'), byDay: true }), can('financial:read')),
  }),

  defineTool({
    name: 'get_monthly_sales',
    title: 'Ventes du mois',
    description: 'Sales of a calendar month with the detail per day. Profit is gross.',
    input: z.object({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use YYYY-MM').optional().describe('YYYY-MM. Default: this month.') }),
    scopes: ['reports:read'],
    run: async ({ month }, { can }) => salesResult(await getSalesReport(monthPeriod(month), { profit: can('financial:read'), byDay: true }), can('financial:read')),
  }),

  defineTool({
    name: 'get_profit_report',
    title: 'Rapport de bénéfice',
    description: 'Gross profit over a period with the most profitable products. Net profit is unavailable: the app records no delivery, advertising, packaging or return costs. Always say "gross profit".',
    input: z.object(rangeArgs),
    scopes: ['financial:read'],
    run: async (a) => {
      const p = rangeOf(a)
      const [report, sales, products, invoices] = await Promise.all([
        getSalesReport(p, { profit: true, byDay: false }),
        getProductSales({ gte: p.gte, lt: p.lt }),
        loadProducts(),
        prisma.purchaseInvoice.findMany({ where: { ...ACTIVE_INVOICE, invoiceDate: { gte: new Date(`${p.from}T00:00:00Z`), lte: new Date(`${p.to}T00:00:00Z`) } }, select: { additionalCharges: true } }),
      ])
      const top = products
        .map((x) => ({ productId: x.id, name: x.name, units: sales.get(x.id)?.cashUnits ?? 0, revenue: money(sales.get(x.id)?.cashRevenue ?? 0), grossProfit: money(sales.get(x.id)?.cashProfit ?? 0), creditGrossProfit: money(sales.get(x.id)?.creditProfit ?? 0) }))
        .filter((x) => x.units > 0)
        .sort((x, y) => y.grossProfit - x.grossProfit)
      return {
        ...report,
        grossProfitDefinition: '(price sold - purchase price at the time of the sale) × quantity. storeSales and creditSales are separate; topProducts ranks store sales',
        topProducts: top.slice(0, 10),
        soldAtLoss: top.filter((x) => x.grossProfit < 0).slice(-10),
        recordedPurchaseCharges: money(invoices.reduce((s, i) => s + i.additionalCharges, 0)),
        ...NET_PROFIT_UNAVAILABLE,
        currency: CURRENCY,
      }
    },
  }),

  defineTool({
    name: 'get_product_profitability',
    title: 'Rentabilité par produit',
    description: 'Gross profit per unit and margin of products, from the average price they really sold at over the last N days and today’s purchase price. Use minUnitProfit for "المنتجات اللي عندي فيهم أكثر من 100 درهم ربح".',
    input: z.object({
      ...productArgs,
      days: z.number().int().min(1).max(365).default(90),
      minUnitProfit: z.number().optional().describe('Only products earning more than this per unit, in MAD.'),
      sortBy: z.enum(['unitProfit', 'marginPercent', 'totalProfit']).default('unitProfit'),
      ...pageArgs,
    }),
    scopes: ['financial:read', 'costs:read'],
    run: async (a) => {
      const p = lastDays(a.days)
      const products = a.productId || a.query ? [await resolveProduct(a)] : await loadProducts()
      const [sold, sales] = await Promise.all([getSoldPrices(products.map((x) => x.id), p.gte), getProductSales({ gte: p.gte, lt: p.lt })])
      const rows = products.map((x) => {
        const average = averagePrice(sold.get(x.id) ?? [])
        return {
          productId: x.id, name: x.name, sku: x.sku, purchasePrice: x.basePrice, averageSoldPrice: average, ...unitProfit(average, x.basePrice),
          unitsSold: sales.get(x.id)?.cashUnits ?? 0, recordedGrossProfit: money((sales.get(x.id)?.cashProfit ?? 0) + (sales.get(x.id)?.creditProfit ?? 0)), creditUnitsSold: sales.get(x.id)?.creditUnits ?? 0, creditUnitsWithoutCost: sales.get(x.id)?.creditUnitsWithoutCost ?? 0, stock: x.quantity + x.warehouseQuantity,
        }
      })
      const known = rows.filter((r) => r.grossProfitPerUnit !== null)
      const key = { unitProfit: 'grossProfitPerUnit', marginPercent: 'grossMarginPercent', totalProfit: 'recordedGrossProfit' }[a.sortBy] as 'grossProfitPerUnit'
      const list = a.productId || a.query ? rows : known.filter((r) => a.minUnitProfit === undefined || r.grossProfitPerUnit! > a.minUnitProfit).sort((x, y) => (y[key] ?? 0) - (x[key] ?? 0))
      const { items, pagination } = paginate(list, a.page, a.pageSize)
      return { period: { from: p.from, to: p.to }, products: items, productsWithoutData: rows.length - known.length, note: 'Products not sold in the period, or without a purchase price, have no known profit and are left out.', currency: CURRENCY, pagination }
    },
  }),

  defineTool({
    name: 'get_purchase_report',
    title: 'Rapport d’achats',
    description: 'Purchases over a period, by supplier and by product, from recorded invoices (invoice date).',
    input: z.object(rangeArgs),
    scopes: ['purchases:read'],
    run: async (a) => {
      const p = rangeOf(a)
      const invoices = await prisma.purchaseInvoice.findMany({
        where: { ...ACTIVE_INVOICE, invoiceDate: { gte: new Date(`${p.from}T00:00:00Z`), lte: new Date(`${p.to}T00:00:00Z`) } },
        include: { supplier: true, items: true },
      })
      const suppliers = new Map<string, { name: string; invoices: number; totalTTC: number }>()
      const products = new Map<string, { name: string; units: number; totalTTC: number }>()
      for (const x of invoices) {
        const s = suppliers.get(x.supplierId) ?? { name: x.supplier.name, invoices: 0, totalTTC: 0 }
        suppliers.set(x.supplierId, { ...s, invoices: s.invoices + 1, totalTTC: money(s.totalTTC + x.totalTTC) })
        for (const i of x.items) {
          const q = products.get(i.productId) ?? { name: i.productName, units: 0, totalTTC: 0 }
          products.set(i.productId, { ...q, units: q.units + i.quantity, totalTTC: money(q.totalTTC + i.totalTTC) })
        }
      }
      const sum = (f: (x: (typeof invoices)[number]) => number) => money(invoices.reduce((s, x) => s + f(x), 0))
      return {
        period: { from: p.from, to: p.to },
        invoiceCount: invoices.length,
        totalHT: sum((x) => x.totalHT),
        totalTVA: sum((x) => x.totalTVA),
        totalTTC: sum((x) => x.totalTTC),
        additionalCharges: sum((x) => x.additionalCharges),
        bySupplier: [...suppliers].map(([supplierId, v]) => ({ supplierId, ...v })).sort((x, y) => y.totalTTC - x.totalTTC),
        topProducts: [...products].map(([productId, v]) => ({ productId, ...v })).sort((x, y) => y.totalTTC - x.totalTTC).slice(0, 20),
        currency: CURRENCY,
      }
    },
  }),

  defineTool({
    name: 'get_business_summary',
    title: 'Résumé de l’activité',
    description: 'The business at a glance: sales today, this week and this month, stock alerts, stock value and customer credit still to collect.',
    input: z.object({}),
    scopes: ['reports:read', 'stock:read'],
    run: async (_a, { can }) => {
      const profit = can('financial:read')
      const [today, week, month, products, credits] = await Promise.all([
        getSalesReport(dayPeriod(), { profit, byDay: false }),
        getSalesReport(weekPeriod(), { profit, byDay: false }),
        getSalesReport(monthPeriod(), { profit, byDay: false }),
        loadProducts(),
        prisma.creditSale.findMany({ where: ACTIVE_CREDIT, select: { totalPrice: true, amountPaid: true } }),
      ])
      const total = credits.reduce((s, c) => s + c.totalPrice, 0)
      const owed = credits.reduce((s, c) => s + (c.totalPrice - c.amountPaid), 0)
      return {
        today, week, month,
        stock: {
          products: products.length,
          units: products.reduce((s, p) => s + p.quantity + p.warehouseQuantity, 0),
          outOfStock: products.filter((p) => p.quantity + p.warehouseQuantity <= 0).length,
          lowInStores: products.filter((p) => p.quantity > 0 && p.quantity <= 5).length,
          value: can('costs:read') ? stockValue(products).total : null,
        },
        customerCreditOutstanding: money(owed),
        customerCreditOutstandingPercent: percent(owed, total),
        ...(profit ? NET_PROFIT_UNAVAILABLE : {}),
        currency: CURRENCY,
      }
    },
  }),
]

function salesResult(report: object, profit: boolean) {
  return { ...report, ...(profit ? NET_PROFIT_UNAVAILABLE : { hiddenFields: ['grossProfit'] }), currency: CURRENCY }
}
