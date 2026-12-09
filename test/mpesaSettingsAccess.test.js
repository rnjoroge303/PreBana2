const assert = require("node:assert/strict");
const test = require("node:test");

test("only the configured owner administrator can access M-Pesa settings", () => {
    const authPath = require.resolve("../src/middleware/auth");
    const previousAuthModule = require.cache[authPath];
    const envNames = ["JWT_SECRET", "MPESA_SETTINGS_OWNER_EMAIL", "ADMIN_EMAIL"];
    const previousEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
    process.env.JWT_SECRET = "test-only-jwt-secret";
    process.env.ADMIN_EMAIL = "primary@example.com";
    process.env.MPESA_SETTINGS_OWNER_EMAIL = "owner@example.com";
    delete require.cache[authPath];

    try {
        const { isMpesaSettingsOwner, requireMpesaSettingsOwner } = require(authPath);
        assert.equal(isMpesaSettingsOwner({ email: "OWNER@example.com" }), true);
        assert.equal(isMpesaSettingsOwner({ email: "primary@example.com" }), false);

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
        requireMpesaSettingsOwner({ authUser: { email: "primary@example.com" } }, response, () => {
            assert.fail("A non-owner administrator must not continue.");
        });
        assert.equal(response.statusCode, 403);
        assert.match(response.body.error, /configured store owner/);

        let continued = false;
        requireMpesaSettingsOwner({ authUser: { email: "owner@example.com" } }, {}, () => {
            continued = true;
        });
        assert.equal(continued, true);
    } finally {
        delete require.cache[authPath];
        if (previousAuthModule) require.cache[authPath] = previousAuthModule;
        for (const name of envNames) {
            if (previousEnv[name] === undefined) delete process.env[name];
            else process.env[name] = previousEnv[name];
        }
    }
});
