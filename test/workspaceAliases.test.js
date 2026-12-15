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

test("unknown routes render the 404 page with the correct workspace fallback", async () => {
    const server = await startServer();
    try{
        const address = server.address();
        for (const [path, fallbackUrl, fallbackLabel] of [
            ["/missing-page", "/pre/store", "Back to store"],
            ["/pre/orders/missing-page", "/pre/orders", "Back to my orders"]
        ]) {
            const response = await fetch(`http://127.0.0.1:${address.port}${path}`);
            const html = await response.text();
            assert.equal(response.status, 404);
            assert.match(html, /We could not find that page/);
            assert.match(html, /Go to previous page/);
            assert.match(html, new RegExp(`href="${fallbackUrl}"`));
            assert.match(html, new RegExp(fallbackLabel));
        }
    } finally{
        await new Promise((resolve) => server.close(resolve));
    }
});

test("mark-received route is available at the mounted /pre/admin and /pre/staff paths", async () => {
    const server = await startServer();
    try{
        const address = server.address();
        for (const path of [
            "/pre/admin/orders/TEST-ORDER/received",
            "/pre/staff/orders/TEST-ORDER/received"
        ]){
            const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
                method: "POST",
                redirect: "manual"
            });
            assert.equal(response.status, 302);
            assert.equal(response.headers.get("location"), "/pre/admin/login");
        }
    } finally{
        await new Promise((resolve) => server.close(resolve));
    }
});
