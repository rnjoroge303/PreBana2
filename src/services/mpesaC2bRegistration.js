const axios = require("axios");
const { getMpesaAccessToken } = require("../middleware/authMpesa");
const mpesaConfigStore = require("../models/mpesaConfigStore");
const { buildC2BCallbackUrls, getC2BCallbackToken, getC2BShortCode } = require("./mpesaC2b");

function createRegistrationError(message, statusCode){
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
}

function createDarajaError(error, fallbackMessage){
    const status = error.response?.status;
    const data = error.response?.data;
    const dataCode = data?.errorCode
        || data?.errorCode
        || data?.ResponseCode
        || data?.ResponseStatus
        || data?.["Response Status"];
    const responseMessage = data?.errorMessage
        || data?.errorDescription
        || data?.ResponseDescription
        || data?.["Response Description"]
        || data?.message;
    const message = responseMessage
        ? `Safaricom rejected the C2B URL registration (HTTP ${status || "unknown"}, code ${dataCode || "unknown"}): ${String(responseMessage).slice(0, 240)}`
        : `Safaricom rejected the C2B URL registration (HTTP ${status || "unknown"}, code ${dataCode || "unknown"}): ${fallbackMessage}`;
    const registrationError = createRegistrationError(message, 502);
    registrationError.darajaHttpStatus = status || null;
    registrationError.darajaData = data && typeof data === "object" ? data : null;
    return registrationError;
}

async function registerC2BUrls(){
    const config = await mpesaConfigStore.getActiveConfig();
    const callbackToken = getC2BCallbackToken(config);
    if (!callbackToken){
        throw createRegistrationError("Configure MPESA_C2B_CALLBACK_TOKEN or save M-Pesa settings before registering C2B URLs.", 400);
    }

    let callbackUrls;
    try{
        callbackUrls = buildC2BCallbackUrls(process.env.MPESA_CALLBACK_URL, callbackToken);
    } catch(error){
        throw createRegistrationError(error.message, 400);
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
    const payload = {
        ShortCode: shortCode,
        ResponseType: "Completed",
        ValidationURL: callbackUrls.validationUrl,
        ConfirmationURL: callbackUrls.confirmationUrl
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

    const registerPath = "/mpesa/c2b/v2/registerurl";
    try{
        const response = await axios.post(
            `${baseUrl}${registerPath}`,
            payload,
            {
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    "Content-Type": "application/json"
                },
                timeout: 15000,
                validateStatus: () => true
            }
        );
        const httpStatus = Number(response.status ?? 200);
        const data = response.data && typeof response.data === "object" ? response.data : {};
        const responseCode = String(data.ResponseCode ?? data.errorCode ?? data.ResponseStatus ?? data["Response Status"] ?? "");
        const responseMessage = String(
            data.ResponseDescription
            || data["Response Description"]
            || data.errorMessage
            || data.errorDescription
            || data.message
            || ""
        );
        if (httpStatus >= 200 && httpStatus < 300 && (responseCode === "0" || responseCode === "")){
            return {
                environment,
                shortCode,
                responseDescription: responseMessage || "C2B URLs registered.",
                requestId: String(data.OriginatorCoversationID || data.OriginatorConversationID || ""),
                endpoint: registerPath,
                darajaHttpStatus: httpStatus,
                darajaData: data
            };
        }
        if (responseCode === "500.003.1001"){
            const alreadyRegisteredError = createRegistrationError(
                "Safaricom reports that C2B URLs are already registered for this shortcode (HTTP 500, code 500.003.1001). Production URLs are normally one-time: verify or delete the existing registration in Daraja/Safaricom URL Management before trying again.",
                409
            );
            alreadyRegisteredError.darajaHttpStatus = httpStatus;
            alreadyRegisteredError.darajaData = data;
            throw alreadyRegisteredError;
        }
        const registrationError = createRegistrationError(
            `Safaricom rejected the C2B URL registration (HTTP ${httpStatus}, code ${responseCode || "unknown"}): ${responseMessage || "C2B URL registration failed."}`,
            502
        );
        registrationError.darajaHttpStatus = httpStatus;
        registrationError.darajaData = data;
        throw registrationError;
    } catch(error){
        if (error.statusCode) throw error;
        throw createDarajaError(error, "Could not register C2B URLs. Check the callback host and Safaricom service.");
    }
}

module.exports = { registerC2BUrls };
