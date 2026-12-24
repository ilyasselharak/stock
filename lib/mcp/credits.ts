import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { ApiError } from '@/lib/permissions'
import {
  ACTIVE_CREDIT, OVERDUE_RULE, addCreditPayment, addMonths, checkInstallments, correctCreditPayment, createCreditSale, creditSchedule, creditStatus, isReversed, monthlyInstallments,
  reverseCreditSale, setDueDates, type Installment,
} from '@/lib/credit-service'
import { resolveProduct } from '@/lib/mcp/catalog'
import { phoneKey } from '@/lib/mcp/customers'
import { ToolError } from '@/lib/mcp/errors'
import { CURRENCY, money } from '@/lib/mcp/format'
import { isObjectId } from '@/lib/mcp/ids'
import { sourceOf, type Principal } from '@/lib/mcp/oauth'
import { confirmPreview, createPreview } from '@/lib/mcp/previews'
import { normalizeText } from '@/lib/mcp/search'
import { localDate } from '@/lib/mcp/time'

type Db = Prisma.TransactionClient | typeof prisma

const DUPLICATE_WINDOW_MS = 24 * 60 * 60 * 1000

// ---------- Reading ----------

const saleInclude = {
  customer: { select: { id: true, fullName: true, phone: true } },
  items: true,
  payments: { orderBy: { date: 'asc' as const }, include: { user: { select: { name: true } } } },
}
export type FullSale = Prisma.CreditSaleGetPayload<{ include: typeof saleInclude }>

/** Read from the customers: a sale whose customer is missing cannot be read with its relation. */
export async function loadCreditSales(where: Prisma.CreditSaleWhereInput = {}): Promise<FullSale[]> {
  const customers = await prisma.customer.findMany({ select: { id: true } })
  return prisma.creditSale.findMany({ where: { AND: [where, { customerId: { in: customers.map((c) => c.id) } }] }, orderBy: { createdAt: 'desc' }, include: saleInclude })
}

export function scheduleOf(sale: FullSale) {
  return creditSchedule(sale, localDate(sale.createdAt), localDate())
}

/** The full list of dates only when one sale is shown. */
function scheduleView(sale: FullSale, detail: boolean) {
  const { installments, ...rest } = scheduleOf(sale)
  return detail ? { ...rest, installments } : rest
}

export function saleView(sale: FullSale, opts: { profit: boolean; detail: boolean }) {
  const known = sale.items.length > 0 && sale.items.every((i) => i.profit !== null)
  return {
    creditSaleId: sale.id,
    customer: { customerId: sale.customer.id, name: sale.customer.fullName, phone: sale.customer.phone },
    date: localDate(sale.createdAt),
    status: sale.reversedAt ? 'REVERSED' : creditStatus(sale.totalPrice, sale.amountPaid),
    products: sale.productName,
    totalPrice: money(sale.totalPrice),
    downPayment: money(sale.initialPayment),
    monthlyAmount: money(sale.monthlyAmount),
    amountPaid: money(sale.amountPaid),
    ...(sale.reversedAt
      ? { remaining: 0, reversedAt: sale.reversedAt, reversalReason: sale.reversalReason }
      : scheduleView(sale, opts.detail)),
    ...(opts.profit ? { grossProfit: known ? money(sale.items.reduce((s, i) => s + i.profit!, 0)) : null } : {}),
    ...(opts.detail
      ? {
          items: sale.items.map((i) => ({
            productId: i.productId, name: i.productName, quantity: i.quantity, price: i.price, total: i.total,
            ...(opts.profit ? { purchaseCostAtSale: i.unitCost, grossProfit: i.profit } : {}),
          })),
          payments: sale.payments.map((p) => ({
            paymentId: p.id, date: localDate(p.date), amount: p.amount, balanceAfter: p.remaining, kind: p.kind,
            reversed: isReversed(p, sale.payments), reason: p.reason, recordedBy: p.user?.name ?? null,
          })),
        }
      : {}),
    currency: CURRENCY,
  }
}

export async function findCustomers(query: string) {
  const customers = await prisma.customer.findMany({ orderBy: { fullName: 'asc' } })
  const words = normalizeText(query).split(' ').filter(Boolean)
  if (!words.length) return customers
  const phone = phoneKey(query)
  if (phone.length >= 6) return customers.filter((c) => phoneKey(c.phone).includes(phone))
  return customers.filter((c) => {
    const name = normalizeText(c.fullName).split(' ')
    return words.every((w) => name.some((n) => n.startsWith(w)))
  })
}

/** Never picks between several customers. */
export async function resolveCustomer(value: string) {
  if (isObjectId(value)) {
    const c = await prisma.customer.findUnique({ where: { id: value } })
    if (c) return c
  }
  const found = await findCustomers(value)
  if (found.length === 1) return found[0]
  if (!found.length) throw new ToolError('CUSTOMER_NOT_FOUND', `No customer matches "${value}". Ask for the exact name or phone. If it is a new customer, use preview_customer.`)
  throw new ToolError('AMBIGUOUS_CUSTOMER', 'Several customers match. Ask the user which one, then use its customerId.', {
    candidates: found.slice(0, 10).map((c) => ({ customerId: c.id, name: c.fullName, phone: c.phone })),
  })
}

export async function getSale(id: string): Promise<FullSale> {
  const [sale] = isObjectId(id) ? await loadCreditSales({ id }) : []
  if (!sale) throw new ToolError('CREDIT_SALE_NOT_FOUND', 'No credit sale has this creditSaleId. Use list_credit_sales.')
  return sale
}

// ---------- Shared by the previews ----------

type Issue = { code: string; message: string; requiresAcknowledgement?: boolean; [k: string]: unknown }

function acknowledged(required: string[], accepted: boolean) {
  if (required.length && !accepted) {
    throw new ToolError('WARNINGS_NOT_ACKNOWLEDGED', 'Some warnings must be accepted by the user first. Show them, then confirm with acknowledgeWarnings: true.', { warnings: required })
  }
}

/** Something identical recorded after the preview was made, for instance from another screen. */
function refuseNewDuplicates(found: { id: string }[], known: string[]) {
  if (found.some((f) => !known.includes(f.id))) {
    throw new ToolError('DUPLICATE_TRANSACTION', 'The same operation was recorded since the preview. Nothing was changed. Check with the user, then create a new preview if it is really a second one.')
  }
}

const codes = (warnings: Issue[]) => ({
  acknowledge: [...new Set(warnings.filter((w) => w.requiresAcknowledgement).map((w) => w.code))],
  shown: [...new Set(warnings.map((w) => w.code))],
})

/** Business refusals of the shared service, as errors the assistant understands. */
async function refusable<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if (err instanceof ApiError) throw new ToolError(/stock/i.test(err.message) ? 'INSUFFICIENT_STOCK' : 'REJECTED', `${err.message}. Nothing was changed.`)
    throw err
  }
}

const NEXT = (tool: string) => `Show this to the user. Call ${tool} only after they clearly say yes.`

// ---------- New credit sale ----------

type SalePayload = {
  customerId: string
  items: { productId: string; quantity: number; price: number }[]
  initialPayment: number
  monthlyAmount: number
  installments: Installment[]
  acknowledge: string[]
  knownDuplicates: string[]
}

const itemsKey = (items: { productId: string; quantity: number }[]) => {
  const units = new Map<string, number>()
  for (const i of items) units.set(i.productId, (units.get(i.productId) ?? 0) + i.quantity)
  return [...units].map(([id, q]) => `${id}:${q}`).sort().join('|')
}

async function similarSales(db: Db, customerId: string, items: SalePayload['items']) {
  const recent = await db.creditSale.findMany({
    where: { ...ACTIVE_CREDIT, customerId, createdAt: { gte: new Date(Date.now() - DUPLICATE_WINDOW_MS) } },
    select: { id: true, items: { select: { productId: true, quantity: true } } },
  })
  return recent.filter((s) => itemsKey(s.items) === itemsKey(items))
}

type Plan = { monthlyAmount?: number; firstDueDate?: string; installments?: Installment[] }

/** The due dates to record, fixed in the preview so that they are what gets approved. */
async function planOf(plan: Plan, balance: number) {
  if (balance <= 0) return { installments: [], monthlyAmount: money(plan.monthlyAmount ?? 0) }
  if (!plan.installments && !plan.monthlyAmount) throw new ToolError('INVALID_INPUT', 'Give monthlyAmount, or installments with their dates. Ask the user.')
  const installments = await refusable(async () =>
    checkInstallments(plan.installments ?? monthlyInstallments(balance, plan.monthlyAmount!, plan.firstDueDate ?? addMonths(localDate(), 1)), balance)
  )
  return { installments, monthlyAmount: money(plan.monthlyAmount ?? installments[0].amount) }
}

export async function previewCreditSale(
  input: { customer: string; items: { productId?: string; query?: string; quantity: number; price: number }[]; downPayment: number } & Plan,
  principal: Principal
) {
  const customer = await resolveCustomer(input.customer)
  const products = []
  for (const item of input.items) products.push({ ...item, product: await resolveProduct(item) })
  const items = products.map((x) => ({ productId: x.product.id, quantity: x.quantity, price: money(x.price) }))
  const totalPrice = money(items.reduce((s, i) => s + i.price * i.quantity, 0))
  const downPayment = money(input.downPayment)
  if (downPayment > totalPrice) throw new ToolError('INVALID_AMOUNT', `The down payment is larger than the total (${totalPrice} MAD).`)

  const remaining = money(totalPrice - downPayment)
  const { installments, monthlyAmount } = await planOf(input, remaining)

  const warnings: Issue[] = []
  const requested = new Map<string, number>()
  for (const x of products) {
    const units = (requested.get(x.product.id) ?? 0) + x.quantity
    requested.set(x.product.id, units)
    if (units > x.product.quantity) {
      throw new ToolError('INSUFFICIENT_STOCK', `"${x.product.name}": ${units} requested, ${x.product.quantity} in the stores. Credit sales leave from the stores${x.product.warehouseQuantity ? `; ${x.product.warehouseQuantity} more are in the warehouse and can be transferred first` : ''}.`)
    }
    if (x.product.basePrice <= 0) warnings.push({ code: 'NO_COST', message: `"${x.product.name}" has no purchase price: the profit of this sale will be unknown.` })
    else if (x.price < x.product.basePrice) warnings.push({ code: 'BELOW_COST', requiresAcknowledgement: true, message: `"${x.product.name}" would be sold below its purchase cost.` })
  }
  const duplicates = await similarSales(prisma, customer.id, items)
  if (duplicates.length) {
    warnings.push({ code: 'POSSIBLE_DUPLICATE_SALE', requiresAcknowledgement: true, message: 'The same products were already sold on credit to this customer in the last 24 hours. Ask if this is really another sale.', creditSaleIds: duplicates.map((d) => d.id) })
  }

  const { acknowledge, shown } = codes(warnings)
  const seesCost = principal.scopes.includes('costs:read') && principal.scopes.includes('financial:read')
  const payload: SalePayload = { customerId: customer.id, items, initialPayment: downPayment, monthlyAmount, installments, acknowledge, knownDuplicates: duplicates.map((d) => d.id) }
  const lines = products.map((x) => ({
    productId: x.product.id, name: x.product.name, sku: x.product.sku, quantity: x.quantity, price: money(x.price), total: money(x.price * x.quantity),
    storeStockBefore: x.product.quantity, storeStockAfter: x.product.quantity - requested.get(x.product.id)!,
    ...(seesCost ? { purchaseCost: x.product.basePrice || null, grossProfit: x.product.basePrice > 0 ? money((x.price - x.product.basePrice) * x.quantity) : null } : {}),
  }))
  const preview = await createPreview({
    kind: 'CREDIT_SALE',
    principal,
    title: `Vente à crédit — ${customer.fullName}`,
    payload,
    summary: {
      amounts: { totalPrice, downPayment, remaining, monthlyAmount },
      schedule: installments,
      warnings: shown,
      products: lines.map((l) => ({ name: l.name, sku: l.sku, quantity: l.quantity, currentStock: l.storeStockBefore, projectedStock: l.storeStockAfter })),
    },
  })
  return {
    status: 'READY', ...preview, canConfirm: true, stockChanged: false,
    customer: { customerId: customer.id, name: customer.fullName, phone: customer.phone },
    items: lines, totalPrice, downPayment, remaining, monthlyAmount,
    numberOfInstallments: installments.length, installments,
    dueDatesProposed: remaining > 0 && !input.installments && !input.firstDueDate, currency: CURRENCY, warnings,
    nextStep: NEXT('confirm_credit_sale'),
  }
}

export function confirmCreditSale(previewId: string, accepted: boolean, principal: Principal) {
  return confirmPreview(previewId, 'CREDIT_SALE', principal, 'confirm_credit_sale', async (tx, row) => {
    const p = row.payload as unknown as SalePayload
    acknowledged(p.acknowledge, accepted)
    refuseNewDuplicates(await similarSales(tx, p.customerId, p.items), p.knownDuplicates)
    const sale = await refusable(() => createCreditSale(tx, { ...p, userId: principal.user.id, source: sourceOf(principal) }))
    return {
      status: 'CONFIRMED', creditSaleId: sale.id, totalPrice: sale.totalPrice, downPayment: sale.initialPayment,
      remaining: money(sale.totalPrice - sale.amountPaid), monthlyAmount: sale.monthlyAmount, installments: p.installments, stockUpdated: true, currency: CURRENCY,
    }
  })
}

// ---------- Payment ----------

type PaymentPayload = { creditSaleId: string; amount: number; amountPaidBefore: number; acknowledge: string[]; knownDuplicates: string[] }

async function similarPayments(db: Db, creditSaleId: string, amount: number) {
  const all = await db.payment.findMany({ where: { creditSaleId } })
  const since = Date.now() - DUPLICATE_WINDOW_MS
  return all.filter((p) => p.amount === amount && p.kind !== 'DOWN_PAYMENT' && p.date.getTime() >= since && !isReversed(p, all))
}

export async function previewPayment(input: { creditSaleId?: string; customer?: string; amount: number }, principal: Principal) {
  let sale: FullSale
  if (input.creditSaleId) sale = await getSale(input.creditSaleId)
  else {
    if (!input.customer) throw new ToolError('INVALID_INPUT', 'Give creditSaleId or customer.')
    const customer = await resolveCustomer(input.customer)
    const open = (await loadCreditSales({ ...ACTIVE_CREDIT, customerId: customer.id })).filter((s) => money(s.totalPrice - s.amountPaid) > 0)
    if (!open.length) throw new ToolError('NOTHING_TO_PAY', `${customer.fullName} has no unpaid credit sale.`)
    if (open.length > 1) {
      throw new ToolError('AMBIGUOUS_CREDIT_SALE', `${customer.fullName} has several unpaid credit sales. Ask the user which one is being paid.`, {
        candidates: open.map((s) => ({ creditSaleId: s.id, date: localDate(s.createdAt), products: s.productName, remaining: money(s.totalPrice - s.amountPaid) })),
      })
    }
    sale = open[0]
  }
  if (sale.reversedAt) throw new ToolError('ALREADY_REVERSED', 'This credit sale was reversed.')
  const amount = money(input.amount)
  const before = money(sale.totalPrice - sale.amountPaid)
  if (before <= 0) throw new ToolError('NOTHING_TO_PAY', 'This credit sale is already fully paid.')
  if (amount > before) throw new ToolError('PAYMENT_TOO_LARGE', `Only ${before} MAD remain on this sale.`, { remaining: before })

  const duplicates = await similarPayments(prisma, sale.id, amount)
  const warnings: Issue[] = duplicates.length
    ? [{ code: 'POSSIBLE_DUPLICATE_PAYMENT', requiresAcknowledgement: true, message: 'The same amount was already recorded on this sale in the last 24 hours. Ask if this is really another payment.', paymentIds: duplicates.map((d) => d.id) }]
    : []
  const { acknowledge, shown } = codes(warnings)
  const payload: PaymentPayload = { creditSaleId: sale.id, amount, amountPaidBefore: sale.amountPaid, acknowledge, knownDuplicates: duplicates.map((d) => d.id) }
  const after = money(before - amount)
  const preview = await createPreview({
    kind: 'CREDIT_PAYMENT', principal, title: `Paiement — ${sale.customer.fullName}`, payload,
    summary: { note: sale.productName, amounts: { payment: amount, balanceBefore: before, balanceAfter: after }, warnings: shown },
  })
  return {
    status: 'READY', ...preview, canConfirm: true, creditSaleId: sale.id,
    customer: { customerId: sale.customer.id, name: sale.customer.fullName, phone: sale.customer.phone }, products: sale.productName,
    amount, balanceBefore: before, balanceAfter: after, currency: CURRENCY, warnings, nextStep: NEXT('confirm_credit_payment'),
  }
}

async function sameBalance(tx: Prisma.TransactionClient, creditSaleId: string, amountPaid: number) {
  const sale = await tx.creditSale.findUnique({ where: { id: creditSaleId } })
  if (!sale || sale.amountPaid !== amountPaid || sale.reversedAt) {
    throw new ToolError('STALE_PREVIEW', 'The balance of this sale changed since the preview. Create a new preview.')
  }
}

export function confirmPayment(previewId: string, accepted: boolean, principal: Principal) {
  return confirmPreview(previewId, 'CREDIT_PAYMENT', principal, 'confirm_credit_payment', async (tx, row) => {
    const p = row.payload as unknown as PaymentPayload
    acknowledged(p.acknowledge, accepted)
    refuseNewDuplicates(await similarPayments(tx, p.creditSaleId, p.amount), p.knownDuplicates)
    await sameBalance(tx, p.creditSaleId, p.amountPaidBefore)
    const payment = await refusable(() => addCreditPayment(tx, { creditSaleId: p.creditSaleId, amount: p.amount, userId: principal.user.id }))
    return { status: 'CONFIRMED', paymentId: payment.id, creditSaleId: p.creditSaleId, amount: payment.amount, balanceAfter: payment.remaining, currency: CURRENCY }
  })
}

// ---------- Due dates ----------

type SchedulePayload = { creditSaleId: string; installments: Installment[]; monthlyAmount: number; amountPaidBefore: number }

export async function previewSchedule(input: { creditSaleId: string; reason: string } & Plan, principal: Principal) {
  const sale = await getSale(input.creditSaleId)
  if (sale.reversedAt) throw new ToolError('ALREADY_REVERSED', 'This credit sale was reversed.')
  const remaining = money(sale.totalPrice - sale.amountPaid)
  if (remaining <= 0) throw new ToolError('NOTHING_TO_PAY', 'This credit sale is already fully paid.')
  if (!input.installments && !input.firstDueDate) throw new ToolError('INVALID_INPUT', 'Give firstDueDate, or installments with their dates. Ask the user.')
  const { installments, monthlyAmount } = await planOf({ ...input, monthlyAmount: input.monthlyAmount ?? (input.installments ? undefined : sale.monthlyAmount) }, remaining)
  const current = scheduleOf(sale)
  const payload: SchedulePayload = { creditSaleId: sale.id, installments, monthlyAmount, amountPaidBefore: sale.amountPaid }
  const preview = await createPreview({
    kind: 'CREDIT_SCHEDULE', principal, title: `Échéances — ${sale.customer.fullName}`, payload,
    summary: {
      reason: input.reason, note: sale.productName, amounts: { remaining, monthlyAmount, ...(current.overdueAmount ? { overdue: current.overdueAmount } : {}) },
      scheduleBefore: current.installments.filter((x) => x.remaining > 0).map((x) => ({ dueDate: x.dueDate, amount: x.remaining })), schedule: installments,
    },
  })
  return {
    status: 'READY', ...preview, canConfirm: true, creditSaleId: sale.id,
    customer: { customerId: sale.customer.id, name: sale.customer.fullName, phone: sale.customer.phone }, products: sale.productName, remaining,
    datesBefore: { source: current.dueDatesSource, overdueAmount: current.overdueAmount, nextDueDate: current.nextDueDate }, installments, monthlyAmount,
    reason: input.reason, currency: CURRENCY, warnings: [], nextStep: NEXT('confirm_credit_schedule'),
  }
}

export function confirmSchedule(previewId: string, principal: Principal) {
  return confirmPreview(previewId, 'CREDIT_SCHEDULE', principal, 'confirm_credit_schedule', async (tx, row) => {
    const p = row.payload as unknown as SchedulePayload
    await sameBalance(tx, p.creditSaleId, p.amountPaidBefore)
    const done = await refusable(() => setDueDates(tx, p))
    return { status: 'CONFIRMED', creditSaleId: p.creditSaleId, remaining: done.remaining, installments: p.installments, currency: CURRENCY }
  })
}

// ---------- Corrections ----------

export type Correction = { action: 'REVERSE_SALE' | 'REVERSE_PAYMENT' | 'CORRECT_PAYMENT'; creditSaleId?: string; paymentId?: string; newAmount?: number; reason: string }
type CorrectionPayload = { action: Correction['action']; creditSaleId: string; paymentId: string | null; newAmount: number | null; reason: string; amountPaidBefore: number }

export async function previewCorrection(input: Correction, principal: Principal) {
  const { action, reason } = input
  let saleId = input.creditSaleId
  if (action !== 'REVERSE_SALE') {
    const payment = input.paymentId && isObjectId(input.paymentId) ? await prisma.payment.findUnique({ where: { id: input.paymentId } }) : null
    if (!payment) throw new ToolError('PAYMENT_NOT_FOUND', 'No payment has this paymentId. Use get_credit_sale.')
    saleId = payment.creditSaleId
  }
  const sale = await getSale(saleId ?? '')
  if (sale.reversedAt) throw new ToolError('ALREADY_REVERSED', 'This credit sale was already reversed.')

  const payload: CorrectionPayload = { action, creditSaleId: sale.id, paymentId: null, newAmount: null, reason, amountPaidBefore: sale.amountPaid }
  const base = { creditSaleId: sale.id, customer: { customerId: sale.customer.id, name: sale.customer.fullName, phone: sale.customer.phone }, products: sale.productName, reason, currency: CURRENCY }
  const balanceBefore = money(sale.totalPrice - sale.amountPaid)

  if (action === 'REVERSE_SALE') {
    const stock = new Map((await prisma.product.findMany({ where: { id: { in: sale.items.map((i) => i.productId) } } })).map((p) => [p.id, p]))
    const gone = sale.items.find((i) => !stock.has(i.productId))
    if (gone) throw new ToolError('PRODUCT_NOT_FOUND', `"${gone.productName}" was deleted, so its stock cannot be restored.`)
    const returned = [...new Set(sale.items.map((i) => i.productId))].map((id) => {
      const p = stock.get(id)!
      const quantity = sale.items.filter((i) => i.productId === id).reduce((s, i) => s + i.quantity, 0)
      return { productId: id, name: p.name, sku: p.sku, quantity, storeStockBefore: p.quantity, storeStockAfter: p.quantity + quantity }
    })
    const paid = money(sale.amountPaid)
    const preview = await createPreview({
      kind: 'CREDIT_CORRECTION', principal, title: `Annulation vente à crédit — ${sale.customer.fullName}`, payload,
      summary: { reason, amounts: { totalPrice: money(sale.totalPrice), paymentsCancelled: paid, balanceBefore, balanceAfter: 0 }, warnings: paid > 0 ? ['PAYMENTS_CANCELLED'] : [], products: returned.map((r) => ({ name: r.name, sku: r.sku, quantity: r.quantity, currentStock: r.storeStockBefore, projectedStock: r.storeStockAfter })) },
    })
    return {
      status: 'READY', action, ...preview, canConfirm: true, stockChanged: false, ...base, totalPrice: money(sale.totalPrice), paymentsCancelled: paid, returnedToStores: returned,
      warnings: paid > 0 ? [{ code: 'PAYMENTS_CANCELLED', message: `${paid} MAD already paid will be cancelled too. The money must be given back to the customer, or recorded on the corrected sale.` }] : [],
      nextStep: NEXT('confirm_credit_correction'),
    }
  }

  const payment = sale.payments.find((p) => p.id === input.paymentId)!
  if (payment.kind === 'REVERSAL' || isReversed(payment, sale.payments)) throw new ToolError('ALREADY_REVERSED', 'This payment was already reversed.')
  payload.paymentId = payment.id
  if (action === 'CORRECT_PAYMENT') {
    if (input.newAmount === undefined) throw new ToolError('INVALID_INPUT', 'Give newAmount, the amount really received.')
    payload.newAmount = money(input.newAmount)
    if (payload.newAmount === payment.amount) throw new ToolError('NOTHING_TO_CHANGE', 'The payment already has this amount.')
  }
  const balanceAfter = money(balanceBefore + payment.amount - (payload.newAmount ?? 0))
  if (balanceAfter < 0) throw new ToolError('PAYMENT_TOO_LARGE', 'With this amount the customer would have paid more than the price.')
  const preview = await createPreview({
    kind: 'CREDIT_CORRECTION', principal, title: `${action === 'REVERSE_PAYMENT' ? 'Annulation' : 'Correction'} paiement — ${sale.customer.fullName}`, payload,
    summary: { reason, note: sale.productName, amounts: { paymentBefore: payment.amount, paymentAfter: payload.newAmount ?? 0, balanceBefore, balanceAfter } },
  })
  return {
    status: 'READY', action, ...preview, canConfirm: true, ...base, paymentId: payment.id, paymentDate: localDate(payment.date), amountBefore: payment.amount, amountAfter: payload.newAmount ?? 0,
    balanceBefore, balanceAfter, warnings: [], nextStep: NEXT('confirm_credit_correction'),
  }
}

export function confirmCorrection(previewId: string, principal: Principal) {
  return confirmPreview(previewId, 'CREDIT_CORRECTION', principal, 'confirm_credit_correction', async (tx, row) => {
    const p = row.payload as unknown as CorrectionPayload
    await sameBalance(tx, p.creditSaleId, p.amountPaidBefore)
    const userId = principal.user.id
    if (p.action === 'REVERSE_SALE') {
      const done = await refusable(() => reverseCreditSale(tx, { creditSaleId: p.creditSaleId, reason: p.reason, userId, source: sourceOf(principal) }))
      return { status: 'CONFIRMED', action: p.action, ...done, currency: CURRENCY }
    }
    const done = await refusable(() => correctCreditPayment(tx, { paymentId: p.paymentId!, newAmount: p.newAmount, reason: p.reason, userId }))
    return {
      status: 'CONFIRMED', action: p.action, creditSaleId: p.creditSaleId, reversalPaymentId: done.reversal.id, newPaymentId: done.payment?.id ?? null,
      balanceAfter: (done.payment ?? done.reversal).remaining, currency: CURRENCY,
    }
  })
}

export { OVERDUE_RULE }
