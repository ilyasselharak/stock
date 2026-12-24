import { prisma } from '@/lib/prisma'
import { sha256 } from '@/lib/mcp/ids'

/**
 * Fixed-window counter kept in MongoDB, because serverless instances share no memory.
 * findAndModify increments atomically. Returns the seconds to wait, or 0 when allowed.
 */
export async function hitRateLimit(name: string, key: string, limit: number, windowSeconds: number): Promise<number> {
  const now = Date.now()
  const window = Math.floor(now / 1000 / windowSeconds)
  const id = `${name}:${sha256(key).slice(0, 32)}:${window}`
  const expiresAt = new Date((window + 1) * windowSeconds * 1000)
  const res = (await prisma.$runCommandRaw({
    findAndModify: 'McpRateLimit',
    query: { _id: id },
    update: { $inc: { count: 1 }, $setOnInsert: { expiresAt: { $date: expiresAt.toISOString() } } },
    upsert: true,
    new: true,
  })) as { value?: { count?: number } }
  const count = Number(res.value?.count ?? 1)
  // Old windows are removed now and then instead of needing a TTL index.
  if (count === 1 && Math.random() < 0.05) {
    await prisma.mcpRateLimit.deleteMany({ where: { expiresAt: { lt: new Date(now) } } }).catch(() => {})
  }
  return count > limit ? Math.max(1, Math.ceil((expiresAt.getTime() - now) / 1000)) : 0
}
