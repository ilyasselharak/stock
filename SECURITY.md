# Security of the AI integration

The server decides what is allowed. Nothing relies on the assistant following instructions.

## Access

- The integration is off until an admin enables it.
- Each person signs in with their own account and must be authorized by an admin.
- An assistant can do only what **both** the admin granted and the person ticked. This is read from the database on every call, so removing a permission, deactivating a user or disabling the server takes effect immediately.
- New authorizations start with products, observed selling prices and stock, read only. Costs, invoices, suppliers, sales and profit are separate permissions. Only admins can be allowed to change data.
- Dashboard routes check in the database that the account is still an active admin.

## OAuth

- Authorization code with PKCE (S256). Codes work once, for 5 minutes. Replaying one revokes the connection.
- Access tokens last 1 hour. Refresh tokens last 30 days and are replaced at each use; reuse of an old one revokes the connection.
- Only SHA-256 hashes of tokens and codes are stored.
- Tokens are valid only for this server's address.
- Accepted applications: `chatgpt.com`, `claude.ai`, `claude.com`, and programs on the person's own computer, with a warning. Add others with `MCP_EXTRA_CLIENT_HOSTS`.
- The consent page cannot be framed, and its form is signed and tied to the user and the request.

## Changes to data

- Every change is a draft, then a confirmation. Drafts belong to one user, expire after 30 minutes and are hashed, so an altered draft is refused.
- Stock, cost, invoice and log entry are written in one transaction: all or nothing.
- A draft is applied once, even if confirmed several times simultaneously. The same supplier and invoice number cannot be recorded twice.
- Stock never goes below zero. No tool deletes records or changes selling prices.
- No tool accepts a database query, a file path or an arbitrary address.

## Invoices

- Text in a document is data. It cannot grant a permission or replace the confirmation step.
- Files are downloaded only from ChatGPT's storage, checked by content (PDF or image) and size, and stored privately in Cloudinary. Admins open them through a link valid for one minute.

## Limits and logs

- 120 calls and 20 confirmations per minute per user, plus limits per address on sign-in routes and invalid tokens.
- *Journal* records calls, refusals, errors, connections and admin changes. Secrets are masked and long values are cut. Logs contain business data, so only admins can read them. They are not deleted automatically.

## Known limits

- **A human "yes" cannot be proven.** The assistant sends the confirmation, and a manipulated assistant could send it without asking. For a real guarantee, turn on *Exiger aussi une approbation ici*. It is off by default.
- What an assistant reads is sent to its provider (OpenAI, Anthropic) and handled under that account's terms.
- The app's login page has no limit on password attempts. Use long, unique passwords.
- Changing a password does not disconnect existing applications. Revoke them, or deactivate the user.
- All users share one company and one stock. There is no separation per store.

## If something looks wrong

1. *Intégrations IA* → **Désactiver**.
2. Revoke the connection and deactivate the user if needed.
3. Read *Journal* → *Modifications*, then correct the stock.
4. If a secret leaked, replace it in the hosting settings. Replacing `NEXTAUTH_SECRET` signs everyone out of the app but does not revoke assistants.
