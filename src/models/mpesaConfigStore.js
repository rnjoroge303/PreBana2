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

function getEnvironmentConfig(){
    return {
        accountType: "till",
        environment: process.env.MPESA_ENV === "production" ? "production" : "sandbox",
        shortCode: String(process.env.MPESA_SHORT_CODE || ""),
        tillNumber: String(process.env.MPESA_TILL_NUMBER || ""),
        consumerKey: String(process.env.MPESA_CONSUMER_KEY || ""),
        consumerSecret: String(process.env.MPESA_CONSUMER_SECRET || ""),
        passkey: String(process.env.MPESA_PASSKEY || "")
    };
}

async function getActiveConfig(){
    const collection = await getCollection();
    const document = await collection.findOne({ _id: documentId });
    if (!document) return getEnvironmentConfig();

    const key = getEncryptionKey();
    return {
        accountType: document.accountType,
        environment: document.environment,
        shortCode: document.shortCode,
        tillNumber: document.tillNumber || "",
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
            accountType: document.accountType,
            environment: document.environment,
            shortCode: document.shortCode,
            tillNumber: document.tillNumber || "",
            credentialsConfigured: secretFields.every((field) => Boolean(document.secrets?.[field])),
            source: "database"
        };
    }
    const config = getEnvironmentConfig();
    return {
        accountType: config.accountType,
        environment: config.environment,
        shortCode: config.shortCode,
        tillNumber: config.tillNumber,
        credentialsConfigured: secretFields.every((field) => Boolean(config[field])),
        source: "environment"
    };
}

async function updateSettings(input, updatedBy){
    const accountType = String(input?.accountType || "").trim().toLowerCase();
    const environment = String(input?.environment || "").trim().toLowerCase();
    const shortCode = String(input?.shortCode || "").trim();
    const tillNumber = String(input?.tillNumber || "").trim();
    if (!["till", "paybill"].includes(accountType)){
        throw new Error("Choose Till / Buy Goods or Paybill.");
    }
    if (!["sandbox", "production"].includes(environment)){
        throw new Error("Choose the M-Pesa environment.");
    }
    if (!/^\d{5,12}$/.test(shortCode)){
        throw new Error("Enter a valid numeric M-Pesa shortcode.");
    }
    if (accountType === "till" && !/^\d{5,12}$/.test(tillNumber)){
        throw new Error("Enter the numeric Till number.");
    }
    if (accountType === "paybill" && tillNumber){
        throw new Error("Do not enter a Till number when configuring Paybill.");
    }

    const collection = await getCollection();
    const existing = await collection.findOne({ _id: documentId });
    const key = getEncryptionKey();
    const currentConfig = existing || getEnvironmentConfig();
    const canReuseCredentials = currentConfig.environment === environment
        && String(currentConfig.shortCode || "") === shortCode;
    const fallback = canReuseCredentials
        ? existing
            ? Object.fromEntries(secretFields.map((field) => [
                field,
                decryptSecret(existing.secrets?.[field], key) || ""
            ]))
            : getEnvironmentConfig()
        : Object.fromEntries(secretFields.map((field) => [field, ""]));
    const secrets = {};
    for (const field of secretFields){
        const submitted = String(input?.[field] || "").trim();
        const effective = submitted || fallback[field];
        if (!effective){
            throw new Error(`Enter the Daraja ${field === "passkey" ? "passkey" : field === "consumerKey" ? "consumer key" : "consumer secret"}.`);
        }
        secrets[field] = encryptSecret(effective, key);
    }

    const document = {
        accountType,
        environment,
        shortCode,
        tillNumber: accountType === "till" ? tillNumber : "",
        secrets,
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
