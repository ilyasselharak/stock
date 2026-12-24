import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ApiError } from '@/lib/permissions'
import { apiHandler } from '@/lib/api-handler'
import { zodMessage } from '@/lib/zod-helper'
import { auditAdmin, requireLiveAdmin } from '@/lib/mcp/admin'

const decisionSchema = z.object({ id: z.string().min(1), action: z.enum(['approve', 'cancel']) })

// Approving changes no stock: it lets the assistant's confirmation through when the
// "dashboard approval" setting is on.
export const POST = apiHandler(async function POST(request: NextRequest) {
  const admin = await requireLiveAdmin()
  const parsed = decisionSchema.safeParse(await request.json())
  if (!parsed.success) throw new ApiError(400, zodMessage(parsed.error))
  const { id, action } = parsed.data
  const done = await prisma.mcpPreview.updateMany({
    where: { id, status: 'PENDING', expiresAt: { gt: new Date() } },
    data: action === 'approve' ? { approvedAt: new Date(), approvedById: admin.id } : { status: 'CANCELLED' },
  })
  if (done.count !== 1) throw new ApiError(409, 'This request is no longer pending')
  const preview = await prisma.mcpPreview.findUnique({ where: { id }, select: { title: true } })
  await auditAdmin(admin, action === 'approve' ? 'approve_preview' : 'cancel_preview', { title: preview?.title, previewId: id })
  return NextResponse.json({ ok: true })
})
