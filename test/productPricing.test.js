const assert = require("node:assert/strict");
const test = require("node:test");
const { calculateProductPricing, validateSaleDiscount } = require("../src/services/productPricing");

test("product sale pricing supports percentage and fixed discounts", () => {
    assert.deepEqual(calculateProductPricing({
        price: 850,
        saleType: "percent",
        saleValue: 20
    }), {
        salePrice: 680,
        saleDiscountAmount: 170,
        saleDiscountPercent: 20
    });

    assert.deepEqual(calculateProductPricing({
        price: 850,
        saleType: "fixed",
        saleValue: 150
    }), {
        salePrice: 700,
        saleDiscountAmount: 150,
        saleDiscountPercent: 18
    });
});

test("sale discounts must be positive, valid, and leave a non-zero product price", () => {
    assert.deepEqual(validateSaleDiscount(850, "none", 0), {
        saleType: "none",
        saleValue: 0
    });
    assert.deepEqual(validateSaleDiscount(850, "percent", 25), {
        saleType: "percent",
        saleValue: 25
    });
    assert.match(validateSaleDiscount(850, "percent", 100).error, /1% to 99%/);
    assert.match(validateSaleDiscount(850, "fixed", 850).error, /less than the product price/);
    assert.match(validateSaleDiscount(1, "percent", 50).error, /greater than zero/);
});
