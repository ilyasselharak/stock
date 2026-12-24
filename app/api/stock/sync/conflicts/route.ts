import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { ApiError } from '@/lib/permissions'
import { apiHandler } from '@/lib/api-handler'
import { zodMessage } from '@/lib/zod-helper'
import { requireLiveAdmin } from '@/lib/mcp/admin'
import { acceptExternalTotal, listSyncConflicts } from '@/lib/stock-sync'

// Products the synchronization left alone, because goods were received here with an invoice.
export const GET = apiHandler(async function GET() {
  await requireLiveAdmin()
  return NextResponse.json({ conflicts: await listSyncConflicts() })
})

const acceptSchema = z.object({
  productId: z.string().min(1),
  externalQuantity: z.number().int().min(0),
  localQuantity: z.number().int().min(0),
})

export const POST = apiHandler(async function POST(request: NextRequest) {
  const admin = await requireLiveAdmin()
  const parsed = acceptSchema.safeParse(await request.json())
  if (!parsed.success) throw new ApiError(400, zodMessage(parsed.error))
  await acceptExternalTotal(parsed.data, admin.id)
  return NextResponse.json({ ok: true })
})
