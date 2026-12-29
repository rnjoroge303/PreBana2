const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const test = require("node:test");
const ejs = require("ejs");

const viewsDirectory = path.join(__dirname, "..", "src", "views");

test("checkout offers shop pickup and conditional parcel delivery fields", async () => {
    const html = await ejs.renderFile(path.join(viewsDirectory, "client", "checkout.ejs"), {
        products: [],
        customerEmail: "customer@example.com",
        counties: ["Nairobi"],
        shippingRates: { Nairobi: 200 }
    });

    assert.match(html, /name="fulfillmentType" value="shop_pickup"/);
    assert.match(html, /name="fulfillmentType" value="parcel_delivery"/);
    assert.match(html, /id="parcelDeliveryFields"/);
    assert.match(html, /setFulfillmentMethod/);
    assert.match(html, /id="cancelGuestOrderButton"/);
    assert.doesNotMatch(html, /class="checkoutModalLater" href="\/pre\/orders"/);
    assert.match(html, /id="guestVerificationFollowup"/);
    assert.match(html, /Create an account to track this order/);
    assert.match(html, /After staff confirms your payment, we'll send a receipt link to WhatsApp/);
    assert.match(html, /id="productSaleDiscountRow"/);
    assert.match(html, /id="orderDiscountLabel"/);
    assert.match(html, /id="mpesaRedirectCountdown"/);
    assert.match(html, /id="successRedirectCountdown"/);
    assert.match(html, /startStoreRedirectCountdown\("mpesaRedirectActions", "mpesaRedirectCountdown"\)/);
    assert.match(html, /window\.location\.href = "\/pre\/store";/);
    assert.equal((html.match(/class="heroCta" href="\/pre\/store">Continue shopping/g) || []).length, 2);
});

test("404 page provides previous-page and parent-route actions", async () => {
    const html = await ejs.renderFile(path.join(viewsDirectory, "404.ejs"), {
        fallbackUrl: "/pre/admin",
        fallbackLabel: "Back to admin dashboard"
    });
    const css = await fs.readFile(path.join(__dirname, "..", "public", "styles", "css", "404.css"), "utf8");

    assert.match(html, /We could not find that page/);
    assert.match(html, /Go to previous page/);
    assert.match(html, /href="\/pre\/admin"/);
    assert.match(html, /window\.history\.back\(\)/);
    assert.match(css, /\.notFoundCard\s*\{/);
    assert.match(css, /@media\s*\(max-width:\s*480px\)/);
});

test("client, admin, and staff receipt links stay in the current tab", async () => {
    const files = [
        "client/orders.ejs",
        "admin/includes/acc.ejs",
        "admin/includes/orders.ejs",
        "admin/includes/staffCustomers.ejs",
        "admin/includes/pos-script.ejs"
    ];
    for (const file of files) {
        const source = await fs.readFile(path.join(viewsDirectory, file), "utf8");
        assert.doesNotMatch(source, /window\.open\([^)]*\/receipt|target\s*=\s*["_']_blank["']/i);
    }
});

test("checkout shows the order number while the M-Pesa prompt is pending", async () => {
    const html = await ejs.renderFile(path.join(viewsDirectory, "client", "checkout.ejs"), {
        products: [],
        customerEmail: "customer@example.com"
    });

    assert.match(html, /Order No <strong id="mpesaOrderNumber"><\/strong>/);
    assert.match(html, /Safaricom's PIN screen may show only the amount and payee/);
});

test("storefront hero keeps product copy visible and shows the full product image", async () => {
    const styles = await fs.readFile(path.join(__dirname, "..", "public", "styles", "css", "main.css"), "utf8");
    const heroRule = styles.match(/\.hero\{[^}]*\}/)?.[0] || "";
    const heroImageRule = styles.match(/\.heroVisual > img\{[^}]*\}/)?.[0] || "";

    assert.match(heroRule, /max-width:\s*1224px/);
    assert.match(heroRule, /height:\s*350px/);
    assert.match(heroRule, /max-height:\s*350px/);
    assert.match(styles, /\.hero h1\{[^}]*-webkit-line-clamp:\s*2/s);
    assert.match(styles, /\.heroDescription\{[^}]*-webkit-line-clamp:\s*2/s);
    assert.match(heroImageRule, /object-fit:\s*contain/);
});

test("admin product image paths bypass browser URL validation", async () => {
    const formHtml = await ejs.renderFile(path.join(viewsDirectory, "admin", "includes", "product.ejs"), {
        productId: "PB-TEST-1"
    });
    const dashboardScript = await fs.readFile(path.join(viewsDirectory, "admin", "dashboard.ejs"), "utf8");

    assert.match(formHtml, /id="adminProductForm"[^>]*novalidate/);
    assert.match(dashboardScript, /input\.type = "text";\s*input\.inputMode = "url";/);
});

test("admin M-Pesa settings UI supports Till and Paybill without rendering saved secrets", async () => {
    const html = await ejs.renderFile(path.join(viewsDirectory, "admin", "includes", "mpesaSettings.ejs"));

    assert.match(html, /value="till">Till \/ Buy Goods/);
    assert.match(html, /value="paybill">Paybill/);
    assert.match(html, /name="consumerSecret" type="password"/);
    assert.match(html, /Credentials are encrypted before storage/);
    assert.match(html, /id="registerC2bUrls"/);
    assert.match(html, /MPESA_C2B_CALLBACK_TOKEN/);
    assert.match(html, /Validation fallback is set to Completed/i);
    assert.match(html, /Store \/ Head Office shortcode/i);
    assert.match(html, /name="c2bSandboxShortCode"/);
    assert.match(html, /New registrations use path-token callback URLs/i);
    assert.match(html, /Production URL registration is normally one-time/i);
    assert.match(html, /do not keep retrying/i);
    assert.match(html, /tillInput\.disabled = !isTill;\s*if \(!isTill\) tillInput\.value = "";/);
    assert.doesNotMatch(html, /name="consumerSecret"[^>]*value=/);
});

test("admin orders allow individual and bulk deletion of paid and unpaid orders", async () => {
    const html = await ejs.renderFile(path.join(viewsDirectory, "admin", "includes", "orders.ejs"), {
        allOrders: [
            {
                id: "FAILED-ORDER",
                paymentStatus: "failed",
                salesChannel: "online",
                createdAt: "2026-12-09T10:00:00.000Z",
                customer: { name: "Customer", phone: "0712345678" },
                total: 250
            },
            {
                id: "PHYSICAL-PENDING",
                paymentStatus: "pending",
                salesChannel: "physical",
                createdAt: "2026-12-09T10:01:00.000Z",
                customer: { name: "Walk-in customer", phone: "0712345678" },
                total: 300
            },
            {
                id: "CANCELLED-ORDER",
                paymentStatus: "cancelled",
                salesChannel: "online",
                createdAt: "2026-12-09T10:02:00.000Z",
                customer: { name: "Another customer", phone: "0712345678" },
                total: 350
            },
            {
                id: "PAID-ORDER",
                paymentStatus: "paid",
                salesChannel: "online",
                createdAt: "2026-12-09T10:03:00.000Z",
                customer: { name: "Paid customer", phone: "0712345678" },
                total: 450
            }
        ]
    });

    assert.equal((html.match(/class="rowAction rowActionDanger delete-order-action"/g) || []).length, 4);
    assert.equal((html.match(/class="order-select" type="checkbox"/g) || []).length, 4);
    assert.match(html, /data-order-id="PAID-ORDER" data-payment-status="paid">Delete order/);
    assert.match(html, /class="rowAction order-receipt" data-order-id="PHYSICAL-PENDING" data-channel="physical" disabled/);
    assert.match(html, /id="selectAllOrders"/);
    assert.match(html, /id="bulkDeleteOrders"/);
    assert.match(html, /Delete \$\{selected\.length\} selected order\(s\), including any paid orders/);
    assert.match(html, /No refund will be issued/);
    assert.match(html, /Available after payment is confirmed/);
    assert.match(html, /data-order-row/);
});

test("admin and staff order panels offer payment verification outcomes for submitted codes", async () => {
    const adminHtml = await ejs.renderFile(path.join(viewsDirectory, "admin", "includes", "acc.ejs"), {
        customers: [],
        orders: [{
            id: "CODE-ORDER",
            paymentStatus: "awaiting_verification",
            paymentReference: "QGH7X2ABC1",
            customer: { userId: null, email: "guest@example.com", name: "Guest", phone: "0712345678" },
            createdAt: "2026-12-09T10:00:00.000Z",
            total: 250,
            items: []
        }, {
            id: "PAID-ORDER",
            paymentStatus: "paid",
            customer: { userId: null, email: "paid@example.com", name: "Paid Guest", phone: "0712345678" },
            createdAt: "2026-12-09T10:01:00.000Z",
            total: 250,
            items: []
        }]
    });
    const staffHtml = await ejs.renderFile(path.join(viewsDirectory, "admin", "includes", "staffCustomers.ejs"), {
        customers: [],
        onlineOrders: [{
            id: "CODE-ORDER",
            paymentStatus: "awaiting_verification",
            paymentReference: "QGH7X2ABC1",
            customer: { name: "Guest", phone: "0712345678" },
            createdAt: "2026-12-09T10:00:00.000Z",
            total: 250,
            items: []
        }, {
            id: "PAID-ORDER",
            paymentStatus: "paid",
            customer: { name: "Paid Guest", phone: "0712345678", email: "paid@example.com" },
            createdAt: "2026-12-09T10:01:00.000Z",
            total: 250,
            items: []
        }],
        operator: { permissions: ["customers_view"] }
    });

    assert.match(adminHtml, /class="rowAction rowActionDanger payment-not-found" data-order-id="CODE-ORDER">Payment not found/);
    assert.match(staffHtml, /data-staff-payment-not-found="CODE-ORDER">Payment not found/);
    assert.match(staffHtml, /M-Pesa code: QGH7X2ABC1/);
    assert.match(adminHtml, /data-whatsapp-receipt data-order-id="PAID-ORDER"/);
    assert.match(staffHtml, /data-staff-whatsapp-receipt data-order-id="PAID-ORDER"/);
    assert.match(adminHtml, /https:\/\/api\.whatsapp\.com\/send\/\?phone=\$\{phone\}&text=\$\{encodeURIComponent\(message\)\}&type=phone_number&app_absent=0/);
    assert.match(staffHtml, /https:\/\/api\.whatsapp\.com\/send\/\?phone=\$\{phone\}&text=\$\{encodeURIComponent\(message\)\}&type=phone_number&app_absent=0/);
    assert.match(adminHtml, /window\.location\.href = `https:\/\/api\.whatsapp\.com/);
    assert.match(staffHtml, /window\.location\.href = `https:\/\/api\.whatsapp\.com/);
    assert.doesNotMatch(adminHtml, /window\.open\(`https:\/\/api\.whatsapp\.com/);
    assert.doesNotMatch(staffHtml, /window\.open\(`https:\/\/api\.whatsapp\.com/);
    assert.match(adminHtml, /meta\[name="public-app-url"\].*window\.location\.origin/);
    assert.match(staffHtml, /meta\[name="public-app-url"\].*window\.location\.origin/);
    assert.match(adminHtml, /new URL\(`\/pre\/orders\/\$\{encodeURIComponent\(orderId\)\}\/receipt\.pdf`, publicAppOrigin\)\.href/);
    assert.match(staffHtml, /new URL\(`\/pre\/orders\/\$\{encodeURIComponent\(orderId\)\}\/receipt\.pdf`, publicAppOrigin\)\.href/);
});

test("POS presents receipt links as visible receipt buttons", async () => {
    const script = await fs.readFile(path.join(viewsDirectory, "admin", "includes", "pos-script.ejs"), "utf8");
    const styles = await fs.readFile(path.join(__dirname, "..", "public", "styles", "css", "admin.css"), "utf8");

    assert.match(script, /function appendReceiptButton\(container, url\)/);
    assert.equal((script.match(/appendReceiptButton\(/g) || []).length, 3);
    assert.doesNotMatch(script, /link\.target\s*=\s*"_blank"/);
    assert.doesNotMatch(script, /window\.open\("about:blank", "_blank"\)/);
    assert.doesNotMatch(script, /searchParams\.set\("print", "1"\)/);
    assert.match(styles, /\.posReceiptButton\s*\{[^}]*min-height:\s*38px;[^}]*background:\s*#347b57;[^}]*color:\s*#fff;/s);
});

test("POS manual payment lookup accepts payer phone or receipt code", async () => {
    const html = await ejs.renderFile(path.join(viewsDirectory, "admin", "includes", "pos.ejs"), {
        products: [],
        workspaceBase: "/pre/staff"
    });

    assert.match(html, /name="c2bLookupType" id="posC2bLookupType"/);
    assert.match(html, /id="posC2bLookupType">\s*<option value="receipt">M-Pesa receipt code/);
    assert.match(html, /name="paymentPhone" id="posPaymentPhone"/);
    assert.match(html, /name="c2bReceipt" id="posC2bReceipt"/);
    assert.match(html, /id="syncC2bPayments" type="button">Sync Paybill now/);
    assert.match(html, /\/payments\/pull-sync/);
    assert.match(html, /name="additionalC2bReceipt2"/);
    assert.match(html, /name="additionalC2bReceipt3"/);
    assert.match(html, /name="balanceCashAmount"/);
    assert.match(html, /name="balanceMpesaAmount"/);
    assert.match(html, /Customer name \(shown on receipt, optional\)/);
});

test("admin staff activity panel displays a safe one-year audit trail", async () => {
    const html = await ejs.renderFile(path.join(viewsDirectory, "admin", "includes", "activityLogs.ejs"));

    assert.match(html, /Staff activity/);
    assert.match(html, /Records are kept for one year/);
    assert.match(html, /passwords, phone numbers, and payment codes are not stored/);
    assert.match(html, /\/pre\/admin\/activity-logs/);
});

test("storefront offers public browsing and shows account actions based on sign-in state", async () => {
    const viewPath = path.join(viewsDirectory, "client", "home.ejs");
    const guestHtml = await ejs.renderFile(viewPath, {
        products: [],
        isAuthenticated: false
    });
    const customerHtml = await ejs.renderFile(viewPath, {
        products: [],
        isAuthenticated: true
    });

    assert.match(guestHtml, /href="\/pre\/client\/login"/);
    assert.doesNotMatch(guestHtml, /href="\/pre\/orders"/);
    assert.match(guestHtml, /const isAuthenticated = false;/);
    assert.match(guestHtml, /window\.location\.href = "\/pre\/checkout"/);
    assert.match(customerHtml, /href="\/pre\/orders"/);
    assert.match(customerHtml, /const isAuthenticated = true;/);
});

test("mobile storefront navigation shows the account action label", async () => {
    const styles = await fs.readFile(path.join(__dirname, "..", "public", "styles", "css", "main.css"), "utf8");
    const mobileStyles = styles.slice(styles.lastIndexOf("@media (max-width: 700px)"));

    assert.match(mobileStyles, /\.navActions \.accountAction\{\s*display:\s*flex;/);
    assert.match(mobileStyles, /\.accountAction span\{\s*display:\s*inline;/);
});

test("client sign-in and sign-up forms preserve a checkout return path", async () => {
    const loginHtml = await ejs.renderFile(path.join(viewsDirectory, "client", "login.ejs"), {
        error: null,
        next: "/pre/checkout"
    });
    const signupHtml = await ejs.renderFile(path.join(viewsDirectory, "client", "signup.ejs"), {
        error: null,
        next: "/pre/checkout"
    });

    assert.match(loginHtml, /name="next" value="\/pre\/checkout"/);
    assert.match(loginHtml, /\/pre\/client\/signup\?next=%2Fpre%2Fcheckout/);
    assert.match(signupHtml, /name="next" value="\/pre\/checkout"/);
    assert.match(signupHtml, /\/pre\/client\/login\?next=%2Fpre%2Fcheckout/);
});

test("product cards show stock and expose the limit used by the shopping bag", async () => {
    const html = await ejs.renderFile(path.join(viewsDirectory, "client", "includes", "productCard.ejs"), {
        product: {
            id: "PB-TEST-1",
            name: "Test lotion",
            category: "body",
            description: "Daily care",
            price: 250,
            stock: 3,
            images: []
        }
    });

    assert.match(html, /data-stock="3"/);
    assert.match(html, /<p class="productStock"><strong>3<\/strong> available<\/p>/);
});

test("product cards show the sale price beside the regular price", async () => {
    const html = await ejs.renderFile(path.join(viewsDirectory, "client", "includes", "productCard.ejs"), {
        product: {
            id: "PB-TEST-SALE",
            name: "Sale lotion",
            category: "body",
            description: "Daily care",
            price: 500,
            salePrice: 400,
            saleDiscountAmount: 100,
            saleDiscountPercent: 20,
            stock: 3,
            images: []
        }
    });

    assert.match(html, /productOriginalPrice">KSh 500/);
    assert.match(html, /productSalePrice">KSh 400/);
    assert.match(html, /Save 20%/);
});

test("admin catalog provides per-product selection and bulk sale controls", async () => {
    const html = await ejs.renderFile(path.join(viewsDirectory, "admin", "includes", "products.ejs"), {
        products: [{
            id: "PB-TEST-SALE",
            name: "Sale lotion",
            category: "body",
            price: 500,
            salePrice: 400,
            saleDiscountAmount: 100,
            stock: 3
        }]
    });

    assert.match(html, /id="selectAllProducts"/);
    assert.match(html, /class="product-select" type="checkbox"/);
    assert.match(html, /id="bulkSaleType"/);
    assert.match(html, /id="applyBulkSale"/);
    assert.match(html, /KSh 500/);
    assert.match(html, /KSh 400/);
});
