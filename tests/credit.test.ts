import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import * as creditRoute from '@/app/api/creditsales/route'
import * as paymentsRoute from '@/app/api/payments/route'
import * as paymentRoute from '@/app/api/payments/[id]/route'
import * as customersRoute from '@/app/api/customers/route'
import { addMonths, creditSchedule } from '@/lib/credit-service'
import { getReportData } from '@/lib/reports-data'
import { similarNames } from '@/lib/mcp/customers'
import type { Principal } from '@/lib/mcp/oauth'
import { SCOPES } from '@/lib/mcp/scopes'
import { addDays, localDate } from '@/lib/mcp/time'
import { call, createProduct, principalFor, prisma, resetDatabase } from './helpers'

const session = vi.hoisted(() => ({ user: null as null | { id: string; role: string } }))
vi.mock('next-auth/next', () => ({ getServerSession: async () => (session.user ? { user: session.user } : null) }))

let admin: Principal
let oven: Awaited<ReturnType<typeof createProduct>>
let customer: { id: string }
beforeEach(async () => {
  await resetDatabase()
  admin = await principalFor()
  session.user = { id: admin.user.id, role: 'ADMIN' }
  oven = await createProduct({ name: 'Itimat Four 45L', sku: 'IT-45', basePrice: 520, quantity: 5, warehouseQuantity: 2 })
  customer = await prisma.customer.create({ data: { fullName: 'Fatima Zahra Alami', phone: '0612345678' } })
})

const saleArgs = (over: object = {}) => ({ customer: 'fatima alami', items: [{ query: 'IT-45', quantity: 2, price: 800 }], downPayment: 400, monthlyAmount: 200, ...over })
const preview = (over?: object) => call(admin, 'preview_credit_sale', saleArgs(over))
const sell = async (over?: object) => call(admin, 'confirm_credit_sale', { previewId: (await preview(over)).previewId, acknowledgeWarnings: true })
const pay = async (amount: number, creditSaleId?: string) =>
  call(admin, 'confirm_credit_payment', { previewId: (await call(admin, 'preview_credit_payment', { customer: customer.id, creditSaleId, amount })).previewId, acknowledgeWarnings: true })
const stock = async () => (await prisma.product.findUniqueOrThrow({ where: { id: oven.id } })).quantity
const web = (handler: unknown, method: string, body?: object, ctx?: object) =>
  (handler as (r: NextRequest, c?: object) => Promise<Response>)(new NextRequest('http://localhost:3000/api/x', { method, body: body && JSON.stringify(body) }), ctx)

describe('credit sale', () => {
  it('changes nothing before the confirmation, then records everything together', async () => {
    const p = await preview()
    expect(p).toMatchObject({ status: 'READY', totalPrice: 1600, downPayment: 400, remaining: 1200, numberOfInstallments: 6, customer: { name: 'Fatima Zahra Alami' }, items: [{ storeStockBefore: 5, storeStockAfter: 3, grossProfit: 560 }] })
    expect([await stock(), await prisma.creditSale.count(), await prisma.payment.count()]).toEqual([5, 0, 0])

    const done = await Promise.all([1, 2, 3, 4].map(() => call(admin, 'confirm_credit_sale', { previewId: p.previewId })))
    expect(done.filter((d) => !d.alreadyProcessed)).toHaveLength(1)
    expect([await stock(), await prisma.creditSale.count(), await prisma.payment.count(), await prisma.stockMovement.count()]).toEqual([3, 1, 1, 1])
    expect(await prisma.stockMovement.findFirst()).toMatchObject({ type: 'OUT', quantity: 2, location: 'STORE', reference: `credit:${done[0].creditSaleId}`, previousQuantity: 5, newQuantity: 3 })
    expect(await prisma.creditSaleItem.findFirst()).toMatchObject({ unitCost: 520, profit: 560 })
    expect(await prisma.mcpAuditLog.count({ where: { action: 'confirm_credit_sale', write: true, status: 'OK' } })).toBe(1)
  })

  it('counts the units once in the sales, and keeps the cost of that day', async () => {
    await sell()
    await prisma.product.update({ where: { id: oven.id }, data: { basePrice: 700 } })
    const report = await call(admin, 'get_daily_sales')
    expect(report.creditSales).toMatchObject({ count: 1, units: 2, totalPrice: 1600, grossProfit: 560, grossMarginPercent: 35, unitsWithoutCost: 0 })
    expect(report.paymentsReceivedOnCredit).toBe(400)
    expect((await call(admin, 'get_best_selling_products')).products[0]).toMatchObject({ unitsSold: 2, creditUnits: 2, electroDarnaUnits: 0, grossProfitOnCreditSales: 560 })
  })

  it('does not invent a profit when the cost is unknown', async () => {
    await prisma.product.update({ where: { id: oven.id }, data: { basePrice: 0 } })
    expect((await preview()).warnings.map((w: { code: string }) => w.code)).toEqual(['NO_COST'])
    await sell()
    expect((await call(admin, 'get_daily_sales')).creditSales).toMatchObject({ grossProfit: null, unitsWithoutCost: 2 })
  })

  it('refuses missing stock, unknown or ambiguous customers and wrong amounts', async () => {
    expect((await preview({ items: [{ query: 'IT-45', quantity: 6, price: 800 }] })).failed).toBe('INSUFFICIENT_STOCK')
    expect((await preview({ items: [{ query: 'IT-45', quantity: 3, price: 800 }, { query: 'IT-45', quantity: 3, price: 800 }] })).failed).toBe('INSUFFICIENT_STOCK')
    expect((await preview({ customer: 'Karim' })).failed).toBe('CUSTOMER_NOT_FOUND')
    expect((await preview({ downPayment: 5000 })).failed).toBe('INVALID_AMOUNT')
    await prisma.customer.create({ data: { fullName: 'Fatima Alami', phone: '0700000000' } })
    expect((await preview()).failed).toBe('AMBIGUOUS_CUSTOMER')
    expect((await preview({ customer: '+212 6 12 34 56 78' })).customer.customerId).toBe(customer.id)

    const { previewId } = await preview({ customer: customer.id })
    await prisma.product.update({ where: { id: oven.id }, data: { quantity: 1 } })
    expect((await call(admin, 'confirm_credit_sale', { previewId })).failed).toBe('INSUFFICIENT_STOCK')
    expect(await prisma.creditSale.count()).toBe(0)
  })

  it('stops the same sale entered twice', async () => {
    const [a, b] = [await preview(), await preview()]
    const both = await Promise.all([a, b].map((p) => call(admin, 'confirm_credit_sale', { previewId: p.previewId })))
    expect(both.map((r) => r.status ?? r.failed).sort()).toEqual(['CONFIRMED', 'DUPLICATE_TRANSACTION'])
    expect(await stock()).toBe(3)
    const again = await preview()
    expect(again.warnings[0].code).toBe('POSSIBLE_DUPLICATE_SALE')
    expect((await call(admin, 'confirm_credit_sale', { previewId: again.previewId })).failed).toBe('WARNINGS_NOT_ACKNOWLEDGED')
  })

  it('requires the permission, the approval and the owner of the preview', async () => {
    const { previewId } = await preview()
    const reader = await principalFor('ADMIN', SCOPES.filter((s) => s !== 'credits:write'))
    expect((await call(reader, 'preview_credit_sale', saleArgs())).failed).toBe('FORBIDDEN')
    expect((await call(await principalFor(), 'confirm_credit_sale', { previewId })).failed).toBe('PREVIEW_NOT_FOUND')
    await prisma.mcpSettings.update({ where: { id: 'default' }, data: { requireDashboardApproval: true } })
    expect((await call(admin, 'confirm_credit_sale', { previewId })).failed).toBe('APPROVAL_REQUIRED')
    expect(await stock()).toBe(5)
  })
})

describe('credit payments', () => {
  it('records installments until the sale is paid', async () => {
    const { creditSaleId } = await sell()
    expect(await pay(200)).toMatchObject({ status: 'CONFIRMED', balanceAfter: 1000 })
    expect((await call(admin, 'preview_credit_payment', { creditSaleId, amount: 1001 })).failed).toBe('PAYMENT_TOO_LARGE')
    expect(await pay(1000)).toMatchObject({ balanceAfter: 0 })
    expect((await call(admin, 'preview_credit_payment', { creditSaleId, amount: 1 })).failed).toBe('NOTHING_TO_PAY')
    const sale = await call(admin, 'get_credit_sale', { creditSaleId })
    expect(sale).toMatchObject({ status: 'COMPLETED', amountPaid: 1600, remaining: 0 })
    expect(sale.payments.map((p: { amount: number; kind: string }) => [p.amount, p.kind])).toEqual([[400, 'DOWN_PAYMENT'], [200, 'INSTALLMENT'], [1000, 'INSTALLMENT']])
  })

  it('stops the same payment entered twice, even at the same time', async () => {
    const { creditSaleId } = await sell()
    const make = () => call(admin, 'preview_credit_payment', { creditSaleId, amount: 200 })
    const [a, b] = [await make(), await make()]
    const both = await Promise.all([a, b].map((p) => call(admin, 'confirm_credit_payment', { previewId: p.previewId })))
    expect(both.map((r) => r.status ?? r.failed).sort()).toEqual(['CONFIRMED', 'DUPLICATE_TRANSACTION'])
    expect((await make()).warnings[0].code).toBe('POSSIBLE_DUPLICATE_PAYMENT')
    expect((await prisma.creditSale.findFirstOrThrow()).amountPaid).toBe(600)
  })

  it('asks which sale is paid when there are several', async () => {
    await sell()
    await sell({ items: [{ query: 'IT-45', quantity: 1, price: 900 }] })
    const r = await call(admin, 'preview_credit_payment', { customer: 'Fatima', amount: 200 })
    expect(r).toMatchObject({ failed: 'AMBIGUOUS_CREDIT_SALE' })
    expect(r.candidates).toHaveLength(2)
  })
})

describe('credit corrections', () => {
  const correct = async (args: object) => {
    const p = await call(admin, 'preview_credit_correction', { reason: 'erreur de saisie', ...args })
    return p.failed ? p : call(admin, 'confirm_credit_correction', { previewId: p.previewId })
  }

  it('replaces a wrong payment without deleting it', async () => {
    const { creditSaleId } = await sell()
    const { paymentId } = await pay(200)
    expect(await correct({ action: 'CORRECT_PAYMENT', paymentId, newAmount: 300 })).toMatchObject({ balanceAfter: 900 })
    const sale = await call(admin, 'get_credit_sale', { creditSaleId })
    expect(sale.payments.map((p: { amount: number; reversed: boolean }) => [p.amount, p.reversed])).toEqual([[400, false], [200, true], [-200, false], [300, false]])
    expect((await correct({ action: 'REVERSE_PAYMENT', paymentId })).failed).toBe('ALREADY_REVERSED')
    expect((await call(admin, 'get_daily_sales')).paymentsReceivedOnCredit).toBe(700)
  })

  it('corrects the down payment of an older sale too', async () => {
    const { creditSaleId } = await sell()
    await prisma.payment.updateMany({ data: { kind: null } })
    const [first] = await prisma.payment.findMany()
    await correct({ action: 'CORRECT_PAYMENT', paymentId: first.id, newAmount: 500 })
    expect(await prisma.creditSale.findUnique({ where: { id: creditSaleId } })).toMatchObject({ initialPayment: 500, amountPaid: 500, status: 'PARTIALLY_PAID' })
  })

  it('reverses a sale: goods back, payments cancelled, no longer counted anywhere', async () => {
    const { creditSaleId } = await sell()
    await pay(200)
    const p = await call(admin, 'preview_credit_correction', { action: 'REVERSE_SALE', creditSaleId, reason: 'mauvais client' })
    expect(p).toMatchObject({ paymentsCancelled: 600, returnedToStores: [{ storeStockBefore: 3, storeStockAfter: 5 }] })
    const done = await Promise.all([1, 2, 3].map(() => call(admin, 'confirm_credit_correction', { previewId: p.previewId })))
    expect(done.filter((d) => !d.alreadyProcessed)).toHaveLength(1)
    expect(await stock()).toBe(5)

    expect(await call(admin, 'get_customer_credit', { customer: customer.id })).toMatchObject({ balance: 0, creditSales: 0, sales: [] })
    expect((await call(admin, 'get_daily_sales'))).toMatchObject({ creditSales: { count: 0, units: 0 }, paymentsReceivedOnCredit: 0 })
    expect((await call(admin, 'list_credit_sales', { status: 'REVERSED' })).sales[0]).toMatchObject({ status: 'REVERSED', reversalReason: 'mauvais client' })
    expect((await getReportData('all')).summary).toMatchObject({ creditOutstanding: 0, totalPayments: 0 })
    expect((await (await web(customersRoute.GET, 'GET')).json()).customers[0].balance).toBe(0)
    expect((await call(admin, 'preview_credit_payment', { creditSaleId, amount: 10 })).failed).toBe('ALREADY_REVERSED')
    expect([await prisma.creditSale.count(), await prisma.payment.count(), await prisma.stockMovement.count()]).toEqual([1, 4, 2])
  })

  it('refuses a correction when a payment arrived since the preview', async () => {
    const { creditSaleId } = await sell()
    const p = await call(admin, 'preview_credit_correction', { action: 'REVERSE_SALE', creditSaleId, reason: 'erreur' })
    await pay(200)
    expect((await call(admin, 'confirm_credit_correction', { previewId: p.previewId })).failed).toBe('STALE_PREVIEW')
    expect(await stock()).toBe(3)
  })
})

describe('schedule', () => {
  const sale = { totalPrice: 1000, initialPayment: 200, monthlyAmount: 200, amountPaid: 200 }
  it('derives due dates from the monthly amount', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
    expect(creditSchedule(sale, '2026-01-10', '2026-02-10')).toMatchObject({ overdueAmount: 0, nextDueDate: '2026-02-10' })
    expect(creditSchedule(sale, '2026-01-10', '2026-02-11')).toMatchObject({ overdueAmount: 200, overdueSince: '2026-02-10', daysLate: 1, nextDueDate: '2026-03-10' })
    expect(creditSchedule({ ...sale, amountPaid: 500 }, '2026-01-10', '2026-03-20')).toMatchObject({ overdueAmount: 100, overdueSince: '2026-03-10' })
    expect(creditSchedule(sale, '2026-01-10', '2027-01-10')).toMatchObject({ overdueAmount: 800, nextDueDate: null })
    expect(creditSchedule({ ...sale, amountPaid: 1000 }, '2026-01-10', '2027-01-10')).toMatchObject({ remaining: 0, overdueAmount: 0 })
    expect(creditSchedule({ ...sale, monthlyAmount: 0 }, '2026-01-10', '2027-01-10')).toMatchObject({ overdueAmount: null })
  })

  it('lists unpaid and overdue sales, including those recorded before this version', async () => {
    const createdAt = new Date(Date.now() - 100 * 86_400_000)
    // As the old code wrote it: none of the new fields exist.
    await prisma.$runCommandRaw({ insert: 'CreditSale', documents: [{ customerId: { $oid: customer.id }, productName: 'Four', totalPrice: 900, initialPayment: 300, monthlyAmount: 100, amountPaid: 300, status: 'PARTIALLY_PAID', createdAt: { $date: createdAt.toISOString() } }] })
    await sell()
    const overdue = await call(admin, 'list_credit_sales', { status: 'OVERDUE' })
    expect(overdue.sales).toHaveLength(1)
    expect(overdue).toMatchObject({ totals: { overdueAmount: 300 }, sales: [{ products: 'Four', grossProfit: null }] })
    expect((await call(admin, 'list_credit_sales')).totals).toMatchObject({ creditSales: 2, balance: 1800 })
    expect((await call(admin, 'search_customers', { query: 'zahra' })).customers[0]).toMatchObject({ balance: 1800, overdueAmount: 300 })
  })
})

describe('due dates', () => {
  const today = localDate()
  const dates = (r: { installments: { dueDate: string; amount: number }[] }) => r.installments.map((x) => [x.dueDate, x.amount])

  it('are fixed in the preview and stored with the sale', async () => {
    const first = addDays(today, 12)
    const p = await preview({ monthlyAmount: 500, firstDueDate: first })
    const expected = [[first, 500], [addMonths(first, 1), 500], [addMonths(first, 2), 200]]
    expect(dates(p)).toEqual(expected)
    expect(p.dueDatesProposed).toBe(false)
    expect((await preview()).dueDatesProposed).toBe(true)
    const { creditSaleId } = await call(admin, 'confirm_credit_sale', { previewId: p.previewId })
    const sale = await call(admin, 'get_credit_sale', { creditSaleId })
    expect(sale).toMatchObject({ dueDatesSource: 'RECORDED', nextDueDate: first, nextDueAmount: 500, overdueAmount: 0 })
    expect(dates(sale)).toEqual([[today, 400], ...expected])
  })

  it('may be irregular, but must be real, future and add up', async () => {
    const plan = (...installments: [string, number][]) => preview({ monthlyAmount: undefined, installments: installments.map(([dueDate, amount]) => ({ dueDate, amount })) })
    const [a, b] = [addDays(today, 5), addDays(today, 40)]
    expect(dates(await plan([b, 900], [a, 300]))).toEqual([[a, 300], [b, 900]])
    for (const wrong of [plan([a, 300]), plan([a, 600], [a, 600]), plan([addDays(today, -1), 1200]), plan(['2027-02-30', 1200]), preview({ firstDueDate: addDays(today, -3) }), preview({ monthlyAmount: 1 })]) {
      expect((await wrong).failed).toBe('REJECTED')
    }
    expect((await preview({ monthlyAmount: undefined })).failed).toBe('INVALID_INPUT')
  })

  it('decide what is late, payments covering the earliest first', async () => {
    const { creditSaleId } = await sell()
    const [d1, d2, d3] = [addDays(today, -40), addDays(today, -10), addDays(today, 20)]
    await prisma.creditSale.update({ where: { id: creditSaleId }, data: { dueDates: [{ dueDate: addDays(today, -70), amount: 400, kind: 'DOWN_PAYMENT' }, ...[d1, d2, d3].map((dueDate) => ({ dueDate, amount: 400, kind: 'INSTALLMENT' }))] } })
    expect(await call(admin, 'get_credit_sale', { creditSaleId })).toMatchObject({ overdueAmount: 800, overdueSince: d1, daysLate: 40, nextDueDate: d3 })
    await pay(500)
    const sale = await call(admin, 'get_credit_sale', { creditSaleId })
    expect(sale).toMatchObject({ overdueAmount: 300, overdueSince: d2, daysLate: 10 })
    expect(sale.installments.map((x: { status: string }) => x.status)).toEqual(['PAID', 'PAID', 'LATE', 'UPCOMING'])
  })

  it('can be changed for what is unpaid, and recorded on an older sale', async () => {
    const { creditSaleId } = await sell()
    await pay(200)
    await prisma.creditSale.update({ where: { id: creditSaleId }, data: { dueDates: [], createdAt: new Date(Date.now() - 100 * 86_400_000) } })
    expect(await call(admin, 'get_credit_sale', { creditSaleId })).toMatchObject({ dueDatesSource: 'ESTIMATED', overdueAmount: 400 })
    const first = addDays(today, 7)
    const p = await call(admin, 'preview_credit_schedule', { creditSaleId, firstDueDate: first, monthlyAmount: 500, reason: 'accord avec le client' })
    expect(dates(p)).toEqual([[first, 500], [addMonths(first, 1), 500]])
    const stale = await call(admin, 'preview_credit_schedule', { creditSaleId, firstDueDate: first, reason: 'accord' })
    expect((await call(admin, 'confirm_credit_schedule', { previewId: p.previewId })).status).toBe('CONFIRMED')
    expect(await call(admin, 'get_credit_sale', { creditSaleId })).toMatchObject({ dueDatesSource: 'RECORDED', overdueAmount: 0, nextDueDate: first, amountPaid: 600, remaining: 1000, monthlyAmount: 500 })
    await pay(100)
    expect((await call(admin, 'confirm_credit_schedule', { previewId: stale.previewId })).failed).toBe('STALE_PREVIEW')
  })

  it('still add up when the down payment is corrected', async () => {
    const { creditSaleId } = await sell({ monthlyAmount: 600 })
    const sum = async () => (await prisma.creditSale.findUniqueOrThrow({ where: { id: creditSaleId } })).dueDates.map((d) => d.amount)
    const [down] = await prisma.payment.findMany()
    const change = async (paymentId: string, newAmount: number) =>
      call(admin, 'confirm_credit_correction', { previewId: (await call(admin, 'preview_credit_correction', { action: 'CORRECT_PAYMENT', paymentId, newAmount, reason: 'erreur' })).previewId })
    const { newPaymentId } = await change(down.id, 100)
    expect(await sum()).toEqual([100, 600, 900])
    await change(newPaymentId, 1100)
    expect(await sum()).toEqual([1100, 500])
  })
})

describe('new customer', () => {
  const create = (over: object = {}) => call(admin, 'preview_customer', { fullName: 'Karim Bennani', phone: '0655443322', address: 'Salé', ...over })
  const confirm = (previewId: string, acknowledgeWarnings = false) => call(admin, 'confirm_customer', { previewId, acknowledgeWarnings })

  it('is created once, after the confirmation, and can buy on credit', async () => {
    const p = await create()
    expect(p).toMatchObject({ status: 'READY', warnings: [], customer: { notes: null } })
    expect(await prisma.customer.count()).toBe(1)
    const done = await Promise.all([1, 2, 3].map(() => confirm(p.previewId)))
    expect(done.filter((d) => !d.alreadyProcessed)).toHaveLength(1)
    expect(await prisma.customer.count()).toBe(2)
    expect((await sell({ customer: done[0].customerId })).status).toBe('CONFIRMED')
  })

  it('is refused when the phone exists, however it is written', async () => {
    for (const phone of ['06 12 34 56 78', '+212612345678', '00212 (0)6-12-34-56-78']) {
      expect(await create({ phone })).toMatchObject({ failed: 'DUPLICATE_CUSTOMER', customers: [{ customerId: customer.id }] })
    }
    expect((await create({ phone: '061234567890123456' })).failed).toBe('INVALID_PHONE')
    expect((await create({ phone: 'pas de tel' })).failed).toBe('INVALID_PHONE')
  })

  it('warns about a similar name, and stops two simultaneous creations', async () => {
    const p = await create({ fullName: 'Alami Fatma Zahra' })
    expect(p.warnings[0]).toMatchObject({ code: 'SIMILAR_CUSTOMER_EXISTS', customers: [{ customerId: customer.id }] })
    expect((await confirm(p.previewId)).failed).toBe('WARNINGS_NOT_ACKNOWLEDGED')
    const [a, b] = [await create(), await create({ phone: '+212 655 44 33 22' })]
    const both = await Promise.all([a, b].map((x) => confirm(x.previewId)))
    expect(both.map((r) => r.status ?? r.failed).sort()).toEqual(['CONFIRMED', 'DUPLICATE_CUSTOMER'])
    expect(similarNames('Karim Alami', 'Fatima Alami')).toBe(false)
    expect(similarNames('فاطمة الزهراء', 'فاطمه الزهراء')).toBe(true)
  })

  it('needs its own permission', async () => {
    const seller = await principalFor('ADMIN', SCOPES.filter((s) => s !== 'customers:write'))
    expect((await call(seller, 'preview_customer', { fullName: 'Karim Bennani', phone: '0655443322' })).failed).toBe('FORBIDDEN')
  })
})

describe('credit pages of the app', () => {
  const body = () => ({ customerId: customer.id, items: [{ productId: oven.id, productName: 'Four', quantity: 2, price: 800 }], initialPayment: 400, monthlyAmount: 200 })

  it('behave as before, and now record the cost', async () => {
    const res = await web(creditRoute.POST, 'POST', body())
    expect(res.status).toBe(201)
    expect(await res.json()).toMatchObject({ totalPrice: 1600, amountPaid: 400, status: 'PARTIALLY_PAID', items: [{ productName: 'Four', unitCost: 520 }], payments: [{ amount: 400, remaining: 1200 }] })
    expect(await stock()).toBe(3)
    const tooMany = await web(creditRoute.POST, 'POST', { ...body(), items: [{ productId: oven.id, productName: 'Four', quantity: 9, price: 800 }] })
    expect([tooMany.status, (await tooMany.json()).error]).toEqual([400, 'Insufficient stock for Itimat Four 45L'])
  })

  it('never lose a payment recorded at the same time as another', async () => {
    const sale = await (await web(creditRoute.POST, 'POST', body())).json()
    const statuses = await Promise.all(Array.from({ length: 6 }, () => web(paymentsRoute.POST, 'POST', { creditSaleId: sale.id, amount: 300 }).then((r) => r.status)))
    // 1200 left: four payments of 300 fit, the others are refused.
    expect(statuses.filter((s) => s === 201)).toHaveLength(4)
    expect(await prisma.creditSale.findFirst()).toMatchObject({ amountPaid: 1600, status: 'COMPLETED' })
  })

  it('log an edited payment, and lock the reversed ones', async () => {
    const sale = await (await web(creditRoute.POST, 'POST', body())).json()
    const edit = (id: string, amount: number) => web(paymentRoute.PUT, 'PUT', { amount }, { params: Promise.resolve({ id }) })
    expect((await edit(sale.payments[0].id, 500)).status).toBe(200)
    expect(await prisma.creditSale.findFirst()).toMatchObject({ amountPaid: 500 })
    expect(await prisma.mcpAuditLog.findFirst({ where: { action: 'edit_payment' } })).toMatchObject({ details: { before: 400, after: 500 } })
    const p = await call(admin, 'preview_credit_correction', { action: 'REVERSE_PAYMENT', paymentId: sale.payments[0].id, reason: 'jamais reçu' })
    await call(admin, 'confirm_credit_correction', { previewId: p.previewId })
    expect((await edit(sale.payments[0].id, 100)).status).toBe(409)
  })

  it('store the due dates, show them, and log a change', async () => {
    const first = addDays(localDate(), 10)
    const sale = await (await web(creditRoute.POST, 'POST', { ...body(), firstDueDate: first })).json()
    const shown = async () => (await (await web(creditRoute.GET, 'GET')).json()).creditSales[0].schedule
    expect(await shown()).toMatchObject({ dueDatesSource: 'RECORDED', nextDueDate: first })
    const put = (b: object) => creditRoute.PUT(new NextRequest(`http://localhost:3000/api/creditsales?id=${sale.id}`, { method: 'PUT', body: JSON.stringify(b) }))
    expect((await put({ firstDueDate: '2020-01-01', monthlyAmount: 300 })).status).toBe(400)
    const later = addDays(localDate(), 30)
    expect((await put({ firstDueDate: later, monthlyAmount: 300 })).status).toBe(200)
    expect(await shown()).toMatchObject({ nextDueDate: later, nextDueAmount: 300 })
    expect(await prisma.mcpAuditLog.count({ where: { action: 'edit_due_dates', write: true } })).toBe(1)
    session.user = { id: admin.user.id, role: 'STAFF' }
    expect((await put({ firstDueDate: later, monthlyAmount: 300 })).status).toBe(403)
  })
})
