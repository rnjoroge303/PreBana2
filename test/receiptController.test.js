const assert = require("node:assert/strict");
const test = require("node:test");
const { buildThermalReceiptHtml, buildThermalReceiptPdf } = require("../src/controllers/receiptController");

test("admin receipt page offers thermal printing and an admin PDF download", async () => {
    const order = {
        id: "PB-20261124-ABC123",
        createdAt: "2026-11-24T00:00:00.000Z",
        paymentStatus: "pending",
        total: 10,
        mpesa: { payerName: "M-Pesa Payer" },
        paymentBreakdown: { c2bAmount: 6, cashAmount: 4, mpesaAmount: 0 },
        customer: { name: "Customer", phone: "+254700000000", address: "Nairobi" },
        items: [{ name: "Lotion", quantity: 1, lineTotal: 10 }]
    };
    const html = buildThermalReceiptHtml(order, {
        pdfUrl: "/pre/admin/orders/PB-20261124-ABC123/receipt.pdf",
        backUrl: "/pre/admin#accounts",
        backLabel: "Back to customers",
        customerUrl: "/pre/store",
        receiptTitle: "Parcel receipt"
    });

    assert.match(html, /@page \{ size: 80mm auto;/);
    assert.match(html, /window\.print\(\)/);
    assert.match(html, /Download PDF/);
    assert.match(html, /\/pre\/admin\/orders\/PB-20261124-ABC123\/receipt\.pdf/);
    assert.match(html, /\/pre\/admin#accounts/);
    assert.match(html, /Back to customers/);
    assert.match(html, /\/pre\/store/);
    assert.match(html, /Customer page/);
    assert.match(html, /Parcel receipt/);
    assert.doesNotMatch(html, /<span>Name<\/span><span>M-Pesa Payer<\/span>/);
    assert.match(html, /<span>M-Pesa phone<\/span><span>\+254700000000<\/span>/);
    assert.match(html, /<span>Recipient<\/span><span>Customer<\/span>/);
    assert.match(html, /PENDING/);
    assert.match(html, /Order total: KSh 10/);
    assert.match(html, /Payment breakdown/);
    assert.match(html, /M-Pesa \/ Redeem<\/span><strong>KSh 6/);
    assert.match(html, /Cash<\/span><strong>KSh 4/);

    assert.doesNotMatch(html, /window\.addEventListener\("load", \(\) => window\.print\(\)/);

    const pdf = await buildThermalReceiptPdf(order, { receiptTitle: "PARCEL RECEIPT" });
    assert.equal(pdf.subarray(0, 4).toString(), "%PDF");
});

test("receipt shows each redeemed M-Pesa transaction and returned change", () => {
    const html = buildThermalReceiptHtml({
        id: "PB-POS-20261216-ABC123",
        createdAt: "2026-12-16T00:00:00.000Z",
        paymentStatus: "paid",
        paymentMethod: "M-Pesa C2B + Cash",
        total: 250,
        paymentBreakdown: {
            c2bAmount: 300,
            c2bPayments: [
                { receipt: "C2BONE01", amount: 200 },
                { receipt: "C2BTWO02", amount: 100 }
            ],
            cashAmount: 0,
            mpesaAmount: 0,
            changeAmount: 50
        },
        items: []
    });

    assert.match(html, /M-Pesa C2BONE01<\/span><strong>KSh 200/);
    assert.match(html, /M-Pesa C2BTWO02<\/span><strong>KSh 100/);
    assert.match(html, /Change returned<\/span><strong>KSh 50/);
});

test("customer receipts itemize product sale savings and applied promo code", async () => {
    const order = {
        id: "PB-20261221-SALE01",
        createdAt: "2026-12-21T00:00:00.000Z",
        paymentStatus: "paid",
        subtotal: 1000,
        productDiscount: 200,
        discount: 50,
        promoCode: "SAVE5",
        shippingFee: 100,
        total: 850,
        items: [{
            name: "Lotion",
            quantity: 2,
            regularUnitPrice: 500,
            unitPrice: 400,
            regularLineTotal: 1000,
            productDiscount: 200,
            lineTotal: 800
        }]
    };

    const html = buildThermalReceiptHtml(order);
    assert.match(html, /Regular price: KSh 1,000 · Sale savings: KSh 200/);
    assert.match(html, /Product sale savings<\/span><strong>- KSh 200/);
    assert.match(html, /Promo code \(SAVE5\)<\/span><strong>- KSh 50/);
    assert.match(html, /Total paid: KSh 850/);

    const pdf = await buildThermalReceiptPdf(order);
    assert.equal(pdf.subarray(0, 4).toString(), "%PDF");
});
