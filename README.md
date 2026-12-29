# PreBana Cosmetics

## Owner and staff guide

This guide explains how to use the PreBana online shop and its staff tools. You do not need to edit code to run the shop day to day.

### Open the shop

Replace `your-shop-domain` with the website address provided by the person who set up your shop.

- **Customer storefront:** `https://your-shop-domain/pre/store`
- **Owner, administrator, and staff sign-in:** `https://your-shop-domain/pre/admin/login`
- **Staff workspace:** `https://your-shop-domain/pre/staff`

Staff sign in through the same sign-in page as administrators. After signing in, each person is taken to the workspace allowed by their account.

## Sign-in and account safety

Administrators and staff sign in with their email and password at `/pre/admin/login`. Password-only sign-in is used by this deployment; customer accounts use `/pre/client/login`.

- Use the email and password assigned to the account.
- Give every staff member a separate account.
- Administrators can create, update, and remove staff accounts.
- Staff must not share an administrator password.
- Staff permissions are checked when they open protected sections.

## Staff order and printing permissions

Administrators can grant staff these order tools separately:

- **View customers and new orders** - open the staff customer and order section and mark orders as received.
- **Print parcel receipts and shipping labels** - print or download customer parcel receipts and parcel shipping labels.

Staff can mark an order as received after processing or dispatch. Owners and administrators can do the same from the Customers or All orders section.

Customer checkouts use a single order for every product in the shopping bag. If a checkout button is submitted more than once, the shop returns the existing order instead of creating duplicate orders.

## What you can do

From the administrator workspace, you can manage products, customers, orders, staff access, delivery settings, M-Pesa settings, and reports.

Staff access depends on the permissions an administrator gives them. Depending on those permissions, staff can use the point of sale, view or manage products, view customers, and access reports. Staff cannot manage administrator accounts or change store-wide settings.

At the point of sale, staff can record cash, send an M-Pesa payment prompt, or look up a payment a customer has already made. A successfully matched M-Pesa payment can only be used once.

When adding or editing a product, admins and permitted staff can add options such as Body Milk or Cocoa Butter. Each option has its own price and stock; customers choose an option on the storefront, and the POS can sell a specific option too. On phones, use the hamburger menu to open categories or workspace navigation.

## Taking and checking M-Pesa payments

### Customer pays from an M-Pesa prompt

The shop asks Safaricom to send a payment prompt to the customer's phone. The order remains pending until Safaricom sends the payment confirmation to the shop. Once confirmed, the order is marked paid and the receipt can be produced.

### Customer already paid

At the point of sale, choose the option for an already-paid M-Pesa transaction. Staff can enter a payer phone to find the newest unused payment, or enter the exact M-Pesa receipt code to find that transaction, including when its phone is unavailable. For a cart sale, the recorded payment amount must match the sale total. Each saved C2B payment can only be redeemed once.

This lookup only finds payments that have reached the shop's payment records. For payments made directly in the customer's M-Pesa app, Safaricom must first be set up to send the shop payment confirmations. If a transaction is not found, check the M-Pesa account or till statement and contact the person who maintains the shop before completing the sale. Do not rely on a screenshot alone.

If a C2B confirmation does not contain a usable payer phone, the payment can still appear in received-payment history but cannot be matched or redeemed by phone. Verify that transaction with the M-Pesa account or till statement.

## Changing the shop's Till or Paybill

The designated owner administrator can open **M-Pesa settings** in the administrator workspace and set the account used for future customer payment prompts.

1. Select **Till / Buy Goods** or **Paybill**.
2. Select **Sandbox / test** while testing, or **Production / live** only after Safaricom has enabled the live account and credentials.
3. Enter the business shortcode and, for Till, the Till number. For a Buy Goods Till, use the Safaricom-issued Store / Head Office shortcode as the business shortcode; enter the customer-facing Till number separately.
4. Enter the Daraja consumer key, consumer secret, and STK passkey supplied for the selected account.
5. Save the settings and verify the setup with a test before using it with customers.

The secret fields are cleared after saving and are not displayed again. Leave them blank to keep saved credentials when the shortcode and environment have not changed. Enter new credentials when changing the shortcode or switching between sandbox and production. Merchant credentials are stored encrypted in MongoDB; do not put the consumer key, consumer secret, passkey, shortcode, Till number, or environment in `.env`.

Changing these settings affects **new STK prompts** only. It does not move money or change old orders. To receive payments made directly through the M-Pesa App, USSD, or SIM Toolkit, configure the C2B callback settings and register the URLs from this page:

1. In the hosting provider, set `MPESA_CALLBACK_URL` to this app's public HTTPS STK callback address and set `MPESA_C2B_CALLBACK_TOKEN` to a private random secret.
2. Save the correct shortcode, Daraja credentials, and sandbox/production environment in M-Pesa settings.
   When setting up C2B, enter the Safaricom phone number registered for Till / Paybill notifications in the **M-Pesa number registered for Till / Paybill notification** field. Safaricom calls this the nominated MSISDN. The app stores it as `254…` and does not display or use it as a customer phone.
3. Select **Register C2B URLs with Safaricom** only when registering for the first time. Sandbox and Production both use Daraja's `/mpesa/c2b/v2/registerurl` endpoint. Sandbox registration uses Daraja's C2B test shortcode `600984` unless the optional sandbox override is set in M-Pesa settings. Production registration uses the saved Store / Head Office business shortcode, including for a Till account; do not use the customer-facing Till number as the registration shortcode. New callback URLs put the HMAC token in the URL path, not a query string. Production URLs are normally registered once. If Safaricom reports that URLs are already registered, do not keep retrying; ask Safaricom to verify the current URLs or reset them before changing registration. The validation fallback is **Completed**; the app validates the shortcode and positive amount, then records successful transactions through the confirmation callback.
4. Use the Daraja C2B simulator for sandbox tests. For production, Safaricom must enable C2B for the business shortcode. Received confirmations are stored in MongoDB and appear in the POS payment history.

Safaricom may reject another registration if URLs are already attached to the shortcode. Contact Safaricom to remove an existing registration before changing registered URLs. For an in-store sale already paid by C2B, staff can enter the payer phone to use the newest unused matching payment or enter an exact receipt code to redeem a specific payment once. The POS also lists received C2B payments, including their redemption status.

C2B and website/STK payments are presented together in the POS as one received-payment list and are stored in the unified `mpesaPayments` collection. New C2B confirmations are also mirrored to the dedicated `c2bPayments` collection for compatibility and rollback. Before deployment, run `npm run migrate:c2b` with the production MongoDB connection configured. The migration is safe to rerun and copies existing C2B records, including redemption status, into the unified collection while retaining the original records.

### C2B callback verification checklist

1. Run `npm test` and the project checks before deployment. Tests cover path-token authentication, sandbox v1/v2 fallback, masked or hashed `MSISDN`, idempotent callback retries, phone and receipt lookup, amount matching, and one-time redemption.
2. In Sandbox, register the URLs and submit a Daraja C2B test payment. Confirm the request reaches `/api/c2b/validation/:token` and `/api/c2b/confirmation/:token`.
3. For a local mock confirmation, use an isolated test MongoDB and POST this payload to `/api/c2b/confirmation/:token` using the matching test callback token:

   ```json
   {
     "TransactionType": "Pay Bill",
     "TransID": "MOCKC2B001",
     "TransTime": "20261210123000",
     "TransAmount": "500.00",
     "BusinessShortCode": "600984",
     "BillRefNumber": "LOCAL-TEST",
     "MSISDN": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
     "FirstName": "Test",
     "MiddleName": "",
     "LastName": "Payer"
   }
   ```

   The test `MSISDN` above is 64 hexadecimal characters. Never send a mock payment to the live shop database.
4. Check the `c2bPayments` collection for the uppercase receipt `_id`, amount, account reference, payer name, and `phoneHash`; `phone` should be `null` for the hashed value. A successful response means the record was persisted. MongoDB write failures are returned as failures rather than acknowledged as successful payments.
5. In POS, select **Already paid by M-Pesa** and choose **Payer phone number** to match a normal phone-backed payment, then test **M-Pesa receipt code** with the mock receipt. Use a cart with the exact payment amount; verify a different amount returns 409 and a second redemption is blocked.
6. Do not deploy the path-token registration change as if Production were already updated. The existing Production query-token URLs must remain available until Safaricom resets the registration and the new path URLs are registered. Legacy query-token callback routes remain enabled during that transition.

The settings page is available to the bootstrap administrator and the separate owner administrator. The bootstrap account configured with `ADMIN_EMAIL` and `ADMIN_PASSWORD` remains available as a password-based fallback login.

## Staff accounts

An administrator creates staff accounts from the **Staff** section and chooses which parts of the workspace each person can use. Give each person their own account; do not share administrator credentials. If a staff member needs access to a section they cannot see, ask an administrator to review their permissions.


The **Staff** section also lists administrator accounts. To create or update the separate owner administrator login, sign in as the bootstrap administrator or current owner administrator, click the profile at the bottom-left of the workspace, and enter the current password to confirm the change. The bootstrap login remains available if the owner login is changed or forgotten.

## Staff activity history

Administrators can open **Staff activity** to review the latest 100 staff actions in plain language. Examples include staff sign-ins, sales made with an ID and payment method, confirmed payments, deleted orders, and orders marked as received. Each entry shows the staff member, Africa/Nairobi date and time, activity, sale or order detail, and whether the task completed.

Use **Download activity** to export the visible staff activity as a CSV file. Passwords, customer phone numbers, M-Pesa codes, and API request contents are not stored or exported. Activity records are kept for one year.

## Sales and payment reports

Owner administrators and staff with report permission can view sales reports for a selected period. The report range options are:

- **1 day** - view a selected day's confirmed sales.
- **1 week** - view the current 7-day period.
- **1 month** - view the current 30-day period.
- **Custom date range** - choose a start date and end date.

Use the report range controls in the administrator **Reports** section or the staff **Daily sales** section. Reports include confirmed paid sales only; pending, failed, cancelled, and unconfirmed payments are excluded.

The reports can be exported or printed from the available CSV and PDF controls. Downloaded report dates and ranges use Africa/Nairobi time.

## If something goes wrong

- **An order is still pending:** Check the M-Pesa transaction and allow time for Safaricom's confirmation. Avoid sending repeated payment prompts until the first attempt has been checked.
- **A payment is not found:** Confirm the payer phone number and check that the payment reached the shop's registered Paybill/Till records. Only unused payments can be redeemed; received payments can be searched in the POS history.
- **A receipt or report will not download:** Try again once. If it still fails, contact the person who maintains the app and provide the order or report date and the error message. Do not send passwords or payment credentials.
- **You cannot sign in:** Check that you are using the right email and password. Ask an administrator to confirm that your account is active; staff accounts are managed by administrators.
- **The product image or shop data is missing:** Contact the person who maintains the app rather than re-entering large amounts of data. They can check the image storage, database, and backups.

## Protecting the shop

- Keep passwords, Safaricom credentials, and encryption keys private. Do not send them in chat or commit them to GitHub.
- Use a separate account for each administrator and staff member. Remove access when someone no longer works with the shop.
- Ask the person who maintains the app to confirm that MongoDB backups are enabled. A software deployment is not a backup.
- Use production payment settings only with Safaricom-approved live credentials. Sandbox is for testing and does not collect real customer payments.

## For the person setting up or maintaining the app

The shop needs a live website, a MongoDB database for products, orders, and accounts, and image storage for product photos. M-Pesa requires Safaricom Daraja credentials and public HTTPS callback URLs.

Before the owner saves M-Pesa settings, configure `MPESA_CONFIG_ENCRYPTION_KEY` in the hosting provider. It must be a private 32-byte key represented by 64 hexadecimal characters. Keep the same key in every deployment that uses the same database; changing or losing it makes saved M-Pesa credentials unreadable. The bootstrap administrator and owner administrator can manage these settings. `MPESA_SETTINGS_OWNER_EMAIL` can also designate another administrator.

Keep deployment secrets in the hosting provider's private environment settings. For local development, use a local `.env` file and never commit it. Merchant M-Pesa settings are entered by the owner in the admin page and encrypted in MongoDB. Keep `MPESA_CALLBACK_URL`, `MPESA_C2B_CALLBACK_TOKEN`, and `MPESA_CONFIG_ENCRYPTION_KEY` in deployment configuration; these are callback/deployment secrets, not merchant account credentials. The example variable names are in [.env.example](./.env.example). After changing the app or its settings, test the sandbox and verify payment callbacks, receipts, reports, and image uploads before relying on the live shop.


### Vercel and Render

The app runs on Vercel or Render. Set `MONGODB_URI`, `MONGODB_DB_NAME`, `MPESA_CONFIG_ENCRYPTION_KEY`, `MPESA_CALLBACK_URL`, and `CRON_SECRET` on the selected host.

Set `PUBLIC_APP_URL` on the host to the public HTTPS origin of the shop (for example, `https://shop.example.com`, with no path). Admin and staff WhatsApp receipt messages use this origin so customers receive public receipt and signup links. If it is unset, links use the origin of the workspace currently open; when running locally that will be `localhost`, which is only reachable from that computer.

For Vercel, the Hobby-safe C2B Pull reconciliation cron is in `vercel.json` and runs once daily. For Render, `render.yaml` includes the web service and the same daily cron service. The Render cron command is `npm run cron:c2b-pull`.
