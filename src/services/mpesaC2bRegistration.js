const axios = require("axios");
const { getMpesaAccessToken } = require("../middleware/authMpesa");
const mpesaConfigStore = require("../models/mpesaConfigStore");
const { getC2BCallbackToken, getC2BShortCode } = require("./mpesaC2b");

function createRegistrationError(message, statusCode){
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
}

function isEndpointVersionUnavailable(error, response){
    const status = Number(error.response?.status || response?.status);
    const responseCode = Number(
        error.response?.data?.ResponseCode
        || response?.data?.ResponseCode
    );
    return [404, 405].includes(status) || [404, 405].includes(responseCode);
}

async function registerC2BUrls(){
    const config = await mpesaConfigStore.getActiveConfig();
    const callbackToken = getC2BCallbackToken(config);
    if (!callbackToken){
        throw createRegistrationError("Configure MPESA_C2B_CALLBACK_TOKEN or save M-Pesa settings before registering C2B URLs.", 400);
    }

    let callbackBase;
    try{
        callbackBase = new URL(String(process.env.MPESA_CALLBACK_URL || ""));
    } catch{
        throw createRegistrationError("Configure MPESA_CALLBACK_URL with the public HTTPS address of this app.", 400);
    }
    if (callbackBase.protocol !== "https:"){
        throw createRegistrationError("MPESA_CALLBACK_URL must use HTTPS to register C2B callbacks.", 400);
    }

    const shortCode = getC2BShortCode(config);
    if (!/^\d{5,12}$/.test(shortCode)
        || !config.consumerKey || !config.consumerSecret){
        throw createRegistrationError("Configure the C2B shortcode, Daraja credentials, and Till number if applicable before registering URLs.", 400);
    }

    const environment = config.environment === "production" ? "production" : "sandbox";
    const baseUrl = environment === "production"
        ? "https://api.safaricom.co.ke"
        : "https://sandbox.safaricom.co.ke";
    const validationUrl = new URL(
        `/api/c2b/validation/${encodeURIComponent(callbackToken)}`,
        callbackBase.origin
    );
    const confirmationUrl = new URL(
        `/api/c2b/confirmation/${encodeURIComponent(callbackToken)}`,
        callbackBase.origin
    );

    const payload = {
        ShortCode: shortCode,
        ResponseType: "Completed",
        ValidationURL: validationUrl.toString(),
        ConfirmationURL: confirmationUrl.toString()
    };

    let accessToken;
    try{
        accessToken = await getMpesaAccessToken(config);
    } catch(error){
        const responseMessage = error.response?.data?.errorMessage
            || error.response?.data?.ResponseDescription;
        const status = Number(error.response?.status);
        const statusSuffix = Number.isInteger(status) && status > 0
            ? ` (HTTP ${status})`
            : "";
        throw createRegistrationError(
            responseMessage
                ? `Safaricom access-token request failed${statusSuffix}: ${String(responseMessage).slice(0, 240)}`
                : `Could not obtain a Safaricom access token${statusSuffix}. Check the Daraja credentials and environment.`,
            502
        );
    }

    const registerPaths = environment === "production"
        ? ["/mpesa/c2b/v2/registerurl"]
        : ["/mpesa/c2b/v1/registerurl", "/mpesa/c2b/v2/registerurl"];

    for (let index = 0; index < registerPaths.length; index += 1){
        let response;
        try{
            response = await axios.post(
                `${baseUrl}${registerPaths[index]}`,
                payload,
                {
                    headers: {
                        Authorization: `Bearer ${accessToken}`,
                        "Content-Type": "application/json"
                    },
                    timeout: 15000
                }
            );
            if (String(response.data?.ResponseCode) !== "0"){
                if (index < registerPaths.length - 1
                    && [404, 405].includes(Number(response.data?.ResponseCode))){
                    continue;
                }
                throw createRegistrationError(
                    String(response.data?.ResponseDescription || "Safaricom did not accept the C2B URL registration."),
                    502
                );
            }
            return {
                environment,
                shortCode,
                responseDescription: String(response.data?.ResponseDescription || "C2B URLs registered."),
                requestId: String(
                    response.data?.OriginatorCoversationID
                    || response.data?.OriginatorConversationID
                    || ""
                ),
                endpoint: registerPaths[index]
            };
        } catch(error){
            if (error.statusCode) throw error;
            if (index < registerPaths.length - 1 && isEndpointVersionUnavailable(error, response)){
                continue;
            }
            const responseMessage = error.response?.data?.errorMessage
                || error.response?.data?.ResponseDescription;
            throw createRegistrationError(
                responseMessage
                    ? `Safaricom rejected the C2B URL registration: ${String(responseMessage).slice(0, 240)}`
                    : "Could not register C2B URLs with Safaricom. Check the Daraja credentials and environment.",
                502
            );
        }
    }

    throw createRegistrationError("No supported Safaricom C2B registration endpoint is available.", 502);
}

module.exports = { registerC2BUrls };
