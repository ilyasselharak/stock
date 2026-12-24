import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { ApiError } from '@/lib/permissions'
import { apiHandler } from '@/lib/api-handler'
import { auditAdmin, requireLiveAdmin } from '@/lib/mcp/admin'
import { revokeGrant } from '@/lib/mcp/oauth'

export const DELETE = apiHandler(async function DELETE(request: NextRequest) {
  const admin = await requireLiveAdmin()
  const id = new URL(request.url).searchParams.get('id')
  const grant = id ? await prisma.mcpGrant.findUnique({ where: { id } }) : null
  if (!grant) throw new ApiError(404, 'Connection not found')
  await revokeGrant(grant.id)
  await auditAdmin(admin, 'revoke_connection', { application: grant.clientName, grantId: grant.id })
  return NextResponse.json({ ok: true })
})
