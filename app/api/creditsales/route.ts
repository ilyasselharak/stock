import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireAdmin, ApiError } from '@/lib/permissions'
import { z } from 'zod'
import { zodMessage } from '@/lib/zod-helper'
import { apiHandler } from '@/lib/api-handler'
import { createCreditSale, creditSchedule, monthlyInstallments, setDueDates } from '@/lib/credit-service'
import { audit } from '@/lib/mcp/audit'
import { localDate } from '@/lib/mcp/time'
import { runStockTransaction } from '@/lib/stock-service'

const creditSaleItemSchema = z.object({
  productId: z.string().min(1),
  productName: z.string().min(1),
  quantity: z.coerce.number().int().positive(),
  price: z.coerce.number().positive(),
})

const creditSaleSchema = z.object({
  customerId: z.string().min(1),
  items: z.array(creditSaleItemSchema).min(1),
  initialPayment: z.coerce.number().min(0),
  monthlyAmount: z.coerce.number().positive(),
  // Defaults to one month after the sale.
  firstDueDate: z.string().optional(),
})

const dueDatesSchema = z.object({ firstDueDate: z.string(), monthlyAmount: z.coerce.number().positive() })

export const GET = apiHandler(async function GET(request: NextRequest) {
  await requireAuth()
  const { searchParams } = new URL(request.url)
  const customerId = searchParams.get('customerId')
  const page = parseInt(searchParams.get('page') || '1')
  const limit = 10
  const skip = (page - 1) * limit

  const where = customerId ? { customerId } : {}

  const [creditSales, total] = await Promise.all([
    prisma.creditSale.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take: limit,
      include: {
        customer: true,
        createdByUser: { select: { name: true } },
        payments: { orderBy: { date: 'desc' } },
        items: true,
      },
    }),
    prisma.creditSale.count({ where }),
  ])

  const today = localDate()
  const withSchedule = creditSales.map((s) => ({ ...s, schedule: s.reversedAt ? null : creditSchedule(s, localDate(s.createdAt), today) }))
  return NextResponse.json({ creditSales: withSchedule, total, page, totalPages: Math.ceil(total / limit) })
})

export const POST = apiHandler(async function POST(request: NextRequest) {
  const session = await requireAdmin()
  const body = await request.json()
  const parsed = creditSaleSchema.safeParse(body)
  if (!parsed.success) throw new ApiError(400, zodMessage(parsed.error))

  const creditSale = await runStockTransaction((tx) => createCreditSale(tx, { ...parsed.data, userId: session.id }))

  return NextResponse.json(creditSale, { status: 201 })
})

/** Changes the due dates of what is still unpaid. */
export const PUT = apiHandler(async function PUT(request: NextRequest) {
  const session = await requireAdmin()
  const id = new URL(request.url).searchParams.get('id')
  if (!id) throw new ApiError(400, 'Credit sale id required')
  const parsed = dueDatesSchema.safeParse(await request.json())
  if (!parsed.success) throw new ApiError(400, zodMessage(parsed.error))
  const { firstDueDate, monthlyAmount } = parsed.data

  await runStockTransaction(async (tx) => {
    const sale = await tx.creditSale.findUnique({ where: { id } })
    if (!sale) throw new ApiError(404, 'Credit sale not found')
    const installments = monthlyInstallments(sale.totalPrice - sale.amountPaid, monthlyAmount, firstDueDate)
    const { before, dueDates } = await setDueDates(tx, { creditSaleId: id, installments, monthlyAmount })
    await audit({ category: 'ADMIN', action: 'edit_due_dates', status: 'OK', write: true, userId: session.id, details: { creditSaleId: id, before, after: dueDates } }, tx)
  })
  return NextResponse.json({ success: true })
})
