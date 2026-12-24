import { ApiError, requireAdmin, type SessionUser } from '@/lib/permissions'
import { prisma } from '@/lib/prisma'
import { audit } from '@/lib/mcp/audit'

/**
 * The session keeps the role it had at login, for up to 7 days. These routes hand out
 * access to costs and stock, so the account is checked in the database as well.
 */
export async function requireLiveAdmin(): Promise<SessionUser> {
  const session = await requireAdmin()
  const user = await prisma.user.findUnique({ where: { id: session.id }, select: { role: true, active: true } })
  if (!user?.active || user.role !== 'ADMIN') throw new ApiError(403, 'Admin access required')
  return session
}

export function auditAdmin(admin: SessionUser, action: string, details: object) {
  return audit({ category: 'ADMIN', action, status: 'OK', userId: admin.id, details })
}
