import { beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { POST as open } from '@/app/api/public/product-access/route'
import { GET } from '@/app/api/public/products/route'
import * as codeRoute from '@/app/api/settings/product-code/route'
import { proxy } from '@/proxy'
import { createProduct, prisma, resetDatabase } from './helpers'

const session = vi.hoisted(() => ({ user: null as null | { id: string; role: string } }))
vi.mock('next-auth/next', () => ({ getServerSession: async () => (session.user ? { user: session.user } : null) }))

let cookie: string
let code: string
beforeEach(async () => {
  vi.stubEnv('NEXTAUTH_SECRET', 'test-secret')
  await resetDatabase()
  code = await newCode()
  cookie = (await tryCode(code)).cookie!
})

const as = (role: string | null) => { session.user = role ? { id: 'a'.repeat(24), role } : null }
async function newCode(): Promise<string> {
  as('ADMIN')
  return (await (await codeRoute.POST()).json()).code
}
async function tryCode(value: unknown, ip = '9.9.9.9') {
  const res = await open(new NextRequest('https://x/api/public/product-access', { method: 'POST', headers: { 'x-forwarded-for': ip }, body: JSON.stringify({ code: value }) }))
  return { status: res.status, header: res.headers.get('set-cookie'), cookie: res.headers.get('set-cookie')?.split(';')[0] }
}
const search = (q: string, ip = '1.1.1.1', sent: string | undefined = cookie) =>
  GET(new NextRequest(`http://x/api/public/products?q=${encodeURIComponent(q)}`, { headers: { 'x-forwarded-for': ip, cookie: sent } }))

it('gives the prices and the stock of each place, and nothing else', async () => {
  const fridge = await createProduct({ name: 'Samsung Réfrigérateur 384L', sku: 'RT38', brand: 'Samsung', basePrice: 4321, quantity: 5, warehouseQuantity: 4 })
  await createProduct({ name: 'Itimat Four 45L', sku: 'IT-45', basePrice: 987 })
  for (const [price, day] of [[5200, 2], [4900, 1]]) {
    await prisma.sale.create({ data: { total: price, profit: 1, createdAt: new Date(Date.UTC(2026, 0, day)), items: { create: { productId: fridge.id, quantity: 1, price, total: price, profit: 1 } } } })
  }
  const res = await search('refrigerateur')
  expect(await res.json()).toEqual({
    products: [{ name: 'Samsung Réfrigérateur 384L', brand: 'Samsung', sku: 'RT38', imageUrl: null, purchasePrice: 4321, price: 5200, stores: 5, warehouse: 4 }],
  })
  expect((await (await search('IT-45')).json()).products[0]).toMatchObject({ price: null, purchasePrice: 987 })
  expect((await (await search('تلاجة')).json()).products[0].sku).toBe('RT38')
})

it('lists every product without a search, and limits each visitor', async () => {
  for (let i = 0; i < 25; i++) await createProduct({ name: `Four ${i}`, brand: 'Itimat' })
  const { products } = await (await search('')).json()
  expect(products).toHaveLength(25)
  expect(Object.keys(products[0]).sort()).toEqual(['brand', 'imageUrl', 'name', 'price', 'purchasePrice', 'sku', 'stores', 'warehouse'])
  const statuses = await Promise.all(Array.from({ length: 125 }, () => search('four', '2.2.2.2').then((r) => r.status)))
  expect(statuses).toContain(429)
  expect((await search('four', '3.3.3.3')).status).toBe(200)
})

it('shows nothing without the code, and closes everywhere when the code changes', async () => {
  await createProduct({ name: 'Four secret', basePrice: 987 })
  for (const sent of ['', 'product-page=', 'product-page=abc', `product-page=${code}`]) {
    const res = await search('', '1.1.1.1', sent)
    expect(res.status).toBe(401)
    expect(await res.text()).not.toMatch(/secret|987/)
  }
  expect((await search('')).status).toBe(200)
  await newCode()
  expect((await search('')).status).toBe(401)
  // No code was ever created: nothing opens the page.
  await prisma.productPageCode.deleteMany()
  expect((await search('')).status).toBe(401)
  expect((await tryCode('')).status).toBe(400)
  expect((await tryCode('000000')).status).toBe(403)
})

it('accepts the right code only, a few tries at a time, and hides the cookie from scripts', async () => {
  expect(code).toMatch(/^\d{6}$/)
  const ok = await tryCode(`${code.slice(0, 3)} ${code.slice(3)}`, '4.4.4.4')
  expect(ok.status).toBe(200)
  expect(ok.header).toMatch(/HttpOnly/i)
  expect(ok.header).toMatch(/Secure/i)
  expect(ok.header).not.toContain(code)
  const wrong = code === '123456' ? '654321' : '123456'
  const tries = []
  for (let i = 0; i < 25; i++) tries.push(await tryCode(wrong, '5.5.5.5'))
  expect(tries[0].status).toBe(403)
  expect(tries.every((r) => r.status !== 200 && r.header === null)).toBe(true)
  expect(tries[24].status).toBe(429)
  expect((await tryCode({ $ne: null })).status).toBe(400)
})

it('lets only admins read and change the code', async () => {
  for (const [role, status] of [['STAFF', 403], [null, 401]] as const) {
    as(role)
    expect((await codeRoute.GET()).status).toBe(status)
    expect((await codeRoute.POST()).status).toBe(status)
  }
  as('ADMIN')
  expect(await (await codeRoute.GET()).json()).toEqual({ code })
})

it('opens /product only', () => {
  const status = (path: string) => proxy(new NextRequest(`http://x${path}`)).status
  expect([status('/product'), status('/api/public/products'), status('/api/public/product-access')]).toEqual([200, 200, 200])
  expect([status('/products'), status('/dashboard'), status('/product/x')]).toEqual([307, 307, 307])
  expect([status('/api/products'), status('/api/settings/product-code')]).toEqual([401, 401])
})
