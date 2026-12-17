const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const ejs = require("ejs");
const path = require("node:path");
const test = require("node:test");
const { createFakeMongo } = require("../test-support/fakeMongo");

test("owner administrator credentials are separate from the protected bootstrap login", async () => {
    const authControllerPath = require.resolve("../src/controllers/authController");
    const authPath = require.resolve("../src/middleware/auth");
    const databasePath = require.resolve("../src/db/db");
    const previousModules = new Map(
        [authControllerPath, authPath, databasePath].map((modulePath) => [modulePath, require.cache[modulePath]])
    );
    const previousEnvironment = {
        adminEmail: process.env.ADMIN_EMAIL,
        adminPassword: process.env.ADMIN_PASSWORD,
        jwtSecret: process.env.JWT_SECRET
    };
    const bootstrapEmail = "bootstrap@example.com";
    const bootstrapPassword = "bootstrap-secret-123";
    const mongo = createFakeMongo();

    process.env.ADMIN_EMAIL = bootstrapEmail;
    process.env.ADMIN_PASSWORD = bootstrapPassword;
    process.env.JWT_SECRET = "owner-admin-test-secret";
    require.cache[databasePath] = {
        id: databasePath,
        filename: databasePath,
        loaded: true,
        exports: mongo
    };
    delete require.cache[authPath];
    delete require.cache[authControllerPath];

    const createResponse = () => ({
        status(statusCode) {
            this.statusCode = statusCode;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        },
        cookie(name, value) {
            this.cookieName = name;
            this.cookieValue = value;
            return this;
        }
    });

    try {
        const authController = require(authControllerPath);
        const { isMpesaSettingsOwner, requireSuperAdmin } = require(authPath);
        await authController.initializeUserStore();

        const initialAdmins = await authController.listAdminUsers();
        assert.equal(initialAdmins.length, 1);
        const bootstrapAdmin = initialAdmins[0];

        const createOwnerResponse = createResponse();
        await authController.updateOwnerAdminProfile({
            authUser: { id: bootstrapAdmin.id, email: bootstrapEmail, role: "admin" },
            body: {
                currentPassword: bootstrapPassword,
                email: "owner@example.com",
                password: "owner-password-123",
                confirmPassword: "owner-password-123"
            }
        }, createOwnerResponse, (error) => { throw error; });

        assert.equal(createOwnerResponse.body.success, true);
        assert.equal(createOwnerResponse.body.ownerAdmin.email, "owner@example.com");
        const users = (await mongo.getDb()).collection("users");
        const storedBootstrap = await users.findOne({ _id: bootstrapAdmin.id });
        const storedOwner = await users.findOne({ email: "owner@example.com" });
        assert.equal(await bcrypt.compare(bootstrapPassword, storedBootstrap.passwordHash), true);
        assert.equal(storedOwner.isSuperAdmin, true);

        const denied = createResponse();
        let continued = false;
        requireSuperAdmin(
            { authUser: { id: "ordinary-admin", email: "regular@example.com", role: "admin" } },
            denied,
            () => { continued = true; }
        );
        assert.equal(denied.statusCode, 403);
        assert.equal(continued, false);
        for (const privilegedAdmin of [
            { id: bootstrapAdmin.id, email: bootstrapEmail, role: "admin" },
            { id: storedOwner._id, email: storedOwner.email, role: "admin", isSuperAdmin: true }
        ]){
            continued = false;
            requireSuperAdmin({ authUser: privilegedAdmin }, createResponse(), () => { continued = true; });
            assert.equal(continued, true);
            assert.equal(isMpesaSettingsOwner(privilegedAdmin), true);
        }

        const updateOwnerResponse = createResponse();
        await authController.updateOwnerAdminProfile({
            authUser: { id: storedOwner._id, email: storedOwner.email, role: "admin", isSuperAdmin: true },
            body: {
                currentPassword: "owner-password-123",
                email: "new-owner@example.com",
                password: "updated-owner-password-123",
                confirmPassword: "updated-owner-password-123"
            }
        }, updateOwnerResponse, (error) => { throw error; });

        assert.equal(updateOwnerResponse.body.sessionUpdated, true);
        assert.equal(updateOwnerResponse.body.ownerAdmin.email, "new-owner@example.com");
        assert.equal(updateOwnerResponse.cookieName, "prebana_admin_token");

        const bootstrapAfterUpdate = await users.findOne({ _id: bootstrapAdmin.id });
        const ownerAfterUpdate = await users.findOne({ _id: storedOwner._id });
        assert.equal(bootstrapAfterUpdate.email, bootstrapEmail);
        assert.equal(await bcrypt.compare(bootstrapPassword, bootstrapAfterUpdate.passwordHash), true);
        assert.equal(ownerAfterUpdate.email, "new-owner@example.com");
        assert.equal(await bcrypt.compare("updated-owner-password-123", ownerAfterUpdate.passwordHash), true);

        const admins = await authController.listAdminUsers();
        assert.deepEqual(admins.map((admin) => admin.email).sort(), [bootstrapEmail, "new-owner@example.com"]);
        assert.equal((await authController.getOwnerAdminProfile()).email, "new-owner@example.com");

        const bootstrapCollisionResponse = createResponse();
        await authController.updateOwnerAdminProfile({
            authUser: { id: storedOwner._id, email: ownerAfterUpdate.email, role: "admin", isSuperAdmin: true },
            body: {
                currentPassword: "updated-owner-password-123",
                email: bootstrapEmail,
                password: "",
                confirmPassword: ""
            }
        }, bootstrapCollisionResponse, (error) => { throw error; });
        assert.equal(bootstrapCollisionResponse.statusCode, 409);

        const incorrectPasswordResponse = createResponse();
        await authController.updateOwnerAdminProfile({
            authUser: { id: storedOwner._id, email: ownerAfterUpdate.email, role: "admin", isSuperAdmin: true },
            body: {
                currentPassword: "wrong-password",
                email: "attacker@example.com",
                password: "",
                confirmPassword: ""
            }
        }, incorrectPasswordResponse, (error) => { throw error; });
        assert.equal(incorrectPasswordResponse.statusCode, 401);
        assert.equal((await users.findOne({ _id: storedOwner._id })).email, "new-owner@example.com");
    } finally {
        for (const [modulePath, cachedModule] of previousModules){
            delete require.cache[modulePath];
            if (cachedModule) require.cache[modulePath] = cachedModule;
        }
        if (previousEnvironment.adminEmail === undefined) delete process.env.ADMIN_EMAIL;
        else process.env.ADMIN_EMAIL = previousEnvironment.adminEmail;
        if (previousEnvironment.adminPassword === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = previousEnvironment.adminPassword;
        if (previousEnvironment.jwtSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousEnvironment.jwtSecret;
    }
});

test("bootstrap email collision does not break client or staff authentication", async () => {
    const authControllerPath = require.resolve("../src/controllers/authController");
    const authPath = require.resolve("../src/middleware/auth");
    const databasePath = require.resolve("../src/db/db");
    const previousModules = new Map(
        [authControllerPath, authPath, databasePath].map((modulePath) => [modulePath, require.cache[modulePath]])
    );
    const previousEnvironment = {
        adminEmail: process.env.ADMIN_EMAIL,
        adminPassword: process.env.ADMIN_PASSWORD,
        jwtSecret: process.env.JWT_SECRET
    };
    const mongo = createFakeMongo();
    process.env.ADMIN_EMAIL = "collision@example.com";
    process.env.ADMIN_PASSWORD = "collision-secret-123";
    process.env.JWT_SECRET = "collision-test-secret";
    require.cache[databasePath] = {
        id: databasePath,
        filename: databasePath,
        loaded: true,
        exports: mongo
    };
    delete require.cache[authPath];
    delete require.cache[authControllerPath];

    try{
        const authController = require(authControllerPath);
        const users = (await mongo.getDb()).collection("users");
        await users.insertOne({
            _id: "client-collision",
            email: "collision@example.com",
            role: "client",
            passwordHash: await bcrypt.hash("client-password-123", 4),
            createdAt: new Date(),
            permissions: []
        });

        await authController.initializeUserStore();

        const loginResponse = {
            status(statusCode){
                this.statusCode = statusCode;
                return this;
            },
            render(view, locals){
                this.view = view;
                this.locals = locals;
                return this;
            },
            redirect(path){
                this.redirectPath = path;
                return this;
            }
        };
        await authController.loginAdmin({
            body: { email: "collision@example.com", password: "client-password-123" },
            headers: {}
        }, loginResponse, (error) => { throw error; });

        assert.equal(loginResponse.statusCode, 401);
        assert.match(loginResponse.locals.error, /incorrect/);
    } finally{
        for (const [modulePath, cachedModule] of previousModules){
            delete require.cache[modulePath];
            if (cachedModule) require.cache[modulePath] = cachedModule;
        }
        if (previousEnvironment.adminEmail === undefined) delete process.env.ADMIN_EMAIL;
        else process.env.ADMIN_EMAIL = previousEnvironment.adminEmail;
        if (previousEnvironment.adminPassword === undefined) delete process.env.ADMIN_PASSWORD;
        else process.env.ADMIN_PASSWORD = previousEnvironment.adminPassword;
        if (previousEnvironment.jwtSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousEnvironment.jwtSecret;
    }
});

test("staff section lists administrator accounts separately from staff permissions", async () => {
    const view = path.resolve(__dirname, "../src/views/admin/includes/team.ejs");
    const html = await ejs.renderFile(view, {
        admins: [
            { email: "bootstrap@example.com", createdAt: "2025-01-01T00:00:00.000Z", isSuperAdmin: true },
            { email: "owner@example.com", createdAt: "2026-01-01T00:00:00.000Z", isSuperAdmin: true }
        ],
        staff: [],
        staffPermissionOptions: []
    });

    assert.match(html, /Administrator accounts/);
    assert.match(html, /bootstrap@example\.com/);
    assert.match(html, /owner@example\.com/);
    assert.match(html, /Owner administrator/);
    assert.match(html, /No staff accounts yet/);
});
