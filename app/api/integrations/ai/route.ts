import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { ApiError } from '@/lib/permissions'
import { apiHandler } from '@/lib/api-handler'
import { zodMessage } from '@/lib/zod-helper'
import { auditAdmin, requireLiveAdmin } from '@/lib/mcp/admin'
import { DEFAULT_SETTINGS, getSettings, mcpUrl } from '@/lib/mcp/config'
import { ACTIVE_INVOICE } from '@/lib/mcp/purchase-status'
import { TOOLS } from '@/lib/mcp/server'

// Everything the "Intégrations IA" page shows, except the logs.
export const GET = apiHandler(async function GET() {
  await requireLiveAdmin()
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000)
  const [settings, users, access, grants, previews, calls, failures] = await Promise.all([
    getSettings(),
    prisma.user.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true, email: true, role: true, active: true } }),
    prisma.mcpUserAccess.findMany(),
    prisma.mcpGrant.findMany({ orderBy: { createdAt: 'desc' }, take: 50 }),
    prisma.mcpPreview.findMany({
      where: { status: 'PENDING', expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: { id: true, kind: true, title: true, userId: true, summary: true, documentId: true, approvedAt: true, expiresAt: true, createdAt: true },
    }),
    prisma.mcpAuditLog.count({ where: { category: 'TOOL', date: { gte: dayAgo } } }),
    prisma.mcpAuditLog.count({ where: { status: { not: 'OK' }, date: { gte: dayAgo } } }),
  ])
  const scopes = new Map(access.map((a) => [a.id, a.scopes]))
  const names = new Map(users.map((u) => [u.id, u.name]))
  return NextResponse.json({
    endpoint: mcpUrl(),
    toolCount: TOOLS.length,
    settings,
    users: users.map((u) => ({ ...u, scopes: scopes.get(u.id) ?? null })),
    grants: grants.map((g) => ({ ...g, userName: names.get(g.userId) ?? null })),
    previews: previews.map((p) => ({ ...p, userName: names.get(p.userId) ?? null })),
    last24h: { calls, failures },
  })
})

const settingsSchema = z
  .object({
    enabled: z.boolean(),
    requireDashboardApproval: z.boolean(),
    costMethod: z.enum(['LAST_PRICE', 'WEIGHTED_AVERAGE', 'NONE']),
    costBasis: z.enum(['TTC', 'HT']),
    priceAlertPercent: z.number().min(1).max(100),
  })
  .partial()

export const PATCH = apiHandler(async function PATCH(request: NextRequest) {
  const admin = await requireLiveAdmin()
  const parsed = settingsSchema.safeParse(await request.json())
  if (!parsed.success) throw new ApiError(400, zodMessage(parsed.error))
  // Average costs with TVA cannot be mixed with costs without it.
  const { costBasis } = parsed.data
  if (costBasis && costBasis !== (await getSettings()).costBasis && (await prisma.purchaseInvoice.count({ where: ACTIVE_INVOICE }))) {
    throw new ApiError(409, 'Des factures sont déjà enregistrées avec l’autre base (HT/TTC). La changer fausserait les coûts moyens.')
  }
  await prisma.mcpSettings.upsert({
    where: { id: 'default' },
    create: { id: 'default', ...DEFAULT_SETTINGS, ...parsed.data },
    update: parsed.data,
  })
  await auditAdmin(admin, 'update_settings', parsed.data)
  return NextResponse.json(await getSettings())
})
