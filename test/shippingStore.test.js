const assert = require("node:assert/strict");
const test = require("node:test");
const { createFakeMongo } = require("../test-support/fakeMongo");

test("MongoDB shipping rates start with defaults and persist admin updates", async () => {
    const shippingStorePath = require.resolve("../src/models/shippingStore");
    const databasePath = require.resolve("../src/db/db");
    const previousShippingStore = require.cache[shippingStorePath];
    const previousDatabase = require.cache[databasePath];
    const mongo = createFakeMongo();
    require.cache[databasePath] = {
        id: databasePath,
        filename: databasePath,
        loaded: true,
        exports: mongo
    };
    delete require.cache[shippingStorePath];

    try {
        const shippingStore = require(shippingStorePath);
        const defaultRates = await shippingStore.readRates();
        assert.equal(defaultRates.Nairobi, 200);
        assert.equal(defaultRates.Mombasa, 0);

        const updatedRates = await shippingStore.updateRates({ Nairobi: 250, Mombasa: 75 });
        assert.deepEqual(updatedRates, shippingStore.normalizeRates({ Nairobi: 250, Mombasa: 75 }));
        assert.deepEqual(await shippingStore.readRates(), updatedRates);
    } finally {
        delete require.cache[shippingStorePath];
        delete require.cache[databasePath];
        if (previousShippingStore) require.cache[shippingStorePath] = previousShippingStore;
        if (previousDatabase) require.cache[databasePath] = previousDatabase;
    }
});
