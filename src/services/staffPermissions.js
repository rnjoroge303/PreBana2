const STAFF_PERMISSION_OPTIONS = [
    { id: "pos", label: "Create POS sales" },
    { id: "reports", label: "View daily sales and reports" },
    { id: "customers_view", label: "View customers and new orders" },
    { id: "print_orders", label: "Print parcel receipts and shipping labels" },
    { id: "products_view", label: "View product catalog" },
    { id: "products_add", label: "Add products" },
    { id: "products_edit", label: "Edit products" }
    ,{ id: "categories_manage", label: "Create and manage categories" }
];
const STAFF_PERMISSION_IDS = new Set(STAFF_PERMISSION_OPTIONS.map(({ id }) => id));
const DEFAULT_STAFF_PERMISSIONS = ["pos"];

function parseStaffPermissions(value) {
    const permissions = typeof value === "string" ? JSON.parse(value) : value;
    if (!Array.isArray(permissions)) {
        return [];
    }
    return [...new Set(permissions.filter((permission) => STAFF_PERMISSION_IDS.has(permission)))];
}

function validateStaffPermissions(value) {
    if (!Array.isArray(value)) {
        return { error: "Select staff permissions using the provided options." };
    }
    if (value.some((permission) => typeof permission !== "string" || !STAFF_PERMISSION_IDS.has(permission))) {
        return { error: "One or more selected staff permissions are invalid." };
    }
    const permissions = parseStaffPermissions(value);
    if (permissions.includes("products_add") || permissions.includes("products_edit")) {
        if (!permissions.includes("products_view")) {
            permissions.push("products_view");
        }
    }
    return { permissions };
}

module.exports = {
    DEFAULT_STAFF_PERMISSIONS,
    STAFF_PERMISSION_OPTIONS,
    parseStaffPermissions,
    validateStaffPermissions
};
