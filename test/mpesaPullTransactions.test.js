const assert = require("node:assert/strict");
const test = require("node:test");
const axios = require("axios");

function installPullDependencies(responses){
    const servicePath = require.resolve("../src/services/mpesaPullTransactions");
    const configPath = require.resolve("../src/models/mpesaConfigStore");
    const paymentPath = require.resolve("../src/models/paymentStore");
    const authPath = require.resolve("../src/middleware/authMpesa");
    const previousModules = new Map([
        [servicePath, require.cache[servicePath]],
        [configPath, require.cache[configPath]],
        [paymentPath, require.cache[paymentPath]],
        [authPath, require.cache[authPath]]
    ]);
    const originalPost = axios.post;
    const requests = [];
    const savedPayments = [];
    let responseIndex = 0;

    require.cache[configPath] = {
        id: configPath,
        filename: configPath,
        loaded: true,
        exports: {
            async getActiveConfig(){
                return {
                    environment: "production",
                    accountType: "till",
                    shortCode: "8123450",
                    tillNumber: "8123456",
                    consumerKey: "test-consumer-key",
                    consumerSecret: "test-consumer-secret"
                };
            }
        }
    };
    require.cache[paymentPath] = {
        id: paymentPath,
        filename: paymentPath,
        loaded: true,
        exports: {
            normalizeReceipt(value){
                return String(value || "").trim().toUpperCase();
            },
            normalizePhone(value){
                let digits = String(value || "").replace(/\D/g, "");
                if (digits.startsWith("0")) digits = `254${digits.slice(1)}`;
                return /^254[17]\d{8}$/.test(digits) ? digits : null;
            },
            async recordPayment(payment){
                savedPayments.push(payment);
                return payment;
            }
        }
    };
    require.cache[authPath] = {
        id: authPath,
        filename: authPath,
        loaded: true,
        exports: {
            async getMpesaAccessToken(config){
                assert.equal(config.environment, "production");
                return "test-access-token";
            }
        }
    };
    axios.post = async (url, body, options) => {
        requests.push({ url, body, options });
        return { data: responses[responseIndex++] };
    };
    delete require.cache[servicePath];

    return {
        service: require(servicePath),
        requests,
        savedPayments,
        restore(){
            axios.post = originalPost;
            for (const [modulePath, cachedModule] of previousModules){
                delete require.cache[modulePath];
                if (cachedModule) require.cache[modulePath] = cachedModule;
            }
        }
    };
}

test("daily pull imports nested C2B rows idempotently and keeps unavailable phone records", async () => {
    const dependencies = installPullDependencies([
        {
            ResponseStatus: "1000",
            Response: [[
                {
                    transactionId: "C2BPULL001",
                    trxDate: "2026-12-09T12:30:00Z",
                    msisdn: "254712345678",
                    amount: "250.00",
                    billreference: "ORDER-1",
                    sender: "Jane Doe"
                },
                {
                    transactionId: "C2BPULL002",
                    trxDate: "2026-12-09T12:45:00Z",
                    msisdn: "2547******78",
                    amount: "100.00",
                    billreference: "",
                    sender: "M-Pesa customer"
                }
            ]]
        },
        { ResponseStatus: "1001" }
    ]);
    try{
        const now = new Date("2026-12-10T00:00:00.000Z");
        const result = await dependencies.service.syncC2bPullTransactions({ now });

        assert.deepEqual(result, {
            processedCount: 2,
            skippedCount: 0,
            pageCount: 1,
            startDate: "2026-12-08 03:00:00",
            endDate: "2026-12-10 03:00:00"
        });
        assert.equal(dependencies.requests.length, 2);
        assert.equal(dependencies.requests[0].url, "https://api.safaricom.co.ke/pulltransactions/v1/query");
        assert.equal(dependencies.requests[0].body.ShortCode, "8123450");
        assert.equal(dependencies.requests[0].body.OffSetValue, "0");
        assert.equal(dependencies.requests[1].body.OffSetValue, "2");
        assert.equal(dependencies.requests[0].options.headers.Authorization, "Bearer test-access-token");
        assert.deepEqual(dependencies.savedPayments.map((payment) => ({
            receipt: payment.receipt,
            phone: payment.phone,
            amount: payment.amount,
            source: payment.source,
            allowMissingPhone: payment.allowMissingPhone
        })), [
            {
                receipt: "C2BPULL001",
                phone: "254712345678",
                amount: 250,
                source: "c2b",
                allowMissingPhone: true
            },
            {
                receipt: "C2BPULL002",
                phone: null,
                amount: 100,
                source: "c2b",
                allowMissingPhone: true
            }
        ]);
    } finally{
        dependencies.restore();
    }
});
