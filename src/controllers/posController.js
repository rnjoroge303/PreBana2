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
        const variantId = String(item?.variantId || "").trim();
        const quantity = Number(item?.quantity);
        if (!productId || productId.length > 64 || variantId.length > 64
            || !Number.isInteger(quantity) || quantity < 1 || quantity > 99){
            return null;
        }
        const key = `${productId}\u0000${variantId}`;
        quantities.set(key, (quantities.get(key) || 0) + quantity);
        if (quantities.get(key) > 99){
            return null;
        }
    }
    return [...quantities].map(([key, quantity]) => {
        const [productId, variantId] = key.split("\u0000");
        return { productId, ...(variantId ? { variantId } : {}), quantity };
    });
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
        subtotal: saleItems.reduce((sum, item) => sum + (item.regularLineTotal ?? item.lineTotal), 0),
        productDiscount: saleItems.reduce((sum, item) => sum + Number(item.productDiscount || 0), 0),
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

function getAdditionalC2bReceipts(value){
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 2){
        throw new Error("You can add up to two additional M-Pesa receipt codes.");
    }
    return value.map((entry) => {
        const receipt = paymentStore.normalizeReceipt(entry);
        if (!/^[A-Z0-9]{6,20}$/.test(receipt)){
            throw new Error("Enter a valid M-Pesa receipt code for each additional payment.");
        }
        return receipt;
    });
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
        let additionalC2bReceipts = [];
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
                additionalC2bReceipts = getAdditionalC2bReceipts(req.body?.additionalC2bReceipts);
                if (new Set([c2bReceipt, ...additionalC2bReceipts].filter(Boolean)).size
                    !== [c2bReceipt, ...additionalC2bReceipts].filter(Boolean).length){
                    return res.status(400).json({ error: "Each M-Pesa transaction can only be added once." });
                }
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
            let payments = [];
            if (method === "mpesa_manual"){
                const payment = await c2bPaymentStore.findUnredeemedC2bPayment({
                    receipt: c2bReceipt || undefined,
                    phone: phoneNumber || undefined
                });
                if (!payment){
                    const candidate = c2bReceipt
                        ? await c2bPaymentStore.findC2bPaymentByReceipt(c2bReceipt)
                        : await c2bPaymentStore.findLatestC2bPaymentByPhone(phoneNumber);
                    if (candidate?.redeemedAt){
                        return res.status(409).json({ error: "This M-Pesa payment has already been redeemed." });
                    }
                    return res.status(404).json({
                        error: c2bReceipt
                            ? "No Paybill/Till payment was found for that M-Pesa receipt code. Sync Paybill payments and try again."
                            : "No unused Paybill/Till payment was found for this phone. Sync Paybill payments or try the M-Pesa receipt code instead."
                    });
                }
                if (payment.redeemedAt){
                    return res.status(409).json({ error: "This M-Pesa payment has already been redeemed." });
                }
                if (!customerName && payment.payerName){
                    order.customer.name = payment.payerName;
                }
                if (!customerPhone && payment.phone){
                    order.customer.phone = payment.phone;
                }
                payments.push(payment);
                const selectedReceipts = new Set([String(payment.receipt).toUpperCase()]);
                for (const receipt of additionalC2bReceipts){
                    const additionalPayment = await c2bPaymentStore.findUnredeemedC2bPayment({ receipt });
                    if (!additionalPayment){
                        const candidate = await c2bPaymentStore.findC2bPaymentByReceipt(receipt);
                        return res.status(candidate?.redeemedAt ? 409 : 404).json({
                            error: candidate?.redeemedAt
                                ? `M-Pesa payment ${receipt} has already been redeemed.`
                                : `No unused Paybill/Till payment was found for receipt ${receipt}.`
                        });
                    }
                    const normalizedAdditionalReceipt = String(additionalPayment.receipt).toUpperCase();
                    if (selectedReceipts.has(normalizedAdditionalReceipt)){
                        return res.status(400).json({ error: `M-Pesa transaction ${normalizedAdditionalReceipt} was entered more than once.` });
                    }
                    selectedReceipts.add(normalizedAdditionalReceipt);
                    payments.push(additionalPayment);
                }
                const c2bTotalCents = payments.reduce((sum, entry) =>
                    sum + Math.round(Number(entry.amount) * 100), 0);
                if (payments.some((entry) => !Number.isFinite(Number(entry.amount)) || Number(entry.amount) <= 0)){
                    return res.status(409).json({ error: "A recorded M-Pesa payment amount is invalid." });
                }
                const saleTotalCents = Math.round(Number(order.total) * 100);
                const balanceCents = Math.max(0, saleTotalCents - c2bTotalCents);
                const cashRaw = req.body?.balanceCashAmount;
                const mpesaRaw = req.body?.balanceMpesaAmount;
                let cashCents = 0;
                let mpesaCents = 0;
                if (balanceCents > 0 && (cashRaw !== undefined || mpesaRaw !== undefined)){
                    cashCents = Math.round(Number(cashRaw || 0) * 100);
                    mpesaCents = Math.round(Number(mpesaRaw || 0) * 100);
                    if (!Number.isFinite(cashCents) || !Number.isFinite(mpesaCents)
                        || cashCents < 0 || mpesaCents < 0
                        || cashCents + mpesaCents !== balanceCents){
                        return res.status(400).json({
                            error: `Cash and M-Pesa amounts must add up to the remaining balance of ${((balanceCents) / 100).toLocaleString("en-KE")}.`
                        });
                    }
                } else if (balanceCents > 0){
                    return res.status(409).json({
                        error: `M-Pesa transactions cover ${(c2bTotalCents / 100).toLocaleString("en-KE")}. Enter how much of the remaining ${(balanceCents / 100).toLocaleString("en-KE")} to take in cash and by M-Pesa.`,
                        requiresBalancePayment: true,
                        c2bAmount: c2bTotalCents / 100,
                        balanceAmount: balanceCents / 100,
                        paymentReferences: payments.map((entry) => entry.receipt)
                    });
                }
                const c2bAmount = c2bTotalCents / 100;
                const cashAmount = cashCents / 100;
                const mpesaAmount = mpesaCents / 100;
                const changeAmount = Math.max(0, c2bTotalCents - saleTotalCents) / 100;
                order.paymentBreakdown = {
                    c2bAmount,
                    c2bAppliedAmount: Math.min(c2bTotalCents, saleTotalCents) / 100,
                    c2bPayments: payments.map((entry) => ({
                        receipt: entry.receipt,
                        amount: Number(entry.amount),
                        phone: entry.phone || null
                    })),
                    cashAmount,
                    mpesaAmount,
                    changeAmount
                };
                const hasCashBalance = cashAmount > 0;
                const hasMpesaBalance = mpesaAmount > 0;
                order.paymentStatus = hasMpesaBalance ? "pending" : "paid";
                order.paymentConfirmedAt = hasMpesaBalance ? null : new Date().toISOString();
                order.paymentMethod = `M-Pesa C2B${hasCashBalance ? " + Cash" : ""}${hasMpesaBalance ? " + M-Pesa STK Push" : ""}`;
                if (order.paymentMethod === "M-Pesa C2B"){
                    order.paymentMethod = "M-Pesa C2B payment";
                }
                if (hasMpesaBalance){
                    phoneNumber = String(req.body?.paymentPhone || req.body?.customerPhone || "").trim();
                    try{
                        phoneNumber = formatPhoneNumber(phoneNumber);
                    } catch(error){
                        return res.status(400).json({ error: "Enter a valid customer or payer phone number for the remaining M-Pesa amount." });
                    }
                    order.paymentPhone = phoneNumber;
                }
                order.inventoryDeducted = true;
                order.paymentReference = payments.map((entry) => entry.receipt).join(", ");
                if (hasMpesaBalance){
                    order.mpesa = {
                        c2bReceipts: payments.map((entry) => entry.receipt),
                        c2bAmount,
                        receipt: null,
                        phone: phoneNumber,
                        amount: null,
                        source: "split"
                    };
                } else {
                    order.mpesa = {
                        receipt: payments[0].receipt,
                        c2bReceipts: payments.map((entry) => entry.receipt),
                        phone: payments[0].phone,
                        amount: c2bAmount,
                        source: "c2b",
                        completedAt: payments[0].paidAt
                    };
                }
                if (!hasMpesaBalance) order.paymentPhone = payments[0].phone || phoneNumber || "";
            }
            const reserved = await productController.reserveStockForOrder(order.id, items);
            if (reserved.error){
                return res.status(409).json({ error: reserved.error });
            }
            order.items = reserved.itemsForOrder;
            order.subtotal = order.items.reduce((sum, item) => sum + (item.regularLineTotal ?? item.lineTotal), 0);
            order.productDiscount = order.items.reduce((sum, item) => sum + Number(item.productDiscount || 0), 0);
            order.total = order.items.reduce((sum, item) => sum + item.lineTotal, 0);
            const redeemedPayments = [];
            try{
                if (method === "mpesa_manual"){
                    for (const payment of payments){
                        const redeemedPayment = await c2bPaymentStore.redeemPaymentByReceipt(
                            payment.receipt,
                            payment.amount,
                            order.id
                        );
                        if (!redeemedPayment){
                            for (const redeemed of redeemedPayments){
                                await c2bPaymentStore.releasePayment(redeemed.receipt, order.id);
                            }
                            await productController.restoreStockForOrder(order.id, items);
                            return res.status(409).json({
                                error: `M-Pesa payment ${payment.receipt} is no longer available or has already been redeemed.`
                            });
                        }
                        redeemedPayments.push(payment);
                    }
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
                        cashAmount: order.paymentBreakdown.cashAmount,
                        changeAmount: order.paymentBreakdown.changeAmount,
                        paymentReferences: order.paymentBreakdown.c2bPayments.map((entry) => entry.receipt),
                        paymentStatus: "pending",
                        paymentReference: order.paymentReference,
                        customerMessage: response.CustomerMessage || "Complete the M-Pesa prompt for the remaining amount."
                    });
                }
            } catch(error){
                if (redeemedPayments.length){
                    const releaseErrors = [];
                    for (const redeemed of redeemedPayments){
                        try{
                            await c2bPaymentStore.releasePayment(redeemed.receipt, order.id);
                        } catch(releaseError){
                            releaseErrors.push(releaseError);
                        }
                    }
                    if (releaseErrors.length){
                        throw new AggregateError([error, ...releaseErrors], "The sale could not be saved and one or more M-Pesa payments could not be released.");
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
                cashAmount: order.paymentBreakdown?.cashAmount || 0,
                balanceAmount: order.paymentBreakdown?.mpesaAmount || order.paymentBreakdown?.cashAmount || 0,
                changeAmount: order.paymentBreakdown?.changeAmount || 0,
                paymentReferences: order.paymentBreakdown?.c2bPayments?.map((entry) => entry.receipt) || [],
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
    const breakdown = order.paymentBreakdown;
    if (breakdown
        && Number(breakdown.cashAmount || 0) > 0
        && (Number(breakdown.mpesaAmount || 0) > 0 || Number(breakdown.c2bAppliedAmount || breakdown.c2bAmount || 0) > 0)){
        return "Cash + M-Pesa";
    }
    if (method.includes("cash")){
        return "cash";
    }
    if (method.includes("mpesa") || method.includes("m-pesa")){
        return "mpesa";
    }
    return "other";
}

function getPaymentAmounts(order){
    const breakdown = order.paymentBreakdown;
    if (breakdown){
        const c2bAmount = Number(breakdown.c2bAppliedAmount
            ?? Math.min(Number(breakdown.c2bAmount || 0), Number(order.total || 0)));
        const cashAmount = Number(breakdown.cashAmount || 0);
        const mpesaAmount = Number(breakdown.mpesaAmount || 0);
        if (c2bAmount > 0 || cashAmount > 0 || mpesaAmount > 0){
            return {
                cash: cashAmount,
                mpesa: c2bAmount + mpesaAmount,
                other: 0
            };
        }
    }
    const payment = paymentType(order);
    return {
        cash: payment === "cash" ? Number(order.total || 0) : 0,
        mpesa: payment === "mpesa" ? Number(order.total || 0) : 0,
        other: payment === "other" ? Number(order.total || 0) : 0
    };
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
                const paymentAmounts = getPaymentAmounts(order);
                return {
                    id: order.id,
                    paidAt,
                    channel,
                    payment,
                    paymentAmounts,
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
                for (const paymentTypeName of ["cash", "mpesa", "other"]){
                    const amount = sale.paymentAmounts[paymentTypeName];
                    if (amount <= 0) continue;
                    const paymentSummary = channelSummary[paymentTypeName];
                    paymentSummary.transactionCount += 1;
                    paymentSummary.revenue += amount;
                }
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
                paymentAmounts: getPaymentAmounts(order),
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
                for (const paymentTypeName of ["cash", "mpesa", "other"]){
                    const amount = sale.paymentAmounts[paymentTypeName];
                    if (amount <= 0) continue;
                    totals.physical[paymentTypeName].count += 1;
                    totals.physical[paymentTypeName].revenue += amount;
                }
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
