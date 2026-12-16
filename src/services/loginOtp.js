const crypto = require("node:crypto");
const { getDb } = require("../db/db");
const { sendLoginOtp } = require("./gmailApi");

const otpLifetimeMs = 10 * 60 * 1000;
const resendCooldownMs = 60 * 1000;
const maxAttempts = 5;
let collectionPromise;

function hashToken(token){
    return crypto.createHash("sha256").update(token).digest("hex");
}

function hashCode(userId, code){
    const secret = process.env.JWT_SECRET || "prebana-local-development-only";
    return crypto.createHmac("sha256", secret).update(`${userId}:${code}`).digest("hex");
}

function constantTimeEqual(left, right){
    const leftBuffer = Buffer.from(String(left || ""), "hex");
    const rightBuffer = Buffer.from(String(right || ""), "hex");
    return leftBuffer.length === rightBuffer.length
        && leftBuffer.length > 0
        && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

async function getCollection(){
    if (!collectionPromise){
        collectionPromise = (async () => {
            const db = await getDb();
            const collection = db.collection("loginOtpChallenges");
            await collection.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 });
            await collection.createIndex({ tokenHash: 1 }, { unique: true });
            return collection;
        })().catch((error) => {
            collectionPromise = null;
            throw error;
        });
    }
    return collectionPromise;
}

async function beginLoginOtp(user, currentToken = null, now = new Date()){
    const collection = await getCollection();
    const existing = await collection.findOne({ _id: user.id });
    const active = existing && new Date(existing.expiresAt).getTime() > now.getTime();
    if (active && now.getTime() - new Date(existing.sentAt).getTime() < resendCooldownMs){
        const sameSession = currentToken
            && constantTimeEqual(existing.tokenHash, hashToken(currentToken));
        return { status: sameSession ? "pending_cooldown" : "cooldown" };
    }

    const token = crypto.randomBytes(32).toString("base64url");
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
    const challenge = {
        userId: user.id,
        role: user.role,
        email: user.email,
        tokenHash: hashToken(token),
        codeHash: hashCode(user.id, code),
        attempts: 0,
        sentAt: now,
        expiresAt: new Date(now.getTime() + otpLifetimeMs)
    };
    await collection.updateOne(
        { _id: user.id },
        { $set: challenge },
        { upsert: true }
    );

    try{
        await sendLoginOtp({ email: user.email, code });
    } catch(error){
        await collection.deleteOne({ _id: user.id, tokenHash: challenge.tokenHash });
        const deliveryError = new Error("Could not deliver the login verification code.");
        deliveryError.code = "LOGIN_OTP_DELIVERY_FAILED";
        deliveryError.cause = error;
        throw deliveryError;
    }
    return { status: "sent", token };
}

async function verifyLoginOtp(token, code, now = new Date()){
    if (!token){
        return { status: "missing" };
    }
    const collection = await getCollection();
    const tokenHash = hashToken(token);
    const challenge = await collection.findOne({ tokenHash });
    if (!challenge){
        return { status: "missing" };
    }
    if (new Date(challenge.expiresAt).getTime() <= now.getTime()){
        await collection.deleteOne({ _id: challenge._id, tokenHash });
        return { status: "expired" };
    }
    if (challenge.attempts >= maxAttempts){
        await collection.deleteOne({ _id: challenge._id, tokenHash });
        return { status: "locked" };
    }

    const submittedCode = String(code || "");
    const matches = /^\d{6}$/.test(submittedCode)
        && constantTimeEqual(challenge.codeHash, hashCode(challenge.userId, submittedCode));
    if (!matches){
        const nextAttemptCount = challenge.attempts + 1;
        const result = await collection.updateOne(
            {
                _id: challenge._id,
                tokenHash,
                attempts: challenge.attempts,
                expiresAt: { $gt: now }
            },
            { $inc: { attempts: 1 } }
        );
        if (!result.matchedCount){
            return { status: "missing" };
        }
        if (nextAttemptCount >= maxAttempts){
            await collection.deleteOne({
                _id: challenge._id,
                tokenHash,
                attempts: nextAttemptCount
            });
            return { status: "locked" };
        }
        return { status: "invalid", email: challenge.email };
    }

    const consumed = await collection.deleteOne({
        _id: challenge._id,
        tokenHash,
        attempts: challenge.attempts,
        expiresAt: { $gt: now }
    });
    if (!consumed.deletedCount){
        return { status: "missing" };
    }
    return {
        status: "verified",
        userId: challenge.userId,
        role: challenge.role
    };
}

module.exports = { beginLoginOtp, verifyLoginOtp };
