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

function buildC2BCallbackUrls(callbackUrl, callbackToken){
    let callbackBase;
    try{
        callbackBase = new URL(String(callbackUrl || "").trim());
    } catch{
        throw new Error("Configure MPESA_CALLBACK_URL with the public HTTPS address of this app.");
    }
    if (callbackBase.protocol !== "https:"){
        throw new Error("MPESA_CALLBACK_URL must use HTTPS to register C2B callbacks.");
    }
    if (!callbackToken){
        throw new Error("Save M-Pesa settings before registering C2B URLs.");
    }

    const restrictedWords = ["mpesa", "safaricom", "exec", "sql", "query", "cmd", "delete", "update"];
    const validationUrl = new URL(
        `/api/c2b/validation/${encodeURIComponent(callbackToken)}`,
        callbackBase.origin
    );
    const confirmationUrl = new URL(
        `/api/c2b/confirmation/${encodeURIComponent(callbackToken)}`,
        callbackBase.origin
    );
    for (const url of [validationUrl, confirmationUrl]){
        if (!/^https:\/\//.test(url.toString())
            || url.pathname.includes("//")
            || url.toString().includes("https://-")){
            throw new Error("C2B callback URL is malformed.");
        }
        const blocked = restrictedWords.find((word) => (
            url.hostname.toLowerCase().includes(word)
            || url.pathname.toLowerCase().includes(word)
        ));
        if (blocked){
            throw new Error(`C2B callback URL contains the restricted '${blocked}' word.`);
        }
    }
    return {
        validationUrl: validationUrl.toString(),
        confirmationUrl: confirmationUrl.toString()
    };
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
    buildC2BCallbackUrls,
    getC2BAllowedShortCodes,
    getC2BCallbackToken,
    getC2BShortCode,
    isValidC2BCallbackToken
};
