import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ApiError } from '@/lib/permissions'
import { apiHandler } from '@/lib/api-handler'
import { zodMessage } from '@/lib/zod-helper'
import { auditAdmin, requireLiveAdmin } from '@/lib/mcp/admin'
import { revokeGrant } from '@/lib/mcp/oauth'
import { SCOPES, scopesForRole } from '@/lib/mcp/scopes'

const accessSchema = z.object({
  userId: z.string().min(1),
  // null removes the authorization and disconnects the user's applications.
  scopes: z.array(z.enum(SCOPES)).nullable(),
})

export const PUT = apiHandler(async function PUT(request: NextRequest) {
  const admin = await requireLiveAdmin()
  const parsed = accessSchema.safeParse(await request.json())
  if (!parsed.success) throw new ApiError(400, zodMessage(parsed.error))
  const { userId, scopes } = parsed.data
  const user = await prisma.user.findUnique({ where: { id: userId } })
  if (!user) throw new ApiError(404, 'User not found')

  if (scopes === null) {
    await prisma.mcpUserAccess.deleteMany({ where: { id: userId } })
    const grants = await prisma.mcpGrant.findMany({ where: { userId, revokedAt: null }, select: { id: true } })
    for (const g of grants) await revokeGrant(g.id)
    await auditAdmin(admin, 'remove_access', { user: user.name, revoked: grants.length })
    return NextResponse.json({ scopes: null })
  }
  const allowed = scopesForRole(user.role, [...new Set(scopes)])
  if (allowed.length !== new Set(scopes).size) throw new ApiError(400, 'Only admins can be allowed to change data')
  await prisma.mcpUserAccess.upsert({ where: { id: userId }, create: { id: userId, scopes: allowed }, update: { scopes: allowed } })
  await auditAdmin(admin, 'set_permissions', { user: user.name, scopes: allowed })
  return NextResponse.json({ scopes: allowed })
})
