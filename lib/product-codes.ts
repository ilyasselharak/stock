import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { ApiError } from '@/lib/permissions'
import { normalizeReference } from '@/lib/mcp/search'

type Db = Prisma.TransactionClient | typeof prisma

/** EAN-8, UPC-A, EAN-13 or GTIN-14 whose check digit is right: catches a misread digit. */
export function isValidBarcode(code: string): boolean {
  if (!/^(\d{8}|\d{12}|\d{13}|\d{14})$/.test(code)) return false
  const digits = [...code].map(Number)
  const check = digits.pop()!
  const sum = digits.reverse().reduce((s, d, i) => s + d * (i % 2 ? 1 : 3), 0)
  return (10 - (sum % 10)) % 10 === check
}

/** A model or a barcode identifies one product only. */
export async function assertCodesFree(db: Db, codes: { model?: string | null; barcode?: string | null }, productId?: string) {
  const model = normalizeReference(codes.model ?? '')
  const barcode = normalizeReference(codes.barcode ?? '')
  if (!model && !barcode) return
  for (const p of await db.product.findMany({ select: { id: true, name: true, model: true, barcode: true } })) {
    if (p.id === productId) continue
    if (model && normalizeReference(p.model ?? '') === model) throw new ApiError(409, `The model ${codes.model} already belongs to "${p.name}"`)
    if (barcode && normalizeReference(p.barcode ?? '') === barcode) throw new ApiError(409, `The barcode ${codes.barcode} already belongs to "${p.name}"`)
  }
}
