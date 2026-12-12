const assert = require("node:assert/strict");
const test = require("node:test");
const { getC2BCallbackToken } = require("../src/services/mpesaC2b");

function installRegistration(config, darajaResponse, tokenError){
    const registrationPath = require.resolve("../src/services/mpesaC2bRegistration");
    const authPath = require.resolve("../src/middleware/authMpesa");
    const configPath = require.resolve("../src/models/mpesaConfigStore");
    const axiosPath = require.resolve("axios");
    const previousModules = new Map([
        [registrationPath, require.cache[registrationPath]],
        [authPath, require.cache[authPath]],
        [configPath, require.cache[configPath]],
        [axiosPath, require.cache[axiosPath]]
    ]);
    const previousEnvironment = {
        callbackUrl: process.env.MPESA_CALLBACK_URL,
        callbackToken: process.env.MPESA_C2B_CALLBACK_TOKEN
    };
    const requests = [];
    const responses = Array.isArray(darajaResponse) ? [...darajaResponse] : [darajaResponse];
    require.cache[authPath] = {
        id: authPath,
        filename: authPath,
        loaded: true,
        exports: {
            async getMpesaAccessToken(){
                if (tokenError) throw tokenError;
                return "test-access-token";
            }
        }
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
                requests.push({ url, body, options });
                const nextResponse = responses.shift();
                if (nextResponse instanceof Error) throw nextResponse;
                return nextResponse;
            }
        }
    };
    process.env.MPESA_CALLBACK_URL = "https://shop.example/api/mpesa/callback";
    process.env.MPESA_C2B_CALLBACK_TOKEN = "private-MPESA-c2b-token";
    delete require.cache[registrationPath];

    return {
        get registerC2BUrls(){ return require(registrationPath).registerC2BUrls; },
        get request(){ return requests[requests.length - 1]; },
        get requests(){ return requests; },
        restore(){
            for (const [modulePath, cachedModule] of previousModules){
                delete require.cache[modulePath];
                if (cachedModule) require.cache[modulePath] = cachedModule;
            }
            if (previousEnvironment.callbackUrl === undefined) delete process.env.MPESA_CALLBACK_URL;
            else process.env.MPESA_CALLBACK_URL = previousEnvironment.callbackUrl;
            if (previousEnvironment.callbackToken === undefined) delete process.env.MPESA_C2B_CALLBACK_TOKEN;
            else process.env.MPESA_C2B_CALLBACK_TOKEN = previousEnvironment.callbackToken;
        }
    };
}

test("C2B URL registration sends secured callbacks and Completed response type", async () => {
    const dependencies = installRegistration({
        accountType: "paybill",
        environment: "production",
        shortCode: "600984",
        consumerKey: "consumer-key",
        consumerSecret: "consumer-secret"
    }, {
        data: {
            ResponseCode: "0",
            ResponseDescription: "Success",
            OriginatorCoversationID: "registration-123"
        }
    });

    try{
        const result = await dependencies.registerC2BUrls();
        const callbackToken = getC2BCallbackToken();
        assert.equal(dependencies.request.url, "https://api.safaricom.co.ke/mpesa/c2b/v2/registerurl");
        assert.equal(dependencies.request.options.headers.Authorization, "Bearer test-access-token");
        assert.deepEqual(dependencies.request.body, {
            ShortCode: "600984",
            ResponseType: "Completed",
            ValidationURL: `https://shop.example/api/c2b/validation/${callbackToken}`,
            ConfirmationURL: `https://shop.example/api/c2b/confirmation/${callbackToken}`
        });
        assert.doesNotMatch(dependencies.request.body.ValidationURL, /\?/);
        assert.doesNotMatch(dependencies.request.body.ConfirmationURL, /\?/);
        assert.match(callbackToken, /^[a-f0-9]{64}$/);
        assert.doesNotMatch(dependencies.request.body.ValidationURL, /mpesa/i);
        assert.doesNotMatch(dependencies.request.body.ConfirmationURL, /mpesa/i);
        assert.equal(result.environment, "production");
        assert.equal(result.requestId, "registration-123");
        assert.equal(JSON.stringify(result).includes("private-MPESA-c2b-token"), false);
    } finally{
        dependencies.restore();
    }
});

test("C2B URL registration accepts the corrected OriginatorConversationID response key", async () => {
    const dependencies = installRegistration({
        accountType: "paybill",
        environment: "production",
        shortCode: "600984",
        consumerKey: "consumer-key",
        consumerSecret: "consumer-secret"
    }, {
        data: {
            ResponseCode: "0",
            ResponseDescription: "Success",
            OriginatorConversationID: "registration-corrected-key"
        }
    });

    try{
        const result = await dependencies.registerC2BUrls();
        assert.equal(result.requestId, "registration-corrected-key");
    } finally{
        dependencies.restore();
    }
});

test("C2B URL registration uses the database callback token and rejects Safaricom errors", async () => {
    const databaseTokenDependencies = installRegistration({
        environment: "sandbox",
        shortCode: "600984",
        consumerKey: "consumer-key",
        consumerSecret: "consumer-secret",
        callbackToken: "database-callback-secret"
    }, { data: { ResponseCode: "0" } });
    try{
        delete process.env.MPESA_C2B_CALLBACK_TOKEN;
        await databaseTokenDependencies.registerC2BUrls();
        assert.doesNotMatch(databaseTokenDependencies.request.body.ConfirmationURL, /private-MPESA-c2b-token/i);
        assert.match(databaseTokenDependencies.request.body.ConfirmationURL, /\/api\/c2b\/confirmation\/[a-f0-9]{64}$/);
    } finally{
        databaseTokenDependencies.restore();
    }

    const failedDependencies = installRegistration({
        environment: "sandbox",
        shortCode: "600984",
        consumerKey: "consumer-key",
        consumerSecret: "consumer-secret"
    }, { data: { ResponseCode: "500", ResponseDescription: "URLs are already registered." } });
    try{
        await assert.rejects(
            failedDependencies.registerC2BUrls(),
            (error) => error.statusCode === 502 && /already registered/.test(error.message)
        );
    } finally{
        failedDependencies.restore();
    }
});

test("C2B URL registration returns exact HTTP and Daraja error data", async () => {
    const dependencies = installRegistration({
        environment: "sandbox",
        shortCode: "600984",
        consumerKey: "consumer-key",
        consumerSecret: "consumer-secret"
    }, {
        status: 503,
        data: {
            errorCode: "500.001.1001",
            errorMessage: "Service is currently unreachable",
            errorField: "ValidationURL"
        }
    });
    try{
        await assert.rejects(
            dependencies.registerC2BUrls(),
            (error) => error.statusCode === 502
                && error.darajaHttpStatus === 503
                && error.darajaData.errorCode === "500.001.1001"
                && /HTTP 503.*500\.001\.1001.*Service is currently unreachable/.test(error.message)
        );
    } finally{
        dependencies.restore();
    }
});

test("C2B URL registration identifies already-registered URLs by Daraja code", async () => {
    const dependencies = installRegistration({
        environment: "production",
        shortCode: "1455011",
        consumerKey: "consumer-key",
        consumerSecret: "consumer-secret"
    }, {
        status: 500,
        data: {
            errorCode: "500.003.1001",
            errorMessage: "Service is currently unreachable. Please try again later."
        }
    });

    try{
        await assert.rejects(
            dependencies.registerC2BUrls(),
            (error) => error.statusCode === 409
                && error.darajaHttpStatus === 500
                && error.darajaData.errorCode === "500.003.1001"
                && /already registered/.test(error.message)
        );
    } finally{
        dependencies.restore();
    }
});

test("C2B URL registration identifies an access-token service failure separately", async () => {
    const tokenError = new Error("Safaricom token service unavailable");
    tokenError.response = {
        status: 503,
        data: { errorMessage: "Service is currently unreachable. Please try again later" }
    };
    const dependencies = installRegistration({
        environment: "sandbox",
        shortCode: "174379",
        consumerKey: "consumer-key",
        consumerSecret: "consumer-secret"
    }, { data: { ResponseCode: "0" } }, tokenError);

    try{
        await assert.rejects(
            dependencies.registerC2BUrls(),
            (error) => error.statusCode === 502
                && /access-token request failed \(HTTP 503\): Service is currently unreachable/.test(error.message)
        );
        assert.equal(dependencies.request, undefined);
    } finally{
        dependencies.restore();
    }
});

test("C2B URL registration preserves OAuth HTTP status when Safaricom sends no message", async () => {
    const tokenError = new Error("Safaricom rejected the token request");
    tokenError.response = { status: 400, data: {} };
    const dependencies = installRegistration({
        environment: "production",
        shortCode: "600984",
        consumerKey: "consumer-key",
        consumerSecret: "consumer-secret"
    }, { data: { ResponseCode: "0" } }, tokenError);

    try{
        await assert.rejects(
            dependencies.registerC2BUrls(),
            (error) => error.statusCode === 502
                && /Could not obtain a Safaricom access token \(HTTP 400\)/.test(error.message)
        );
        assert.equal(dependencies.request, undefined);
    } finally{
        dependencies.restore();
    }
});

test("C2B URL registration uses the business shortcode, not the Till number, for Buy Goods", async () => {
    const dependencies = installRegistration({
        accountType: "till",
        environment: "production",
        shortCode: "1455011",
        tillNumber: "1933730",
        consumerKey: "consumer-key",
        consumerSecret: "consumer-secret"
    }, { data: { ResponseCode: "0", ResponseDescription: "Success" } });

    try{
        const result = await dependencies.registerC2BUrls();
        assert.equal(dependencies.request.url, "https://api.safaricom.co.ke/mpesa/c2b/v2/registerurl");
        assert.equal(dependencies.request.body.ShortCode, "1455011");
        assert.equal(result.shortCode, "1455011");
    } finally{
        dependencies.restore();
    }
});

test("sandbox C2B registration uses the configured C2B shortcode override", async () => {
    const dependencies = installRegistration({
        accountType: "paybill",
        environment: "sandbox",
        shortCode: "174379",
        c2bSandboxShortCode: "600999",
        consumerKey: "consumer-key",
        consumerSecret: "consumer-secret"
    }, { data: { ResponseCode: "0", ResponseDescription: "Success" } });

    try{
        const result = await dependencies.registerC2BUrls();
        assert.equal(dependencies.request.url, "https://sandbox.safaricom.co.ke/mpesa/c2b/v2/registerurl");
        assert.equal(dependencies.request.body.ShortCode, "600999");
        assert.equal(result.shortCode, "600999");
    } finally{
        dependencies.restore();
    }
});

test("sandbox C2B registration defaults to shortcode 600984 when no override is set", async () => {
    const dependencies = installRegistration({
        accountType: "paybill",
        environment: "sandbox",
        shortCode: "174379",
        consumerKey: "consumer-key",
        consumerSecret: "consumer-secret"
    }, { data: { ResponseCode: "0", ResponseDescription: "Success" } });

    try{
        const result = await dependencies.registerC2BUrls();
        assert.equal(dependencies.request.body.ShortCode, "600984");
        assert.equal(result.shortCode, "600984");
    } finally{
        dependencies.restore();
    }
});

test("sandbox C2B registration uses v2 only", async () => {
    const dependencies = installRegistration({
        accountType: "paybill",
        environment: "sandbox",
        shortCode: "174379",
        consumerKey: "consumer-key",
        consumerSecret: "consumer-secret"
    }, { data: { ResponseCode: "0", ResponseDescription: "Success" } });

    try{
        const result = await dependencies.registerC2BUrls();
        assert.equal(dependencies.requests.length, 1);
        assert.equal(dependencies.requests[0].url, "https://sandbox.safaricom.co.ke/mpesa/c2b/v2/registerurl");
        assert.equal(result.endpoint, "/mpesa/c2b/v2/registerurl");
    } finally{
        dependencies.restore();
    }
});
