const { getDb, withMongoTransaction } = require("../db/db");

const ordersCollectionName = "orders";

async function getOrdersCollection(){
    const db = await getDb();
    return db.collection(ordersCollectionName);
}

function toOrderDocument(order){
    const id = String(order.id);
    return { ...order, id, _id: id };
}

function fromOrderDocument(document){
    if (!document){
        return null;
    }
    const { _id, ...order } = document;
    return { ...order, id: String(order.id || _id) };
}

async function readOrders(){
    const collection = await getOrdersCollection();
    const documents = await collection.find({}).sort({ createdAt: -1, id: -1 }).toArray();
    return documents.map(fromOrderDocument);
}

async function countUnseenOnlineOrders(role){
    if (!["admin", "staff"].includes(role)){
        throw new Error("Invalid order viewer role.");
    }
    const orders = await readOrders();
    return orders.filter((order) =>
        order.salesChannel !== "physical"
        && order.seenBy?.[role] === false
    ).length;
}

async function markOnlineOrdersSeen(role){
    if (!["admin", "staff"].includes(role)){
        throw new Error("Invalid order viewer role.");
    }
    const orders = await readOrders();
    const unseenOrders = orders.filter((order) =>
        order.salesChannel !== "physical"
        && order.seenBy?.[role] === false
    );
    for (const order of unseenOrders){
        await updateOrder(order.id, (entry) => {
            entry.seenBy = { ...(entry.seenBy || {}), [role]: true };
            return entry;
        });
    }
    return unseenOrders.length;
}

function createOrder(order){
    return (async () => {
        const collection = await getOrdersCollection();
        await collection.insertOne(toOrderDocument(order));
        return order;
    })();
}

function updateOrder(orderId, change){
    return withMongoTransaction(async (session) => {
        const collection = await getOrdersCollection();
        const id = String(orderId);
        const document = await collection.findOne({ _id: id }, { session });
        if (!document){
            return null;
        }
        const order = fromOrderDocument(document);
        const updatedOrder = await change(order);
        if (!updatedOrder){
            return null;
        }
        await collection.replaceOne({ _id: id }, toOrderDocument(updatedOrder), { session });
        return updatedOrder;
    });
}

function updateOrderByCheckoutRequest(checkoutRequestId, change){
    return withMongoTransaction(async (session) => {
        const collection = await getOrdersCollection();
        const requestId = String(checkoutRequestId);
        const document = await collection.findOne({
            $or: [
                { "mpesa.checkoutRequestId": requestId },
                { "mpesa.checkoutRequestIds": requestId }
            ]
        }, { session });
        if (!document){
            return null;
        }
        const order = fromOrderDocument(document);
        const updatedOrder = await change(order);
        if (!updatedOrder){
            return null;
        }
        await collection.replaceOne(
            { _id: String(document._id) },
            toOrderDocument(updatedOrder),
            { session }
        );
        return updatedOrder;
    });
}

function deleteOrder(orderId, canDelete = () => true){
    return withMongoTransaction(async (session) => {
        const collection = await getOrdersCollection();
        const id = String(orderId);
        const document = await collection.findOne({ _id: id }, { session });
        if (!document){
            return null;
        }
        const order = fromOrderDocument(document);
        if (!await canDelete(order)){
            return null;
        }
        await collection.deleteOne({ _id: id }, { session });
        return order;
    });
}

async function restoreOrder(order){
    const collection = await getOrdersCollection();
    const document = toOrderDocument(order);
    const { _id, ...fields } = document;
    await collection.updateOne(
        { _id },
        { $setOnInsert: fields },
        { upsert: true }
    );
    return order;
}

module.exports = {
    createOrder,
    deleteOrder,
    countUnseenOnlineOrders,
    markOnlineOrdersSeen,
    readOrders,
    restoreOrder,
    updateOrder,
    updateOrderByCheckoutRequest
};
