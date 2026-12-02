const crypto = require("node:crypto");
const { getDb } = require("../db/db");

async function getOrdersCollection(){
    const db = await getDb();
    return db.collection("legacyOrders");
}

const createOrder = async (orderData) => {
    const {
        user_id,
        product_id,
        quantity,
        total_price,
        recipient_name,
        shipping_phone,
        shipping_location
    } = orderData;

    if (!Number.isInteger(Number(user_id)) || Number(user_id) <= 0) {
        throw new Error("A valid user_id is required");
    }

    if (!Number.isInteger(Number(product_id)) || Number(product_id) <= 0) {
        throw new Error("A valid product_id is required");
    }

    if (!Number.isInteger(Number(quantity)) || Number(quantity) <= 0) {
        throw new Error("Quantity must be a positive integer");
    }

    if (!Number.isFinite(Number(total_price)) || Number(total_price) <= 0) {
        throw new Error("A valid total price is required");
    }

    const id = crypto.randomUUID();
    const collection = await getOrdersCollection();
    await collection.insertOne({
        _id: id,
        id,
        user_id: Number(user_id),
        product_id: Number(product_id),
        quantity: Number(quantity),
        total_price: Number(total_price),
        recipient_name,
        shipping_phone,
        shipping_location,
        created_at: new Date()
    });

    return { insertId: id };
};

module.exports = { createOrder };
