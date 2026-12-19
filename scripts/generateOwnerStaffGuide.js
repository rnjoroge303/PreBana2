const fs = require("node:fs");
const path = require("node:path");
const PDFDocument = require("pdfkit");

const outputPath = path.resolve(__dirname, "..", "PreBana-Owner-Staff-Guide.pdf");
const pageWidth = 595.28;
const pageHeight = 841.89;
const margin = 44;
const contentWidth = pageWidth - margin * 2;

const colors = {
    navy: "#30242A",
    rose: "#A84F70",
    roseDark: "#783B55",
    ink: "#3F3539",
    muted: "#75676C",
    line: "#DDD2D6",
    soft: "#F8F3F5",
    pale: "#FFF9FB",
    white: "#FFFFFF"
};

function text(doc, value, x, y, options = {}) {
    doc.fillColor(options.color || colors.ink);
    doc.font(options.bold ? "Helvetica-Bold" : "Helvetica");
    doc.fontSize(options.size || 9);
    doc.text(value, x, y, options);
}

function header(doc, title, subtitle) {
    doc.rect(0, 0, pageWidth, 86).fill(colors.navy);
    doc.rect(0, 86, pageWidth, 5).fill(colors.rose);
    text(doc, "PREBANA COSMETICS", margin, 24, {
        size: 16,
        bold: true,
        color: colors.white,
        characterSpacing: 0.7
    });
    text(doc, subtitle, margin, 50, { size: 8.5, color: "#DCCFD4" });
    text(doc, title, pageWidth - margin - 240, 30, {
        size: 13,
        bold: true,
        color: colors.white,
        width: 240,
        align: "right"
    });
}

function footer(doc, pageNumber) {
    doc.moveTo(margin, pageHeight - 38).lineTo(pageWidth - margin, pageHeight - 38)
        .strokeColor(colors.line).lineWidth(0.7).stroke();
    text(doc, "PreBana Owner & Staff Guide", margin, pageHeight - 28, { size: 8, color: colors.muted });
    text(doc, `Page ${pageNumber}`, pageWidth - margin - 45, pageHeight - 28, {
        size: 8,
        color: colors.muted,
        width: 45,
        align: "right"
    });
}

function heading(doc, title, y) {
    text(doc, title, margin, y, { size: 13, bold: true, color: colors.navy });
    doc.moveTo(margin, y + 19).lineTo(pageWidth - margin, y + 19)
        .strokeColor(colors.rose).lineWidth(0.9).stroke();
    return y + 31;
}

function paragraph(doc, value, y, width = contentWidth) {
    text(doc, value, margin, y, { size: 8.8, color: colors.ink, width, lineGap: 2 });
    return y + doc.heightOfString(value, { width, lineGap: 2 }) + 12;
}

function bulletList(doc, items, y, options = {}) {
    const width = options.width || contentWidth;
    const x = options.x || margin;
    let cursor = y;
    for (const item of items) {
        text(doc, "•", x, cursor, { size: 9, bold: true, color: colors.rose });
        text(doc, item, x + 12, cursor, {
            size: options.size || 8.5,
            color: colors.ink,
            width: width - 12,
            lineGap: 1
        });
        cursor += doc.heightOfString(item, { width: width - 12, lineGap: 1 }) + 7;
    }
    return cursor;
}

function numberedList(doc, items, y) {
    let cursor = y;
    items.forEach((item, index) => {
        doc.roundedRect(margin, cursor - 3, 24, 24, 12).fill(colors.rose);
        text(doc, String(index + 1), margin, cursor + 3, {
            size: 8,
            bold: true,
            color: colors.white,
            width: 24,
            align: "center"
        });
        text(doc, item, margin + 34, cursor, {
            size: 8.5,
            color: colors.ink,
            width: contentWidth - 34,
            lineGap: 1
        });
        cursor += doc.heightOfString(item, { width: contentWidth - 34, lineGap: 1 }) + 19;
    });
    return cursor;
}

function card(doc, title, items, x, y, width, height) {
    doc.roundedRect(x, y, width, height, 4).fillAndStroke(colors.white, colors.line);
    doc.roundedRect(x, y, width, 28, 4).fill(colors.roseDark);
    doc.rect(x, y + 18, width, 10).fill(colors.roseDark);
    text(doc, title, x + 10, y + 8, { size: 8.5, bold: true, color: colors.white });
    let cursor = y + 38;
    for (const item of items) {
        text(doc, "•", x + 9, cursor, { size: 7.5, bold: true, color: colors.rose });
        text(doc, item, x + 19, cursor, { size: 7.2, color: colors.ink, width: width - 27, lineGap: 0 });
        cursor += 15;
    }
}

const doc = new PDFDocument({
    size: "A4",
    margins: { top: 44, bottom: 44, left: margin, right: margin },
    info: {
        Title: "PreBana Owner and Staff Guide",
        Author: "PreBana Cosmetics",
        Subject: "Store operations, administration, staff access, M-Pesa, reports and troubleshooting"
    }
});

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
doc.pipe(fs.createWriteStream(outputPath));

// Page 1
header(doc, "Owner & Staff Guide", "OPERATIONS AND WORKSPACE MANUAL");
text(doc, "PreBana Cosmetics", margin, 112, { size: 21, bold: true, color: colors.navy });
text(doc, "How to operate the storefront, administration dashboard, staff workspace, POS, M-Pesa, reports and orders.", margin, 142, {
    size: 9,
    color: colors.muted,
    width: contentWidth,
    lineGap: 2
});

let y = 178;
y = heading(doc, "Quick access", y);
y = numberedList(doc, [
    "Customer storefront: /pre/store",
    "Administrator or staff sign-in: /pre/admin/login",
    "Staff workspace: /pre/staff",
    "Customer sign-in: /pre/client/login"
], y);

y = heading(doc, "Sign-in and account safety", y + 4);
y = bulletList(doc, [
    "Administrators and staff use email and password to sign in.",
    "Customer accounts use the separate customer sign-in.",
    "Give every staff member an individual account.",
    "Never share a password or use an owner login on a shared device.",
    "The administrator controls staff permissions and account removal.",
    "Log out after use on shared or public computers."
], y);

footer(doc, doc.pageNumber);

// Page 2
doc.addPage();
header(doc, "Administrator workspace", "OWNER AND ADMINISTRATOR GUIDE");
y = 112;
y = heading(doc, "Administrator dashboard areas", y);

card(doc, "Overview", [
    "Store summary",
    "Sales and order information",
    "Navigation to workspace areas"
], margin, y, 244, 112);
card(doc, "Products", [
    "View the product catalog",
    "Add, edit or delete products",
    "Upload multiple product images",
    "View stock quantities"
], margin + 262, y, 244, 112);

y += 130;
card(doc, "Customers", [
    "Review customer accounts",
    "View customer order details",
    "Identify sales customers"
], margin, y, 244, 112);
card(doc, "Orders", [
    "View all online orders",
    "Mark orders received",
    "Print receipts",
    "Print shipping labels"
], margin + 262, y, 244, 112);

y += 130;
card(doc, "Shipping", [
    "Set county delivery rates",
    "Update shipping prices",
    "Review delivery settings"
], margin, y, 244, 112);
card(doc, "M-Pesa", [
    "Configure Till or Paybill",
    "Choose sandbox or production",
    "Save Daraja credentials",
    "Register C2B callback URLs"
], margin + 262, y, 244, 112);

y += 130;
card(doc, "Reports", [
    "Day, week, month or custom range",
    "Confirmed-sales totals",
    "CSV export",
    "PDF report"
], margin, y, 244, 112);
card(doc, "Staff & activity", [
    "Create staff accounts",
    "Set exact permissions",
    "Remove staff access",
    "Review activity history"
], margin + 262, y, 244, 112);

footer(doc, doc.pageNumber);

// Page 3
doc.addPage();
header(doc, "Products & inventory", "CATALOG MANAGEMENT");
y = 112;
y = heading(doc, "Managing products", y);
y = numberedList(doc, [
    "Open Products or Add product in the administrator workspace.",
    "Enter a product name, category, description and price.",
    "Set the available stock quantity.",
    "Upload one or more product images.",
    "Save and verify the product on the public storefront.",
    "Use Edit to update details or stock; use Delete with caution."
], y);

y = heading(doc, "Inventory rules", y);
y = bulletList(doc, [
    "Checkout and POS actions use the saved stock quantity.",
    "A sale cannot normally exceed the available stock.",
    "Changing a product quantity updates future checkout availability.",
    "Deleting a product removes it from the catalog.",
    "MongoDB is the system of record for persistent product data."
], y);

y = heading(doc, "Shipping setup", y);
y = bulletList(doc, [
    "Open Shipping in the administrator dashboard.",
    "Enter or update a county name and delivery price.",
    "Save the shipping configuration.",
    "Test the parcel checkout after changing rates."
], y);

footer(doc, doc.pageNumber);

// Page 4
doc.addPage();
header(doc, "Orders & customer service", "ORDER PROCESSING");
y = 112;
y = heading(doc, "Processing an order", y);
y = numberedList(doc, [
    "Open Customers or Orders and check the new-order indicators.",
    "Confirm the customer, items, totals and payment status.",
    "Verify M-Pesa where the order is marked paid or pending.",
    "Mark the order received after processing or dispatch.",
    "Print the parcel receipt or shipping label when permitted.",
    "Delete an order only when it is no longer required."
], y);

y = heading(doc, "Order states", y);
y = bulletList(doc, [
    "Paid: confirmed payment has reached the shop.",
    "Pending: the payment or callback is still awaiting confirmation.",
    "Failed: payment could not be confirmed.",
    "Cancelled: the order was cancelled or could not complete.",
    "Received: the shop marked the order as processed."
], y);

y = heading(doc, "Receipts and shipping labels", y);
y = bulletList(doc, [
    "Receipt and label controls require the staff print permission.",
    "Receipts and labels should be checked against the order details.",
    "Use the PDF controls for downloadable parcel documents.",
    "Do not print or share documents for orders whose customer identity is uncertain."
], y);

footer(doc, doc.pageNumber);

// Page 5
doc.addPage();
header(doc, "Point of sale", "POS OPERATIONS");
y = 112;
y = heading(doc, "Making a POS sale", y);
y = numberedList(doc, [
    "Open Point of sale.",
    "Add items to the cart and verify quantities.",
    "Confirm the cart total.",
    "Choose cash or M-Pesa.",
    "For M-Pesa, send or record a matching payment.",
    "Print the POS receipt after successful payment."
], y);

y = heading(doc, "Finding an already-paid M-Pesa payment", y);
y = bulletList(doc, [
    "Search by payer phone number.",
    "Search by exact M-Pesa receipt code.",
    "Verify the payment amount and order or cart total.",
    "Redeem a confirmed payment only once.",
    "Do not rely on a screenshot alone.",
    "If no payment is found, verify the Safaricom or Daraja records."
], y);

y = heading(doc, "POS staff permissions", y);
y = bulletList(doc, [
    "Create POS sales",
    "View customers and new orders",
    "Print parcel receipts and shipping labels",
    "View or manage products",
    "View reports"
], y);

footer(doc, doc.pageNumber);

// Page 6
doc.addPage();
header(doc, "M-Pesa configuration", "OWNER AND PAYMENT SETTINGS");
y = 112;
y = heading(doc, "Before changing M-Pesa settings", y);
y = paragraph(doc,
    "Only an owner or administrator allowed to manage M-Pesa settings should change payment configuration. The designated owner can open M-Pesa settings from the administrator dashboard.",
    y
);

y = heading(doc, "STK setup", y);
y = numberedList(doc, [
    "Select Till / Buy Goods or Paybill.",
    "Choose Sandbox for testing or Production only after approval.",
    "Enter the Safaricom business shortcode.",
    "For Till, enter the customer-facing Till number.",
    "Enter the Daraja consumer key, consumer secret and passkey.",
    "Save and test with a low-value sandbox prompt."
], y);

y = heading(doc, "C2B setup", y);
y = bulletList(doc, [
    "Set the public HTTPS callback host.",
    "Set a private callback token in deployment configuration.",
    "Enter the nominated M-Pesa notification MSISDN.",
    "Use Production registration only for an approved live account.",
    "Production callback registration is normally one-time.",
    "Do not repeatedly retry if Safaricom reports that URLs exist."
], y);

y = heading(doc, "If M-Pesa is unavailable", y);
y = bulletList(doc, [
    "Check shortcode, environment and credentials.",
    "Check callback URL reachability.",
    "Check the payment-status and C2B received-payment pages.",
    "Do not ask customers to resend a payment repeatedly.",
    "Escalate with the transaction receipt and timestamp."
], y);

footer(doc, doc.pageNumber);

// Page 7
doc.addPage();
header(doc, "Staff accounts & permissions", "STAFF MANAGEMENT");
y = 112;
y = heading(doc, "Creating a staff account", y);
y = numberedList(doc, [
    "Open Staff in the administrator dashboard.",
    "Enter an individual staff email.",
    "Set an initial password and confirm it.",
    "Select only the required permissions.",
    "Create the account and advise the staff member to sign in.",
    "Review staff permissions whenever duties change."
], y);

y = heading(doc, "Available staff permissions", y);
const staffPermissions = [
    ["Create POS sales", "Run point-of-sale transactions"],
    ["View daily sales and reports", "View and export report data"],
    ["View customers and new orders", "View and process orders"],
    ["Print parcel receipts and labels", "Print customer documents"],
    ["View product catalog", "View product information"],
    ["Add products", "Create catalog items"],
    ["Edit products", "Update catalog items"]
];
for (const [name, description] of staffPermissions) {
    doc.roundedRect(margin, y - 2, contentWidth, 34, 3).fillAndStroke(colors.pale, colors.line);
    text(doc, name, margin + 10, y + 6, { size: 8.2, bold: true, color: colors.roseDark });
    text(doc, description, margin + 220, y + 6, { size: 7.8, color: colors.ink, width: contentWidth - 230 });
    y += 42;
}

footer(doc, doc.pageNumber);

// Page 8
doc.addPage();
header(doc, "Reports & activity", "MONITORING AND RECORDS");
y = 112;
y = heading(doc, "Sales reports", y);
y = bulletList(doc, [
    "1 day: view one selected day.",
    "1 week: view the current seven-day period.",
    "1 month: view the current monthly period.",
    "Custom range: enter a start and end date.",
    "Confirmed paid sales are included.",
    "Pending, failed and cancelled transactions are excluded."
], y);

y = heading(doc, "Exporting reports", y);
y = bulletList(doc, [
    "Use CSV export for spreadsheets.",
    "Use the PDF report control for printable summaries.",
    "Check the selected date range before exporting.",
    "Store downloaded reports according to your business policy."
], y);

y = heading(doc, "Staff activity history", y);
y = bulletList(doc, [
    "Review the latest staff activity.",
    "See sign-ins, sign-outs, sales and order actions.",
    "Download the visible activity as CSV.",
    "Passwords and payment codes are not stored.",
    "Customer phones and API request contents are excluded.",
    "Activity records are retained for one year."
], y);

y = heading(doc, "Owner administrator", y);
y = bulletList(doc, [
    "The bootstrap administrator uses the deployment fallback credentials.",
    "A separate owner administrator can be created or updated.",
    "Changing the owner login requires the current password.",
    "Only privileged administrators can update the owner login."
], y);

footer(doc, doc.pageNumber);

// Page 9
doc.addPage();
header(doc, "Troubleshooting & protection", "SAFE OPERATIONS");
y = 112;
y = heading(doc, "Common issues", y);
y = bulletList(doc, [
    "Cannot sign in: confirm the account email, password and account role.",
    "Order is pending: allow callback processing and verify the payment.",
    "Payment not found: confirm phone or receipt code and check Daraja records.",
    "Receipt not opening: confirm the order is paid and required permission is granted.",
    "Product image missing: contact the maintainer to check storage.",
    "Report missing sales: confirm the date range and that payments are confirmed.",
    "Internal server error: contact the maintainer and provide the route and time."
], y);

y = heading(doc, "Protecting the shop", y);
y = bulletList(doc, [
    "Keep passwords and M-Pesa credentials private.",
    "Use separate staff accounts.",
    "Remove access immediately when someone leaves.",
    "Keep the M-Pesa encryption key stable across deployments.",
    "Do not commit secrets to source control.",
    "Enable MongoDB backups separately from software deployment.",
    "Use production M-Pesa credentials only with approved live accounts."
], y);

y = heading(doc, "Maintainer checklist", y);
y = bulletList(doc, [
    "Configure MONGODB_URI and MONGODB_DB_NAME.",
    "Configure ADMIN_EMAIL and ADMIN_PASSWORD.",
    "Configure JWT_SECRET.",
    "Configure MPESA_CONFIG_ENCRYPTION_KEY.",
    "Configure callback URL and callback token.",
    "Run tests and syntax checks before deployment.",
    "Verify the store, login, POS, reports and payment callbacks."
], y);

footer(doc, doc.pageNumber);

doc.end();
console.log(outputPath);
