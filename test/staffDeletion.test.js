const assert = require("node:assert/strict");
const test = require("node:test");
const { createFakeMongo } = require("../test-support/fakeMongo");

const authControllerPath = require.resolve("../src/controllers/authController");
const databasePath = require.resolve("../src/db/db");

test("staff deletion removes only staff accounts and returns not found for other IDs", async () => {
    const previousAuthController = require.cache[authControllerPath];
    const previousDatabase = require.cache[databasePath];
    const previousAdminEmail = process.env.ADMIN_EMAIL;
    const previousAdminPassword = process.env.ADMIN_PASSWORD;
    const mongo = createFakeMongo();
    const users = (await mongo.getDb()).collection("users");
    await users.insertOne({ _id: "staff-id", email: "staff@example.com", role: "staff" });
    await users.insertOne({ _id: "admin-id", email: "admin@example.com", role: "admin" });

    delete process.env.ADMIN_EMAIL;
    delete process.env.ADMIN_PASSWORD;
    require.cache[databasePath] = {
        id: databasePath,
        filename: databasePath,
        loaded: true,
        exports: mongo
    };
    delete require.cache[authControllerPath];
    const authController = require(authControllerPath);

    const createResponse = () => ({
        status(statusCode) {
            this.statusCode = statusCode;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        }
    });

    try {
        const successResponse = createResponse();
        await authController.deleteStaffAccount(
            { params: { id: "staff-id" } },
            successResponse,
            (error) => { throw error; }
        );
        assert.deepEqual(successResponse.body, { deleted: true });

        const adminResponse = createResponse();
        await authController.deleteStaffAccount(
            { params: { id: "admin-id" } },
            adminResponse,
            (error) => { throw error; }
        );
        assert.equal(adminResponse.statusCode, 404);
        assert.equal((await users.findOne({ _id: "admin-id" })).role, "admin");

        const missingResponse = createResponse();
        await authController.deleteStaffAccount(
            { params: { id: "missing-id" } },
            missingResponse,
            (error) => { throw error; }
        );
        assert.equal(missingResponse.statusCode, 404);
        assert.match(missingResponse.body.error, /not found/i);
    } finally {
        delete require.cache[authControllerPath];
        delete require.cache[databasePath];
        if (previousAuthController) require.cache[authControllerPath] = previousAuthController;
        if (previousDatabase) require.cache[databasePath] = previousDatabase;
        if (previousAdminEmail === undefined) delete process.env.ADMIN_EMAIL;
        else process.env.ADMIN_EMAIL = previousAdminEmail;
        if (previousAdminPassword === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = previousAdminPassword;
    }
});
