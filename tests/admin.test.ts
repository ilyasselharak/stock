import { readFileSync } from 'fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import * as overview from '@/app/api/integrations/ai/route'
import * as access from '@/app/api/integrations/ai/access/route'
import * as grants from '@/app/api/integrations/ai/grants/route'
import * as previews from '@/app/api/integrations/ai/previews/route'
import * as logs from '@/app/api/integrations/ai/logs/route'
import * as documents from '@/app/api/integrations/ai/documents/route'
import * as invoices from '@/app/api/integrations/ai/invoices/route'
import * as conflicts from '@/app/api/stock/sync/conflicts/route'
import * as connectionTest from '@/app/api/integrations/ai/test/route'
import { metadata } from '@/app/oauth/authorize/page'
import { ar, fr } from '@/lib/i18n/translations'
import { call, createProduct, createUser, principalFor, prisma, resetDatabase } from './helpers'

const session = vi.hoisted(() => ({ user: null as null | { id: string; role: string } }))
vi.mock('next-auth/next', () => ({ getServerSession: async () => (session.user ? { user: session.user } : null) }))

type Handler = (req: NextRequest) => Promise<Response>
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function hit(handler: any, method: string, body?: object, query = '') {
  const res = await (handler as Handler)(new NextRequest(`http://localhost:3000/api${query}`, { method, body: body && JSON.stringify(body) }))
  return { status: res.status, body: await res.json().catch(() => null) }
}

let admin: Awaited<ReturnType<typeof createUser>>
beforeEach(async () => {
  await resetDatabase()
  admin = await createUser('ADMIN')
  session.user = { id: admin.id, role: 'ADMIN' }
})

const allRoutes = () => [
  hit(overview.GET, 'GET'), hit(overview.PATCH, 'PATCH', { enabled: false }), hit(access.PUT, 'PUT', { userId: admin.id, scopes: null }),
  hit(grants.DELETE, 'DELETE', undefined, '?id=x'), hit(previews.POST, 'POST', { id: 'x', action: 'approve' }), hit(logs.GET, 'GET'),
  hit(connectionTest.POST, 'POST'), hit(documents.GET, 'GET', undefined, '?id=x'), hit(documents.POST, 'POST', {}),
  hit(invoices.GET, 'GET'), hit(invoices.POST, 'POST', { invoiceId: 'x', reason: 'abc' }), hit(conflicts.GET, 'GET'), hit(conflicts.POST, 'POST', {}),
]

describe('dashboard API', () => {
  it('refuses visitors, staff, and admins who were demoted since they logged in', async () => {
    session.user = null
    expect((await Promise.all(allRoutes())).map((r) => r.status)).toEqual(Array(13).fill(401))
    const staff = await createUser('STAFF')
    session.user = { id: staff.id, role: 'STAFF' }
    expect((await Promise.all(allRoutes())).map((r) => r.status)).toEqual(Array(13).fill(403))
    session.user = { id: staff.id, role: 'ADMIN' }
    expect((await Promise.all(allRoutes())).map((r) => r.status)).toEqual(Array(13).fill(403))
    expect((await prisma.mcpSettings.findUnique({ where: { id: 'default' } }))?.enabled).toBe(true)
  })

  it('never gives write permissions to staff', async () => {
    const staff = await createUser('STAFF')
    expect((await hit(access.PUT, 'PUT', { userId: staff.id, scopes: ['stock:read', 'stock:write'] })).status).toBe(400)
    expect(await prisma.mcpUserAccess.count()).toBe(0)
    expect((await hit(access.PUT, 'PUT', { userId: staff.id, scopes: ['stock:read'] })).body.scopes).toEqual(['stock:read'])
  })

  it('disconnects the applications of a user who loses access', async () => {
    await hit(access.PUT, 'PUT', { userId: admin.id, scopes: ['stock:read'] })
    await prisma.mcpOAuthClient.create({ data: { id: 'app', name: 'App', redirectUris: ['https://claude.ai/api/mcp/auth_callback'] } as never }).catch(() => null)
    const grant = await prisma.mcpGrant.create({ data: { userId: admin.id, clientId: 'app', clientName: 'App', scopes: ['stock:read'], revokedAt: null } })
    await hit(access.PUT, 'PUT', { userId: admin.id, scopes: null })
    expect((await prisma.mcpGrant.findUnique({ where: { id: grant.id } }))?.revokedAt).toBeInstanceOf(Date)
    expect(await prisma.mcpUserAccess.count()).toBe(0)
  })

  it('shows a waiting invoice, and lets the admin approve or cancel it', async () => {
    const p = await principalFor()
    await createProduct({ name: 'Daiko Congélateur 105L', sku: 'DK-105', basePrice: 1400 })
    await prisma.mcpSettings.update({ where: { id: 'default' }, data: { requireDashboardApproval: true } })
    const make = async (invoiceNumber: string) =>
      (await call(p, 'preview_purchase_invoice', {
        supplierName: 'Atlas', invoiceNumber, invoiceDate: '2026-12-01', destination: 'WAREHOUSE', tvaRate: 0, totalTTC: 1350,
        lines: [{ description: 'Daiko Congélateur 105L', reference: 'DK-105', quantity: 1, unitPrice: 1350 }],
      })).previewId as string
    const [first, second] = [await make('A1'), await make('A2')]

    const shown = (await hit(overview.GET, 'GET')).body.previews
    expect(shown).toHaveLength(2)
    expect(shown[0].summary).toMatchObject({ totalTTC: 1350, products: [{ currentStock: 0, projectedStock: 1 }] })

    await hit(previews.POST, 'POST', { id: first, action: 'approve' })
    expect((await prisma.product.findFirst())?.warehouseQuantity).toBe(0)
    expect((await call(p, 'confirm_purchase_invoice', { previewId: first })).status).toBe('CONFIRMED')
    await hit(previews.POST, 'POST', { id: second, action: 'cancel' })
    expect((await call(p, 'confirm_purchase_invoice', { previewId: second })).failed).toBeTruthy()
    expect((await hit(previews.POST, 'POST', { id: second, action: 'approve' })).status).toBe(409)
    expect((await prisma.product.findFirst())?.warehouseQuantity).toBe(1)
  })

  it('records admin changes and filters the log', async () => {
    await hit(overview.PATCH, 'PATCH', { priceAlertPercent: 30 })
    await call(await principalFor('ADMIN', ['products:read']), 'get_profit_report', {})
    expect((await hit(logs.GET, 'GET', undefined, '?filter=changes')).body.total).toBeGreaterThan(0)
    const failures = (await hit(logs.GET, 'GET', undefined, '?filter=failures')).body.logs
    expect(failures.length).toBeGreaterThan(0)
    expect(failures.every((l: { status: string }) => l.status !== 'OK')).toBe(true)
  })
})

describe('purchase invoices in the dashboard', () => {
  const setup = async () => {
    const p = await principalFor()
    await createProduct({ name: 'Daiko 105L', sku: 'DK-105', basePrice: 1400 })
    const { previewId } = await call(p, 'preview_purchase_invoice', {
      supplierName: 'Atlas', invoiceNumber: 'A1', invoiceDate: '2026-12-01', destination: 'WAREHOUSE', tvaRate: 0, totalTTC: 1350,
      lines: [{ description: 'Daiko 105L', reference: 'DK-105', quantity: 1, unitPrice: 1350 }],
    })
    return (await call(p, 'confirm_purchase_invoice', { previewId })).invoiceId as string
  }

  it('can be reversed by an admin in two steps, even when approvals are required', async () => {
    const invoiceId = await setup()
    await prisma.mcpSettings.update({ where: { id: 'default' }, data: { requireDashboardApproval: true } })
    const plan = await hit(invoices.POST, 'POST', { invoiceId, reason: 'erreur' })
    expect(plan.body).toMatchObject({ canConfirm: true, products: [{ projectedStock: 0 }] })
    expect((await prisma.product.findFirst())?.warehouseQuantity).toBe(1)
    expect((await hit(invoices.POST, 'POST', { previewId: plan.body.previewId })).body.status).toBe('REVERSED')
    expect((await prisma.product.findFirst())?.warehouseQuantity).toBe(0)
    expect((await hit(invoices.GET, 'GET')).body.invoices).toMatchObject([{ status: 'REVERSED', reversalReason: 'erreur' }])
    expect((await hit(invoices.POST, 'POST', { invoiceId, reason: 'encore' })).status).toBe(409)
  })

  it('cannot be mixed between HT and TTC', async () => {
    expect((await hit(overview.PATCH, 'PATCH', { costBasis: 'HT' })).status).toBe(200)
    await setup()
    expect((await hit(overview.PATCH, 'PATCH', { costBasis: 'TTC' })).status).toBe(409)
    expect((await hit(overview.PATCH, 'PATCH', { costMethod: 'LAST_PRICE' })).status).toBe(200)
  })
})

describe('interface', () => {
  it('has the same texts in French and Arabic', () => {
    expect(Object.keys(ar).sort()).toEqual(Object.keys(fr).sort())
  })

  it('translates every invoice warning', () => {
    const source = ['purchases', 'credits'].map((f) => readFileSync(`lib/mcp/${f}.ts`, 'utf8')).join('\n')
    const pushed = [...source.matchAll(/(?:mustAck|warnings\.push|Errors\.push)\(\{\s*code: '(\w+)'/g)].map((m) => m[1])
    expect(pushed.length).toBeGreaterThan(9)
    expect(pushed.filter((c) => c !== 'INVALID_DISCOUNT' && !(`aiWarn_${c}` in fr))).toEqual([])
  })

  it('lets browsers send their origin with the consent form', () => {
    expect(metadata.referrer).toBe('same-origin')
  })
})
