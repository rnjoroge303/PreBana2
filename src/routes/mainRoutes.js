const express = require('express');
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
const { requireMpesaSettingsOwner, requirePermission, requireRole, requireSuperAdmin } = require('../middleware/auth');
const { adminRouter: adminSubRoutes, staffRouter: staffSubRoutes } = require('./subRoutes');
const router = express.Router()

router.get('/admin/login', authController.showAdminLogin);
router.post('/admin/login', authController.loginAdmin);
router.get('/admin/signup', requireRole('admin'), authController.showAdminSignup);
router.post('/admin/signup', requireRole('admin'), authController.signupAdmin);

router.get('/client/login', authController.showClientLogin);
router.post('/client/login', authController.loginClient);
router.get('/client/signup', authController.showClientSignup);
router.post('/client/signup', authController.signupClient);
router.post('/logout', authController.logout);

router.get('/checkout', requireRole('client'), checkoutController.showCheckout);
router.post('/checkout', requireRole('client'), checkoutController.placeOrder);
router.get('/shipping-rates', requireRole('client'), shippingController.listShippingRates);
router.post('/orders/:id/mpesa', requireRole('client'), paymentController.initiateOrderPayment);
router.get('/orders/:id/payment-status', requireRole('client'), paymentController.getOrderPaymentStatus);
router.get('/orders/:id/receipt', requireRole('client'), async (req, res, next) => {
    try {
        const order = await checkoutController.getOrderById(req.params.id);
        if (!order || order.customer?.userId !== req.authUser.id) {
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
router.get('/orders/:id/receipt.pdf', requireRole('client'), async (req, res, next) => {
    try {
        const order = await checkoutController.getOrderById(req.params.id);
        if (!order || order.customer?.userId !== req.authUser.id) {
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
router.post('/orders/:id/mpesa-confirmation', requireRole('client'), async (req, res, next) => {
    try {
        const order = await checkoutController.submitMpesaConfirmation(
            req.params.id,
            req.authUser.id,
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
        return next(error);
    }
});
router.get('/store', productController.showStore);
router.get('/admin', requireRole('admin'), adminController.showDashboard);
router.use('/staff', requireRole('staff'), activityLogger.captureStaffActivity);
router.get('/staff', requireRole('staff'), adminController.showDashboard);
router.post('/staff/orders/:id/payment', requireRole('staff'), requirePermission('customers_view'), async (req, res, next) => {
    try {
        const paymentMethod = String(req.body?.paymentMethod || "Confirmed by staff").trim() || "Confirmed by staff";
        const order = await checkoutController.updateOrderPaymentStatus(req.params.id, 'paid', paymentMethod);
        if (order.paymentStatus !== 'paid'){
            return res.status(409).json({ error: order.paymentResultDescription || 'Inventory could not be confirmed for this paid order.' });
        }
        return res.json({ success: true, order });
    } catch (error) {
        if (error.message === 'Order not found.') return res.status(404).json({ error: 'Order not found.' });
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
    try { return res.json({ success: true, categories: await categoryStore.saveCategories(req.body?.categories) }); }
    catch (error) { return res.status(400).json({ error: error.message }); }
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
router.post('/admin/orders/:id/payment', requireRole('admin'), async (req, res, next) => {
    try {
        const paymentMethod = String(req.body?.paymentMethod || "Confirmed by admin").trim() || "Confirmed by admin";
        const order = await checkoutController.updateOrderPaymentStatus(req.params.id, 'paid', paymentMethod);
        if (order.paymentStatus !== 'paid') {
            return res.status(409).json({
                error: order.paymentResultDescription || 'Inventory could not be confirmed for this paid order.'
            });
        }
        return res.json({ success: true, order });
    } catch (error) {
        if (error.message === 'Order not found.') {
            return res.status(404).json({ error: 'Order not found.' });
        }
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