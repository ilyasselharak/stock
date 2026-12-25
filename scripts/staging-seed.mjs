// Fills an empty staging database with invented data. Refuses any other database.
// Called by staging-setup.mjs (online) and staging-local.mjs (this computer).
import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { randomBytes } from 'node:crypto'
import { fillStaging } from './staging-data.mjs'

const name = process.env.DATABASE_URL?.split('?')[0].split('/')[3] ?? ''
if (!/staging/i.test(name)) {
  console.error('Refused: the database name must contain "staging".')
  process.exit(1)
}
const db = new PrismaClient()

if ((await db.user.count()) || (await db.product.count())) {
  console.log('This staging database already has data. Nothing was changed.')
} else {
  const password = process.env.STAGING_ADMIN_PASSWORD || randomBytes(12).toString('base64url')
  const admin = await db.user.create({
    data: { name: 'Admin Test', email: 'admin@staging.test', passwordHash: await bcrypt.hash(password, 10), role: 'ADMIN' },
  })
  const counts = await fillStaging(db, admin.id)
  // The MCP server is on, with an admin approval for every change. The admin may use every
  // permission, but ChatGPT only gets those ticked when connecting.
  await db.mcpSettings.create({ data: { id: 'default', enabled: true, requireDashboardApproval: true } })
  await db.mcpUserAccess.create({
    data: {
      id: admin.id,
      scopes: [
        'products:read', 'prices:read', 'stock:read', 'costs:read', 'purchases:read', 'suppliers:read', 'reports:read', 'financial:read', 'credits:read',
        'stock:write', 'purchases:write', 'credits:write', 'customers:write', 'products:write',
      ],
    },
  })
  console.log('Staging data created:', Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(', '))
  console.log(`Login: admin@staging.test${process.env.STAGING_ADMIN_PASSWORD ? '' : `  Password (shown once): ${password}`}`)
}
await db.$disconnect()
