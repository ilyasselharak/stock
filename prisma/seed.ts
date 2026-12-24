import { prisma } from '../lib/prisma'
import bcrypt from 'bcryptjs'
import { passwordProblem } from '../lib/passwords'

// Creates the first admin of an empty database, or with --reset-password gives an existing
// account a new password. No account or password is written in the code:
//   SEED_ADMIN_EMAIL=... SEED_ADMIN_PASSWORD=... npx tsx prisma/seed.ts [--reset-password]
async function main() {
  const email = process.env.SEED_ADMIN_EMAIL?.trim().toLowerCase()
  const password = process.env.SEED_ADMIN_PASSWORD
  if (!email || !password) throw new Error('Set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD')
  const problem = passwordProblem(password, email)
  if (problem) throw new Error(problem)

  const existing = await prisma.user.findUnique({ where: { email } })
  if (existing && !process.argv.includes('--reset-password')) {
    console.log('This account already exists. Add --reset-password to change its password.')
    return
  }
  const passwordHash = await bcrypt.hash(password, 10)
  if (existing) {
    await prisma.user.update({ where: { email }, data: { passwordHash } })
    await prisma.mcpGrant.updateMany({ where: { userId: existing.id, revokedAt: null }, data: { revokedAt: new Date() } })
    console.log('Password changed.')
    return
  }
  await prisma.user.create({ data: { name: process.env.SEED_ADMIN_NAME || 'Administrateur', email, passwordHash, role: 'ADMIN' } })
  console.log('Admin created.')
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
