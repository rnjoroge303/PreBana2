const activityLogStore = require("../models/activityLogStore");

async function listActivity(req, res, next){
    try{
        res.set("Cache-Control", "no-store");
        return res.json({ activities: await activityLogStore.listRecentActivity() });
    } catch(error){
        return next(error);
    }
}

module.exports = { listActivity };
