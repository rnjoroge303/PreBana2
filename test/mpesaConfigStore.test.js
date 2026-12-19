const assert = require("node:assert/strict");
const test = require("node:test");
const { createFakeMongo } = require("../test-support/fakeMongo");

function installConfigStore(){
    const storePath = require.resolve("../src/models/mpesaConfigStore");
    const dbPath = require.resolve("../src/db/db");
    const previousStore = require.cache[storePath];
    const previousDb = require.cache[dbPath];
    const mongo = createFakeMongo();
    require.cache[dbPath] = {
        id: dbPath,
        filename: dbPath,
        loaded: true,
        exports: mongo
    };
    delete require.cache[storePath];
    return {
        store: require(storePath),
        mongo,
        restore(){
            delete require.cache[storePath];
            delete require.cache[dbPath];
            if (previousStore) require.cache[storePath] = previousStore;
            if (previousDb) require.cache[dbPath] = previousDb;
        }
    };
}

test("owner M-Pesa settings encrypt secrets and activate the configured Paybill", async () => {
    const envNames = [
        "MPESA_CONFIG_ENCRYPTION_KEY", "MPESA_ENV", "MPESA_SHORT_CODE",
        "MPESA_TILL_NUMBER", "MPESA_CONSUMER_KEY", "MPESA_CONSUMER_SECRET", "MPESA_PASSKEY"
    ];
    const previousEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
    process.env.MPESA_CONFIG_ENCRYPTION_KEY = "a".repeat(64);
    for (const name of envNames.slice(1)) process.env[name] = `legacy-${name}`;
    const dependencies = installConfigStore();
    try{
        const unconfigured = await dependencies.store.getPublicSettings();
        assert.deepEqual(unconfigured, {
            enabled: false,
            accountType: "till",
            environment: "sandbox",
            shortCode: "",
            accountNumber: "",
            c2bSandboxShortCode: "",
            tillNumber: "",
            nominatedNumber: "",
            credentialsConfigured: false,
            source: "unconfigured"
        });
        const emptyConfig = await dependencies.store.getActiveConfig();
        assert.equal(emptyConfig.consumerKey, "");
        assert.equal(emptyConfig.consumerSecret, "");

        await assert.rejects(
            dependencies.store.updateSettings({
                accountType: "paybill",
                environment: "production",
                shortCode: "123456",
                c2bSandboxShortCode: "600999",
                tillNumber: "",
                nominatedNumber: "254797510626",
                consumerKey: "",
                consumerSecret: "",
                passkey: ""
            }, "owner-1"),
            /Enter the Daraja consumer key/
        );

        const settings = await dependencies.store.updateSettings({
            accountType: "paybill",
            environment: "production",
            shortCode: "123456",
            c2bSandboxShortCode: "600999",
            tillNumber: "",
            nominatedNumber: "254797510626",
            consumerKey: "merchant-consumer-key",
            consumerSecret: "merchant-consumer-secret",
            passkey: "merchant-passkey"
        }, "owner-1");

        assert.deepEqual(settings, {
            enabled: true,
            accountType: "paybill",
            environment: "production",
            shortCode: "123456",
            accountNumber: "",
            c2bSandboxShortCode: "600999",
            tillNumber: "",
            nominatedNumber: "254797510626",
            credentialsConfigured: true,
            source: "database"
        });
        const savedDocument = dependencies.mongo.collections.get("mpesaConfig").documents.get("active");
        assert.doesNotMatch(JSON.stringify(savedDocument), /merchant-consumer-key|merchant-consumer-secret|merchant-passkey/);
        assert.equal(savedDocument.updatedBy, "owner-1");
        assert.equal((await dependencies.store.getActiveConfig()).accountType, "paybill");
        assert.equal((await dependencies.store.getActiveConfig()).consumerSecret, "merchant-consumer-secret");
        assert.equal((await dependencies.store.getActiveConfig()).c2bSandboxShortCode, "600999");
        const firstCallbackToken = (await dependencies.store.getActiveConfig()).callbackToken;
        assert.match(firstCallbackToken, /^[a-f0-9]{64}$/);

        await assert.rejects(
            dependencies.store.updateSettings({
                accountType: "till",
                environment: "sandbox",
                shortCode: "654321",
                tillNumber: "998877",
                consumerKey: "",
                consumerSecret: "",
                passkey: ""
            }, "owner-1"),
            /Enter the Daraja consumer key/
        );
        const preserved = await dependencies.store.updateSettings({
            accountType: "till",
            environment: "production",
            shortCode: "123456",
            tillNumber: "998877",
            consumerKey: "",
            consumerSecret: "",
            passkey: ""
        }, "owner-1");
        assert.equal(preserved.credentialsConfigured, true);
        assert.equal((await dependencies.store.getActiveConfig()).consumerKey, "merchant-consumer-key");
        assert.equal((await dependencies.store.getActiveConfig()).accountType, "till");
        assert.notEqual((await dependencies.store.getActiveConfig()).callbackToken, firstCallbackToken);
    } finally{
        dependencies.restore();
        for (const name of envNames){
            if (previousEnv[name] === undefined) delete process.env[name];
            else process.env[name] = previousEnv[name];
        }
    }
});

test("owner M-Pesa settings reject unsupported account and missing encryption key", async () => {
    const previousKey = process.env.MPESA_CONFIG_ENCRYPTION_KEY;
    delete process.env.MPESA_CONFIG_ENCRYPTION_KEY;
    const dependencies = installConfigStore();
    try{
        await assert.rejects(
            dependencies.store.updateSettings({
                accountType: "unknown",
                environment: "production",
                shortCode: "123456"
            }, "owner-1"),
            /Choose Till \/ Buy Goods or Paybill/
        );
        await assert.rejects(
            dependencies.store.updateSettings({
                accountType: "paybill",
                environment: "production",
                shortCode: "123456",
                consumerKey: "key",
                consumerSecret: "secret",
                passkey: "pass"
            }, "owner-1"),
            /MPESA_CONFIG_ENCRYPTION_KEY/
        );
    } finally{
        dependencies.restore();
        if (previousKey === undefined) delete process.env.MPESA_CONFIG_ENCRYPTION_KEY;
        else process.env.MPESA_CONFIG_ENCRYPTION_KEY = previousKey;
    }
});
