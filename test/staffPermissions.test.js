const assert = require("node:assert/strict");
const ejs = require("ejs");
const path = require("node:path");
const test = require("node:test");

test("staff product dashboard only renders actions that are granted", async () => {
    const view = path.resolve(__dirname, "../src/views/admin/staffDashboard.ejs");
    const html = await ejs.renderFile(view, {
        operator: { email: "staff@example.com", permissions: ["products_view"] },
        workspaceBase: "/pre/staff",
        products: [{
            id: "PB-TEST-1",
            name: "Test lotion",
            category: "body",
            price: 10,
            stock: 5,
            description: "",
            images: []
        }]
    });

    assert.match(html, /id="staffProductsPanel"/);
    assert.match(html, /href="\/pre\/staff#pos"/);
    assert.doesNotMatch(html, /id="staffAddProduct"/);
    assert.doesNotMatch(html, /id="staffProductForm"/);
    assert.doesNotMatch(html, /<button[^>]*data-staff-edit-product/);
});

test("staff POS and report scripts use staff-specific API routes", async () => {
    const view = path.resolve(__dirname, "../src/views/admin/staffDashboard.ejs");
    const html = await ejs.renderFile(view, {
        operator: { email: "staff@example.com", permissions: ["pos", "reports"] },
        workspaceBase: "/pre/staff",
        products: []
    });

    assert.match(html, /const posWorkspaceBase = "\/pre\/staff"/);
    assert.match(html, /const reportWorkspaceBase = "\/pre\/staff"/);
    assert.match(html, /\/pos\/sales/);
    assert.match(html, /\/reports\/daily/);
});

test("staff customer permission renders a searchable customer tab and unseen-order badge", async () => {
    const view = path.resolve(__dirname, "../src/views/admin/staffDashboard.ejs");
    const html = await ejs.renderFile(view, {
        operator: { email: "staff@example.com", permissions: ["customers_view", "products_view"] },
        workspaceBase: "/pre/staff",
        products: [{
            id: "PB-TEST-1",
            name: "Test lotion",
            category: "body",
            price: 10,
            stock: 5
        }],
        customers: [{
            name: "Jane Doe",
            email: "jane@example.com",
            phone: "0712345678",
            address: "Nairobi",
            orders: 2,
            totalSpent: 500,
            lastOrderAt: "2026-01-01T10:00:00.000Z"
        }]
    });

    assert.match(html, /data-staff-panel="customers"/);
    assert.match(html, /id="staffNewOrderBadge"/);
    assert.match(html, /Jane Doe/);
    assert.match(html, /id="staffCustomerSearch"/);
    assert.match(html, /id="staffProductSearch"/);
});

test("staff product permissions include catalog viewing and reject unknown grants", () => {
    const { validateStaffPermissions } = require("../src/services/staffPermissions");

    assert.deepEqual(
        validateStaffPermissions(["products_add", "products_edit"]).permissions,
        ["products_add", "products_edit", "products_view"]
    );
    assert.deepEqual(
        validateStaffPermissions([]),
        { permissions: [] }
    );
    assert.match(
        validateStaffPermissions(["team_admin"]).error,
        /invalid/
    );
});

test("staff permission middleware checks current database grants and admin bypasses them", async () => {
    const middlewarePath = require.resolve("../src/middleware/auth");
    const authControllerPath = require.resolve("../src/controllers/authController");
    const previousMiddleware = require.cache[middlewarePath];
    const previousAuthController = require.cache[authControllerPath];
    const previousJwtSecret = process.env.JWT_SECRET;
    let grants = ["products_view", "products_edit"];
    let lookups = 0;
    process.env.JWT_SECRET = "staff-permission-test-secret";
    require.cache[authControllerPath] = {
        id: authControllerPath,
        filename: authControllerPath,
        loaded: true,
        exports: {
            async getStaffPermissions() {
                lookups += 1;
                return grants;
            }
        }
    };
    delete require.cache[middlewarePath];

    function createResponse() {
        return {
            locals: {},
            status(statusCode) {
                this.statusCode = statusCode;
                return this;
            },
            json(body) {
                this.body = body;
                return this;
            }
        };
    }

    try {
        const { requirePermission } = require(middlewarePath);
        const checkEdit = requirePermission("products_edit");
        const allowedRequest = { authUser: { id: "staff-1", role: "staff" } };
        const allowedResponse = createResponse();
        let continued = false;
        await checkEdit(allowedRequest, allowedResponse, () => { continued = true; });
        assert.equal(continued, true);
        assert.deepEqual(allowedRequest.authUser.permissions, grants);

        grants = [];
        const deniedResponse = createResponse();
        await checkEdit({ authUser: { id: "staff-1", role: "staff" } }, deniedResponse, () => {
            assert.fail("A staff member without the current grant must be blocked.");
        });
        assert.equal(deniedResponse.statusCode, 403);
        assert.equal(lookups, 2);

        const adminResponse = createResponse();
        continued = false;
        await checkEdit({ authUser: { id: "admin-1", role: "admin" } }, adminResponse, () => {
            continued = true;
        });
        assert.equal(continued, true);
        assert.equal(lookups, 2);
    } finally {
        delete require.cache[middlewarePath];
        if (previousMiddleware) require.cache[middlewarePath] = previousMiddleware;
        if (previousAuthController) require.cache[authControllerPath] = previousAuthController;
        else delete require.cache[authControllerPath];
        if (previousJwtSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = previousJwtSecret;
    }
});
