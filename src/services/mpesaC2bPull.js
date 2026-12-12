const axios = require("axios");
const mpesaConfigStore = require("../models/mpesaConfigStore");
const c2bPaymentStore = require("../models/c2bPaymentStore");
const { getMpesaAccessToken } = require("../middleware/authMpesa");
const { getC2BCallbackToken } = require("./mpesaC2b");

function createPullError(message, statusCode = 502){
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
}

function normalizeNominatedNumber(value){
    let digits = String(value || "").trim().replace(/\D/g, "");
    if (digits.startsWith("0")) digits = `254${digits.slice(1)}`;
    if (digits.startsWith("7") || digits.startsWith("1")) digits = `254${digits}`;
    return /^254[17]\d{8}$/.test(digits) ? digits : "";
}

function getPullShortCode(config){
    if (config.environment === "production"){
        return config.accountType === "till"
            ? String(config.tillNumber || "").trim()
            : String(config.shortCode || "").trim();
    }
    return String(config.c2bSandboxShortCode || "").trim() || "600984";
}

function formatEatDate(date){
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Africa/Nairobi",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
        hourCycle: "h23"
    }).formatToParts(date).reduce((values, part) => {
        if (part.type !== "literal") values[part.type] = part.value;
        return values;
    }, {});
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

function parseEatDate(value){
    const text = String(value || "").trim();
    if (!text) return null;
    if (/^\d{4}-\d{2}-\d{2}T/.test(text)){
        const parsed = new Date(text);
        return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
    }
    const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(:\d{2})?$/.exec(text);
    if (!match) return null;
    const utc = new Date(Date.UTC(
        Number(match[1]),
        Number(match[2]) - 1,
        Number(match[3]),
        Number(match[4]) - 3,
        Number(match[5]),
        Number(match[6] ? match[6].slice(1) : "0")
    ));
    return Number.isNaN(utc.getTime()) ? null : utc.toISOString();
}

function flattenTransactions(response){
    const nested = response?.Response ?? response?.Transaction;
    if (!Array.isArray(nested)) return [];
    return nested.flat().filter((item) => item && typeof item === "object");
}

async function registerPullTransactions(){
    const config = await mpesaConfigStore.getActiveConfig();
    if (config.environment !== "production"){
        throw createPullError("Pull Transactions is production-only. Register it only after configuring the live Production shortcode.", 400);
    }
    const shortCode = getPullShortCode(config);
    const nominatedNumber = normalizeNominatedNumber(config.nominatedNumber);
    if (!/^\d{5,12}$/.test(shortCode)
        || !nominatedNumber
        || !config.consumerKey
        || !config.consumerSecret){
        throw createPullError("Configure the Pull shortcode, nominated Safaricom MSISDN, and Daraja credentials.", 400);
    }

    const callbackToken = getC2BCallbackToken(config);
    if (!callbackToken){
        throw createPullError("Configure MPESA_C2B_CALLBACK_TOKEN before registering Pull Transactions.", 400);
    }
    let callbackBase;
    try{
        callbackBase = new URL(String(process.env.MPESA_CALLBACK_URL || ""));
    } catch{
        throw createPullError("Configure MPESA_CALLBACK_URL with the public HTTPS address of this app.", 400);
    }
    if (callbackBase.protocol !== "https:"){
        throw createPullError("MPESA_CALLBACK_URL must use HTTPS for Pull Transactions.", 400);
    }

    const environment = config.environment === "production" ? "production" : "sandbox";
    const baseUrl = environment === "production"
        ? "https://api.safaricom.co.ke"
        : "https://sandbox.safaricom.co.ke";
    let accessToken;
    try{
        accessToken = await getMpesaAccessToken(config);
    } catch(error){
        throw createPullError(
            error.response?.data?.errorMessage
                || "Could not obtain a Safaricom access token for Pull Transactions.",
            502
        );
    }

    const callbackUrl = new URL(
        `/api/c2b/confirmation/${encodeURIComponent(callbackToken)}`,
        callbackBase.origin
    ).toString();
    try{
        const response = await axios.post(
            `${baseUrl}/pulltransactions/v1/register`,
            {
                ShortCode: String(shortCode),
                RequestType: "Pull",
                NominatedNumber: nominatedNumber,
                CallBackURL: callbackUrl
            },
            {
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    "Content-Type": "application/json"
                },
                timeout: 15000
            }
        );
        const status = String(response.data?.ResponseStatus ?? response.data?.["Response Status"] ?? "");
        if (!["1000", "1001"].includes(status)){
            throw createPullError(
                String(response.data?.ResponseDescription || response.data?.["Response Description"] || "Safaricom did not accept Pull Transactions registration."),
                502
            );
        }
        return {
            environment,
            shortCode,
            alreadyRegistered: status === "1001",
            responseDescription: String(response.data?.ResponseDescription || response.data?.["Response Description"] || "Pull Transactions registered."),
            requestId: String(response.data?.ResponseRefID || "")
        };
    } catch(error){
        if (error.statusCode) throw error;
        throw createPullError(
            error.response?.data?.errorMessage
                || error.response?.data?.ResponseDescription
                || "Could not register Pull Transactions with Safaricom.",
            502
        );
    }
}

async function syncPullTransactions(){
    const config = await mpesaConfigStore.getActiveConfig();
    if (config.environment !== "production"){
        throw createPullError("Pull Transactions is production-only. Configure Production before scheduling reconciliation.", 400);
    }
    const shortCode = getPullShortCode(config);
    if (!/^\d{5,12}$/.test(shortCode) || !config.consumerKey || !config.consumerSecret){
        throw createPullError("Configure the Pull shortcode and Daraja credentials.", 400);
    }
    const environment = config.environment === "production" ? "production" : "sandbox";
    const baseUrl = environment === "production"
        ? "https://api.safaricom.co.ke"
        : "https://sandbox.safaricom.co.ke";
    const accessToken = await getMpesaAccessToken(config);
    const now = new Date();
    const start = new Date(now.getTime() - 48 * 60 * 60 * 1000);
    const payloadBase = {
        ShortCode: String(shortCode),
        StartDate: formatEatDate(start),
        EndDate: formatEatDate(now)
    };
    let offset = 0;
    let saved = 0;
    let duplicate = 0;
    const seen = new Set();

    for (;;) {
        let response;
        try{
            response = await axios.post(
                `${baseUrl}/pulltransactions/v1/query`,
                { ...payloadBase, OffSetValue: String(offset) },
                {
                    headers: {
                        Authorization: `Bearer ${accessToken}`,
                        "Content-Type": "application/json"
                    },
                    timeout: 15000
                }
            );
        } catch(error){
            if (error.response?.status === 500){
                break;
            }
            throw createPullError(
                error.response?.data?.errorMessage
                    || error.response?.data?.ResponseDescription
                    || "Could not query Safaricom Pull Transactions.",
                502
            );
        }

        const code = String(response.data?.ResponseCode ?? "");
        if (code === "1001") break;
        const transactions = flattenTransactions(response.data);
        if (transactions.length === 0) break;

        let pageFresh = 0;
        for (const transaction of transactions){
            const receipt = String(
                transaction.transactionId
                || transaction.TransID
                || ""
            ).trim().toUpperCase();
            if (!receipt || seen.has(receipt)) continue;
            seen.add(receipt);
            pageFresh += 1;

            const existing = await c2bPaymentStore.findC2bPaymentByReceipt(receipt);
            await c2bPaymentStore.recordPayment({
                receipt,
                phone: String(transaction.msisdn || transaction.MSISDN || ""),
                amount: Number(transaction.amount ?? transaction.TransAmount),
                source: "c2b",
                allowMissingPhone: true,
                accountReference: transaction.billreference ?? transaction.BillRefNumber ?? null,
                payerName: transaction.sender
                    || [transaction.FirstName, transaction.MiddleName, transaction.LastName].filter(Boolean).join(" ")
                    || null,
                paidAt: parseEatDate(transaction.trxDate || transaction.TransTime) || now.toISOString()
            });
            if (existing) duplicate += 1;
            else saved += 1;
        }
        if (pageFresh === 0) break;
        offset += transactions.length;
    }

    return { environment, shortCode, saved, duplicate, checked: seen.size };
}

module.exports = {
    flattenTransactions,
    formatEatDate,
    getPullShortCode,
    normalizeNominatedNumber,
    registerPullTransactions,
    syncPullTransactions
};
