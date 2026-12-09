const crypto = require("node:crypto");

const sandboxC2BShortCode = "600984";

function getC2BShortCode(config){
    if (config?.environment !== "production"){
        return sandboxC2BShortCode;
    }
    const value = config?.accountType === "till" ? config.tillNumber : config?.shortCode;
    return String(value || "").trim();
}

function getC2BCallbackToken(){
    const secret = String(process.env.MPESA_C2B_CALLBACK_TOKEN || "").trim();
    if (!secret) return "";
    return crypto.createHmac("sha256", secret)
        .update("PreBana C2B callback URL token v1")
        .digest("hex");
}

module.exports = { getC2BCallbackToken, getC2BShortCode };
