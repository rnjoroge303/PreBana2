const crypto = require("node:crypto");
const { syncC2bPullTransactions } = require("../services/mpesaPullTransactions");

function hasValidCronSecret(req){
    const configuredSecret = Buffer.from(String(process.env.CRON_SECRET || ""));
    const authorization = String(req.get?.("authorization") || req.headers?.authorization || "");
    const match = /^Bearer\s+(.+)$/i.exec(authorization);
    const submittedSecret = Buffer.from(match?.[1] || "");
    return configuredSecret.length > 0
        && configuredSecret.length === submittedSecret.length
        && crypto.timingSafeEqual(configuredSecret, submittedSecret);
}

async function runC2bPullReconciliation(req, res){
    if (!process.env.CRON_SECRET){
        return res.status(503).json({ error: "Scheduled payment reconciliation is not configured." });
    }
    if (!hasValidCronSecret(req)){
        return res.status(401).json({ error: "Unauthorized." });
    }

    try{
        const result = await syncC2bPullTransactions();
        console.info("[M-Pesa C2B] Scheduled reconciliation completed.", {
            processedCount: result.processedCount,
            skippedCount: result.skippedCount,
            pageCount: result.pageCount
        });
        return res.json({ success: true, ...result });
    } catch(error){
        console.error("[M-Pesa C2B] Scheduled reconciliation failed.", {
            errorName: error instanceof Error ? error.name : "UnknownError",
            errorCode: error && typeof error === "object" && error.code !== undefined
                ? String(error.code)
                : undefined,
            httpStatus: error && typeof error === "object" ? error.response?.status : undefined,
            apiResponseCode: error && typeof error === "object"
                ? String(error.response?.data?.ResponseStatus || error.response?.data?.ResponseCode || "")
                : undefined
        });
        return res.status(502).json({ error: "Scheduled payment reconciliation failed." });
    }
}

module.exports = { runC2bPullReconciliation };
