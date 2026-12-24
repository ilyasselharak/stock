import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin, ApiError } from '@/lib/permissions'
import { z } from 'zod'
import { zodMessage } from '@/lib/zod-helper'
import { apiHandler } from '@/lib/api-handler'
import { creditStatus, isDownPayment, isReversed, withDownPayment } from '@/lib/credit-service'
import { audit } from '@/lib/mcp/audit'
import { runStockTransaction } from '@/lib/stock-service'

const paymentSchema = z.object({
  amount: z.coerce.number().positive(),
})

type Context = { params: Promise<{ id: string }> }

export const PUT = apiHandler(async function PUT(request: NextRequest, ctx: Context) {
  const session = await requireAdmin()
  const { id } = await ctx.params
  if (!id) {
    return NextResponse.json({ error: 'Missing payment ID' }, { status: 400 })
  }

  const body = await request.json()
  const parsed = paymentSchema.safeParse(body)
  if (!parsed.success) throw new ApiError(400, zodMessage(parsed.error))

  const { amount: newAmount } = parsed.data
  await runStockTransaction(async (tx) => {
    const payment = await tx.payment.findUnique({ where: { id }, include: { creditSale: true } })
    if (!payment) throw new ApiError(404, 'Payment not found')
    const { creditSale } = payment
    const payments = await tx.payment.findMany({ where: { creditSaleId: creditSale.id }, orderBy: { date: 'asc' } })
    if (creditSale.reversedAt || payment.kind === 'REVERSAL' || isReversed(payment, payments)) {
      throw new ApiError(409, 'This payment was reversed and cannot be edited')
    }

    const newAmountPaid = creditSale.amountPaid - payment.amount + newAmount
    if (newAmountPaid > creditSale.totalPrice) throw new ApiError(400, 'Payment exceeds remaining balance')

    let remaining = creditSale.totalPrice
    for (const p of payments) {
      const amount = p.id === id ? newAmount : p.amount
      remaining = Math.max(0, remaining - amount)
      await tx.payment.update({ where: { id: p.id }, data: { amount, remaining } })
    }
    await tx.creditSale.update({
      where: { id: creditSale.id },
      data: {
        amountPaid: newAmountPaid, status: creditStatus(creditSale.totalPrice, newAmountPaid),
        ...(isDownPayment(payment, { initialPayment: creditSale.initialPayment, payments })
          ? { initialPayment: newAmount, dueDates: withDownPayment(creditSale.dueDates, newAmount) }
          : {}),
      },
    })
    await audit(
      { category: 'ADMIN', action: 'edit_payment', status: 'OK', write: true, userId: session.id, details: { paymentId: id, creditSaleId: creditSale.id, before: payment.amount, after: newAmount } },
      tx
    )
  })

  return NextResponse.json({ success: true })
})
