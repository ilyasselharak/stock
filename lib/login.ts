import bcrypt from 'bcryptjs'
import { prisma } from '@/lib/prisma'
import { isPublishedPassword } from '@/lib/passwords'
import { hitRateLimit } from '@/lib/rate-limit'

const WINDOW = 15 * 60
// Every attempt counts, before the password is checked, so parallel guesses do not slip through.
const PER_ACCOUNT_AND_IP = 10
const PER_IP = 50
// Against guesses spread over many addresses. High, so that a stranger cannot easily lock an account.
const PER_ACCOUNT_HOURLY = 200

// Compared against when the account does not exist, so both answers take the same time.
const DUMMY_HASH = '$2b$10$CwTycUXWue0Thq9StjUM0uJ8ZbZ1x1bU6VgKq3l1rY0k5b1m1o3eK'

// Read by app/login/page.tsx.
export class LoginBlocked extends Error {}

export async function checkLogin(emailInput: unknown, password: unknown, ip: string | null) {
  if (typeof emailInput !== 'string' || typeof password !== 'string' || !emailInput || !password) return null
  const email = emailInput.trim().toLowerCase()
  const from = ip ?? 'unknown'
  const waits = await Promise.all([
    hitRateLimit('login-account-ip', `${email}|${from}`, PER_ACCOUNT_AND_IP, WINDOW),
    hitRateLimit('login-ip', from, PER_IP, WINDOW),
    hitRateLimit('login-account', email, PER_ACCOUNT_HOURLY, 3600),
  ])
  if (Math.max(...waits) > 0) throw new LoginBlocked('TOO_MANY_ATTEMPTS')

  const user = await prisma.user.findUnique({ where: { email } })
  const valid = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH)
  if (!user || !valid || !user.active) return null
  if (isPublishedPassword(password)) {
    console.warn('[auth] login refused: this account still has a password published in the repository')
    throw new LoginBlocked('PASSWORD_PUBLISHED')
  }
  return { id: user.id, name: user.name, email: user.email, role: user.role }
}
