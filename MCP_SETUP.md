# MCP server: setup, deployment and rollback

The MCP server lets ChatGPT, Claude and compatible assistants use the live stock system. It is part of this Next.js app: same database, same users, same stock rules. There is no separate service to host.

- Endpoint: `https://<your-domain>/api/mcp` (Streamable HTTP). The exact address is shown, with a copy button, in **Intégrations IA**.
- Sign-in: OAuth 2.1 with the app's own accounts.
- Off by default. Until an admin enables it, the endpoint answers 503.

Related: [STAGING.md](STAGING.md) to try it safely, [CHATGPT_CONNECTION.md](CHATGPT_CONNECTION.md) to connect an assistant, [SECURITY.md](SECURITY.md) for the protections and their limits.

## Requirements

- A public HTTPS address.
- MongoDB running as a replica set (MongoDB Atlas always is). Stock changes use transactions.
- Cloudinary, only to keep original invoice files.
- No additional paid service.

## Environment variables

See [.env.example](.env.example). An installation that already works needs no new variable, provided `NEXTAUTH_URL` is the real public address. Set `MCP_PUBLIC_URL` only if assistants must use a different one.

## Run locally

```bash
corepack yarn install
cp .env.example .env    # use a development database, never production
corepack yarn dev
```

## Test

```bash
corepack yarn test
npx tsc --noEmit
corepack yarn lint
```

The tests start a throwaway in-memory MongoDB, ignore `DATABASE_URL` and refuse any non-local database. The first run downloads MongoDB once.

To inspect a running server, with a token obtained by signing in through OAuth:

```bash
npx @modelcontextprotocol/inspector --cli https://<your-domain>/api/mcp --transport http \
  --header "Authorization: Bearer <token>" --method tools/list
```

## Deploy

Try everything on staging first: [STAGING.md](STAGING.md).

1. **In the current app, before deploying, change the password of every account created with an older `prisma/seed.ts`** (*Utilisateurs* → edit). The new version refuses those passwords, so an admin who still has one could no longer sign in. If that happens, reset it from a trusted computer:
   ```bash
   DATABASE_URL="<production>" SEED_ADMIN_EMAIL="<email>" SEED_ADMIN_PASSWORD="<new password>" \
     npx --yes tsx prisma/seed.ts --reset-password
   ```
2. Replace `NEXTAUTH_SECRET` in the hosting settings. This signs everyone out, including anyone who used an old password.
3. Back up the database (Atlas: *Backup*, or `mongodump`).
4. Check that `NEXTAUTH_URL` in production is the public address.
5. Deploy the code as usual. Existing data needs no migration: new collections and optional fields appear when first used.
6. Create the new indexes. They only make lookups faster, so this can wait:
   ```bash
   DATABASE_URL="<production>" npx prisma db push --skip-generate
   ```
   Read what it announces first. It should only list new collections and indexes. Stop if it mentions dropping anything.
7. Sign in as an admin and open **Intégrations IA**:
   1. *Vue d'ensemble*: check the purchase price rules (below), then **Activer**.
   2. **Tester la connexion**: every line should be OK.
   3. *Autorisations*: choose who may connect an assistant and what they may do.

If a firewall or bot protection sits in front of the app, it must let `/api/mcp`, `/api/oauth/*` and `/.well-known/oauth-*` through.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| Exiger une approbation ici | On | No change to stock, invoices or credits can be confirmed until an admin approves it in the dashboard. A request waits 24 hours, or 30 minutes when this is off. |
| Mise à jour du prix d'achat | Coût moyen pondéré (CUMP) | (value in stock + amount paid) ÷ all units. Alternatives: last invoice price, or never change it. |
| Prix d'achat enregistré | TTC | Whether purchase prices include TVA. See below. |
| Alerte si le prix varie | 20 % | Above this, the user must accept the difference explicitly. |

**TVA.** Whatever the invoice prints, HT and TTC unit costs are both computed and kept. The setting decides which one goes into the product's purchase price. Keep TTC if your current purchase prices include TVA: selling prices are recorded as received, so profit then compares like with like. The choice is locked once an invoice is recorded, because an average cannot mix both.

Average costs use the stock at the moment of confirmation. Free units lower the average. Delivery and other charges are recorded on the invoice but not added to unit costs. Selling prices never change.

## Reversing an invoice

From the assistant, or *Intégrations IA* → *Factures d'achat* → **Annuler la facture**. The units leave the stock, the purchase price is corrected, and the invoice stays visible as reversed with its reason. The corrected invoice can then be recorded with the same number.

| Situation | Purchase price after the reversal |
|---|---|
| Nothing else changed it | The price before the invoice |
| Later invoices were averaged with it | The average without this invoice |
| It was typed by hand since | Left as it is, with a warning |

A reversal is refused when the units are no longer where they were received. Profit already recorded on past sales does not change.

## Credit sales

The assistant and the *Paiements* page share the same rules (`lib/credit-service.ts`). A credit sale takes its units from the stores once, and stores the purchase cost of that day on each line.

- **Due dates** are stored with each sale: a first date, then one amount each month, or any list of dates. They can be changed for what is still unpaid, in *Paiements* or by the assistant. Payments cover the earliest dates first.
- **Older sales** have no stored dates. Theirs are estimated from the monthly amount and marked as such, until someone records the real ones.
- **Gross profit** counts on the day of the sale, on the full price, even if it is not paid yet. Sales recorded before this version have no cost, so their profit stays unknown.
- **Corrections** never delete anything. A wrong payment gets an opposite entry, then the right one. Reversing a sale returns the goods to the stores and cancels its payments.
- **Duplicates:** the same products for the same customer, or the same amount on the same sale, within 24 hours must be accepted explicitly.
- **New customers** can be created by the assistant with the separate permission *Créer des clients*. A phone that already exists is refused, however it is written. A similar name must be accepted explicitly.

## External stock synchronization

If `STOCK_API_URL` is set, the external total normally replaces the local one. Products changed by a purchase invoice, an inventory or a manual correction are now left alone until both totals agree. The *Produits* page lists them, and an admin can accept the external total. Record these changes in the external system too. Movements made before this version are not covered.

## Roll back

- **Stop assistants at once:** *Intégrations IA* → **Désactiver**. The rest of the app is unaffected.
- **Disconnect one application:** *Applications connectées* → **Révoquer**.
- **Return to the previous version:** redeploy it (on Vercel: *Deployments* → previous one → *Promote*). The old code ignores the new collections and fields, so nothing has to be removed from the database.
- **Reversed credit sales** are the one exception: the previous version does not know they are reversed and would show their full price as unpaid.

## Tools (63)

Every tool that changes data needs a draft first, then a separate confirmation.

| Tool | Permission | Effect |
|---|---|---|
| `search_products` | `products:read` | Reads |
| `identify_product` | `products:read` | Reads |
| `get_product_details` | `products:read` | Reads |
| `get_product_price` | `prices:read` | Reads |
| `get_product_stock` | `stock:read` | Reads |
| `get_product_history` | `products:read` | Reads |
| `compare_products` | `products:read` | Reads |
| `preview_product` | `products:write` | Prepares or cancels a draft |
| `confirm_product` | `products:write` | **Changes data** |
| `preview_product_edit` | `products:write` | Prepares or cancels a draft |
| `confirm_product_edit` | `products:write` | **Changes data** |
| `cancel_product_preview` | `products:write` | Prepares or cancels a draft |
| `preview_purchase_invoice` | `purchases:write` | Prepares or cancels a draft |
| `confirm_purchase_invoice` | `purchases:write` | **Changes data** |
| `cancel_invoice_preview` | `purchases:write` | Prepares or cancels a draft |
| `preview_invoice_reversal` | `purchases:write` | Prepares or cancels a draft |
| `confirm_invoice_reversal` | `purchases:write` | **Changes data** |
| `get_purchase_invoice` | `purchases:read` | Reads |
| `list_purchase_invoices` | `purchases:read` | Reads |
| `get_low_stock_products` | `stock:read` | Reads |
| `get_out_of_stock_products` | `stock:read` | Reads |
| `get_stock_value` | `stock:read`, `costs:read` | Reads |
| `get_stock_movements` | `stock:read` | Reads |
| `get_dead_stock` | `stock:read` | Reads |
| `get_best_selling_products` | `stock:read`, `reports:read` | Reads |
| `get_slow_moving_products` | `stock:read` | Reads |
| `get_inventory_summary` | `stock:read` | Reads |
| `get_warehouse_stock` | `stock:read` | Reads |
| `get_restock_recommendations` | `stock:read`, `reports:read` | Reads |
| `preview_inventory` | `stock:write` | Prepares or cancels a draft |
| `confirm_inventory` | `stock:write` | **Changes data** |
| `get_pending_inventories` | `stock:read` | Reads |
| `preview_warehouse_transfer` | `stock:write` | Prepares or cancels a draft |
| `confirm_warehouse_transfer` | `stock:write` | **Changes data** |
| `cancel_stock_preview` | `stock:write` | Prepares or cancels a draft |
| `search_customers` | `credits:read` | Reads |
| `get_customer_credit` | `credits:read` | Reads |
| `list_credit_sales` | `credits:read` | Reads |
| `get_credit_sale` | `credits:read` | Reads |
| `preview_credit_sale` | `credits:write` | Prepares or cancels a draft |
| `confirm_credit_sale` | `credits:write` | **Changes data** |
| `preview_credit_payment` | `credits:write` | Prepares or cancels a draft |
| `confirm_credit_payment` | `credits:write` | **Changes data** |
| `preview_credit_correction` | `credits:write` | Prepares or cancels a draft |
| `confirm_credit_correction` | `credits:write` | **Changes data** |
| `preview_credit_schedule` | `credits:write` | Prepares or cancels a draft |
| `confirm_credit_schedule` | `credits:write` | **Changes data** |
| `cancel_credit_preview` | `credits:write` | Prepares or cancels a draft |
| `preview_customer` | `credits:read`, `customers:write` | Prepares or cancels a draft |
| `confirm_customer` | `credits:read`, `customers:write` | **Changes data** |
| `cancel_customer_preview` | `customers:write` | Prepares or cancels a draft |
| `search_suppliers` | `suppliers:read` | Reads |
| `get_supplier_details` | `suppliers:read` | Reads |
| `get_supplier_purchase_history` | `suppliers:read`, `costs:read` | Reads |
| `compare_supplier_prices` | `suppliers:read`, `costs:read` | Reads |
| `get_daily_sales` | `reports:read` | Reads |
| `get_weekly_sales` | `reports:read` | Reads |
| `get_monthly_sales` | `reports:read` | Reads |
| `get_profit_report` | `financial:read` | Reads |
| `get_product_profitability` | `financial:read`, `costs:read` | Reads |
| `get_purchase_report` | `purchases:read` | Reads |
| `get_business_summary` | `reports:read`, `stock:read` | Reads |
| `get_profile` | any | Reads |

## Where the code is

| Path | Content |
|---|---|
| `app/api/mcp`, `lib/mcp/server.ts`, `lib/mcp/tools/` | Endpoint and tools |
| `lib/mcp/purchases.ts`, `lib/mcp/stock-operations.ts`, `lib/mcp/previews.ts` | Drafts and confirmations |
| `lib/mcp/inventory.ts`, `lib/mcp/identify.ts`, `lib/product-codes.ts` | Inventories, labels, models and barcodes |
| `lib/mcp/product-editor.ts` | New products and edits |
| `lib/mcp/reversals.ts` | Invoice reversals |
| `lib/credit-service.ts`, `lib/mcp/credits.ts`, `lib/mcp/customers.ts` | Credit sales, due dates, payments, customers |
| `lib/stock-service.ts` | Stock changes, shared with the app's pages |
| `lib/stock-sync.ts` | External synchronization |
| `lib/login.ts`, `lib/passwords.ts` | Sign-in limits and password rules |
| `lib/mcp/oauth.ts`, `app/api/oauth`, `app/oauth`, `app/.well-known` | Sign-in and tokens |
| `app/api/integrations/ai`, `components/ai-integrations-manager.tsx` | Dashboard |
| `lib/mcp/search.ts` | French, Arabic, Darija and Arabizi search |
