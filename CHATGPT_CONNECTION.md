# Connect ChatGPT or Claude to the stock

## Before you start

- The app is deployed on a public HTTPS address, and *Intégrations IA* → **Tester la connexion** shows only OK.
- An admin has authorized your account in *Intégrations IA* → *Autorisations*.
- Copy the address shown in *Vue d'ensemble*. After deployment to production it should be:

  ```
  https://stock-alpha-tan.vercel.app/api/mcp
  ```

  For staging, use the address of the staging project instead (see [STAGING.md](STAGING.md)).

  If you use your own domain, set it as `NEXTAUTH_URL`; the address becomes `https://<your-domain>/api/mcp`.

## ChatGPT

Custom MCP servers depend on your ChatGPT plan and, in a workspace, on the administrator's policy. If **Add custom MCP server** is missing, check those first.

1. In ChatGPT on the web, open <https://chatgpt.com/plugins>.
2. Select the plus button, then **Add custom MCP server**.
3. Name: `Electro Darna Stock`. Description: `Stock, prix, factures d'achat et ventes`.
4. Under **Connection**, choose **Server URL** and paste the address.
5. For authentication, choose **OAuth**. No client ID or secret is needed.
6. Read the warning, select **I understand and want to continue**, then **Create as a plugin**.
7. Sign in with your stock account. On the page « ChatGPT demande l'accès au stock », tick what ChatGPT may do and select **Autoriser**. Permissions that show sensitive figures or change data are never ticked in advance.
8. Install the plugin, start a new conversation, type `@` and select it.

If the app is updated with new tools, open the plugin's settings and select **Refresh**.

## Claude

1. In Claude's settings, open the connectors page and add a custom connector.
2. Paste the same address and connect.
3. Sign in, tick the permissions and select **Autoriser**.

In Claude Code:

```bash
claude mcp add --transport http electro-darna https://<your-domain>/api/mcp
```

Then run `/mcp` and sign in.

## Try it

| Ask | Result |
|---|---|
| شحال كاين فالستوك من Itimat 45L؟ | Stock in the stores and in the warehouse |
| Quels sont les produits en rupture ? | Products with no stock |
| بقات وحدة فالمخزن *(with a photo of the label)* | An inventory to check and approve |
| شنو خاصني نشري؟ | Restock suggestions based on recent sales |
| Chhal rbe7na had chhar? | Gross profit on store sales and on credit sales |
| شحال باقي عند Fatima؟ | What a customer still owes, with the payment history |
| شكون اللي معطل فالخلاص؟ | Credits that are late |
| Fatima a payé 200 DH | A payment to check and approve |
| زيد ليا هاد الفاتورة فالستوك *(with a photo or PDF)* | A check of the invoice. Nothing changes yet |

## Physical inventory, by photo or text

Send photos of the labels, or type the model, with what you counted. Say the place: المحل or الحانوت for the stores (*Magasins*), المخزن or الديبو for the warehouse (*Entrepôt*).

| You say | Result |
|---|---|
| بقات وحدة فالمخزن | Entrepôt = 1. Magasins does not change |
| كاينين 3 فالمحل و 2 فالمخزن | Magasins = 3 and Entrepôt = 2, in one request |
| زيد 2 فالمحل / نقص وحدة من المخزن | Adds to, or removes from, the current stock |
| بقات وحدة *(no place)* | It must ask where |

1. Send as many products as you like, in one message or several. They stay in one inventory.
2. If a label is unclear or several products match, it asks you to choose. It never picks one itself.
3. Check each line: previous quantity → new quantity. Say what to correct.
4. Open the link it gives and select **Approuver**, then answer « oui, confirme » or « نعم ».

Photograph the label with the model number: a photo of the front of an appliance is rarely enough. Once you have confirmed a product, the assistant can save its model and barcode, so that the next photo finds it directly.

If something was sold or ordered after an exact count, that inventory is refused and the products to check again are listed. *Stock* shows each change with both quantities, the person and « via ChatGPT ».

For sales use a credit sale or the *Ventes* page, not an inventory.

## Create or edit a product

Needs the permission *Créer et modifier des produits*. If ChatGPT was connected before this permission existed: an admin ticks it in *Autorisations*, then you refresh the plugin, disconnect, reconnect and tick it.

| You say | Result |
|---|---|
| زيد هاد المنتج، شريتو ب 3200، كاينين 2 فالمحل *(with a photo of the label)* | A new product with its purchase price and first stock, to approve |
| Change le nom de IT-45 en « Itimat Four 45L noir » | Old name → new name, to approve |
| بدل ثمن الشراء ديال DK-105 ل 1450 | Old price → new price, to approve |

- Reference, model and barcode must be free. If a similar product exists, it asks whether it is the same one.
- Without a reference, the model on the label is used.
- The price is what the shop pays. The app stores no selling price.
- Changing a reference (SKU) breaks the link with ElectroDarna orders until it is changed there too.
- Quantities of an existing product are changed with an inventory. A product cannot be deleted, and its picture is added in *Produits*.

## Add a purchase invoice

1. Send the photo or PDF and ask to add it to the stock.
2. The assistant reads it and shows the products, current and future stock, and price changes. Stock has not changed yet.
3. If a product is unknown or uncertain, or the totals do not add up, it must ask you.
4. Compare the summary with the paper.
5. Open *Intégrations IA* → *Approbations* in the app and select **Approuver**.
6. Return to the conversation and answer « oui, confirme » or « نعم ». The stock is updated. The same invoice cannot be recorded twice.

A request waits 24 hours for its approval. If the original file could not be attached, the assistant gives you a link to add it (4 MB maximum).

## Customers, credit sales and payments

The same steps apply: ask, check the summary, approve in the app, confirm. Give the customer's name or phone, the products, the agreed price, the down payment and the monthly amount. Say when the first installment is due; otherwise one month later is proposed. For a new customer, give the full name and phone: the customer is created first, with its own approval.

The sale takes the units out of the stock itself. Do not ask for a stock adjustment as well.

For a mistake, say what is wrong. The assistant prepares a correction or a reversal, which follows the same steps and stays in the history.

**Always check quantities and prices yourself.** The assistant reads the document and can misread a digit. The server checks the arithmetic, not the photo.

## Problems

| Message | What to do |
|---|---|
| Accès non autorisé | An admin must authorize your account in *Autorisations*. |
| The server cannot be reached, or 503 | Enable it in *Intégrations IA*, then run the connection test. |
| A permission is missing | An admin grants it, then you disconnect, reconnect and tick it. |
| `APPROVAL_REQUIRED` | An admin approves the request in *Approbations*, then you confirm again. |
| `STALE_PREVIEW` | The stock changed since the count. Check the listed products again. |
| `RATE_LIMITED` | Wait a minute. |
| It worked, then stopped | The connection was revoked, or unused for 30 days. Reconnect. |
