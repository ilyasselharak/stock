import bcrypt from 'bcryptjs'
import { NextRequest } from 'next/server'
import { beforeEach, expect, it } from 'vitest'
import { POST } from '@/app/api/password-reset/route'
import { checkLogin } from '@/lib/login'
import { proxy } from '@/proxy'
import { createUser, prisma, resetDatabase } from './helpers'

const NEW = 'Une-Bonne-Phrase-42'
let user: Awaited<ReturnType<typeof createUser>>
beforeEach(async () => {
  await resetDatabase()
  user = await createUser('ADMIN')
  await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await bcrypt.hash('Ancien-Passe-1', 4) } })
})
const send = async (body: object, ip = '1.1.1.1') => {
  const res = await (POST as (r: NextRequest) => Promise<Response>)(new NextRequest('http://localhost:3000/api/password-reset', { method: 'POST', headers: { 'x-forwarded-for': ip }, body: JSON.stringify(body) }))
  return { status: res.status, text: await res.text() }
}
const row = () => prisma.passwordReset.findUnique({ where: { id: user.id } })

it('changes the password with the code read in the database, once', async () => {
  await prisma.mcpGrant.create({ data: { userId: user.id, clientId: 'c', clientName: 'ChatGPT', scopes: [] } })
  const asked = await send({ email: user.email.toUpperCase() })
  const { code } = (await row())!
  expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/)
  expect(asked).toEqual({ status: 200, text: '{"ok":true}' })
  // Typed in lower case, without dashes; sent twice at the same time.
  const body = { email: user.email, code: code.toLowerCase().replace(/-/g, ' '), password: NEW }
  expect((await Promise.all([send(body), send(body)])).map((r) => r.status).sort()).toEqual([200, 400])
  expect(await checkLogin(user.email, NEW, '9.9.9.9')).toMatchObject({ id: user.id })
  expect(await checkLogin(user.email, 'Ancien-Passe-1', '9.9.9.9')).toBeNull()
  expect(await prisma.mcpGrant.count({ where: { revokedAt: null } })).toBe(0)
  const [log] = await prisma.mcpAuditLog.findMany({ where: { action: 'password_reset' } })
  expect(JSON.stringify(log)).not.toContain(code)
})

it('answers the same for unknown and disabled accounts, and creates nothing', async () => {
  const staff = await createUser('STAFF')
  await prisma.user.update({ where: { id: staff.id }, data: { active: false } })
  for (const email of ['nobody@test.local', staff.email]) expect(await send({ email })).toEqual({ status: 200, text: '{"ok":true}' })
  expect(await prisma.passwordReset.count()).toBe(0)
  expect((await send({ email: { $ne: null } })).status).toBe(400)
})

it('refuses wrong, expired and foreign codes, and weak passwords', async () => {
  const other = await createUser('STAFF')
  await send({ email: user.email })
  await send({ email: other.email })
  const { code } = (await row())!
  expect((await send({ email: user.email, code: 'AAAA-AAAA-AAAA', password: NEW })).status).toBe(400)
  expect((await send({ email: other.email, code, password: NEW })).status).toBe(400)
  expect((await send({ email: user.email, code, password: 'court' })).status).toBe(400)
  // Asking again keeps a valid code, and replaces an expired one.
  await send({ email: user.email })
  expect((await row())!.code).toBe(code)
  await prisma.passwordReset.update({ where: { id: user.id }, data: { expiresAt: new Date(0) } })
  expect((await send({ email: user.email, code, password: NEW })).status).toBe(400)
  await send({ email: user.email })
  expect((await row())!.code).not.toBe(code)
  expect(await checkLogin(user.email, 'Ancien-Passe-1', '9.9.9.9')).toMatchObject({ id: user.id })
})

it('limits guesses', async () => {
  await send({ email: user.email })
  const { code } = (await row())!
  for (let i = 0; i < 10; i++) await send({ email: user.email, code: `WRONG-${i}`, password: NEW }, '6.6.6.6')
  expect((await send({ email: user.email, code, password: NEW }, '6.6.6.6')).status).toBe(429)
  expect((await send({ email: user.email, code, password: NEW }, '2.2.2.2')).status).toBe(200)
})

it('can be reached without being signed in, unlike the rest', () => {
  const status = (path: string) => proxy(new NextRequest(`http://localhost:3000${path}`)).status
  expect([status('/api/password-reset'), status('/api/users'), status('/api/products')]).toEqual([200, 401, 401])
})
