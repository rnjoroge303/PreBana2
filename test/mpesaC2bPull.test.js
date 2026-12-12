const assert = require("node:assert/strict");
const test = require("node:test");
const {
    flattenTransactions,
    formatEatDate,
    getPullShortCode,
    normalizeNominatedNumber
} = require("../src/services/mpesaC2bPull");
const { buildC2BCallbackUrls } = require("../src/services/mpesaC2b");

test("C2B Pull helpers normalize the nominated number and shortcode", () => {
    assert.equal(normalizeNominatedNumber("0797510626"), "254797510626");
    assert.equal(normalizeNominatedNumber("254797510626"), "254797510626");
    assert.equal(normalizeNominatedNumber("123"), "");
    assert.equal(getPullShortCode({
        environment: "production",
        accountType: "till",
        shortCode: "1455011",
        tillNumber: "555555"
    }), "1455011");
    assert.equal(getPullShortCode({
        environment: "production",
        accountType: "paybill",
        shortCode: "1455011"
    }), "1455011");
});

test("C2B Pull helpers flatten transaction pages and format EAT dates", () => {
    assert.deepEqual(flattenTransactions({
        Response: [[
            { transactionId: "ABC12345", amount: "100.00" },
            { transactionId: "DEF12345", amount: "50.00" }
        ]]
    }), [
        { transactionId: "ABC12345", amount: "100.00" },
        { transactionId: "DEF12345", amount: "50.00" }
    ]);
    assert.match(formatEatDate(new Date("2026-12-12T10:15:13Z")), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
});

test("C2B callback URLs use HTTPS and contain no restricted route words", () => {
    const urls = buildC2BCallbackUrls(
        "https://prebanacosmetics.vercel.app",
        "a".repeat(64)
    );
    assert.equal(urls.validationUrl, `https://prebanacosmetics.vercel.app/api/c2b/validation/${"a".repeat(64)}`);
    assert.equal(urls.confirmationUrl, `https://prebanacosmetics.vercel.app/api/c2b/confirmation/${"a".repeat(64)}`);
    assert.doesNotMatch(urls.validationUrl, /\/\/api\/c2b\/\/|mpesa|safaricom|exec|sql|query|cmd|delete|update/i);
    assert.doesNotMatch(urls.confirmationUrl, /\/\/api\/c2b\/\/|mpesa|safaricom|exec|sql|query|cmd|delete|update/i);

    assert.throws(
        () => buildC2BCallbackUrls("http://shop.example", "a".repeat(64)),
        /must use HTTPS/
    );
});
