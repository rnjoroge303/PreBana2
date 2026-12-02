const crypto = require("node:crypto");
const { getDb } = require("../db/db");

async function getPaymentsCollection(){
    const db = await getDb();
    return db.collection("legacyPayments");
}

async function getOrdersCollection(){
    const db = await getDb();
    return db.collection("legacyOrders");
}

function fromPaymentDocument(document){
    if (!document){
        return null;
    }
    const { _id, ...payment } = document;
    return { ...payment, id: String(payment.id || _id) };
}

const createPayment = async (paymentInfo) => {
    if (!paymentInfo.userId || !paymentInfo.orderId) {
        throw new Error("User ID and order ID are required");
    }
    if (!Number.isFinite(Number(paymentInfo.amount)) || Number(paymentInfo.amount) <= 0) {
        throw new Error("A valid payment amount is required");
    }

    const id = crypto.randomUUID();
    const collection = await getPaymentsCollection();
    await collection.insertOne({
        _id: id,
        id,
        user_id: paymentInfo.userId,
        order_id: String(paymentInfo.orderId),
        amount: Number(paymentInfo.amount),
        payment_method: paymentInfo.paymentMethod ?? "M-pesa",
        phone_number: paymentInfo.phoneNumber ?? null,
        shipping_phone: paymentInfo.shippingPhone ?? null,
        recipient_name: paymentInfo.recipientName ?? null,
        shipping_location: paymentInfo.shippingLocation ?? null,
        checkout_request_id: paymentInfo.checkoutRequestId ?? null,
        merchant_request_id: paymentInfo.merchantRequestId ?? null,
        mpesa_receipt: paymentInfo.mpesaReceipt ?? null,
        status: paymentInfo.status ?? "pending",
        result_code: paymentInfo.resultCode ?? null,
        result_description: paymentInfo.resultDescription ?? null,
        created_at: new Date()
    });
    return { insertId: id };
};

const getPayment = async (paymentId) => {
    const collection = await getPaymentsCollection();
    return fromPaymentDocument(await collection.findOne({ _id: String(paymentId) }));
};

const setPaymentStkDetails = async (paymentId, details) => {
    const collection = await getPaymentsCollection();
    await collection.updateOne(
        { _id: String(paymentId) },
        {
            $set: {
                checkout_request_id: details.CheckoutRequestID ?? null,
                merchant_request_id: details.MerchantRequestID ?? null,
                status: "pending"
            }
        }
    );
};

const updatePaymentByCheckoutRequest = async (checkoutRequestId, updates) => {
    const collection = await getPaymentsCollection();
    await collection.updateOne(
        { checkout_request_id: String(checkoutRequestId) },
        {
            $set: {
                status: updates.status ?? "pending",
                result_code: updates.resultCode ?? null,
                result_description: updates.resultDescription ?? null,
                mpesa_receipt: updates.receipt ?? null
            }
        }
    );
};

const getPaymentByCheckoutRequest = async (checkoutRequestId) => {
    const collection = await getPaymentsCollection();
    return fromPaymentDocument(await collection.findOne({
        checkout_request_id: String(checkoutRequestId)
    }));
};

const getConfirmedInvoiceByCheckoutRequest = async (checkoutRequestId) => {
    const payments = await getPaymentsCollection();
    const payment = await payments.findOne({
        checkout_request_id: String(checkoutRequestId),
        status: "confirmed"
    });
    if (!payment){
        return null;
    }
    const orders = await getOrdersCollection();
    const order = await orders.findOne({ _id: String(payment.order_id) });
    if (!order){
        return null;
    }
    const { _id: paymentDocumentId, ...paymentFields } = payment;
    return {
        ...paymentFields,
        id: String(payment.id || paymentDocumentId),
        product_id: order.product_id,
        quantity: order.quantity,
        total_price: order.total_price,
        order_recipient_name: order.recipient_name,
        order_shipping_phone: order.shipping_phone,
        order_shipping_location: order.shipping_location
    };
};

module.exports = {
    createPayment,
    getPayment,
    setPaymentStkDetails,
    updatePaymentByCheckoutRequest,
    getPaymentByCheckoutRequest,
    getConfirmedInvoiceByCheckoutRequest
};
