# PreBana2

## Persistent database and Vercel storage

All application records use MongoDB Atlas in local and Vercel deployments. Configure `MONGODB_URI` with the Atlas connection string and `MONGODB_DB_NAME` (defaults to `prebana`) in local `.env` and in the Vercel project environments. The database user in Atlas must have read/write access to the selected database. URL-encode special characters in the connection-string password, and keep the URI secret; do not commit it.

`MONGODB_DNS_SERVERS` is an optional comma-separated DNS server override for local Node.js environments where Atlas SRV queries fail; leave it unset unless needed. Vercel deployments normally use their default resolver.

This change starts with fresh MongoDB collections and does not import existing MySQL records. Existing users, products, orders, and shipping settings remain in the old MySQL database; the app will not read or update them. The initial administrator is created from `ADMIN_EMAIL` and `ADMIN_PASSWORD`. Products are initially seeded from the bundled `src/data/data.json` only when the MongoDB products collection is empty; new product details, users, orders, shipping rates, and stock operations are stored in MongoDB. Fresh shipping settings use the built-in default rates until changed by an administrator.

Product image files are stored in the public Vercel Blob store `my-blob-store`, connected to the `pre-bana-cosmetics` Vercel project for production, preview, and development. MongoDB stores product data and image URLs; Blob is used for image files only. Vercel Blob uses OIDC for the project connection, so a long-lived `BLOB_READ_WRITE_TOKEN` is not required. For local Vercel development, link the project and run `vercel env pull .env.local`; do not commit the resulting credentials.

Administrators can grant staff access to POS sales, daily reports, product viewing, product addition, and product editing from the Staff panel. New accounts start with POS access only; existing staff accounts receive no permissions until an administrator assigns them. Product add/edit grants also enable catalog viewing. Permissions are stored with user accounts and checked against MongoDB on each protected request, so permission changes take effect immediately. Staff management, order management, shipping settings, and product deletion remain administrator-only.

Set a unique, randomly generated `JWT_SECRET` in Vercel as well; the placeholder in `.env.example` is not suitable for production.

To create the initial administrator, set `ADMIN_EMAIL` and `ADMIN_PASSWORD` in the deployment environment (or local ignored `.env`) before starting the app. Use a unique password; it must be 12–72 bytes. The password is stored as a bcrypt hash, and these settings do not reset an existing admin account. If the configured email belongs to a non-admin account, startup fails instead of changing its role.

Provision the MongoDB Atlas cluster and database user separately; the application creates collections and indexes as needed. Point local and Vercel environments at the same database if they should share live data. After initial setup, pushing code does not overwrite the hosted database.

## GitHub CI and Vercel deployments

The GitHub Actions workflow in `.github/workflows/ci.yml` runs on pull requests and pushes to `main`. It installs the locked dependencies and runs `npm test`, which checks JavaScript syntax and compiles the EJS templates. Run the same check locally with `npm test`.

After validation succeeds on a push to `main`, the workflow triggers the Vercel Deploy Hook. Add its URL as the `VERCEL_DEPLOY_HOOK_URL` repository secret in GitHub under **Settings → Secrets and variables → Actions**. The workflow never stores the URL in the repository. Configure the hook for the production branch (`main`). Pull requests run validation but do not trigger this hook. If Vercel's automatic Git deployment also deploys pushes to `main`, disable one of the production deployment triggers to avoid duplicate builds.

For Vercel preview and production deployments, import this GitHub repository into Vercel (or connect it in the Vercel project's **Settings → Git**) and set `main` as the production branch. Vercel then creates preview deployments for pull requests and production deployments for pushes to `main`. Configure `MONGODB_URI`, `MONGODB_DB_NAME`, and `JWT_SECRET` in the Vercel project for the appropriate deployment environments; the Blob connection supplies its own environment variables. The GitHub Actions check does not itself deploy to Vercel; require the `CI / validate` status check in GitHub branch protection if merges must wait for validation.

## Local M-Pesa callback testing

Safaricom cannot reach a callback URL on `localhost`. When initiating STK Push from the local app, expose its port (8080 by default) with an HTTPS tunnel, then set the local `MPESA_CALLBACK_URL` to `https://<tunnel-host>/api/mpesa/callback` and restart the app. For example, `ngrok http 8080` provides a temporary HTTPS host.

Do not point a local checkout at the Vercel callback URL unless both deployments use the same MongoDB database. Otherwise, expose the local app through an HTTPS tunnel and use that tunnel as `MPESA_CALLBACK_URL`. Start a new STK request after changing the callback URL; existing requests keep the callback URL sent with that request.
