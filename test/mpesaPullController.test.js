const assert = require("node:assert/strict");
const test = require("node:test");

function installPullController(){
    const controllerPath = require.resolve("../src/controllers/mpesaPullController");
    const servicePath = require.resolve("../src/services/mpesaPullTransactions");
    const previousController = require.cache[controllerPath];
    const previousService = require.cache[servicePath];
    let syncCount = 0;
    require.cache[servicePath] = {
        id: servicePath,
        filename: servicePath,
        loaded: true,
        exports: {
            async syncC2bPullTransactions(){
                syncCount += 1;
                return {
                    processedCount: 2,
                    skippedCount: 0,
                    pageCount: 1,
                    startDate: "2026-12-08 03:00:00",
                    endDate: "2026-12-10 03:00:00"
                };
            }
        }
    };
    delete require.cache[controllerPath];

    return {
        controller: require(controllerPath),
        getSyncCount: () => syncCount,
        restore(){
            delete require.cache[controllerPath];
            delete require.cache[servicePath];
            if (previousController) require.cache[controllerPath] = previousController;
            if (previousService) require.cache[servicePath] = previousService;
        }
    };
}

function createResponse(){
    return {
        status(statusCode){
            this.statusCode = statusCode;
            return this;
        },
        json(body){
            this.body = body;
            return this;
        }
    };
}

test("scheduled C2B reconciliation requires the cron secret and returns sync counts", async () => {
    const previousSecret = process.env.CRON_SECRET;
    process.env.CRON_SECRET = "test-cron-secret";
    const dependencies = installPullController();
    try{
        const unauthorized = createResponse();
        await dependencies.controller.runC2bPullReconciliation({ headers: {} }, unauthorized);
        assert.equal(unauthorized.statusCode, 401);
        assert.equal(dependencies.getSyncCount(), 0);

        const accepted = createResponse();
        await dependencies.controller.runC2bPullReconciliation({
            headers: { authorization: "Bearer test-cron-secret" }
        }, accepted);
        assert.equal(accepted.body.success, true);
        assert.equal(accepted.body.processedCount, 2);
        assert.equal(dependencies.getSyncCount(), 1);
    } finally{
        dependencies.restore();
        if (previousSecret === undefined) delete process.env.CRON_SECRET;
        else process.env.CRON_SECRET = previousSecret;
    }
});

test("scheduled C2B reconciliation reports missing cron configuration", async () => {
    const previousSecret = process.env.CRON_SECRET;
    delete process.env.CRON_SECRET;
    const dependencies = installPullController();
    try{
        const response = createResponse();
        await dependencies.controller.runC2bPullReconciliation({ headers: {} }, response);
        assert.equal(response.statusCode, 503);
        assert.equal(dependencies.getSyncCount(), 0);
    } finally{
        dependencies.restore();
        if (previousSecret !== undefined) process.env.CRON_SECRET = previousSecret;
    }
});
