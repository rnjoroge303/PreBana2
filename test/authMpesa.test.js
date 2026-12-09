const assert = require("node:assert/strict");
const test = require("node:test");
const axios = require("axios");
const { getMpesaAccessToken } = require("../src/middleware/authMpesa");

test("access token requests do not fall back to merchant credentials in the environment", async () => {
    const envNames = ["MPESA_ENV", "MPESA_CONSUMER_KEY", "MPESA_CONSUMER_SECRET"];
    const previousEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
    const originalGet = axios.get;
    let requestCount = 0;
    process.env.MPESA_ENV = "production";
    process.env.MPESA_CONSUMER_KEY = "legacy-key";
    process.env.MPESA_CONSUMER_SECRET = "legacy-secret";
    axios.get = async () => {
        requestCount += 1;
        throw new Error("Unexpected OAuth request.");
    };

    try{
        await assert.rejects(
            getMpesaAccessToken({ environment: "production" }),
            /Configure Daraja consumer key and secret in owner M-Pesa settings/
        );
        assert.equal(requestCount, 0);
    } finally{
        axios.get = originalGet;
        for (const name of envNames){
            if (previousEnv[name] === undefined) delete process.env[name];
            else process.env[name] = previousEnv[name];
        }
    }
});
