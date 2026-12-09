const axios = require('axios');
const { getMpesaAccessToken } = require('../middleware/authMpesa');
const { isVercelDeployment } = require('../db/storageMode');
const mpesaConfigStore = require('../models/mpesaConfigStore');

function maskPhone(phone) {
    const digits = String(phone || '').replace(/\D/g, '');
    return digits.length > 4 ? `${digits.slice(0, 3)}******${digits.slice(-2)}` : '[invalid]';
}

const formatPhoneNumber = (phone) => {
    let digits = String(phone ?? '').replace(/\D/g, '');
    if (digits.startsWith('0')) digits = `254${digits.slice(1)}`;
    if (digits.startsWith('7') || digits.startsWith('1')) digits = `254${digits}`;
    if (!/^254[17]\d{8}$/.test(digits)) {
        throw new Error('Enter a valid Safaricom mobile number');
    }
    return digits;
};

const getNairobiTimestamp = () => {
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Africa/Nairobi',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
    }).formatToParts(new Date());
    const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    return `${values.year}${values.month}${values.day}${values.hour}${values.minute}${values.second}`;
};

const initiateStkPush = async ({ phoneNumber, amount, accountReference, transactionDesc }) => {
    const config = await mpesaConfigStore.getActiveConfig();
    const baseUrl = config.environment === 'production'
        ? 'https://api.safaricom.co.ke'
        : 'https://sandbox.safaricom.co.ke';
    const shortCode = config.shortCode;
    const tillNumber = config.tillNumber;
    const passkey = config.passkey;
    const callbackUrl = process.env.MPESA_CALLBACK_URL;

    if (!shortCode || !passkey || !config.consumerKey || !config.consumerSecret) {
        throw new Error('M-Pesa shortcode, Daraja credentials, or passkey is not configured');
    }
    if (!/^\d+$/.test(shortCode)) {
        throw new Error('M-Pesa shortcode must contain digits only');
    }
    if (config.accountType === 'till' && (!tillNumber || !/^\d+$/.test(tillNumber))) {
        throw new Error('Configure a numeric MPESA_TILL_NUMBER for Buy Goods');
    }
    if (!callbackUrl) {
        throw new Error('M-Pesa callback URL is not configured');
    }
    let parsedCallbackUrl;
    try {
        parsedCallbackUrl = new URL(callbackUrl);
    } catch {
        throw new Error('M-Pesa callback URL must be a valid absolute URL');
    }
    if (parsedCallbackUrl.protocol !== 'https:') {
        throw new Error('M-Pesa callback URL must use HTTPS');
    }
    if (!isVercelDeployment() && parsedCallbackUrl.hostname.endsWith('.vercel.app')) {
        console.warn('[M-Pesa STK] This app is running locally but the callback points to a separate Vercel deployment. Ensure both deployments use the same MongoDB database so the callback can update the order.');
    }

    const normalizedPhone = formatPhoneNumber(phoneNumber);
    const numericAmount = Number(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
        throw new Error('M-Pesa amount must be a positive number');
    }

    const reference = String(accountReference ?? '').trim();
    const description = String(transactionDesc || 'Payment').trim();
    if (!/^[A-Za-z0-9]{1,12}$/.test(reference)) {
        throw new Error('M-Pesa account reference must be 1 to 12 alphanumeric characters');
    }
    if (!description || description.length > 13) {
        throw new Error('M-Pesa transaction description must be 1 to 13 characters');
    }

    const timestamp = getNairobiTimestamp();
    const password = Buffer.from(`${shortCode}${passkey}${timestamp}`).toString('base64');
    console.info('[M-Pesa STK] Sending request', {
        environment: config.environment,
        endpoint: `${baseUrl}/mpesa/stkpush/v1/processrequest`,
        callbackUrl,
        shortCode,
        tillNumber,
        phoneNumber: maskPhone(normalizedPhone),
        amount: Math.round(numericAmount),
        accountReference: reference,
        transactionDesc: description
    });
    const accessToken = await getMpesaAccessToken(config);
    try {
        const response = await axios.post(
            `${baseUrl}/mpesa/stkpush/v1/processrequest`,
            {
                BusinessShortCode: shortCode,
                Password: password,
                Timestamp: timestamp,
                TransactionType: config.accountType === 'paybill'
                    ? 'CustomerPayBillOnline'
                    : 'CustomerBuyGoodsOnline',
                Amount: Math.round(numericAmount),
                PartyA: normalizedPhone,
                PartyB: config.accountType === 'paybill' ? shortCode : tillNumber,
                PhoneNumber: normalizedPhone,
                CallBackURL: callbackUrl,
                AccountReference: reference,
                TransactionDesc: description
            },
            {
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    'Content-Type': 'application/json'
                }
            }
        );
        console.info('[M-Pesa STK] Provider response', {
            httpStatus: response.status,
            responseCode: response.data?.ResponseCode,
            responseDescription: response.data?.ResponseDescription,
            checkoutRequestId: response.data?.CheckoutRequestID,
            merchantRequestId: response.data?.MerchantRequestID,
            customerMessage: response.data?.CustomerMessage
        });
        return response.data;
    } catch (error) {
        const providerError = error.response?.data;
        console.error('[M-Pesa STK] Request failed', {
            httpStatus: error.response?.status || null,
            errorCode: providerError?.errorCode || providerError?.ResponseCode || null,
            errorMessage: providerError?.errorMessage || providerError?.ResponseDescription || error.message
        });
        if (providerError) {
            const message = providerError.errorMessage || providerError.ResponseDescription || 'Unknown Daraja error';
            const code = providerError.errorCode || providerError.ResponseCode;
            throw new Error(`STK Push failed: ${message}${code ? ` (Error Code: ${code})` : ''}`);
        }
        throw new Error(`STK Push failed: ${error.message}`);
    }
};

module.exports = { initiateStkPush, formatPhoneNumber };
