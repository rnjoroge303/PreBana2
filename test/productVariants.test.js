const assert = require("node:assert/strict");
const test = require("node:test");

test("product options validate and reserve their own price and stock", async () => {
    const controllerPath = require.resolve("../src/controllers/productController");
    const storePath = require.resolve("../src/models/productStore");
    const categoryStorePath = require.resolve("../src/models/categoryStore");
    const previousController = require.cache[controllerPath];
    const previousStore = require.cache[storePath];
    const previousCategoryStore = require.cache[categoryStorePath];
    let products = [{
        id: "PB-TEST-1",
        name: "Amara Body Lotion",
        price: 600,
        stock: 5,
        saleType: "percent",
        saleValue: 10,
        variants: [
            { id: "body-milk", name: "Body Milk", price: 600, stock: 2 },
            { id: "cocoa-butter", name: "Cocoa Butter", price: 800, stock: 3 }
        ]
    }];
    require.cache[storePath] = {
        id: storePath,
        filename: storePath,
        loaded: true,
        exports: {
            async readProducts() {
                return products;
            },
            async changeProducts(change) {
                const nextProducts = products.map((product) => ({
                    ...product,
                    variants: product.variants.map((variant) => ({ ...variant }))
                }));
                const result = await change(nextProducts);
                if (!result.skipWrite) products = nextProducts;
                return { ...result, products: nextProducts, productsCount: nextProducts.length };
            }
        }
    };
    require.cache[categoryStorePath] = {
        id: categoryStorePath,
        filename: categoryStorePath,
        loaded: true,
        exports: {
            async readCategories() {
                return [{ id: "body", subcategories: [] }];
            }
        }
    };
    delete require.cache[controllerPath];

    try {
        const controller = require(controllerPath);
        const invalid = await controller.checkStock([{ productId: "PB-TEST-1", quantity: 1 }]);
        assert.match(invalid.error, /Choose an available option/);

        const checked = await controller.checkStock([{
            productId: "PB-TEST-1",
            variantId: "cocoa-butter",
            quantity: 2
        }]);
        assert.equal(checked.itemsForOrder[0].name, "Amara Body Lotion - Cocoa Butter");
        assert.equal(checked.itemsForOrder[0].regularUnitPrice, 800);
        assert.equal(checked.itemsForOrder[0].unitPrice, 720);

        const reserved = await controller.reserveStock([{
            productId: "PB-TEST-1",
            variantId: "cocoa-butter",
            quantity: 2
        }]);
        assert.equal(reserved.itemsForOrder[0].variantId, "cocoa-butter");
        assert.equal(products[0].variants[1].stock, 1);
        assert.equal(products[0].stock, 3);

        await controller.restoreStock([{
            productId: "PB-TEST-1",
            variantId: "cocoa-butter",
            quantity: 2
        }]);
        assert.equal(products[0].variants[1].stock, 3);
        assert.equal(products[0].stock, 5);

        const response = {
            status(statusCode) {
                this.statusCode = statusCode;
                return this;
            },
            json(body) {
                this.body = body;
                return this;
            }
        };
        await controller.createProduct({
            body: {
                name: "Amara Body Lotion",
                category: "body",
                description: "Body care",
                saleType: "none",
                variantId: ["", ""],
                variantName: ["Body Milk", "Cocoa Butter"],
                variantPrice: ["500", "800"],
                variantStock: ["3", "4"]
            },
            files: []
        }, response, (error) => {
            throw error;
        });
        assert.equal(response.statusCode, 201);
        assert.equal(response.body.product.price, 500);
        assert.equal(response.body.product.stock, 7);
        assert.deepEqual(response.body.product.variants.map((variant) => variant.name), ["Body Milk", "Cocoa Butter"]);
    } finally {
        delete require.cache[controllerPath];
        delete require.cache[storePath];
        delete require.cache[categoryStorePath];
        if (previousController) require.cache[controllerPath] = previousController;
        if (previousStore) require.cache[storePath] = previousStore;
        if (previousCategoryStore) require.cache[categoryStorePath] = previousCategoryStore;
    }
});
