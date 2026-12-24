// Invented shop activity over the last 150 days: every quantity, cost and balance follows
// from the events below, as if they had been entered in the app. No real person or company.
import { createHash, randomBytes } from 'node:crypto'

const DAY = 86_400_000
const round = (n) => Math.round((n + Number.EPSILON) * 100) / 100
const newId = () => randomBytes(12).toString('hex')
// Same ids as lib/mcp/ids.ts, so that the app recognizes these suppliers and invoices.
const contentId = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24)
const plain = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
const localDay = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca' }).format(date)
const addMonths = (day, n) => {
  const [y, m, d] = day.split('-').map(Number)
  const last = new Date(Date.UTC(y, m + n, 0)).getUTCDate()
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10)
}

// name, reference, brand, stores, warehouse, purchase price TTC, usual selling price
const PRODUCTS = [
  ['Daiko Congélateur coffre 105L', 'DK-105', 'Daiko', 6, 8, 1400, 1790],
  ['Daiko Congélateur coffre 200L', 'DK-200', 'Daiko', 3, 4, 2150, 2690],
  ['Itimat Four électrique 45L', 'IT-45', 'Itimat', 8, 10, 520, 720],
  ['Itimat Four électrique 60L', 'IT-60', 'Itimat', 6, 6, 690, 920],
  ['Samsung Machine à laver 7kg', 'WW70', 'Samsung', 3, 3, 3100, 3790],
  ['Samsung Machine à laver 9kg', 'WW90', 'Samsung', 2, 2, 3950, 4690],
  ['LG Réfrigérateur 300L', 'LG-300', 'LG', 2, 3, 4200, 4990],
  ['LG Réfrigérateur 420L', 'LG-420', 'LG', 2, 1, 5900, 6990],
  ['Taurus Micro-ondes 20L', 'TR-MO20', 'Taurus', 7, 5, 560, 790],
  ['Taurus Blender 1.5L', 'TR-BL15', 'Taurus', 12, 10, 215, 320],
  ['Moulinex Robot pétrin 5L', 'MX-RP5', 'Moulinex', 4, 4, 1250, 1590],
  ['Tefal Fer à repasser 2400W', 'TF-2400', 'Tefal', 9, 6, 290, 420],
  ['Bosch Aspirateur 2000W', 'BS-2000', 'Bosch', 5, 3, 880, 1190],
  ['Tornado Chauffe-eau électrique 50L', 'TO-CE50', 'Tornado', 4, 4, 990, 1290],
  ['Tornado Climatiseur 12000 BTU', 'TO-12K', 'Tornado', 3, 5, 2850, 3490],
  ['Samsung TV LED 43 pouces', 'SM-TV43', 'Samsung', 3, 2, 2700, 3290],
  ['Samsung TV LED 55 pouces', 'SM-TV55', 'Samsung', 1, 1, 4300, 5190],
  // Purchase price never entered: its profit must stay unknown.
  ['Philips Cafetière filtre 1.2L', 'PH-CF12', 'Philips', 5, 0, 0, 390],
]

// Model on the label, different from the shop's reference. The barcodes use the range
// reserved for in-store use, so they belong to no real product.
const LABELS = { WW70: 'WW70T4020EE', WW90: 'WW90T4040CE', 'LG-300': 'GTB382PZCMD', 'LG-420': 'GTF402SSAN', 'SM-TV43': 'UA43T5300AU', 'SM-TV55': 'UA55AU7000U', 'BS-2000': 'BGL38BA3H', 'TF-2400': 'FV5715E0' }
const ean13 = (n) => {
  const digits = `20${String(n).padStart(10, '0')}`
  const sum = [...digits].reduce((s, d, i) => s + Number(d) * (i % 2 ? 3 : 1), 0)
  return `${digits}${(10 - (sum % 10)) % 10}`
}

// days ago, supplier, number, received in, [reference, quantity, unit price HT]
export const PURCHASES = [
  [128, 'Atlas Electro Test', 'AET-26-0311', 'WAREHOUSE', [['IT-45', 10, 430], ['IT-60', 6, 570], ['TR-MO20', 8, 460]]],
  [96, 'Maghreb Froid Test', 'MFT/2026/118', 'WAREHOUSE', [['DK-105', 8, 1150], ['DK-200', 4, 1800], ['LG-300', 3, 3480]]],
  [63, 'Atlas Electro Test', 'AET-26-0367', 'STORE', [['TR-BL15', 15, 175], ['TF-2400', 10, 245], ['MX-RP5', 4, 1060]]],
  [34, 'Casa Menager Test', 'CMT-5521', 'STORE', [['WW70', 4, 2600], ['SM-TV43', 4, 2230], ['BS-2000', 3, 745]]],
  [12, 'Maghreb Froid Test', 'MFT/2026/164', 'WAREHOUSE', [['DK-105', 10, 1125], ['TO-CE50', 6, 840]]],
]

const TRANSFERS = [[120, 'IT-45', 6], [90, 'DK-105', 5], [58, 'TR-MO20', 4], [30, 'LG-300', 2], [20, 'DK-105', 4]]
// Orders of the online shop, as /api/public/stock-holds records them.
const ORDERS = [[70, 'IT-45', 1], [41, 'TR-BL15', 2], [18, 'DK-105', 1], [6, 'TF-2400', 1]]

const CUSTOMERS = {
  fatima: ['Fatima Zahra Test', '0600000101', 'Hay Test, Casablanca'],
  fatima2: ['Fatima Test', '0600000102', null],
  youssef: ['Youssef Exemple', '0600000103', 'Quartier Exemple, Rabat'],
  khadija: ['Khadija Essai', '+212 6 00 00 01 04', null],
  hamid: ['Hamid Demo', '0600000105', 'Rue Demo, Salé'],
  nadia: ['Nadia Modele', '0600000106', null],
  omar: ['Omar Specimen', '0600000107', 'Avenue Specimen, Kénitra'],
  salma: ['Salma Fictif', '0600000108', null],
}

// first: days between the sale and the first due date. payments: [days after the sale, amount].
const CREDITS = [
  { ago: 140, who: 'khadija', items: [['IT-60', 1, 950]], down: 250, monthly: 175, first: 30, payments: [[30, 175], [61, 175], [90, 175], [121, 175]] },
  // Recorded before due dates existed: they stay estimated.
  { ago: 100, who: 'hamid', items: [['IT-45', 1, 900]], down: 300, monthly: 100, first: null, payments: [] },
  { ago: 100, who: 'fatima', items: [['LG-300', 1, 5200]], down: 1200, monthly: 500, first: 25, payments: [[25, 500], [57, 500]] },
  { ago: 65, who: 'youssef', items: [['WW70', 1, 3900], ['TF-2400', 1, 450]], down: 850, monthly: 500, first: 20, payments: [[20, 500], [51, 300]] },
  { ago: 45, who: 'nadia', items: [['SM-TV55', 1, 5400]], down: 1400, monthly: 1000, first: 30, payments: [[29, 1000]] },
  // Next installment due in three days.
  { ago: 27, who: 'omar', items: [['DK-200', 1, 2800]], down: 800, monthly: 400, first: 30, payments: [] },
  // Irregular dates and amounts.
  { ago: 15, who: 'salma', items: [['TO-12K', 1, 3700]], down: 700, monthly: 1000, plan: [[20, 1000], [45, 500], [90, 1500]], payments: [] },
  // A second open sale for the same customer: the assistant must ask which one is paid.
  { ago: 10, who: 'fatima', items: [['TR-MO20', 1, 850]], down: 0, monthly: 170, first: 30, payments: [] },
  { ago: 8, who: 'omar', items: [['BS-2000', 1, 1250]], down: 250, monthly: 250, first: 30, payments: [], reversed: [7, 'Vente saisie pour le mauvais client'] },
]

/** Pseudo-random but always the same, so that two staging databases look alike. */
function random(seed) {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  }
}

export function buildStagingData(adminId, now = new Date()) {
  const at = (daysAgo) => new Date(now.getTime() - daysAgo * DAY)
  const rows = { product: [], supplier: [], customer: [], purchaseInvoice: [], purchaseInvoiceItem: [], sale: [], saleItem: [], creditSale: [], creditSaleItem: [], payment: [], stockMovement: [] }
  const products = new Map()
  const move = (sku, type, location, quantity, date, reason, reference) => {
    const p = products.get(sku)
    const field = location === 'STORE' ? 'quantity' : 'warehouseQuantity'
    const previousQuantity = p[field]
    p[field] += type === 'OUT' ? -quantity : quantity
    if (type === 'TRANSFER') p[location === 'STORE' ? 'warehouseQuantity' : 'quantity'] -= quantity
    if (p.quantity < 0 || p.warehouseQuantity < 0) throw new Error(`Staging data: not enough ${sku}`)
    rows.stockMovement.push({ id: newId(), productId: p.id, quantity, type, location, reason, reference: reference ?? null, previousQuantity, newQuantity: p[field], date, userId: adminId, source: reference?.startsWith('staging-order') ? 'Electro Darna' : 'App' })
  }

  const events = []
  const on = (daysAgo, run) => events.push({ daysAgo, run: () => run(at(daysAgo)) })

  for (const [n, [name, sku, brand, store, warehouse, basePrice]] of PRODUCTS.entries()) {
    const p = { id: newId(), name, sku, brand, model: LABELS[sku] ?? null, barcode: LABELS[sku] ? ean13(n + 1) : null, basePrice, quantity: 0, warehouseQuantity: 0, createdAt: at(150) }
    products.set(sku, p)
    rows.product.push(p)
    on(150, (date) => {
      if (store) move(sku, 'IN', 'STORE', store, date, 'Stock initial')
      if (warehouse) move(sku, 'IN', 'WAREHOUSE', warehouse, date, 'Stock initial')
    })
  }

  for (const [daysAgo, supplierName, invoiceNumber, location, lines] of PURCHASES) {
    on(daysAgo, (date) => {
      const supplierId = contentId('supplier', plain(supplierName))
      if (!rows.supplier.some((s) => s.id === supplierId)) rows.supplier.push({ id: supplierId, name: supplierName, createdAt: date })
      const id = contentId('purchase-invoice', supplierId, plain(invoiceNumber).replace(/[^\p{L}\p{N}]/gu, ''))
      const totalHT = round(lines.reduce((s, [, q, price]) => s + q * price, 0))
      rows.purchaseInvoice.push({
        id, supplierId, invoiceNumber, invoiceDate: new Date(`${localDay(date)}T12:00:00Z`), totalHT, totalTVA: round(totalHT * 0.2), totalTTC: round(totalHT * 1.2),
        location, previewId: 'staging-data', userId: adminId, createdAt: date, costMethod: 'WEIGHTED_AVERAGE', costBasis: 'TTC', status: 'CONFIRMED', revision: 0,
      })
      for (const [sku, quantity, unitPrice] of lines) {
        const p = products.get(sku)
        const units = p.quantity + p.warehouseQuantity
        const unitCostTTC = round(unitPrice * 1.2)
        const newBasePrice = round((units * p.basePrice + quantity * unitCostTTC) / (units + quantity))
        rows.purchaseInvoiceItem.push({
          id: newId(), invoiceId: id, productId: p.id, productName: p.name, description: p.name, supplierReference: sku, quantity, unitPrice, tvaRate: 20,
          totalHT: round(quantity * unitPrice), totalTTC: round(quantity * unitPrice * 1.2), unitCostHT: unitPrice, unitCostTTC, previousBasePrice: p.basePrice, newBasePrice,
        })
        p.basePrice = newBasePrice
        move(sku, 'IN', location, quantity, date, `Facture d’achat ${invoiceNumber} — ${supplierName}`, `purchase:${id}`)
      }
    })
  }

  for (const [daysAgo, sku, quantity] of TRANSFERS) on(daysAgo, (date) => move(sku, 'TRANSFER', 'STORE', quantity, date, 'Réassort du magasin'))
  ORDERS.forEach(([daysAgo, sku, quantity], i) => on(daysAgo, (date) => move(sku, 'OUT', 'STORE', quantity, date, 'Commande vendeur ElectroDarna', `staging-order-${i + 1}`)))

  const customerIds = {}
  for (const [key, [fullName, phone, address]] of Object.entries(CUSTOMERS)) {
    customerIds[key] = newId()
    rows.customer.push({ id: customerIds[key], fullName, phone, address, createdAt: at(145) })
  }

  for (const c of CREDITS) {
    on(c.ago, (date) => {
      const id = newId()
      const items = c.items.map(([sku, quantity, price]) => {
        const p = products.get(sku)
        const unitCost = p.basePrice || null
        return { id: newId(), creditSaleId: id, productId: p.id, productName: p.name, quantity, price, total: quantity * price, unitCost, profit: unitCost && round((price - unitCost) * quantity) }
      })
      const totalPrice = items.reduce((s, i) => s + i.total, 0)
      const saleDay = localDay(date)
      const dueDates = c.down ? [{ dueDate: saleDay, amount: c.down, kind: 'DOWN_PAYMENT' }] : []
      if (c.plan) for (const [days, amount] of c.plan) dueDates.push({ dueDate: localDay(at(c.ago - days)), amount, kind: 'INSTALLMENT' })
      else if (c.first !== null) {
        const first = localDay(at(c.ago - c.first))
        for (let left = totalPrice - c.down, n = 0; left > 0; left -= c.monthly, n++) dueDates.push({ dueDate: addMonths(first, n), amount: Math.min(left, c.monthly), kind: 'INSTALLMENT' })
      }
      let amountPaid = 0
      const pay = (when, amount, kind, extra = {}) => {
        amountPaid += amount
        const payment = { id: newId(), creditSaleId: id, amount, remaining: totalPrice - amountPaid, date: when, userId: adminId, kind, reversesId: null, reason: null, ...extra }
        rows.payment.push(payment)
        return payment
      }
      const paid = c.down ? [pay(date, c.down, 'DOWN_PAYMENT')] : []
      for (const [days, amount] of c.payments) paid.push(pay(at(c.ago - days), amount, 'INSTALLMENT'))
      const sale = {
        id, customerId: customerIds[c.who], productName: items.map((i) => i.productName).join(', '), totalPrice, initialPayment: c.down, monthlyAmount: c.monthly,
        createdAt: date, userId: adminId, dueDates: c.first === null ? [] : dueDates, reversedAt: null, reversedById: null, reversalReason: null,
      }
      for (const i of items) move([...products.values()].find((p) => p.id === i.productId).sku, 'OUT', 'STORE', i.quantity, date, 'Credit sale', `credit:${id}`)
      if (c.reversed) {
        const [daysAgo, reason] = c.reversed
        for (const p of paid) pay(at(daysAgo), -p.amount, 'REVERSAL', { reversesId: p.id, reason })
        Object.assign(sale, { reversedAt: at(daysAgo), reversedById: adminId, reversalReason: reason })
        on(daysAgo, (when) => c.items.forEach(([sku, quantity]) => move(sku, 'IN', 'STORE', quantity, when, `Annulation vente à crédit : ${reason}`, `credit:${id}`)))
      }
      rows.creditSale.push({ ...sale, amountPaid, status: amountPaid <= 0 ? 'UNPAID' : amountPaid >= totalPrice ? 'COMPLETED' : 'PARTIALLY_PAID' })
      rows.creditSaleItem.push(...items)
    })
  }

  // Counter sales, more and more frequent. They leave one unit for the events above.
  const next = random(42)
  for (let daysAgo = 118; daysAgo > 0.2; daysAgo -= 0.6 + next() * 2.2) {
    on(daysAgo, (date) => {
      const [, sku, , , , , usual] = PRODUCTS[Math.floor(next() * PRODUCTS.length)]
      const p = products.get(sku)
      if (p.quantity < 3) return
      const quantity = usual < 500 && next() > 0.6 ? 2 : 1
      const price = Math.round((usual * (0.95 + next() * 0.08)) / 10) * 10
      const total = price * quantity
      const profit = round((price - p.basePrice) * quantity)
      const id = newId()
      rows.sale.push({ id, total, profit, createdAt: date, userId: adminId })
      rows.saleItem.push({ id: newId(), saleId: id, productId: p.id, quantity, price, total, profit })
      move(sku, 'OUT', 'STORE', quantity, date, 'Sale')
    })
  }

  // An event may add a later one (the reversal of a credit sale).
  while (events.length) {
    events.sort((a, b) => b.daysAgo - a.daysAgo)
    events.shift().run()
  }
  return rows
}

/** Fills an empty database. The caller has checked that it is a staging one. */
export async function fillStaging(db, adminId, now) {
  const rows = buildStagingData(adminId, now)
  for (const [model, data] of Object.entries(rows)) await db[model].createMany({ data })
  return Object.fromEntries(Object.entries(rows).map(([model, data]) => [model, data.length]))
}
