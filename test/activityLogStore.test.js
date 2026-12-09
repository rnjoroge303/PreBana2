const assert = require("node:assert/strict");
const test = require("node:test");
const { createFakeMongo } = require("../test-support/fakeMongo");

function installActivityLogStore(){
    const storePath = require.resolve("../src/models/activityLogStore");
    const dbPath = require.resolve("../src/db/db");
    const previousStore = require.cache[storePath];
    const previousDb = require.cache[dbPath];
    const mongo = createFakeMongo();
    require.cache[dbPath] = {
        id: dbPath,
        filename: dbPath,
        loaded: true,
        exports: mongo
    };
    delete require.cache[storePath];
    return {
        store: require(storePath),
        mongo,
        restore(){
            delete require.cache[storePath];
            delete require.cache[dbPath];
            if (previousStore) require.cache[storePath] = previousStore;
            if (previousDb) require.cache[dbPath] = previousDb;
        }
    };
}

test("staff activity records are sanitized, newest-first, and capped at 100", async () => {
    const dependencies = installActivityLogStore();
    try{
        for (let index = 0; index < 105; index += 1){
            await dependencies.store.recordActivity({
                actorId: `staff-${index}`,
                actorEmail: `STAFF${index}@example.com`,
                action: "view",
                method: "GET",
                path: `/pre/staff/products/${index}`,
                statusCode: 200,
                paymentCode: "SECRET-CODE",
                customerPhone: "254700000000",
                body: { password: "must-not-be-saved" },
                createdAt: new Date(2026, 0, index + 1)
            });
        }

        const collection = dependencies.mongo.collections.get("staffActivityLogs");
        const saved = await dependencies.store.listRecentActivity();
        assert.equal(collection.documents.size, 105);
        assert.equal(collection.indexes[0].options.expireAfterSeconds, 365 * 24 * 60 * 60);
        assert.deepEqual(collection.indexes[0].keys, { createdAt: 1 });
        assert.equal(saved.length, 100);
        assert.equal(saved[0].actorId, "staff-104");
        assert.equal(saved[0].actorEmail, "staff104@example.com");
        assert.equal(saved[0].path, "/pre/staff/products/104");
        assert.equal(Object.hasOwn(saved[0], "paymentCode"), false);
        assert.equal(Object.hasOwn(saved[0], "customerPhone"), false);
        assert.equal(Object.hasOwn(saved[0], "body"), false);
    } finally{
        dependencies.restore();
    }
});

test("staff activity records require an identified actor and route", async () => {
    const dependencies = installActivityLogStore();
    try{
        await assert.rejects(
            dependencies.store.recordActivity({ method: "GET", path: "/pre/staff" }),
            /requires an actor, method, and path/
        );
    } finally{
        dependencies.restore();
    }
});
