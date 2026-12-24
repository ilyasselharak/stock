import type { McpPreview, Prisma, Product } from '@prisma/client'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { baseUrl, getSettings, type McpSettingsValue } from '@/lib/mcp/config'
import { ToolError } from '@/lib/mcp/errors'
import { contentId, isObjectId } from '@/lib/mcp/ids'
import { capacitiesConflict, normalizeReference, normalizeText, searchProducts } from '@/lib/mcp/search'
import { CURRENCY, LOCATION_NAMES, money, percent } from '@/lib/mcp/format'
import { confirmPreview, createPreview } from '@/lib/mcp/previews'
import { ACTIVE_INVOICE } from '@/lib/mcp/purchase-status'
import { fetchAttachedFile, storeDocument } from '@/lib/mcp/documents'
import { PURCHASE_REFERENCE } from '@/lib/stock-references'
import { isValidDate, localDate } from '@/lib/mcp/time'
import { sourceOf, type Principal } from '@/lib/mcp/oauth'
import { applyStockChange } from '@/lib/stock-service'

const amount = z.number().finite().min(0).max(100_000_000)
const label = (max: number) => z.string().trim().max(max)

export const invoiceLineSchema = z.object({
  description: label(300).min(1).describe('Product name exactly as printed on the invoice.'),
  reference: label(80).optional().describe('Product reference/SKU as printed, if any.'),
  barcode: label(40).optional().describe('Barcode as printed, if any.'),
  quantity: z.number().int().positive().max(100_000).describe('Units received.'),
  unitPrice: amount.describe('Unit price as printed (HT unless pricesIncludeTva is true).'),
  discountPercent: z.number().min(0).max(100).optional(),
  discountAmount: amount.optional().describe('Discount on the whole line, in MAD. Do not combine with discountPercent.'),
  tvaRate: z.number().min(0).max(100).optional().describe('TVA rate of the line in percent, e.g. 20.'),
  lineTotal: amount.optional().describe('Line total as printed, used to check the reading.'),
  productId: z.string().optional().describe('Set only after the user chose this product for the line, or when it is certain.'),
  createProduct: z
    .object({ name: label(200).min(1), sku: label(80).min(1), brand: label(80).optional() })
    .optional()
    .describe('Create a new product for this line. Only when the user explicitly validated its name and SKU.'),
})

export const invoiceSchema = z.object({
  supplierName: label(150).min(1),
  supplierId: z.string().optional(),
  confirmNewSupplier: z.boolean().optional().describe('True only if the user confirmed this is a new supplier although a similar one exists.'),
  invoiceNumber: label(60).min(1).describe('As printed. If it is missing or unreadable, ask the user; never invent one.'),
  invoiceDate: z.string().describe('YYYY-MM-DD'),
  destination: z.enum(['STORE', 'WAREHOUSE']).describe('Where the goods were received: WAREHOUSE (entrepôt) or STORE (magasins). Ask the user if unknown.'),
  currency: z.string().default(CURRENCY),
  pricesIncludeTva: z.boolean().default(false).describe('True when the printed unit prices are TTC.'),
  tvaRate: z.number().min(0).max(100).optional().describe('TVA rate in percent when the same for all lines.'),
  globalDiscount: amount.default(0).describe('Discount on the whole invoice in MAD, not already in the lines.'),
  additionalCharges: amount.default(0).describe('Transport and other charges in MAD.'),
  totalHT: amount.optional(),
  totalTVA: amount.optional(),
  totalTTC: amount.optional(),
  acceptTotalsDifference: z.boolean().optional().describe('True only if the user accepted that the printed totals do not match the lines.'),
  lines: z.array(invoiceLineSchema).min(1).max(100),
  notes: label(500).optional(),
})

export type InvoiceInput = z.output<typeof invoiceSchema>

type Issue = { code: string; message: string; line?: number; [k: string]: unknown }

type PayloadLine = {
  key: string
  description: string
  reference: string | null
  barcode: string | null
  quantity: number
  unitPrice: number
  discount: number
  tvaRate: number | null
  totalHT: number
  totalTTC: number
  unitCostHT: number
  unitCostTTC: number
}

type PayloadProduct = {
  key: string
  productId: string | null
  create: { name: string; sku: string; brand: string | null } | null
  name: string
  sku: string
  quantity: number
  // Paid for these units, in the cost basis. 0 when all of them are free.
  cost: number
  paidUnits: number
  previousBasePrice: number
  newBasePrice: number
}

type InvoicePayload = {
  invoiceId: string
  revision: number
  supplier: { id: string; name: string; isNew: boolean }
  invoiceNumber: string
  invoiceDate: string
  location: 'STORE' | 'WAREHOUSE'
  totals: { ht: number; tva: number; ttc: number; discount: number; additionalCharges: number }
  costMethod: McpSettingsValue['costMethod']
  costBasis: McpSettingsValue['costBasis']
  lines: PayloadLine[]
  products: PayloadProduct[]
  notes: string | null
  acknowledge: string[]
}

// ---------- Amounts ----------

function computeLines(input: InvoiceInput) {
  const derivedRate =
    input.totalTVA !== undefined && input.totalHT ? (input.totalTVA / input.totalHT) * 100 : input.totalTVA === 0 ? 0 : undefined
  const net = input.lines.map((l) => {
    const gross = l.quantity * l.unitPrice
    const discount = l.discountAmount ?? (gross * (l.discountPercent ?? 0)) / 100
    return { gross, discount, net: gross - discount, rate: l.tvaRate ?? input.tvaRate ?? derivedRate }
  })
  const sum = net.reduce((s, l) => s + l.net, 0)
  // The invoice discount is spread over the lines in proportion to their amount.
  const factor = sum > 0 ? Math.max(0, 1 - input.globalDiscount / sum) : 1
  return net.map((l) => {
    const rate = 1 + (l.rate ?? 0) / 100
    const after = l.net * factor
    const ht = input.pricesIncludeTva ? after / rate : after
    return { gross: l.gross, net: l.net, discount: l.gross - after, rate: l.rate ?? null, ht, ttc: ht * rate }
  })
}

// ---------- Matching ----------

type Candidate = { productId: string; name: string; sku: string; score: number }
type Match =
  | { status: 'MATCHED'; product: Product; matchedBy: string }
  | { status: 'AMBIGUOUS'; candidates: Candidate[]; reason: string }
  | { status: 'UNKNOWN' }

const candidate = (p: Product, score: number): Candidate => ({ productId: p.id, name: p.name, sku: p.sku, score })

/** Only identifiers and identical names are accepted alone; similar names need the user. */
function matchLine(
  line: InvoiceInput['lines'][number],
  products: Product[],
  known: { references: Map<string, Set<string>>; barcodes: Map<string, Set<string>> }
): Match {
  const byId = new Map(products.map((p) => [p.id, p]))
  if (line.productId) {
    const product = byId.get(line.productId)
    if (!product) throw new ToolError('PRODUCT_NOT_FOUND', `No product has the productId given for "${line.description}".`)
    return { status: 'MATCHED', product, matchedBy: 'productId' }
  }
  const identified = new Map<string, string>()
  const ref = normalizeReference(line.reference ?? '')
  const barcode = normalizeReference(line.barcode ?? '')
  if (ref) {
    for (const p of products) if (normalizeReference(p.sku) === ref || normalizeReference(p.model ?? '') === ref) identified.set(p.id, 'sku')
    for (const id of known.references.get(ref) ?? []) if (byId.has(id) && !identified.has(id)) identified.set(id, 'supplierReference')
  }
  if (barcode) {
    for (const p of products) if ([p.sku, p.barcode ?? ''].some((c) => normalizeReference(c) === barcode) && !identified.has(p.id)) identified.set(p.id, 'barcode')
    for (const id of known.barcodes.get(barcode) ?? []) if (byId.has(id) && !identified.has(id)) identified.set(id, 'barcode')
  }
  const search = () => searchProducts(products, line.description).slice(0, 5).map((h) => candidate(h.product, h.score))

  if (identified.size === 1) {
    const [[id, matchedBy]] = identified
    const product = byId.get(id)!
    if (capacitiesConflict(product.name, line.description)) {
      return {
        status: 'AMBIGUOUS',
        reason: 'The reference matches this product but the size on the invoice is different.',
        candidates: [candidate(product, 100), ...search().filter((c) => c.productId !== id)],
      }
    }
    return { status: 'MATCHED', product, matchedBy }
  }
  if (identified.size > 1) {
    return { status: 'AMBIGUOUS', reason: 'Several products match this reference or barcode.', candidates: [...identified.keys()].map((id) => candidate(byId.get(id)!, 100)) }
  }
  const name = normalizeText(line.description)
  const sameName = products.filter((p) => normalizeText(p.name) === name)
  if (sameName.length === 1) return { status: 'MATCHED', product: sameName[0], matchedBy: 'exactName' }
  const candidates = sameName.length ? sameName.map((p) => candidate(p, 99)) : search()
  if (candidates.length) return { status: 'AMBIGUOUS', reason: 'Similar products exist but none is certain.', candidates }
  return { status: 'UNKNOWN' }
}

/** References and barcodes seen on invoices already confirmed. */
async function knownIdentifiers(supplierId: string | null) {
  const items = await prisma.purchaseInvoiceItem.findMany({
    where: { invoice: { is: ACTIVE_INVOICE }, OR: [{ supplierReference: { not: null } }, { barcode: { not: null } }] },
    select: { productId: true, supplierReference: true, barcode: true, invoice: { select: { supplierId: true } } },
  })
  const references = new Map<string, Set<string>>()
  const barcodes = new Map<string, Set<string>>()
  const add = (map: Map<string, Set<string>>, key: string, id: string) => {
    if (key) map.set(key, (map.get(key) ?? new Set()).add(id))
  }
  for (const i of items) {
    // A reference only means something for the supplier that uses it.
    if (supplierId && i.invoice.supplierId === supplierId) add(references, normalizeReference(i.supplierReference ?? ''), i.productId)
    add(barcodes, normalizeReference(i.barcode ?? ''), i.productId)
  }
  return { references, barcodes }
}

const LEGAL_FORMS = new Set(['ste', 'societe', 'sarl', 'sa', 'sas', 'sarlau', 'au', 'snc', 'ets', 'etablissement', 'etablissements', 'شركه', 'مؤسسه', 'موسسه'])

function supplierKey(name: string): string {
  const words = normalizeText(name).replace(/\./g, '').split(' ').filter((w) => !LEGAL_FORMS.has(w))
  return words.join(' ') || normalizeText(name)
}

export async function findSuppliers(query: string) {
  const suppliers = await prisma.supplier.findMany({ orderBy: { name: 'asc' } })
  const key = supplierKey(query)
  if (!key) return suppliers
  const words = key.split(' ')
  return suppliers.filter((s) => {
    const k = supplierKey(s.name)
    return k === key || k.includes(key) || key.includes(k) || words.some((w) => w.length >= 4 && k.split(' ').includes(w))
  })
}

async function resolveSupplier(input: InvoiceInput, blockers: Issue[], warnings: Issue[]) {
  if (input.supplierId) {
    const s = isObjectId(input.supplierId) ? await prisma.supplier.findUnique({ where: { id: input.supplierId } }) : null
    if (!s) throw new ToolError('SUPPLIER_NOT_FOUND', 'No supplier has this supplierId.')
    return { id: s.id, name: s.name, isNew: false }
  }
  const id = contentId('supplier', supplierKey(input.supplierName))
  const existing = await prisma.supplier.findUnique({ where: { id } })
  if (existing) return { id, name: existing.name, isNew: false }
  const similar = await findSuppliers(input.supplierName)
  if (similar.length && !input.confirmNewSupplier) {
    blockers.push({
      code: 'AMBIGUOUS_SUPPLIER',
      message: `Is "${input.supplierName}" one of these suppliers? Ask the user, then send supplierId, or confirmNewSupplier: true.`,
      candidates: similar.slice(0, 5).map((s) => ({ supplierId: s.id, name: s.name })),
    })
  } else {
    warnings.push({ code: 'NEW_SUPPLIER', message: `Supplier "${input.supplierName}" does not exist yet and will be created.` })
  }
  return { id, name: input.supplierName, isNew: true }
}

// ---------- Preview ----------

type Purchase = Pick<PayloadProduct, 'quantity' | 'cost' | 'paidUnits'>

/**
 * Purchase price of a product after receiving goods. The weighted average (CUMP) is
 * (value in stock + amount paid) / all units, so free units lower it.
 */
function nextBasePrice(method: McpSettingsValue['costMethod'], previous: number, stock: number, p: Purchase, isNew: boolean) {
  const unitCost = p.paidUnits ? p.cost / p.paidUnits : null
  if (isNew) return unitCost === null ? 0 : money(method === 'WEIGHTED_AVERAGE' ? p.cost / p.quantity : unitCost)
  if (method === 'NONE') return previous
  if (method === 'WEIGHTED_AVERAGE') {
    // Without a known cost for the current stock there is nothing to average with.
    const known = previous > 0 && stock > 0
    if (!known && !p.cost) return previous
    return money(((known ? stock * previous : 0) + p.cost) / ((known ? stock : 0) + p.quantity))
  }
  return unitCost === null ? previous : money(unitCost)
}

/** The invoice's place in the books: its id, or the invoice already recorded under this number. */
async function findSlot(supplierId: string, invoiceNumber: string) {
  for (let revision = 0; ; revision++) {
    const key = ['purchase-invoice', supplierId, normalizeReference(invoiceNumber)]
    const invoiceId = contentId(...key, ...(revision ? [String(revision)] : []))
    const recorded = await prisma.purchaseInvoice.findUnique({ where: { id: invoiceId } })
    if (recorded?.status !== 'REVERSED') return { invoiceId, revision, duplicate: recorded }
  }
}

export async function previewInvoice(input: InvoiceInput, principal: Principal, file?: { download_url: string; file_name?: string }) {
  if (input.currency.trim().toUpperCase() !== CURRENCY) {
    throw new ToolError('UNSUPPORTED_CURRENCY', 'Only invoices in MAD are supported. Ask the user for the amounts in MAD.')
  }
  if (!isValidDate(input.invoiceDate)) throw new ToolError('INVALID_DATE', 'invoiceDate must be a real date, YYYY-MM-DD.')
  if (!normalizeReference(input.invoiceNumber)) throw new ToolError('INVALID_INVOICE_NUMBER', 'The invoice number is empty. Ask the user for it.')
  for (const l of input.lines) {
    if (l.discountAmount !== undefined && l.discountPercent !== undefined) {
      throw new ToolError('INVALID_DISCOUNT', `Give discountPercent or discountAmount, not both ("${l.description}").`)
    }
    if (l.productId && l.createProduct) throw new ToolError('INVALID_INPUT', `Give productId or createProduct, not both ("${l.description}").`)
  }

  const settings = await getSettings()
  const blockers: Issue[] = []
  const warnings: Issue[] = []
  // Warnings the user must accept explicitly when confirming.
  const mustAck = (issue: Issue) => warnings.push({ ...issue, requiresAcknowledgement: true })

  const supplier = await resolveSupplier(input, blockers, warnings)
  const [products, known] = await Promise.all([prisma.product.findMany(), knownIdentifiers(supplier.isNew ? null : supplier.id)])

  // Duplicates
  const invoiceDate = new Date(`${input.invoiceDate}T00:00:00Z`)
  const [{ invoiceId, revision, duplicate }, sameDay] = await Promise.all([
    findSlot(supplier.id, input.invoiceNumber),
    prisma.purchaseInvoice.findMany({ where: { ...ACTIVE_INVOICE, supplierId: supplier.id, invoiceDate } }),
  ])
  if (duplicate) {
    blockers.push({
      code: 'DUPLICATE_INVOICE',
      message: `Invoice ${duplicate.invoiceNumber} from ${supplier.name} is already recorded (${localDate(duplicate.createdAt)}). It cannot be added twice.`,
      invoiceId: duplicate.id,
    })
  }

  // Amounts
  const computed = computeLines(input)
  const lineErrors = input.lines.flatMap((l, i): Issue[] => {
    const c = computed[i]
    if (c.net < 0) return [{ code: 'INVALID_DISCOUNT', line: i + 1, message: `The discount of "${l.description}" is larger than its amount.` }]
    if (l.lineTotal === undefined) return []
    const options = [c.net, c.gross, c.ht, c.ttc]
    const tolerance = Math.max(0.5, l.quantity * 0.01)
    return options.some((o) => Math.abs(o - l.lineTotal!) <= tolerance)
      ? []
      : [{ code: 'LINE_TOTAL_MISMATCH', line: i + 1, message: `"${l.description}": ${l.quantity} × ${l.unitPrice} gives ${money(c.net)}, the invoice says ${l.lineTotal}.`, computed: money(c.net), stated: l.lineTotal }]
  })
  const ht = computed.reduce((s, l) => s + l.ht, 0)
  const ttcGoods = computed.reduce((s, l) => s + l.ttc, 0)
  const totals = {
    ht: money(ht),
    tva: money(ttcGoods - ht),
    ttc: money(ttcGoods + input.additionalCharges),
  }
  const tolerance = Math.max(1, totals.ttc * 0.001)
  const near = (stated: number, ...values: number[]) => values.some((v) => Math.abs(v - stated) <= tolerance)
  const totalErrors: Issue[] = []
  const check = (name: string, stated: number | undefined, ...values: number[]) => {
    if (stated !== undefined && !near(stated, ...values)) {
      totalErrors.push({ code: 'TOTAL_MISMATCH', message: `${name}: the lines give ${values[0]}, the invoice says ${stated}. Read the document again, or ask the user.`, computed: values[0], stated })
    }
  }
  // Charges may be printed inside or outside the HT total.
  check('Total HT', input.totalHT, totals.ht, money(totals.ht + input.additionalCharges))
  check('TVA', input.totalTVA, totals.tva)
  check('Total TTC', input.totalTTC, totals.ttc)
  for (const issue of [...lineErrors, ...totalErrors]) {
    if (input.acceptTotalsDifference && issue.code !== 'INVALID_DISCOUNT') mustAck(issue)
    else blockers.push(issue)
  }
  if (input.totalHT === undefined && input.totalTTC === undefined) {
    mustAck({ code: 'TOTAL_NOT_VERIFIED', message: 'No invoice total was given, so the amounts could not be checked.' })
  }
  if (computed.some((l) => l.rate === null)) {
    mustAck({ code: 'TVA_NOT_STATED', message: 'The TVA rate is unknown for some lines. The printed price is used as both HT and TTC.' })
  }
  const today = localDate()
  if (input.invoiceDate > today) mustAck({ code: 'FUTURE_DATE', message: `The invoice date ${input.invoiceDate} is in the future.` })
  const twin = sameDay.find((x) => x.id !== invoiceId && Math.abs(x.totalTTC - totals.ttc) <= 1)
  if (twin) {
    mustAck({ code: 'POSSIBLE_DUPLICATE', message: `Invoice ${twin.invoiceNumber} from the same supplier has the same date and total.`, invoiceId: twin.id })
  }

  // Products
  const groups = new Map<string, PayloadProduct & { storeStock: number; warehouseStock: number }>()
  const lines: PayloadLine[] = []
  const reviewed = input.lines.map((l, i) => {
    const c = computed[i]
    const unit = { ht: money(c.ht / l.quantity), ttc: money(c.ttc / l.quantity) }
    const base = { line: i + 1, description: l.description, reference: l.reference ?? null, quantity: l.quantity, unitCostHT: unit.ht, unitCostTTC: unit.ttc }

    let target: { key: string; product: Product | null; create: PayloadProduct['create'] }
    let matchedBy: string
    if (l.createProduct) {
      const sku = l.createProduct.sku
      const taken = products.find((p) => normalizeReference(p.sku) === normalizeReference(sku))
      if (taken) {
        blockers.push({ code: 'SKU_EXISTS', line: i + 1, message: `SKU ${sku} already belongs to "${taken.name}".`, productId: taken.id })
        return { ...base, status: 'INVALID' }
      }
      const similar = searchProducts(products, l.createProduct.name).slice(0, 3)
      if (similar.length) {
        mustAck({ code: 'SIMILAR_PRODUCT_EXISTS', line: i + 1, message: `"${l.createProduct.name}" will be created although similar products exist.`, candidates: similar.map((h) => candidate(h.product, h.score)) })
      }
      target = { key: `new:${normalizeReference(sku)}`, product: null, create: { name: l.createProduct.name, sku, brand: l.createProduct.brand ?? null } }
      matchedBy = 'newProduct'
    } else {
      const match = matchLine(l, products, known)
      if (match.status === 'AMBIGUOUS') {
        blockers.push({ code: 'AMBIGUOUS_PRODUCT', line: i + 1, message: `Ask the user which product "${l.description}" is, then send its productId.`, candidates: match.candidates })
        return { ...base, status: 'AMBIGUOUS', reason: match.reason, candidates: match.candidates }
      }
      if (match.status === 'UNKNOWN') {
        blockers.push({ code: 'UNKNOWN_PRODUCT', line: i + 1, message: `"${l.description}" is not in the catalog. Ask the user to choose an existing product (productId) or to validate a new one (createProduct with name and SKU).` })
        return { ...base, status: 'UNKNOWN' }
      }
      target = { key: match.product.id, product: match.product, create: null }
      matchedBy = match.matchedBy
    }

    const { key, product, create } = target
    const name = product?.name ?? create!.name
    const sku = product?.sku ?? create!.sku
    lines.push({
      key,
      description: l.description,
      reference: l.reference || null,
      barcode: l.barcode || null,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      discount: money(c.discount),
      tvaRate: c.rate === null ? null : money(c.rate),
      totalHT: money(c.ht),
      totalTTC: money(c.ttc),
      unitCostHT: unit.ht,
      unitCostTTC: unit.ttc,
    })
    const g = groups.get(key) ?? {
      key, productId: product?.id ?? null, create, name, sku, quantity: 0, cost: 0, paidUnits: 0,
      previousBasePrice: product?.basePrice ?? 0, newBasePrice: 0,
      storeStock: product?.quantity ?? 0, warehouseStock: product?.warehouseQuantity ?? 0,
    }
    g.quantity += l.quantity
    // Free units add stock but say nothing about the price.
    if (c.ht > 0) {
      g.cost += settings.costBasis === 'TTC' ? c.ttc : c.ht
      g.paidUnits += l.quantity
    }
    groups.set(key, g)
    return { ...base, status: create ? 'NEW_PRODUCT' : 'MATCHED', matchedBy, productId: product?.id ?? null, productName: name, sku }
  })

  const isStore = input.destination === 'STORE'
  const affected = [...groups.values()].map((g) => {
    const stock = g.storeStock + g.warehouseStock
    const unitCost = g.paidUnits ? g.cost / g.paidUnits : null
    g.newBasePrice = nextBasePrice(settings.costMethod, g.previousBasePrice, stock, g, !g.productId)
    const difference = unitCost === null || !g.productId || g.previousBasePrice <= 0 ? null : money(unitCost - g.previousBasePrice)
    const differencePercent = difference === null ? null : percent(difference, g.previousBasePrice)
    if (differencePercent !== null && Math.abs(differencePercent) > settings.priceAlertPercent) {
      mustAck({
        code: 'SUSPICIOUS_PRICE_CHANGE',
        message: `${g.name}: the invoice price is ${money(unitCost!)} MAD, the current purchase price ${g.previousBasePrice} MAD (${differencePercent > 0 ? '+' : ''}${differencePercent}%). Ask the user to check it.`,
        productId: g.productId,
      })
    }
    if (unitCost === null) warnings.push({ code: 'FREE_ITEM', message: `${g.name}: only free units.${settings.costMethod === 'WEIGHTED_AVERAGE' ? ' They lower the average purchase cost.' : ' The purchase price is not changed.'}` })
    const current = isStore ? g.storeStock : g.warehouseStock
    return {
      productId: g.productId,
      name: g.name,
      sku: g.sku,
      isNewProduct: !g.productId,
      currentStock: stock,
      incomingQuantity: g.quantity,
      projectedStock: stock + g.quantity,
      destination: { name: LOCATION_NAMES[input.destination], currentStock: current, projectedStock: current + g.quantity },
      previousPurchasePrice: g.productId ? g.previousBasePrice : null,
      invoicePurchasePrice: unitCost === null ? null : money(unitCost),
      difference,
      differencePercent,
      purchasePriceAfterConfirmation: g.newBasePrice,
    }
  })

  if (process.env.STOCK_API_URL && process.env.STOCK_API_KEY) {
    warnings.push({ code: 'EXTERNAL_SYNC', message: 'Stock is also synchronized with an external system. It will not overwrite these goods, but record them there too: until both totals agree, the synchronization leaves these products alone.' })
  }

  const invoice = {
    supplier: { supplierId: supplier.isNew ? null : supplier.id, name: supplier.name, isNew: supplier.isNew },
    invoiceNumber: input.invoiceNumber,
    invoiceDate: input.invoiceDate,
    destination: { location: input.destination, name: LOCATION_NAMES[input.destination] },
    currency: CURRENCY,
    totalHT: input.totalHT ?? totals.ht,
    totalTVA: input.totalTVA ?? totals.tva,
    totalTTC: input.totalTTC ?? totals.ttc,
    globalDiscount: input.globalDiscount,
    additionalCharges: input.additionalCharges,
    computedTotals: totals,
  }
  const costRule = { method: settings.costMethod, basis: settings.costBasis, note: 'Set by an admin in Intégrations IA. Selling prices are never changed.' }
  const review = { invoice, lines: reviewed, products: affected, costRule, warnings }

  if (blockers.length) {
    return { status: 'NEEDS_INPUT', previewId: null, canConfirm: false, stockChanged: false, blockers, ...review, nextStep: 'Resolve every blocker with the user, then call preview_purchase_invoice again with the corrected invoice.' }
  }

  // The file is only stored once the invoice is ready, so retries leave nothing behind.
  let document: { attached: boolean; message?: string } = { attached: false }
  let documentId: string | null = null
  if (file) {
    try {
      const stored = await storeDocument(await fetchAttachedFile(file.download_url), file.file_name ?? '', principal.user.id)
      documentId = stored.id
      document = { attached: true }
    } catch (err) {
      if (!(err instanceof ToolError)) console.error('[mcp] invoice attachment', err)
      document = { attached: false, message: err instanceof ToolError ? err.message : 'The original file could not be stored.' }
    }
  }

  const payload: InvoicePayload = {
    invoiceId,
    revision,
    supplier,
    invoiceNumber: input.invoiceNumber,
    invoiceDate: input.invoiceDate,
    location: input.destination,
    totals: { ht: invoice.totalHT, tva: invoice.totalTVA, ttc: invoice.totalTTC, discount: input.globalDiscount, additionalCharges: input.additionalCharges },
    costMethod: settings.costMethod,
    costBasis: settings.costBasis,
    lines,
    products: [...groups.values()].map((g) => ({
      key: g.key, productId: g.productId, create: g.create, name: g.name, sku: g.sku, quantity: g.quantity,
      cost: g.cost, paidUnits: g.paidUnits, previousBasePrice: g.previousBasePrice, newBasePrice: g.newBasePrice,
    })),
    notes: input.notes ?? null,
    acknowledge: [...new Set(warnings.filter((w) => w.requiresAcknowledgement).map((w) => w.code))],
  }
  const preview = await createPreview({
    kind: 'PURCHASE_INVOICE',
    principal,
    title: `Facture ${input.invoiceNumber} — ${supplier.name}`,
    payload,
    summary: {
      supplier: supplier.name,
      invoiceNumber: input.invoiceNumber,
      invoiceDate: input.invoiceDate,
      location: input.destination,
      totalTTC: invoice.totalTTC,
      // Codes: the dashboard shows them in the admin's language.
      warnings: [...new Set(warnings.map((w) => w.code))],
      products: affected.map((p) => ({ name: p.name, sku: p.sku, quantity: p.incomingQuantity, currentStock: p.currentStock, projectedStock: p.projectedStock, previousPrice: p.previousPurchasePrice, newPrice: p.purchasePriceAfterConfirmation })),
    },
    documentId,
  })
  return {
    status: 'READY',
    ...preview,
    canConfirm: true,
    stockChanged: false,
    blockers,
    ...review,
    document: documentId
      ? document
      : { ...document, uploadUrl: `${baseUrl()}/integrations-ia/document?preview=${encodeURIComponent(preview.previewId)}`, uploadNote: 'Optional: the user can attach the original there after signing in to the app.' },
    nextStep: 'Show this preview to the user. Call confirm_purchase_invoice only after they clearly say yes.',
  }
}

// ---------- Confirmation ----------

export async function confirmInvoice(previewId: string, acknowledgeWarnings: boolean, principal: Principal) {
  return confirmPreview(previewId, 'PURCHASE_INVOICE', principal, 'confirm_purchase_invoice', (tx, preview) =>
    applyInvoice(tx, preview, acknowledgeWarnings, principal)
  )
}

async function applyInvoice(tx: Prisma.TransactionClient, preview: McpPreview, acknowledged: boolean, principal: Principal) {
  const p = preview.payload as unknown as InvoicePayload
  if (p.acknowledge.length && !acknowledged) {
    throw new ToolError('WARNINGS_NOT_ACKNOWLEDGED', 'Some warnings must be accepted by the user first. Show them, then confirm with acknowledgeWarnings: true.', { warnings: p.acknowledge })
  }
  if (await tx.purchaseInvoice.findUnique({ where: { id: p.invoiceId } })) {
    throw new ToolError('DUPLICATE_INVOICE', `Invoice ${p.invoiceNumber} is already recorded. Stock was not changed.`, { invoiceId: p.invoiceId })
  }
  const supplier =
    (await tx.supplier.findUnique({ where: { id: p.supplier.id } })) ??
    (p.supplier.isNew ? await tx.supplier.create({ data: { id: p.supplier.id, name: p.supplier.name } }) : null)
  if (!supplier) throw new ToolError('STALE_PREVIEW', 'The supplier no longer exists. Create a new preview.')

  const invoice = await tx.purchaseInvoice.create({
    data: {
      id: p.invoiceId,
      supplierId: supplier.id,
      invoiceNumber: p.invoiceNumber,
      invoiceDate: new Date(`${p.invoiceDate}T00:00:00Z`),
      currency: CURRENCY,
      totalHT: p.totals.ht,
      totalTVA: p.totals.tva,
      totalTTC: p.totals.ttc,
      discount: p.totals.discount,
      additionalCharges: p.totals.additionalCharges,
      location: p.location,
      notes: p.notes,
      documentId: preview.documentId,
      previewId: preview.id,
      userId: principal.user.id,
      costMethod: p.costMethod,
      costBasis: p.costBasis,
      revision: p.revision,
    },
  })

  const updated = []
  const byKey = new Map<string, { id: string; name: string; before: number; after: number }>()
  for (const item of p.products) {
    let productId = item.productId
    if (item.create) {
      if (await tx.product.findFirst({ where: { sku: item.create.sku } })) {
        throw new ToolError('STALE_PREVIEW', `SKU ${item.create.sku} was created in the meantime. Create a new preview.`)
      }
      productId = (await tx.product.create({ data: { ...item.create, basePrice: item.newBasePrice } })).id
    }
    const current = await tx.product.findUnique({ where: { id: productId! } })
    if (!current) throw new ToolError('STALE_PREVIEW', `"${item.name}" was deleted. Create a new preview.`)
    if (!item.create && current.basePrice !== item.previousBasePrice) {
      throw new ToolError('STALE_PREVIEW', `The purchase price of "${current.name}" changed since the preview. Create a new preview.`)
    }
    // Units sold since the preview only move the average: it is computed on the real stock.
    const newBasePrice = nextBasePrice(p.costMethod, current.basePrice, current.quantity + current.warehouseQuantity, item, Boolean(item.create))
    const { movement, product: afterStock } = await applyStockChange(tx, {
      productId: current.id,
      quantity: item.quantity,
      type: 'IN',
      location: p.location,
      reason: `Facture d’achat ${p.invoiceNumber} — ${supplier.name}`,
      reference: `${PURCHASE_REFERENCE}${invoice.id}`,
      userId: principal.user.id,
      source: sourceOf(principal),
    })
    if (newBasePrice !== current.basePrice) {
      await tx.product.update({ where: { id: current.id }, data: { basePrice: newBasePrice } })
    }
    byKey.set(item.key, { id: current.id, name: current.name, before: item.create ? 0 : current.basePrice, after: newBasePrice })
    updated.push({
      productId: current.id,
      name: current.name,
      sku: current.sku,
      isNewProduct: Boolean(item.create),
      receivedQuantity: item.quantity,
      previousStock: current.quantity + current.warehouseQuantity,
      newStock: afterStock.quantity + afterStock.warehouseQuantity,
      storeStock: afterStock.quantity,
      warehouseStock: afterStock.warehouseQuantity,
      previousPurchasePrice: item.create ? null : current.basePrice,
      newPurchasePrice: newBasePrice,
      movementId: movement.id,
    })
  }

  await tx.purchaseInvoiceItem.createMany({
    data: p.lines.map(({ key, reference, ...l }) => {
      const product = byKey.get(key)!
      return { ...l, supplierReference: reference, invoiceId: invoice.id, productId: product.id, productName: product.name, previousBasePrice: product.before, newBasePrice: product.after }
    }),
  })

  return {
    status: 'CONFIRMED',
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    supplier: { supplierId: supplier.id, name: supplier.name },
    destination: LOCATION_NAMES[p.location],
    totalTTC: invoice.totalTTC,
    currency: CURRENCY,
    documentAttached: Boolean(preview.documentId),
    products: updated,
    sellingPricesChanged: false,
  }
}
