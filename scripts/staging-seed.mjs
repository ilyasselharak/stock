// Fills an empty staging database with invented data. Refuses any other database.
//   DATABASE_URL=".../stock_staging" STAGING_ADMIN_PASSWORD="..." node scripts/staging-seed.mjs
import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { randomBytes } from 'node:crypto'

const name = process.env.DATABASE_URL?.split('?')[0].split('/')[3] ?? ''
if (!/staging/i.test(name)) {
  console.error('Refused: the database name must contain "staging".')
  process.exit(1)
}
const db = new PrismaClient()
const daysAgo = (n) => new Date(Date.now() - n * 86_400_000)

if ((await db.user.count()) || (await db.product.count())) {
  console.log('This staging database already has data. Nothing was changed.')
} else {
  const password = process.env.STAGING_ADMIN_PASSWORD || randomBytes(12).toString('base64url')
  const admin = await db.user.create({
    data: { name: 'Admin Test', email: 'admin@staging.test', passwordHash: await bcrypt.hash(password, 10), role: 'ADMIN' },
  })
  const product = (name, sku, brand, basePrice, quantity, warehouseQuantity) =>
    db.product.create({ data: { name, sku, brand, basePrice, quantity, warehouseQuantity, createdAt: daysAgo(120) } })
  const freezer = await product('Daiko Congélateur 105L', 'DK-105', 'Daiko', 1400, 5, 3)
  const oven = await product('Itimat Four électrique 45L', 'IT-45', 'Itimat', 520, 4, 0)
  await product('Itimat Four électrique 60L', 'IT-60', 'Itimat', 690, 7, 12)
  await product('Machine à laver Samsung 7kg', 'WW70', 'Samsung', 3100, 1, 2)
  await product('Réfrigérateur LG 300L', 'LG-300', 'LG', 4200, 0, 0)
  await db.sale.create({
    data: { total: 1700, profit: 300, userId: admin.id, createdAt: daysAgo(3), items: { create: [{ productId: freezer.id, quantity: 1, price: 1700, total: 1700, profit: 300 }] } },
  })
  const customer = await db.customer.create({ data: { fullName: 'Client Test Un', phone: '0600000001' } })
  await db.customer.create({ data: { fullName: 'Client Test Deux', phone: '0600000002' } })
  // Three months old with only the down payment paid: shows as overdue.
  await db.creditSale.create({
    data: {
      customerId: customer.id, productName: oven.name, totalPrice: 900, initialPayment: 300, monthlyAmount: 100, amountPaid: 300, status: 'PARTIALLY_PAID', userId: admin.id,
      createdAt: daysAgo(95), reversedAt: null,
      items: { create: [{ productId: oven.id, productName: oven.name, quantity: 1, price: 900, total: 900, unitCost: 520, profit: 380 }] },
      payments: { create: [{ amount: 300, remaining: 600, kind: 'DOWN_PAYMENT', date: daysAgo(95), userId: admin.id }] },
    },
  })
  await db.mcpSettings.create({ data: { id: 'default', enabled: true } })
  console.log(`Staging data created. Login: admin@staging.test${process.env.STAGING_ADMIN_PASSWORD ? '' : `  Password (shown once): ${password}`}`)
}
await db.$disconnect()
