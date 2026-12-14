const crypto = require("node:crypto");
const { getDb } = require("../db/db");

const retentionSeconds = 365 * 24 * 60 * 60;
const pageSize = 100;
let collectionPromise;

async function getCollection(){
    if (!collectionPromise){
        collectionPromise = (async () => {
            const db = await getDb();
            const collection = db.collection("staffActivityLogs");
            await collection.createIndex(
                { createdAt: 1 },
                { expireAfterSeconds: retentionSeconds, name: "staff_activity_retention" }
            );
            return collection;
        })().catch((error) => {
            collectionPromise = null;
            throw error;
        });
    }
    return collectionPromise;
}

async function recordActivity(activity){
    const collection = await getCollection();
    const document = {
        _id: crypto.randomUUID(),
        actorId: String(activity?.actorId || "").slice(0, 100),
        actorEmail: String(activity?.actorEmail || "").trim().toLowerCase().slice(0, 254),
        action: activity?.action === "view" ? "view" : "action",
        method: String(activity?.method || "").toUpperCase().slice(0, 10),
        path: String(activity?.path || "").slice(0, 300),
        statusCode: Number.isInteger(activity?.statusCode) ? activity.statusCode : null,
        summary: String(activity?.summary || "").trim().slice(0, 500),
        detail: String(activity?.detail || "").trim().slice(0, 1000),
        createdAt: activity?.createdAt instanceof Date ? activity.createdAt : new Date()
    };
    if (!document.actorId || !document.actorEmail || !document.method || !document.path){
        throw new Error("Staff activity log requires an actor, method, and path.");
    }
    await collection.insertOne(document);
    return document;
}

async function listRecentActivity(){
    const collection = await getCollection();
    return collection.find({})
        .sort({ createdAt: -1 })
        .limit(pageSize)
        .toArray();
}

module.exports = { listRecentActivity, recordActivity };
