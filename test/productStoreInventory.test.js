const assert = require("node:assert/strict");
const test = require("node:test");
const { createFakeMongo } = require("../test-support/fakeMongo");

test("fresh MongoDB products are seeded with image binaries stored in Vercel Blob", async () => {
    const productStorePath = require.resolve("../src/models/productStore");
    const databasePath = require.resolve("../src/db/db");
    const blobPath = require.resolve("@vercel/blob");
    const previousModules = new Map([
        [productStorePath, require.cache[productStorePath]],
        [databasePath, require.cache[databasePath]],
        [blobPath, require.cache[blobPath]]
    ]);
    const previousVercelValue = process.env.VERCEL;
    const previousVercelEnvironment = process.env.VERCEL_ENV;
    const mongo = createFakeMongo();
    const uploadedImages = [];
    process.env.VERCEL_ENV = "production";
    delete process.env.VERCEL;
    require.cache[databasePath] = {
        id: databasePath,
        filename: databasePath,
        loaded: true,
        exports: mongo
    };
    require.cache[blobPath] = {
        id: blobPath,
        filename: blobPath,
        loaded: true,
        exports: {
            async put(pathname, contents, options) {
                uploadedImages.push({ pathname, contents, options });
                return { url: `https://blob.example/${pathname}` };
            }
        }
    };
    delete require.cache[productStorePath];

    try {
        const productStore = require(productStorePath);
        const products = await productStore.readProducts();
        assert.ok(products.length > 0);
        assert.ok(uploadedImages.length > 0);
        assert.ok(uploadedImages.every((image) =>
            Buffer.isBuffer(image.contents)
            && image.options.access === "public"
            && image.options.contentType.startsWith("image/")
        ));
        assert.ok(products.every((product) => product.images.every((image) =>
            image.storage === "vercel-blob"
            && image.url.startsWith("https://blob.example/products/")
        )));
    } finally {
        for (const [modulePath, cachedModule] of previousModules){
            if (cachedModule) require.cache[modulePath] = cachedModule;
            else delete require.cache[modulePath];
        }
        if (previousVercelValue === undefined) delete process.env.VERCEL;
        else process.env.VERCEL = previousVercelValue;
        if (previousVercelEnvironment === undefined) delete process.env.VERCEL_ENV;
        else process.env.VERCEL_ENV = previousVercelEnvironment;
    }
});

test("MongoDB product storage keeps inventory operations idempotent", async () => {
    const productStorePath = require.resolve("../src/models/productStore");
    const databasePath = require.resolve("../src/db/db");
    const previousProductStore = require.cache[productStorePath];
    const previousDatabase = require.cache[databasePath];
    const mongo = createFakeMongo();
    const products = mongo.collections;
    const db = await mongo.getDb();
    await db.collection("productStoreState").insertOne({
        _id: "main",
        seeded: true,
        revision: 0
    });
    await db.collection("products").insertOne({
        _id: "PB-TEST-1",
        id: "PB-TEST-1",
        name: "Test lotion",
        category: "body",
        description: "Test product",
        price: 10,
        stock: 5,
        images: [{ url: "https://blob.example/product.jpg", storage: "vercel-blob" }],
        createdAt: "2025-01-01T00:00:00.000Z"
    });
    require.cache[databasePath] = {
        id: databasePath,
        filename: databasePath,
        loaded: true,
        exports: mongo
    };
    delete require.cache[productStorePath];

    try {
        const productStore = require(productStorePath);
        let changeCalls = 0;
        const reserve = (items) => {
            changeCalls += 1;
            items[0].stock -= 2;
            return {};
        };
        const restore = (items) => {
            changeCalls += 1;
            items[0].stock += 2;
            return {};
        };

        assert.equal((await productStore.readProducts())[0].stock, 5);

        await productStore.changeProducts(reserve, { orderId: "order-1", action: "reserve" });
        const repeatedReserve = await productStore.changeProducts(reserve, { orderId: "order-1", action: "reserve" });
        assert.equal(repeatedReserve.alreadyApplied, true);
        assert.equal(changeCalls, 1);
        assert.equal((await productStore.readProducts())[0].stock, 3);

        await productStore.changeProducts(restore, { orderId: "order-1", action: "restore" });
        const repeatedRestore = await productStore.changeProducts(restore, { orderId: "order-1", action: "restore" });
        assert.equal(repeatedRestore.alreadyApplied, true);
        assert.equal(changeCalls, 2);
        assert.equal((await productStore.readProducts())[0].stock, 5);

        const reserveAfterRestore = await productStore.changeProducts(reserve, {
            orderId: "order-1",
            action: "reserve"
        });
        assert.match(reserveAfterRestore.error, /already been returned/);
        assert.equal(changeCalls, 2);
        assert.equal((await productStore.readProducts())[0].stock, 5);
        assert.equal(products.get("products").documents.size, 1);
    } finally {
        delete require.cache[productStorePath];
        delete require.cache[databasePath];
        if (previousProductStore) require.cache[productStorePath] = previousProductStore;
        if (previousDatabase) require.cache[databasePath] = previousDatabase;
    }
});
