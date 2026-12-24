import type { PaymentStatus, Prisma } from '@prisma/client'
import { ApiError } from '@/lib/permissions'
import { applyStockChange } from '@/lib/stock-service'
import { CREDIT_REFERENCE } from '@/lib/stock-references'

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
  userId: string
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
      reason: 'Credit sale', reference: `${CREDIT_REFERENCE}${sale.id}`, userId: input.userId,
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
  if (down) await tx.creditSale.update({ where: { id: sale.id }, data: { initialPayment: newAmount } })
  return { creditSaleId: sale.id, amountPaid: corrected.amountPaid, reversal: reversal.payment, payment: corrected.payment }
}

/** Puts the goods back in the stores and cancels the payments. Nothing is deleted. */
export async function reverseCreditSale(tx: Tx, input: { creditSaleId: string; reason: string; userId: string }) {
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
      reason: `Annulation vente à crédit : ${reason}`, reference: `${CREDIT_REFERENCE}${sale.id}`, userId,
    })
    stock.push({ productId: i.productId, name: product.name, returnedQuantity: i.quantity, previousStoreStock: before.quantity, newStoreStock: product.quantity, movementId: movement.id })
  }
  await tx.creditSale.update({ where: { id: sale.id }, data: { reversedAt: new Date(), reversedById: userId, reversalReason: reason } })
  return { creditSaleId: sale.id, paymentsCancelled: round(sale.amountPaid), stock }
}

// ---------- Schedule ----------

/** `date` plus `months` months, on the last day when the month is shorter. Days are YYYY-MM-DD. */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number)
  const last = new Date(Date.UTC(y, m + months, 0)).getUTCDate()
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10)
}

export const OVERDUE_RULE =
  'The app stores no due dates. They are derived: the down payment is due on the day of the sale, then one monthly amount each month from the sale date.'

export function creditSchedule(sale: { totalPrice: number; initialPayment: number; monthlyAmount: number; amountPaid: number }, saleDate: string, today: string) {
  const remaining = round(sale.totalPrice - sale.amountPaid)
  if (remaining <= 0) return { remaining: 0, overdueAmount: 0, overdueSince: null, daysLate: 0, nextDueDate: null }
  // Without a monthly amount there is no schedule to be late on.
  if (!(sale.monthlyAmount > 0)) return { remaining, overdueAmount: null, overdueSince: null, daysLate: null, nextDueDate: null }
  const dueAfter = (n: number) => Math.min(sale.totalPrice, sale.initialPayment + n * sale.monthlyAmount)
  const unpaid = (n: number) => round(dueAfter(n)) > round(sale.amountPaid)
  // Installments whose date has passed; one due today is not late yet.
  let passed = 0
  while (addMonths(saleDate, passed + 1) < today && dueAfter(passed) < sale.totalPrice) passed++
  let firstUnpaid = 0
  while (!unpaid(firstUnpaid) && dueAfter(firstUnpaid) < sale.totalPrice) firstUnpaid++
  const overdue = saleDate < today ? Math.max(0, round(dueAfter(passed) - sale.amountPaid)) : 0
  const overdueSince = overdue > 0 ? addMonths(saleDate, firstUnpaid) : null
  return {
    remaining,
    overdueAmount: overdue,
    overdueSince,
    daysLate: overdueSince ? Math.round((Date.parse(today) - Date.parse(overdueSince)) / 86_400_000) : 0,
    nextDueDate: dueAfter(passed) < sale.totalPrice ? addMonths(saleDate, passed + 1) : null,
  }
}
