function calculateProductPricing(product = {}) {
    const price = Number(product.price);
    const saleType = product.saleType === "percent" || product.saleType === "fixed"
        ? product.saleType
        : "none";
    const saleValue = Number(product.saleValue) || 0;
    let saleDiscountAmount = 0;

    if (saleType !== "none" && Number.isFinite(price) && price > 0 && saleValue > 0) {
        saleDiscountAmount = saleType === "percent"
            ? Math.round(price * saleValue / 100)
            : Math.round(saleValue);
        saleDiscountAmount = Math.min(saleDiscountAmount, Math.max(0, price - 1));
    }

    return {
        salePrice: Number.isFinite(price) ? price - saleDiscountAmount : 0,
        saleDiscountAmount,
        saleDiscountPercent: price > 0 ? Math.round(saleDiscountAmount / price * 100) : 0
    };
}

function validateSaleDiscount(price, saleType, saleValue) {
    const numericPrice = Number(price);
    const numericValue = Number(saleValue);
    if (saleType === "none") {
        return { saleType: "none", saleValue: 0 };
    }
    if (!Number.isFinite(numericValue) || !Number.isInteger(numericValue) || numericValue < 1) {
        return { error: "Enter a whole-number sale discount greater than zero." };
    }
    if (saleType === "percent") {
        if (numericValue > 99) {
            return { error: "Percentage discounts must be 1% to 99%." };
        }
    } else if (saleType === "fixed") {
        if (!Number.isFinite(numericPrice) || numericValue >= numericPrice) {
            return { error: "A fixed sale discount must be less than the product price." };
        }
    } else {
        return { error: "Choose a valid sale discount type." };
    }

    const pricing = calculateProductPricing({ price: numericPrice, saleType, saleValue: numericValue });
    if (pricing.saleDiscountAmount <= 0 || pricing.salePrice <= 0) {
        return { error: "The sale discount must leave a price greater than zero." };
    }
    return { saleType, saleValue: numericValue };
}

module.exports = { calculateProductPricing, validateSaleDiscount };
