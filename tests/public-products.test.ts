import { beforeEach, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { GET } from '@/app/api/public/products/route'
import { proxy } from '@/proxy'
import { createProduct, prisma, resetDatabase } from './helpers'

beforeEach(resetDatabase)

const search = (q: string, ip = '1.1.1.1') =>
  GET(new NextRequest(`http://x/api/public/products?q=${encodeURIComponent(q)}`, { headers: { 'x-forwarded-for': ip } }))

it('gives the last cash price and the stock of each place, and nothing else', async () => {
  const fridge = await createProduct({ name: 'Samsung Réfrigérateur 384L', sku: 'RT38', brand: 'Samsung', basePrice: 4321, quantity: 5, warehouseQuantity: 4 })
  await createProduct({ name: 'Itimat Four 45L', sku: 'IT-45', basePrice: 987 })
  for (const [price, day] of [[5200, 2], [4900, 1]]) {
    await prisma.sale.create({ data: { total: price, profit: 1, createdAt: new Date(Date.UTC(2026, 0, day)), items: { create: { productId: fridge.id, quantity: 1, price, total: price, profit: 1 } } } })
  }
  const res = await search('refrigerateur')
  expect(await res.json()).toEqual({
    products: [{ name: 'Samsung Réfrigérateur 384L', brand: 'Samsung', sku: 'RT38', imageUrl: null, price: 5200, stores: 5, warehouse: 4 }],
    more: false,
  })
  const unsold = await (await search('IT-45')).text()
  expect(JSON.parse(unsold).products[0].price).toBeNull()
  expect(unsold).not.toContain('987')
  expect((await (await search('تلاجة')).json()).products[0].sku).toBe('RT38')
})

it('does not hand over the whole catalog, and limits each visitor', async () => {
  for (let i = 0; i < 25; i++) await createProduct({ name: `Four ${i}`, brand: 'Itimat' })
  expect((await search('')).status).toBe(400)
  const body = await (await search('four')).json()
  expect(body.products).toHaveLength(20)
  expect(body.more).toBe(true)
  const statuses = await Promise.all(Array.from({ length: 125 }, () => search('four', '2.2.2.2').then((r) => r.status)))
  expect(statuses).toContain(429)
  expect((await search('four', '3.3.3.3')).status).toBe(200)
})

it('opens /product only', () => {
  const status = (path: string) => proxy(new NextRequest(`http://x${path}`)).status
  expect([status('/product'), status('/api/public/products')]).toEqual([200, 200])
  expect([status('/products'), status('/dashboard'), status('/product/x')]).toEqual([307, 307, 307])
  expect(status('/api/products')).toBe(401)
})
