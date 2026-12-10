const { getDb } = require("../db/db");
const { normalizePhone, normalizeReceipt } = require("./paymentStore");

const collectionName = "c2bPayments";
const receivedPaymentsPageSize = 50;

function getAmountFilter(amount){
    const amountInCents = Math.round(Number(amount) * 100);
    return {
        $gte: (amountInCents - 0.5) / 100,
        $lt: (amountInCents + 0.5) / 100
    };
}

async function getPaymentsCollection(){
    const db = await getDb();
    return db.collection(collectionName);
}

async function recordPayment(payment){
    const receipt = normalizeReceipt(payment.receipt);
    const phone = normalizePhone(payment.phone);
    const amount = Number(payment.amount);
    if (!/^[A-Z0-9]{6,20}$/.test(receipt)
        || (!phone && payment.allowMissingPhone !== true)
        || !Number.isFinite(amount)
        || amount <= 0){
        throw new Error("C2B payment is missing a valid receipt, payer phone, or amount.");
    }

    const collection = await getPaymentsCollection();
    const document = {
        _id: receipt,
        receipt,
        phone,
        amount,
        source: "c2b",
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
        redeemedAt: null
    };
    if (expectedAmount !== null){
        filter.amount = getAmountFilter(expectedAmount);
    }
    const [payment] = await collection.find(filter)
        .sort({ paidAt: -1, _id: -1 })
        .limit(1)
        .toArray();
    return payment || null;
}

async function findC2bPaymentByReceipt(receipt){
    const normalizedReceipt = normalizeReceipt(receipt);
    if (!/^[A-Z0-9]{6,20}$/.test(normalizedReceipt)){
        throw new Error("Enter a valid M-Pesa transaction code to find a C2B payment.");
    }
    const collection = await getPaymentsCollection();
    return collection.findOne({ _id: normalizedReceipt });
}

async function listC2bPayments({ page = 1, phone, receipt } = {}){
    const pageNumber = Number(page);
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > 10000){
        throw new Error("Payment list page is invalid.");
    }
    const filter = {};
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
        amount: getAmountFilter(expectedAmount),
        redeemedAt: null
    }, {
        $set: {
            redeemedAt: new Date().toISOString(),
            redeemedBy: String(orderId)
        }
    });
    return result.matchedCount ? collection.findOne({ _id: normalizedReceipt }) : null;
}

async function redeemPaymentByReceipt(receipt, amount, orderId){
    const normalizedReceipt = normalizeReceipt(receipt);
    const expectedAmount = Number(amount);
    if (!/^[A-Z0-9]{6,20}$/.test(normalizedReceipt)
        || !Number.isFinite(expectedAmount)
        || expectedAmount <= 0){
        throw new Error("A valid M-Pesa transaction code and positive sale amount are required to redeem a C2B payment.");
    }
    const collection = await getPaymentsCollection();
    const result = await collection.updateOne({
        _id: normalizedReceipt,
        amount: getAmountFilter(expectedAmount),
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
    findC2bPaymentByReceipt,
    findLatestUnredeemedC2bPayment,
    listC2bPayments,
    recordPayment,
    redeemPayment,
    redeemPaymentByReceipt,
    releasePayment
};
