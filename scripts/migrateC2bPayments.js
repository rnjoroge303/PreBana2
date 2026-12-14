require("dotenv").config();

const { getDb, getMongoClient } = require("../src/db/db");
const { normalizePhone, normalizeReceipt } = require("../src/models/paymentStore");

async function migrateLegacyC2bPayments(db){
    const unifiedCollection = db.collection("mpesaPayments");
    const c2bCollection = db.collection("c2bPayments");
    const legacyPayments = await unifiedCollection.find({ source: "c2b" }).toArray();
    const c2bPayments = await c2bCollection.find({}).toArray();
    let copiedCount = 0;

    for (const payment of legacyPayments){
        const receipt = normalizeReceipt(payment.receipt || payment._id);
        if (!/^[A-Z0-9]{6,20}$/.test(receipt)){
            throw new Error("A legacy C2B payment has an invalid receipt.");
        }
        const document = {
            ...payment,
            _id: receipt,
            receipt,
            phone: normalizePhone(payment.phone),
            source: "c2b",
            redeemedAt: payment.redeemedAt || null,
            redeemedBy: payment.redeemedBy || null
        };
        await c2bCollection.updateOne(
            { _id: receipt },
            { $setOnInsert: document },
            { upsert: true }
        );
        copiedCount += 1;
    }
    for (const payment of c2bPayments){
        const receipt = normalizeReceipt(payment.receipt || payment._id);
        if (!/^[A-Z0-9]{6,20}$/.test(receipt)){
            throw new Error("A C2B payment has an invalid receipt.");
        }
        const document = {
            ...payment,
            _id: receipt,
            receipt,
            phone: normalizePhone(payment.phone),
            source: "c2b",
            redeemedAt: payment.redeemedAt || null,
            redeemedBy: payment.redeemedBy || null
        };
        await unifiedCollection.updateOne(
            { _id: receipt },
            { $setOnInsert: document },
            { upsert: true }
        );
        copiedCount += 1;
    }

    return { copiedCount };
}

async function runMigration(){
    try{
        const db = await getDb();
        const result = await migrateLegacyC2bPayments(db);
        console.info(`Copied or verified ${result.copiedCount} C2B payment record(s) in c2bPayments and mpesaPayments. Original records were retained.`);
    } finally{
        await getMongoClient().close();
    }
}

if (require.main === module){
    runMigration().catch((error) => {
        console.error("C2B payment migration failed.", {
            errorName: error instanceof Error ? error.name : "UnknownError",
            errorCode: error && typeof error === "object" && error.code !== undefined
                ? String(error.code)
                : undefined,
            errorMessage: error instanceof Error ? error.message : "Unknown migration error."
        });
        process.exitCode = 1;
    });
}

module.exports = { migrateLegacyC2bPayments };
