import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import * as previewsRoute from '@/app/api/integrations/ai/previews/route'
import { checkDatabase } from '@/lib/environment'
import type { Principal } from '@/lib/mcp/oauth'
import { TOOLS } from '@/lib/mcp/server'
import { buildStagingData, fillStaging } from '../scripts/staging-data.mjs'
import { call, createUser, principalFor, prisma, resetDatabase } from './helpers'

const session = vi.hoisted(() => ({ user: null as null | { id: string; role: string } }))
vi.mock('next-auth/next', () => ({ getServerSession: async () => (session.user ? { user: session.user } : null) }))

let admin: Principal
beforeEach(async () => {
  await resetDatabase()
  admin = await principalFor()
  await fillStaging(prisma, admin.user.id)
  await prisma.mcpSettings.update({ where: { id: 'default' }, data: { requireDashboardApproval: true } })
  session.user = { id: admin.user.id, role: 'ADMIN' }
})

/** Everything the business relies on, to prove that nothing moved. */
const business = async () =>
  JSON.stringify(await Promise.all([
    prisma.product.findMany(), prisma.stockMovement.findMany(), prisma.supplier.findMany(), prisma.purchaseInvoice.findMany(), prisma.purchaseInvoiceItem.findMany(),
    prisma.customer.findMany(), prisma.creditSale.findMany(), prisma.creditSaleItem.findMany(), prisma.payment.findMany(), prisma.sale.findMany(),
  ]))
const decide = (id: string, action = 'approve') =>
  (previewsRoute.POST as (r: NextRequest) => Promise<Response>)(new NextRequest('http://localhost:3000/api/x', { method: 'POST', body: JSON.stringify({ id, action }) }))

describe('approval', () => {
  it('is required for every single change the assistant can make', async () => {
    const [sale] = (await call(admin, 'list_credit_sales', { customer: 'Omar Specimen' })).sales
    const { payments } = await call(admin, 'get_credit_sale', { creditSaleId: sale.creditSaleId })
    const recorded = await prisma.purchaseInvoice.findFirstOrThrow({ where: { invoiceNumber: 'MFT/2026/164' } })
    const product = await prisma.product.findUniqueOrThrow({ where: { sku: 'TO-12K' } })
    // confirm tool -> [preview tool, arguments]
    const changes: Record<string, [string, object][]> = {
      confirm_purchase_invoice: [['preview_purchase_invoice', { supplierName: 'Atlas Electro Test', invoiceNumber: 'N-1', invoiceDate: '2026-12-20', destination: 'STORE', tvaRate: 20, totalTTC: 1200, lines: [{ description: 'Itimat Four électrique 45L', reference: 'IT-45', quantity: 2, unitPrice: 500 }] }]],
      confirm_invoice_reversal: [['preview_invoice_reversal', { invoiceId: recorded.id, reason: 'erreur' }]],
      confirm_inventory: [['preview_inventory', { items: [{ productId: product.id, magasins: { action: 'SET', quantity: 99 }, entrepot: { action: 'ADD', quantity: 1 }, model: 'TO12K-NEW', userWords: 'كاينين 99 فالمحل' }] }]],
      confirm_warehouse_transfer: [['preview_warehouse_transfer', { destination: 'STORE', reason: 'réassort', items: [{ productId: product.id, quantity: 1 }] }]],
      confirm_credit_sale: [['preview_credit_sale', { customer: 'Nadia Modele', items: [{ query: 'IT-45', quantity: 1, price: 700 }], downPayment: 100, monthlyAmount: 200 }]],
      confirm_credit_payment: [['preview_credit_payment', { customer: 'Nadia Modele', amount: 100 }]],
      confirm_credit_schedule: [['preview_credit_schedule', { creditSaleId: sale.creditSaleId, firstDueDate: '2027-06-05', reason: 'accord' }]],
      confirm_credit_correction: [
        ['preview_credit_correction', { action: 'REVERSE_SALE', creditSaleId: sale.creditSaleId, reason: 'erreur' }],
        ['preview_credit_correction', { action: 'REVERSE_PAYMENT', paymentId: payments[0].paymentId, reason: 'erreur' }],
        ['preview_credit_correction', { action: 'CORRECT_PAYMENT', paymentId: payments[0].paymentId, newAmount: 700, reason: 'erreur' }],
      ],
      confirm_customer: [['preview_customer', { fullName: 'Rachid Nouveau', phone: '0600000199' }]],
      confirm_product: [['preview_product', { name: 'Marque Test Hotte 60cm', sku: 'HT-60', purchasePrice: 500, magasins: 2, entrepot: 1 }]],
      confirm_product_edit: [['preview_product_edit', { productId: product.id, name: 'Nom corrigé', purchasePrice: 999, sku: 'TO-12K-B' }]],
    }
    // A changing tool added later must be added here too.
    expect(Object.keys(changes).sort()).toEqual(TOOLS.filter((t) => t.effect === 'commit').map((t) => t.name).sort())

    const before = await business()
    for (const [confirm, previews] of Object.entries(changes)) {
      for (const [preview, args] of previews) {
        const p = await call(admin, preview, args)
        expect([preview, p.failed, p.requiresDashboardApproval]).toEqual([preview, undefined, true])
        const refused = await call(admin, confirm, { previewId: p.previewId, acknowledgeWarnings: true })
        expect([confirm, refused.failed]).toEqual([confirm, 'APPROVAL_REQUIRED'])
      }
    }
    expect(await business()).toBe(before)
  })

  it('is only given by an active admin signed in to the app, never by a token or staff', async () => {
    const { previewId } = await call(admin, 'preview_customer', { fullName: 'Rachid Nouveau', phone: '0600000199' })
    const staff = await createUser('STAFF')
    for (const user of [null, { id: staff.id, role: 'STAFF' }, { id: staff.id, role: 'ADMIN' }]) {
      session.user = user
      expect((await decide(previewId)).status).toBeGreaterThanOrEqual(401)
      expect((await call(admin, 'confirm_customer', { previewId })).failed).toBe('APPROVAL_REQUIRED')
    }
    expect(TOOLS.some((t) => /approv/i.test(t.name))).toBe(false)
    session.user = { id: admin.user.id, role: 'ADMIN' }
    expect((await decide(previewId)).status).toBe(200)
    expect(await call(admin, 'confirm_customer', { previewId })).toMatchObject({ status: 'CONFIRMED', name: 'Rachid Nouveau' })
  })
})

describe('staging', () => {
  it('has coherent data: stock equals the movements, balances equal the payments', async () => {
    const products = await prisma.product.findMany({ include: { stockMovement: true } })
    for (const p of products) {
      const sum = (location: string) =>
        p.stockMovement.reduce((s, m) => s + (m.type === 'TRANSFER' ? (m.location === location ? m.quantity : -m.quantity) : m.location !== location ? 0 : m.type === 'OUT' ? -m.quantity : m.quantity), 0)
      expect([p.sku, sum('STORE'), sum('WAREHOUSE')]).toEqual([p.sku, p.quantity, p.warehouseQuantity])
    }
    for (const s of await prisma.creditSale.findMany({ include: { payments: true, items: true } })) {
      expect(s.payments.reduce((x, p) => x + p.amount, 0)).toBe(s.amountPaid)
      if (s.dueDates.length) expect(s.dueDates.reduce((x, d) => x + d.amount, 0)).toBe(s.totalPrice)
    }
    expect(await prisma.sale.count()).toBeGreaterThan(30)
  })

  it('is recognized by the tools: suppliers, duplicates, late and ambiguous credits', async () => {
    const duplicate = await call(admin, 'preview_purchase_invoice', {
      supplierName: 'STE Maghreb Froid Test SARL', invoiceNumber: 'mft 2026-164', invoiceDate: '2026-12-01', destination: 'STORE', lines: [{ description: 'Daiko Congélateur coffre 105L', reference: 'DK-105', quantity: 1, unitPrice: 1 }],
    })
    expect(duplicate.blockers.map((b: { code: string }) => b.code)).toContain('DUPLICATE_INVOICE')
    const overdue = await call(admin, 'list_credit_sales', { status: 'OVERDUE' })
    expect(overdue.sales.map((s: { customer: { name: string }; dueDatesSource: string }) => [s.customer.name, s.dueDatesSource]).sort()).toEqual([['Fatima Zahra Test', 'RECORDED'], ['Hamid Demo', 'ESTIMATED'], ['Youssef Exemple', 'RECORDED']])
    expect((await call(admin, 'preview_credit_payment', { customer: 'Fatima Zahra', amount: 100 })).failed).toBe('AMBIGUOUS_CREDIT_SALE')
    expect((await call(admin, 'get_customer_credit', { customer: 'Fatima' })).failed).toBe('AMBIGUOUS_CUSTOMER')
    expect((await call(admin, 'list_credit_sales', { status: 'REVERSED' })).sales).toHaveLength(1)
  })

  it('works whatever the day it is created', () => {
    for (let i = 0; i < 400; i += 7) expect(() => buildStagingData('a'.repeat(24), new Date(Date.UTC(2027, 0, 1 + i, 9)))).not.toThrow()
  })

  it('never starts on another database, or connected to the real stock system', () => {
    const ok = { APP_ENV: 'staging', DATABASE_URL: 'mongodb+srv://u:p@cluster.test/stock_staging' }
    expect(() => checkDatabase(ok)).not.toThrow()
    expect(() => checkDatabase({ ...ok, STOCK_API_URL: 'https://stock.test' })).toThrow('STOCK_API_URL')
    expect(() => checkDatabase({ STOCK_API_URL: 'https://stock.test', DATABASE_URL: 'mongodb+srv://u:p@cluster.test/stock' })).not.toThrow()
  })
})
