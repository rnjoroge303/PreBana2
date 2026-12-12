const assert = require("node:assert/strict");
const test = require("node:test");
const app = require("../server");

async function startServer(){
    const server = app.listen(0);
    await new Promise((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
    });
    return server;
}

test("short admin and staff URLs redirect to /pre workspaces", async () => {
    const server = await startServer();
    try{
        const address = server.address();
        for (const [from, to] of [
            ["/admin", "/pre/admin"],
            ["/admin/login", "/pre/admin/login"],
            ["/staff", "/pre/staff"],
            ["/staff/login", "/pre/admin/login"],
            ["/staff/pos?sale=1", "/pre/staff/pos?sale=1"]
        ]){
            const response = await fetch(`http://127.0.0.1:${address.port}${from}`, {
                redirect: "manual"
            });
            assert.equal(response.status, 302);
            assert.equal(response.headers.get("location"), to);
        }
    } finally{
        await new Promise((resolve) => server.close(resolve));
    }
});
