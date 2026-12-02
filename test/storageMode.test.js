const assert = require("node:assert/strict");
const test = require("node:test");
const { isVercelDeployment, usesBlobStorage } = require("../src/db/storageMode");

test("a Blob read-write token enables Blob storage outside Vercel", () => {
    const previousVercel = process.env.VERCEL;
    const previousVercelEnv = process.env.VERCEL_ENV;
    const previousBlobToken = process.env.BLOB_READ_WRITE_TOKEN;
    delete process.env.VERCEL;
    delete process.env.VERCEL_ENV;
    process.env.BLOB_READ_WRITE_TOKEN = "test-only-blob-token";

    try {
        assert.equal(isVercelDeployment(), false);
        assert.equal(usesBlobStorage(), true);
    } finally {
        if (previousVercel === undefined) delete process.env.VERCEL;
        else process.env.VERCEL = previousVercel;
        if (previousVercelEnv === undefined) delete process.env.VERCEL_ENV;
        else process.env.VERCEL_ENV = previousVercelEnv;
        if (previousBlobToken === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
        else process.env.BLOB_READ_WRITE_TOKEN = previousBlobToken;
    }
});
