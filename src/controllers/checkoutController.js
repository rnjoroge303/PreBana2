const crypto = require("node:crypto");
const productController = require("./productController");
const orderStore = require("../models/orderStore");
const shippingStore = require("../models/shippingStore");
const mpesaConfigStore = require("../models/mpesaConfigStore");
const commerceStore = require("../models/commerceStore");
const paymentStore = require("../models/paymentStore");
const c2bPaymentStore = require("../models/c2bPaymentStore");

const { readOrders } = orderStore;

function getOrderStockItems(order){
    return (Array.isArray(order.items) ? order.items : [])
        .map((item) => ({
            productId: item.productId,
            ...(item.variantId ? { variantId: item.variantId } : {}),
            quantity: Number(item.quantity) || 0
        }))
        .filter((item) => item.productId && item.quantity > 0);
}

async function ensureOrderStockDeducted(order){
    if (order.inventoryDeducted !== false){
        return null;
    }

    const result = await productController.reserveStockForOrder(order.id, getOrderStockItems(order));
    if (result.error){
        return result.error;
    }
    return null;
}

async function restoreOrderStock(order){
    const items = getOrderStockItems(order);
    if (order.inventoryDeducted === undefined){
        return productController.restoreStock(items);
    }
    return productController.restoreStockForOrder(order.id, items);
}

function escapeHtml(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/\"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function buildShippingLabelHtml(order) {
    const isShopPickup = order.fulfillmentType === "shop_pickup";
    const shippingDetails = isShopPickup
        ? `<div><strong>Fulfillment:</strong> Shop pickup</div>
        <div><strong>Collection:</strong> Collect from shop</div>`
        : `<div><strong>County:</strong> ${escapeHtml(order.shippingCounty || order.customer?.county || "N/A")}</div>
        <div><strong>Ship to:</strong> ${escapeHtml(order.customer?.address || "N/A")}</div>`;
    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>PreBana Shipping Label - ${escapeHtml(order.id)}</title>
  <style>
    body { font-family: Arial, sans-serif; margin: 32px; color: #172533; }
    .label { max-width: 700px; margin: 0 auto; border: 2px solid #dfe7eb; border-radius: 12px; padding: 24px; }
    .title { font-size: 28px; font-weight: 700; margin-bottom: 20px; }
    .row { display: flex; justify-content: space-between; gap: 32px; margin-bottom: 12px; }
    .meta { line-height: 1.8; }
    .box { margin-top: 20px; border-top: 1px dashed #cbd5e1; padding-top: 16px; }
    @media print { body { margin: 0; } .label { border: none; padding: 0; } }
  </style>
</head>
<body>
  <div class="label">
    <div class="title">PreBana Shipping Label</div>
    <div class="row">
      <div class="meta">
        <div><strong>Order ID:</strong> ${escapeHtml(order.id)}</div>
        <div><strong>Customer:</strong> ${escapeHtml(order.customer?.name || "N/A")}</div>
        <div><strong>Phone:</strong> ${escapeHtml(order.customer?.phone || "N/A")}</div>
        ${shippingDetails}
      </div>
      <div class="meta">
        <div><strong>Payment:</strong> ${escapeHtml(order.paymentStatus || "pending")}</div>
        <div><strong>Items:</strong> ${Number(Array.isArray(order.items) ? order.items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0) : 0)}</div>
      </div>
    </div>
    <div class="box">
      <strong>Order note:</strong> ${escapeHtml(order.note || "No additional note")}
    </div>
  </div>
</body>
</html>`;
}

async function getOrderById(orderId) {
    const orders = await readOrders();
    return orders.find((order) => order.id === String(orderId)) || null;
}

async function listCustomerOrders(userId) {
    const orders = await readOrders();
    return orders
        .filter((order) => order.customer?.userId === userId)
        .sort((left, right) => String(right.createdAt).localeCompare(String(left.createdAt)));
}

async function linkGuestOrdersToUser(user){
    if (!user?.id) return 0;
    const email = String(user.email || "").trim().toLowerCase();
    let phone = String(user.phone || "").replace(/\D/g, "");
    if (phone.startsWith("0")) phone = `254${phone.slice(1)}`;
    if (!email && !phone) return 0;
    const orders = await readOrders();
    let linked = 0;
    for (const order of orders){
        if (order.customer?.userId) continue;
        const orderEmail = String(order.customer?.email || "").trim().toLowerCase();
        let orderPhone = String(order.customer?.phone || "").replace(/\D/g, "");
        if (orderPhone.startsWith("0")) orderPhone = `254${orderPhone.slice(1)}`;
        if ((email && orderEmail === email) || (phone && orderPhone === phone)){
            await orderStore.updateOrder(order.id, (entry) => {
                entry.customer = { ...(entry.customer || {}), userId: user.id };
                entry.guestOrderLinkedAt = new Date().toISOString();
                return entry;
            });
            linked += 1;
        }
    }
    return linked;
}

async function submitMpesaConfirmation(orderId, userId, paymentReference) {
    const reference = String(paymentReference || "").trim().toUpperCase();
    if (!/^[A-Z0-9]{6,20}$/.test(reference)) {
        throw new Error("Enter a valid M-Pesa transaction code (6–20 letters or numbers).");
    }

    const snapshot = await getOrderById(orderId);
    if (!snapshot || (userId && snapshot.customer?.userId !== userId) || (!userId && snapshot.customer?.userId)) {
        throw new Error("Order not found.");
    }
    if (snapshot.paymentStatus === "paid") {
        throw new Error("This order is already marked as paid.");
    }
    const savedPayment = await paymentStore.findPayment(reference);
    if (savedPayment?.redeemedAt && savedPayment.redeemedBy !== snapshot.id){
        throw new Error("This M-Pesa transaction code has already been redeemed.");
    }
    const savedReceipt = String(snapshot.mpesa?.receipt || "").trim().toUpperCase();
    const automaticMatch = savedReceipt === reference
        && snapshot.paymentResultCode === 0
        && Math.round(Number(snapshot.mpesa?.amount)) === Math.round(Number(snapshot.total));
    const stockError = automaticMatch ? await ensureOrderStockDeducted(snapshot) : null;
    const order = await orderStore.updateOrder(orderId, (entry) => {
        if ((userId && entry.customer?.userId !== userId) || (!userId && entry.customer?.userId)) {
            return null;
        }
        if (entry.paymentStatus === "paid") {
            return entry;
        }
        entry.paymentReference = reference;
        entry.paymentMethod = "M-Pesa manual verification";
        entry.paymentResultDescription = "M-Pesa code submitted. Waiting for staff or admin confirmation.";
        entry.paymentStatus = "awaiting_verification";
        if (automaticMatch){
            entry.paymentMethod = "M-Pesa STK Push";
            entry.paymentConfirmedAt = new Date().toISOString();
            if (stockError){
                entry.paymentStatus = "review_required";
                entry.paymentResultDescription = `Payment was confirmed, but inventory needs review: ${stockError}`;
            } else {
                entry.inventoryDeducted = true;
                entry.paymentStatus = "paid";
                entry.status = "processing";
            }
        }
        return entry;
    });
    if (!order) {
        if (snapshot.inventoryDeducted === false && !stockError) {
            await productController.restoreStockForOrder(snapshot.id, getOrderStockItems(snapshot));
        }
        throw new Error("Order not found or payment details changed.");
    }
    return order;
}

async function reserveOrderPayment(order){
    const receipt = String(order.paymentReference || "").trim().toUpperCase();
    if (!receipt) return null;
    if (!/^[A-Z0-9]{6,20}$/.test(receipt)){
        throw new Error("Enter a valid M-Pesa transaction code before confirming payment.");
    }

    const [existingPayment, existingC2bPayment] = await Promise.all([
        paymentStore.findPayment(receipt),
        c2bPaymentStore.findC2bPaymentByReceipt(receipt)
    ]);
    const alreadyReserved = existingPayment?.redeemedBy === order.id;
    const c2bAlreadyReserved = existingC2bPayment?.redeemedBy === order.id;
    await paymentStore.redeemVerifiedPayment(receipt, order.total, order.id);

    let c2bReserved = false;
    try {
        if (existingC2bPayment && !c2bAlreadyReserved){
            const redeemedPayment = await c2bPaymentStore.redeemPaymentForOrder(receipt, order.id);
            if (!redeemedPayment){
                throw new Error("This M-Pesa transaction code has already been redeemed.");
            }
            c2bReserved = true;
        }
    } catch (error) {
        if (!alreadyReserved){
            await paymentStore.releasePayment(receipt, order.id);
        }
        throw error;
    }

    return {
        async release(){
            if (c2bReserved){
                await c2bPaymentStore.releasePayment(receipt, order.id);
            }
            if (!alreadyReserved){
                await paymentStore.releasePayment(receipt, order.id);
            }
        }
    };
}

async function markOrderPaymentNotFound(orderId, updatedBy) {
    const snapshot = await getOrderById(orderId);
    if (!snapshot) {
        throw new Error("Order not found.");
    }
    if (snapshot.paymentStatus !== "awaiting_verification" || !snapshot.paymentReference) {
        throw new Error("This order has no submitted M-Pesa code awaiting verification.");
    }
    const order = await orderStore.updateOrder(orderId, (entry) => {
        if (entry.paymentStatus !== "awaiting_verification" || !entry.paymentReference) {
            return null;
        }
        entry.paymentStatus = "failed";
        entry.paymentResultDescription = "Payment was not found for the submitted M-Pesa code.";
        entry.paymentNotFoundAt = new Date().toISOString();
        entry.paymentNotFoundBy = {
            userId: String(updatedBy?.id || ""),
            email: String(updatedBy?.email || ""),
            role: String(updatedBy?.role || "")
        };
        return entry;
    });
    if (!order) {
        throw new Error("This order has no submitted M-Pesa code awaiting verification.");
    }
    return order;
}

async function markOrderReceived(orderId, receivedBy){
    const snapshot = await getOrderById(orderId);
    if (!snapshot){
        throw new Error("Order not found.");
    }
    const order = await orderStore.updateOrder(orderId, (entry) => {
        entry.status = "received";
        entry.receivedAt = new Date().toISOString();
        entry.receivedBy = {
            userId: String(receivedBy?.id || ""),
            email: String(receivedBy?.email || ""),
            role: String(receivedBy?.role || "")
        };
        return entry;
    });
    if (!order) throw new Error("Order not found.");
    return order;
}

async function updateOrderStatus(orderId, status, updatedBy){
    const allowedStatuses = ["received", "processing", "dispatched", "delivered"];
    const nextStatus = String(status || "").trim().toLowerCase();
    if (!allowedStatuses.includes(nextStatus)){
        throw new Error("Choose a valid order status.");
    }
    const snapshot = await getOrderById(orderId);
    if (!snapshot) throw new Error("Order not found.");
    const order = await orderStore.updateOrder(orderId, (entry) => {
        entry.status = nextStatus;
        entry.statusUpdatedAt = new Date().toISOString();
        entry.statusUpdatedBy = {
            userId: String(updatedBy?.id || ""),
            email: String(updatedBy?.email || ""),
            role: String(updatedBy?.role || "")
        };
        entry.statusHistory = [
            ...(Array.isArray(entry.statusHistory) ? entry.statusHistory : []),
            { status: nextStatus, createdAt: new Date().toISOString(), updatedBy: String(updatedBy?.email || "") }
        ].slice(-50);
        return entry;
    });
    if (!order) throw new Error("Order not found.");
    return order;
}

async function updateOrderPaymentStatus(orderId, paymentStatus = "paid", paymentMethod = "Confirmed by admin") {
    const snapshot = await getOrderById(orderId);
    if (!snapshot) {
        throw new Error("Order not found.");
    }
    const stockError = paymentStatus === "paid"
        ? await ensureOrderStockDeducted(snapshot)
        : null;
    const paymentReservation = paymentStatus === "paid" && !stockError
        ? await reserveOrderPayment(snapshot)
        : null;
    let order;
    try {
        order = await orderStore.updateOrder(orderId, (entry) => {
            entry.paymentMethod = String(paymentMethod || "Confirmed by admin").trim() || "Confirmed by admin";
            if (paymentStatus === "paid") {
                if (stockError){
                    entry.paymentStatus = "review_required";
                    entry.paymentResultDescription = `Payment was confirmed, but inventory needs review: ${stockError}`;
                    return entry;
                }
                entry.inventoryDeducted = true;
                entry.paymentStatus = "paid";
                entry.status = "processing";
                entry.paymentConfirmedAt = new Date().toISOString();
            } else {
                entry.paymentStatus = paymentStatus;
            }
            return entry;
        });
    } catch (error) {
        await paymentReservation?.release();
        throw error;
    }
    if (!order) {
        await paymentReservation?.release();
        if (snapshot.inventoryDeducted === false && !stockError) {
            await productController.restoreStockForOrder(snapshot.id, getOrderStockItems(snapshot));
        }
        throw new Error("Order not found.");
    }
    if (order.paymentStatus !== "paid"){
        await paymentReservation?.release();
    }
    return order;
}

async function recordMpesaPush(orderId, userId, phoneNumber, response) {
    const order = await orderStore.updateOrder(orderId, (entry) => {
        if (entry.customer?.userId !== userId
            || entry.paymentStatus === "paid"
            || (entry.paymentResultCode === 0 && entry.mpesa?.receipt)){
            return null;
        }
        entry.paymentStatus = "pending";
        entry.paymentMethod = "M-Pesa STK Push";
        entry.paymentPhone = phoneNumber;
        entry.mpesa = {
            ...entry.mpesa,
            checkoutRequestId: response.CheckoutRequestID,
            checkoutRequestIds: [...new Set([...(entry.mpesa?.checkoutRequestIds || []), response.CheckoutRequestID])].slice(-10),
            merchantRequestId: response.MerchantRequestID || null,
            initiatedAt: new Date().toISOString(),
            receipt: null,
            amount: null
        };
        delete entry.paymentReference;
        delete entry.paymentResultCode;
        delete entry.paymentResultDescription;
        return entry;
    });
    if (!order) {
        throw new Error("Order not found or payment is already complete.");
    }
    return order;
}

async function applyMpesaCallback(checkoutRequestId, callback) {
    const snapshot = await orderStore.updateOrderByCheckoutRequest(checkoutRequestId, (order) => {
        if (order.paymentStatus === "paid" || (order.paymentResultCode === 0 && order.mpesa?.receipt)){
            return order;
        }

        const successful = callback.resultCode === 0;
        const isCurrentAttempt = order.mpesa?.checkoutRequestId === String(checkoutRequestId);
        // A late cancellation from an older retry must not cancel the newest STK prompt.
        if (!successful && !isCurrentAttempt) {
            return order;
        }
        const receipt = String(callback.receipt || "").trim();
        const receivedAmount = Number(callback.amount);
        const splitMpesaAmount = Math.round(Number(order.paymentBreakdown?.mpesaAmount || 0) * 100) / 100;
        const expectedAmount = splitMpesaAmount > 0 ? splitMpesaAmount : Number(order.total);
        const amountMatches = Number.isFinite(receivedAmount)
            && Math.round(receivedAmount * 100) === Math.round(expectedAmount * 100);
        order.paymentStatus = successful
            ? receipt && amountMatches ? "pending" : "review_required"
            : callback.resultCode === 1032 ? "cancelled" : "failed";
        order.paymentMethod = splitMpesaAmount > 0
            ? `M-Pesa C2B${Number(order.paymentBreakdown?.cashAmount || 0) > 0 ? " + Cash" : ""} + M-Pesa STK Push`
            : "M-Pesa STK Push";
        order.paymentResultCode = callback.resultCode;
        order.paymentResultDescription = String(callback.resultDescription || "").slice(0, 255);
        order.mpesa = {
            ...order.mpesa,
            ...(typeof callback.payerName === "string" && callback.payerName.trim()
                ? { payerName: callback.payerName.trim().slice(0, 100) }
                : {}),
            receipt: receipt || null,
            amount: Number.isFinite(receivedAmount) ? receivedAmount : null,
            completedAt: new Date().toISOString()
        };
        if (successful && receipt && amountMatches) {
            order.paymentReference = receipt;
        } else {
            delete order.paymentReference;
        }
        return order;
    });
    if (!snapshot || snapshot.paymentStatus === "paid"){
        return snapshot;
    }

    const receipt = String(snapshot.mpesa?.receipt || "").trim();
    const receivedAmount = Number(snapshot.mpesa?.amount);
    const splitMpesaAmount = Math.round(Number(snapshot.paymentBreakdown?.mpesaAmount || 0) * 100) / 100;
    const expectedAmount = splitMpesaAmount > 0 ? splitMpesaAmount : Number(snapshot.total);
    const amountMatches = Number.isFinite(receivedAmount)
        && Math.round(receivedAmount * 100) === Math.round(expectedAmount * 100);
    if (snapshot.paymentResultCode !== 0 || !receipt || !amountMatches){
        return snapshot;
    }

    const stockError = await ensureOrderStockDeducted(snapshot);
    const order = await orderStore.updateOrderByCheckoutRequest(checkoutRequestId, (entry) => {
        if (entry.paymentStatus === "paid"){
            return entry;
        }
        if (entry.paymentResultCode !== 0 || String(entry.mpesa?.receipt || "").trim() !== receipt){
            return entry;
        }
        entry.paymentReference = receipt;
        entry.paymentConfirmedAt = new Date().toISOString();
        if (stockError){
            entry.paymentStatus = "review_required";
            entry.paymentResultDescription = `Payment was confirmed, but inventory needs review: ${stockError}`;
            return entry;
        }
        entry.inventoryDeducted = true;
        entry.paymentStatus = "paid";
        entry.status = "processing";
        return entry;
    });
    if (!order && snapshot.inventoryDeducted === false && !stockError){
        await productController.restoreStockForOrder(snapshot.id, getOrderStockItems(snapshot));
    }
    return order;
}

async function removeOrder(orderId, canDelete) {
    const deletedOrder = await orderStore.deleteOrder(orderId, canDelete);
    if (!deletedOrder) {
        throw new Error(canDelete ? "Order not found or cannot be deleted." : "Order not found.");
    }
    try {
        await restoreOrderStock(deletedOrder);
    } catch (stockError) {
        try {
            await orderStore.restoreOrder(deletedOrder);
        } catch (restoreError) {
            throw new AggregateError([stockError, restoreError], "Stock restoration failed and the deleted order record could not be restored.");
        }
        throw stockError;
    }
    return deletedOrder;
}

async function deleteOrder(orderId) {
    return removeOrder(orderId);
}

async function deleteCustomerOrder(orderId, userId) {
    return removeOrder(orderId, (order) =>
        order.customer?.userId === userId && order.paymentStatus !== "paid"
    );
}

async function cancelGuestOrder(orderId, checkoutKey) {
    const key = String(checkoutKey || "");
    if (!/^[a-z0-9-]{24,100}$/i.test(key)) {
        throw new Error("Order not found or cannot be cancelled.");
    }
    return removeOrder(orderId, (order) =>
        !order.customer?.userId
        && order.checkoutKey === key
        && order.paymentStatus !== "paid"
    );
}

function normalizeCart(items) {
    if (!Array.isArray(items) || items.length === 0 || items.length > 50) {
        return null;
    }
    const quantities = new Map();
    for (const item of items) {
        if (!item || typeof item !== "object") {
            return null;
        }
        const productId = String(item.productId || "").trim();
        const variantId = String(item.variantId || "").trim();
        const quantity = Number(item.quantity);
        if (!productId || variantId.length > 64 || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
            return null;
        }
        const key = `${productId}\u0000${variantId}`;
        quantities.set(key, (quantities.get(key) || 0) + quantity);
        if (quantities.get(key) > 99) {
            return null;
        }
    }
    return [...quantities].map(([key, quantity]) => {
        const [productId, variantId] = key.split("\u0000");
        return { productId, ...(variantId ? { variantId } : {}), quantity };
    });
}

async function showCheckout(req, res, next) {
    try {
        const products = await productController.readProducts();
        res.render("checkout", {
            products,
            customerEmail: req.authUser?.email || "",
            isAuthenticated: Boolean(req.authUser),
            counties: shippingStore.COUNTIES,
            shippingRates: await shippingStore.readRates(),
            mpesaSettings: await mpesaConfigStore.getPublicSettings()
        });
    } catch (error) {
        next(error);
    }
}

async function placeOrder(req, res, next) {
    try {
        const customerName = String(req.body.customerName || "").trim();
        const email = String(req.body.email || req.authUser?.email || "").trim().toLowerCase();
        const phone = String(req.body.phone || "").trim();
        const paymentPhone = String(req.body.paymentPhone || phone).trim();
        const fulfillmentType = String(req.body.fulfillmentType || "parcel_delivery").trim();
        const address = String(req.body.address || "").trim();
        const county = String(req.body.county || "").trim();
        const note = String(req.body.note || "").trim();
        const cart = normalizeCart(req.body.items);
        if (!["shop_pickup", "parcel_delivery"].includes(fulfillmentType)) {
            return res.status(400).json({ error: "Choose shop pickup or parcel delivery." });
        }
        const isShopPickup = fulfillmentType === "shop_pickup";

        if (!customerName || customerName.length > 100) {
            return res.status(400).json({ error: "Enter your name (up to 100 characters)." });
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){
            return res.status(400).json({ error: "Enter a valid email address for order updates." });
        }
        if (!/^\+?[0-9][0-9\s()-]{6,19}$/.test(phone)) {
            return res.status(400).json({ error: "Enter a valid phone number." });
        }
        if (!/^\+?[0-9][0-9\s()-]{6,19}$/.test(paymentPhone)) {
            return res.status(400).json({ error: "Enter a valid M-Pesa paying phone number." });
        }
        if (!isShopPickup && (!address || address.length > 300)) {
            return res.status(400).json({ error: "Enter a delivery address (up to 300 characters)." });
        }
        if (!isShopPickup && !shippingStore.COUNTIES.includes(county)) {
            return res.status(400).json({ error: "Choose a valid delivery county." });
        }
        if (note.length > 500) {
            return res.status(400).json({ error: "Order note must be 500 characters or fewer." });
        }
        if (!cart) {
            return res.status(400).json({ error: "Your bag is empty or contains invalid quantities." });
        }

        const checkoutKey = String(req.body.checkoutKey || "").trim().slice(0, 100);
        if (!req.authUser && !/^[a-z0-9-]{24,100}$/i.test(checkoutKey)) {
            return res.status(400).json({ error: "Refresh checkout and try again." });
        }
        if (checkoutKey){
            const existingOrders = await orderStore.readOrders();
            const existing = existingOrders.find((order) =>
                order.checkoutKey === checkoutKey
                && (req.authUser
                    ? order.customer?.userId === req.authUser.id
                    : order.customer?.email === email)
            );
            if (existing){
                return res.status(200).json({ orderId: existing.id, total: existing.total, duplicate: true });
            }
        }

        const stockCheck = await productController.checkStock(cart);
        if (stockCheck.error) {
            return res.status(409).json({ error: stockCheck.error });
        }
        const items = stockCheck.itemsForOrder;
        const shippingRates = await shippingStore.readRates();
        const subtotal = items.reduce((sum, item) => sum + (item.regularLineTotal ?? item.lineTotal), 0);
        const productDiscount = items.reduce((sum, item) => sum + Number(item.productDiscount || 0), 0);
        const saleSubtotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
        const shippingFee = isShopPickup ? 0 : Number(shippingRates[county] || 0);
        const promoCode = String(req.body.promoCode || "").trim().toUpperCase();
        let discount = 0;
        let validatedPromoCode = "";
        if (promoCode){
            const promotion = await commerceStore.validatePromotion(promoCode, saleSubtotal);
            if (!promotion.valid) return res.status(400).json({ error: promotion.message });
            discount = promotion.discount;
            validatedPromoCode = promotion.code;
        }

        const order = {
            id: `PB-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
            customer: {
                userId: req.authUser?.id || null,
                name: customerName,
                email,
                phone,
                address: isShopPickup ? "" : address,
                county: isShopPickup ? "" : county
            },
            paymentPhone,
            items,
            subtotal,
            productDiscount,
            discount,
            promoCode: validatedPromoCode,
            shippingFee,
            fulfillmentType,
            shippingCounty: isShopPickup ? "" : county,
            total: Math.max(0, saleSubtotal - discount) + shippingFee,
            note,
            status: "received",
            paymentStatus: "pending",
            paymentMethod: "pending confirmation",
            inventoryDeducted: false,
            ...(checkoutKey ? { checkoutKey } : {}),
            salesChannel: "online",
            seenBy: { admin: false, staff: false },
            createdAt: new Date().toISOString()
        };

        await orderStore.createOrder(order);
        return res.status(201).json({ orderId: order.id, total: order.total });
    } catch (error) {
        console.error("[Checkout] Could not place order:", error);
        return res.status(500).json({ error: "We couldn't save your order. Please try again." });
    }
}

async function listCustomers() {
    const orders = await readOrders();
    const customersById = new Map();
    for (const order of orders) {
        if (order.salesChannel === "physical" || !order.customer){
            continue;
        }
        const key = order.customer.userId || order.customer.email;
        let customer = customersById.get(key);
        if (!customer) {
            customer = {
                id: key,
                name: order.customer.name,
                email: order.customer.email,
                phone: order.customer.phone,
                address: order.customer.address,
                orders: 0,
                totalSpent: 0,
                joinedAt: order.createdAt,
                lastOrderAt: order.createdAt
            };
            customersById.set(key, customer);
        }
        customer.orders += 1;
        customer.totalSpent += order.total;
        if (order.createdAt < customer.joinedAt) {
            customer.joinedAt = order.createdAt;
        }
        if (order.createdAt > customer.lastOrderAt) {
            customer.name = order.customer.name;
            customer.phone = order.customer.phone;
            customer.address = order.customer.address;
            customer.lastOrderAt = order.createdAt;
        }
    }
    return [...customersById.values()].sort((left, right) => right.lastOrderAt.localeCompare(left.lastOrderAt));
}

module.exports = {
    listCustomers,
    listCustomerOrders,
    linkGuestOrdersToUser,
    placeOrder,
    readOrders,
    getOrderById,
    submitMpesaConfirmation,
    markOrderPaymentNotFound,
    markOrderReceived,
    updateOrderStatus,
    updateOrderPaymentStatus,
    recordMpesaPush,
    applyMpesaCallback,
    deleteOrder,
    deleteCustomerOrder,
    cancelGuestOrder,
    buildShippingLabelHtml,
    showCheckout
};
