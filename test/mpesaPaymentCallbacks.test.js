const assert = require("node:assert/strict");
const test = require("node:test");
const { getC2BCallbackToken } = require("../src/services/mpesaC2b");

function installCallbackDependencies(){
    const callbackPath = require.resolve("../src/controllers/callbackurl");
    const checkoutPath = require.resolve("../src/controllers/checkoutController");
    const paymentPath = require.resolve("../src/models/paymentStore");
    const c2bPaymentPath = require.resolve("../src/models/c2bPaymentStore");
    const configPath = require.resolve("../src/models/mpesaConfigStore");
    const previousModules = new Map([
        [callbackPath, require.cache[callbackPath]],
        [checkoutPath, require.cache[checkoutPath]],
        [paymentPath, require.cache[paymentPath]],
        [c2bPaymentPath, require.cache[c2bPaymentPath]],
        [configPath, require.cache[configPath]]
    ]);
    const recordedPayments = [];
    const redeemedPayments = [];
    const recordedC2bPayments = [];
    let activeConfig = { shortCode: "600984" };
    require.cache[checkoutPath] = {
        id: checkoutPath,
        filename: checkoutPath,
        loaded: true,
        exports: {
            async applyMpesaCallback(requestId, callback){
                return {
                    id: requestId,
                    ...callback,
                    mpesa: callback.receipt ? { receipt: callback.receipt } : null
                };
            }
        }
    };
    require.cache[paymentPath] = {
        id: paymentPath,
        filename: paymentPath,
        loaded: true,
        exports: {
            normalizePhone(value){
                let digits = String(value || "").replace(/\D/g, "");
                if (digits.startsWith("0")) digits = `254${digits.slice(1)}`;
                if (digits.startsWith("7") || digits.startsWith("1")) digits = `254${digits}`;
                return /^254[17]\d{8}$/.test(digits) ? digits : null;
            },
            async recordPayment(payment){
                recordedPayments.push(payment);
                return payment;
            },
            async redeemPayment(receipt, phone, amount, orderId){
                redeemedPayments.push({ method: "exact", receipt, phone, amount, orderId });
                return null;
            },
            async redeemPaymentByReceipt(receipt, orderId){
                redeemedPayments.push({ method: "receipt", receipt, orderId });
                return { receipt };
            }
        }
    };
    require.cache[c2bPaymentPath] = {
        id: c2bPaymentPath,
        filename: c2bPaymentPath,
        loaded: true,
        exports: {
            async recordPayment(payment){
                recordedC2bPayments.push(payment);
                return payment;
            }
        }
    };
    require.cache[configPath] = {
        id: configPath,
        filename: configPath,
        loaded: true,
        exports: { async getActiveConfig(){ return activeConfig; } }
    };
    delete require.cache[callbackPath];
    return {
        controller: require(callbackPath),
        recordedPayments,
        recordedC2bPayments,
        redeemedPayments,
        setConfig(config){ activeConfig = config; },
        restore(){
            for (const [modulePath, cachedModule] of previousModules){
                delete require.cache[modulePath];
                if (cachedModule) require.cache[modulePath] = cachedModule;
            }
        }
    };
}

function response(){
    return {
        status(statusCode){
            this.statusCode = statusCode;
            return this;
        },
        json(body){
            this.body = body;
            return this;
        }
    };
}

test("STK success callback records transaction code, phone, and amount", async () => {
    const dependencies = installCallbackDependencies();
    try{
        const res = response();
        await dependencies.controller.handleMpesaCallback({
            body: {
                Body: {
                    stkCallback: {
                        CheckoutRequestID: "checkout-1",
                        ResultCode: 0,
                        ResultDesc: "Success",
                        CallbackMetadata: {
                            Item: [
                                { Name: "MpesaReceiptNumber", Value: "ABC12345" },
                                { Name: "Amount", Value: 250 },
                                { Name: "PhoneNumber", Value: 254712345678 }
                            ]
                        }
                    }
                }
            }
        }, res);

        assert.equal(res.statusCode, 200);
        assert.deepEqual(dependencies.recordedPayments[0], {
            receipt: "ABC12345",
            phone: 254712345678,
            amount: 250,
            source: "stk",
            payerName: null,
            paidAt: dependencies.recordedPayments[0].paidAt
        });
        assert.equal(dependencies.redeemedPayments[0].receipt, "ABC12345");
        assert.equal(dependencies.redeemedPayments.at(-1).orderId, "checkout-1");
    } finally{
        dependencies.restore();
    }
});

test("C2B callback requires its configured token and persists valid payments", async () => {
    const dependencies = installCallbackDependencies();
    const previousToken = process.env.MPESA_C2B_CALLBACK_TOKEN;
    process.env.MPESA_C2B_CALLBACK_TOKEN = "test-c2b-token";
    try{
        const rejected = response();
        await dependencies.controller.handleMpesaC2BConfirmation({
            query: {},
            body: { TransID: "C2B12345", TransAmount: "500", MSISDN: "254712345678" }
        }, rejected);
        assert.equal(rejected.statusCode, 403);
        assert.equal(dependencies.recordedPayments.length, 0);

        const accepted = response();
        await dependencies.controller.handleMpesaC2BConfirmation({
            query: { token: getC2BCallbackToken() },
            body: {
                TransID: "C2B12345",
                TransAmount: "500",
                MSISDN: "254712345678",
                BusinessShortCode: "600984",
                BillRefNumber: "TILL-1"
            }
        }, accepted);
        assert.equal(accepted.statusCode, 200);
        assert.equal(dependencies.recordedC2bPayments[0].source, "c2b");
        assert.equal(dependencies.recordedC2bPayments[0].receipt, "C2B12345");
        assert.equal(dependencies.recordedC2bPayments[0].amount, 500);
        assert.equal(dependencies.recordedC2bPayments[0].phone, "254712345678");
        assert.equal(dependencies.recordedC2bPayments[0].accountReference, "TILL-1");
        assert.equal(dependencies.recordedC2bPayments[0].allowMissingPhone, true);
    } finally{
        if (previousToken === undefined) delete process.env.MPESA_C2B_CALLBACK_TOKEN;
        else process.env.MPESA_C2B_CALLBACK_TOKEN = previousToken;
        dependencies.restore();
    }
});

test("C2B callbacks accept path tokens and permit the configured Buy Goods Till shortcode", async () => {
    const dependencies = installCallbackDependencies();
    const previousToken = process.env.MPESA_C2B_CALLBACK_TOKEN;
    process.env.MPESA_C2B_CALLBACK_TOKEN = "test-c2b-token";
    dependencies.setConfig({
        environment: "production",
        accountType: "till",
        shortCode: "1234567",
        tillNumber: "123456"
    });
    try{
        const validation = response();
        await dependencies.controller.handleMpesaC2BValidation({
            params: { token: getC2BCallbackToken() },
            body: { BusinessShortCode: "123456", TransAmount: "12.50" }
        }, validation);
        assert.deepEqual(validation.body, { ResultCode: 0, ResultDesc: "Accepted" });

        const confirmation = response();
        await dependencies.controller.handleMpesaC2BConfirmation({
            params: { token: getC2BCallbackToken() },
            body: {
                TransID: "c2bTill123",
                TransAmount: "12.50",
                MSISDN: "254712345678",
                BusinessShortCode: "123456",
                BillRefNumber: "INV-1"
            }
        }, confirmation);
        assert.equal(confirmation.statusCode, 200);
        assert.equal(dependencies.recordedC2bPayments[0].receipt, "C2BTILL123");
    } finally{
        if (previousToken === undefined) delete process.env.MPESA_C2B_CALLBACK_TOKEN;
        else process.env.MPESA_C2B_CALLBACK_TOKEN = previousToken;
        dependencies.restore();
    }
});

test("C2B confirmation persists payment history when its phone is unavailable", async () => {
    const dependencies = installCallbackDependencies();
    const previousToken = process.env.MPESA_C2B_CALLBACK_TOKEN;
    process.env.MPESA_C2B_CALLBACK_TOKEN = "test-c2b-token";
    try{
        const accepted = response();
        await dependencies.controller.handleMpesaC2BConfirmation({
            query: { token: getC2BCallbackToken() },
            body: {
                TransID: "C2B12346",
                TransAmount: "500",
                MSISDN: "2547******78",
                BusinessShortCode: "600984"
            }
        }, accepted);

        assert.equal(accepted.statusCode, 200);
        assert.equal(dependencies.recordedC2bPayments[0].receipt, "C2B12346");
        assert.equal(dependencies.recordedC2bPayments[0].phone, null);
        assert.equal(dependencies.recordedC2bPayments[0].allowMissingPhone, true);
    } finally{
        if (previousToken === undefined) delete process.env.MPESA_C2B_CALLBACK_TOKEN;
        else process.env.MPESA_C2B_CALLBACK_TOKEN = previousToken;
        dependencies.restore();
    }
});

test("C2B confirmation stores a masked-phone SHA-256 value without rejecting the payment", async () => {
    const dependencies = installCallbackDependencies();
    const previousToken = process.env.MPESA_C2B_CALLBACK_TOKEN;
    process.env.MPESA_C2B_CALLBACK_TOKEN = "test-c2b-token";
    const phoneHash = "ab".repeat(32);
    try{
        const accepted = response();
        await dependencies.controller.handleMpesaC2BConfirmation({
            params: { token: getC2BCallbackToken() },
            body: {
                TransID: "C2BHASH123",
                TransAmount: "500",
                MSISDN: phoneHash,
                BusinessShortCode: "600984"
            }
        }, accepted);

        assert.equal(accepted.statusCode, 200);
        assert.equal(dependencies.recordedC2bPayments[0].phone, null);
        assert.equal(dependencies.recordedC2bPayments[0].phoneHash, phoneHash);
        assert.equal(dependencies.recordedC2bPayments[0].allowMissingPhone, true);
    } finally{
        if (previousToken === undefined) delete process.env.MPESA_C2B_CALLBACK_TOKEN;
        else process.env.MPESA_C2B_CALLBACK_TOKEN = previousToken;
        dependencies.restore();
    }
});

test("C2B validation authenticates callbacks and checks shortcode and positive finite amount", async () => {
    const dependencies = installCallbackDependencies();
    const previousToken = process.env.MPESA_C2B_CALLBACK_TOKEN;
    process.env.MPESA_C2B_CALLBACK_TOKEN = "test-c2b-token";
    try{
        const unauthorized = response();
        await dependencies.controller.handleMpesaC2BValidation({
            query: {},
            body: { BusinessShortCode: "600984", TransAmount: "5.00" }
        }, unauthorized);
        assert.equal(unauthorized.statusCode, 403);
        assert.equal(unauthorized.body.ResultCode, "C2B00016");

        const accepted = response();
        await dependencies.controller.handleMpesaC2BValidation({
            query: { token: getC2BCallbackToken() },
            body: { BusinessShortCode: "600984", TransAmount: "5.00" }
        }, accepted);
        assert.deepEqual(accepted.body, { ResultCode: 0, ResultDesc: "Accepted" });

        const invalidAmount = response();
        await dependencies.controller.handleMpesaC2BValidation({
            query: { token: getC2BCallbackToken() },
            body: { BusinessShortCode: "600984", TransAmount: "0" }
        }, invalidAmount);
        assert.equal(invalidAmount.body.ResultCode, "C2B00013");

        const invalidShortCode = response();
        await dependencies.controller.handleMpesaC2BValidation({
            query: { token: getC2BCallbackToken() },
            body: { BusinessShortCode: "123456", TransAmount: "5" }
        }, invalidShortCode);
        assert.equal(invalidShortCode.body.ResultCode, "C2B00015");
    } finally{
        if (previousToken === undefined) delete process.env.MPESA_C2B_CALLBACK_TOKEN;
        else process.env.MPESA_C2B_CALLBACK_TOKEN = previousToken;
        dependencies.restore();
    }
});
