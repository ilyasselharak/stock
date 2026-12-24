import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'

type Db = Prisma.TransactionClient | typeof prisma

export type AuditEntry = {
  category: 'TOOL' | 'AUTH' | 'ADMIN'
  action: string
  status: 'OK' | 'DENIED' | 'ERROR'
  userId?: string | null
  clientId?: string | null
  clientName?: string | null
  grantId?: string | null
  write?: boolean
  details?: unknown
  error?: string | null
  durationMs?: number
  ip?: string | null
}

const SECRET_KEY = /token|secret|password|authorization|cookie|code|verifier|url|file/i

/** Keeps logs small and free of credentials, signed links and full documents. */
export function redact(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') return value.length > 200 ? `${value.slice(0, 200)}…` : value
  if (value === null || typeof value !== 'object') return value ?? null
  if (depth >= 4) return '…'
  if (Array.isArray(value)) {
    const head = value.slice(0, 20).map((v) => redact(v, depth + 1))
    return value.length > 20 ? [...head, `… +${value.length - 20}`] : head
  }
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) && k !== 'barcode' ? '[masqué]' : redact(v, depth + 1)])
  )
}

export async function audit(entry: AuditEntry, db: Db = prisma): Promise<string> {
  const row = await db.mcpAuditLog.create({
    data: {
      ...entry,
      error: entry.error?.slice(0, 500),
      details: entry.details === undefined ? undefined : (redact(entry.details) as Prisma.InputJsonValue),
    },
    select: { id: true },
  })
  return row.id
}

/** For reads and failures: a logging problem must not hide the original result. */
export async function tryAudit(entry: AuditEntry): Promise<void> {
  try {
    await audit(entry)
  } catch (err) {
    console.error('[mcp] audit log failed', err)
  }
}

export function clientIp(request: Request): string | null {
  return request.headers.get('x-forwarded-for')?.split(',')[0]?.trim().slice(0, 60) || null
}
