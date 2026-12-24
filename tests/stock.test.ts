import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import type { Principal } from '@/lib/mcp/oauth'
import { applyStockChange, runStockTransaction } from '@/lib/stock-service'
import { call, createProduct, principalFor, prisma, resetDatabase } from './helpers'

const session = vi.hoisted(() => ({ user: null as null | { id: string; role: string } }))
vi.mock('next-auth/next', () => ({ getServerSession: async () => (session.user ? { user: session.user } : null) }))

let admin: Principal
beforeEach(async () => {
  await resetDatabase()
  admin = await principalFor()
  session.user = { id: admin.user.id, role: 'ADMIN' }
})

describe('stock adjustment and transfer', () => {
  it('adjusts only after confirmation and records before and after', async () => {
    const p = await createProduct({ name: 'Four 45L', quantity: 8, warehouseQuantity: 4 })
    const preview = await call(admin, 'preview_stock_adjustment', { location: 'STORE', reason: 'Casse', items: [{ productId: p.id, newQuantity: 6 }] })
    expect(preview.items[0]).toMatchObject({ previousQuantity: 8, newQuantity: 6, difference: -2 })
    expect((await prisma.product.findUnique({ where: { id: p.id } }))!.quantity).toBe(8)

    const done = await call(admin, 'confirm_stock_adjustment', { previewId: preview.previewId })
    expect(done).toMatchObject({ status: 'CONFIRMED', alreadyProcessed: false })
    expect(await prisma.stockMovement.findFirst()).toMatchObject({ id: done.items[0].movementId, type: 'ADJUSTMENT', quantity: 6, previousQuantity: 8, newQuantity: 6, reason: 'Casse (8 → 6)' })
    expect((await call(admin, 'confirm_stock_adjustment', { previewId: preview.previewId })).alreadyProcessed).toBe(true)
    expect(await prisma.stockMovement.count()).toBe(1)
  })

  it('refuses an adjustment when the stock moved since the preview', async () => {
    const p = await createProduct({ name: 'Four 45L', quantity: 8 })
    const { previewId } = await call(admin, 'preview_stock_adjustment', { location: 'STORE', reason: 'Inventaire', items: [{ productId: p.id, newQuantity: 6 }] })
    await prisma.product.update({ where: { id: p.id }, data: { quantity: 7 } })
    expect((await call(admin, 'confirm_stock_adjustment', { previewId })).failed).toBe('STALE_PREVIEW')
    expect((await prisma.product.findUnique({ where: { id: p.id } }))!.quantity).toBe(7)
    expect(await prisma.stockMovement.count()).toBe(0)
  })

  it('transfers without changing the total and never below zero', async () => {
    const p = await createProduct({ name: 'Four 45L', quantity: 1, warehouseQuantity: 5 })
    const items = [{ productId: p.id, quantity: 4 }]
    const a = await call(admin, 'preview_warehouse_transfer', { destination: 'STORE', reason: 'Réassort', items })
    const b = await call(admin, 'preview_warehouse_transfer', { destination: 'STORE', reason: 'Réassort', items })
    expect(await call(admin, 'confirm_warehouse_transfer', { previewId: a.previewId })).toMatchObject({ items: [{ store: { newQuantity: 5 }, warehouse: { newQuantity: 1 } }] })
    expect((await call(admin, 'confirm_warehouse_transfer', { previewId: b.previewId })).failed).toBe('REJECTED')
    expect(await prisma.product.findUnique({ where: { id: p.id } })).toMatchObject({ quantity: 5, warehouseQuantity: 1 })
    expect((await call(admin, 'preview_warehouse_transfer', { destination: 'STORE', reason: 'Réassort', items })).failed).toBe('INSUFFICIENT_STOCK')
    expect((await call(admin, 'preview_stock_adjustment', { location: 'STORE', reason: 'Test', items: [{ productId: p.id, newQuantity: -1 }] })).failed).toBe('INVALID_INPUT')
  })

  it('a preview of one kind cannot be confirmed as another', async () => {
    const p = await createProduct({ name: 'Four 45L', quantity: 8 })
    const { previewId } = await call(admin, 'preview_stock_adjustment', { location: 'STORE', reason: 'Inventaire', items: [{ productId: p.id, newQuantity: 6 }] })
    expect((await call(admin, 'confirm_warehouse_transfer', { previewId })).failed).toBe('PREVIEW_NOT_FOUND')
    expect((await call(admin, 'confirm_purchase_invoice', { previewId })).failed).toBe('PREVIEW_NOT_FOUND')
  })

  it('applies every one of many simultaneous movements', async () => {
    const p = await createProduct({ name: 'Four 45L', quantity: 5 })
    const move = (type: 'IN' | 'OUT') => runStockTransaction((tx) => applyStockChange(tx, { productId: p.id, quantity: 1, type, location: 'STORE', userId: admin.user.id }))
    const results = await Promise.allSettled([...Array(4).fill('IN'), ...Array(3).fill('OUT')].map(move))
    const done = results.filter((r) => r.status === 'fulfilled').length
    expect(done).toBe(7)
    expect((await prisma.product.findUnique({ where: { id: p.id } }))!.quantity).toBe(6)
    expect(await prisma.stockMovement.count()).toBe(7)
  })
})

describe('existing stock page API', () => {
  const post = async (body: object) => {
    const { POST } = await import('@/app/api/stock/route')
    const res = await POST(new NextRequest('http://localhost:3000/api/stock', { method: 'POST', body: JSON.stringify(body) }))
    return { status: res.status, body: await res.json() }
  }

  it('answers as before', async () => {
    const p = await createProduct({ name: 'Four 45L', quantity: 5, warehouseQuantity: 2 })
    const stock = (r: Awaited<ReturnType<typeof post>>) => [r.status, r.body.product?.quantity, r.body.product?.warehouseQuantity]
    expect(stock(await post({ productId: p.id, quantity: 3, type: 'IN' }))).toEqual([200, 8, 2])
    expect(stock(await post({ productId: p.id, quantity: 2, type: 'OUT', location: 'STORE' }))).toEqual([200, 6, 2])
    expect(stock(await post({ productId: p.id, quantity: 9, type: 'ADJUSTMENT', location: 'WAREHOUSE' }))).toEqual([200, 6, 9])
    expect(stock(await post({ productId: p.id, quantity: 4, type: 'TRANSFER', location: 'STORE' }))).toEqual([200, 10, 5])
    expect(await post({ productId: p.id, quantity: 99, type: 'OUT' })).toEqual({ status: 400, body: { error: 'Insufficient stock: 10 left' } })
    expect(await post({ productId: p.id, quantity: 0, type: 'IN' })).toEqual({ status: 400, body: { error: 'Quantity must be positive' } })
    expect((await post({ productId: 'f'.repeat(24), quantity: 1, type: 'IN' })).status).toBe(404)
    session.user = { id: admin.user.id, role: 'STAFF' }
    expect((await post({ productId: p.id, quantity: 1, type: 'IN' })).status).toBe(403)
  })
})
