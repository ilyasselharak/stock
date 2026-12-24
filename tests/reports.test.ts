import { beforeEach, describe, expect, it } from 'vitest'
import type { Principal } from '@/lib/mcp/oauth'
import { DEFAULT_SCOPES } from '@/lib/mcp/scopes'
import { addDays, localDate, monthPeriod, startOfDay, weekPeriod } from '@/lib/mcp/time'
import { call, createProduct, createUser, principalFor, prisma, resetDatabase } from './helpers'

let admin: Principal
beforeEach(async () => {
  await resetDatabase()
  admin = await principalFor()
})

const day = 86400_000
const ago = (n: number) => new Date(Date.now() - n * day)
const sell = (productId: string, quantity: number, price: number, cost: number, createdAt = new Date()) =>
  prisma.sale.create({
    data: { total: price * quantity, profit: (price - cost) * quantity, createdAt, items: { create: [{ productId, quantity, price, total: price * quantity, profit: (price - cost) * quantity }] } },
  })

describe('prices and stock', () => {
  it('reads live prices and says what is not recorded', async () => {
    const p = await createProduct({ name: 'Daiko Congélateur 105L', sku: 'DK-105', basePrice: 1400, quantity: 2, warehouseQuantity: 3 })
    await sell(p.id, 1, 1700, 1400, ago(2))
    await sell(p.id, 1, 1650, 1400, ago(1))
    const price = await call(admin, 'get_product_price', { query: 'شحال الثمن ديال دايكو 105 لتر؟' })
    expect(price).toMatchObject({ productId: p.id, purchasePrice: 1400, lastSoldPrice: 1650, averageSoldPriceLast30Days: 1675, sellingPrice: null, currency: 'MAD' })

    await prisma.product.update({ where: { id: p.id }, data: { basePrice: 1300 } })
    expect((await call(admin, 'get_product_price', { productId: p.id })).purchasePrice).toBe(1300)

    const details = await call(admin, 'get_product_details', { productId: p.id })
    expect(details).toMatchObject({ grossProfitPerUnit: 350, wholesalePrice: null, minimumSellingPrice: null, reservedStock: null, category: null, supplier: null, hiddenFields: [] })
    expect(await call(admin, 'get_product_stock', { productId: p.id })).toMatchObject({ totalStock: 5, locations: [{ name: 'Magasins', quantity: 2 }, { name: 'Entrepôt', quantity: 3 }] })
  })

  it('asks which product instead of choosing', async () => {
    await createProduct({ name: 'Itimat Four 45L' })
    await createProduct({ name: 'Itimat Four 45L Inox' })
    const r = await call(admin, 'get_product_stock', { query: 'Itimat 45L' })
    expect(r.failed).toBe('AMBIGUOUS_PRODUCT')
    expect(r.candidates).toHaveLength(2)
    expect((await call(admin, 'get_product_stock', { query: 'Itimat 60L' })).failed).toBe('PRODUCT_NOT_FOUND')
  })

  it('hides costs and profit without the permission', async () => {
    const p = await createProduct({ name: 'Four 45L', basePrice: 999, quantity: 1 })
    await sell(p.id, 1, 1500, 999)
    const staff = await principalFor('STAFF', DEFAULT_SCOPES)
    for (const [name, args] of [['search_products', { query: 'four' }], ['get_product_details', { productId: p.id }], ['get_product_price', { productId: p.id }], ['get_low_stock_products', {}], ['get_inventory_summary', {}], ['get_dead_stock', {}], ['get_product_history', { productId: p.id }]] as const) {
      const r = await call(staff, name, args)
      expect(r.failed).toBeUndefined()
      expect(JSON.stringify(r)).not.toMatch(/999|501/)
    }
    expect((await call(staff, 'get_product_details', { productId: p.id })).hiddenFields).toContain('purchasePrice')
    for (const name of ['get_stock_value', 'get_profit_report', 'get_daily_sales', 'preview_purchase_invoice', 'search_suppliers']) {
      expect((await call(staff, name)).failed).toBe('FORBIDDEN')
    }
  })
})

describe('stock lists', () => {
  it('lists low, empty, dead, slow and best selling products', async () => {
    const old = ago(200)
    const low = await createProduct({ name: 'Low', quantity: 3, warehouseQuantity: 10, createdAt: old })
    const out = await createProduct({ name: 'Out', createdAt: old })
    const dead = await createProduct({ name: 'Dead', quantity: 20, createdAt: old })
    const slow = await createProduct({ name: 'Slow', quantity: 100, createdAt: old })
    const fresh = await createProduct({ name: 'Fresh', quantity: 50 })
    await sell(low.id, 12, 150, 100, ago(3))
    await sell(slow.id, 1, 150, 100, ago(3))
    await sell(dead.id, 1, 150, 100, ago(60))
    // An ElectroDarna order, partly cancelled.
    await prisma.stockMovement.createMany({ data: [
      { productId: low.id, type: 'OUT', quantity: 5, location: 'STORE', reference: 'ed-sale-1' },
      { productId: low.id, type: 'IN', quantity: 2, location: 'STORE', reference: 'ed-sale-1' },
      { productId: dead.id, type: 'IN', quantity: 7, location: 'STORE', reference: 'purchase:abc' },
    ] })
    const names = (r: { products: { name: string }[] }) => r.products.map((p) => p.name)

    expect(names(await call(admin, 'get_low_stock_products'))).toEqual(['Low'])
    expect(names(await call(admin, 'get_out_of_stock_products'))).toEqual([out.name])
    const d = await call(admin, 'get_dead_stock', { days: 30 })
    expect(names(d)).toEqual(['Dead'])
    expect(d).toMatchObject({ totalValue: 2000, excludedRecentProducts: 1 })
    expect(fresh.name).toBe('Fresh')
    expect(names(await call(admin, 'get_slow_moving_products'))).toEqual(['Slow'])
    const best = await call(admin, 'get_best_selling_products')
    expect(best.products[0]).toMatchObject({ name: 'Low', unitsSold: 15, storeUnits: 12, electroDarnaUnits: 3 })
    // 15 units in 30 days: 60 days need 30 units, 13 are left.
    const restock = await call(admin, 'get_restock_recommendations', { coverDays: 60 })
    expect(restock.products).toMatchObject([{ name: 'Low', suggestedQuantity: 17, daysOfStockLeft: 26, estimatedCost: 1700 }])
    expect(await call(admin, 'get_stock_value')).toMatchObject({ total: 18300, store: 17300, warehouse: 1000 })
    expect((await call(admin, 'get_warehouse_stock')).units).toBe(10)
  })

  it('paginates', async () => {
    for (let i = 0; i < 5; i++) await createProduct({ name: `Four ${String.fromCharCode(65 + i)}` })
    const r = await call(admin, 'search_products', { query: 'four', page: 2, pageSize: 2 })
    expect(r.products).toHaveLength(2)
    expect(r.pagination).toEqual({ page: 2, pageSize: 2, total: 5, totalPages: 3 })
    expect((await call(admin, 'search_products', { query: 'four', pageSize: 1000 })).failed).toBe('INVALID_INPUT')
  })
})

describe('sales and profit', () => {
  it('separates store and credit sales, and never reports a net profit', async () => {
    const p = await createProduct({ name: 'Four 45L', basePrice: 1000, quantity: 10 })
    await sell(p.id, 2, 1200, 1000)
    const customer = await prisma.customer.create({ data: { fullName: 'C', phone: '1' } })
    await prisma.creditSale.create({ data: { customerId: customer.id, productName: 'Four', totalPrice: 1500, initialPayment: 0, monthlyAmount: 100, items: { create: [{ productId: p.id, productName: 'Four', quantity: 1, price: 1500, total: 1500 }] } } })
    const r = await call(admin, 'get_daily_sales')
    expect(r).toMatchObject({ storeSales: { count: 1, units: 2, revenue: 2400, grossProfit: 400 }, creditSales: { count: 1, totalPrice: 1500, grossProfit: null }, netProfit: null })
    expect(r.missingExpenses).toContain('deliveryCosts')
    expect(await call(admin, 'get_profit_report')).toMatchObject({ netProfit: null, topProducts: [{ name: 'Four 45L', grossProfit: 400 }] })
    expect((await call(admin, 'get_weekly_sales')).byDay).toMatchObject([{ date: localDate(), revenue: 2400 }])
    expect((await call(admin, 'get_business_summary')).customerCreditOutstanding).toBe(1500)

    const noProfit = { ...admin, scopes: admin.scopes.filter((s) => s !== 'financial:read') }
    expect(JSON.stringify((await call(noProfit, 'get_daily_sales')).storeSales)).not.toContain('rofit')
  })

  it('finds the products earning more than 100 MAD', async () => {
    const good = await createProduct({ name: 'Good', basePrice: 1000 })
    const small = await createProduct({ name: 'Small', basePrice: 1000 })
    const noCost = await createProduct({ name: 'No cost', basePrice: 0 })
    await sell(good.id, 1, 1300, 1000)
    await sell(small.id, 1, 1050, 1000)
    await sell(noCost.id, 1, 500, 0)
    const r = await call(admin, 'get_product_profitability', { minUnitProfit: 100 })
    expect(r.products).toMatchObject([{ name: 'Good', grossProfitPerUnit: 300, grossMarginPercent: 23.1 }])
    expect(r.productsWithoutData).toBe(1)
  })

  it('survives sales whose product or parent sale is missing', async () => {
    const p = await createProduct({ name: 'Gone', quantity: 1 })
    await sell(p.id, 1, 200, 100)
    await prisma.saleItem.create({ data: { saleId: 'e'.repeat(24), productId: p.id, quantity: 1, price: 1, total: 1, profit: 0 } }).catch(() =>
      prisma.$runCommandRaw({ insert: 'SaleItem', documents: [{ saleId: { $oid: 'e'.repeat(24) }, productId: { $oid: p.id }, quantity: 1, price: 1, total: 1, profit: 0 }] })
    )
    await prisma.$runCommandRaw({ delete: 'Product', deletes: [{ q: {}, limit: 0 }] })
    for (const t of ['get_daily_sales', 'get_profit_report', 'get_best_selling_products', 'get_stock_movements', 'get_dead_stock']) {
      expect((await call(admin, t)).failed).toBeUndefined()
    }
  })

  it('compares suppliers', async () => {
    const p = await createProduct({ name: 'Four 45L', sku: 'F45', basePrice: 500 })
    for (const [supplierName, unitPrice, date] of [['Atlas', 510, '2026-11-01'], ['Rif Import', 480, '2026-11-05'], ['Atlas', 495, '2026-11-20']] as const) {
      const v = await call(admin, 'preview_purchase_invoice', { supplierName, invoiceNumber: `N${unitPrice}`, invoiceDate: date, destination: 'STORE', tvaRate: 0, totalTTC: unitPrice, lines: [{ description: 'Four 45L', quantity: 1, unitPrice }] })
      await call(admin, 'confirm_purchase_invoice', { previewId: v.previewId })
    }
    const r = await call(admin, 'compare_supplier_prices', { productId: p.id })
    expect(r.suppliers).toMatchObject([{ name: 'Rif Import', lastPriceTTC: 480 }, { name: 'Atlas', lastPriceTTC: 495, lowestPriceTTC: 495, unitsBought: 2 }])
    expect((await call(admin, 'compare_supplier_prices')).timesCheapest).toEqual([{ name: 'Rif Import', products: 1 }])
    expect((await call(admin, 'get_supplier_purchase_history', { supplier: 'atlas' })).purchases).toHaveLength(2)
    expect((await call(admin, 'list_purchase_invoices', { supplier: 'atlas', from: '2026-11-10' })).invoices).toHaveLength(1)
    expect((await call(admin, 'list_purchase_invoices', { productId: p.id, maxAmount: 490 })).invoices).toHaveLength(1)
    expect(await call(admin, 'get_purchase_report', { from: '2026-11-01', to: '2026-11-30' })).toMatchObject({ invoiceCount: 3, totalTTC: 1485 })
    expect((await call(admin, 'get_product_details', { productId: p.id })).supplier.name).toBe('Atlas')
    expect((await call(admin, 'get_product_history', { productId: p.id })).purchases).toHaveLength(3)
  })

  it('runs every read tool on an empty database', async () => {
    const { TOOLS } = await import('@/lib/mcp/server')
    for (const t of TOOLS.filter((x) => x.effect === 'read')) {
      if (t.input.safeParse({}).success) {
        const r = await call(admin, t.name)
        expect([undefined, 'INVALID_INPUT'], t.name).toContain(r.failed)
      }
    }
  })
})

describe('Moroccan calendar', () => {
  it('uses the local day, week and month', () => {
    // UTC+1 all year except Ramadan: 23:30 UTC is already the next day.
    expect(localDate(new Date('2026-07-10T23:30:00Z'))).toBe('2026-07-11')
    expect(startOfDay('2026-07-11').toISOString()).toBe('2026-07-10T23:00:00.000Z')
    expect(weekPeriod('2026-12-24')).toMatchObject({ from: '2026-12-21', to: '2026-12-27' })
    expect(monthPeriod('2026-02')).toMatchObject({ from: '2026-02-01', to: '2026-02-28' })
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
  })
})

describe('limits', () => {
  it('stops a runaway assistant', async () => {
    await createUser()
    // The counter window is one minute: retry once if the minute changes meanwhile.
    const burst = async () => (await Promise.all(Array.from({ length: 125 }, () => call(admin, 'get_profile')))).filter((r) => r.failed === 'RATE_LIMITED').length
    expect((await burst()) || (await burst())).toBeGreaterThan(0)
  })
})
