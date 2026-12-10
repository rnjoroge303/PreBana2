const assert = require("node:assert/strict");
const test = require("node:test");
const { createFakeMongo } = require("../test-support/fakeMongo");
const { migrateLegacyC2bPayments } = require("../scripts/migrateC2bPayments");

test("legacy C2B migration is repeatable and preserves redemption state and source records", async () => {
    const fakeMongo = createFakeMongo();
    const db = await fakeMongo.getDb();
    const legacyCollection = db.collection("mpesaPayments");
    const c2bCollection = db.collection("c2bPayments");
    await legacyCollection.insertOne({
        _id: "C2BMIGRATE1",
        receipt: "C2BMIGRATE1",
        phone: "0712345678",
        amount: 150,
        source: "c2b",
        paidAt: "2026-12-09T10:00:00.000Z",
        redeemedAt: "2026-12-09T11:00:00.000Z",
        redeemedBy: "sale-1"
    });

    assert.deepEqual(await migrateLegacyC2bPayments(db), { copiedCount: 1 });
    const migratedPayment = await c2bCollection.findOne({ _id: "C2BMIGRATE1" });
    assert.equal(migratedPayment.phone, "254712345678");
    assert.equal(migratedPayment.redeemedAt, "2026-12-09T11:00:00.000Z");
    assert.equal(migratedPayment.redeemedBy, "sale-1");

    assert.deepEqual(await migrateLegacyC2bPayments(db), { copiedCount: 1 });
    assert.equal(await c2bCollection.countDocuments({}), 1);
    assert.equal(await legacyCollection.countDocuments({ source: "c2b" }), 1);
});
