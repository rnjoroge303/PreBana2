const checkoutController = require("./checkoutController");
const productController = require("./productController");
const authController = require("./authController");
const shippingStore = require("../models/shippingStore");
const categoryStore = require("../models/categoryStore");
const commerceStore = require("../models/commerceStore");
const { STAFF_PERMISSION_OPTIONS } = require("../services/staffPermissions");
const { isMpesaSettingsOwner, isSuperAdmin } = require("../middleware/auth");

function isValidDateKey(value){
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))){
        return false;
    }
    const [year, month, day] = String(value).split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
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
    const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
    return `${values.year}-${values.month}-${values.day}`;
}

function resolveReportRange(query){
    const today = dateKeyInNairobi(new Date()) || new Date().toISOString().slice(0, 10);
    const [year, month, day] = today.split("-").map(Number);
    const todayDate = new Date(Date.UTC(year, month - 1, day));
    const addDays = (date, days) => new Date(date.getTime() + days * 24 * 60 * 60 * 1000);
    const key = (date) => date.toISOString().slice(0, 10);
    const range = String(query.range || "1month");

    if (range === "1day"){
        return { range, start: today, end: today, label: "1 day", previousStart: key(addDays(todayDate, -1)), previousEnd: key(addDays(todayDate, -1)) };
    }
    if (range === "1week"){
        return { range, start: key(addDays(todayDate, -6)), end: today, label: "1 week", previousStart: key(addDays(todayDate, -13)), previousEnd: key(addDays(todayDate, -7)) };
    }
    if (range === "custom"){
        const start = String(query.startDate || "");
        const end = String(query.endDate || "");
        if (isValidDateKey(start) && isValidDateKey(end) && start <= end){
            const startDate = new Date(`${start}T00:00:00.000Z`);
            const duration = Math.round((new Date(`${end}T00:00:00.000Z`).getTime() - startDate.getTime()) / 86400000) + 1;
            const previousEnd = addDays(startDate, -1);
            const previousStart = addDays(previousEnd, -(duration - 1));
            return { range, start, end, label: `${start} to ${end}`, previousStart: key(previousStart), previousEnd: key(previousEnd) };
        }
    }
    return { range: "1month", start: key(addDays(todayDate, -29)), end: today, label: "1 month", previousStart: key(addDays(todayDate, -59)), previousEnd: key(addDays(todayDate, -30)) };
}

async function showDashboard(req, res, next) {
    try {
        if (req.authUser.role === "staff"){
            const permissions = await authController.getStaffPermissions(req.authUser.id);
            const [products, customers, onlineOrders, categories] = await Promise.all([
                permissions.includes("pos") || permissions.includes("products_view")
                    ? productController.readProducts()
                    : [],
                permissions.includes("customers_view")
                    ? checkoutController.listCustomers()
                    : [],
                permissions.includes("customers_view")
                    ? checkoutController.readOrders().then((orders) => orders.filter((order) => order.salesChannel !== "physical"))
                    : [],
                categoryStore.readCategories()
            ]);
            return res.render("admin/staffDashboard", {
                operator: { ...req.authUser, permissions },
                products,
                customers,
                onlineOrders,
                categories,
                workspaceBase: "/pre/staff",
                staffPermissionOptions: STAFF_PERMISSION_OPTIONS
            });
        }
        const [products, customers, orders, shippingRates, categories, promotions] = await Promise.all([
            productController.readProducts(),
            checkoutController.listCustomers(),
            checkoutController.readOrders(),
            shippingStore.readRates(),
            categoryStore.readCategories(),
            commerceStore.listPromotions()
        ]);
        const [staff, admins, ownerAdmin] = await Promise.all([
            authController.listStaffUsers(),
            authController.listAdminUsers(),
            authController.getOwnerAdminProfile()
        ]);
        const now = new Date();
        const reportRange = resolveReportRange(req.query);
        const inReportRange = (order) => {
            const key = dateKeyInNairobi(order.paymentConfirmedAt || order.createdAt);
            return key >= reportRange.start && key <= reportRange.end;
        };
        const paidOrders = orders.filter((order) => order.paymentStatus === "paid");
        const paidDate = (order) => new Date(order.paymentConfirmedAt || order.createdAt);
        const currentPaidOrders = paidOrders.filter(inReportRange);
        const previousPaidOrders = paidOrders.filter((order) => {
            const key = dateKeyInNairobi(order.paymentConfirmedAt || order.createdAt);
            return key >= reportRange.previousStart && key <= reportRange.previousEnd;
        });
        const currentRevenue = currentPaidOrders.reduce((total, order) => total + Number(order.total || 0), 0);
        const previousRevenue = previousPaidOrders.reduce((total, order) => total + Number(order.total || 0), 0);
        const currentPlacedOrders = orders.filter((order) => {
            const key = dateKeyInNairobi(order.createdAt);
            return key >= reportRange.start && key <= reportRange.end;
        });
        const paidCurrentPlacedOrders = currentPlacedOrders.filter((order) => order.paymentStatus === "paid").length;
        const productCategories = new Map(products.map((product) => [product.id, product.category]));
        const categoryRevenue = new Map();
        currentPaidOrders.forEach((order) => {
            (Array.isArray(order.items) ? order.items : []).forEach((item) => {
                const category = productCategories.get(item.productId) || "other";
                categoryRevenue.set(category, (categoryRevenue.get(category) || 0) + Number(item.lineTotal || 0));
            });
        });
        const categoryNames = {
            featured: "Featured",
            hair: "Hair care",
            face: "Face care",
            body: "Body care",
            baby: "Baby care",
            nails: "Nails",
            mens: "Men's care",
            other: "Other"
        };
        const categoryRows = [...categoryRevenue]
            .map(([category, revenue]) => ({
                name: categoryNames[category] || categoryNames.other,
                revenue,
                share: currentRevenue > 0 ? Math.round(revenue / currentRevenue * 100) : 0
            }))
            .sort((left, right) => right.revenue - left.revenue)
            .slice(0, 5);
        const weeklyRevenue = Array.from({ length: 5 }, (_, index) => {
            const start = new Date(now.getTime() - (4 - index) * 7 * 24 * 60 * 60 * 1000);
            start.setHours(0, 0, 0, 0);
            const end = new Date(start.getTime() + 7 * 24 * 60 * 60 * 1000);
            const revenue = paidOrders
                .filter((order) => paidDate(order) >= start && paidDate(order) < end)
                .reduce((total, order) => total + Number(order.total || 0), 0);
            return { label: start.toLocaleDateString("en-KE", { day: "numeric", month: "short" }), revenue };
        });
        const maximumWeeklyRevenue = Math.max(1, ...weeklyRevenue.map((week) => week.revenue));
        weeklyRevenue.forEach((week) => {
            week.height = Math.max(3, Math.round(week.revenue / maximumWeeklyRevenue * 100));
        });
        const revenueChange = previousRevenue > 0
            ? Math.round((currentRevenue - previousRevenue) / previousRevenue * 100)
            : currentRevenue > 0 ? null : 0;
        const weekStart = Date.now() - 7 * 24 * 60 * 60 * 1000;
        const weeklyPaidOrders = paidOrders.filter((order) => new Date(order.paymentConfirmedAt || order.createdAt).getTime() >= weekStart);
        const dailySales = Array.from({ length: 7 }, (_, index) => {
            const day = new Date();
            day.setUTCHours(0, 0, 0, 0);
            day.setUTCDate(day.getUTCDate() - (6 - index));
            const dayKey = day.toISOString().slice(0, 10);
            const sales = weeklyPaidOrders
                .filter((order) => String(order.paymentConfirmedAt || order.createdAt).slice(0, 10) === dayKey)
                .reduce((total, order) => total + Number(order.total || 0), 0);
            return { day, sales };
        });
        const maximumDailySales = Math.max(1, ...dailySales.map((entry) => entry.sales));
        dailySales.forEach((entry) => {
            entry.height = Math.max(3, Math.round(entry.sales / maximumDailySales * 100));
        });
        const reports = {
            revenue: currentRevenue,
            revenueChange,
            paidOrderCount: currentPaidOrders.length,
            range: reportRange.range,
            rangeLabel: reportRange.label,
            rangeStart: reportRange.start,
            rangeEnd: reportRange.end,
            averageOrderValue: currentPaidOrders.length ? currentRevenue / currentPaidOrders.length : 0,
            paymentRate: currentPlacedOrders.length
                ? Math.round(paidCurrentPlacedOrders / currentPlacedOrders.length * 100)
                : 0,
            placedOrderCount: currentPlacedOrders.length,
            weeklyRevenue,
            categoryRows
        };
        res.render("dashboard", {
            products,
            customers,
            orders: orders.filter((order) => order.salesChannel !== "physical"),
            allOrders: [...orders].sort((left, right) =>
                String(right.createdAt || "").localeCompare(String(left.createdAt || ""))
            ),
            authUser: req.authUser,
            canManageMpesaSettings: isMpesaSettingsOwner(req.authUser),
            canManageOwnerProfile: isSuperAdmin(req.authUser),
            ownerAdmin,
            workspaceBase: "/pre/admin",
            reports,
            staff,
            admins,
            staffPermissionOptions: STAFF_PERMISSION_OPTIONS,
            counties: shippingStore.COUNTIES,
            shippingRates,
            categories,
            promotions,
            stats: {
                grossSales: paidOrders.reduce((total, order) => total + Number(order.total || 0), 0),
                weeklySales: weeklyPaidOrders.reduce((total, order) => total + Number(order.total || 0), 0),
                totalOrders: orders.length,
                lowStockProducts: products.filter((product) => Number(product.stock) > 0 && Number(product.stock) <= 5).length,
                outOfStockProducts: products.filter((product) => Number(product.stock) <= 0).length,
                pendingPayments: orders.filter((order) => order.paymentStatus !== "paid").length,
                recentOrders: orders.slice(0, 4),
                dailySales,
                dailySalesScale: maximumDailySales
            },
            productId: productController.generateProductId(products)
        });
    } catch (error) {
        next(error);
    }
}

module.exports = { showDashboard };
