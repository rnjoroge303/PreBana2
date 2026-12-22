const { getDb } = require("../db/db");

const collectionName = "mpesaPayments";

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
    const source = String(payment.source || "stk");
    if (!/^[A-Z0-9]{6,20}$/.test(receipt)
        || !phone
        || source !== "stk"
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

async function redeemVerifiedPayment(receipt, amount, orderId){
    const normalizedReceipt = normalizeReceipt(receipt);
    const expectedAmount = Number(amount);
    const redeemedBy = String(orderId || "").trim();
    if (!/^[A-Z0-9]{6,20}$/.test(normalizedReceipt)
        || !Number.isFinite(expectedAmount)
        || expectedAmount <= 0
        || !redeemedBy){
        throw new Error("A valid M-Pesa transaction code and positive order amount are required.");
    }

    const collection = await getPaymentsCollection();
    const redeemedAt = new Date().toISOString();
    const result = await collection.updateOne({
        _id: normalizedReceipt,
        redeemedAt: null
    }, {
        $set: { redeemedAt, redeemedBy }
    });
    if (result.matchedCount){
        return collection.findOne({ _id: normalizedReceipt });
    }

    const existing = await collection.findOne({ _id: normalizedReceipt });
    if (existing){
        if (existing.redeemedBy === redeemedBy){
            return existing;
        }
        throw new Error("This M-Pesa transaction code has already been redeemed.");
    }

    const payment = {
        _id: normalizedReceipt,
        receipt: normalizedReceipt,
        phone: null,
        amount: expectedAmount,
        source: "manual",
        accountReference: null,
        payerName: null,
        paidAt: redeemedAt,
        redeemedAt,
        redeemedBy
    };
    try {
        await collection.insertOne(payment);
        return payment;
    } catch (error) {
        if (error.code !== 11000) throw error;
        const duplicate = await collection.findOne({ _id: normalizedReceipt });
        if (duplicate?.redeemedBy === redeemedBy) return duplicate;
        throw new Error("This M-Pesa transaction code has already been redeemed.");
    }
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

async function redeemPaymentByReceipt(receipt, orderId){
    const normalizedReceipt = normalizeReceipt(receipt);
    const redeemedBy = String(orderId || "").trim();
    if (!/^[A-Z0-9]{6,20}$/.test(normalizedReceipt) || !redeemedBy){
        return null;
    }
    const collection = await getPaymentsCollection();
    const result = await collection.updateOne({
        _id: normalizedReceipt,
        redeemedAt: null
    }, {
        $set: {
            redeemedAt: new Date().toISOString(),
            redeemedBy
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

async function listPayments({ page = 1, phone, receipt } = {}){
    const pageNumber = Number(page);
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 10000){
        throw new Error("Payment list page is invalid.");
    }
    const collection = await getPaymentsCollection();
    const filter = {};
    if (phone){
        filter.phone = normalizePhone(phone);
    }
    if (receipt){
        filter.receipt = normalizeReceipt(receipt);
    }
    const pageSize = 50;
    const results = await collection.find(filter)
        .sort({ paidAt: -1, _id: -1 })
        .skip((pageNumber - 1) * pageSize)
        .limit(pageSize + 1)
        .toArray();
    return {
        payments: results.slice(0, pageSize),
        hasMore: results.length > pageSize,
        page: pageNumber
    };
}

module.exports = {
    findPayment,
    listPayments,
    normalizePhone,
    normalizeReceipt,
    recordPayment,
    redeemPayment,
    redeemPaymentByReceipt,
    redeemVerifiedPayment,
    releasePayment
};
