const { getDb } = require("../db/db");

const collectionName = "mpesaPayments";
const receivedPaymentsPageSize = 50;

async function getPaymentsCollection(){
    const db = await getDb();
    return db.collection(collectionName);
}

function normalizeReceipt(value){
    return String(value || "").trim().toUpperCase();
}

function normalizePhone(value){
    let digits = String(value || "").replace(/\D/g, "");
    if (digits.startsWith("0")) digits = `254${digits.slice(1)}`;
    if (digits.startsWith("7") || digits.startsWith("1")) digits = `254${digits}`;
    return /^254[17]\d{8}$/.test(digits) ? digits : null;
}

async function recordPayment(payment){
    const receipt = normalizeReceipt(payment.receipt);
    const phone = normalizePhone(payment.phone);
    const amount = Number(payment.amount);
    const source = String(payment.source || "unknown");
    const allowMissingPhone = source === "c2b" && payment.allowMissingPhone === true;
    if (!/^[A-Z0-9]{6,20}$/.test(receipt)
        || (!phone && !allowMissingPhone)
        || !Number.isFinite(amount)
        || amount <= 0){
        throw new Error("M-Pesa payment is missing a valid receipt, payer phone, or amount.");
    }

    const collection = await getPaymentsCollection();
    const document = {
        _id: receipt,
        receipt,
        phone,
        amount,
        source,
        accountReference: String(payment.accountReference || "").slice(0, 100) || null,
        payerName: String(payment.payerName || "").trim().slice(0, 100) || null,
        paidAt: payment.paidAt || new Date().toISOString(),
        redeemedAt: null,
        redeemedBy: null
    };
    await collection.updateOne(
        { _id: receipt },
        { $setOnInsert: document },
        { upsert: true }
    );
    return collection.findOne({ _id: receipt });
}

async function findPayment(receipt){
    const collection = await getPaymentsCollection();
    return collection.findOne({ _id: normalizeReceipt(receipt) });
}

async function findLatestUnredeemedC2bPayment(phone, amount){
    const normalizedPhone = normalizePhone(phone);
    if (!normalizedPhone){
        throw new Error("A valid payer phone is required to find an M-Pesa payment.");
    }
    const expectedAmount = amount === undefined ? null : Number(amount);
    if (expectedAmount !== null && (!Number.isFinite(expectedAmount) || expectedAmount <= 0)){
        throw new Error("A positive sale amount is required to match an M-Pesa payment.");
    }

    const collection = await getPaymentsCollection();
    const filter = {
        phone: normalizedPhone,
        source: "c2b",
        redeemedAt: null
    };
    if (expectedAmount !== null){
        const amountInCents = Math.round(expectedAmount * 100);
        filter.amount = {
            $gte: (amountInCents - 0.5) / 100,
            $lt: (amountInCents + 0.5) / 100
        };
    }
    const [payment] = await collection.find(filter)
        .sort({ paidAt: -1, _id: -1 })
        .limit(1)
        .toArray();
    return payment || null;
}

async function listC2bPayments({ page = 1, phone, receipt } = {}){
    const pageNumber = Number(page);
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 10000){
        throw new Error("Payment list page is invalid.");
    }
    const filter = { source: "c2b" };
    if (phone){
        const normalizedPhone = normalizePhone(phone);
        if (!normalizedPhone){
            throw new Error("A valid payer phone is required to search payments.");
        }
        filter.phone = normalizedPhone;
    }
    if (receipt){
        const normalizedReceipt = normalizeReceipt(receipt);
        if (!/^[A-Z0-9]{6,20}$/.test(normalizedReceipt)){
            throw new Error("Enter a valid M-Pesa transaction code to search payments.");
        }
        filter.receipt = normalizedReceipt;
    }

    const collection = await getPaymentsCollection();
    const results = await collection.find(filter)
        .sort({ paidAt: -1, _id: -1 })
        .skip((pageNumber - 1) * receivedPaymentsPageSize)
        .limit(receivedPaymentsPageSize + 1)
        .toArray();
    return {
        payments: results.slice(0, receivedPaymentsPageSize),
        hasMore: results.length > receivedPaymentsPageSize,
        page: pageNumber
    };
}

async function redeemPayment(receipt, phone, amount, orderId){
    const normalizedReceipt = normalizeReceipt(receipt);
    const normalizedPhone = normalizePhone(phone);
    const expectedAmount = Number(amount);
    if (!normalizedPhone || !Number.isFinite(expectedAmount)){
        return null;
    }
    const collection = await getPaymentsCollection();
    const result = await collection.updateOne({
        _id: normalizedReceipt,
        phone: normalizedPhone,
        amount: expectedAmount,
        redeemedAt: null
    }, {
        $set: {
            redeemedAt: new Date().toISOString(),
            redeemedBy: String(orderId)
        }
    });
    return result.matchedCount ? collection.findOne({ _id: normalizedReceipt }) : null;
}

async function releasePayment(receipt, orderId){
    const collection = await getPaymentsCollection();
    await collection.updateOne({
        _id: normalizeReceipt(receipt),
        redeemedBy: String(orderId)
    }, {
        $set: { redeemedAt: null, redeemedBy: null }
    });
}

module.exports = {
    findPayment,
    findLatestUnredeemedC2bPayment,
    listC2bPayments,
    normalizePhone,
    normalizeReceipt,
    recordPayment,
    redeemPayment,
    releasePayment
};
