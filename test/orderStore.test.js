const assert = require("node:assert/strict");
const test = require("node:test");
const { createFakeMongo } = require("../test-support/fakeMongo");

test("MongoDB order storage persists create, checkout updates, and deletes", async () => {
    const databasePath = require.resolve("../src/db/db");
    const orderStorePath = require.resolve("../src/models/orderStore");
    const previousDatabase = require.cache[databasePath];
    const previousOrderStore = require.cache[orderStorePath];
    const mongo = createFakeMongo();
    require.cache[databasePath] = {
        id: databasePath,
        filename: databasePath,
        loaded: true,
        exports: mongo
    };
    delete require.cache[orderStorePath];

    try {
        const orderStore = require(orderStorePath);
        const order = {
            id: "PB-TEST-ORDER",
            createdAt: "2026-11-24T00:00:00.000Z",
            paymentStatus: "pending",
            mpesa: { checkoutRequestId: "ws_CO_TEST" }
        };

        await orderStore.createOrder(order);
        assert.deepEqual(await orderStore.readOrders(), [order]);

        const updatedOrder = await orderStore.updateOrderByCheckoutRequest(
            "ws_CO_TEST",
            async (entry) => {
                await Promise.resolve();
                entry.paymentStatus = "paid";
                return entry;
            }
        );
        assert.equal(updatedOrder.paymentStatus, "paid");
        assert.equal((await orderStore.readOrders())[0].paymentStatus, "paid");

        await orderStore.createOrder({
            id: "PB-NEW-ONLINE",
            salesChannel: "online",
            seenBy: { admin: false, staff: false }
        });
        await orderStore.createOrder({
            id: "PB-PHYSICAL",
            salesChannel: "physical",
            seenBy: { admin: false, staff: false }
        });
        assert.equal(await orderStore.countUnseenOnlineOrders("admin"), 1);
        assert.equal(await orderStore.markOnlineOrdersSeen("staff"), 1);
        assert.equal(await orderStore.countUnseenOnlineOrders("staff"), 0);
        assert.equal(await orderStore.countUnseenOnlineOrders("admin"), 1);
        assert.equal(await orderStore.markOnlineOrdersSeen("admin"), 1);
        assert.equal(await orderStore.countUnseenOnlineOrders("admin"), 0);

        await orderStore.deleteOrder(order.id);
        await orderStore.deleteOrder("PB-NEW-ONLINE");
        await orderStore.deleteOrder("PB-PHYSICAL");
        assert.deepEqual(await orderStore.readOrders(), []);
    } finally {
        delete require.cache[orderStorePath];
        delete require.cache[databasePath];
        if (previousOrderStore) require.cache[orderStorePath] = previousOrderStore;
        if (previousDatabase) require.cache[databasePath] = previousDatabase;
    }
});
