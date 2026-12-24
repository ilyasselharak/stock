import type { PaymentStatus, Prisma } from '@prisma/client'
import { ApiError } from '@/lib/permissions'
import { applyStockChange } from '@/lib/stock-service'
import { CREDIT_REFERENCE } from '@/lib/stock-references'
import { isValidDate, localDate } from '@/lib/mcp/time'

// Rules of credit sales, shared by the dashboard and the AI integration. Everything here
// runs in a transaction (runStockTransaction), so simultaneous changes are applied in turn.

type Tx = Prisma.TransactionClient

/** Sales that still count. Older documents have no reversedAt field at all. */
export const ACTIVE_CREDIT = { OR: [{ reversedAt: null }, { reversedAt: { isSet: false } }] } satisfies Prisma.CreditSaleWhereInput

const round = (n: number) => Math.round((n + Number.EPSILON * Math.sign(n)) * 100) / 100

export function creditStatus(totalPrice: number, amountPaid: number): PaymentStatus {
  if (amountPaid <= 0) return 'UNPAID'
  if (round(amountPaid) >= round(totalPrice)) return 'COMPLETED'
  return 'PARTIALLY_PAID'
}

export type CreditSaleInput = {
  customerId: string
  items: { productId: string; productName?: string; quantity: number; price: number }[]
  initialPayment: number
  monthlyAmount: number
  // Due dates: exact installments, or the first of the monthly ones (default: in one month).
  installments?: Installment[]
  firstDueDate?: string
  userId: string
  source?: string
}

/** Creates the sale, its down payment and its stock movements, with the cost at this moment. */
export async function createCreditSale(tx: Tx, input: CreditSaleInput) {
  if (!(await tx.customer.findUnique({ where: { id: input.customerId } }))) throw new ApiError(404, 'Customer not found')

  const items = []
  const requested = new Map<string, number>()
  for (const item of input.items) {
    const product = await tx.product.findUnique({ where: { id: item.productId } })
    if (!product) throw new ApiError(404, 'Product not found')
    const units = (requested.get(product.id) ?? 0) + item.quantity
    requested.set(product.id, units)
    if (units > product.quantity) throw new ApiError(400, `Insufficient stock for ${product.name}`)
    // 0 means the purchase price was never entered: the profit is unknown, not 100%.
    const unitCost = product.basePrice > 0 ? product.basePrice : null
    items.push({
      productId: product.id,
      productName: item.productName || product.name,
      quantity: item.quantity,
      price: item.price,
      total: round(item.price * item.quantity),
      unitCost,
      profit: unitCost === null ? null : round((item.price - unitCost) * item.quantity),
    })
  }
  const totalPrice = round(items.reduce((s, i) => s + i.total, 0))
  const { initialPayment } = input
  if (initialPayment > totalPrice) throw new ApiError(400, 'Initial payment cannot exceed total price')

  const today = localDate()
  const balance = round(totalPrice - initialPayment)
  const installments = balance > 0
    ? checkInstallments(input.installments ?? monthlyInstallments(balance, input.monthlyAmount, input.firstDueDate ?? addMonths(today, 1)), balance, today)
    : []

  const sale = await tx.creditSale.create({
    data: {
      customerId: input.customerId,
      productName: items.map((i) => i.productName).join(', '),
      totalPrice,
      initialPayment,
      monthlyAmount: input.monthlyAmount,
      amountPaid: initialPayment,
      status: creditStatus(totalPrice, initialPayment),
      userId: input.userId,
      reversedAt: null,
      dueDates: [
        ...(initialPayment > 0 ? [{ dueDate: today, amount: initialPayment, kind: 'DOWN_PAYMENT' }] : []),
        ...installments.map((x) => ({ ...x, kind: 'INSTALLMENT' })),
      ],
      items: { create: items },
      payments:
        initialPayment > 0
          ? { create: { amount: initialPayment, remaining: round(totalPrice - initialPayment), kind: 'DOWN_PAYMENT', userId: input.userId } }
          : undefined,
    },
    include: { payments: true, items: true },
  })
  for (const i of items) {
    await applyStockChange(tx, {
      productId: i.productId, quantity: i.quantity, type: 'OUT', location: 'STORE',
      reason: 'Credit sale', reference: `${CREDIT_REFERENCE}${sale.id}`, userId: input.userId, source: input.source,
    })
  }
  return sale
}

async function activeSale(tx: Tx, id: string) {
  const sale = await tx.creditSale.findUnique({ where: { id }, include: { items: true, payments: { orderBy: { date: 'asc' } } } })
  if (!sale) throw new ApiError(404, 'Credit sale not found')
  if (sale.reversedAt) throw new ApiError(409, 'This credit sale was reversed')
  return sale
}

async function savePayment(tx: Tx, sale: { id: string; totalPrice: number; amountPaid: number }, data: { amount: number; kind: string; userId: string; reversesId?: string; reason?: string }) {
  const amountPaid = round(sale.amountPaid + data.amount)
  await tx.creditSale.update({ where: { id: sale.id }, data: { amountPaid, status: creditStatus(sale.totalPrice, amountPaid) } })
  const payment = await tx.payment.create({ data: { ...data, creditSaleId: sale.id, remaining: round(sale.totalPrice - amountPaid) } })
  return { payment, amountPaid }
}

export async function addCreditPayment(tx: Tx, input: { creditSaleId: string; amount: number; userId: string }) {
  const sale = await activeSale(tx, input.creditSaleId)
  const remaining = round(sale.totalPrice - sale.amountPaid)
  if (round(input.amount) > remaining) throw new ApiError(400, `Payment exceeds remaining balance (${remaining})`)
  return (await savePayment(tx, sale, { amount: round(input.amount), kind: 'INSTALLMENT', userId: input.userId })).payment
}

type PaymentRow = { id: string; amount: number; kind: string | null; reversesId: string | null }

export function isReversed(payment: { id: string }, all: PaymentRow[]): boolean {
  return all.some((p) => p.reversesId === payment.id)
}

/** Older payments have no kind: the down payment is the first one, of the agreed amount. */
export function isDownPayment(payment: PaymentRow, sale: { initialPayment: number; payments: PaymentRow[] }): boolean {
  return payment.kind ? payment.kind === 'DOWN_PAYMENT' : sale.payments[0]?.id === payment.id && payment.amount === sale.initialPayment
}

/** Cancels a payment with an opposite one, then records the right amount if there is one. */
export async function correctCreditPayment(tx: Tx, input: { paymentId: string; newAmount: number | null; reason: string; userId: string }) {
  const found = await tx.payment.findUnique({ where: { id: input.paymentId } })
  if (!found) throw new ApiError(404, 'Payment not found')
  const sale = await activeSale(tx, found.creditSaleId)
  if (found.kind === 'REVERSAL') throw new ApiError(400, 'A reversal cannot be corrected')
  if (isReversed(found, sale.payments)) throw new ApiError(409, 'This payment was already reversed')
  const newAmount = input.newAmount === null ? null : round(input.newAmount)
  if (newAmount !== null && round(sale.amountPaid - found.amount + newAmount) > round(sale.totalPrice)) throw new ApiError(400, 'Payment exceeds remaining balance')

  const { reason, userId } = input
  const reversal = await savePayment(tx, sale, { amount: -found.amount, kind: 'REVERSAL', reversesId: found.id, reason, userId })
  if (newAmount === null) return { creditSaleId: sale.id, amountPaid: reversal.amountPaid, reversal: reversal.payment, payment: null }

  const down = isDownPayment(found, sale)
  const corrected = await savePayment(tx, { ...sale, amountPaid: reversal.amountPaid }, { amount: newAmount, kind: down ? 'DOWN_PAYMENT' : 'INSTALLMENT', reason, userId })
  if (down) await tx.creditSale.update({ where: { id: sale.id }, data: { initialPayment: newAmount, dueDates: withDownPayment(sale.dueDates, newAmount) } })
  return { creditSaleId: sale.id, amountPaid: corrected.amountPaid, reversal: reversal.payment, payment: corrected.payment }
}

/** Puts the goods back in the stores and cancels the payments. Nothing is deleted. */
export async function reverseCreditSale(tx: Tx, input: { creditSaleId: string; reason: string; userId: string; source?: string }) {
  const sale = await activeSale(tx, input.creditSaleId)
  const { reason, userId } = input
  let amountPaid = sale.amountPaid
  for (const p of sale.payments) {
    if (p.kind === 'REVERSAL' || isReversed(p, sale.payments)) continue
    amountPaid = (await savePayment(tx, { ...sale, amountPaid }, { amount: -p.amount, kind: 'REVERSAL', reversesId: p.id, reason, userId })).amountPaid
  }
  const stock = []
  for (const i of sale.items) {
    const { before, product, movement } = await applyStockChange(tx, {
      productId: i.productId, quantity: i.quantity, type: 'IN', location: 'STORE',
      reason: `Annulation vente à crédit : ${reason}`, reference: `${CREDIT_REFERENCE}${sale.id}`, userId, source: input.source,
    })
    stock.push({ productId: i.productId, name: product.name, returnedQuantity: i.quantity, previousStoreStock: before.quantity, newStoreStock: product.quantity, movementId: movement.id })
  }
  await tx.creditSale.update({ where: { id: sale.id }, data: { reversedAt: new Date(), reversedById: userId, reversalReason: reason } })
  return { creditSaleId: sale.id, paymentsCancelled: round(sale.amountPaid), stock }
}

// ---------- Due dates ----------

export type Installment = { dueDate: string; amount: number }
type Due = Installment & { kind: string }

const MAX_INSTALLMENTS = 240

/** `date` plus `months` months, on the last day when the month is shorter. Days are YYYY-MM-DD. */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number)
  const last = new Date(Date.UTC(y, m + months, 0)).getUTCDate()
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10)
}

/** One monthly amount each month from the first date; the last one is what is left. */
export function monthlyInstallments(balance: number, monthlyAmount: number, firstDueDate: string): Installment[] {
  if (!(monthlyAmount > 0)) throw new ApiError(400, 'The monthly amount is missing')
  if (!isValidDate(firstDueDate)) throw new ApiError(400, 'The first due date is not a real date')
  if (balance / monthlyAmount > MAX_INSTALLMENTS) throw new ApiError(400, `More than ${MAX_INSTALLMENTS} installments: the monthly amount is too small`)
  const list: Installment[] = []
  for (let left = round(balance); left > 0; left = round(left - monthlyAmount)) {
    list.push({ dueDate: addMonths(firstDueDate, list.length), amount: round(Math.min(left, monthlyAmount)) })
  }
  return list
}

/** Sorted installments, refused unless they are real, future, and add up to the balance. */
export function checkInstallments(list: Installment[], balance: number, today = localDate()): Installment[] {
  const sorted = list.map((x) => ({ dueDate: x.dueDate, amount: round(x.amount) })).sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1))
  if (sorted.length > MAX_INSTALLMENTS) throw new ApiError(400, `More than ${MAX_INSTALLMENTS} installments`)
  if (sorted.some((x) => !isValidDate(x.dueDate))) throw new ApiError(400, 'A due date is not a real date')
  if (sorted.some((x) => x.dueDate < today)) throw new ApiError(400, 'A due date is already in the past')
  if (sorted.some((x) => x.dueDate > addMonths(today, MAX_INSTALLMENTS))) throw new ApiError(400, 'A due date is too far in the future')
  if (new Set(sorted.map((x) => x.dueDate)).size !== sorted.length) throw new ApiError(400, 'Two installments have the same due date')
  if (sorted.some((x) => !(x.amount > 0))) throw new ApiError(400, 'An installment has no amount')
  const total = round(sorted.reduce((s, x) => s + x.amount, 0))
  if (total !== round(balance)) throw new ApiError(400, `The installments add up to ${total}, but ${round(balance)} is left to pay`)
  return sorted
}

/** Replaces the due dates of what is still unpaid. */
export async function setDueDates(tx: Tx, input: { creditSaleId: string; installments: Installment[]; monthlyAmount?: number }) {
  const sale = await activeSale(tx, input.creditSaleId)
  const remaining = round(sale.totalPrice - sale.amountPaid)
  if (remaining <= 0) throw new ApiError(400, 'This credit sale is already fully paid')
  const today = localDate()
  const installments = checkInstallments(input.installments, remaining, today)
  const before = sale.dueDates
  const dueDates: Due[] = [
    ...(sale.amountPaid > 0 ? [{ dueDate: today, amount: sale.amountPaid, kind: 'PAID_BEFORE' }] : []),
    ...installments.map((x) => ({ ...x, kind: 'INSTALLMENT' })),
  ]
  await tx.creditSale.update({ where: { id: sale.id }, data: { dueDates, ...(input.monthlyAmount ? { monthlyAmount: input.monthlyAmount } : {}) } })
  return { before, dueDates, remaining }
}

/** A corrected down payment changes what is left for the last installments, not the dates. */
export function withDownPayment(dueDates: Due[], amount: number, today = localDate()): Due[] {
  const [down, ...rest] = dueDates
  if (down?.kind !== 'DOWN_PAYMENT') return dueDates
  let extra = round(down.amount - amount)
  if (extra > 0) {
    const last = rest.pop() ?? { dueDate: addMonths(today, 1), amount: 0, kind: 'INSTALLMENT' }
    rest.push({ ...last, amount: round(last.amount + extra) })
  }
  while (extra < 0 && rest.length) {
    const last = rest.pop()!
    const kept = round(last.amount + extra)
    if (kept > 0) rest.push({ ...last, amount: kept })
    extra = Math.min(0, kept)
  }
  return [{ ...down, amount }, ...rest]
}

export const OVERDUE_RULE =
  'dueDatesSource RECORDED: the dates agreed for this sale. ESTIMATED: an older sale without recorded dates; one monthly amount is assumed each month from the sale date, so say it is an estimate. Payments cover the earliest dates first. A payment due today is not late.'

export type Schedulable = { totalPrice: number; initialPayment: number; monthlyAmount: number; amountPaid: number; dueDates?: Due[] }

function estimatedDueDates(sale: Schedulable, saleDate: string): Due[] {
  // Without a monthly amount there is no schedule to be late on.
  if (!(sale.monthlyAmount > 0)) return []
  const list: Due[] = sale.initialPayment > 0 ? [{ dueDate: saleDate, amount: sale.initialPayment, kind: 'DOWN_PAYMENT' }] : []
  let left = round(sale.totalPrice - sale.initialPayment)
  for (let n = 1; left > 0; n++) {
    const amount = n < MAX_INSTALLMENTS ? Math.min(left, sale.monthlyAmount) : left
    list.push({ dueDate: addMonths(saleDate, n), amount: round(amount), kind: 'INSTALLMENT' })
    left = round(left - amount)
  }
  return list
}

export function creditSchedule(sale: Schedulable, saleDate: string, today: string) {
  const recorded = Boolean(sale.dueDates?.length)
  const remaining = Math.max(0, round(sale.totalPrice - sale.amountPaid))
  let pool = sale.amountPaid
  const installments = (recorded ? sale.dueDates! : estimatedDueDates(sale, saleDate)).map((x) => {
    const paid = round(Math.max(0, Math.min(pool, x.amount)))
    pool = round(pool - paid)
    const left = round(x.amount - paid)
    const status = left <= 0 ? 'PAID' : x.dueDate < today ? 'LATE' : paid > 0 ? 'PARTIALLY_PAID' : 'UPCOMING'
    return { dueDate: x.dueDate, kind: x.kind, amount: x.amount, paid, remaining: left, status }
  })
  const known = installments.length > 0 || remaining === 0
  const late = installments.filter((x) => x.status === 'LATE')
  const next = installments.find((x) => x.remaining > 0 && x.dueDate >= today)
  return {
    remaining,
    overdueAmount: known ? round(late.reduce((s, x) => s + x.remaining, 0)) : null,
    overdueSince: late[0]?.dueDate ?? null,
    daysLate: !known ? null : late.length ? Math.round((Date.parse(today) - Date.parse(late[0].dueDate)) / 86_400_000) : 0,
    nextDueDate: next?.dueDate ?? null,
    nextDueAmount: next?.remaining ?? null,
    dueDatesSource: installments.length ? (recorded ? ('RECORDED' as const) : ('ESTIMATED' as const)) : null,
    installments,
  }
}
