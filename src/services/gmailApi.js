const axios = require("axios");

const gmailApiUrl = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";
const tokenUrl = "https://oauth2.googleapis.com/token";

function getConfig(){
    const config = {
        clientId: String(process.env.GMAIL_OAUTH_CLIENT_ID || "").trim(),
        clientSecret: String(process.env.GMAIL_OAUTH_CLIENT_SECRET || "").trim(),
        refreshToken: String(process.env.GMAIL_OAUTH_REFRESH_TOKEN || "").trim(),
        fromEmail: String(process.env.GMAIL_FROM_EMAIL || "").trim()
    };
    if (Object.values(config).some((value) => !value)){
        throw new Error("Gmail API OAuth credentials and GMAIL_FROM_EMAIL must be configured.");
    }
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(config.fromEmail)){
        throw new Error("GMAIL_FROM_EMAIL must be a valid email address.");
    }
    return config;
}

function getGoogleApiError(stage, error){
    const response = error.response?.data;
    const details = response?.error;
    const apiError = new Error(`Google ${stage} request failed.`);
    apiError.stage = stage;
    apiError.statusCode = error.response?.status || null;
    apiError.providerCode = typeof details === "string"
        ? details
        : details?.status || null;
    apiError.providerMessage = response?.error_description
        || details?.message
        || null;
    return apiError;
}

async function sendLoginOtp({ email, code }){
    const config = getConfig();
    let tokenResponse;
    try{
        tokenResponse = await axios.post(tokenUrl, new URLSearchParams({
            client_id: config.clientId,
            client_secret: config.clientSecret,
            refresh_token: config.refreshToken,
            grant_type: "refresh_token"
        }).toString(), {
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            timeout: 10000
        });
    } catch(error){
        throw getGoogleApiError("OAuth token refresh", error);
    }
    const accessToken = tokenResponse.data?.access_token;
    if (!accessToken){
        throw new Error("Google OAuth did not return an access token.");
    }

    const message = [
        `From: PreBana Cosmetics <${config.fromEmail}>`,
        `To: ${email}`,
        "Subject: Your PreBana sign-in code",
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=UTF-8",
        "Content-Transfer-Encoding: 8bit",
        "",
        `Your PreBana admin/staff sign-in code is ${code}.`,
        "It expires in 10 minutes. If you did not request this code, you can ignore this email."
    ].join("\r\n");

    try{
        await axios.post(gmailApiUrl, {
            raw: Buffer.from(message, "utf8").toString("base64url")
        }, {
            headers: { Authorization: `Bearer ${accessToken}` },
            timeout: 10000
        });
    } catch(error){
        throw getGoogleApiError("Gmail send", error);
    }
}

module.exports = { sendLoginOtp };
