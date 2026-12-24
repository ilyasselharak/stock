import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { ToolError } from '@/lib/mcp/errors'
import { contentId } from '@/lib/mcp/ids'
import type { Principal } from '@/lib/mcp/oauth'
import { confirmPreview, createPreview } from '@/lib/mcp/previews'
import { normalizeText } from '@/lib/mcp/search'

type Db = Prisma.TransactionClient | typeof prisma
type NewCustomer = { fullName: string; phone: string; address: string | null; notes: string | null }

/** Digits only, Moroccan numbers always written 06…: "+212 6 12…" and "0612…" are the same. */
export function phoneKey(phone: string): string {
  return phone.replace(/\D/g, '').replace(/^(00)?2120?/, '0')
}

/** The stored field may hold several numbers, hence "includes". */
async function withPhone(db: Db, key: string) {
  return (await db.customer.findMany()).filter((c) => phoneKey(c.phone).includes(key))
}

/** At most one letter added, removed or replaced. */
function nearlyEqual(a: string, b: string): boolean {
  if (a === b) return true
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && a[i] === b[i]) i++
  let j = 0
  while (j < Math.min(a.length, b.length) - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++
  return Math.max(a.length, b.length) - i - j <= 1
}

/** Same words in any order, small spelling differences, or one name contained in the other. */
export function similarNames(a: string, b: string): boolean {
  const [short, long] = [a, b].map((n) => normalizeText(n).split(' ').filter(Boolean)).sort((x, y) => x.length - y.length)
  if (!short.length || (short.length === 1 && long.length > 1)) return false
  const left = [...long]
  return short.every((w) => {
    const at = left.findIndex((x) => nearlyEqual(w, x))
    if (at >= 0) left.splice(at, 1)
    return at >= 0
  })
}

function refuseDuplicate(found: { id: string; fullName: string; phone: string }[]) {
  if (!found.length) return
  throw new ToolError('DUPLICATE_CUSTOMER', 'A customer with this phone already exists. Nothing was created. Show it to the user and use its customerId.', {
    customers: found.slice(0, 5).map((c) => ({ customerId: c.id, name: c.fullName, phone: c.phone })),
  })
}

export async function previewCustomer(input: { fullName: string; phone: string; address?: string; notes?: string }, principal: Principal) {
  const key = phoneKey(input.phone)
  if (key.length < 9 || key.length > 15) throw new ToolError('INVALID_PHONE', 'The phone number is incomplete or wrong. Ask the user for it.')
  refuseDuplicate(await withPhone(prisma, key))

  const similar = (await prisma.customer.findMany()).filter((c) => similarNames(c.fullName, input.fullName)).slice(0, 5)
  const payload: NewCustomer & { acknowledge: boolean } = {
    fullName: input.fullName, phone: input.phone, address: input.address || null, notes: input.notes || null, acknowledge: similar.length > 0,
  }
  const preview = await createPreview({
    kind: 'CUSTOMER', principal, title: `Nouveau client — ${input.fullName}`, payload,
    summary: {
      fields: { fullName: payload.fullName, phone: payload.phone, address: payload.address, notes: payload.notes },
      similar: similar.map((c) => `${c.fullName} (${c.phone})`),
      warnings: similar.length ? ['SIMILAR_CUSTOMER_EXISTS'] : [],
    },
  })
  return {
    status: 'READY', ...preview, canConfirm: true,
    customer: { fullName: payload.fullName, phone: payload.phone, address: payload.address, notes: payload.notes },
    warnings: similar.length
      ? [{
          code: 'SIMILAR_CUSTOMER_EXISTS', requiresAcknowledgement: true, message: 'Customers with a similar name exist, with another phone. Ask the user if it is one of them.',
          customers: similar.map((c) => ({ customerId: c.id, name: c.fullName, phone: c.phone })),
        }]
      : [],
    nextStep: 'Show this to the user. Call confirm_customer only after they clearly say yes.',
  }
}

export function confirmCustomer(previewId: string, accepted: boolean, principal: Principal) {
  return confirmPreview(previewId, 'CUSTOMER', principal, 'confirm_customer', async (tx, row) => {
    const { acknowledge, ...data } = row.payload as unknown as NewCustomer & { acknowledge: boolean }
    if (acknowledge && !accepted) {
      throw new ToolError('WARNINGS_NOT_ACKNOWLEDGED', 'A similar customer exists. Ask the user, then confirm with acknowledgeWarnings: true.', { warnings: ['SIMILAR_CUSTOMER_EXISTS'] })
    }
    const key = phoneKey(data.phone)
    refuseDuplicate(await withPhone(tx, key))
    // The id comes from the phone, so two simultaneous creations collide. It may already be
    // taken by a customer whose phone was changed since: then the next one is used.
    let id = contentId('customer', key)
    for (let n = 1; await tx.customer.findUnique({ where: { id } }); n++) id = contentId('customer', key, String(n))
    const customer = await tx.customer.create({ data: { id, ...data } })
    return { status: 'CONFIRMED', customerId: customer.id, name: customer.fullName, phone: customer.phone }
  })
}
