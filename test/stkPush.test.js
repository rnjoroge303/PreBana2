const assert = require("node:assert/strict");
const test = require("node:test");

function installStkPush(config){
    const pushPath = require.resolve("../src/controllers/stkPush");
    const authPath = require.resolve("../src/middleware/authMpesa");
    const configPath = require.resolve("../src/models/mpesaConfigStore");
    const axiosPath = require.resolve("axios");
    const previousModules = new Map([
        [pushPath, require.cache[pushPath]],
        [authPath, require.cache[authPath]],
        [configPath, require.cache[configPath]],
        [axiosPath, require.cache[axiosPath]]
    ]);
    let request;
    let tokenConfig;
    require.cache[authPath] = {
        id: authPath,
        filename: authPath,
        loaded: true,
        exports: { async getMpesaAccessToken(value){ tokenConfig = value; return "test-token"; } }
    };
    require.cache[configPath] = {
        id: configPath,
        filename: configPath,
        loaded: true,
        exports: { async getActiveConfig(){ return config; } }
    };
    require.cache[axiosPath] = {
        id: axiosPath,
        filename: axiosPath,
        loaded: true,
        exports: {
            async post(url, body, options){
                request = { url, body, options };
                return { status: 200, data: { ResponseCode: "0" } };
            }
        }
    };
    delete require.cache[pushPath];
    const previousCallback = process.env.MPESA_CALLBACK_URL;
    process.env.MPESA_CALLBACK_URL = "https://shop.example/api/mpesa/callback";
    return {
        get initiateStkPush(){ return require(pushPath).initiateStkPush; },
        get request(){ return request; },
        get tokenConfig(){ return tokenConfig; },
        restore(){
            for (const [modulePath, cachedModule] of previousModules){
                delete require.cache[modulePath];
                if (cachedModule) require.cache[modulePath] = cachedModule;
            }
            if (previousCallback === undefined) delete process.env.MPESA_CALLBACK_URL;
            else process.env.MPESA_CALLBACK_URL = previousCallback;
        }
    };
}

test("STK requests use Paybill transaction type and destination when configured", async () => {
    const config = {
        accountType: "paybill",
        environment: "production",
        shortCode: "123456",
        tillNumber: "",
        passkey: "passkey",
        consumerKey: "consumer-key",
        consumerSecret: "consumer-secret"
    };
    const dependencies = installStkPush(config);
    try{
        await dependencies.initiateStkPush({
            phoneNumber: "0712345678",
            amount: 250,
            accountReference: "ORDER1",
            transactionDesc: "Order payment"
        });
        assert.equal(dependencies.request.url, "https://api.safaricom.co.ke/mpesa/stkpush/v1/processrequest");
        assert.equal(dependencies.request.body.TransactionType, "CustomerPayBillOnline");
        assert.equal(dependencies.request.body.BusinessShortCode, "123456");
        assert.equal(dependencies.request.body.PartyB, "123456");
        assert.equal(dependencies.request.body.CallBackURL, "https://shop.example/api/stk/callback");
        assert.equal(dependencies.tokenConfig.consumerSecret, "consumer-secret");
    } finally{
        dependencies.restore();
    }
});

test("STK requests keep Buy Goods transaction type for Till configuration", async () => {
    const dependencies = installStkPush({
        accountType: "till",
        environment: "sandbox",
        shortCode: "654321",
        tillNumber: "998877",
        passkey: "passkey",
        consumerKey: "consumer-key",
        consumerSecret: "consumer-secret"
    });
    try{
        await dependencies.initiateStkPush({
            phoneNumber: "0712345678",
            amount: 250,
            accountReference: "ORDER1",
            transactionDesc: "Order payment"
        });
        assert.equal(dependencies.request.body.TransactionType, "CustomerBuyGoodsOnline");
        assert.equal(dependencies.request.body.PartyB, "998877");
        assert.equal(dependencies.request.body.CallBackURL, "https://shop.example/api/stk/callback");
    } finally{
        dependencies.restore();
    }
});

test("STK payment processing does not write progress details to the console", async () => {
    const dependencies = installStkPush({
        accountType: "paybill",
        environment: "production",
        shortCode: "123456",
        tillNumber: "",
        passkey: "passkey",
        consumerKey: "consumer-key",
        consumerSecret: "consumer-secret"
    });
    const consoleMethods = ["debug", "info", "log", "warn", "error"];
    const originalMethods = new Map(consoleMethods.map((method) => [method, console[method]]));
    const output = [];
    consoleMethods.forEach((method) => {
        console[method] = (...args) => output.push({ method, args });
    });
    try{
        await dependencies.initiateStkPush({
            phoneNumber: "0712345678",
            amount: 250,
            accountReference: "ORDER1",
            transactionDesc: "Order payment"
        });
        assert.deepEqual(output, []);
    } finally{
        consoleMethods.forEach((method) => { console[method] = originalMethods.get(method); });
        dependencies.restore();
    }
});
