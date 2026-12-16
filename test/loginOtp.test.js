const assert = require("node:assert/strict");
const axios = require("axios");
const bcrypt = require("bcryptjs");
const test = require("node:test");
const { createFakeMongo } = require("../test-support/fakeMongo");

function installOtpService(){
    const servicePath = require.resolve("../src/services/loginOtp");
    const gmailPath = require.resolve("../src/services/gmailApi");
    const databasePath = require.resolve("../src/db/db");
    const previousModules = new Map(
        [servicePath, gmailPath, databasePath].map((modulePath) => [modulePath, require.cache[modulePath]])
    );
    const mongo = createFakeMongo();
    const sentCodes = [];
    require.cache[databasePath] = {
        id: databasePath,
        filename: databasePath,
        loaded: true,
        exports: mongo
    };
    require.cache[gmailPath] = {
        id: gmailPath,
        filename: gmailPath,
        loaded: true,
        exports: {
            async sendLoginOtp(message){
                sentCodes.push(message);
            }
        }
    };
    delete require.cache[servicePath];
    return {
        service: require(servicePath),
        mongo,
        sentCodes,
        restore(){
            for (const [modulePath, cachedModule] of previousModules){
                delete require.cache[modulePath];
                if (cachedModule) require.cache[modulePath] = cachedModule;
            }
        }
    };
}

test("admin and staff OTP challenges are delivered, rate-limited, and single-use", async () => {
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = "login-otp-test-secret";
    const dependencies = installOtpService();
    try{
        const now = new Date("2026-12-16T12:00:00.000Z");
        const user = { id: "staff-1", email: "staff@example.com", role: "staff" };
        const started = await dependencies.service.beginLoginOtp(user, null, now);
        assert.equal(started.status, "sent");
        assert.equal(dependencies.sentCodes.length, 1);
        assert.equal(dependencies.sentCodes[0].email, user.email);
        assert.match(dependencies.sentCodes[0].code, /^\d{6}$/);

        assert.equal(
            (await dependencies.service.beginLoginOtp(user, started.token, new Date(now.getTime() + 30000))).status,
            "pending_cooldown"
        );
        assert.equal(
            (await dependencies.service.beginLoginOtp(user, null, new Date(now.getTime() + 30000))).status,
            "cooldown"
        );

        const verified = await dependencies.service.verifyLoginOtp(
            started.token,
            dependencies.sentCodes[0].code,
            new Date(now.getTime() + 30000)
        );
        assert.deepEqual(verified, { status: "verified", userId: user.id, role: user.role });
        assert.equal(
            (await dependencies.service.verifyLoginOtp(started.token, dependencies.sentCodes[0].code)).status,
            "missing"
        );

        const challenges = dependencies.mongo.collections.get("loginOtpChallenges");
        assert.equal(challenges.indexes[0].options.expireAfterSeconds, 0);
    } finally{
        dependencies.restore();
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    }
});

test("OTP challenges expire and are locked after five incorrect attempts", async () => {
    const previousSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = "login-otp-test-secret";
    const dependencies = installOtpService();
    try{
        const now = new Date("2026-12-16T12:00:00.000Z");
        const expired = await dependencies.service.beginLoginOtp(
            { id: "admin-expired", email: "admin@example.com", role: "admin" },
            null,
            now
        );
        const expiredResult = await dependencies.service.verifyLoginOtp(
            expired.token,
            dependencies.sentCodes[0].code,
            new Date(now.getTime() + 10 * 60 * 1000)
        );
        assert.equal(expiredResult.status, "expired");

        const user = { id: "admin-locked", email: "owner@example.com", role: "admin" };
        const started = await dependencies.service.beginLoginOtp(user, null, now);
        const actualCode = dependencies.sentCodes[1].code;
        const incorrectCode = actualCode === "000000" ? "000001" : "000000";
        for (let attempt = 1; attempt <= 5; attempt += 1){
            const result = await dependencies.service.verifyLoginOtp(started.token, incorrectCode, now);
            assert.equal(result.status, attempt === 5 ? "locked" : "invalid");
        }
        assert.equal(
            (await dependencies.service.verifyLoginOtp(started.token, actualCode, now)).status,
            "missing"
        );
    } finally{
        dependencies.restore();
        if (previousSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousSecret;
    }
});

test("Gmail API delivery exchanges the refresh token and sends a base64url message", async () => {
    const configKeys = [
        "GMAIL_OAUTH_CLIENT_ID",
        "GMAIL_OAUTH_CLIENT_SECRET",
        "GMAIL_OAUTH_REFRESH_TOKEN",
        "GMAIL_FROM_EMAIL"
    ];
    const previousConfig = new Map(configKeys.map((key) => [key, process.env[key]]));
    const originalPost = axios.post;
    const requests = [];
    Object.assign(process.env, {
        GMAIL_OAUTH_CLIENT_ID: "oauth-client",
        GMAIL_OAUTH_CLIENT_SECRET: "oauth-secret",
        GMAIL_OAUTH_REFRESH_TOKEN: "refresh-token",
        GMAIL_FROM_EMAIL: "sender@example.com"
    });
    axios.post = async (...args) => {
        requests.push(args);
        return requests.length === 1 ? { data: { access_token: "access-token" } } : { data: {} };
    };

    try{
        const { sendLoginOtp } = require("../src/services/gmailApi");
        await sendLoginOtp({ email: "staff@example.com", code: "012345" });

        assert.equal(requests.length, 2);
        assert.equal(requests[0][0], "https://oauth2.googleapis.com/token");
        const tokenRequest = new URLSearchParams(requests[0][1]);
        assert.equal(tokenRequest.get("refresh_token"), "refresh-token");
        assert.equal(tokenRequest.get("grant_type"), "refresh_token");
        assert.equal(requests[1][0], "https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
        assert.equal(requests[1][2].headers.Authorization, "Bearer access-token");
        const rawMessage = Buffer.from(requests[1][1].raw, "base64url").toString("utf8");
        assert.match(rawMessage, /To: staff@example\.com/);
        assert.match(rawMessage, /Your PreBana admin\/staff sign-in code is 012345/);
    } finally{
        axios.post = originalPost;
        for (const [key, value] of previousConfig){
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
});

test("Gmail API failures report the stage and provider code without logging secrets", async () => {
    const configKeys = [
        "GMAIL_OAUTH_CLIENT_ID",
        "GMAIL_OAUTH_CLIENT_SECRET",
        "GMAIL_OAUTH_REFRESH_TOKEN",
        "GMAIL_FROM_EMAIL"
    ];
    const previousConfig = new Map(configKeys.map((key) => [key, process.env[key]]));
    const originalPost = axios.post;
    Object.assign(process.env, {
        GMAIL_OAUTH_CLIENT_ID: "oauth-client",
        GMAIL_OAUTH_CLIENT_SECRET: "oauth-secret",
        GMAIL_OAUTH_REFRESH_TOKEN: "refresh-token",
        GMAIL_FROM_EMAIL: "sender@example.com"
    });

    try{
        const { sendLoginOtp } = require("../src/services/gmailApi");
        axios.post = async () => {
            const error = new Error("Request failed with status code 401");
            error.response = {
                status: 401,
                data: {
                    error: "invalid_client",
                    error_description: "The OAuth client was not found."
                }
            };
            throw error;
        };
        await assert.rejects(sendLoginOtp({ email: "staff@example.com", code: "012345" }), (error) => {
            assert.equal(error.stage, "OAuth token refresh");
            assert.equal(error.statusCode, 401);
            assert.equal(error.providerCode, "invalid_client");
            assert.equal(error.providerMessage, "The OAuth client was not found.");
            assert.doesNotMatch(error.message, /oauth-secret|refresh-token/);
            return true;
        });

        axios.post = async (url) => {
            if (url === "https://oauth2.googleapis.com/token"){
                return { data: { access_token: "access-token" } };
            }
            const error = new Error("Request failed with status code 401");
            error.response = {
                status: 401,
                data: {
                    error: {
                        status: "UNAUTHENTICATED",
                        message: "Invalid Credentials"
                    }
                }
            };
            throw error;
        };
        await assert.rejects(sendLoginOtp({ email: "staff@example.com", code: "012345" }), (error) => {
            assert.equal(error.stage, "Gmail send");
            assert.equal(error.statusCode, 401);
            assert.equal(error.providerCode, "UNAUTHENTICATED");
            assert.equal(error.providerMessage, "Invalid Credentials");
            return true;
        });
    } finally{
        axios.post = originalPost;
        for (const [key, value] of previousConfig){
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
});

test("admin and staff password login cannot issue an authenticated cookie before OTP verification", async () => {
    const modulePaths = [
        "../src/controllers/authController",
        "../src/middleware/auth",
        "../src/middleware/activityLogger",
        "../src/models/activityLogStore",
        "../src/services/loginOtp",
        "../src/services/gmailApi",
        "../src/db/db"
    ].map((modulePath) => require.resolve(modulePath));
    const previousModules = new Map(modulePaths.map((modulePath) => [modulePath, require.cache[modulePath]]));
    const previousEnvironment = {
        adminEmail: process.env.ADMIN_EMAIL,
        adminPassword: process.env.ADMIN_PASSWORD,
        jwtSecret: process.env.JWT_SECRET
    };
    const mongo = createFakeMongo();
    const sentCodes = [];

    process.env.ADMIN_EMAIL = "admin@example.com";
    process.env.ADMIN_PASSWORD = "bootstrap-password-123";
    process.env.JWT_SECRET = "admin-staff-login-test-secret";
    for (const modulePath of modulePaths.slice(0, -1)){
        delete require.cache[modulePath];
    }
    const databasePath = require.resolve("../src/db/db");
    const gmailPath = require.resolve("../src/services/gmailApi");
    require.cache[databasePath] = {
        id: databasePath,
        filename: databasePath,
        loaded: true,
        exports: mongo
    };
    require.cache[gmailPath] = {
        id: gmailPath,
        filename: gmailPath,
        loaded: true,
        exports: {
            async sendLoginOtp(message){
                sentCodes.push(message);
            }
        }
    };

    const createResponse = () => ({
        cookies: {},
        status(statusCode){
            this.statusCode = statusCode;
            return this;
        },
        render(view, locals){
            this.view = view;
            this.locals = locals;
            return this;
        },
        cookie(name, value){
            this.cookies[name] = value;
            return this;
        },
        clearCookie(name){
            delete this.cookies[name];
            return this;
        },
        redirect(path){
            this.redirectPath = path;
            return this;
        }
    });

    try{
        const authController = require("../src/controllers/authController");
        await authController.initializeUserStore();
        const users = (await mongo.getDb()).collection("users");
        await users.insertOne({
            _id: "staff-otp-test",
            email: "staff@example.com",
            role: "staff",
            passwordHash: await bcrypt.hash("staff-password-123", 4),
            createdAt: new Date(),
            permissions: []
        });

        const cases = [
            { email: "admin@example.com", password: "bootstrap-password-123", role: "admin", path: "/pre/admin" },
            { email: "staff@example.com", password: "staff-password-123", role: "staff", path: "/pre/staff#pos" }
        ];
        for (const entry of cases){
            const loginResponse = createResponse();
            await authController.loginAdmin({
                body: { email: entry.email, password: entry.password },
                headers: {}
            }, loginResponse, (error) => { throw error; });

            assert.equal(loginResponse.view, "admin/login");
            assert.equal(loginResponse.locals.otpPending, true);
            assert.equal(Object.keys(loginResponse.cookies).some((name) => name.endsWith("_token")), false);
            assert.ok(loginResponse.cookies.prebana_admin_login_otp);

            const wrongCodeResponse = createResponse();
            const token = loginResponse.cookies.prebana_admin_login_otp;
            const actualCode = sentCodes[sentCodes.length - 1].code;
            const wrongCode = actualCode === "000000" ? "000001" : "000000";
            await authController.verifyAdminLoginOtp({
                body: { code: wrongCode },
                headers: { cookie: `prebana_admin_login_otp=${encodeURIComponent(token)}` }
            }, wrongCodeResponse, (error) => { throw error; });
            assert.equal(wrongCodeResponse.statusCode, 401);
            assert.equal(wrongCodeResponse.locals.otpPending, true);
            assert.equal(wrongCodeResponse.locals.maskedEmail, `${entry.email[0]}***@${entry.email.split("@")[1]}`);
            assert.equal(Object.keys(wrongCodeResponse.cookies).some((name) => name.endsWith("_token")), false);

            const verifyResponse = createResponse();
            await authController.verifyAdminLoginOtp({
                body: { code: actualCode },
                headers: { cookie: `prebana_admin_login_otp=${encodeURIComponent(token)}` }
            }, verifyResponse, (error) => { throw error; });

            assert.equal(verifyResponse.redirectPath, entry.path);
            assert.ok(verifyResponse.cookies[`prebana_${entry.role}_token`]);
            assert.equal(verifyResponse.cookies.prebana_admin_login_otp, undefined);
        }

        const signupResponse = createResponse();
        await authController.signupAdmin({
            body: {
                email: "new-admin@example.com",
                password: "new-admin-password-123",
                confirmPassword: "new-admin-password-123"
            },
            headers: {}
        }, signupResponse, (error) => { throw error; });
        assert.equal(signupResponse.locals.otpPending, true);
        assert.equal(signupResponse.cookies.prebana_admin_token, undefined);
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
