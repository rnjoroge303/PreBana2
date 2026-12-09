const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const test = require("node:test");
const ejs = require("ejs");

const viewsDirectory = path.join(__dirname, "..", "src", "views");

test("checkout shows the order number while the M-Pesa prompt is pending", async () => {
    const html = await ejs.renderFile(path.join(viewsDirectory, "client", "checkout.ejs"), {
        products: [],
        customerEmail: "customer@example.com"
    });

    assert.match(html, /Order No <strong id="mpesaOrderNumber"><\/strong>/);
    assert.match(html, /Safaricom's PIN screen may show only the amount and payee/);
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
    assert.match(html, /C2B callback registration with Safaricom is a separate setup/);
    assert.doesNotMatch(html, /name="consumerSecret"[^>]*value=/);
});

test("admin orders allow deleting failed orders and show physical-sale receipt actions", async () => {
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
            }
        ]
    });

    assert.match(html, /Delete failed order/);
    assert.match(html, /class="rowAction order-receipt" data-order-id="PHYSICAL-PENDING" data-channel="physical" disabled/);
    assert.match(html, /Available after payment is confirmed/);
    assert.match(html, /data-order-row/);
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
    assert.match(guestHtml, /\/pre\/client\/login\?next=%2Fpre%2Fcheckout/);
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
