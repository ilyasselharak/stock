import bcrypt from 'bcryptjs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import * as users from '@/app/api/users/route'
import { checkDatabase } from '@/lib/environment'
import { checkLogin } from '@/lib/login'
import { DEFAULT_SETTINGS } from '@/lib/mcp/config'
import { SCOPES, WRITE_SCOPES } from '@/lib/mcp/scopes'
import { TOOLS, buildServer } from '@/lib/mcp/server'
import { isPublishedPassword, passwordProblem } from '@/lib/passwords'
import { createUser, principalFor, prisma, resetDatabase } from './helpers'

const session = vi.hoisted(() => ({ user: null as null | { id: string; role: string } }))
vi.mock('next-auth/next', () => ({ getServerSession: async () => (session.user ? { user: session.user } : null) }))

const PASSWORD = 'correct-horse-42'
let user: Awaited<ReturnType<typeof createUser>>
beforeEach(async () => {
  await resetDatabase()
  user = await createUser('ADMIN')
  await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await bcrypt.hash(PASSWORD, 4) } })
})

describe('login', () => {
  it('accepts the right password only', async () => {
    expect(await checkLogin(user.email.toUpperCase(), PASSWORD, '1.1.1.1')).toMatchObject({ id: user.id, role: 'ADMIN' })
    expect(await checkLogin(user.email, 'wrong', '1.1.1.1')).toBeNull()
    expect(await checkLogin('nobody@test.local', PASSWORD, '1.1.1.1')).toBeNull()
    expect(await checkLogin({ $ne: null }, PASSWORD, '1.1.1.1')).toBeNull()
    await prisma.user.update({ where: { id: user.id }, data: { active: false } })
    expect(await checkLogin(user.email, PASSWORD, '1.1.1.1')).toBeNull()
  })

  it('stops guessing, even in parallel, without locking the owner out elsewhere', async () => {
    const guesses = await Promise.allSettled(Array.from({ length: 25 }, (_, i) => checkLogin(user.email, `guess-${i}`, '6.6.6.6')))
    expect(guesses.filter((g) => g.status === 'fulfilled')).toHaveLength(10)
    await expect(checkLogin(user.email, PASSWORD, '6.6.6.6')).rejects.toThrow('TOO_MANY_ATTEMPTS')
    expect(await checkLogin(user.email, PASSWORD, '2.2.2.2')).toMatchObject({ id: user.id })
  })

  it('stops one address trying many accounts', async () => {
    const tries = await Promise.allSettled(Array.from({ length: 60 }, (_, i) => checkLogin(`a${i}@test.local`, 'x', '7.7.7.7')))
    expect(tries.filter((g) => g.status === 'rejected')).toHaveLength(10)
  })

  it('no longer accepts the passwords published in the repository', async () => {
    const published = ['admin', '123'].join('')
    expect(isPublishedPassword(published)).toBe(true)
    await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await bcrypt.hash(published, 4) } })
    await expect(checkLogin(user.email, published, '1.1.1.1')).rejects.toThrow('PASSWORD_PUBLISHED')
  })

  it('requires better passwords, and disconnects assistants when one changes', async () => {
    expect(passwordProblem('short')).toBeTruthy()
    expect(passwordProblem('password123!')).toBeTruthy()
    expect(passwordProblem('hamza-2026-x', 'hamza@test.local')).toBeTruthy()
    expect(passwordProblem(PASSWORD)).toBeNull()

    session.user = { id: user.id, role: 'ADMIN' }
    const put = (password: string) => users.PUT(new NextRequest(`http://localhost:3000/api/users?id=${user.id}`, { method: 'PUT', body: JSON.stringify({ password }) }))
    await prisma.mcpGrant.create({ data: { userId: user.id, clientId: 'app', clientName: 'App', scopes: [], revokedAt: null } })
    expect((await put('123456')).status).toBe(400)
    expect(await prisma.mcpGrant.count({ where: { revokedAt: null } })).toBe(1)
    expect((await put('another-good-one-7')).status).toBe(200)
    expect(await prisma.mcpGrant.count({ where: { revokedAt: null } })).toBe(0)
  })
})

describe('permissions of the tools', () => {
  it('separate reading from changing, for every tool', () => {
    for (const t of TOOLS) {
      const writes = t.scopes.some((s) => WRITE_SCOPES.includes(s))
      expect([t.name, writes]).toEqual([t.name, t.effect !== 'read'])
    }
    // Every change has a preview and a separate confirmation.
    for (const t of TOOLS.filter((x) => x.effect === 'commit')) {
      expect(t.name).toMatch(/^confirm_/)
      expect(Object.keys(t.input.shape)).toContain('previewId')
    }
  })

  it('show no changing tool to a read-only connection', async () => {
    const reader = await principalFor('STAFF', SCOPES.filter((s) => !WRITE_SCOPES.includes(s)))
    const registered = Object.keys((buildServer(reader) as unknown as { _registeredTools: object })._registeredTools)
    expect(registered.length).toBe(TOOLS.filter((t) => t.effect === 'read').length)
    expect(registered.some((n) => /^(confirm|preview|cancel)_/.test(n))).toBe(false)
  })

  it('require an admin approval and the average cost unless changed', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({ enabled: false, requireDashboardApproval: true, costMethod: 'WEIGHTED_AVERAGE', costBasis: 'TTC' })
  })
})

describe('staging', () => {
  it('refuses a database that is not a staging one', () => {
    const prod = 'mongodb+srv://u:p@cluster.test/stock?retryWrites=true'
    expect(() => checkDatabase({ APP_ENV: 'staging', DATABASE_URL: prod })).toThrow('staging')
    expect(() => checkDatabase({ VERCEL_GIT_COMMIT_REF: 'staging', DATABASE_URL: prod })).toThrow('staging')
    expect(() => checkDatabase({ APP_ENV: 'staging', DATABASE_URL: 'mongodb+srv://u:p@stock-staging.test/stock' })).toThrow('staging')
    expect(() => checkDatabase({ APP_ENV: 'staging', DATABASE_URL: prod.replace('/stock?', '/stock_staging?') })).not.toThrow()
    expect(() => checkDatabase({ DATABASE_URL: prod })).not.toThrow()
  })
})
