const assert = require("node:assert/strict");
const test = require("node:test");

test("shipping rates migrate from Vercel Blob once and subsequent updates persist in MySQL", async () => {
    const shippingStorePath = require.resolve("../src/models/shippingStore");
    const databasePath = require.resolve("../src/db/db");
    const blobPath = require.resolve("@vercel/blob");
    const previousModules = new Map([
        [shippingStorePath, require.cache[shippingStorePath]],
        [databasePath, require.cache[databasePath]],
        [blobPath, require.cache[blobPath]]
    ]);
    const previousVercelValue = process.env.VERCEL;
    const previousVercelEnvironment = process.env.VERCEL_ENV;
    const previousFetch = global.fetch;
    const initialRates = { Nairobi: 200, Mombasa: 75 };
    let seeded = 0;
    let storedRates;
    let blobReads = 0;

    async function execute(sql, parameters = []) {
        const query = sql.replace(/\s+/g, " ").trim();
        if (query.startsWith("INSERT IGNORE INTO prebana_shipping_store_lock")) {
            return [{ affectedRows: 1 }, []];
        }
        if (query.startsWith("SELECT seeded FROM prebana_shipping_store_lock")) {
            return [[{ seeded }], []];
        }
        if (query.startsWith("UPDATE prebana_shipping_store_lock")) {
            seeded = 1;
            return [{ affectedRows: 1 }, []];
        }
        if (query.startsWith("SELECT id FROM prebana_shipping_store_lock")) {
            return [[{ id: 1 }], []];
        }
        if (query.startsWith("INSERT INTO prebana_shipping_config")) {
            storedRates = JSON.parse(parameters[0]);
            return [{ affectedRows: 1 }, []];
        }
        if (query.startsWith("SELECT rates FROM prebana_shipping_config")) {
            return [storedRates ? [{ rates: storedRates }] : [], []];
        }
        return [[], []];
    }

    const connection = {
        async beginTransaction() {},
        async commit() {},
        async rollback() {},
        async execute(sql, parameters) {
            return execute(sql, parameters);
        },
        release() {}
    };
    const pool = {
        async query() {
            return [[], []];
        },
        async execute(sql, parameters) {
            return execute(sql, parameters);
        },
        async getConnection() {
            return connection;
        }
    };

    delete process.env.VERCEL;
    process.env.VERCEL_ENV = "production";
    global.fetch = async (url) => {
        blobReads += 1;
        assert.equal(url, "https://blob.example/shipping/rates.json");
        return { ok: true, json: async () => ({ rates: initialRates }) };
    };
    require.cache[databasePath] = {
        id: databasePath,
        filename: databasePath,
        loaded: true,
        exports: pool
    };
    require.cache[blobPath] = {
        id: blobPath,
        filename: blobPath,
        loaded: true,
        exports: {
            async list(options) {
                assert.deepEqual(options, { prefix: "shipping/rates.json", limit: 1 });
                return { blobs: [{ downloadUrl: "https://blob.example/shipping/rates.json" }] };
            }
        }
    };
    delete require.cache[shippingStorePath];

    try {
        const shippingStore = require(shippingStorePath);
        assert.deepEqual(await shippingStore.readRates(), shippingStore.normalizeRates(initialRates));
        assert.equal(blobReads, 1);

        const updatedRates = await shippingStore.updateRates({ Nairobi: 250 });
        assert.deepEqual(updatedRates, shippingStore.normalizeRates({ Nairobi: 250 }));
        assert.deepEqual(await shippingStore.readRates(), updatedRates);
        assert.equal(blobReads, 1);
    } finally {
        delete require.cache[shippingStorePath];
        for (const [modulePath, cachedModule] of previousModules) {
            if (cachedModule) {
                require.cache[modulePath] = cachedModule;
            } else {
                delete require.cache[modulePath];
            }
        }
        global.fetch = previousFetch;
        if (previousVercelValue === undefined) {
            delete process.env.VERCEL;
        } else {
            process.env.VERCEL = previousVercelValue;
        }
        if (previousVercelEnvironment === undefined) {
            delete process.env.VERCEL_ENV;
        } else {
            process.env.VERCEL_ENV = previousVercelEnvironment;
        }
    }
});
