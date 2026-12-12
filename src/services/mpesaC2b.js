const crypto = require("node:crypto");

const defaultSandboxC2BShortCode = "600984";

function getC2BShortCode(config){
    if (config?.environment !== "production"){
        return String(config?.c2bSandboxShortCode || "").trim() || defaultSandboxC2BShortCode;
    }
    return String(config?.shortCode || "").trim();
}

function getC2BAllowedShortCodes(config){
    const shortCodes = new Set([getC2BShortCode(config)]);
    if (config?.environment === "production"
        && config?.accountType === "till"
        && /^\d{5,12}$/.test(String(config?.tillNumber || ""))){
        shortCodes.add(String(config.tillNumber));
    }
    return shortCodes;
}

function getC2BCallbackToken(config){
    const secret = String(
        typeof config === "object" && config?.callbackToken
            ? config.callbackToken
            : typeof config === "string"
                ? config
                : process.env.MPESA_C2B_CALLBACK_TOKEN
    ).trim();
    if (!secret) return "";
    return crypto.createHmac("sha256", secret)
        .update("PreBana C2B callback URL token v1")
        .digest("hex");
}

function isValidC2BCallbackToken(value, config){
    const expected = Buffer.from(getC2BCallbackToken(config), "utf8");
    const received = Buffer.from(String(value || ""), "utf8");
    return expected.length > 0
        && expected.length === received.length
        && crypto.timingSafeEqual(expected, received);
}

module.exports = {
    getC2BAllowedShortCodes,
    getC2BCallbackToken,
    getC2BShortCode,
    isValidC2BCallbackToken
};
