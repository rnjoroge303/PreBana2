const express = require('express');
const multer = require('multer');
const crypto = require('node:crypto');
const adminController = require('../controllers/adminController');
const checkoutController = require('../controllers/checkoutController');
const receiptController = require('../controllers/receiptController');
const paymentController = require('../controllers/paymentController');
const productController = require('../controllers/productController');
const posController = require('../controllers/posController');
const orderStore = require('../models/orderStore');
const authController = require('../controllers/authController');
const shippingController = require('../controllers/shippingController');
const activityLogController = require('../controllers/activityLogController');
const activityLogStore = require('../models/activityLogStore');
const activityLogger = require('../middleware/activityLogger');
const mpesaConfigController = require('../controllers/mpesaConfigController');
const categoryStore = require('../models/categoryStore');
const commerceStore = require('../models/commerceStore');
const { requireMpesaSettingsOwner, requirePermission, requireRole, requireSuperAdmin, verifyRequestUser } = require('../middleware/auth');
const { adminRouter: adminSubRoutes, staffRouter: staffSubRoutes } = require('./subRoutes');
const router = express.Router()

function attachOptionalClient(req, res, next){
    req.authUser = verifyRequestUser(req, "client") || null;
    res.locals.authUser = req.authUser;
    return next();
}

router.get('/admin/login', authController.showAdminLogin);
router.post('/admin/login', authController.loginAdmin);
router.get('/admin/signup', requireRole('admin'), authController.showAdminSignup);
router.post('/admin/signup', requireRole('admin'), authController.signupAdmin);

router.get('/client/login', authController.showClientLogin);
router.post('/client/login', authController.loginClient);
router.get('/client/signup', authController.showClientSignup);
router.post('/client/signup', authController.signupClient);
router.post('/logout', authController.logout);

router.get('/checkout', attachOptionalClient, checkoutController.showCheckout);
router.post('/checkout', attachOptionalClient, checkoutController.placeOrder);
router.get('/shipping-rates', attachOptionalClient, shippingController.listShippingRates);
router.post('/orders/:id/mpesa', attachOptionalClient, paymentController.initiateOrderPayment);
router.get('/orders/:id/payment-status', attachOptionalClient, paymentController.getOrderPaymentStatus);
router.get('/orders/:id/receipt', attachOptionalClient, async (req, res, next) => {
    try {
        const order = await checkoutController.getOrderById(req.params.id);
        if (!order || (req.authUser && order.customer?.userId !== req.authUser.id) || (!req.authUser && order.customer?.userId)) {
            return res.status(404).send('Order not found.');
        }
        if (order.paymentStatus !== 'paid') {
            return res.status(409).send('A receipt is available after payment is confirmed.');
        }
        return res.type('html').send(receiptController.buildThermalReceiptHtml(order));
    } catch (error) {
        return next(error);
    }
});
router.get('/orders/:id/receipt.pdf', attachOptionalClient, async (req, res, next) => {
    try {
        const order = await checkoutController.getOrderById(req.params.id);
        if (!order || (req.authUser && order.customer?.userId !== req.authUser.id) || (!req.authUser && order.customer?.userId)) {
            return res.status(404).send('Order not found.');
        }
        if (order.paymentStatus !== 'paid') {
            return res.status(409).send('A receipt is available after payment is confirmed.');
        }
        const pdf = await receiptController.buildThermalReceiptPdf(order);
        const safeOrderId = String(order.id).replace(/[^a-zA-Z0-9_-]/g, '');
        return res
            .type('application/pdf')
            .attachment(`PreBana-receipt-${safeOrderId}.pdf`)
            .send(pdf);
    } catch (error) {
        return next(error);
    }
});
router.get('/orders', requireRole('client'), async (req, res, next) => {
    try {
        res.set('Cache-Control', 'no-store');
        return res.render('orders', {
            orders: await checkoutController.listCustomerOrders(req.authUser.id)
        });
    } catch (error) {
        return next(error);
    }
});
router.get('/orders/data', requireRole('client'), async (req, res, next) => {
    try {
        res.set('Cache-Control', 'no-store');
        return res.json({ orders: await checkoutController.listCustomerOrders(req.authUser.id) });
    } catch (error) {
        return next(error);
    }
});
router.delete('/orders/:id', requireRole('client'), async (req, res, next) => {
    try {
        const order = await checkoutController.deleteCustomerOrder(req.params.id, req.authUser.id);
        return res.json({ success: true, orderId: order.id });
    } catch (error) {
        if (error.message === 'Order not found or cannot be deleted.') {
            return res.status(404).json({ error: 'Order not found or it can no longer be deleted.' });
        }
        return next(error);
    }
});
router.delete('/orders/:id/guest', attachOptionalClient, async (req, res, next) => {
    try {
        if (req.authUser) {
            return res.status(403).json({ error: "Sign in to manage this order." });
        }
        const order = await checkoutController.cancelGuestOrder(req.params.id, req.body?.checkoutKey);
        return res.json({ success: true, orderId: order.id });
    } catch (error) {
        if (error.message === "Order not found or cannot be deleted.") {
            return res.status(404).json({ error: "Order not found or it can no longer be cancelled." });
        }
        if (error.message === "Order not found or cannot be cancelled.") {
            return res.status(404).json({ error: error.message });
        }
        return next(error);
    }
});
const paymentProofUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 3 * 1024 * 1024, files: 1 },
    fileFilter: (req, file, callback) => ["image/jpeg", "image/png", "image/webp"].includes(file.mimetype)
        ? callback(null, true)
        : callback(new Error("Payment proof must be a JPEG, PNG, or WebP image."))
});
router.post('/orders/:id/payment-proof', attachOptionalClient, paymentProofUpload.single("proof"), async (req, res, next) => {
    try {
        if (!req.file) return res.status(400).json({ error: "Choose a payment proof image." });
        const order = await checkoutController.getOrderById(req.params.id);
        if (!order || (req.authUser && order.customer?.userId !== req.authUser.id) || (!req.authUser && order.customer?.userId)) return res.status(404).json({ error: "Order not found." });
        const proof = {
            id: crypto.randomUUID(),
            name: req.file.originalname.slice(0, 150),
            mimeType: req.file.mimetype,
            dataUrl: `data:${req.file.mimetype};base64,${req.file.buffer.toString("base64")}`,
            uploadedAt: new Date().toISOString()
        };
        const updated = await orderStore.updateOrder(order.id, (entry) => {
            entry.paymentProof = proof;
            entry.paymentProofSubmittedAt = proof.uploadedAt;
            return entry;
        });
        if (!updated) return res.status(404).json({ error: "Order not found." });
        return res.json({ success: true, paymentProof: { id: proof.id, name: proof.name, uploadedAt: proof.uploadedAt } });
    } catch (error) {
        if (error instanceof multer.MulterError) return res.status(400).json({ error: error.code === "LIMIT_FILE_SIZE" ? "Payment proof must be 3 MB or smaller." : error.message });
        return res.status(error.message?.includes("JPEG") ? 400 : 500).json({ error: error.message || "Payment proof could not be uploaded." });
    }
});
router.post('/orders/:id/mpesa-confirmation', attachOptionalClient, async (req, res, next) => {
    try {
        const order = await checkoutController.submitMpesaConfirmation(
            req.params.id,
            req.authUser?.id || null,
            req.body?.paymentReference
        );
        return res.json({ success: true, order });
    } catch (error) {
        if (error.message === 'Order not found.') {
            return res.status(404).json({ error: 'Order not found.' });
        }
        if (
            error.message === 'This order is already marked as paid.'
            || error.message.startsWith('Enter a valid M-Pesa')
        ) {
            return res.status(400).json({ error: error.message });
        }
        if (error.message === 'This M-Pesa transaction code has already been redeemed.') {
            return res.status(409).json({ error: error.message });
        }
        return next(error);
    }
});
router.get('/store', productController.showStore);
router.get('/about', (req, res) => res.render('storePage', {
    pageTitle: 'About PreBana',
    pageEyebrow: 'OUR STORY',
    pageHeading: 'Thoughtful beauty for everyday life',
    pageContent: 'PreBana Cosmetics is a simple, customer-friendly shop for everyday beauty essentials, skincare favorites, and the little rituals that make you feel cared for.'
}));
router.get('/faq', (req, res) => res.render('storePage', {
    pageTitle: 'Frequently asked questions',
    pageEyebrow: 'FAQ',
    pageHeading: 'How can we help?',
    pageContent: 'Delivery, payment, order confirmation, and product questions are answered here.'
}));
router.get('/contact', (req, res) => res.render('storePage', {
    pageTitle: 'Contact and support',
    pageEyebrow: 'SUPPORT',
    pageHeading: 'Talk to PreBana',
    pageContent: 'For orders, deliveries, and payment support, contact the store through the details displayed at the shop.'
}));
router.post('/promo/validate', attachOptionalClient, async (req, res, next) => {
    try {
        const subtotal = Number(req.body?.subtotal);
        if (!Number.isFinite(subtotal) || subtotal <= 0) return res.status(400).json({ error: 'Enter a valid order amount.' });
        const result = await commerceStore.validatePromotion(req.body?.code, subtotal);
        if (!result.valid) return res.status(400).json({ error: result.message });
        return res.json({ success: true, ...result });
    } catch (error) { return next(error); }
});
router.get('/addresses', requireRole('client'), async (req, res, next) => {
    try { return res.json({ addresses: await commerceStore.listAddresses(req.authUser.id) }); }
    catch (error) { return next(error); }
});
router.post('/addresses', requireRole('client'), async (req, res, next) => {
    try { return res.status(201).json({ addresses: await commerceStore.saveAddress(req.authUser.id, req.body) }); }
    catch (error) { return res.status(400).json({ error: error.message }); }
});
router.put('/addresses/:id', requireRole('client'), async (req, res, next) => {
    try { return res.json({ addresses: await commerceStore.saveAddress(req.authUser.id, { ...req.body, id: req.params.id }) }); }
    catch (error) { return res.status(400).json({ error: error.message }); }
});
router.delete('/addresses/:id', requireRole('client'), async (req, res, next) => {
    try { return res.json({ addresses: await commerceStore.deleteAddress(req.authUser.id, req.params.id) }); }
    catch (error) { return next(error); }
});
router.get('/products/:id/reviews', async (req, res, next) => {
    try { return res.json({ reviews: await commerceStore.listReviews(req.params.id) }); }
    catch (error) { return next(error); }
});
router.post('/products/:id/reviews', requireRole('client'), async (req, res, next) => {
    try {
        const review = await commerceStore.addReview({
            ...req.body,
            productId: req.params.id,
            authorId: req.authUser.id,
            authorName: req.authUser.email
        });
        return res.status(201).json({ success: true, review });
    } catch (error) { return res.status(400).json({ error: error.message }); }
});
router.get('/admin', requireRole('admin'), adminController.showDashboard);
router.use('/staff', requireRole('staff'), activityLogger.captureStaffActivity);
router.get('/staff', requireRole('staff'), adminController.showDashboard);
router.get('/staff/orders/:id/payment-proof', requireRole('staff'), requirePermission('customers_view'), async (req, res, next) => {
    try {
        const order = await checkoutController.getOrderById(req.params.id);
        if (!order?.paymentProof?.dataUrl) return res.status(404).send("Payment proof not found.");
        return res.type("html").send(`<html><body style="margin:0;background:#111;display:grid;place-items:center;min-height:100vh"><img src="${order.paymentProof.dataUrl}" style="max-width:100%;max-height:100vh" alt="Payment proof"></body></html>`);
    } catch (error) { return next(error); }
});
router.post('/staff/orders/:id/payment', requireRole('staff'), requirePermission('customers_view'), async (req, res, next) => {
    try {
        const paymentMethod = String(req.body?.paymentMethod || "Confirmed by staff").trim() || "Confirmed by staff";
        const order = await checkoutController.updateOrderPaymentStatus(req.params.id, 'paid', paymentMethod);
        if (order.paymentStatus !== 'paid'){
            return res.status(409).json({ error: order.paymentResultDescription || 'Inventory could not be confirmed for this paid order.' });
        }
        await activityLogStore.recordActivity({
            actorId: req.authUser.id,
            actorEmail: req.authUser.email,
            action: "action",
            method: "POST",
            path: `/pre/staff/orders/${req.params.id}/payment`,
            statusCode: 200,
            summary: `Confirmed payment for order ${order.id}`,
            detail: `Payment method: ${paymentMethod}.`
        }).catch(() => {});
        return res.json({ success: true, order });
    } catch (error) {
        if (error.message === 'Order not found.') return res.status(404).json({ error: 'Order not found.' });
        if (error.message === 'This M-Pesa transaction code has already been redeemed.') {
            return res.status(409).json({ error: error.message });
        }
        return next(error);
    }
});
router.post('/staff/orders/:id/payment-not-found', requireRole('staff'), requirePermission('customers_view'), async (req, res, next) => {
    try {
        const order = await checkoutController.markOrderPaymentNotFound(req.params.id, req.authUser);
        await activityLogStore.recordActivity({
            actorId: req.authUser.id,
            actorEmail: req.authUser.email,
            action: "action",
            method: "POST",
            path: `/pre/staff/orders/${req.params.id}/payment-not-found`,
            statusCode: 200,
            summary: `Could not find payment for order ${order.id}`,
            detail: `Submitted M-Pesa code ${order.paymentReference} was not found.`
        }).catch((error) => {
            console.error("[Payment verification] Could not record staff activity.", {
                errorName: error instanceof Error ? error.name : "UnknownError"
            });
        });
        return res.json({ success: true, order });
    } catch (error) {
        if (error.message === 'Order not found.') return res.status(404).json({ error: error.message });
        if (error.message.includes('no submitted M-Pesa code')) return res.status(409).json({ error: error.message });
        return next(error);
    }
});

function registerPosRoutes(routePrefix, role) {
    const workspaceBase = `/pre${routePrefix}`;
    const access = [
        requireRole(role),
        (req, res, next) => {
            req.workspaceBase = workspaceBase;
            return next();
        },
        requirePermission('pos')
    ];

    router.post(`${routePrefix}/pos/sales`, ...access, posController.createSale);
    router.post(`${routePrefix}/payments/redeem`, ...access, posController.redeemMpesaPayment);
    router.get(`${routePrefix}/payments/received`, ...access, posController.listReceivedC2bPayments);
    router.post(`${routePrefix}/payments/pull-sync`, ...access, async (req, res, next) => {
        try {
            const { syncPullTransactions } = require("../services/mpesaC2bPull");
            return res.json({ success: true, ...await syncPullTransactions() });
        } catch (error) {
            if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
            return next(error);
        }
    });
    router.get(`${routePrefix}/pos/sales/:id/status`, ...access, posController.getSalePaymentStatus);
    router.get(`${routePrefix}/pos/sales/:id/receipt`, ...access, async (req, res, next) => {
        try {
            const order = await checkoutController.getOrderById(req.params.id);
            if (!order || order.salesChannel !== 'physical') {
                return res.status(404).send('Sale not found.');
            }
            if (order.paymentStatus !== 'paid') {
                return res.status(409).send('A receipt is available after payment is confirmed.');
            }
            return res.type('html').send(receiptController.buildThermalReceiptHtml(order, {
                receiptTitle: 'Point of sale receipt',
                pdfUrl: `${workspaceBase}/pos/sales/${encodeURIComponent(order.id)}/receipt.pdf`,
                backUrl: `${workspaceBase}#pos`,
                backLabel: 'Back to point of sale'
            }));
        } catch (error) {
            return next(error);
        }
    });
    router.get(`${routePrefix}/pos/sales/:id/receipt.pdf`, ...access, async (req, res, next) => {
        try {
            const order = await checkoutController.getOrderById(req.params.id);
            if (!order || order.salesChannel !== 'physical') {
                return res.status(404).send('Sale not found.');
            }
            if (order.paymentStatus !== 'paid') {
                return res.status(409).send('A receipt is available after payment is confirmed.');
            }
            const pdf = await receiptController.buildThermalReceiptPdf(order, {
                receiptTitle: 'POINT OF SALE RECEIPT'
            });
            const safeOrderId = String(order.id).replace(/[^a-zA-Z0-9_-]/g, '');
            return res
                .type('application/pdf')
                .attachment(`PreBana-pos-receipt-${safeOrderId}.pdf`)
                .send(pdf);
        } catch (error) {
            return next(error);
        }
    });
}

function registerOrderProcessingRoutes(routePrefix, role){
    const base = routePrefix;
    const publicBase = `/pre${routePrefix}`;
    const permission = role === 'staff'
        ? [requirePermission('customers_view')]
        : [];
    router.post(`${base}/orders/:id/received`, requireRole(role), ...permission, async (req, res, next) => {
        try{
            const order = await checkoutController.markOrderReceived(req.params.id, req.authUser);
            if (role === 'staff'){
                await activityLogStore.recordActivity({
                    actorId: req.authUser.id,
                    actorEmail: req.authUser.email,
                    action: "action",
                    method: "POST",
                    path: `${publicBase}/orders/${req.params.id}/received`,
                    statusCode: 200,
                    summary: `Marked order ${order.id} as received`,
                    detail: `Order ${order.id} was marked received for customer ${String(order.customer?.name || "Customer").slice(0, 100)}.`
                }).catch(() => {});
            }
            return res.json({ success: true, order });
        } catch(error){
            if (error.message === 'Order not found.') return res.status(404).json({ error: error.message });
            return next(error);
        }
    });

    router.post(`${base}/orders/:id/status`, requireRole(role), ...permission, async (req, res, next) => {
        try {
            const order = await checkoutController.updateOrderStatus(req.params.id, req.body?.status, req.authUser);
            if (role === "staff"){
                await activityLogStore.recordActivity({
                    actorId: req.authUser.id,
                    actorEmail: req.authUser.email,
                    action: "action",
                    method: "POST",
                    path: `${publicBase}/orders/${req.params.id}/status`,
                    statusCode: 200,
                    summary: `Changed order ${order.id} to ${order.status}`,
                    detail: `Order fulfillment status changed to ${order.status}.`
                }).catch(() => {});
            }
            return res.json({ success: true, order });
        } catch (error){
            if (error.message === "Order not found." || error.message === "Choose a valid order status.") {
                return res.status(error.message === "Order not found." ? 404 : 400).json({ error: error.message });
            }
            return next(error);
        }
    });

    const printPermission = role === 'staff'
        ? [requirePermission('print_orders')]
        : [];
    router.get(`${base}/orders/:id/receipt`, requireRole(role), ...permission, ...printPermission, async (req, res, next) => {
        try{
            const order = await checkoutController.getOrderById(req.params.id);
            if (!order) return res.status(404).send('Order not found.');
            return res.type('html').send(receiptController.buildThermalReceiptHtml(order, {
                pdfUrl: `${base}/orders/${encodeURIComponent(order.id)}/receipt.pdf`,
                backUrl: `${base}#customers`,
                backLabel: 'Back to customers',
                receiptTitle: 'Parcel receipt'
            }));
        } catch(error){ return next(error); }
    });
    router.get(`${base}/orders/:id/receipt.pdf`, requireRole(role), ...permission, ...printPermission, async (req, res, next) => {
        try{
            const order = await checkoutController.getOrderById(req.params.id);
            if (!order) return res.status(404).send('Order not found.');
            const pdf = await receiptController.buildThermalReceiptPdf(order, { receiptTitle: 'PARCEL RECEIPT' });
            const safeOrderId = String(order.id).replace(/[^a-zA-Z0-9_-]/g, '');
            return res.type('application/pdf').attachment(`PreBana-receipt-${safeOrderId}.pdf`).send(pdf);
        } catch(error){ return next(error); }
    });
    router.get(`${base}/orders/:id/shipping-label`, requireRole(role), ...permission, ...printPermission, async (req, res, next) => {
        try{
            const order = await checkoutController.getOrderById(req.params.id);
            if (!order) return res.status(404).send('Order not found.');
            return res.type('html').send(checkoutController.buildShippingLabelHtml(order));
        } catch(error){ return next(error); }
    });
}

function registerDailyReportRoutes(routePrefix, role) {
    router.get(`${routePrefix}/reports/daily`, requireRole(role), requirePermission('reports'), posController.getDailySalesReport);
    router.get(`${routePrefix}/reports/daily/pdf`, requireRole(role), requirePermission('reports'), posController.downloadDailySalesReportPdf);
}

function registerOrderAwarenessRoutes(routePrefix, role) {
    const permission = role === 'staff' ? [requirePermission('customers_view')] : [];
    router.get(`${routePrefix}/orders/unseen-count`, requireRole(role), ...permission, async (req, res, next) => {
        try {
            res.set('Cache-Control', 'no-store');
            return res.json({ count: await orderStore.countUnseenOnlineOrders(role) });
        } catch (error) {
            return next(error);
        }
    });
    router.post(`${routePrefix}/orders/mark-seen`, requireRole(role), ...permission, async (req, res, next) => {
        try {
            return res.json({ marked: await orderStore.markOnlineOrdersSeen(role) });
        } catch (error) {
            return next(error);
        }
    });
}

registerPosRoutes('/admin', 'admin');
registerPosRoutes('/staff', 'staff');
registerOrderProcessingRoutes('/admin', 'admin');
registerOrderProcessingRoutes('/staff', 'staff');
registerDailyReportRoutes('/admin', 'admin');
registerDailyReportRoutes('/staff', 'staff');
registerOrderAwarenessRoutes('/admin', 'admin');
registerOrderAwarenessRoutes('/staff', 'staff');
router.get('/admin/staff', requireRole('admin'), async (req, res, next) => {
    try {
        return res.json({ staff: await authController.listStaffUsers() });
    } catch (error) {
        return next(error);
    }
});
router.post('/admin/staff', requireRole('admin'), authController.createStaffAccount);
router.put('/admin/staff/:id/permissions', requireRole('admin'), authController.updateStaffPermissions);
router.delete('/admin/staff/:id', requireRole('admin'), authController.deleteStaffAccount);
router.put('/admin/owner-account', requireRole('admin'), requireSuperAdmin, authController.updateOwnerAdminProfile);
router.get('/admin/shipping', requireRole('admin'), shippingController.listShippingRates);
router.put('/admin/shipping', requireRole('admin'), shippingController.updateShippingRates);
router.get('/admin/activity-logs', requireRole('admin'), activityLogController.listActivity);
router.get('/admin/mpesa-settings', requireRole('admin'), requireMpesaSettingsOwner, mpesaConfigController.getSettings);
router.put('/admin/mpesa-settings', requireRole('admin'), requireMpesaSettingsOwner, mpesaConfigController.updateSettings);
router.get('/admin/categories', requireRole('admin'), async (req, res, next) => {
    try { res.set('Cache-Control', 'no-store'); return res.json({ categories: await categoryStore.readCategories() }); }
    catch (error) { return next(error); }
});
router.put('/admin/categories', requireRole('admin'), async (req, res, next) => {
    try {
        const categories = await categoryStore.saveCategories(req.body?.categories);
        await activityLogStore.recordActivity({
            actorId: req.authUser.id,
            actorEmail: req.authUser.email,
            action: "action",
            method: "PUT",
            path: "/pre/admin/categories",
            statusCode: 200,
            summary: "Updated product categories",
            detail: `${categories.length} categories are configured.`
        }).catch(() => {});
        return res.json({ success: true, categories });
    }
    catch (error) { return res.status(400).json({ error: error.message }); }
});
router.get('/staff/categories', requireRole('staff'), requirePermission('categories_manage'), async (req, res, next) => {
    try { res.set('Cache-Control', 'no-store'); return res.json({ categories: await categoryStore.readCategories() }); }
    catch (error) { return next(error); }
});
router.put('/staff/categories', requireRole('staff'), requirePermission('categories_manage'), async (req, res, next) => {
    try {
        const categories = await categoryStore.saveCategories(req.body?.categories);
        await activityLogStore.recordActivity({
            actorId: req.authUser.id,
            actorEmail: req.authUser.email,
            action: "action",
            method: "PUT",
            path: "/pre/staff/categories",
            statusCode: 200,
            summary: "Updated product categories",
            detail: `${categories.length} categories are configured.`
        }).catch(() => {});
        return res.json({ success: true, categories });
    } catch (error) { return res.status(400).json({ error: error.message }); }
});
router.get('/admin/promotions', requireRole('admin'), async (req, res, next) => {
    try { return res.json({ promotions: await commerceStore.listPromotions() }); }
    catch (error) { return next(error); }
});
router.put('/admin/promotions', requireRole('admin'), async (req, res, next) => {
    try { return res.json({ success: true, promotions: await commerceStore.savePromotions(req.body?.promotions) }); }
    catch (error) { return next(error); }
});
router.post('/admin/mpesa-settings/c2b-registration', requireRole('admin'), requireMpesaSettingsOwner, mpesaConfigController.registerC2B);
router.post('/admin/mpesa-settings/c2b-pull-registration', requireRole('admin'), requireMpesaSettingsOwner, mpesaConfigController.registerPull);
router.get('/admin/orders/payment-status', requireRole('admin'), async (req, res, next) => {
    try {
        res.set('Cache-Control', 'no-store');
        const orders = await checkoutController.readOrders();
        return res.json({
            orders: orders.map((order) => ({
                id: order.id,
                paymentStatus: order.paymentStatus || 'pending',
                paymentReference: order.mpesa?.receipt || order.paymentReference || null,
                paymentResultDescription: order.paymentResultDescription || null
            }))
        });
    } catch (error) {
        return next(error);
    }
});
router.get('/admin/orders/:id/receipt', requireRole('admin'), async (req, res, next) => {
    try {
        const order = await checkoutController.getOrderById(req.params.id);
        if (!order) {
            return res.status(404).send('Order not found.');
        }
        return res.type('html').send(receiptController.buildThermalReceiptHtml(order, {
            pdfUrl: `/pre/admin/orders/${encodeURIComponent(order.id)}/receipt.pdf`,
            backUrl: '/pre/admin#accounts',
            backLabel: 'Back to customers',
            customerUrl: '/pre/store',
            receiptTitle: 'Parcel receipt'
        }));
    } catch (error) {
        return next(error);
    }
});
router.get('/admin/orders/:id/receipt.pdf', requireRole('admin'), async (req, res, next) => {
    try {
        const order = await checkoutController.getOrderById(req.params.id);
        if (!order) {
            return res.status(404).send('Order not found.');
        }
        const pdf = await receiptController.buildThermalReceiptPdf(order, {
            receiptTitle: 'PARCEL RECEIPT'
        });
        const safeOrderId = String(order.id).replace(/[^a-zA-Z0-9_-]/g, '');
        return res
            .type('application/pdf')
            .attachment(`PreBana-receipt-${safeOrderId}.pdf`)
            .send(pdf);
    } catch (error) {
        return next(error);
    }
});
router.get('/admin/orders/:id/shipping-label', requireRole('admin'), async (req, res, next) => {
    try {
        const order = await checkoutController.getOrderById(req.params.id);
        if (!order) {
            return res.status(404).send('Order not found.');
        }
        return res.type('html').send(checkoutController.buildShippingLabelHtml(order));
    } catch (error) {
        return next(error);
    }
});
router.get('/admin/orders/:id/payment-proof', requireRole('admin'), async (req, res, next) => {
    try {
        const order = await checkoutController.getOrderById(req.params.id);
        if (!order?.paymentProof?.dataUrl) return res.status(404).send("Payment proof not found.");
        return res.type("html").send(`<html><body style="margin:0;background:#111;display:grid;place-items:center;min-height:100vh"><img src="${order.paymentProof.dataUrl}" style="max-width:100%;max-height:100vh" alt="Payment proof"></body></html>`);
    } catch (error) { return next(error); }
});
router.post('/admin/orders/:id/payment', requireRole('admin'), async (req, res, next) => {
    try {
        const paymentMethod = String(req.body?.paymentMethod || "Confirmed by admin").trim() || "Confirmed by admin";
        const order = await checkoutController.updateOrderPaymentStatus(req.params.id, 'paid', paymentMethod);
        if (order.paymentStatus !== 'paid') {
            return res.status(409).json({
                error: order.paymentResultDescription || 'Inventory could not be confirmed for this paid order.'
            });
        }
        await activityLogStore.recordActivity({
            actorId: req.authUser.id,
            actorEmail: req.authUser.email,
            action: "action",
            method: "POST",
            path: `/pre/admin/orders/${req.params.id}/payment`,
            statusCode: 200,
            summary: `Confirmed payment for order ${order.id}`,
            detail: `Payment method: ${paymentMethod}.`
        }).catch(() => {});
        return res.json({ success: true, order });
    } catch (error) {
        if (error.message === 'Order not found.') {
            return res.status(404).json({ error: 'Order not found.' });
        }
        if (error.message === 'This M-Pesa transaction code has already been redeemed.') {
            return res.status(409).json({ error: error.message });
        }
        return next(error);
    }
});
router.post('/admin/orders/:id/payment-not-found', requireRole('admin'), async (req, res, next) => {
    try {
        const order = await checkoutController.markOrderPaymentNotFound(req.params.id, req.authUser);
        await activityLogStore.recordActivity({
            actorId: req.authUser.id,
            actorEmail: req.authUser.email,
            action: "action",
            method: "POST",
            path: `/pre/admin/orders/${req.params.id}/payment-not-found`,
            statusCode: 200,
            summary: `Could not find payment for order ${order.id}`,
            detail: `Submitted M-Pesa code ${order.paymentReference} was not found.`
        }).catch((error) => {
            console.error("[Payment verification] Could not record admin activity.", {
                errorName: error instanceof Error ? error.name : "UnknownError"
            });
        });
        return res.json({ success: true, order });
    } catch (error) {
        if (error.message === 'Order not found.') return res.status(404).json({ error: error.message });
        if (error.message.includes('no submitted M-Pesa code')) return res.status(409).json({ error: error.message });
        return next(error);
    }
});
router.delete('/admin/orders/:id', requireRole('admin'), async (req, res, next) => {
    try {
        const order = await checkoutController.deleteOrder(req.params.id);
        return res.json({ success: true, orderId: order.id });
    } catch (error) {
        if (error.message === 'Order not found.') {
            return res.status(404).json({ error: 'Order not found.' });
        }
        return next(error);
    }
});
router.use('/admin', requireRole('admin'), adminSubRoutes);
router.use('/staff', requireRole('staff'), staffSubRoutes);
router.use('/admin', requireRole('admin'), (req, res) => res.status(404).render('404.ejs', {
    fallbackUrl: '/pre/admin',
    fallbackLabel: 'Back to admin dashboard'
}));
router.use('/staff', requireRole('staff'), (req, res) => res.status(404).render('404.ejs', {
    fallbackUrl: '/pre/staff',
    fallbackLabel: 'Back to staff dashboard'
}));


module.exports = router;