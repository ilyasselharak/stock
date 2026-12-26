import { createHmac, randomInt, timingSafeEqual } from 'crypto'
import { sha256 } from '@/lib/mcp/ids'
import { ApiError } from '@/lib/permissions'
import { prisma } from '@/lib/prisma'
import { hitRateLimit } from '@/lib/rate-limit'

// The /product page shows purchase prices without an account, to devices where the shop's
// code was typed once. No code yet: the page is closed. A new code closes it everywhere.

export const ACCESS_COOKIE = 'product-page'
export const ACCESS_SECONDS = 180 * 24 * 3600
const ID = 'default'

type Row = { code: string; updatedAt: Date }
const same = (a: string, b: string) => timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)))

function tokenFor(row: Row): string {
  const secret = process.env.NEXTAUTH_SECRET
  if (!secret) throw new Error('NEXTAUTH_SECRET is not set')
  return createHmac('sha256', secret).update(`product-page:${row.code}:${row.updatedAt.getTime()}`).digest('hex')
}

export const currentCode = () => prisma.productPageCode.findUnique({ where: { id: ID } })

export async function replaceCode(): Promise<string> {
  const data = { code: String(randomInt(1_000_000)).padStart(6, '0'), updatedAt: new Date() }
  await prisma.productPageCode.upsert({ where: { id: ID }, create: { id: ID, ...data }, update: data })
  return data.code
}

export async function hasAccess(cookie: string | undefined): Promise<boolean> {
  if (!cookie) return false
  const row = await currentCode()
  return !!row && same(cookie, tokenFor(row))
}

/** Returns the cookie that opens the page, or refuses the code. */
export async function openWithCode(input: string, ip: string | null): Promise<string> {
  // Six digits can be guessed: few tries per address, and few in all for someone with many addresses.
  if ((await hitRateLimit('product-code', ip ?? 'unknown', 10, 15 * 60)) || (await hitRateLimit('product-code-all', 'all', 200, 3600))) {
    throw new ApiError(429, 'Too many attempts')
  }
  const row = await currentCode()
  if (!row || !same(input.replace(/\s/g, ''), row.code)) throw new ApiError(403, 'Wrong code')
  return tokenFor(row)
}
