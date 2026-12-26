# Security of the AI integration

The server decides what is allowed. Nothing relies on the assistant following instructions.

## Access

- The integration is off until an admin enables it.
- Each person signs in with their own account and must be authorized by an admin.
- An assistant can do only what **both** the admin granted and the person ticked. This is read from the database on every call, so removing a permission, deactivating a user or disabling the server takes effect immediately.
- New authorizations start with products, observed selling prices and stock, read only. Costs, invoices, suppliers, sales, profit and customer credit are separate permissions. Changing stock, invoices and credits, and creating customers, are four more. Only admins can be allowed to change data.
- Dashboard routes check in the database that the account is still an active admin.

## Sign-in to the app

- 10 attempts per account and address, and 50 per address, every 15 minutes; 200 per account every hour. Attempts are counted before the password is checked.
- New passwords need at least 10 characters. Easily guessed ones are refused.
- Older versions of `prisma/seed.ts` contained passwords, which remain readable in the repository's history. They are refused at sign-in. Change them before deploying (see [MCP_SETUP.md](MCP_SETUP.md)).
- **Mot de passe oublié** creates a code that is never sent: it is read in the database, collection `PasswordReset`. Anyone who can read that collection can take over an account, so limit who has access to the database. A code works once, for 30 minutes. The page does not say whether an account exists.
- Changing a password disconnects that user's assistants.
- `/product` shows every product's purchase price, last selling price and stock without an account, on devices where the shop's six-digit code was typed. An admin creates and changes the code in Paramètres; until then the page is closed, and changing it closes the page on every device. 10 tries per address every 15 minutes, 200 in all every hour.
- `prisma/seed.ts` now takes the first admin's email and password from the environment.

## OAuth

- Authorization code with PKCE (S256). Codes work once, for 5 minutes. Replaying one revokes the connection.
- Access tokens last 1 hour. Refresh tokens last 30 days and are replaced at each use; reuse of an old one revokes the connection.
- Only SHA-256 hashes of tokens and codes are stored.
- Tokens are valid only for this server's address.
- Accepted applications: `chatgpt.com`, `claude.ai`, `claude.com`, and programs on the person's own computer, with a warning. Add others with `MCP_EXTRA_CLIENT_HOSTS`.
- The consent page cannot be framed, and its form is signed and tied to the user and the request.

## Changes to data

- `tests/staging.test.ts` tries every changing tool and checks that nothing moves without an approval. A new tool that is not covered fails the tests. Approval needs an admin's session in the app; the assistant's token cannot give it.
- Every change is a draft, then an admin's approval in the dashboard, then a confirmation. Drafts belong to one user, expire and are hashed, so an altered draft is refused.
- Stock, cost, invoice, credit, payment and log entry are written in one transaction: all or nothing.
- A draft is applied once, even if confirmed several times simultaneously. The same supplier and invoice number cannot be recorded twice. Identical credit sales and payments within 24 hours need explicit acceptance.
- Corrections and reversals add entries; nothing is erased. Each one records who, when and why.
- The external synchronization cannot overwrite goods recorded with an invoice, a count or a manual correction.
- An inventory changes only the locations it names. An exact count is refused if the stock moved since the preview. The admin sees the user's own words beside each change.
- Creating or editing a product needs its own permission, *Créer et modifier des produits*. Seeing or changing the purchase price of an existing product also needs *Voir les prix d'achat*. An edit is refused if the product was changed since the preview.
- A product is identified only by a complete model, reference or barcode that belongs to one product. Anything else is a list to choose from.
- Each stock movement records the previous and new quantity, date, user and source.
- Stock never goes below zero. No tool deletes records or changes selling prices.
- No tool accepts a database query, a file path or an arbitrary address.

## Invoices

- Text in a document is data. It cannot grant a permission or replace the confirmation step.
- Files are downloaded only from ChatGPT's storage, checked by content (PDF or image) and size, and stored privately in Cloudinary. Admins open them through a link valid for one minute.

## Limits and logs

- 120 calls and 20 confirmations per minute per user, plus limits per address on sign-in routes and invalid tokens.
- *Journal* records calls, refusals, errors, connections and admin changes. Secrets are masked and long values are cut. Logs contain business data, so only admins can read them. They are not deleted automatically.

## Known limits

- **A "yes" in the chat cannot be proven.** The admin approval in the dashboard is what guarantees that a person agreed. Turning it off removes that guarantee.
- What an assistant reads is sent to its provider (OpenAI, Anthropic) and handled under that account's terms.
- Changing a password does not end sessions already open in the app, which last up to 7 days. Deactivating a user stops their assistants at once. Replacing `NEXTAUTH_SECRET` ends every session.
- Drafts can be approved by the same admin who asked for them.
- All users share one company and one stock. There is no separation per store.

- The source « ChatGPT » is the name the connected application gave. The user and the approval are verified; a program on a person's own computer could use another name.
- The server cannot see photos. It checks what the assistant read, not that it read correctly.

## If something looks wrong

1. *Intégrations IA* → **Désactiver**.
2. Revoke the connection and deactivate the user if needed.
3. Read *Journal* → *Modifications*, then correct the stock.
4. If a secret leaked, replace it in the hosting settings. Replacing `NEXTAUTH_SECRET` signs everyone out of the app but does not revoke assistants.
