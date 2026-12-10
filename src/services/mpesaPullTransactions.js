const axios = require("axios");
const { getMpesaAccessToken } = require("../middleware/authMpesa");
const mpesaConfigStore = require("../models/mpesaConfigStore");
const paymentStore = require("../models/paymentStore");
const { getC2BShortCode } = require("./mpesaC2b");

const transactionWindowHours = 48;
const maxPages = 100;

function formatNairobiDate(date){
    const localDate = new Date(date.getTime() + (3 * 60 * 60 * 1000));
    const year = localDate.getUTCFullYear();
    const month = String(localDate.getUTCMonth() + 1).padStart(2, "0");
    const day = String(localDate.getUTCDate()).padStart(2, "0");
    const hour = String(localDate.getUTCHours()).padStart(2, "0");
    const minute = String(localDate.getUTCMinutes()).padStart(2, "0");
    const second = String(localDate.getUTCSeconds()).padStart(2, "0");
    return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
}

function getTransactionRows(data){
    const responseStatus = String(data?.ResponseStatus || data?.ResponseCode || "");
    if (responseStatus === "1001"){
        return [];
    }
    if (responseStatus && responseStatus !== "1000" && responseStatus !== "0"){
        throw new Error(`Safaricom Pull API returned status ${responseStatus}.`);
    }
    if (!Array.isArray(data?.Response)){
        throw new Error("Safaricom Pull API response did not contain a transaction list.");
    }
    return data.Response.flat(1).filter((row) => row && typeof row === "object" && !Array.isArray(row));
}

function getTransactionValue(transaction, fields){
    for (const field of fields){
        if (transaction[field] !== undefined && transaction[field] !== null){
            return transaction[field];
        }
    }
    return null;
}

function normalizePulledTransaction(transaction){
    const receipt = paymentStore.normalizeReceipt(getTransactionValue(transaction, [
        "transactionId",
        "transactionID",
        "TransID"
    ]));
    const phone = paymentStore.normalizePhone(getTransactionValue(transaction, [
        "msisdn",
        "MSISDN"
    ]));
    const amount = Number(getTransactionValue(transaction, [
        "amount",
        "TransAmount"
    ]));
    const rawPaidAt = getTransactionValue(transaction, [
        "trxDate",
        "transactionDate",
        "TransTime"
    ]);
    const paidAtDate = rawPaidAt ? new Date(rawPaidAt) : null;
    if (!/^[A-Z0-9]{6,20}$/.test(receipt)
        || !Number.isFinite(amount)
        || amount <= 0
        || !paidAtDate
        || Number.isNaN(paidAtDate.getTime())){
        return null;
    }

    return {
        receipt,
        phone,
        amount,
        paidAt: paidAtDate.toISOString(),
        accountReference: getTransactionValue(transaction, [
            "billreference",
            "billReference",
            "BillRefNumber"
        ]),
        payerName: getTransactionValue(transaction, [
            "sender",
            "payerName"
        ])
    };
}

async function requestTransactions({ config, shortCode, startDate, endDate, offset, accessToken }){
    const baseUrl = config.environment === "production"
        ? "https://api.safaricom.co.ke"
        : "https://sandbox.safaricom.co.ke";
    const response = await axios.post(
        `${baseUrl}/pulltransactions/v1/query`,
        {
            ShortCode: shortCode,
            StartDate: startDate,
            EndDate: endDate,
            OffSetValue: String(offset)
        },
        {
            headers: {
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json"
            },
            timeout: 20000
        }
    );
    return getTransactionRows(response.data);
}

async function syncC2bPullTransactions({ now = new Date() } = {}){
    if (!(now instanceof Date) || Number.isNaN(now.getTime())){
        throw new Error("A valid sync time is required.");
    }
    const config = await mpesaConfigStore.getActiveConfig();
    if (config.environment !== "production"){
        throw new Error("Scheduled Pull API reconciliation requires production M-Pesa settings.");
    }
    const shortCode = getC2BShortCode(config);
    if (!/^\d{5,12}$/.test(shortCode)){
        throw new Error("Configure the production business shortcode in owner M-Pesa settings.");
    }
    const accessToken = await getMpesaAccessToken(config);
    const endDate = formatNairobiDate(now);
    const startDate = formatNairobiDate(new Date(now.getTime() - transactionWindowHours * 60 * 60 * 1000));
    const seenReceipts = new Set();
    const seenPageSignatures = new Set();
    let offset = 0;
    let pageCount = 0;
    let processedCount = 0;
    let skippedCount = 0;

    while (pageCount < maxPages){
        const rows = await requestTransactions({
            config,
            shortCode,
            startDate,
            endDate,
            offset,
            accessToken
        });
        if (!rows.length){
            return { processedCount, skippedCount, pageCount, startDate, endDate };
        }

        const pageSignature = rows.map((row) => JSON.stringify(row)).join("\n");
        if (seenPageSignatures.has(pageSignature)){
            throw new Error("Safaricom Pull API pagination repeated a transaction page.");
        }
        seenPageSignatures.add(pageSignature);

        for (const row of rows){
            const transaction = normalizePulledTransaction(row);
            if (!transaction){
                skippedCount += 1;
                continue;
            }
            if (seenReceipts.has(transaction.receipt)){
                continue;
            }
            seenReceipts.add(transaction.receipt);
            await paymentStore.recordPayment({
                ...transaction,
                source: "c2b",
                allowMissingPhone: true
            });
            processedCount += 1;
        }

        pageCount += 1;
        offset += rows.length;
    }

    throw new Error("Safaricom Pull API exceeded the maximum page count.");
}

module.exports = {
    formatNairobiDate,
    getTransactionRows,
    normalizePulledTransaction,
    syncC2bPullTransactions
};
