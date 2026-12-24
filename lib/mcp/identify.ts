import type { Product } from '@prisma/client'
import { capacitiesConflict, normalizeReference, normalizeText, searchProducts, tokenize } from '@/lib/mcp/search'
import { isValidBarcode } from '@/lib/product-codes'

// Finds the product of a label or a photo. Only a complete model, reference or barcode that
// belongs to a single product identifies it. Everything else is a list to choose from.

export type LabelInput = { model?: string; reference?: string; barcode?: string; brand?: string; category?: string; capacity?: string; labelText?: string }
export type SupplierCode = { productId: string; supplierReference: string | null; barcode: string | null }
type Hit = { product: Product; matchedOn: string; exact: boolean; conflicts: string[] }
export type Identification = { status: 'IDENTIFIED' | 'NEEDS_CHOICE' | 'NOT_FOUND'; hits: Hit[]; misreadBarcode: string | null }

const MIN_CODE = 4
const MIN_PARTIAL = 5
// 220V, 50Hz, 2.4kW, 45L…: characteristics, not references.
const MEASURE = /^[\d.,x~/-]+\s*(v|hz|w|kw|kwh|l|kg|g|a|ma|cm|mm|db|btu|inch|bar|mpa|c|h|min|an|ans)?$/i

/** Letters and digits that a camera confuses. */
const lookalike = (code: string) => code.replace(/o/g, '0').replace(/[il]/g, '1').replace(/b/g, '8').replace(/s/g, '5').replace(/z/g, '2')

/** Codes printed in a text, voltages and sizes left out. Serial numbers simply match nothing. */
export function codesInText(text: string): string[] {
  const words = text
    .split(/[\s,;:()|~]+/)
    .filter((w) => /\d/.test(w) && /\p{L}/u.test(w) && !w.split('-').every((part) => MEASURE.test(part)))
    .map(normalizeReference)
  return [...new Set(words.filter((w) => w.length >= MIN_CODE))]
}

function barcodesInText(text: string): string[] {
  return (text.match(/\d[\d ]{6,18}\d/g) ?? []).map((x) => x.replace(/ /g, '')).filter(isValidBarcode)
}

export function identifyProduct(products: Product[], supplierCodes: SupplierCode[], input: LabelInput): Identification {
  const givenBarcode = input.barcode?.replace(/\D/g, '') ?? ''
  const misreadBarcode = givenBarcode && !isValidBarcode(givenBarcode) ? givenBarcode : null
  const barcodes = new Set([...(givenBarcode && !misreadBarcode ? [givenBarcode] : []), ...barcodesInText(input.labelText ?? '')])
  const stated = [input.model, input.reference].map((x) => normalizeReference(x ?? '')).filter((x) => x.length >= 2)
  const codes = [...new Set([...stated, ...codesInText(input.labelText ?? ''), ...codesInText([input.model, input.reference].filter(Boolean).join(' '))])]

  const conflictsOf = (p: Product) => {
    const list: string[] = []
    if (input.capacity && capacitiesConflict(p.name, input.capacity)) list.push('capacity')
    if (input.brand) {
      const mine = tokenize(`${p.brand ?? ''} ${p.name}`)
      if (p.brand && !tokenize(input.brand).some((t) => mine.includes(t))) list.push('brand')
    }
    return list
  }

  const hits = new Map<string, Hit>()
  const add = (product: Product, matchedOn: string, exact: boolean) => {
    if (!hits.has(product.id) || (exact && !hits.get(product.id)!.exact)) hits.set(product.id, { product, matchedOn, exact, conflicts: conflictsOf(product) })
  }
  for (const p of products) {
    const own = [['model', p.model ?? ''], ['sku', p.sku]].map(([kind, code]) => [kind, normalizeReference(code)]).filter(([, code]) => code)
    const supplier = supplierCodes.filter((s) => s.productId === p.id)
    // A shop may use the barcode itself as SKU.
    if ([p.barcode, p.sku, ...supplier.map((s) => s.barcode)].some((b) => b && !/\p{L}/u.test(b) && barcodes.has(b.replace(/\D/g, '')))) add(p, 'barcode', true)
    for (const [kind, code] of own) if (codes.includes(code)) add(p, kind, true)

    const near: [string, string][] = [
      ...own.map(([kind, code]): [string, string] => [`partial ${kind}`, code]),
      ...supplier.map((s): [string, string] => ['supplier reference', normalizeReference(s.supplierReference ?? '')]),
      ...codesInText(p.name).map((code): [string, string] => ['code in the name', code]),
    ]
    for (const [kind, code] of near) {
      if (code.length < MIN_PARTIAL) continue
      const close = codes.some((c) => c.length >= MIN_PARTIAL && (c === code || c.startsWith(code) || code.startsWith(c) || lookalike(c) === lookalike(code)))
      if (close) add(p, kind, false)
    }
  }

  const exact = [...hits.values()].filter((h) => h.exact)
  if (exact.length === 1 && !exact[0].conflicts.length) return { status: 'IDENTIFIED', hits: exact, misreadBarcode }
  if (exact.length) return { status: 'NEEDS_CHOICE', hits: exact, misreadBarcode }

  // Nothing certain: what the photo shows, for the user to choose.
  const description = [input.brand, input.category, input.capacity].filter(Boolean).join(' ')
  if (normalizeText(description)) for (const h of searchProducts(products, description)) if (!conflictsOf(h.product).length) add(h.product, 'description', false)
  const list = [...hits.values()].slice(0, 10)
  return { status: list.length ? 'NEEDS_CHOICE' : 'NOT_FOUND', hits: list, misreadBarcode }
}
