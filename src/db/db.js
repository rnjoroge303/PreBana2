const dns = require("node:dns");
const { MongoClient } = require("mongodb");

const dnsServers = String(process.env.MONGODB_DNS_SERVERS || "")
    .split(",")
    .map((server) => server.trim())
    .filter(Boolean);
if (dnsServers.length){
    dns.setServers(dnsServers);
}

let client;
let connection;

function getMongoClient(){
    const uri = process.env.MONGODB_URI;
    if (!uri){
        throw new Error("MONGODB_URI must be configured.");
    }
    if (!client){
        client = new MongoClient(uri, {
            maxPoolSize: Number(process.env.MONGODB_MAX_POOL_SIZE) || 10,
            minPoolSize: 0
        });
    }
    return client;
}

async function getDb(){
    const mongoClient = getMongoClient();
    if (!connection){
        connection = mongoClient.connect().catch((error) => {
            connection = null;
            throw error;
        });
    }
    await connection;
    return mongoClient.db(process.env.MONGODB_DB_NAME || "prebana");
}

async function withMongoTransaction(operation){
    await getDb();
    const session = getMongoClient().startSession();
    try{
        let result;
        await session.withTransaction(async () => {
            result = await operation(session);
        });
        return result;
    } finally{
        await session.endSession();
    }
}

module.exports = { getDb, getMongoClient, withMongoTransaction };
