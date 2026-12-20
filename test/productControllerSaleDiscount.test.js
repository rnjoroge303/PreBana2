const assert = require("node:assert/strict");
const test = require("node:test");

test("bulk sale discounts update selected products atomically and can be cleared", async () => {
    const controllerPath = require.resolve("../src/controllers/productController");
    const storePath = require.resolve("../src/models/productStore");
    const previousController = require.cache[controllerPath];
    const previousStore = require.cache[storePath];
    let products = [
        { id: "PB-1", name: "Lotion", price: 500, stock: 3 },
        { id: "PB-2", name: "Serum", price: 1000, stock: 2 }
    ];
    const productStore = {
        async changeProducts(change) {
            const nextProducts = products.map((product) => ({ ...product }));
            const result = await change(nextProducts);
            if (!result.skipWrite) products = nextProducts;
            return { ...result, products: nextProducts, productsCount: nextProducts.length };
        }
    };
    require.cache[storePath] = {
        id: storePath,
        filename: storePath,
        loaded: true,
        exports: productStore
    };
    delete require.cache[controllerPath];

    try {
        const controller = require(controllerPath);
        const invoke = async (body) => {
            const response = {
                status(statusCode) {
                    this.statusCode = statusCode;
                    return this;
                },
                json(payload) {
                    this.body = payload;
                    return this;
                }
            };
            await controller.updateBulkSaleDiscount({ body }, response, (error) => {
                throw error;
            });
            return response;
        };

        const applied = await invoke({
            productIds: ["PB-1", "PB-2"],
            saleType: "percent",
            saleValue: 20
        });
        assert.equal(applied.body.products[0].salePrice, 400);
        assert.equal(applied.body.products[1].salePrice, 800);

        const rejected = await invoke({
            productIds: ["PB-1", "PB-2"],
            saleType: "fixed",
            saleValue: 600
        });
        assert.equal(rejected.statusCode, 400);
        assert.equal(products[0].saleType, "percent");
        assert.equal(products[1].saleType, "percent");

        const cleared = await invoke({
            productIds: ["PB-1"],
            saleType: "none",
            saleValue: 0
        });
        assert.equal(cleared.body.products[0].salePrice, 500);
        assert.equal(products[0].saleType, "none");
    } finally {
        delete require.cache[controllerPath];
        delete require.cache[storePath];
        if (previousController) require.cache[controllerPath] = previousController;
        if (previousStore) require.cache[storePath] = previousStore;
    }
});
