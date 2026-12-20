const assert = require("node:assert/strict");
const test = require("node:test");

test("administrators can access M-Pesa settings while staff remain excluded", () => {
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
        assert.equal(isMpesaSettingsOwner({ role: "admin", email: "primary@example.com" }), true);
        assert.equal(isMpesaSettingsOwner({ role: "staff", email: "staff@example.com" }), false);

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
        requireMpesaSettingsOwner({ authUser: { role: "staff", email: "staff@example.com" } }, response, () => {
            assert.fail("A staff member must not continue.");
        });
        assert.equal(response.statusCode, 403);
        assert.match(response.body.error, /Only administrators/);

        let continued = false;
        requireMpesaSettingsOwner({ authUser: { role: "admin", email: "primary@example.com" } }, {}, () => {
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
