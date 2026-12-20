const assert = require("node:assert/strict");
const test = require("node:test");

function installPosDependencies(stkResponse = {}) {
    const posPath = require.resolve("../src/controllers/posController");
    const orderStorePath = require.resolve("../src/models/orderStore");
    const productControllerPath = require.resolve("../src/controllers/productController");
    const stkPushPath = require.resolve("../src/controllers/stkPush");
    const paymentStorePath = require.resolve("../src/models/paymentStore");
    const c2bPaymentStorePath = require.resolve("../src/models/c2bPaymentStore");
    const previousModules = new Map([
        [posPath, require.cache[posPath]],
        [orderStorePath, require.cache[orderStorePath]],
        [productControllerPath, require.cache[productControllerPath]],
        [stkPushPath, require.cache[stkPushPath]],
        [paymentStorePath, require.cache[paymentStorePath]],
        [c2bPaymentStorePath, require.cache[c2bPaymentStorePath]]
    ]);
    const orders = [];
    const inventory = [];
    let stkRequest;
    const payments = new Map();
    const products = new Map([
        ["PB-TEST-1", { id: "PB-TEST-1", name: "Test lotion", price: 250, stock: 8 }]
    ]);
    const productController = {
        async checkStock(items) {
            return { itemsForOrder: items.map((item) => {
                const product = products.get(item.productId);
                return {
                    productId: product.id,
                    name: product.name,
                    quantity: item.quantity,
                    unitPrice: product.price,
                    lineTotal: product.price * item.quantity
                };
            }) };
        },
        async reserveStockForOrder(orderId, items) {
            inventory.push({ orderId, items });
            return {
                itemsForOrder: items.map((item) => {
                    const product = products.get(item.productId);
                    return {
                        productId: product.id,
                        name: product.name,
                        quantity: item.quantity,
                        unitPrice: product.price,
                        lineTotal: product.price * item.quantity
                    };
                })
            };
        },
        async restoreStockForOrder() {}
    };
    const orderStore = {
        async createOrder(order) {
            orders.push(order);
            return order;
        },
        async updateOrder(orderId, change) {
            const order = orders.find((entry) => entry.id === String(orderId));
            return order ? await change(order) : null;
        },
        async readOrders() {
            return orders;
        }
    };
    const stkPush = {
        formatPhoneNumber(phone) {
            let digits = String(phone || "").replace(/\D/g, "");
            if (digits.startsWith("0")) digits = `254${digits.slice(1)}`;
            if (digits.startsWith("7") || digits.startsWith("1")) digits = `254${digits}`;
            if (!/^254[17]\d{8}$/.test(digits)) {
                throw new Error("Enter a valid Safaricom mobile number");
            }
            return digits;
        },
        async initiateStkPush(request) {
            stkRequest = request;
            return stkResponse;
        }
    };
    const paymentStore = {
        normalizePhone(value) {
            let digits = String(value || "").replace(/\D/g, "");
            if (digits.startsWith("0")) digits = `254${digits.slice(1)}`;
            if (digits.startsWith("7") || digits.startsWith("1")) digits = `254${digits}`;
            return /^254[17]\d{8}$/.test(digits) ? digits : null;
        },
        normalizeReceipt(reference) {
            return String(reference || "").trim().toUpperCase();
        },
        async listPayments({ page = 1, phone, receipt } = {}) {
            const matches = [...payments.values()]
                .filter((payment) => ["stk", "c2b"].includes(payment.source)
                    && (!phone || payment.phone === phone)
                    && (!receipt || payment.receipt === receipt))
                .sort((left, right) => String(right.paidAt || "").localeCompare(String(left.paidAt || "")));
            const start = (page - 1) * 50;
            const pagePayments = matches.slice(start, start + 51);
            return { payments: pagePayments.slice(0, 50), hasMore: pagePayments.length > 50, page };
        }
    };
    const c2bPaymentStore = {
        async findPayment(reference) {
            return payments.get(String(reference).toUpperCase()) || null;
        },
        async findC2bPaymentByReceipt(reference) {
            return payments.get(String(reference).toUpperCase()) || null;
        },
        async findLatestUnredeemedC2bPayment(phone, amount) {
            return [...payments.values()]
                .filter((payment) => payment.source === "c2b"
                    && payment.phone === phone
                    && !payment.redeemedAt
                    && (amount === undefined
                        || Math.round(Number(payment.amount) * 100) === Math.round(Number(amount) * 100)))
                .sort((left, right) => String(right.paidAt || "").localeCompare(String(left.paidAt || ""))
                    || String(right.receipt).localeCompare(String(left.receipt)))[0] || null;
        },
        async findLatestC2bPaymentByPhone(phone) {
            return [...payments.values()]
                .filter((payment) => payment.source === "c2b" && payment.phone === phone)
                .sort((left, right) => String(right.paidAt || "").localeCompare(String(left.paidAt || ""))
                    || String(right.receipt).localeCompare(String(left.receipt)))[0] || null;
        },
        async findUnredeemedC2bPayment({ receipt, phone, query, amount, maxAmount } = {}) {
            const lookup = String(receipt || phone || query || "").trim();
            if (/^[A-Z0-9]{6,20}$/i.test(lookup) && receipt){
                const payment = payments.get(lookup.toUpperCase());
                return payment && !payment.redeemedAt
                    && (amount === undefined
                        || Math.round(Number(payment.amount) * 100) === Math.round(Number(amount) * 100))
                    && (maxAmount === undefined
                        || Math.round(Number(payment.amount) * 100) <= Math.round(Number(maxAmount) * 100))
                    ? payment
                    : null;
            }
            const normalizedPhone = String(phone || query || "").replace(/\D/g, "");
            const formattedPhone = normalizedPhone.startsWith("0")
                ? `254${normalizedPhone.slice(1)}`
                : normalizedPhone;
            return [...payments.values()]
                .filter((payment) => payment.source === "c2b"
                    && payment.phone === formattedPhone
                    && !payment.redeemedAt
                    && (amount === undefined
                        || Math.round(Number(payment.amount) * 100) === Math.round(Number(amount) * 100))
                    && (maxAmount === undefined
                        || Math.round(Number(payment.amount) * 100) <= Math.round(Number(maxAmount) * 100)))
                .sort((left, right) => String(right.paidAt || "").localeCompare(String(left.paidAt || ""))
                    || String(right.receipt).localeCompare(String(left.receipt)))[0] || null;
        },
        async listC2bPayments({ page = 1, phone, receipt } = {}) {
            const matches = [...payments.values()]
                .filter((payment) => payment.source === "c2b"
                    && (!phone || payment.phone === phone)
                    && (!receipt || payment.receipt === receipt))
                .sort((left, right) => String(right.paidAt || "").localeCompare(String(left.paidAt || ""))
                    || String(right.receipt).localeCompare(String(left.receipt)));
            const start = (page - 1) * 50;
            return {
                payments: matches.slice(start, start + 50),
                hasMore: matches.length > start + 50,
                page
            };
        },
        async redeemPayment(reference, phone, amount, orderId) {
            const payment = payments.get(String(reference).toUpperCase());
            if (!payment || payment.redeemedAt || payment.phone !== phone || payment.amount !== amount) return null;
            payment.redeemedAt = new Date().toISOString();
            payment.redeemedBy = orderId;
            return payment;
        },
        async redeemPaymentByReceipt(reference, amount, orderId) {
            const payment = payments.get(String(reference).toUpperCase());
            if (!payment || payment.redeemedAt
                || Math.round(Number(payment.amount) * 100) !== Math.round(Number(amount) * 100)) return null;
            payment.redeemedAt = new Date().toISOString();
            payment.redeemedBy = orderId;
            return payment;
        },
        async releasePayment(reference, orderId) {
            const payment = payments.get(String(reference).toUpperCase());
            if (payment?.redeemedBy === orderId) {
                payment.redeemedAt = null;
                payment.redeemedBy = null;
            }
        }
    };

    require.cache[orderStorePath] = { id: orderStorePath, filename: orderStorePath, loaded: true, exports: orderStore };
    require.cache[productControllerPath] = { id: productControllerPath, filename: productControllerPath, loaded: true, exports: productController };
    require.cache[stkPushPath] = { id: stkPushPath, filename: stkPushPath, loaded: true, exports: stkPush };
    require.cache[paymentStorePath] = { id: paymentStorePath, filename: paymentStorePath, loaded: true, exports: paymentStore };
    require.cache[c2bPaymentStorePath] = { id: c2bPaymentStorePath, filename: c2bPaymentStorePath, loaded: true, exports: c2bPaymentStore };
    delete require.cache[posPath];

    return {
        orders,
        inventory,
        getStkRequest: () => stkRequest,
        payments,
        loadController: () => require(posPath),
        restore() {
            for (const [modulePath, cachedModule] of previousModules) {
                if (cachedModule) require.cache[modulePath] = cachedModule;
                else delete require.cache[modulePath];
            }
        }
    };
}

function createResponse() {
    return {
        status(statusCode) {
            this.statusCode = statusCode;
            return this;
        },
        set(name, value) {
            this.headers = { ...(this.headers || {}), [name]: value };
            return this;
        },
        type(value) {
            this.headers = { ...(this.headers || {}), "Content-Type": value };
            return this;
        },
        attachment(filename) {
            this.headers = {
                ...(this.headers || {}),
                "Content-Disposition": `attachment; filename="${filename}"`
            };
            return this;
        },
        send(body) {
            this.body = body;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        }
    };
}

function request(body, query = {}) {
    return {
        body,
        query,
        params: {},
        authUser: { id: "staff-id", email: "staff@example.com", role: "staff" }
    };
}

function nairobiDate(value) {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Africa/Nairobi",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
    }).formatToParts(new Date(value));
    const fields = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
    return `${fields.year}-${fields.month}-${fields.day}`;
}

test("POS cash sale records the seller and daily reports group online and physical sales", async () => {
    const dependencies = installPosDependencies();
    try {
        const controller = dependencies.loadController();
        const saleResponse = createResponse();
        const saleRequest = request({
            items: [{ productId: "PB-TEST-1", quantity: 2 }],
            paymentMethod: "cash",
            customerName: "Walk-in"
        });
        saleRequest.workspaceBase = "/pre/staff";
        await controller.createSale(saleRequest, saleResponse, (error) => { throw error; });

        assert.equal(saleResponse.statusCode, 201);
        assert.equal(saleResponse.body.paymentStatus, "paid");
        assert.match(saleResponse.body.receiptUrl, /^\/pre\/staff\/pos\/sales\//);
        assert.equal(dependencies.inventory.length, 1);
        assert.equal(dependencies.orders[0].salesChannel, "physical");
        assert.equal(dependencies.orders[0].paymentMethod, "Cash");
        assert.deepEqual(dependencies.orders[0].soldBy, {
            userId: "staff-id",
            email: "staff@example.com",
            role: "staff"
        });
        const statusRequest = request(null);
        statusRequest.workspaceBase = "/pre/staff";
        statusRequest.params.id = dependencies.orders[0].id;
        const statusResponse = createResponse();
        await controller.getSalePaymentStatus(statusRequest, statusResponse, (error) => { throw error; });
        assert.equal(statusResponse.body.receiptUrl, saleResponse.body.receiptUrl);

        const now = new Date().toISOString();
        dependencies.orders.push(
            {
                id: "online-order",
                salesChannel: "online",
                paymentStatus: "paid",
                paymentMethod: "M-Pesa STK Push",
                total: 500,
                paymentConfirmedAt: now,
                createdAt: now,
                items: [{ quantity: 1 }]
            },
            {
                id: "physical-mpesa",
                salesChannel: "physical",
                paymentStatus: "paid",
                paymentMethod: "M-Pesa STK Push",
                total: 750,
                paymentConfirmedAt: now,
                soldBy: { email: "admin@example.com" },
                items: [{ quantity: 3 }]
            },
            {
                id: "physical-split",
                salesChannel: "physical",
                paymentStatus: "paid",
                paymentMethod: "M-Pesa C2B + Cash + M-Pesa STK Push",
                total: 500,
                paymentBreakdown: {
                    c2bAmount: 300,
                    c2bAppliedAmount: 300,
                    cashAmount: 100,
                    mpesaAmount: 100
                },
                paymentConfirmedAt: now,
                soldBy: { email: "staff@example.com" },
                items: [{ quantity: 2 }]
            },
            {
                id: "unpaid-sale",
                salesChannel: "physical",
                paymentStatus: "pending",
                paymentMethod: "Cash",
                total: 999,
                createdAt: now
            }
        );
        const reportResponse = createResponse();
        await controller.getDailySalesReport(
            request(null, { date: nairobiDate(now) }),
            reportResponse,
            (error) => { throw error; }
        );

        assert.equal(reportResponse.body.summary.online.revenue, 500);
        assert.equal(reportResponse.body.summary.physical.cash.revenue, 600);
        assert.equal(reportResponse.body.summary.physical.mpesa.revenue, 1150);
        assert.equal(reportResponse.body.summary.revenue, 2250);
        assert.equal(reportResponse.body.sales.find((sale) => sale.id === "physical-split").payment, "Cash + M-Pesa");
        assert.equal(reportResponse.body.sellers.length, 2);
        assert.equal(reportResponse.body.sales.some((sale) => sale.id === "unpaid-sale"), false);
    } finally {
        dependencies.restore();
    }
});

test("POS M-Pesa sale sends an STK prompt and remains pending for callback confirmation", async () => {
    const dependencies = installPosDependencies({
        ResponseCode: "0",
        CheckoutRequestID: "ws_CO_POS_TEST",
        MerchantRequestID: "merchant-pos",
        CustomerMessage: "Enter PIN on the phone"
    });
    try {
        const controller = dependencies.loadController();
        const response = createResponse();
        await controller.createSale(request({
            items: [{ productId: "PB-TEST-1", quantity: 1 }],
            paymentMethod: "mpesa",
            paymentPhone: "0712345678"
        }), response, (error) => { throw error; });

        assert.equal(response.statusCode, 202);
        assert.equal(response.body.paymentStatus, "pending");
        assert.equal(dependencies.inventory.length, 0);
        assert.equal(dependencies.orders[0].paymentStatus, "pending");
        assert.equal(dependencies.orders[0].mpesa.checkoutRequestId, "ws_CO_POS_TEST");
        assert.equal(dependencies.orders[0].paymentPhone, "254712345678");
        assert.equal(dependencies.getStkRequest().amount, 250);
        assert.match(dependencies.getStkRequest().accountReference, /^POS[A-Z0-9]{4}$/);
    } finally {
        dependencies.restore();
    }
});

test("POS redeems a matching pre-existing C2B payment by phone and blocks reuse", async () => {
    const dependencies = installPosDependencies();
    dependencies.payments.set("ABC12345", {
        receipt: "ABC12345",
        phone: "254712345678",
        amount: 250,
        source: "c2b",
        redeemedAt: null,
        redeemedBy: null
    });
    try {
        const controller = dependencies.loadController();
        const saleRequest = request({
            items: [{ productId: "PB-TEST-1", quantity: 1 }],
            paymentMethod: "mpesa_manual",
            paymentPhone: "0712345678"
        });
        saleRequest.workspaceBase = "/pre/staff";
        const response = createResponse();
        await controller.createSale(saleRequest, response, (error) => { throw error; });

        assert.equal(response.statusCode, 201);
        assert.equal(response.body.paymentStatus, "paid");
        assert.equal(response.body.paymentReference, "ABC12345");
        assert.equal(dependencies.orders[0].mpesa.source, "c2b");
        assert.equal(dependencies.orders[0].paymentMethod, "M-Pesa C2B payment");
        assert.equal(dependencies.payments.get("ABC12345").redeemedBy, dependencies.orders[0].id);

        const duplicateResponse = createResponse();
        const duplicateRequest = request({
            items: [{ productId: "PB-TEST-1", quantity: 1 }],
            paymentMethod: "mpesa_manual",
            paymentPhone: "0712345678"
        });
        await controller.createSale(duplicateRequest, duplicateResponse, (error) => { throw error; });
        assert.equal(duplicateResponse.statusCode, 409);
        assert.match(duplicateResponse.body.error, /already been redeemed/);
    } finally {
        dependencies.restore();
    }
});

test("POS redeems the newest unused C2B payment for a phone and returns overpayment as change", async () => {
    const dependencies = installPosDependencies();
    dependencies.payments.set("C2BOLD01", {
        receipt: "C2BOLD01",
        phone: "254712345678",
        amount: 250,
        source: "c2b",
        paidAt: "2026-12-08T10:00:00.000Z",
        redeemedAt: null
    });
    dependencies.payments.set("C2BNEW01", {
        receipt: "C2BNEW01",
        phone: "254712345678",
        amount: 250,
        source: "c2b",
        paidAt: "2026-12-09T10:00:00.000Z",
        redeemedAt: null
    });
    dependencies.payments.set("C2BWRONG", {
        receipt: "C2BWRONG",
        phone: "254712345678",
        amount: 500,
        source: "c2b",
        paidAt: "2026-12-10T10:00:00.000Z",
        redeemedAt: null
    });
    try {
        const controller = dependencies.loadController();
        const response = createResponse();
        await controller.createSale(request({
            items: [{ productId: "PB-TEST-1", quantity: 1 }],
            paymentMethod: "mpesa_manual",
            paymentPhone: "0712345678"
        }), response, (error) => { throw error; });

        assert.equal(response.statusCode, 201);
        assert.equal(response.body.paymentReference, "C2BWRONG");
        assert.equal(response.body.changeAmount, 250);
        assert.equal(dependencies.payments.get("C2BWRONG").redeemedBy, dependencies.orders[0].id);
        assert.equal(dependencies.payments.get("C2BNEW01").redeemedAt, null);
        assert.equal(dependencies.payments.get("C2BOLD01").redeemedAt, null);
    } finally {
        dependencies.restore();
    }
});

test("POS phone lookup suggests receipt code when no phone-and-amount match exists", async () => {
    const dependencies = installPosDependencies();
    try {
        const controller = dependencies.loadController();
        const response = createResponse();
        await controller.createSale(request({
            items: [{ productId: "PB-TEST-1", quantity: 1 }],
            paymentMethod: "mpesa_manual",
            paymentPhone: "0712345678"
        }), response, (error) => { throw error; });

        assert.equal(response.statusCode, 404);
        assert.match(response.body.error, /M-Pesa receipt code instead/);
    } finally {
        dependencies.restore();
    }
});

test("POS accepts an M-Pesa payment above the sale total and reports change due", async () => {
    const dependencies = installPosDependencies();
    dependencies.payments.set("C2BAMOUNT1", {
        receipt: "C2BAMOUNT1",
        phone: "254712345678",
        amount: 500,
        source: "c2b",
        paidAt: "2026-12-10T10:00:00.000Z",
        redeemedAt: null
    });
    try {
        const controller = dependencies.loadController();
        const response = createResponse();
        await controller.createSale(request({
            items: [{ productId: "PB-TEST-1", quantity: 1 }],
            paymentMethod: "mpesa_manual",
            paymentPhone: "0712345678"
        }), response, (error) => { throw error; });

        assert.equal(response.statusCode, 201);
        assert.equal(response.body.changeAmount, 250);
        assert.equal(dependencies.payments.get("C2BAMOUNT1").redeemedBy, dependencies.orders[0].id);
    } finally {
        dependencies.restore();
    }
});

test("manual C2B lookup does not fall back to the separate customer phone field", async () => {
    const dependencies = installPosDependencies();
    dependencies.payments.set("C2BPHONE1", {
        receipt: "C2BPHONE1",
        phone: "254712345678",
        amount: 250,
        source: "c2b",
        redeemedAt: null
    });
    try {
        const controller = dependencies.loadController();
        const response = createResponse();
        await controller.createSale(request({
            items: [{ productId: "PB-TEST-1", quantity: 1 }],
            paymentMethod: "mpesa_manual",
            paymentPhone: "",
            customerPhone: "0712345678"
        }), response, (error) => { throw error; });

        assert.equal(response.statusCode, 400);
        assert.match(response.body.error, /phone number or M-Pesa receipt code/);
        assert.equal(dependencies.orders.length, 0);
    } finally {
        dependencies.restore();
    }
});

test("POS redeems a C2B receipt and returns change when its amount is over the cart total", async () => {
    const dependencies = installPosDependencies();
    dependencies.payments.set("C2BRECEIPT1", {
        receipt: "C2BRECEIPT1",
        phone: "254712345678",
        payerName: "Paybill Customer",
        amount: 250,
        source: "c2b",
        redeemedAt: null,
        redeemedBy: null
    });
    try {
        const controller = dependencies.loadController();
        const response = createResponse();
        await controller.createSale(request({
            items: [{ productId: "PB-TEST-1", quantity: 1 }],
            paymentMethod: "mpesa_manual",
            c2bReceipt: "c2breceipt1"
        }), response, (error) => { throw error; });

        assert.equal(response.statusCode, 201);
        assert.equal(response.body.paymentReference, "C2BRECEIPT1");
        assert.equal(dependencies.orders[0].total, 250);
        assert.equal(dependencies.orders[0].customer.name, "Paybill Customer");
        assert.equal(dependencies.orders[0].customer.phone, "254712345678");
        assert.equal(dependencies.orders[0].mpesa.phone, "254712345678");
        assert.equal(dependencies.payments.get("C2BRECEIPT1").redeemedBy, dependencies.orders[0].id);

        const wrongAmountDependencies = installPosDependencies();
        wrongAmountDependencies.payments.set("C2BRECEIPT2", {
            receipt: "C2BRECEIPT2",
            phone: null,
            amount: 500,
            source: "c2b",
            redeemedAt: null,
            redeemedBy: null
        });
        try {
            const wrongAmountController = wrongAmountDependencies.loadController();
            const wrongAmountResponse = createResponse();
            await wrongAmountController.createSale(request({
                items: [{ productId: "PB-TEST-1", quantity: 1 }],
                paymentMethod: "mpesa_manual",
                c2bReceipt: "C2BRECEIPT2"
            }), wrongAmountResponse, (error) => { throw error; });

            assert.equal(wrongAmountResponse.statusCode, 201);
            assert.equal(wrongAmountResponse.body.changeAmount, 250);
            assert.equal(wrongAmountDependencies.payments.get("C2BRECEIPT2").redeemedBy, wrongAmountDependencies.orders[0].id);
        } finally {
            wrongAmountDependencies.restore();
        }
    } finally {
        dependencies.restore();
    }
});

test("POS applies a partial C2B redemption and records the cash balance", async () => {
    const dependencies = installPosDependencies();
    dependencies.payments.set("C2BPART1", {
        receipt: "C2BPART1",
        phone: "254712345678",
        amount: 250,
        source: "c2b",
        paidAt: "2026-12-09T10:00:00.000Z",
        redeemedAt: null
    });
    try {
        const controller = dependencies.loadController();
        const lookupRequest = request({
            items: [{ productId: "PB-TEST-1", quantity: 2 }],
            paymentMethod: "mpesa_manual",
            paymentPhone: "0712345678"
        });
        const lookupResponse = createResponse();
        await controller.createSale(lookupRequest, lookupResponse, (error) => { throw error; });

        assert.equal(lookupResponse.statusCode, 409);
        assert.equal(lookupResponse.body.requiresBalancePayment, true);
        assert.equal(lookupResponse.body.c2bAmount, 250);
        assert.equal(lookupResponse.body.balanceAmount, 250);
        assert.equal(dependencies.payments.get("C2BPART1").redeemedAt, null);

        const completeRequest = request({
            items: [{ productId: "PB-TEST-1", quantity: 2 }],
            paymentMethod: "mpesa_manual",
            paymentPhone: "0712345678",
            balanceCashAmount: 250,
            balanceMpesaAmount: 0
        });
        const completeResponse = createResponse();
        await controller.createSale(completeRequest, completeResponse, (error) => { throw error; });

        assert.equal(completeResponse.statusCode, 201);
        assert.equal(completeResponse.body.paymentStatus, "paid");
        assert.equal(dependencies.orders[0].total, 500);
        assert.equal(dependencies.orders[0].paymentBreakdown.c2bAmount, 250);
        assert.equal(dependencies.orders[0].paymentBreakdown.cashAmount, 250);
        assert.equal(dependencies.orders[0].paymentMethod, "M-Pesa C2B + Cash");
        assert.equal(dependencies.payments.get("C2BPART1").redeemedBy, dependencies.orders[0].id);
    } finally {
        dependencies.restore();
    }
});

test("POS combines up to three C2B transactions and splits the remainder between cash and M-Pesa", async () => {
    const dependencies = installPosDependencies({
        ResponseCode: "0",
        CheckoutRequestID: "ws_CO_SPLIT",
        CustomerMessage: "Prompt sent"
    });
    dependencies.payments.set("C2BFIRST1", {
        receipt: "C2BFIRST1",
        phone: "254712345678",
        amount: 200,
        source: "c2b",
        redeemedAt: null,
        redeemedBy: null
    });
    dependencies.payments.set("C2BFRIEND1", {
        receipt: "C2BFRIEND1",
        phone: "254722222222",
        amount: 100,
        source: "c2b",
        redeemedAt: null,
        redeemedBy: null
    });
    dependencies.payments.set("C2BFRIEND2", {
        receipt: "C2BFRIEND2",
        phone: "254733333333",
        amount: 50,
        source: "c2b",
        redeemedAt: null,
        redeemedBy: null
    });
    try {
        const controller = dependencies.loadController();
        const response = createResponse();
        await controller.createSale(request({
            items: [{ productId: "PB-TEST-1", quantity: 2 }],
            paymentMethod: "mpesa_manual",
            paymentPhone: "0712345678",
            additionalC2bReceipts: ["C2BFRIEND1", "C2BFRIEND2"],
            balanceCashAmount: 50,
            balanceMpesaAmount: 100
        }), response, (error) => { throw error; });

        assert.equal(response.statusCode, 202);
        assert.equal(response.body.paymentStatus, "pending");
        assert.deepEqual(response.body.paymentReferences, ["C2BFIRST1", "C2BFRIEND1", "C2BFRIEND2"]);
        assert.equal(response.body.cashAmount, 50);
        assert.equal(response.body.balanceAmount, 100);
        assert.equal(dependencies.getStkRequest().amount, 100);
        assert.equal(dependencies.orders[0].paymentBreakdown.c2bAmount, 350);
        assert.equal(dependencies.orders[0].paymentBreakdown.cashAmount, 50);
        assert.equal(dependencies.orders[0].paymentBreakdown.mpesaAmount, 100);
        assert.equal(dependencies.payments.get("C2BFIRST1").redeemedBy, dependencies.orders[0].id);
        assert.equal(dependencies.payments.get("C2BFRIEND1").redeemedBy, dependencies.orders[0].id);
        assert.equal(dependencies.payments.get("C2BFRIEND2").redeemedBy, dependencies.orders[0].id);
    } finally {
        dependencies.restore();
    }
});

test("staff can redeem the newest C2B payment using only payer phone", async () => {
    const dependencies = installPosDependencies();
    dependencies.payments.set("C2B12345", {
        receipt: "C2B12345",
        phone: "254712345678",
        amount: 500,
        source: "c2b",
        payerName: "Jane Doe",
        paidAt: "2026-12-08T10:00:00.000Z",
        redeemedAt: null,
        redeemedBy: null
    });
    try {
        const controller = dependencies.loadController();
        const redeemRequest = request({
            paymentPhone: "0712345678"
        });
        redeemRequest.workspaceBase = "/pre/staff";
        const response = createResponse();
        await controller.redeemMpesaPayment(redeemRequest, response, (error) => { throw error; });

        assert.equal(response.statusCode, 201);
        assert.equal(response.body.total, 500);
        assert.match(response.body.receiptUrl, /^\/pre\/staff\/pos\/sales\//);
        assert.equal(dependencies.orders[0].customer.name, "Jane Doe");
        assert.equal(dependencies.orders[0].items[0].name, "M-Pesa payment");
        assert.equal(dependencies.payments.get("C2B12345").redeemedBy, response.body.orderId);
        assert.equal(dependencies.inventory.length, 0);

        const duplicateResponse = createResponse();
        await controller.redeemMpesaPayment(redeemRequest, duplicateResponse, (error) => { throw error; });
        assert.equal(duplicateResponse.statusCode, 409);
        assert.match(duplicateResponse.body.error, /already been redeemed/);
    } finally {
        dependencies.restore();
    }
});

test("staff can redeem an exact C2B receipt when payer phone is unavailable", async () => {
    const dependencies = installPosDependencies();
    dependencies.payments.set("C2BPHONELESS1", {
        receipt: "C2BPHONELESS1",
        phone: null,
        amount: 500,
        source: "c2b",
        payerName: null,
        paidAt: "2026-12-08T10:00:00.000Z",
        redeemedAt: null,
        redeemedBy: null
    });
    try {
        const controller = dependencies.loadController();
        const redeemRequest = request({
            paymentLookup: "c2bphoneless1"
        });
        redeemRequest.workspaceBase = "/pre/staff";
        const response = createResponse();
        await controller.redeemMpesaPayment(redeemRequest, response, (error) => { throw error; });

        assert.equal(response.statusCode, 201);
        assert.equal(response.body.paymentReference, "C2BPHONELESS1");
        assert.equal(response.body.total, 500);
        assert.equal(dependencies.orders[0].customer.phone, "");
        assert.equal(dependencies.orders[0].mpesa.phone, null);
        assert.equal(dependencies.payments.get("C2BPHONELESS1").redeemedBy, response.body.orderId);

        const duplicateResponse = createResponse();
        await controller.redeemMpesaPayment(redeemRequest, duplicateResponse, (error) => { throw error; });
        assert.equal(duplicateResponse.statusCode, 409);
    } finally {
        dependencies.restore();
    }
});

test("POS lists received C2B payments by payer phone without exposing other payment sources", async () => {
    const dependencies = installPosDependencies();
    dependencies.payments.set("C2BSEARCH1", {
        receipt: "C2BSEARCH1",
        phone: "254712345678",
        payerName: "Jane Doe",
        amount: 500,
        source: "c2b",
        paidAt: "2026-12-09T10:00:00.000Z",
        redeemedAt: "2026-12-09T11:00:00.000Z",
        redeemedBy: "PB-POS-20261209-ABC123"
    });
    dependencies.payments.set("STKSEARCH1", {
        receipt: "STKSEARCH1",
        phone: "254712345678",
        amount: 500,
        source: "stk",
        paidAt: "2026-12-09T12:00:00.000Z",
        redeemedAt: null
    });
    try {
        const controller = dependencies.loadController();
        const response = createResponse();
        await controller.listReceivedC2bPayments(
            request(null, { search: "0712345678", page: "1" }),
            response,
            (error) => { throw error; }
        );

        assert.deepEqual(response.headers, { "Cache-Control": "no-store" });
        assert.equal(response.body.payments.length, 2);
        const c2b = response.body.payments.find((payment) => payment.receipt === "C2BSEARCH1");
        const stk = response.body.payments.find((payment) => payment.receipt === "STKSEARCH1");
        assert.equal(c2b.redeemedBy, "PB-POS-20261209-ABC123");
        assert.equal(c2b.paymentSource, "Paybill/Till");
        assert.equal(stk.paymentSource, "Website / STK");
        assert.equal(stk.redeemedAt, null);
        assert.equal(response.body.hasMore, false);
    } finally {
        dependencies.restore();
    }
});

test("daily sales PDF download is labeled and contains PDF data", async () => {
    const dependencies = installPosDependencies();
    try {
        const controller = dependencies.loadController();
        const now = new Date().toISOString();
        dependencies.orders.push({
            id: "cash-sale-pdf",
            salesChannel: "physical",
            paymentStatus: "paid",
            paymentMethod: "Cash",
            total: 500,
            paymentConfirmedAt: now,
            soldBy: { email: "staff@example.com" },
            items: [{ quantity: 2 }]
        });
        const response = createResponse();
        await controller.downloadDailySalesReportPdf(
            request(null, { date: nairobiDate(now) }),
            response,
            (error) => { throw error; }
        );

        assert.ok(Buffer.isBuffer(response.body));
        assert.equal(response.body.subarray(0, 4).toString(), "%PDF");
        assert.match(response.headers["Content-Disposition"], /PreBana-Daily-Sales-Report-/);
    } finally {
        dependencies.restore();
    }
});
