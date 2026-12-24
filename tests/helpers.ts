import { prisma } from '@/lib/prisma'
import type { Principal } from '@/lib/mcp/oauth'
import { SCOPES, type Scope } from '@/lib/mcp/scopes'
import { TOOLS, callTool } from '@/lib/mcp/server'

export { prisma }

export async function resetDatabase() {
  await prisma.$runCommandRaw({ dropDatabase: 1 })
  await prisma.mcpSettings.create({ data: { id: 'default', enabled: true, requireDashboardApproval: false } })
}

let n = 0
export async function createUser(role: 'ADMIN' | 'STAFF' = 'ADMIN') {
  n++
  return prisma.user.create({ data: { name: `User ${n}`, email: `user${n}@test.local`, passwordHash: 'x', role } })
}

export function createProduct(data: { name: string; sku?: string; brand?: string; basePrice?: number; quantity?: number; warehouseQuantity?: number; createdAt?: Date }) {
  n++
  return prisma.product.create({ data: { sku: `SKU-${n}`, basePrice: 100, ...data } })
}

export async function principalFor(role: 'ADMIN' | 'STAFF' = 'ADMIN', scopes: readonly Scope[] = SCOPES): Promise<Principal> {
  const user = await createUser(role)
  return {
    user: { id: user.id, name: user.name, email: user.email, role },
    allowed: [...scopes], scopes: [...scopes],
    grantId: 'a'.repeat(24), clientId: 'test-client', clientName: 'Test', expiresAt: new Date(Date.now() + 3600_000), ip: null,
  }
}

/** Calls a tool as the server does, and returns its data or its error. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function call(principal: Principal, name: string, args: unknown = {}): Promise<any> {
  const res = await callTool(TOOLS.find((t) => t.name === name)!, args, principal)
  const text = JSON.parse((res.content[0] as { text: string }).text)
  return res.isError ? { failed: text.error.code, ...text.error } : text
}
