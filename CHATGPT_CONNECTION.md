# Connect ChatGPT or Claude to the stock

## Before you start

- The app is deployed on a public HTTPS address, and *Intégrations IA* → **Tester la connexion** shows only OK.
- An admin has authorized your account in *Intégrations IA* → *Autorisations*.
- Copy the address shown in *Vue d'ensemble*: `https://<your-domain>/api/mcp`.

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
| شنو خاصني نشري؟ | Restock suggestions based on recent sales |
| Chhal rbe7na had chhar? | Gross profit on recorded store sales |
| زيد ليا هاد الفاتورة فالستوك *(with a photo or PDF)* | A check of the invoice. Nothing changes yet |

## Add a purchase invoice

1. Send the photo or PDF and ask to add it to the stock.
2. The assistant reads it and shows the products, current and future stock, and price changes. Stock has not changed yet.
3. If a product is unknown or uncertain, or the totals do not add up, it must ask you.
4. Compare the summary with the paper, then answer « oui » or « نعم ».
5. The stock is updated. The same invoice cannot be recorded twice.

A summary stays valid for 30 minutes. If the original file could not be attached, the assistant gives you a link to add it (4 MB maximum).

**Always check quantities and prices yourself.** The assistant reads the document and can misread a digit. The server checks the arithmetic, not the photo.

## Problems

| Message | What to do |
|---|---|
| Accès non autorisé | An admin must authorize your account in *Autorisations*. |
| The server cannot be reached, or 503 | Enable it in *Intégrations IA*, then run the connection test. |
| A permission is missing | An admin grants it, then you disconnect, reconnect and tick it. |
| `APPROVAL_REQUIRED` | An admin approves the request in *Approbations*, then you confirm again. |
| `RATE_LIMITED` | Wait a minute. |
| It worked, then stopped | The connection was revoked, or unused for 30 days. Reconnect. |
