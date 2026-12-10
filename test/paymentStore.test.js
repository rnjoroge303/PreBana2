const assert = require("node:assert/strict");
const test = require("node:test");
const { createFakeMongo } = require("../test-support/fakeMongo");

function installPaymentStore(){
    const storePath = require.resolve("../src/models/paymentStore");
    const dbPath = require.resolve("../src/db/db");
    const previousStore = require.cache[storePath];
    const previousDb = require.cache[dbPath];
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
    delete require.cache[storePath];

    return {
        store: require(storePath),
        restore(){
            delete require.cache[storePath];
            delete require.cache[dbPath];
            if (previousStore) require.cache[storePath] = previousStore;
            if (previousDb) require.cache[dbPath] = previousDb;
        }
    };
}

test("M-Pesa payments are normalized, matched, and redeemed only once", async () => {
    const dependencies = installPaymentStore();
    try {
        const paymentStore = dependencies.store;
        const saved = await paymentStore.recordPayment({
            receipt: " abc12345 ",
            phone: "0712345678",
            amount: 250,
            source: "c2b"
        });
        assert.equal(saved.phone, "254712345678");
        assert.equal(saved.receipt, "ABC12345");
        assert.equal(await paymentStore.redeemPayment("ABC12345", "254712345678", 251, "sale-1"), null);
        assert.equal(await paymentStore.redeemPayment("ABC12345", "0700000000", 250, "sale-1"), null);
        assert.ok(await paymentStore.redeemPayment("ABC12345", "0712345678", 250, "sale-1"));
        assert.equal(await paymentStore.redeemPayment("ABC12345", "0712345678", 250, "sale-2"), null);

        await paymentStore.releasePayment("ABC12345", "sale-1");
        assert.ok(await paymentStore.redeemPayment("ABC12345", "0712345678", 250, "sale-2"));
    } finally {
        dependencies.restore();
    }
});

test("phone lookup selects the newest unredeemed C2B payment matching sale cents", async () => {
    const dependencies = installPaymentStore();
    try{
        const { store } = dependencies;
        await store.recordPayment({
            receipt: "C2BOLDER1",
            phone: "0712345678",
            amount: 4,
            source: "c2b",
            paidAt: "2026-12-08T10:00:00.000Z"
        });
        await store.recordPayment({
            receipt: "C2BNEWER1",
            phone: "254712345678",
            amount: 4.001,
            source: "c2b",
            paidAt: "2026-12-09T10:00:00.000Z"
        });
        await store.recordPayment({
            receipt: "C2BWRONG1",
            phone: "254712345678",
            amount: 5,
            source: "c2b",
            paidAt: "2026-12-10T10:00:00.000Z"
        });
        await store.recordPayment({
            receipt: "STKNEWER1",
            phone: "254712345678",
            amount: 4,
            source: "stk",
            paidAt: "2026-12-11T10:00:00.000Z"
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
    const dependencies = installPaymentStore();
    try{
        const { store } = dependencies;
        for (let index = 0; index < 51; index += 1){
            await store.recordPayment({
                receipt: `C2B${String(index).padStart(5, "0")}`,
                phone: "0712345678",
                amount: index + 1,
                source: "c2b",
                paidAt: new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString()
            });
        }
        await store.recordPayment({
            receipt: "STK000001",
            phone: "0712345678",
            amount: 99,
            source: "stk",
            paidAt: "2026-12-20T00:00:00.000Z"
        });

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

test("pulled C2B payments with unavailable phone numbers remain in history but cannot be phone-matched", async () => {
    const dependencies = installPaymentStore();
    try{
        const { store } = dependencies;
        const payment = await store.recordPayment({
            receipt: "C2BPULLED1",
            phone: "2547******78",
            amount: 125,
            source: "c2b",
            allowMissingPhone: true,
            paidAt: "2026-12-10T00:00:00.000Z"
        });

        assert.equal(payment.phone, null);
        assert.equal((await store.listC2bPayments({ receipt: payment.receipt })).payments.length, 1);
        assert.equal(await store.findLatestUnredeemedC2bPayment("0712345678", 125), null);
        await assert.rejects(
            store.recordPayment({
                receipt: "C2BINVALID1",
                phone: "2547******78",
                amount: 125,
                source: "c2b"
            }),
            /valid receipt, payer phone, or amount/
        );
    } finally{
        dependencies.restore();
    }
});
