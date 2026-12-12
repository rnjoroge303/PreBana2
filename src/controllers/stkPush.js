const axios = require('axios');
const { getMpesaAccessToken } = require('../middleware/authMpesa');
const mpesaConfigStore = require('../models/mpesaConfigStore');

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
    if (!shortCode || !passkey || !config.consumerKey || !config.consumerSecret) {
        throw new Error('Configure the M-Pesa shortcode, Daraja credentials, and passkey in owner M-Pesa settings');
    }
    if (!/^\d+$/.test(shortCode)) {
        throw new Error('M-Pesa shortcode must contain digits only');
    }
    if (config.accountType === 'till' && (!tillNumber || !/^\d+$/.test(tillNumber))) {
        throw new Error('Configure a numeric Till number in owner M-Pesa settings for Buy Goods');
    }
    const callbackUrlSetting = process.env.MPESA_CALLBACK_URL;
    if (!callbackUrlSetting) {
        throw new Error('M-Pesa callback URL is not configured');
    }
    let parsedCallbackUrl;
    try {
        parsedCallbackUrl = new URL(callbackUrlSetting);
    } catch {
        throw new Error('M-Pesa callback URL must be a valid absolute URL');
    }
    if (parsedCallbackUrl.protocol !== 'https:') {
        throw new Error('M-Pesa callback URL must use HTTPS');
    }
    const callbackUrl = new URL('/api/stk/callback', parsedCallbackUrl.origin).toString();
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
        return response.data;
    } catch (error) {
        const providerError = error.response?.data;
        if (providerError) {
            const message = providerError.errorMessage || providerError.ResponseDescription || 'Unknown Daraja error';
            const code = providerError.errorCode || providerError.ResponseCode;
            throw new Error(`STK Push failed: ${message}${code ? ` (Error Code: ${code})` : ''}`);
        }
        throw new Error(`STK Push failed: ${error.message}`);
    }
};

module.exports = { initiateStkPush, formatPhoneNumber };
