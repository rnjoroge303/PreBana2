const checkoutController = require('./checkoutController');
const paymentStore = require('../models/paymentStore');
const c2bPaymentStore = require('../models/c2bPaymentStore');
const mpesaConfigStore = require('../models/mpesaConfigStore');
const {
    getC2BAllowedShortCodes,
    getC2BCallbackToken,
    isValidC2BCallbackToken
} = require('../services/mpesaC2b');

function acknowledge(res) {
    return res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
}

function getCallbackMetadata(callback) {
    const items = callback.CallbackMetadata?.Item;
    const itemList = Array.isArray(items) ? items : (items ? [items] : []);

    return itemList.reduce((metadata, item) => {
        if (item && typeof item.Name === 'string') {
            metadata[item.Name] = item.Value;
        }
        return metadata;
    }, {});
}

function getPayerName(metadata) {
    const explicitName = [metadata.PayerName, metadata.CustomerName, metadata.Name]
        .find((value) => typeof value === 'string' && value.trim());
    const name = explicitName || [
        metadata.FirstName,
        metadata.MiddleName,
        metadata.LastName
    ].filter((value) => typeof value === 'string' && value.trim()).join(' ');
    return typeof name === 'string' ? name.trim().slice(0, 100) || null : null;
}

function hasValidC2BCallbackToken(req, config){
    return isValidC2BCallbackToken(req.params?.token || req.query?.token, config);
}

async function handleMpesaC2BValidation(req, res){
    console.log('[M-Pesa C2B] Validation request:', {
        method: req.method,
        originalUrl: req.originalUrl,
        body: JSON.stringify(req.body)
    });
    console.info('[M-Pesa C2B] Validation callback received.');
    try{
        const transaction = req.body;
        const config = await mpesaConfigStore.getActiveConfig();
        if (!hasValidC2BCallbackToken(req, config)){
            console.warn('[M-Pesa C2B] Validation rejected: callback token mismatch.');
            return res.status(403).json({ ResultCode: 'C2B00016', ResultDesc: 'Rejected' });
        }
        const shortCode = String(transaction?.BusinessShortCode || '').trim();
        if (!/^\d{5,12}$/.test(shortCode) || !getC2BAllowedShortCodes(config).has(shortCode)){
            console.warn('[M-Pesa C2B] Validation rejected: business shortcode mismatch.');
            return res.status(200).json({ ResultCode: 'C2B00015', ResultDesc: 'Rejected' });
        }
        const amount = Number(transaction?.TransAmount);
        if (!Number.isFinite(amount) || amount <= 0){
            console.warn('[M-Pesa C2B] Validation rejected: amount must be a positive finite number.');
            return res.status(200).json({ ResultCode: 'C2B00013', ResultDesc: 'Rejected' });
        }
        return res.status(200).json({ ResultCode: 0, ResultDesc: 'Accepted' });
    } catch(error){
        console.error('[M-Pesa C2B] Validation failed.', {
            errorName: error instanceof Error ? error.name : 'UnknownError',
            errorCode: error && typeof error === 'object' && error.code !== undefined
                ? String(error.code)
                : undefined
        });
        return res.status(500).json({ ResultCode: 'C2B00016', ResultDesc: 'Could not validate payment.' });
    }
}

async function handleMpesaCallback(req, res) {
    console.log('[M-Pesa STK] Callback request:', {
        method: req.method,
        originalUrl: req.originalUrl,
        body: JSON.stringify(req.body)
    });
    const callback = req.body?.Body?.stkCallback;
    if (!callback) {
        return acknowledge(res);
    }

    const checkoutRequestId = String(callback.CheckoutRequestID || '').trim();
    const rawResultCode = callback.ResultCode;
    const resultCode = typeof rawResultCode === 'number'
        ? rawResultCode
        : typeof rawResultCode === 'string' && rawResultCode.trim() !== ''
            ? Number(rawResultCode)
            : Number.NaN;
    if (!checkoutRequestId || !Number.isInteger(resultCode)) {
        return acknowledge(res);
    }

    const metadata = getCallbackMetadata(callback);
    const receipt = typeof metadata.MpesaReceiptNumber === 'string'
        ? metadata.MpesaReceiptNumber
        : null;

    try {
        if (resultCode === 0 && receipt && metadata.PhoneNumber !== undefined){
            await paymentStore.recordPayment({
                receipt,
                phone: metadata.PhoneNumber,
                amount: metadata.Amount,
                source: 'stk',
                payerName: getPayerName(metadata),
                paidAt: new Date().toISOString()
            });
        }
        const order = await checkoutController.applyMpesaCallback(checkoutRequestId, {
            resultCode,
            resultDescription: String(callback.ResultDesc || '').slice(0, 255),
            receipt,
            amount: metadata.Amount,
            payerName: getPayerName(metadata),
            phone: metadata.PhoneNumber
        });
        if (!order) {
            return acknowledge(res);
        }
        if (resultCode === 0 && receipt && order.mpesa?.receipt === receipt){
            const payerPhone = metadata.PhoneNumber || order.paymentPhone;
            const exactRedemption = await paymentStore.redeemPayment(receipt, payerPhone, metadata.Amount, order.id);
            if (!exactRedemption && typeof paymentStore.redeemPaymentByReceipt === "function"){
                await paymentStore.redeemPaymentByReceipt(receipt, order.id);
            }
        }
        return acknowledge(res);
    } catch(error){
        console.error('[M-Pesa STK] Callback write failed.', {
            errorName: error instanceof Error ? error.name : 'UnknownError',
            errorCode: error && typeof error === 'object' && error.code !== undefined
                ? String(error.code)
                : undefined
        });
        return res.status(500).json({ ResultCode: 1, ResultDesc: 'Payment could not be recorded.' });
    }
}

async function handleMpesaC2BConfirmation(req, res){
    console.log('[M-Pesa C2B] Confirmation request:', {
        method: req.method,
        originalUrl: req.originalUrl,
        body: JSON.stringify(req.body)
    });
    console.info('[M-Pesa C2B] Confirmation callback received.');
    try{
        const config = await mpesaConfigStore.getActiveConfig();
        const callbackToken = getC2BCallbackToken(config);
        if (!hasValidC2BCallbackToken(req, config)){
            console.warn('[M-Pesa C2B] Confirmation rejected: callback token mismatch.');
            return res.status(callbackToken ? 403 : 503).json({
                ResultCode: 1,
                ResultDesc: callbackToken
                    ? 'Unauthorized callback.'
                    : 'C2B callback token is not configured.'
            });
        }
        const transaction = req.body;
        const receipt = String(transaction?.TransID || '').trim().toUpperCase();
        const amount = Number(transaction?.TransAmount);
        if (!/^[A-Z0-9]{6,20}$/.test(receipt) || !Number.isFinite(amount) || amount <= 0){
            console.warn('[M-Pesa C2B] Confirmation rejected: receipt or amount is missing or invalid.');
            return res.status(400).json({ ResultCode: 1, ResultDesc: 'A valid transaction receipt and positive amount is required.' });
        }
        const shortCode = String(transaction?.BusinessShortCode || '').trim();
        if (!getC2BAllowedShortCodes(config).has(shortCode)){
            console.warn('[M-Pesa C2B] Confirmation rejected: business shortcode mismatch.');
            return res.status(403).json({ ResultCode: 1, ResultDesc: 'Business shortcode mismatch.' });
        }
        const rawMsisdn = String(transaction?.MSISDN || '').trim();
        const phone = paymentStore.normalizePhone(rawMsisdn);
        const phoneHash = !phone && /^[a-f0-9]{64}$/i.test(rawMsisdn)
            ? rawMsisdn.toLowerCase()
            : null;
        if (!phone){
            console.info('[M-Pesa C2B] Confirmation has no usable payer phone; saving for receipt lookup.');
        }
        await c2bPaymentStore.recordPayment({
            receipt,
            phone,
            phoneHash,
            amount,
            source: 'c2b',
            allowMissingPhone: true,
            accountReference: transaction.BillRefNumber,
            payerName: [transaction.FirstName, transaction.MiddleName, transaction.LastName]
                .filter((name) => typeof name === 'string' && name.trim()).join(' '),
            paidAt: new Date().toISOString()
        });
        console.info('[M-Pesa C2B] Confirmation payment recorded.');
        return acknowledge(res);
    } catch(error){
        console.error('[M-Pesa C2B] Confirmation failed to record.', {
            errorName: error instanceof Error ? error.name : 'UnknownError',
            errorCode: error && typeof error === 'object' && error.code !== undefined
                ? String(error.code)
                : undefined
        });
        return res.status(500).json({ ResultCode: 1, ResultDesc: 'Payment could not be recorded.' });
    }
}

module.exports = {
    getPayerName,
    handleMpesaCallback,
    handleMpesaC2BConfirmation,
    handleMpesaC2BValidation
};
