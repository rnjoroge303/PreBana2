const axios = require('axios');
const crypto = require('node:crypto');

const cachedTokens = new Map();

const getMpesaAccessToken = async (config = {}) => {
  const environment = config.environment || process.env.MPESA_ENV;
  const consumerKey = config.consumerKey || process.env.MPESA_CONSUMER_KEY;
  const consumerSecret = config.consumerSecret || process.env.MPESA_CONSUMER_SECRET;

  const baseUrl = environment === 'production'
    ? 'https://api.safaricom.co.ke'
    : 'https://sandbox.safaricom.co.ke';

  if (!consumerKey || !consumerSecret) {
    throw new Error('M-Pesa consumer credentials are not configured');
  }

  const cacheKey = crypto
    .createHash('sha256')
    .update(`${environment}:${consumerKey}:${consumerSecret}`)
    .digest('hex');
  const cached = cachedTokens.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) return cached.token;

  const credentials = Buffer.from(`${consumerKey}:${consumerSecret}`).toString('base64');
  const response = await axios.get(`${baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${credentials}` }
  });
  const token = response.data.access_token;
  const expiresAt = Date.now() + (Number(response.data.expires_in || 3600) - 60) * 1000;
  cachedTokens.set(cacheKey, { token, expiresAt });
  return token;
};

module.exports = { getMpesaAccessToken };