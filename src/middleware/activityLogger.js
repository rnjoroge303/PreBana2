const activityLogStore = require("../models/activityLogStore");

const ignoredStaffPaths = [
    /\/orders\/unseen-count$/,
    /\/pos\/sales\/[^/]+\/status$/,
    /\/activity-logs$/,
    /\/payments\/received$/,
    /\/reports\/daily/
];

function actionSummary(req, path, statusCode){
    if (path === "/pre/admin/login") return "Signed in to the staff workspace";
    if (path === "/pre/logout") return "Signed out of the staff workspace";
    if (["GET", "HEAD"].includes(String(req.method).toUpperCase())) return null;
    if (path.includes("/pos/sales") && req.method === "POST"){
        return statusCode < 400 ? "Recorded a point-of-sale sale" : "Attempted to record a point-of-sale sale";
    }
    if (path.includes("/orders/mark-received")){
        return statusCode < 400 ? "Marked an order as received" : "Attempted to mark an order as received";
    }
    if (path.includes("/orders/") && req.method === "DELETE"){
        return statusCode < 400 ? "Deleted an order" : "Attempted to delete an order";
    }
    if (path.includes("/orders/") && path.includes("/payment")){
        return statusCode < 400 ? "Confirmed an order payment" : "Attempted to confirm an order payment";
    }
    if (path.includes("/products")){
        return statusCode < 400 ? "Updated the product catalog" : "Attempted to update the product catalog";
    }
    if (req.method === "GET"){
        return null;
    }
    return statusCode < 400 ? "Completed a workspace task" : "A workspace task could not be completed";
}

function captureStaffActivity(req, res, next){
    const user = req.authUser;
    if (user?.role !== "staff"){
        return next();
    }

    const path = new URL(req.originalUrl || req.url, "http://localhost").pathname;
    if (ignoredStaffPaths.some((pattern) => pattern.test(path))){
        return next();
    }
    const action = ["GET", "HEAD"].includes(String(req.method).toUpperCase()) ? "view" : "action";
    res.once("finish", () => {
        const summary = actionSummary(req, path, res.statusCode);
        activityLogStore.recordActivity({
            actorId: user.id,
            actorEmail: user.email,
            action,
            method: req.method,
            path,
            statusCode: res.statusCode,
            ...(summary ? { summary } : {})
        }).catch((error) => {
            console.error("[staff-activity-log] Could not store activity:", error);
        });
    });
    return next();
}

async function recordStaffSignIn(user){
    if (user?.role !== "staff") return;
    try{
        await activityLogStore.recordActivity({
            actorId: user.id,
            actorEmail: user.email,
            action: "action",
            method: "POST",
            path: "/pre/admin/login",
            statusCode: 302
        });
    } catch(error){
        console.error("[staff-activity-log] Could not store sign-in:", error);
    }
}

async function recordStaffSignOut(user){
    if (user?.role !== "staff") return;
    try{
        await activityLogStore.recordActivity({
            actorId: user.id,
            actorEmail: user.email,
            action: "action",
            method: "POST",
            path: "/pre/logout",
            statusCode: 302
        });
    } catch(error){
        console.error("[staff-activity-log] Could not store sign-out:", error);
    }
}

module.exports = { captureStaffActivity, recordStaffSignIn, recordStaffSignOut };
