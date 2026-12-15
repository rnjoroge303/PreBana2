const crypto = require("node:crypto");
const orderStore = require("../models/orderStore");
const paymentStore = require("../models/paymentStore");
const c2bPaymentStore = require("../models/c2bPaymentStore");
const activityLogStore = require("../models/activityLogStore");
const productController = require("./productController");
const { formatPhoneNumber, initiateStkPush } = require("./stkPush");
const PDFDocument = require("pdfkit");

function normalizeItems(value){
    if (!Array.isArray(value) || value.length === 0 || value.length > 50){
        return null;
    }
    const quantities = new Map();
    for (const item of value){
        const productId = String(item?.productId || "").trim();
        const quantity = Number(item?.quantity);
        if (!productId || productId.length > 64 || !Number.isInteger(quantity) || quantity < 1 || quantity > 99){
            return null;
        }
        quantities.set(productId, (quantities.get(productId) || 0) + quantity);
        if (quantities.get(productId) > 99){
            return null;
        }
    }
    return [...quantities].map(([productId, quantity]) => ({ productId, quantity }));
}

function createSaleId(){
    return `PB-POS-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
}

async function recordStaffSale(req, order, paymentMethodLabel){
    if (req.authUser?.role !== "staff") return;
    await activityLogStore.recordActivity({
        actorId: req.authUser.id,
        actorEmail: req.authUser.email,
        action: "action",
        method: "POST",
        path: "/pre/staff/pos/sales",
        statusCode: 201,
        summary: `Made sale ${order.id} by ${paymentMethodLabel}`,
        detail: `Sale ${order.id} was recorded for KSh ${Number(order.total || 0).toLocaleString("en-KE")} using ${paymentMethodLabel}.`
    }).catch((error) => {
        console.error("[staff-activity-log] Could not store sale activity:", error);
    });
}

function createSaleOrder(req, saleItems, paymentMethod, phoneNumber){
    const now = new Date().toISOString();
    return {
        id: createSaleId(),
        customer: {
            name: String(req.body.customerName || "").trim() || "Walk-in customer",
            email: null,
            phone: String(req.body.customerPhone || "").trim(),
            address: ""
        },
        paymentPhone: phoneNumber || String(req.body.customerPhone || "").trim(),
        items: saleItems,
        total: saleItems.reduce((sum, item) => sum + item.lineTotal, 0),
        status: paymentMethod === "cash" || paymentMethod === "mpesa_manual" ? "processing" : "received",
        paymentStatus: paymentMethod === "cash" ? "paid" : "pending",
        paymentMethod: paymentMethod === "cash"
            ? "Cash"
            : paymentMethod === "mpesa_manual" ? "M-Pesa C2B payment" : "M-Pesa STK Push",
        paymentConfirmedAt: paymentMethod === "cash" ? now : null,
        inventoryDeducted: paymentMethod === "cash",
        salesChannel: "physical",
        soldBy: {
            userId: req.authUser.id,
            email: req.authUser.email,
            role: req.authUser.role
        },
        createdAt: now
    };
}

function getManualC2bLookup(body){
    const explicitReceipt = String(body?.c2bReceipt || "").trim();
    const submittedLookup = String(
        body?.paymentPhone || body?.paymentLookup || ""
    ).trim();
    if (explicitReceipt){
        const receipt = paymentStore.normalizeReceipt(explicitReceipt);
        if (!/^[A-Z0-9]{6,20}$/.test(receipt)){
            throw new Error("Enter a valid M-Pesa receipt code.");
        }
        return { receipt, phone: "" };
    }
    if (!submittedLookup){
        throw new Error("Enter a payer phone number or M-Pesa receipt code.");
    }
    try{
        return { receipt: "", phone: formatPhoneNumber(submittedLookup) };
    } catch{
        const receipt = paymentStore.normalizeReceipt(submittedLookup);
        if (!/^[A-Z0-9]{6,20}$/.test(receipt)){
            throw new Error("Enter a valid Safaricom phone number or M-Pesa receipt code.");
        }
        return { receipt, phone: "" };
    }
}

async function createSale(req, res, next){
    try{
        const method = String(req.body?.paymentMethod || "").trim().toLowerCase();
        if (!["cash", "mpesa", "mpesa_manual"].includes(method)){
            return res.status(400).json({ error: "Choose cash, an M-Pesa prompt, or an already-paid Paybill/Till payment." });
        }
        const items = normalizeItems(req.body?.items);
        if (!items){
            return res.status(400).json({ error: "Add at least one valid product and quantity." });
        }
        const customerName = String(req.body?.customerName || "").trim();
        const customerPhone = String(req.body?.customerPhone || "").trim();
        if (customerName.length > 100){
            return res.status(400).json({ error: "Customer name must be 100 characters or fewer." });
        }
        if (customerPhone && !/^\+?[0-9][0-9\s()-]{6,19}$/.test(customerPhone)){
            return res.status(400).json({ error: "Enter a valid customer phone number." });
        }

        let phoneNumber = "";
        let c2bReceipt = "";
        if (method === "mpesa"){
            const submittedPhone = String(req.body?.paymentPhone || customerPhone).trim();
            try{
                phoneNumber = formatPhoneNumber(submittedPhone);
            } catch(error){
                return res.status(400).json({ error: error.message });
            }
        } else if (method === "mpesa_manual"){
            try{
                const lookup = getManualC2bLookup(req.body);
                c2bReceipt = lookup.receipt;
                phoneNumber = lookup.phone;
            } catch(error){
                return res.status(400).json({ error: error.message });
            }
        }

        const stockCheck = await productController.checkStock(items);
        if (stockCheck.error){
            return res.status(409).json({ error: stockCheck.error });
        }
        const order = createSaleOrder(req, stockCheck.itemsForOrder, method, phoneNumber);

        if (method === "cash" || method === "mpesa_manual"){
            let payment = null;
            if (method === "mpesa_manual"){
                payment = await c2bPaymentStore.findUnredeemedC2bPayment({
                    receipt: c2bReceipt || undefined,
                    phone: phoneNumber || undefined,
                    maxAmount: order.total
                });
                if (!payment){
                    const candidate = c2bReceipt
                        ? await c2bPaymentStore.findC2bPaymentByReceipt(c2bReceipt)
                        : await c2bPaymentStore.findLatestC2bPaymentByPhone(phoneNumber);
                    if (candidate?.redeemedAt){
                        return res.status(409).json({ error: "This M-Pesa payment has already been redeemed." });
                    }
                    if (candidate
                        && Math.round(Number(candidate.amount) * 100) !== Math.round(Number(order.total) * 100)){
                        if (Number(candidate.amount) > Number(order.total)){
                            return res.status(409).json({
                                error: `The recorded payment amount (${Number(candidate.amount).toLocaleString("en-KE")}) is more than this sale total (${Number(order.total).toLocaleString("en-KE")}).`
                            });
                        }
                    }
                    return res.status(404).json({
                        error: c2bReceipt
                            ? "No Paybill/Till payment was found for that M-Pesa receipt code."
                            : "No unused Paybill/Till payment matches this phone. Try entering the M-Pesa receipt code instead."
                    });
                }
                if (payment.redeemedAt){
                    return res.status(409).json({ error: "This M-Pesa payment has already been redeemed." });
                }
                const c2bAmount = Math.round(Number(payment.amount) * 100) / 100;
                const saleTotal = Math.round(Number(order.total) * 100) / 100;
                if (!Number.isFinite(c2bAmount) || c2bAmount <= 0){
                    return res.status(409).json({ error: "The recorded M-Pesa payment amount is invalid." });
                }
                if (c2bAmount > saleTotal){
                    return res.status(409).json({
                        error: `The recorded payment amount (${c2bAmount.toLocaleString("en-KE")}) is more than this sale total (${saleTotal.toLocaleString("en-KE")}).`
                    });
                }
                const balanceAmount = Math.round((saleTotal - c2bAmount) * 100) / 100;
                if (balanceAmount > 0){
                    const balanceMethod = String(req.body?.balanceMethod || "").trim().toLowerCase();
                    if (!["cash", "mpesa"].includes(balanceMethod)){
                        return res.status(409).json({
                            error: `M-Pesa covers ${c2bAmount.toLocaleString("en-KE")}. Choose Cash or M-Pesa for the remaining ${balanceAmount.toLocaleString("en-KE")}.`,
                            requiresBalancePayment: true,
                            c2bAmount,
                            balanceAmount,
                            paymentReference: payment.receipt
                        });
                    }
                    order.paymentBreakdown = {
                        c2bAmount,
                        cashAmount: balanceMethod === "cash" ? balanceAmount : 0,
                        mpesaAmount: balanceMethod === "mpesa" ? balanceAmount : 0,
                        balanceMethod
                    };
                    if (balanceMethod === "cash"){
                        order.paymentStatus = "paid";
                        order.paymentConfirmedAt = new Date().toISOString();
                        order.paymentMethod = "M-Pesa C2B + Cash";
                    } else {
                        phoneNumber = String(req.body?.paymentPhone || req.body?.customerPhone || "").trim();
                        try{
                            phoneNumber = formatPhoneNumber(phoneNumber);
                        } catch(error){
                            return res.status(400).json({ error: "Enter a valid customer or payer phone number for the remaining M-Pesa amount." });
                        }
                        order.paymentStatus = "pending";
                        order.paymentMethod = "M-Pesa C2B + M-Pesa STK Push";
                        order.paymentPhone = phoneNumber;
                    }
                } else {
                    order.paymentStatus = "paid";
                    order.paymentConfirmedAt = new Date().toISOString();
                }
                order.inventoryDeducted = true;
                order.paymentReference = payment.receipt;
                if (order.paymentBreakdown?.mpesaAmount > 0){
                    order.mpesa = {
                        c2bReceipt: payment.receipt,
                        c2bAmount: order.paymentBreakdown.c2bAmount,
                        receipt: null,
                        phone: phoneNumber,
                        amount: null,
                        source: "split"
                    };
                } else {
                    order.mpesa = {
                        receipt: payment.receipt,
                        phone: payment.phone,
                        amount: payment.amount,
                        source: payment.source,
                        completedAt: payment.paidAt,
                        c2bAmount: c2bAmount,
                        cashAmount: order.paymentBreakdown?.cashAmount || 0
                    };
                }
                order.paymentPhone = order.paymentBreakdown?.mpesaAmount > 0
                    ? phoneNumber
                    : (payment.phone || phoneNumber || "");
            }
            const reserved = await productController.reserveStockForOrder(order.id, items);
            if (reserved.error){
                return res.status(409).json({ error: reserved.error });
            }
            order.items = reserved.itemsForOrder;
            order.total = order.items.reduce((sum, item) => sum + item.lineTotal, 0);
            let paymentRedeemed = false;
            try{
                if (method === "mpesa_manual"){
                    const redeemedPayment = c2bReceipt
                        ? await c2bPaymentStore.redeemPaymentByReceipt(
                            payment.receipt,
                            payment.amount,
                            order.id
                        )
                        : await c2bPaymentStore.redeemPayment(
                            payment.receipt,
                            payment.phone || phoneNumber,
                            payment.amount,
                            order.id
                        );
                    if (!redeemedPayment){
                        await productController.restoreStockForOrder(order.id, items);
                        return res.status(409).json({
                            error: "This M-Pesa payment is no longer available or has already been redeemed."
                        });
                    }
                    paymentRedeemed = true;
                }
                await orderStore.createOrder(order);
                await recordStaffSale(req, order, order.paymentMethod || "M-Pesa");
                if (method === "mpesa_manual" && order.paymentBreakdown?.mpesaAmount > 0){
                    const suffix = order.id.replace(/[^a-z0-9]/gi, "").slice(-4).toUpperCase();
                    const response = await initiateStkPush({
                        phoneNumber: order.paymentPhone,
                        amount: order.paymentBreakdown.mpesaAmount,
                        accountReference: `POS${suffix}`,
                        transactionDesc: "POS Balance"
                    });
                    if (String(response.ResponseCode) !== "0" || !response.CheckoutRequestID){
                        const message = response.ResponseDescription || "M-Pesa did not accept the payment request.";
                        await orderStore.updateOrder(order.id, (entry) => {
                            entry.paymentStatus = "failed";
                            entry.paymentResultDescription = message.slice(0, 255);
                            return entry;
                        });
                        return res.status(502).json({
                            error: message,
                            orderId: order.id,
                            c2bRedeemed: true,
                            paymentReference: order.paymentReference
                        });
                    }
                    const updatedOrder = await orderStore.updateOrder(order.id, (entry) => {
                        entry.mpesa = {
                            ...entry.mpesa,
                            checkoutRequestId: response.CheckoutRequestID,
                            checkoutRequestIds: [response.CheckoutRequestID],
                            merchantRequestId: response.MerchantRequestID || null,
                            initiatedAt: new Date().toISOString(),
                            amount: null,
                            receipt: null
                        };
                        return entry;
                    });
                    if (!updatedOrder){
                        throw new Error("The balance M-Pesa request was accepted but the sale could not be linked to it.");
                    }
                    return res.status(202).json({
                        success: true,
                        orderId: order.id,
                        total: order.total,
                        c2bAmount: order.paymentBreakdown.c2bAmount,
                        balanceAmount: order.paymentBreakdown.mpesaAmount,
                        paymentStatus: "pending",
                        paymentReference: order.paymentReference,
                        customerMessage: response.CustomerMessage || "Complete the M-Pesa prompt for the remaining amount."
                    });
                }
            } catch(error){
                if (paymentRedeemed){
                    try{
                        await c2bPaymentStore.releasePayment(payment.receipt, order.id);
                    } catch(releaseError){
                        throw new AggregateError([error, releaseError], "The sale could not be saved and the M-Pesa payment could not be released.");
                    }
                }
                try{
                    await productController.restoreStockForOrder(order.id, items);
                } catch(restoreError){
                    throw new AggregateError([error, restoreError], "The cash sale could not be saved and stock could not be restored.");
                }
                throw error;
            }
            return res.status(201).json({
                success: true,
                orderId: order.id,
                total: order.total,
                paymentStatus: order.paymentStatus,
                c2bAmount: order.paymentBreakdown?.c2bAmount || (order.paymentStatus === "paid" ? order.total : null),
                balanceAmount: order.paymentBreakdown?.cashAmount || order.paymentBreakdown?.mpesaAmount || 0,
                paymentMethod: order.paymentMethod,
                receiptUrl: `${req.workspaceBase || "/pre/admin"}/pos/sales/${encodeURIComponent(order.id)}/receipt`,
                paymentReference: order.paymentReference || null
            });
        }

        await orderStore.createOrder(order);
        try{
            const suffix = order.id.replace(/[^a-z0-9]/gi, "").slice(-4).toUpperCase();
            const response = await initiateStkPush({
                phoneNumber,
                amount: order.total,
                accountReference: `POS${suffix}`,
                transactionDesc: "POS Sale"
            });
            if (String(response.ResponseCode) !== "0" || !response.CheckoutRequestID){
                const message = response.ResponseDescription || "M-Pesa did not accept the payment request.";
                await orderStore.updateOrder(order.id, (entry) => {
                    entry.paymentStatus = "failed";
                    entry.paymentResultDescription = message.slice(0, 255);
                    return entry;
                });
                return res.status(502).json({ error: message, orderId: order.id });
            }

            const updatedOrder = await orderStore.updateOrder(order.id, (entry) => {
                entry.mpesa = {
                    checkoutRequestId: response.CheckoutRequestID,
                    checkoutRequestIds: [response.CheckoutRequestID],
                    merchantRequestId: response.MerchantRequestID || null,
                    initiatedAt: new Date().toISOString(),
                    receipt: null,
                    amount: null
                };
                return entry;
            });
            if (!updatedOrder){
                throw new Error("The M-Pesa request was accepted but the sale could not be linked to it.");
            }
            return res.status(202).json({
                success: true,
                orderId: order.id,
                total: order.total,
                paymentStatus: "pending",
                customerMessage: response.CustomerMessage || "Complete the M-Pesa prompt on the customer's phone."
            });
        } catch(error){
            await orderStore.updateOrder(order.id, (entry) => {
                if (entry.paymentStatus !== "paid"){
                    entry.paymentStatus = "failed";
                    entry.paymentResultDescription = error.message.slice(0, 255);
                }
                return entry;
            });
            const clientError = /valid Safaricom|configured|shortcode|passkey|callback URL|Buy Goods|alphanumeric|positive number|description must/i.test(error.message);
            return res.status(clientError ? 400 : 502).json({
                error: clientError ? error.message : "Could not start M-Pesa payment. Please try again.",
                orderId: order.id
            });
        }
    } catch(error){
        return next(error);
    }
}

async function redeemMpesaPayment(req, res, next){
    try{
        let lookup;
        try{
            lookup = getManualC2bLookup(req.body);
        } catch(error){
            return res.status(400).json({ error: error.message });
        }

        const payment = await c2bPaymentStore.findUnredeemedC2bPayment({
            receipt: lookup.receipt || undefined,
            phone: lookup.phone || undefined
        });
        if (!payment){
            const candidate = lookup.receipt
                ? await c2bPaymentStore.findC2bPaymentByReceipt(lookup.receipt)
                : await c2bPaymentStore.findLatestC2bPaymentByPhone(lookup.phone);
            if (candidate?.redeemedAt){
                return res.status(409).json({ error: "This M-Pesa payment has already been redeemed." });
            }
            return res.status(404).json({
                error: lookup.phone
                    ? "No unused Paybill/Till payment was found for this phone. Try entering the M-Pesa receipt code instead."
                    : "No Paybill/Till payment was found for that M-Pesa receipt code."
            });
        }
        if (payment.redeemedAt){
            return res.status(409).json({ error: "This M-Pesa payment has already been redeemed." });
        }
        const receipt = payment.receipt;

        const orderId = createSaleId();
        const redeemedPayment = lookup.phone
            ? await c2bPaymentStore.redeemPayment(
                receipt,
                lookup.phone,
                Number(payment.amount),
                orderId
            )
            : await c2bPaymentStore.redeemPaymentByReceipt(
                receipt,
                Number(payment.amount),
                orderId
            );
        if (!redeemedPayment){
            return res.status(409).json({ error: "This M-Pesa payment has already been redeemed." });
        }
        const now = new Date().toISOString();
        const payerPhone = payment.phone || lookup.phone || "";
        const order = {
            id: orderId,
            customer: {
                name: payment.payerName || "M-Pesa payer",
                email: null,
                phone: payerPhone,
                address: ""
            },
            paymentPhone: payerPhone,
            items: [{
                name: "M-Pesa payment",
                quantity: 1,
                unitPrice: Number(payment.amount),
                lineTotal: Number(payment.amount)
            }],
            total: Number(payment.amount),
            status: "processing",
            paymentStatus: "paid",
            paymentMethod: "M-Pesa C2B payment",
            paymentConfirmedAt: payment.paidAt,
            paymentReference: receipt,
            mpesa: {
                receipt,
                phone: payerPhone || null,
                amount: Number(payment.amount),
                source: payment.source,
                completedAt: payment.paidAt
            },
            inventoryDeducted: true,
            salesChannel: "physical",
            soldBy: {
                userId: req.authUser.id,
                email: req.authUser.email,
                role: req.authUser.role
            },
            createdAt: now
        };
        try{
            await orderStore.createOrder(order);
            await recordStaffSale(req, order, "M-Pesa");
        } catch(error){
            try{
                await c2bPaymentStore.releasePayment(receipt, orderId);
            } catch(releaseError){
                throw new AggregateError([error, releaseError], "The receipt could not be saved and the M-Pesa payment could not be released.");
            }
            throw error;
        }
        return res.status(201).json({
            success: true,
            orderId,
            total: order.total,
            paymentReference: receipt,
            receiptUrl: `${req.workspaceBase || "/pre/admin"}/pos/sales/${encodeURIComponent(orderId)}/receipt`
        });
    } catch(error){
        return next(error);
    }
}

async function listReceivedC2bPayments(req, res, next){
    try{
        const search = String(req.query?.search || "").trim();
        if (search.length > 100){
            return res.status(400).json({ error: "Payment search must be 100 characters or fewer." });
        }
        const page = req.query?.page === undefined ? 1 : Number(req.query.page);
        if (!Number.isInteger(page) || page < 1 || page > 10000){
            return res.status(400).json({ error: "Payment list page is invalid." });
        }

        let phone;
        let receipt;
        if (search){
            phone = paymentStore.normalizePhone(search) || undefined;
            if (!phone){
                receipt = paymentStore.normalizeReceipt(search);
                if (!/^[A-Z0-9]{6,20}$/.test(receipt)){
                    return res.status(400).json({ error: "Enter a valid payer phone or M-Pesa transaction code." });
                }
            }
        }

        const result = await paymentStore.listPayments({ page, phone, receipt });
        const payments = result.payments;
        res.set("Cache-Control", "no-store");
        return res.json({
            payments: payments.map((payment) => ({
                receipt: payment.receipt,
                phone: payment.phone,
                payerName: payment.payerName || null,
                amount: Number(payment.amount),
                paidAt: payment.paidAt,
                accountReference: payment.accountReference || null,
                redeemedAt: payment.redeemedAt || null,
                redeemedBy: payment.redeemedBy || null,
                paymentSource: payment.source === "c2b" ? "Paybill/Till" : "Website / STK"
            })),
            hasMore: result.hasMore,
            page: result.page
        });
    } catch(error){
        return next(error);
    }
}

async function getSalePaymentStatus(req, res, next){
    try{
        res.set("Cache-Control", "no-store");
        const order = await orderStore.readOrders().then((orders) =>
            orders.find((entry) => entry.id === String(req.params.id) && entry.salesChannel === "physical")
        );
        if (!order){
            return res.status(404).json({ error: "Sale not found." });
        }
        return res.json({
            orderId: order.id,
            paymentStatus: order.paymentStatus,
            paymentResultDescription: order.paymentResultDescription || null,
            receiptUrl: order.paymentStatus === "paid"
                ? `${req.workspaceBase || "/pre/admin"}/pos/sales/${encodeURIComponent(order.id)}/receipt`
                : null
        });
    } catch(error){
        return next(error);
    }
}

function dateKeyInNairobi(value){
    const date = new Date(value);
    if (Number.isNaN(date.getTime())){
        return null;
    }
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Africa/Nairobi",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).formatToParts(date);
    const values = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
    return `${values.year}-${values.month}-${values.day}`;
}

function isValidDateKey(value){
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)){
        return false;
    }
    const [year, month, day] = value.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function resolveSalesReportRange(query){
    const today = dateKeyInNairobi(new Date()) || new Date().toISOString().slice(0, 10);
    const [year, month, day] = today.split("-").map(Number);
    const todayDate = new Date(Date.UTC(year, month - 1, day));
    const addDays = (date, days) => new Date(date.getTime() + days * 86400000);
    const key = (date) => date.toISOString().slice(0, 10);

    if (query.date && isValidDateKey(String(query.date))){
        const date = String(query.date);
        return { range: "1day", start: date, end: date, label: date };
    }
    if (query.startDate && query.endDate){
        const start = String(query.startDate);
        const end = String(query.endDate);
        if (isValidDateKey(start) && isValidDateKey(end) && start <= end){
            return { range: "custom", start, end, label: `${start} to ${end}` };
        }
    }
    const range = String(query.range || "1day");
    if (range === "1week"){
        return { range, start: key(addDays(todayDate, -6)), end: today, label: "1 week" };
    }
    if (range === "1month"){
        return { range, start: key(addDays(todayDate, -29)), end: today, label: "1 month" };
    }
    return { range: "1day", start: today, end: today, label: "1 day" };
}

function paymentType(order){
    const method = String(order.paymentMethod || "").toLowerCase();
    if (method.includes("cash")){
        return "cash";
    }
    if (method.includes("mpesa") || method.includes("m-pesa")){
        return "mpesa";
    }
    return "other";
}

async function getDailySalesReport(req, res, next){
    try{
        const requestedRange = resolveSalesReportRange(req.query);
        if (req.query.startDate || req.query.endDate){
            if (requestedRange.range !== "custom"){
                return res.status(400).json({ error: "Choose a valid start and end date." });
            }
        }
        res.set("Cache-Control", "no-store");
        const orders = await orderStore.readOrders();
        const sales = orders
            .filter((order) => order.paymentStatus === "paid")
            .map((order) => {
                const paidAt = order.paymentConfirmedAt || order.createdAt;
                const channel = order.salesChannel === "physical" ? "physical" : "online";
                const payment = paymentType(order);
                return {
                    id: order.id,
                    paidAt,
                    channel,
                    payment,
                    amount: Number(order.total || 0),
                    itemCount: (Array.isArray(order.items) ? order.items : [])
                        .reduce((sum, item) => sum + Number(item.quantity || 0), 0),
                    soldBy: channel === "physical"
                        ? String(order.soldBy?.email || order.soldBy?.userId || "Unknown")
                        : "—"
                };
            })
            .filter((sale) => {
                const key = dateKeyInNairobi(sale.paidAt);
                return key >= requestedRange.start && key <= requestedRange.end;
            })
            .sort((left, right) => String(right.paidAt).localeCompare(String(left.paidAt)));

        const summary = {
            transactionCount: sales.length,
            revenue: 0,
            online: { transactionCount: 0, revenue: 0 },
            physical: {
                transactionCount: 0,
                revenue: 0,
                cash: { transactionCount: 0, revenue: 0 },
                mpesa: { transactionCount: 0, revenue: 0 },
                other: { transactionCount: 0, revenue: 0 }
            }
        };
        const sellers = new Map();
        for (const sale of sales){
            summary.revenue += sale.amount;
            const channelSummary = summary[sale.channel];
            channelSummary.transactionCount += 1;
            channelSummary.revenue += sale.amount;
            if (sale.channel === "physical"){
                const paymentSummary = channelSummary[sale.payment] || channelSummary.other;
                paymentSummary.transactionCount += 1;
                paymentSummary.revenue += sale.amount;
                const seller = sellers.get(sale.soldBy) || {
                    seller: sale.soldBy,
                    transactionCount: 0,
                    revenue: 0
                };
                seller.transactionCount += 1;
                seller.revenue += sale.amount;
                sellers.set(sale.soldBy, seller);
            }
        }
        return res.json({
            date: requestedRange.label,
            startDate: requestedRange.start,
            endDate: requestedRange.end,
            range: requestedRange.range,
            timezone: "Africa/Nairobi",
            summary,
            sellers: [...sellers.values()].sort((left, right) => right.revenue - left.revenue),
            sales
        });
    } catch(error){
        return next(error);
    }
}

function cleanPdfText(value){
    return String(value ?? "")
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^\x20-\x7E]/g, "?");
}

async function downloadDailySalesReportPdf(req, res, next){
    try{
        res.set("Cache-Control", "no-store");
        const requestedRange = resolveSalesReportRange(req.query);
        if (req.query.startDate || req.query.endDate){
            if (requestedRange.range !== "custom"){
                return res.status(400).json({ error: "Choose a valid start and end date." });
            }
        }
        const orders = await orderStore.readOrders();
        const sales = orders
            .filter((order) => order.paymentStatus === "paid")
            .map((order) => ({
                id: order.id,
                paidAt: order.paymentConfirmedAt || order.createdAt,
                channel: order.salesChannel === "physical" ? "physical" : "online",
                payment: paymentType(order),
                amount: Number(order.total || 0),
                soldBy: order.salesChannel === "physical"
                    ? String(order.soldBy?.email || order.soldBy?.userId || "Unknown")
                    : "—"
            }))
            .filter((sale) => {
                const key = dateKeyInNairobi(sale.paidAt);
                return key >= requestedRange.start && key <= requestedRange.end;
            })
            .sort((left, right) => String(right.paidAt).localeCompare(String(left.paidAt)));

        const summary = sales.reduce((totals, sale) => {
            totals.revenue += sale.amount;
            totals[sale.channel].count += 1;
            totals[sale.channel].revenue += sale.amount;
            if (sale.channel === "physical"){
                totals.physical[sale.payment].count += 1;
                totals.physical[sale.payment].revenue += sale.amount;
            }
            return totals;
        }, {
            revenue: 0,
            online: { count: 0, revenue: 0 },
            physical: {
                count: 0,
                revenue: 0,
                cash: { count: 0, revenue: 0 },
                mpesa: { count: 0, revenue: 0 },
                other: { count: 0, revenue: 0 }
            }
        });

        const document = new PDFDocument({ size: "A4", margin: 42, info: {
            Title: `PreBana Sales Report - ${requestedRange.label}`,
            Subject: "Confirmed sales report",
            Author: "PreBana Cosmetics"
        }});
        const chunks = [];
        document.on("data", (chunk) => chunks.push(chunk));
        await new Promise((resolve, reject) => {
            document.on("error", reject);
            document.on("end", () => {
                const pdf = Buffer.concat(chunks);
                res
                    .type("application/pdf")
                    .attachment(requestedRange.start === requestedRange.end
                        ? `PreBana-Daily-Sales-Report-${requestedRange.start}.pdf`
                        : `PreBana-Sales-Report-${requestedRange.start}-to-${requestedRange.end}.pdf`)
                    .send(pdf);
                resolve();
            });

            document.font("Helvetica-Bold").fontSize(18).fillColor("#17372f")
                .text("PREBANA COSMETICS", { align: "center"});
            document.moveDown(0.25);
            document.fontSize(13)            .text(requestedRange.range === "1day" ? "DAILY SALES REPORT" : "SALES REPORT", { align: "center"});
            document.moveDown(0.35);
            document.font("Helvetica").fontSize(10).fillColor("#444444")
                .text(`Report period: ${requestedRange.start === requestedRange.end ? requestedRange.start : `${requestedRange.start} to ${requestedRange.end}`}`, { align: "center"});
            document.text("Timezone: Africa/Nairobi", { align: "center"});
            document.moveDown();

            document.font("Helvetica-Bold").fontSize(11).fillColor("#000000").text("SUMMARY");
            document.font("Helvetica").fontSize(10);
            document.text(`Confirmed transactions: ${sales.length}`);
            document.text(`Total revenue: KSh ${summary.revenue.toLocaleString("en-KE")}`);
            document.text(`Online: ${summary.online.count} transactions / KSh ${summary.online.revenue.toLocaleString("en-KE")}`);
            document.text(`Physical: ${summary.physical.count} transactions / KSh ${summary.physical.revenue.toLocaleString("en-KE")}`);
            document.text(`Physical Cash: ${summary.physical.cash.count} transactions / KSh ${summary.physical.cash.revenue.toLocaleString("en-KE")}`);
            document.text(`Physical M-Pesa: ${summary.physical.mpesa.count} transactions / KSh ${summary.physical.mpesa.revenue.toLocaleString("en-KE")}`);
            document.moveDown();

            document.font("Helvetica-Bold").fontSize(11).text("TRANSACTIONS");
            document.moveDown(0.25);
            if (!sales.length){
                document.font("Helvetica").fontSize(10).text("No paid sales for this period.");
            } else {
                for (const sale of sales){
                    const paidTime = new Date(sale.paidAt).toLocaleString("en-KE", {
                        timeZone: "Africa/Nairobi",
                        dateStyle: "short",
                        timeStyle: "short"
                    });
                    document.font("Helvetica").fontSize(9)
                        .text(`${cleanPdfText(paidTime)}  |  ${cleanPdfText(sale.id)}  |  ${sale.channel}  |  ${sale.payment}  |  KSh ${sale.amount.toLocaleString("en-KE")}  |  ${cleanPdfText(sale.soldBy)}`);
                }
            }
            document.end();
        });
    } catch(error){
        console.error("[Daily report PDF] Could not generate report:", error.message);
        if (res.headersSent){
            return next(error);
        }
        return res.status(500).json({ error: "Could not generate the PDF report. Please try again." });
    }
}

module.exports = {
    createSale,
    getDailySalesReport,
    downloadDailySalesReportPdf,
    getSalePaymentStatus,
    listReceivedC2bPayments,
    redeemMpesaPayment
};
