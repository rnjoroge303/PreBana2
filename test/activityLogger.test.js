const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const test = require("node:test");

function installActivityLogger(){
    const loggerPath = require.resolve("../src/middleware/activityLogger");
    const storePath = require.resolve("../src/models/activityLogStore");
    const previousLogger = require.cache[loggerPath];
    const previousStore = require.cache[storePath];
    const events = [];
    require.cache[storePath] = {
        id: storePath,
        filename: storePath,
        loaded: true,
        exports: {
            async recordActivity(event){
                events.push(event);
            }
        }
    };
    delete require.cache[loggerPath];
    return {
        logger: require(loggerPath),
        events,
        restore(){
            delete require.cache[loggerPath];
            delete require.cache[storePath];
            if (previousLogger) require.cache[loggerPath] = previousLogger;
            if (previousStore) require.cache[storePath] = previousStore;
        }
    };
}

test("staff activity logger records workspace views without query data and skips polling", async () => {
    const dependencies = installActivityLogger();
    try{
        const request = {
            authUser: { id: "staff-1", email: "staff@example.com", role: "staff" },
            method: "GET",
            originalUrl: "/pre/staff/products/PB-123?search=private"
        };
        const response = new EventEmitter();
        response.statusCode = 200;
        let continued = false;
        dependencies.logger.captureStaffActivity(request, response, () => {
            continued = true;
        });
        assert.equal(continued, true);
        response.emit("finish");
        await new Promise((resolve) => setImmediate(resolve));

        assert.deepEqual(dependencies.events, [{
            actorId: "staff-1",
            actorEmail: "staff@example.com",
            action: "view",
            method: "GET",
            path: "/pre/staff/products/PB-123",
            statusCode: 200
        }]);

        const pollingRequest = {
            ...request,
            originalUrl: "/pre/staff/orders/unseen-count?cache=123"
        };
        dependencies.logger.captureStaffActivity(pollingRequest, new EventEmitter(), () => {});
        assert.equal(dependencies.events.length, 1);
    } finally{
        dependencies.restore();
    }
});

test("staff sign-in and sign-out are written to the activity history", async () => {
    const dependencies = installActivityLogger();
    try{
        const user = { id: "staff-2", email: "staff2@example.com", role: "staff" };
        await dependencies.logger.recordStaffSignIn(user);
        await dependencies.logger.recordStaffSignOut(user);
        await dependencies.logger.recordStaffSignIn({ ...user, role: "admin" });

        assert.equal(dependencies.events.length, 2);
        assert.equal(dependencies.events[0].path, "/pre/admin/login");
        assert.equal(dependencies.events[1].path, "/pre/logout");
        assert.equal(dependencies.events[0].actorId, "staff-2");
    } finally{
        dependencies.restore();
    }
});
