const activityLogStore = require("../models/activityLogStore");

const ignoredStaffPaths = [
    /\/orders\/unseen-count$/,
    /\/pos\/sales\/[^/]+\/status$/
];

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
        activityLogStore.recordActivity({
            actorId: user.id,
            actorEmail: user.email,
            action,
            method: req.method,
            path,
            statusCode: res.statusCode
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
