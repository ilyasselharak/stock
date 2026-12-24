import type { Product } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { localDate, type Period } from '@/lib/mcp/time'
import { money, percent } from '@/lib/mcp/format'
import { ACTIVE_CREDIT } from '@/lib/credit-service'
import { isExternalOrder } from '@/lib/stock-references'

export type ProductSales = {
  // Units sold in store, on credit, and through external (ElectroDarna) orders.
  cashUnits: number
  creditUnits: number
  externalUnits: number
  units: number
  cashRevenue: number
  creditRevenue: number
  // As recorded with each sale. Credit sales have a cost only since it is stored with them.
  cashProfit: number
  creditProfit: number
  creditUnitsWithoutCost: number
  lastSoldAt: Date | null
}

const empty = (): ProductSales => ({
  cashUnits: 0, creditUnits: 0, externalUnits: 0, units: 0, cashRevenue: 0, creditRevenue: 0, cashProfit: 0, creditProfit: 0, creditUnitsWithoutCost: 0, lastSoldAt: null,
})

/** What each product sold in a period, or since the beginning. */
export async function getProductSales(range?: { gte: Date; lt?: Date }): Promise<Map<string, ProductSales>> {
  // Read from the sales, not from the items: an item whose sale is missing is skipped.
  const [sales, creditSales, referenced] = await Promise.all([
    prisma.sale.findMany({
      where: range ? { createdAt: range } : {},
      select: { createdAt: true, items: { select: { productId: true, quantity: true, total: true, profit: true } } },
    }),
    prisma.creditSale.findMany({
      where: { ...ACTIVE_CREDIT, ...(range ? { createdAt: range } : {}) },
      select: { createdAt: true, items: { select: { productId: true, quantity: true, total: true, profit: true } } },
    }),
    prisma.stockMovement.findMany({
      where: { reference: { not: null }, type: { in: ['IN', 'OUT'] }, ...(range ? { date: range } : {}) },
      select: { productId: true, quantity: true, type: true, date: true, reference: true },
    }),
  ])
  // Only orders sent by /api/public/stock-holds: counting the movements of store or credit
  // sales too would count those sales twice.
  const external = referenced.filter((m) => isExternalOrder(m.reference))
  const map = new Map<string, ProductSales>()
  const get = (id: string) => {
    let s = map.get(id)
    if (!s) map.set(id, (s = empty()))
    return s
  }
  const seen = (s: ProductSales, d: Date) => {
    if (!s.lastSoldAt || d > s.lastSoldAt) s.lastSoldAt = d
  }
  for (const i of sales.flatMap((x) => x.items.map((item) => ({ ...item, date: x.createdAt })))) {
    if (!i.productId) continue
    const s = get(i.productId)
    s.cashUnits += i.quantity
    s.cashRevenue += i.total
    s.cashProfit += i.profit
    seen(s, i.date)
  }
  for (const i of creditSales.flatMap((x) => x.items.map((item) => ({ ...item, date: x.createdAt })))) {
    const s = get(i.productId)
    s.creditUnits += i.quantity
    s.creditRevenue += i.total
    if (i.profit === null) s.creditUnitsWithoutCost += i.quantity
    else s.creditProfit += i.profit
    seen(s, i.date)
  }
  for (const m of external) {
    if (!m.productId) continue
    const s = get(m.productId)
    s.externalUnits += m.type === 'OUT' ? m.quantity : -m.quantity
    if (m.type === 'OUT') seen(s, m.date)
  }
  for (const s of map.values()) {
    s.externalUnits = Math.max(0, s.externalUnits)
    s.units = s.cashUnits + s.creditUnits + s.externalUnits
  }
  return map
}

export const NET_PROFIT_UNAVAILABLE = {
  netProfit: null,
  netProfitUnavailableReason:
    'The app does not record delivery, advertising, packaging, returns or other operating expenses, so net profit cannot be calculated. Report gross profit only.',
  missingExpenses: ['deliveryCosts', 'advertisingCosts', 'packagingCosts', 'returns', 'cancelledOrders', 'otherExpenses'],
}

/** Gross profit of credit sales on the full price, whatever was already paid. */
function creditProfit(items: { quantity: number; total: number; profit: number | null }[]) {
  const known = items.filter((i) => i.profit !== null)
  const missing = items.filter((i) => i.profit === null)
  const grossProfit = money(known.reduce((s, i) => s + i.profit!, 0))
  return {
    grossProfit: known.length ? grossProfit : items.length ? null : 0,
    grossMarginPercent: percent(grossProfit, known.reduce((s, i) => s + i.total, 0)),
    unitsWithoutCost: missing.reduce((s, i) => s + i.quantity, 0),
    note: `Counted on the day of the sale, on the full price, even if it is not paid yet.${missing.length ? ' Part of these sales have no recorded purchase cost: their profit is unknown and left out.' : ''}`,
  }
}

/** Totals of a period. Store sales match the app's dashboard; credit sales are apart. */
export async function getSalesReport(p: Period, opts: { profit: boolean; byDay: boolean }) {
  const range = { gte: p.gte, lt: p.lt }
  const [sales, credit, payments] = await Promise.all([
    prisma.sale.findMany({
      where: { createdAt: range },
      select: { total: true, profit: true, createdAt: true, items: { select: { quantity: true } } },
    }),
    prisma.creditSale.findMany({
      where: { ...ACTIVE_CREDIT, createdAt: range },
      select: { totalPrice: true, items: { select: { quantity: true, total: true, profit: true } } },
    }),
    prisma.payment.findMany({ where: { date: range }, select: { amount: true } }),
  ])
  const sum = (list: number[]) => money(list.reduce((s, n) => s + n, 0))
  const revenue = sum(sales.map((s) => s.total))
  const grossProfit = sum(sales.map((s) => s.profit))

  const days = new Map<string, { date: string; salesCount: number; revenue: number; grossProfit: number }>()
  if (opts.byDay) {
    for (const s of sales) {
      const date = localDate(s.createdAt)
      const d = days.get(date) ?? { date, salesCount: 0, revenue: 0, grossProfit: 0 }
      d.salesCount += 1
      d.revenue = money(d.revenue + s.total)
      d.grossProfit = money(d.grossProfit + s.profit)
      days.set(date, d)
    }
  }
  return {
    period: { from: p.from, to: p.to, timeZone: 'Africa/Casablanca' },
    storeSales: {
      count: sales.length,
      units: sales.reduce((s, x) => s + x.items.reduce((n, i) => n + i.quantity, 0), 0),
      revenue,
      ...(opts.profit ? { grossProfit, grossMarginPercent: percent(grossProfit, revenue) } : {}),
    },
    creditSales: {
      count: credit.length,
      units: credit.reduce((s, x) => s + x.items.reduce((n, i) => n + i.quantity, 0), 0),
      totalPrice: sum(credit.map((c) => c.totalPrice)),
      ...(opts.profit ? creditProfit(credit.flatMap((c) => c.items)) : {}),
    },
    paymentsReceivedOnCredit: sum(payments.map((x) => x.amount)),
    ...(opts.byDay
      ? {
          byDay: [...days.values()]
            .sort((a, b) => a.date.localeCompare(b.date))
            .map(({ grossProfit: g, ...d }) => (opts.profit ? { ...d, grossProfit: g } : d)),
        }
      : {}),
  }
}

/** Value of the stock at purchase price, as on the dashboard. */
export function stockValue(products: Product[]) {
  const store = products.reduce((s, p) => s + p.quantity * p.basePrice, 0)
  const warehouse = products.reduce((s, p) => s + p.warehouseQuantity * p.basePrice, 0)
  return {
    total: money(store + warehouse),
    store: money(store),
    warehouse: money(warehouse),
    valuation: 'purchase price (basePrice)',
    productsWithoutCost: products.filter((p) => p.basePrice <= 0 && p.quantity + p.warehouseQuantity > 0).length,
  }
}
