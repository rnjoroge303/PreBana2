const crypto = require("node:crypto");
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

function getPhoneHash(phone){
    return crypto.createHash("sha256").update(phone).digest("hex");
}

function getPhoneFilter(phone){
    return {
        $or: [
            { phone },
            { phoneHash: getPhoneHash(phone) }
        ]
    };
}

function getExpectedAmount(amount){
    if (amount === undefined) return null;
    const expectedAmount = Number(amount);
    if (!Number.isFinite(expectedAmount) || expectedAmount <= 0){
        throw new Error("A positive sale amount is required to match an M-Pesa payment.");
    }
    return expectedAmount;
}

async function getPaymentsCollection(){
    const db = await getDb();
    return db.collection(collectionName);
}

async function recordPayment(payment){
    const receipt = normalizeReceipt(payment.receipt);
    const phone = normalizePhone(payment.phone);
    const rawPhoneHash = String(payment.phoneHash || "").trim();
    const phoneHash = rawPhoneHash
        ? /^[a-f0-9]{64}$/i.test(rawPhoneHash)
            ? rawPhoneHash.toLowerCase()
            : null
        : null;
    const amount = Number(payment.amount);
    if (rawPhoneHash && !phoneHash){
        throw new Error("C2B payment phone hash must be a 64-character hexadecimal SHA-256 value.");
    }
    if (!/^[A-Z0-9]{6,20}$/.test(receipt)
        || (!phone && !phoneHash && payment.allowMissingPhone !== true)
        || !Number.isFinite(amount)
        || amount <= 0){
        throw new Error("C2B payment is missing a valid receipt, payer phone, or amount.");
    }

    const collection = await getPaymentsCollection();
    const document = {
        _id: receipt,
        receipt,
        phone,
        phoneHash,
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
    const unifiedCollection = (await getDb()).collection("mpesaPayments");
    await unifiedCollection.updateOne(
        { _id: receipt },
        { $setOnInsert: { ...document, source: "c2b" } },
        { upsert: true }
    );
    return collection.findOne({ _id: receipt });
}

async function findLatestUnredeemedC2bPayment(phone, amount, maxAmount){
    const normalizedPhone = normalizePhone(phone);
    if (!normalizedPhone){
        throw new Error("A valid payer phone is required to find an M-Pesa payment.");
    }
    const expectedAmount = getExpectedAmount(amount);

    const collection = await getPaymentsCollection();
    const filter = {
        ...getPhoneFilter(normalizedPhone),
        redeemedAt: null
    };
    if (expectedAmount !== null){
        filter.amount = getAmountFilter(expectedAmount);
    } else if (maxAmount !== undefined){
        const maximum = getExpectedAmount(maxAmount);
        if (maximum !== null){
            filter.amount = { $lte: maximum };
        }
    }
    const [payment] = await collection.find(filter)
        .sort({ paidAt: -1, _id: -1 })
        .limit(1)
        .toArray();
    return payment || null;
}

async function findLatestC2bPaymentByPhone(phone){
    const normalizedPhone = normalizePhone(phone);
    if (!normalizedPhone){
        throw new Error("A valid payer phone is required to find an M-Pesa payment.");
    }
    const [payment] = await (await getPaymentsCollection())
        .find(getPhoneFilter(normalizedPhone))
        .sort({ paidAt: -1, _id: -1 })
        .limit(1)
        .toArray();
    return payment || null;
}

async function findUnredeemedC2bPayment({ receipt, phone, query, amount, maxAmount } = {}){
    const expectedAmount = getExpectedAmount(amount);
    const submittedReceipt = String(receipt || "").trim();
    if (submittedReceipt){
        const normalizedReceipt = normalizeReceipt(submittedReceipt);
        if (!/^[A-Z0-9]{6,20}$/.test(normalizedReceipt)){
            throw new Error("Enter a valid M-Pesa transaction code to find a C2B payment.");
        }
        const filter = { _id: normalizedReceipt, redeemedAt: null };
        if (expectedAmount !== null) filter.amount = getAmountFilter(expectedAmount);
        else if (maxAmount !== undefined) filter.amount = { $lte: getExpectedAmount(maxAmount) };
        return (await getPaymentsCollection()).findOne(filter);
    }

    const submittedPhone = String(phone || "").trim();
    const submittedQuery = String(query || "").trim();
    const lookup = submittedPhone || submittedQuery;
    if (!lookup){
        throw new Error("Enter a payer phone number or M-Pesa transaction code to find a C2B payment.");
    }
    const normalizedPhone = normalizePhone(lookup);
    if (normalizedPhone){
        return findLatestUnredeemedC2bPayment(
            normalizedPhone,
            expectedAmount === null ? undefined : expectedAmount,
            maxAmount
        );
    }

    const normalizedReceipt = normalizeReceipt(lookup);
    if (!/^[A-Z0-9]{6,20}$/.test(normalizedReceipt)){
        throw new Error("Enter a valid Kenyan payer phone number or M-Pesa transaction code.");
    }
    const filter = { _id: normalizedReceipt, redeemedAt: null };
    if (expectedAmount !== null) filter.amount = getAmountFilter(expectedAmount);
    return (await getPaymentsCollection()).findOne(filter);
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
        filter.$or = [
            { phone: normalizedPhone },
            { phoneHash: getPhoneHash(normalizedPhone) }
        ];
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
    const redeemedBy = String(orderId || "").trim();
    if (!/^[A-Z0-9]{6,20}$/.test(normalizedReceipt)
        || !normalizedPhone
        || !Number.isFinite(expectedAmount)
        || expectedAmount <= 0
        || !redeemedBy){
        return null;
    }
    const collection = await getPaymentsCollection();
    const result = await collection.updateOne({
        _id: normalizedReceipt,
        ...getPhoneFilter(normalizedPhone),
        amount: getAmountFilter(expectedAmount),
        redeemedAt: null
    }, {
        $set: {
            redeemedAt: new Date().toISOString(),
            redeemedBy
        }
    });
    if (!result.matchedCount) return null;
    const payment = await collection.findOne({ _id: normalizedReceipt });
    if (payment){
        const redeemedAt = payment.redeemedAt;
        await (await getDb()).collection("mpesaPayments").updateOne(
            { _id: normalizedReceipt },
            { $set: { redeemedAt, redeemedBy } }
        );
    }
    return payment;
}

async function redeemPaymentByReceipt(receipt, amount, orderId){
    const normalizedReceipt = normalizeReceipt(receipt);
    const expectedAmount = Number(amount);
    const redeemedBy = String(orderId || "").trim();
    if (!/^[A-Z0-9]{6,20}$/.test(normalizedReceipt)
        || !Number.isFinite(expectedAmount)
        || expectedAmount <= 0
        || !redeemedBy){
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
            redeemedBy
        }
    });
    if (!result.matchedCount) return null;
    const payment = await collection.findOne({ _id: normalizedReceipt });
    if (payment){
        await (await getDb()).collection("mpesaPayments").updateOne(
            { _id: normalizedReceipt },
            { $set: { redeemedAt: payment.redeemedAt, redeemedBy } }
        );
    }
    return payment;
}

async function redeemPaymentForOrder(receipt, orderId){
    const normalizedReceipt = normalizeReceipt(receipt);
    const redeemedBy = String(orderId || "").trim();
    if (!/^[A-Z0-9]{6,20}$/.test(normalizedReceipt) || !redeemedBy){
        throw new Error("A valid M-Pesa transaction code and order ID are required.");
    }

    const collection = await getPaymentsCollection();
    const redeemedAt = new Date().toISOString();
    await collection.updateOne({
        _id: normalizedReceipt,
        redeemedAt: null
    }, {
        $set: { redeemedAt, redeemedBy }
    });
    const payment = await collection.findOne({ _id: normalizedReceipt });
    if (!payment || payment.redeemedBy !== redeemedBy){
        return null;
    }
    await (await getDb()).collection("mpesaPayments").updateOne(
        { _id: normalizedReceipt },
        { $set: { redeemedAt: payment.redeemedAt, redeemedBy } }
    );
    return payment;
}

async function releasePayment(receipt, orderId){
    const collection = await getPaymentsCollection();
    const normalizedReceipt = normalizeReceipt(receipt);
    await collection.updateOne({
        _id: normalizedReceipt,
        redeemedBy: String(orderId)
    }, {
        $set: { redeemedAt: null, redeemedBy: null }
    });
    await (await getDb()).collection("mpesaPayments").updateOne({
        _id: normalizedReceipt,
        redeemedBy: String(orderId)
    }, {
        $set: { redeemedAt: null, redeemedBy: null }
    });
}

module.exports = {
    findC2bPaymentByReceipt,
    findLatestC2bPaymentByPhone,
    findLatestUnredeemedC2bPayment,
    findUnredeemedC2bPayment,
    listC2bPayments,
    recordPayment,
    redeemPayment,
    redeemPaymentByReceipt,
    redeemPaymentForOrder,
    releasePayment
};
