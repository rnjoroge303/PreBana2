# PreBana Cosmetics

PreBana is an online cosmetics storefront with customer checkout, staff point of sale, and an administrator workspace. The application uses Express and EJS, MongoDB Atlas for records, and Vercel Blob for product images.

## Features

- Server-rendered storefront with product search, category filters, stock display, and shopping bag.
- Customer accounts, order history, checkout, M-Pesa payments, and receipts.
- Admin tools for products, customers, orders, shipping rates, staff accounts, and reports.
- Separate admin (`/pre/admin`) and staff (`/pre/staff`) workspaces.
- Permission-controlled staff access to POS, reports, and product viewing, addition, and editing.
- POS sales by cash or M-Pesa, with daily sales reports and downloadable receipts.

## Requirements

- Node.js 22 or later
- MongoDB Atlas database
- Vercel Blob store for persistent product images on hosted deployments
- Safaricom Daraja credentials if M-Pesa payments are enabled

## Local development

```powershell
npm ci
Copy-Item .env.example .env
npm run dev
```

Edit `.env` with your local MongoDB connection, a unique `JWT_SECRET`, and initial admin credentials before starting the server. The app listens on `PORT` or `8080` by default and redirects `/` to `/pre/store`.

Run the test suite and source checks with:

```sh
npm test
```

Run only the JavaScript and EJS checks with:

```sh
npm run check
```

Never commit `.env`, `.env.local`, database connection strings, or access tokens.

## Environment configuration

Use `.env.example` as the variable-name reference. Configure secrets in the hosting provider's environment settings for deployments.

| Variable | Required | Purpose |
| --- | --- | --- |
| `MONGODB_URI` | Yes | MongoDB Atlas connection string. URL-encode special characters in the password. |
| `MONGODB_DB_NAME` | No | Database name; defaults to `prebana`. |
| `NODE_ENV` | Deployment | Set to `production` for hosted deployments. |
| `JWT_SECRET` | Yes in production | Long, unique secret used to sign sessions. |
| `ADMIN_EMAIL` | Initial setup | Email for creating the first admin account. |
| `ADMIN_PASSWORD` | Initial setup | Password for the first admin account; use 8–72 bytes. These values do not reset an existing account. |
| `BLOB_READ_WRITE_TOKEN` | Non-Vercel hosts | Vercel Blob read-write token. Vercel supplies Blob access through its project connection. |
| `MONGODB_MAX_POOL_SIZE` | No | MongoDB connection-pool limit; defaults to `10`. |
| `MONGODB_DNS_SERVERS` | Local use only | Optional comma-separated DNS server IPs for local SRV lookup problems. Leave unset on hosted platforms. |
| `MPESA_ENV` | For M-Pesa | `sandbox` or `production`. |
| `MPESA_CONSUMER_KEY`, `MPESA_CONSUMER_SECRET` | For M-Pesa | Daraja API credentials. |
| `MPESA_SHORT_CODE`, `MPESA_TILL_NUMBER`, `MPESA_PASSKEY` | For M-Pesa | Daraja business and STK Push settings. |
| `MPESA_CALLBACK_URL` | For M-Pesa | Public HTTPS URL ending in `/api/mpesa/callback` for STK Push results. |
| `MPESA_C2B_CALLBACK_TOKEN` | For C2B payments | Long random secret used to authenticate the C2B confirmation callback URL. |
| `PORT` | Usually provided by host | HTTP port; defaults to `8080` locally. |

The app connects to MongoDB before opening its HTTP listener. Ensure `MONGODB_URI` is configured and that the host can resolve and reach Atlas. In Atlas, allow the deployment host's outbound IP addresses. Do not copy a local DNS override into Render or Vercel.

## Data and image storage

- MongoDB stores users, products, orders, shipping configuration, and inventory operations.
- Successful STK callbacks and M-Pesa C2B confirmation callbacks are stored in the `mpesaPayments` collection. Configure the Daraja C2B confirmation URL as `https://<your-domain>/api/mpesa/c2b/confirmation?token=<MPESA_C2B_CALLBACK_TOKEN>`; the POS checks the transaction code, payer phone, and sale total, and prevents a payment from being redeemed more than once.
- If the products collection is empty, the initial catalog is seeded from `src/data/data.json`. Other collections are not imported from MySQL or populated with sample records.
- New database records persist across code deployments; updating the source does not overwrite existing MongoDB collections.
- Product image files are stored in Vercel Blob. MongoDB stores the image URLs and product metadata.
- Vercel uses its project Blob connection. On Render or another non-Vercel host, create a Blob read-write token and set `BLOB_READ_WRITE_TOKEN` in the host's environment. Without Blob configuration, local development stores uploaded images on disk, which is not durable on most hosted services.
- Product uploads accept JPEG, PNG, WebP, and AVIF images, up to six images per upload. Vercel enforces a 4 MB combined upload limit; other hosts enforce a 5 MB per-image limit.

## Deploying

### Render

Create a Node.js web service for this repository:

- **Build command:** `npm ci`
- **Start command:** `npm start`

Set the required MongoDB and JWT variables in Render's Environment settings. Add `BLOB_READ_WRITE_TOKEN` for durable product images and configure the M-Pesa variables if needed. Render supplies `PORT`; do not hardcode a production port. Use the Render service's outbound IP information when configuring Atlas Network Access.

### Vercel

The Vercel configuration routes requests through `api/index.js` and includes PDFKit's dynamically loaded standard-font files in the serverless function bundle. Connect the repository to Vercel and configure `MONGODB_URI`, `MONGODB_DB_NAME`, and `JWT_SECRET` in the required deployment environments. Connect the Blob store to the Vercel project to provide Blob access. Configure the M-Pesa callback URL to the deployed HTTPS domain.

### GitHub Actions

`.github/workflows/ci.yml` runs `npm ci` and `npm test` on pull requests and pushes to `main`. On pushes to `main`, it also triggers Vercel using the `VERCEL_DEPLOY_HOOK_URL` repository secret. If deploying only to Render, update or disable that Vercel-specific workflow step.

## Staff access

Sign in at `/pre/admin/login`. Staff accounts are redirected to `/pre/staff`; admins use `/pre/admin`. Their sessions use separate cookies, so both workspaces can be open in separate tabs.

Admins create staff accounts and grant permissions from the Staff panel. New accounts default to POS access. Product addition or editing also grants catalog viewing. Staff can be granted customer viewing separately. Staff permissions are checked against MongoDB on protected requests; staff management, shipping settings, order management, and product deletion remain admin-only.

## Project layout

```text
api/                 Vercel serverless entry point
public/              Static assets and local development uploads
scripts/             JavaScript and EJS validation
src/controllers/     Request handlers
src/data/             Initial product catalog
src/db/               MongoDB and storage configuration
src/models/           MongoDB-backed data stores
src/routes/           Express routes
src/services/         Shared domain services
src/views/            EJS templates
test/                 Automated tests
```
