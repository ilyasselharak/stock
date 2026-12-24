import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ApiError, type SessionUser } from '@/lib/permissions'
import { apiHandler } from '@/lib/api-handler'
import { zodMessage } from '@/lib/zod-helper'
import { requireLiveAdmin } from '@/lib/mcp/admin'
import { ToolError } from '@/lib/mcp/errors'
import type { Principal } from '@/lib/mcp/oauth'
import { confirmReversal, previewReversal } from '@/lib/mcp/reversals'

// Purchase invoices recorded through the AI integration, reversed ones included.
export const GET = apiHandler(async function GET(request: NextRequest) {
  await requireLiveAdmin()
  const page = Math.max(parseInt(new URL(request.url).searchParams.get('page') || '1') || 1, 1)
  const limit = 20
  const [rows, total] = await Promise.all([
    prisma.purchaseInvoice.findMany({
      orderBy: { createdAt: 'desc' }, skip: (page - 1) * limit, take: limit,
      include: { supplier: true, items: { select: { productName: true, quantity: true } } },
    }),
    prisma.purchaseInvoice.count(),
  ])
  const invoices = rows.map((x) => ({
    id: x.id, invoiceNumber: x.invoiceNumber, invoiceDate: x.invoiceDate, supplier: x.supplier.name, totalTTC: x.totalTTC, status: x.status,
    reversedAt: x.reversedAt, reversalReason: x.reversalReason, documentId: x.documentId, items: x.items,
  }))
  return NextResponse.json({ invoices, total, page, totalPages: Math.ceil(total / limit) })
})

const reversalSchema = z.union([
  z.object({ invoiceId: z.string().min(1), reason: z.string().trim().min(3).max(200) }),
  z.object({ previewId: z.string().min(1) }),
])

const asPrincipal = (admin: SessionUser): Principal => ({
  user: admin, allowed: [], scopes: [], grantId: null, clientId: 'dashboard', clientName: 'Tableau de bord', expiresAt: new Date(), ip: null,
})

// Same two steps as the assistant: { invoiceId, reason } shows the effect, { previewId } applies it.
export const POST = apiHandler(async function POST(request: NextRequest) {
  const admin = await requireLiveAdmin()
  const parsed = reversalSchema.safeParse(await request.json())
  if (!parsed.success) throw new ApiError(400, zodMessage(parsed.error))
  try {
    if ('previewId' in parsed.data) {
      // The admin confirming here is the approval.
      await prisma.mcpPreview.updateMany({
        where: { id: parsed.data.previewId, userId: admin.id, clientId: 'dashboard', status: 'PENDING' },
        data: { approvedAt: new Date(), approvedById: admin.id },
      })
      return NextResponse.json((await confirmReversal(parsed.data.previewId, asPrincipal(admin))).result)
    }
    return NextResponse.json(await previewReversal(parsed.data.invoiceId, parsed.data.reason, asPrincipal(admin)))
  } catch (err) {
    if (err instanceof ToolError) throw new ApiError(409, err.message)
    throw err
  }
})
