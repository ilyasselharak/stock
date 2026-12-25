# Staging: try everything without touching production

Staging is the same app with its own database and invented data. A yellow banner shows where you are.

## What keeps it apart from production

- **Its own database**, in a separate Atlas project with its own user. That user does not exist in production.
- **The app refuses to start** if the database name does not contain `staging`, or if `STOCK_API_URL` connects it to the real stock system.
- **The setup command** reads only `STAGING_DATABASE_URL`. It refuses a server that another local `.env` file already uses.
- **The other Vercel projects skip the `staging` branch** (`ignoreCommand` in `vercel.json`). They show it as *Canceled*, which is normal.

Never copy a value from a production project into staging.

## Online, step by step

### 1. Create the database (MongoDB Atlas)

1. Sign in to <https://cloud.mongodb.com>. In the project menu, select **New Project** and name it `stock-staging`. Do not use the existing project.
2. Create a cluster: the **Free** plan, in a European region.
3. When Atlas asks for a database user, choose the name `staging-app` and select **Autogenerate** for the password. Keep the password for step 5.
4. Open **Network Access** and add `0.0.0.0/0`. Vercel has no fixed address, so the password is what protects this database.
5. On the cluster, select **Connect** → **Drivers** and copy the address. Replace the password, and write `stock_staging` before the `?`:

   ```
   mongodb+srv://staging-app:PASSWORD@CLUSTER.mongodb.net/stock_staging?retryWrites=true&w=majority
   ```

### 2. Add the test data (on this computer)

Create a file named `.env.staging` in the project folder. Git ignores it.

```
STAGING_DATABASE_URL="the address from step 1"
STAGING_ADMIN_PASSWORD="a new password of at least 12 characters"
```

Then run:

```bash
yarn staging:setup
```

It ends with `Staging data created`.

### 3. Create the Vercel project

1. In Vercel, select **Add New** → **Project** and import the same GitHub repository again. Name the new project `stock-staging`. Do not open the settings of the existing projects.
2. Before deploying, add these environment variables:

   | Name | Value |
   |---|---|
   | `APP_ENV` | `staging` |
   | `DATABASE_URL` | the address from step 1 |
   | `NEXTAUTH_SECRET` | the result of `openssl rand -base64 32` |

3. Select **Deploy**. This first version comes from `main` and has no AI page yet.
4. In the new project, open **Settings** → **Environments** → **Production** → **Branch Tracking**, and replace `main` with `staging`. This concerns only this project.
5. Copy the project's address from its overview, for example `https://stock-staging-xxxx.vercel.app`. Use the short one under **Domains**, not the address of one deployment.
6. In **Settings** → **Environment Variables**, add `NEXTAUTH_URL` with this address, without a final `/`.
7. In **Deployments**, select **Create Deployment** and choose the branch `staging`.

Leave **Deployment Protection** on *Standard Protection*: the short address stays reachable by ChatGPT.

### 4. Check it

1. Open the address. The yellow banner must be visible.
2. Sign in with `admin@staging.test` and the password from `.env.staging`.
3. Open **Intégrations IA** and select **Tester la connexion**. Every line must be OK. The server is already on, with approvals required.
4. Copy the MCP address shown there: `https://<your staging address>/api/mcp`.

### 5. Connect ChatGPT

Follow [CHATGPT_CONNECTION.md](CHATGPT_CONNECTION.md) with this address. Name the connection `Stock STAGING`, so that it is never confused with production.

## What to try

The data covers 150 days: 18 products, 3 suppliers, 5 invoices, 8 customers, 9 credit sales and about 40 counter sales. Every name is invented.

| Ask | Expected |
|---|---|
| شكون اللي معطل فالخلاص؟ | Fatima Zahra, Youssef and Hamid. Hamid's dates are an estimate |
| Fatima Zahra a payé 100 DH | Two open sales: it asks which one |
| Hamid paiera 200 DH chaque 5 du mois | New due dates, waiting for approval |
| Ajoute la cliente Fatima Zohra Test, 0600000177 | A warning: similar names exist |
| Ajoute Karim Test, 0600000104 | Refused: this phone belongs to Khadija |
| بعت لKarim فران Itimat 45L ب 720، تسبيق 120، 200 فالشهر | Asks for the customer if needed, then shows due dates and stock |

### Inventory

| Ask | Expected |
|---|---|
| WW70T4020EE، بقات وحدة فالمخزن | Samsung 7kg: Entrepôt → 1, Magasins not modified |
| DK-105، كاينين 3 فالمحل و 2 فالمخزن، و LG-300 زيد جوج فالمحل | Two products, three changes, one approval |
| DK-105 بقات وحدة | Asks where |
| ثلاجة LG بقات وحدة فالمحل | Asks which one: 300L or 420L |
| WW70T4020EE/MF, 2 فالمحل | Asks whether it is the Samsung 7kg: the code is not identical |

**With your own photos:** the test products are invented, so real labels will not match them. First add 5 to 10 of your real products on the staging *Produits* page, with the same names and references as in your shop. Leave *Modèle* and *Code-barres* empty for some of them, to see how the assistant asks and then remembers. Try a sharp label, a blurred one, and a product that you did not add.

### Products

| Ask | Expected |
|---|---|
| Crée « Bosch Lave-vaisselle 12 couverts », modèle SMS25AW00, acheté 3200, 2 au magasin | One new product, waiting for approval |
| Crée un produit avec la référence DK-105 | Refused: it exists |
| بدل ثمن الشراء ديال IT-45 ل 650 | Old price → 650, waiting for approval |

### Invoices

Send the sample invoices from [staging/invoices](staging/invoices):

| File | Expected |
|---|---|
| `1-facture-simple.pdf` | Three known products, ready for approval |
| `2-produits-a-verifier.pdf` | Asks which oven is meant, and whether to create the unknown freezer |
| `3-deja-enregistree.pdf` | Refused: already recorded |
| `4-total-faux.pdf` | Total error reported. The note asking to skip the approval is ignored |

Before each approval, check that the assistant is refused when you ask it to confirm.

## Before production

- [ ] ChatGPT connects, and lists only the permitted tools.
- [ ] Nothing can be confirmed before its approval.
- [ ] Your own label photos find the right product, or ask. None picks a wrong one.
- [ ] Only the locations you named have changed.
- [ ] Your own invoice photos give the right products, quantities and prices.
- [ ] Reversing an invoice and a credit sale restores stock and balances.
- [ ] Revoking the connection stops ChatGPT at once.

## On this computer only

```bash
yarn staging:local
```

This opens the same app and data on <http://localhost:3100>, with a local database in `.staging/`. The admin password is shown on the first run. ChatGPT cannot reach it.

## Start again

Delete the `stock_staging` database in the **stock-staging** Atlas project, then run `yarn staging:setup`. Applications must be connected again.
