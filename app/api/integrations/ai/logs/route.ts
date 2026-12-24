import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { apiHandler } from '@/lib/api-handler'
import { requireLiveAdmin } from '@/lib/mcp/admin'

const FILTERS = {
  all: {},
  changes: { OR: [{ write: true }, { category: 'ADMIN' }] },
  connections: { category: 'AUTH' },
  failures: { status: { not: 'OK' } },
}

export const GET = apiHandler(async function GET(request: NextRequest) {
  await requireLiveAdmin()
  const { searchParams } = new URL(request.url)
  const filter = searchParams.get('filter') ?? 'all'
  const where = FILTERS[filter as keyof typeof FILTERS] ?? FILTERS.all
  const page = Math.max(parseInt(searchParams.get('page') || '1') || 1, 1)
  const limit = 20
  const [logs, total] = await Promise.all([
    prisma.mcpAuditLog.findMany({ where, orderBy: { date: 'desc' }, skip: (page - 1) * limit, take: limit }),
    prisma.mcpAuditLog.count({ where }),
  ])
  const ids = [...new Set(logs.map((l) => l.userId).filter((id) => id !== null))]
  const users = new Map((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]))
  return NextResponse.json({ logs: logs.map((l) => ({ ...l, userName: l.userId ? users.get(l.userId) ?? null : null })), total, page, totalPages: Math.ceil(total / limit) })
})
