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

test("STK payments are normalized, matched, and redeemed only once", async () => {
    const dependencies = installPaymentStore();
    try {
        const paymentStore = dependencies.store;
        const saved = await paymentStore.recordPayment({
            receipt: " stkabc123 ",
            phone: "0712345678",
            amount: 250,
            source: "stk"
        });
        assert.equal(saved.phone, "254712345678");
        assert.equal(saved.receipt, "STKABC123");
        assert.equal(await paymentStore.redeemPayment("STKABC123", "254712345678", 251, "sale-1"), null);
        assert.equal(await paymentStore.redeemPayment("STKABC123", "0700000000", 250, "sale-1"), null);
        assert.ok(await paymentStore.redeemPayment("STKABC123", "0712345678", 250, "sale-1"));
        assert.equal(await paymentStore.redeemPayment("STKABC123", "0712345678", 250, "sale-2"), null);

        await paymentStore.releasePayment("STKABC123", "sale-1");
        assert.ok(await paymentStore.redeemPayment("STKABC123", "0712345678", 250, "sale-2"));
        await paymentStore.releasePayment("STKABC123", "sale-2");
        assert.ok(await paymentStore.redeemPaymentByReceipt("STKABC123", "sale-3"));
    } finally {
        dependencies.restore();
    }
});

test("staff-confirmed M-Pesa codes are persisted and cannot be redeemed by another order", async () => {
    const dependencies = installPaymentStore();
    try {
        const paymentStore = dependencies.store;
        const saved = await paymentStore.redeemVerifiedPayment(" manual123 ", 250, "order-1");
        assert.equal(saved.source, "manual");
        assert.equal(saved.redeemedBy, "order-1");
        assert.ok(saved.redeemedAt);
        assert.equal((await paymentStore.findPayment("MANUAL123")).redeemedBy, "order-1");

        await assert.rejects(
            paymentStore.redeemVerifiedPayment("MANUAL123", 250, "order-2"),
            /already been redeemed/
        );
        assert.equal(
            (await paymentStore.redeemVerifiedPayment("MANUAL123", 250, "order-1")).redeemedBy,
            "order-1"
        );
    } finally {
        dependencies.restore();
    }
});
