# Staging: try everything without touching production

Staging is the same app with its own database and invented data. A yellow banner shows where you are.

With `APP_ENV=staging`, or on a branch named `staging`, the app refuses to start unless the database name contains `staging`. It cannot open the production database by mistake.

## On this computer

```bash
yarn staging:local
```

This creates a local test database in `.staging/`, fills it, builds the app and opens it on <http://localhost:3100>. The admin password is shown once, on the first run. Delete the `.staging` folder to start again.

It is enough to try the dashboard and Claude Code. ChatGPT needs the online version below.

## Online

**1. Database (MongoDB Atlas)**

1. Create a separate project named `stock-staging` with a free cluster.
2. Create a database user for it. Do not reuse the production user.
3. Copy the connection string and add the database name: `.../stock_staging?retryWrites=true`.

**2. Hosting (Vercel)**

1. Push the branch as `staging`: `git push origin feat/mcp-integration:staging`.
2. Add a **new** Vercel project from the same repository, named `stock-staging`.
3. In its settings, make `staging` the production branch.
4. Add its own environment variables:

   | Variable | Value |
   |---|---|
   | `APP_ENV` | `staging` |
   | `DATABASE_URL` | the `stock_staging` connection string |
   | `NEXTAUTH_SECRET` | a new random value |
   | `NEXTAUTH_URL` | `https://<staging project>.vercel.app` |

   Leave `STOCK_API_URL`, `STOCK_API_KEY`, `STOCK_SHARE_KEY` and `CRON_SECRET` empty. Use a separate Cloudinary account, or leave it empty: only file attachments will be unavailable.
5. Redeploy. If *Deployment Protection* covers this address, turn it off for this project only, otherwise ChatGPT cannot reach it.

The existing Vercel projects may also try to build the `staging` branch. That build fails on purpose, because their database is not a staging one.

**3. Data**

```bash
DATABASE_URL="<staging>" npx prisma db push --skip-generate
DATABASE_URL="<staging>" STAGING_ADMIN_PASSWORD="<password>" yarn staging:seed
```

Sign in with `admin@staging.test`. Then follow [CHATGPT_CONNECTION.md](CHATGPT_CONNECTION.md) with `https://<staging project>.vercel.app/api/mcp`.

## What to check before production

- [ ] *Tester la connexion* shows only OK.
- [ ] ChatGPT connects, and lists only the permitted tools.
- [ ] A real invoice photo gives the right products, quantities and prices.
- [ ] Nothing can be confirmed before its approval.
- [ ] The same invoice, credit sale or payment sent twice is caught.
- [ ] Reversing an invoice and a credit sale restores stock and balances.
- [ ] Revoking the connection stops ChatGPT at once.
