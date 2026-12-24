# MCP server: setup, deployment and rollback

The MCP server lets ChatGPT, Claude and compatible assistants use the live stock system. It is part of this Next.js app: same database, same users, same stock rules. There is no separate service to host.

- Endpoint: `https://<your-domain>/api/mcp` (Streamable HTTP). The exact address is shown, with a copy button, in **Intégrations IA**.
- Sign-in: OAuth 2.1 with the app's own accounts.
- Off by default. Until an admin enables it, the endpoint answers 503.

Related: [CHATGPT_CONNECTION.md](CHATGPT_CONNECTION.md) to connect an assistant, [SECURITY.md](SECURITY.md) for the protections and their limits.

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

1. Change the password of every account created with an older `prisma/seed.ts` (see [SECURITY.md](SECURITY.md)).
2. Back up the database (Atlas: *Backup*, or `mongodump`).
3. Check `NEXTAUTH_URL` in production.
4. Deploy the code as usual. Existing data needs no migration: new collections and two optional fields on stock movements appear when first used.
5. Create the new indexes. They only make lookups faster, so this can wait:
   ```bash
   DATABASE_URL="<production>" npx prisma db push --skip-generate
   ```
   Read what it announces first. It should only list new collections and indexes. Stop if it mentions dropping anything.
6. Sign in as an admin and open **Intégrations IA**:
   1. *Vue d'ensemble*: choose the purchase price rules (below), then **Activer**.
   2. **Tester la connexion**: every line should be OK.
   3. *Autorisations*: choose who may connect an assistant and what they may do.

If a firewall or bot protection sits in front of the app, it must let `/api/mcp`, `/api/oauth/*` and `/.well-known/oauth-*` through.

## Purchase invoice rules

| Setting | Default | Meaning |
|---|---|---|
| Mise à jour du prix d'achat | Dernier prix facturé | Confirming an invoice sets the product's purchase price to the invoice price. Alternatives: weighted average with the current stock, or never change it. |
| Prix d'achat enregistré | TTC | Whether the stored purchase price includes TVA. |
| Alerte si le prix varie | 20 % | Above this, the user must accept the change explicitly. |
| Exiger une approbation ici | Off | When on, no stock change can be confirmed until an admin approves it in the dashboard. |

Delivery and other charges are recorded on the invoice but not spread over unit costs. Free units do not change the purchase price. Selling prices never change.

## Roll back

- **Stop assistants at once:** *Intégrations IA* → **Désactiver**. The rest of the app is unaffected.
- **Disconnect one application:** *Applications connectées* → **Révoquer**.
- **Return to the previous version:** redeploy it (on Vercel: *Deployments* → previous one → *Promote*). The old code ignores the new collections and fields, so nothing has to be removed from the database.
- **Undo a wrong invoice:** there is no automatic reversal. Correct the quantity with a stock adjustment and the purchase price on the product page. The previous price and quantities are in *Journal* → *Détails*.

## Tools (38)

Every tool that changes data needs a draft first, then a separate confirmation.

| Tool | Permission | Effect |
|---|---|---|
| `search_products` | `products:read` | Reads |
| `get_product_details` | `products:read` | Reads |
| `get_product_price` | `prices:read` | Reads |
| `get_product_stock` | `stock:read` | Reads |
| `get_product_history` | `products:read` | Reads |
| `compare_products` | `products:read` | Reads |
| `preview_purchase_invoice` | `purchases:write` | Prepares or cancels a draft |
| `confirm_purchase_invoice` | `purchases:write` | **Changes data** |
| `cancel_invoice_preview` | `purchases:write` | Prepares or cancels a draft |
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
| `preview_stock_adjustment` | `stock:write` | Prepares or cancels a draft |
| `confirm_stock_adjustment` | `stock:write` | **Changes data** |
| `preview_warehouse_transfer` | `stock:write` | Prepares or cancels a draft |
| `confirm_warehouse_transfer` | `stock:write` | **Changes data** |
| `cancel_stock_preview` | `stock:write` | Prepares or cancels a draft |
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
| `lib/stock-service.ts` | Stock changes, shared with the *Stock* page |
| `lib/mcp/oauth.ts`, `app/api/oauth`, `app/oauth`, `app/.well-known` | Sign-in and tokens |
| `app/api/integrations/ai`, `components/ai-integrations-manager.tsx` | Dashboard |
| `lib/mcp/search.ts` | French, Arabic, Darija and Arabizi search |
