import { z } from 'zod'
import { ACTIVE_CREDIT } from '@/lib/credit-service'
import {
  OVERDUE_RULE, confirmCorrection, confirmCreditSale, confirmPayment, confirmSchedule, findCustomers, getSale, loadCreditSales, previewCorrection, previewCreditSale, previewPayment, previewSchedule,
  resolveCustomer, saleView, scheduleOf, type FullSale,
} from '@/lib/mcp/credits'
import { confirmCustomer, previewCustomer } from '@/lib/mcp/customers'
import { CURRENCY, money, paginate } from '@/lib/mcp/format'
import { cancelPreview } from '@/lib/mcp/previews'
import { dateArg, defineTool, pageArgs, productArgs, type ToolContext } from '@/lib/mcp/tool'

const customerArg = z.string().trim().min(1).max(150).describe('customerId, full name or phone.')
const previewIdArg = z.object({ previewId: z.string().min(1).max(100) })
const confirmArg = previewIdArg.extend({ acknowledgeWarnings: z.boolean().default(false).describe('True only if the user accepted the warnings that have requiresAcknowledgement.') })
const price = z.number().finite().positive().max(10_000_000)
const plan = {
  firstDueDate: dateArg.optional().describe('Date of the first installment, YYYY-MM-DD; the next ones follow each month. Ask when the customer will pay.'),
  installments: z.array(z.object({ dueDate: dateArg, amount: price })).min(1).max(120).optional().describe('Only for irregular dates or amounts, instead of monthlyAmount and firstDueDate. Must add up to what is left to pay.'),
}
const seesProfit = ({ can }: ToolContext) => can('costs:read') && can('financial:read')

function totals(sales: FullSale[]) {
  const schedules = sales.map(scheduleOf)
  return {
    creditSales: sales.length,
    totalPrice: money(sales.reduce((s, x) => s + x.totalPrice, 0)),
    amountPaid: money(sales.reduce((s, x) => s + x.amountPaid, 0)),
    balance: money(schedules.reduce((s, x) => s + x.remaining, 0)),
    overdueAmount: money(schedules.reduce((s, x) => s + (x.overdueAmount ?? 0), 0)),
  }
}

export const creditTools = [
  defineTool({
    name: 'search_customers',
    title: 'Chercher des clients',
    description: 'Find credit customers by name or phone, with what each one still owes. Without a query, list them all.',
    input: z.object({ query: z.string().trim().max(150).default(''), ...pageArgs }),
    scopes: ['credits:read'],
    run: async ({ query, page, pageSize }) => {
      const { items, pagination } = paginate(await findCustomers(query), page, pageSize)
      const sales = await loadCreditSales({ ...ACTIVE_CREDIT, customerId: { in: items.map((c) => c.id) } })
      return {
        customers: items.map((c) => ({ customerId: c.id, name: c.fullName, phone: c.phone, ...totals(sales.filter((s) => s.customerId === c.id)) })),
        currency: CURRENCY, overdueRule: OVERDUE_RULE, pagination,
      }
    },
  }),

  defineTool({
    name: 'get_customer_credit',
    title: 'Crédit d’un client',
    description: 'What one customer owes ("شحال باقي عند هاد الكليان؟"): balance, overdue amount, every credit sale with its products and payment history.',
    input: z.object({ customer: customerArg, includeReversed: z.boolean().default(false), ...pageArgs }),
    scopes: ['credits:read'],
    run: async ({ customer, includeReversed, page, pageSize }, ctx) => {
      const c = await resolveCustomer(customer)
      const all = await loadCreditSales({ customerId: c.id })
      const active = all.filter((s) => !s.reversedAt)
      const { items, pagination } = paginate(includeReversed ? all : active, page, pageSize)
      return {
        customerId: c.id, name: c.fullName, phone: c.phone, ...totals(active),
        sales: items.map((s) => saleView(s, { profit: seesProfit(ctx), detail: true })),
        currency: CURRENCY, overdueRule: OVERDUE_RULE, pagination,
      }
    },
  }),

  defineTool({
    name: 'list_credit_sales',
    title: 'Ventes à crédit',
    description: 'Credit sales: OPEN = not fully paid, OVERDUE = a due date has passed ("شكون اللي معطل فالخلاص؟"), PAID, REVERSED or ALL. Overdue ones are sorted by days late, the others newest first.',
    input: z.object({ status: z.enum(['OPEN', 'OVERDUE', 'PAID', 'REVERSED', 'ALL']).default('OPEN'), customer: customerArg.optional(), ...pageArgs }),
    scopes: ['credits:read'],
    run: async (a, ctx) => {
      const c = a.customer ? await resolveCustomer(a.customer) : null
      const all = await loadCreditSales(c ? { customerId: c.id } : {})
      const keep = {
        ALL: () => true,
        REVERSED: (s: FullSale) => s.reversedAt !== null,
        OPEN: (s: FullSale) => !s.reversedAt && scheduleOf(s).remaining > 0,
        PAID: (s: FullSale) => !s.reversedAt && scheduleOf(s).remaining <= 0,
        OVERDUE: (s: FullSale) => !s.reversedAt && (scheduleOf(s).overdueAmount ?? 0) > 0,
      }[a.status]
      const list = all.filter(keep)
      if (a.status === 'OVERDUE') list.sort((x, y) => scheduleOf(y).daysLate! - scheduleOf(x).daysLate!)
      const { items, pagination } = paginate(list, a.page, a.pageSize)
      return {
        status: a.status, totals: totals(list.filter((s) => !s.reversedAt)), sales: items.map((s) => saleView(s, { profit: seesProfit(ctx), detail: false })),
        currency: CURRENCY, overdueRule: OVERDUE_RULE, pagination,
      }
    },
  }),

  defineTool({
    name: 'get_credit_sale',
    title: 'Voir une vente à crédit',
    description: 'One credit sale with its products, balance, schedule and all payments, including corrections.',
    input: z.object({ creditSaleId: z.string() }),
    scopes: ['credits:read'],
    run: async ({ creditSaleId }, ctx) => ({ ...saleView(await getSale(creditSaleId), { profit: seesProfit(ctx), detail: true }), overdueRule: OVERDUE_RULE }),
  }),

  defineTool({
    name: 'preview_credit_sale',
    title: 'Préparer une vente à crédit',
    description:
      'Step 1 of a credit sale ("بعت ليه بالكريدي") to an existing customer (create a new one first with preview_customer). Give the price agreed with the customer, never one you chose. Units leave from the stores. Shows the total, balance, due dates and stock after the sale; nothing is recorded yet. If dueDatesProposed is true, ask the user to check the dates. Do not also adjust the stock: the sale does it.',
    input: z.object({
      customer: customerArg,
      items: z.array(z.object({ ...productArgs, quantity: z.number().int().positive().max(10_000), price: price.describe('Agreed selling price of one unit, in MAD.') })).min(1).max(30),
      downPayment: z.number().finite().min(0).describe('Paid now (avance, تسبيق), in MAD. 0 if nothing. Ask if unknown.'),
      monthlyAmount: price.optional().describe('Agreed monthly installment in MAD. Ask if unknown.'),
      ...plan,
    }),
    scopes: ['credits:write'],
    effect: 'draft',
    run: async (a, { principal }) => previewCreditSale(a, principal),
  }),

  defineTool({
    name: 'confirm_credit_sale',
    title: 'Enregistrer la vente à crédit',
    description: 'Step 2: records a previewed credit sale with its down payment, takes the units out of the stores and stores their purchase cost. Only after the user explicitly said yes. Safe to repeat.',
    input: confirmArg,
    scopes: ['credits:write'],
    effect: 'commit',
    run: async ({ previewId, acknowledgeWarnings }, { principal }) => {
      const { result, alreadyProcessed } = await confirmCreditSale(previewId, acknowledgeWarnings, principal)
      return { ...(result as object), alreadyProcessed }
    },
  }),

  defineTool({
    name: 'preview_credit_payment',
    title: 'Préparer un paiement de crédit',
    description: 'Step 1 of recording an installment received ("خلّص الطرف ديالو"). With a customer who has one unpaid sale, creditSaleId is not needed. The down payment belongs to preview_credit_sale. Nothing is recorded yet.',
    input: z.object({ creditSaleId: z.string().optional(), customer: customerArg.optional(), amount: price.describe('Amount received, in MAD.') }),
    scopes: ['credits:write'],
    effect: 'draft',
    run: async (a, { principal }) => previewPayment(a, principal),
  }),

  defineTool({
    name: 'confirm_credit_payment',
    title: 'Enregistrer le paiement',
    description: 'Step 2: records a previewed payment. Only after the user explicitly said yes. Safe to repeat.',
    input: confirmArg,
    scopes: ['credits:write'],
    effect: 'commit',
    run: async ({ previewId, acknowledgeWarnings }, { principal }) => {
      const { result, alreadyProcessed } = await confirmPayment(previewId, acknowledgeWarnings, principal)
      return { ...(result as object), alreadyProcessed }
    },
  }),

  defineTool({
    name: 'preview_credit_correction',
    title: 'Préparer une correction de crédit',
    description:
      'Step 1 of fixing a mistake. REVERSE_SALE undoes a whole credit sale (goods return to the stores, payments are cancelled); to change products or prices, reverse then create the right sale. REVERSE_PAYMENT cancels a payment never received. CORRECT_PAYMENT replaces its amount. Nothing is deleted: the original and the correction stay in the history.',
    input: z.object({
      action: z.enum(['REVERSE_SALE', 'REVERSE_PAYMENT', 'CORRECT_PAYMENT']),
      creditSaleId: z.string().optional().describe('For REVERSE_SALE.'),
      paymentId: z.string().optional().describe('For payments, from get_credit_sale.'),
      newAmount: price.optional().describe('For CORRECT_PAYMENT: the amount really received.'),
      reason: z.string().trim().min(3).max(200).describe('Why, in the user’s words. Ask if not given.'),
    }),
    scopes: ['credits:write'],
    effect: 'draft',
    run: async (a, { principal }) => previewCorrection(a, principal),
  }),

  defineTool({
    name: 'confirm_credit_correction',
    title: 'Appliquer la correction de crédit',
    description: 'Step 2: applies a previewed correction. Only after the user explicitly said yes.',
    input: previewIdArg,
    scopes: ['credits:write'],
    effect: 'commit',
    run: async ({ previewId }, { principal }) => {
      const { result, alreadyProcessed } = await confirmCorrection(previewId, principal)
      return { ...(result as object), alreadyProcessed }
    },
  }),

  defineTool({
    name: 'preview_credit_schedule',
    title: 'Préparer un changement d’échéances',
    description: 'Step 1 of changing the due dates of what is still unpaid ("غادي يخلص حتى ل 5 فالشهر"), or of recording real dates on an older sale whose dates are ESTIMATED. The price and payments do not change. Nothing is recorded yet.',
    input: z.object({ creditSaleId: z.string(), monthlyAmount: price.optional().describe('Only if it changes.'), ...plan, reason: z.string().trim().min(3).max(200).describe('Why, in the user’s words. Ask if not given.') }),
    scopes: ['credits:write'],
    effect: 'draft',
    run: async (a, { principal }) => previewSchedule(a, principal),
  }),

  defineTool({
    name: 'confirm_credit_schedule',
    title: 'Enregistrer les échéances',
    description: 'Step 2: records the previewed due dates. Only after the user explicitly said yes.',
    input: previewIdArg,
    scopes: ['credits:write'],
    effect: 'commit',
    run: async ({ previewId }, { principal }) => {
      const { result, alreadyProcessed } = await confirmSchedule(previewId, principal)
      return { ...(result as object), alreadyProcessed }
    },
  }),

  defineTool({
    name: 'cancel_credit_preview',
    title: 'Annuler une opération de crédit en attente',
    description: 'Cancel a credit sale, payment or correction preview that was not confirmed. Nothing is modified.',
    input: previewIdArg,
    scopes: ['credits:write'],
    effect: 'draft',
    run: async ({ previewId }, { principal }) => cancelPreview(previewId, ['CREDIT_SALE', 'CREDIT_PAYMENT', 'CREDIT_CORRECTION', 'CREDIT_SCHEDULE'], principal.user.id),
  }),

  defineTool({
    name: 'preview_customer',
    title: 'Préparer un nouveau client',
    description: 'Step 1 of creating a credit customer. Search first with search_customers. An existing phone is refused, and similar names are listed for the user to check. Never invent a phone or address. Nothing is created yet.',
    input: z.object({
      fullName: z.string().trim().min(3).max(150),
      phone: z.string().trim().min(9).max(30).describe('Required. Ask if unknown.'),
      address: z.string().trim().max(300).optional(),
      notes: z.string().trim().max(500).optional(),
    }),
    scopes: ['credits:read', 'customers:write'],
    effect: 'draft',
    run: async (a, { principal }) => previewCustomer(a, principal),
  }),

  defineTool({
    name: 'confirm_customer',
    title: 'Créer le client',
    description: 'Step 2: creates the previewed customer. Only after the user explicitly said yes. Safe to repeat.',
    input: confirmArg,
    scopes: ['credits:read', 'customers:write'],
    effect: 'commit',
    run: async ({ previewId, acknowledgeWarnings }, { principal }) => {
      const { result, alreadyProcessed } = await confirmCustomer(previewId, acknowledgeWarnings, principal)
      return { ...(result as object), alreadyProcessed }
    },
  }),

  defineTool({
    name: 'cancel_customer_preview',
    title: 'Annuler la création d’un client',
    description: 'Cancel a customer preview that was not confirmed. Nothing is created.',
    input: previewIdArg,
    scopes: ['customers:write'],
    effect: 'draft',
    run: async ({ previewId }, { principal }) => cancelPreview(previewId, ['CUSTOMER'], principal.user.id),
  }),
]
