import { randomUUID } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { requireAuth, requireAdmin, ApiError } from '@/lib/permissions'
import { z } from 'zod'
import { zodMessage } from '@/lib/zod-helper'
import { apiHandler } from '@/lib/api-handler'
import { INVENTORY_REFERENCE } from '@/lib/stock-references'
import { applyStockChange, runStockTransaction } from '@/lib/stock-service'

const stockSchema = z.object({
  productId: z.string().min(1),
  quantity: z.coerce.number().int(),
  type: z.enum(['IN', 'OUT', 'ADJUSTMENT', 'TRANSFER']),
  // Which stock IN/OUT/ADJUSTMENT apply to. For TRANSFER it is the destination:
  // STORE = warehouse → stores, WAREHOUSE = stores → warehouse.
  location: z.enum(['STORE', 'WAREHOUSE']).default('STORE'),
  reason: z.string().optional().nullable(),
})

export const GET = apiHandler(async function GET(request: NextRequest) {
  await requireAuth()
  const { searchParams } = new URL(request.url)
  const page = parseInt(searchParams.get('page') || '1')
  const limit = 15
  const skip = (page - 1) * limit

  const [movements, total] = await Promise.all([
    prisma.stockMovement.findMany({
      orderBy: { date: 'desc' },
      skip,
      take: limit,
      include: { product: true, user: { select: { name: true } } },
    }),
    prisma.stockMovement.count(),
  ])

  return NextResponse.json({ movements, total, page, totalPages: Math.ceil(total / limit) })
})

export const POST = apiHandler(async function POST(request: NextRequest) {
  const session = await requireAdmin()
  const body = await request.json()
  const parsed = stockSchema.safeParse(body)
  if (!parsed.success) {
    throw new ApiError(400, zodMessage(parsed.error))
  }
  const { productId, quantity, type, location, reason } = parsed.data

  const { product, movement } = await runStockTransaction((tx) =>
    applyStockChange(tx, {
      productId, quantity, type, location, reason, userId: session.id,
      // A transfer keeps the total, so the external synchronization has nothing to undo.
      reference: type === 'TRANSFER' ? null : `${INVENTORY_REFERENCE}${randomUUID()}`,
    })
  )

  return NextResponse.json({ product, movement })
})
