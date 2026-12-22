const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");
const { createFakeMongo } = require("../test-support/fakeMongo");

function installPaymentStores(){
    const paymentStorePath = require.resolve("../src/models/paymentStore");
    const c2bPaymentStorePath = require.resolve("../src/models/c2bPaymentStore");
    const dbPath = require.resolve("../src/db/db");
    const previousModules = new Map([
        [paymentStorePath, require.cache[paymentStorePath]],
        [c2bPaymentStorePath, require.cache[c2bPaymentStorePath]],
        [dbPath, require.cache[dbPath]]
    ]);
    const fakeMongo = createFakeMongo();
    require.cache[dbPath] = {
        id: dbPath,
        filename: dbPath,
        loaded: true,
        exports: {
            getDb: fakeMongo.getDb,
            withMongoTransaction: fakeMongo.withMongoTransaction
        }
    };
    delete require.cache[paymentStorePath];
    delete require.cache[c2bPaymentStorePath];

    return {
        paymentStore: require(paymentStorePath),
        c2bPaymentStore: require(c2bPaymentStorePath),
        collections: fakeMongo.collections,
        restore(){
            for (const [modulePath, cachedModule] of previousModules){
                delete require.cache[modulePath];
                if (cachedModule) require.cache[modulePath] = cachedModule;
            }
        }
    };
}

test("C2B and STK payments are available in the unified payment collection", async () => {
    const dependencies = installPaymentStores();
    try{
        const stkPayment = await dependencies.paymentStore.recordPayment({
            receipt: "STKSEPARATE1",
            phone: "0712345678",
            amount: 250,
            source: "stk"
        });
        const c2bPayment = await dependencies.c2bPaymentStore.recordPayment({
            receipt: "C2BSEPARATE1",
            phone: "0712345678",
            amount: 250
        });

        assert.ok(await dependencies.collections.get("mpesaPayments").findOne({ _id: stkPayment.receipt }));
        assert.ok(await dependencies.collections.get("mpesaPayments").findOne({ _id: c2bPayment.receipt }));
        assert.ok(await dependencies.collections.get("c2bPayments").findOne({ _id: c2bPayment.receipt }));
        assert.equal(await dependencies.collections.get("c2bPayments").findOne({ _id: stkPayment.receipt }), null);
    } finally{
        dependencies.restore();
    }
});

test("C2B history can retain a payment without a usable phone but cannot match it by phone", async () => {
    const dependencies = installPaymentStores();
    try{
        const { c2bPaymentStore: store } = dependencies;
        const payment = await store.recordPayment({
            receipt: "C2BPHONELESS1",
            phone: null,
            amount: 125,
            allowMissingPhone: true
        });

        assert.equal(payment.phone, null);
        assert.equal((await store.listC2bPayments({ receipt: payment.receipt })).payments.length, 1);
        assert.equal(await store.findLatestUnredeemedC2bPayment("0712345678", 125), null);
        await assert.rejects(
            store.recordPayment({
                receipt: "C2BINVALID1",
                phone: null,
                amount: 125
            }),
            /valid receipt, payer phone, or amount/
        );
    } finally{
        dependencies.restore();
    }
});

test("C2B payments can be located and redeemed once by receipt without a phone", async () => {
    const dependencies = installPaymentStores();
    try{
        const { c2bPaymentStore: store } = dependencies;
        await store.recordPayment({
            receipt: "C2BLOOKUP01",
            phone: null,
            amount: 125,
            allowMissingPhone: true
        });

        const payment = await store.findC2bPaymentByReceipt("c2blookup01");
        assert.equal(payment.receipt, "C2BLOOKUP01");
        assert.equal(payment.phone, null);
        assert.equal((await store.findUnredeemedC2bPayment({
            query: "c2blookup01",
            amount: 125
        })).receipt, "C2BLOOKUP01");
        assert.equal(await store.redeemPaymentByReceipt(payment.receipt, 126, "sale-wrong-amount"), null);
        assert.equal((await store.findC2bPaymentByReceipt(payment.receipt)).redeemedAt, null);
        const redeemedPayment = await store.redeemPaymentByReceipt(payment.receipt, 125, "sale-1");
        assert.equal(redeemedPayment.redeemedBy, "sale-1");
        assert.equal(await store.redeemPaymentByReceipt(payment.receipt, 125, "sale-2"), null);
        await store.releasePayment(payment.receipt, "sale-1");
        assert.equal((await store.findC2bPaymentByReceipt(payment.receipt)).redeemedAt, null);
        assert.ok(await store.redeemPaymentByReceipt(payment.receipt, 125, "sale-2"));
    } finally{
        dependencies.restore();
    }
});

test("staff-confirmed C2B payments are also reserved against POS redemption", async () => {
    const dependencies = installPaymentStores();
    try{
        const { c2bPaymentStore: store, collections } = dependencies;
        await store.recordPayment({
            receipt: "C2BSTAFF01",
            phone: "0712345678",
            amount: 250
        });

        const redeemed = await store.redeemPaymentForOrder("C2BSTAFF01", "online-order-1");
        assert.equal(redeemed.redeemedBy, "online-order-1");
        assert.equal(
            (await collections.get("mpesaPayments").findOne({ _id: "C2BSTAFF01" })).redeemedBy,
            "online-order-1"
        );
        assert.equal(await store.redeemPaymentByReceipt("C2BSTAFF01", 250, "pos-sale-1"), null);
    } finally{
        dependencies.restore();
    }
});

test("C2B phone lookup matches a stored MSISDN hash and duplicate callbacks preserve redemption", async () => {
    const dependencies = installPaymentStores();
    try{
        const { c2bPaymentStore: store } = dependencies;
        const phoneHash = crypto.createHash("sha256").update("254712345678").digest("hex");
        const payment = await store.recordPayment({
            receipt: "C2BHASHLOOK1",
            phone: null,
            phoneHash,
            amount: 250,
            allowMissingPhone: true
        });
        assert.equal(payment.phoneHash, phoneHash);

        const found = await store.findUnredeemedC2bPayment({
            query: "0712345678",
            amount: 250
        });
        assert.equal(found.receipt, "C2BHASHLOOK1");
        assert.equal((await store.redeemPayment(
            found.receipt,
            "0712345678",
            250,
            "sale-hash"
        )).redeemedBy, "sale-hash");
        assert.equal(
            (await store.findLatestC2bPaymentByPhone("0712345678")).redeemedBy,
            "sale-hash"
        );

        await store.recordPayment({
            receipt: "C2BHASHLOOK1",
            phone: null,
            phoneHash: "cd".repeat(32),
            amount: 500,
            allowMissingPhone: true
        });
        const duplicate = await store.findC2bPaymentByReceipt("C2BHASHLOOK1");
        assert.equal(duplicate.amount, 250);
        assert.equal(duplicate.phoneHash, phoneHash);
        assert.equal(duplicate.redeemedBy, "sale-hash");
        assert.ok(duplicate.redeemedAt);
    } finally{
        dependencies.restore();
    }
});

test("phone lookup selects the newest unredeemed C2B payment matching sale cents", async () => {
    const dependencies = installPaymentStores();
    try{
        const { c2bPaymentStore: store } = dependencies;
        await store.recordPayment({
            receipt: "C2BOLDER1",
            phone: "0712345678",
            amount: 4,
            paidAt: "2026-12-08T10:00:00.000Z"
        });
        await store.recordPayment({
            receipt: "C2BNEWER1",
            phone: "254712345678",
            amount: 4.001,
            paidAt: "2026-12-09T10:00:00.000Z"
        });
        await store.recordPayment({
            receipt: "C2BWRONG1",
            phone: "254712345678",
            amount: 5,
            paidAt: "2026-12-10T10:00:00.000Z"
        });

        const latest = await store.findLatestUnredeemedC2bPayment("0712345678", 4);
        assert.equal(latest.receipt, "C2BNEWER1");

        await store.redeemPayment(latest.receipt, latest.phone, latest.amount, "sale-1");
        const next = await store.findLatestUnredeemedC2bPayment("0712345678", 4);
        assert.equal(next.receipt, "C2BOLDER1");
    } finally{
        dependencies.restore();
    }
});

test("received C2B payments are searchable and paginated newest first", async () => {
    const dependencies = installPaymentStores();
    try{
        const { c2bPaymentStore: store } = dependencies;
        for (let index = 0; index < 51; index += 1){
            await store.recordPayment({
                receipt: `C2B${String(index).padStart(5, "0")}`,
                phone: "0712345678",
                amount: index + 1,
                paidAt: new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString()
            });
        }

        const firstPage = await store.listC2bPayments({
            page: 1,
            phone: "254712345678"
        });
        assert.equal(firstPage.payments.length, 50);
        assert.equal(firstPage.payments[0].receipt, "C2B00050");
        assert.equal(firstPage.hasMore, true);

        const secondPage = await store.listC2bPayments({
            page: 2,
            phone: "0712345678"
        });
        assert.equal(secondPage.payments.length, 1);
        assert.equal(secondPage.payments[0].receipt, "C2B00000");
        assert.equal(secondPage.hasMore, false);

        const receiptSearch = await store.listC2bPayments({
            page: 1,
            receipt: "c2b00010"
        });
        assert.equal(receiptSearch.payments.length, 1);
        assert.equal(receiptSearch.payments[0].receipt, "C2B00010");
    } finally{
        dependencies.restore();
    }
});
