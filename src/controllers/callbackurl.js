const crypto = require('node:crypto');
const checkoutController = require('./checkoutController');
const paymentStore = require('../models/paymentStore');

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

async function handleMpesaCallback(req, res) {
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
            await paymentStore.redeemPayment(receipt, payerPhone, metadata.Amount, order.id);
        }
        return acknowledge(res);
    } catch {
        return res.status(500).json({ ResultCode: 1, ResultDesc: 'Payment could not be recorded.' });
    }
}

async function handleMpesaC2BConfirmation(req, res){
    const configuredToken = Buffer.from(String(process.env.MPESA_C2B_CALLBACK_TOKEN || ''));
    const submittedToken = Buffer.from(String(req.query?.token || ''));
    if (!configuredToken.length || configuredToken.length !== submittedToken.length
        || !crypto.timingSafeEqual(configuredToken, submittedToken)){
        return res.status(configuredToken.length ? 403 : 503).json({
            ResultCode: 1,
            ResultDesc: configuredToken.length ? 'Unauthorized callback.' : 'C2B callback token is not configured.'
        });
    }
    const transaction = req.body;
    const receipt = String(transaction?.TransID || '').trim();
    const amount = Number(transaction?.TransAmount);
    const phone = transaction?.MSISDN;
    if (!receipt || !phone || !Number.isFinite(amount) || amount <= 0){
        return acknowledge(res);
    }
    try{
        await paymentStore.recordPayment({
            receipt,
            phone,
            amount,
            source: 'c2b',
            accountReference: transaction.BillRefNumber,
            payerName: [transaction.FirstName, transaction.MiddleName, transaction.LastName]
                .filter((name) => typeof name === 'string' && name.trim()).join(' '),
            paidAt: new Date().toISOString()
        });
        return acknowledge(res);
    } catch{
        return res.status(500).json({ ResultCode: 1, ResultDesc: 'Payment could not be recorded.' });
    }
}

module.exports = { getPayerName, handleMpesaCallback, handleMpesaC2BConfirmation };
