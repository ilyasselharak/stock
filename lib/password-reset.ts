import { randomInt, timingSafeEqual } from 'crypto'
import bcrypt from 'bcryptjs'
import { audit } from '@/lib/mcp/audit'
import { sha256 } from '@/lib/mcp/ids'
import { passwordProblem } from '@/lib/passwords'
import { ApiError } from '@/lib/permissions'
import { prisma } from '@/lib/prisma'
import { hitRateLimit } from '@/lib/rate-limit'
import { runStockTransaction } from '@/lib/stock-service'

// "Mot de passe oublié": the code is not sent anywhere. The owner reads it in the database,
// collection PasswordReset, which only someone who controls the database can open.

const TTL_MS = 30 * 60 * 1000
const WINDOW = 15 * 60
// Without the characters that are easily confused.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

const newCode = () => Array.from({ length: 3 }, () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')).join('-')
const plain = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '')
const same = (a: string, b: string) => timingSafeEqual(Buffer.from(sha256(plain(a))), Buffer.from(sha256(plain(b))))

async function limit(name: string, key: string, count: number) {
  if (await hitRateLimit(name, key, count, WINDOW)) throw new ApiError(429, 'Trop de tentatives. Réessayez dans quelques minutes.')
}

/** Says nothing about whether the account exists. */
export async function requestReset(emailInput: string, ip: string | null): Promise<void> {
  const email = emailInput.trim().toLowerCase()
  await limit('reset-request', ip ?? 'unknown', 10)
  const user = await prisma.user.findUnique({ where: { email } })
  if (!user?.active) return
  const now = new Date()
  // A valid code stays the same, so a stranger asking again cannot replace the owner's.
  const current = await prisma.passwordReset.findUnique({ where: { id: user.id } })
  if (current && current.expiresAt > now) return
  const data = { email, code: newCode(), createdAt: now, expiresAt: new Date(now.getTime() + TTL_MS) }
  await prisma.passwordReset.upsert({ where: { id: user.id }, create: { id: user.id, ...data }, update: data })
}

export async function resetPassword(input: { email: string; code: string; password: string }, ip: string | null): Promise<void> {
  const email = input.email.trim().toLowerCase()
  // Counted before the code is checked. With 60 random bits, guessing is hopeless anyway.
  await limit('reset-try', ip ?? 'unknown', 10)
  const problem = passwordProblem(input.password, email)
  if (problem) throw new ApiError(400, problem)
  const passwordHash = await bcrypt.hash(input.password, 10)

  await runStockTransaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { email } })
    const reset = user?.active ? await tx.passwordReset.findUnique({ where: { id: user.id } }) : null
    if (!user || !reset || reset.expiresAt <= new Date() || !same(reset.code, input.code)) throw new ApiError(400, 'Code incorrect ou expiré')
    // Deleted first: the code works once.
    await tx.passwordReset.delete({ where: { id: user.id } })
    await tx.user.update({ where: { id: user.id }, data: { passwordHash } })
    await tx.mcpGrant.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } })
    await audit({ category: 'AUTH', action: 'password_reset', status: 'OK', write: true, userId: user.id, ip }, tx)
  })
}
