const crypto = require("node:crypto");
const { getDb } = require("../db/db");

const documentId = "active";
const secretFields = ["consumerKey", "consumerSecret", "passkey"];

function getEncryptionKey(){
    const value = String(process.env.MPESA_CONFIG_ENCRYPTION_KEY || "");
    if (!/^[a-f0-9]{64}$/i.test(value)){
        throw new Error("MPESA_CONFIG_ENCRYPTION_KEY must be configured as 64 hexadecimal characters before saving M-Pesa credentials.");
    }
    return Buffer.from(value, "hex");
}

function encryptSecret(value, key){
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64")).join(".");
}

function decryptSecret(value, key){
    if (!value) return null;
    const [iv, tag, encrypted] = value.split(".").map((part) => Buffer.from(part, "base64"));
    if (!iv || !tag || !encrypted || iv.length !== 12 || tag.length !== 16){
        throw new Error("Saved M-Pesa credentials are corrupted.");
    }
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
}

async function getCollection(){
    const db = await getDb();
    return db.collection("mpesaConfig");
}

function getUnconfiguredConfig(){
    return {
        enabled: false,
        accountType: "till",
        environment: "sandbox",
        shortCode: "",
        accountNumber: "",
        c2bSandboxShortCode: "",
        tillNumber: "",
        nominatedNumber: "",
        callbackToken: String(process.env.MPESA_C2B_CALLBACK_TOKEN || "").trim(),
        consumerKey: "",
        consumerSecret: "",
        passkey: ""
    };
}

async function getActiveConfig(){
    const collection = await getCollection();
    const document = await collection.findOne({ _id: documentId });
    if (!document) return getUnconfiguredConfig();

    const key = getEncryptionKey();
    return {
        enabled: document.enabled !== false,
        accountType: document.accountType,
        environment: document.environment,
        shortCode: document.shortCode,
        accountNumber: document.accountNumber || "",
        c2bSandboxShortCode: document.c2bSandboxShortCode || "",
        tillNumber: document.tillNumber || "",
        nominatedNumber: document.nominatedNumber || "",
        callbackToken: document.secrets?.callbackToken
            ? decryptSecret(document.secrets.callbackToken, key)
            : String(process.env.MPESA_C2B_CALLBACK_TOKEN || "").trim(),
        consumerKey: decryptSecret(document.secrets?.consumerKey, key),
        consumerSecret: decryptSecret(document.secrets?.consumerSecret, key),
        passkey: decryptSecret(document.secrets?.passkey, key)
    };
}

async function getPublicSettings(){
    const collection = await getCollection();
    const document = await collection.findOne({ _id: documentId });
    if (document){
        return {
            enabled: document.enabled !== false,
            accountType: document.accountType,
            environment: document.environment,
            shortCode: document.shortCode,
            accountNumber: document.accountNumber || "",
            c2bSandboxShortCode: document.c2bSandboxShortCode || "",
            tillNumber: document.tillNumber || "",
            nominatedNumber: document.nominatedNumber || "",
            credentialsConfigured: secretFields.every((field) => Boolean(document.secrets?.[field])),
            source: "database"
        };
    }
    const config = getUnconfiguredConfig();
    return {
        enabled: config.enabled,
        accountType: config.accountType,
        environment: config.environment,
        shortCode: config.shortCode,
        accountNumber: config.accountNumber || "",
        c2bSandboxShortCode: config.c2bSandboxShortCode,
        tillNumber: config.tillNumber,
        nominatedNumber: config.nominatedNumber,
        credentialsConfigured: false,
        source: "unconfigured"
    };
}

async function updateSettings(input, updatedBy){
    const enabled = String(input?.enabled ?? "true").trim().toLowerCase() !== "false";
    const accountType = String(input?.accountType || "").trim().toLowerCase();
    const environment = String(input?.environment || "").trim().toLowerCase();
    const shortCode = String(input?.shortCode || "").trim();
    const accountNumber = String(input?.accountNumber || "").trim().slice(0, 50);
    const c2bSandboxShortCode = String(input?.c2bSandboxShortCode || "").trim();
    const tillNumber = String(input?.tillNumber || "").trim();
    const nominatedNumber = String(input?.nominatedNumber || "").trim();
    if (!["till", "paybill"].includes(accountType)){
        throw new Error("Choose Till / Buy Goods or Paybill.");
    }
    if (!["sandbox", "production"].includes(environment)){
        throw new Error("Choose the M-Pesa environment.");
    }
    if (!/^\d{5,12}$/.test(shortCode)){
        throw new Error("Enter a valid numeric M-Pesa shortcode.");
    }
    if (c2bSandboxShortCode && !/^\d{5,12}$/.test(c2bSandboxShortCode)){
        throw new Error("Enter a valid numeric sandbox C2B shortcode or leave it blank.");
    }
    if (accountType === "till" && !/^\d{5,12}$/.test(tillNumber)){
        throw new Error("Enter the numeric Till number.");
    }
    if (accountType === "paybill" && tillNumber){
        throw new Error("Do not enter a Till number when configuring Paybill.");
    }
    if (nominatedNumber){
        const normalizedNominatedNumber = nominatedNumber.startsWith("0")
            ? `254${nominatedNumber.slice(1)}`
            : nominatedNumber;
        if (!/^254[17]\d{8}$/.test(normalizedNominatedNumber)){
            throw new Error("Enter a valid nominated Safaricom MSISDN in 2547… or 2541… format.");
        }
    }

    const collection = await getCollection();
    const existing = await collection.findOne({ _id: documentId });
    const key = enabled ? getEncryptionKey() : null;
    const canReuseCredentials = Boolean(existing)
        && existing.environment === environment
        && String(existing.shortCode || "") === shortCode;
    const fallback = canReuseCredentials && key
        ? Object.fromEntries(secretFields.map((field) => [
            field,
            decryptSecret(existing.secrets?.[field], key) || ""
        ]))
        : Object.fromEntries(secretFields.map((field) => [field, ""]));
    const accountIdentityChanged = !existing
        || existing.accountType !== accountType
        || existing.environment !== environment
        || String(existing.shortCode || "") !== shortCode
        || String(existing.c2bSandboxShortCode || "") !== c2bSandboxShortCode
        || String(existing.tillNumber || "") !== (accountType === "till" ? tillNumber : "")
        || String(existing.nominatedNumber || "") !== (
            nominatedNumber
                ? (nominatedNumber.startsWith("0") ? `254${nominatedNumber.slice(1)}` : nominatedNumber)
                : ""
        );
    const callbackToken = key && accountIdentityChanged
        ? crypto.randomBytes(32).toString("hex")
        : key && existing?.secrets?.callbackToken
            ? decryptSecret(existing.secrets.callbackToken, key)
            : existing?.secrets?.callbackToken
                ? existing.secrets.callbackToken
                : crypto.randomBytes(32).toString("hex");
    const secrets = {};
    if (enabled){
        for (const field of secretFields){
            const submitted = String(input?.[field] || "").trim();
            const effective = submitted || fallback[field];
            if (!effective){
                throw new Error(`Enter the Daraja ${field === "passkey" ? "passkey" : field === "consumerKey" ? "consumer key" : "consumer secret"}.`);
            }
            secrets[field] = encryptSecret(effective, key);
        }
    } else if (existing?.secrets){
        Object.assign(secrets, existing.secrets);
    }

    const document = {
        enabled,
        accountType,
        environment,
        shortCode,
        accountNumber,
        c2bSandboxShortCode,
        tillNumber: accountType === "till" ? tillNumber : "",
        nominatedNumber: nominatedNumber
            ? (nominatedNumber.startsWith("0") ? `254${nominatedNumber.slice(1)}` : nominatedNumber)
            : "",
        secrets: {
            ...secrets,
            callbackToken: key
                ? encryptSecret(callbackToken, key)
                : existing?.secrets?.callbackToken || ""
        },
        updatedAt: new Date().toISOString(),
        updatedBy: String(updatedBy || "")
    };
    await collection.updateOne(
        { _id: documentId },
        { $setOnInsert: { _id: documentId }, $set: document },
        { upsert: true }
    );
    return getPublicSettings();
}

module.exports = { getActiveConfig, getPublicSettings, updateSettings };
