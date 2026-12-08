const assert = require("node:assert/strict");
const test = require("node:test");
const { createFakeMongo } = require("../test-support/fakeMongo");

test("M-Pesa payments are normalized, matched, and redeemed only once", async () => {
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

    try {
        const paymentStore = require(storePath);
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
        delete require.cache[storePath];
        delete require.cache[dbPath];
        if (previousStore) require.cache[storePath] = previousStore;
        if (previousDb) require.cache[dbPath] = previousDb;
    }
});
