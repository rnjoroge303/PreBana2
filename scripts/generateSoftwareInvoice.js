const fs = require("node:fs");
const path = require("node:path");
const PDFDocument = require("pdfkit");

const outputPath = path.resolve(__dirname, "..", "PreBana-Software-Invoice.pdf");
const pageWidth = 595.28;
const pageHeight = 841.89;
const margin = 44;
const contentWidth = pageWidth - (margin * 2);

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

const featureGroups = [
    {
        title: "Storefront",
        items: [
            "Responsive storefront",
            "Product catalog and categories",
            "Product images and descriptions",
            "Pricing and stock display",
            "Shopping bag controls"
        ]
    },
    {
        title: "Customer accounts",
        items: [
            "Customer sign-up",
            "Customer sign-in",
            "Password authentication",
            "Personal order history",
            "Customer order cancellation"
        ]
    },
    {
        title: "Checkout & delivery",
        items: [
            "Shop-pickup checkout",
            "Parcel-delivery checkout",
            "Customer delivery details",
            "County shipping rates",
            "Duplicate-order protection"
        ]
    },
    {
        title: "Point of sale",
        items: [
            "Cash cart sales",
            "M-Pesa cart sales",
            "Payment status lookup",
            "POS sales receipts",
            "POS receipt PDF printing"
        ]
    },
    {
        title: "M-Pesa STK",
        items: [
            "Safaricom payment prompts",
            "Till configuration",
            "Paybill configuration",
            "Sandbox and live modes",
            "Payment-status callbacks"
        ]
    },
    {
        title: "M-Pesa C2B",
        items: [
            "C2B validation callbacks",
            "C2B confirmation callbacks",
            "URL registration",
            "Pull reconciliation",
            "One-time payment redemption"
        ]
    },
    {
        title: "Payments & receipts",
        items: [
            "Cash payment recording",
            "M-Pesa receipt matching",
            "Payer-phone lookup",
            "Exact receipt-code lookup",
            "Parcel and order receipts"
        ]
    },
    {
        title: "Products",
        items: [
            "Create products",
            "Edit products",
            "Delete products",
            "Multiple product images",
            "Cloud image upload"
        ]
    },
    {
        title: "Inventory",
        items: [
            "Stock quantity tracking",
            "Stock validation at checkout",
            "Stock updates after sales",
            "Inventory record storage",
            "Low-stock visibility"
        ]
    },
    {
        title: "Orders",
        items: [
            "Online and physical orders",
            "Paid, pending and cancelled states",
            "New-order notifications",
            "Mark orders received",
            "Individual and bulk deletion"
        ]
    },
    {
        title: "Shipping",
        items: [
            "County-based shipping rates",
            "Shipping-rate management",
            "Parcel shipping labels",
            "Thermal parcel receipts",
            "Customer delivery records"
        ]
    },
    {
        title: "Administrator access",
        items: [
            "Administrator dashboard",
            "Separate owner administrator",
            "Bootstrap administrator fallback",
            "Owner profile management",
            "Password change and confirmation"
        ]
    },
    {
        title: "Staff access",
        items: [
            "Staff account creation",
            "Staff account removal",
            "Staff permission controls",
            "Separate staff workspace",
            "Administrator account listing"
        ]
    },
    {
        title: "Reports",
        items: [
            "One-day sales report",
            "Seven-day sales report",
            "Monthly sales report",
            "Custom date-range reports",
            "CSV and PDF exports"
        ]
    },
    {
        title: "Activity & audit",
        items: [
            "Latest staff activity",
            "Sign-in and sign-out records",
            "Sales and order actions",
            "Sensitive-data sanitization",
            "One-year activity retention"
        ]
    },
    {
        title: "Security",
        items: [
            "Password hashing",
            "JWT session cookies",
            "Role-based route protection",
            "Granular staff permissions",
            "HTTP-only secure sessions"
        ]
    },
    {
        title: "Storage",
        items: [
            "MongoDB account storage",
            "MongoDB order storage",
            "MongoDB inventory storage",
            "MongoDB payment storage",
            "Encrypted M-Pesa credentials"
        ]
    },
    {
        title: "Deployment",
        items: [
            "Vercel deployment support",
            "Render deployment support",
            "Environment configuration",
            "Cloud image storage",
            "Automatic C2B reconciliation"
        ]
    }
];

function text(doc, value, x, y, options = {}){
    doc.fillColor(options.color || colors.ink);
    doc.font(options.bold ? "Helvetica-Bold" : "Helvetica");
    doc.fontSize(options.size || 9);
    doc.text(value, x, y, options);
}

function drawFooter(doc, pageNumber){
    doc.moveTo(margin, pageHeight - 38).lineTo(pageWidth - margin, pageHeight - 38)
        .strokeColor(colors.line).lineWidth(0.7).stroke();
    text(doc, "PreBana Cosmetics — Software Invoice", margin, pageHeight - 29, {
        size: 8,
        color: colors.muted
    });
    text(doc, `Page ${pageNumber}`, pageWidth - margin - 45, pageHeight - 29, {
        size: 8,
        color: colors.muted,
        width: 45,
        align: "right"
    });
}

function drawLetterhead(doc){
    doc.rect(0, 0, pageWidth, 104).fill(colors.navy);
    doc.rect(0, 104, pageWidth, 5).fill(colors.rose);

    const logoPath = path.resolve(__dirname, "..", "public", "uploads", "logo", "preLogo.jpeg");
    if (fs.existsSync(logoPath)){
        doc.save();
        doc.roundedRect(margin, 22, 60, 60, 4).clip();
        doc.image(logoPath, margin, 22, { width: 60, height: 60, fit: [60, 60], align: "center", valign: "center" });
        doc.restore();
    }

    text(doc, "PREBANA COSMETICS", margin + 76, 28, {
        size: 16,
        bold: true,
        color: colors.white,
        characterSpacing: 0.8
    });
    text(doc, "Retail & e-commerce software solution", margin + 76, 52, {
        size: 9,
        color: "#DCCFD4"
    });

    text(doc, "INVOICE", pageWidth - margin - 130, 31, {
        size: 20,
        bold: true,
        color: colors.white,
        width: 130,
        align: "right"
    });
    text(doc, "FEATURE SCHEDULE INCLUDED", pageWidth - margin - 170, 58, {
        size: 7.5,
        bold: true,
        color: "#E5CED7",
        width: 170,
        align: "right",
        characterSpacing: 0.5
    });
}

function drawField(doc, label, x, y, width, height = 48){
    doc.roundedRect(x, y, width, height, 3).fillAndStroke(colors.pale, colors.line);
    text(doc, label.toUpperCase(), x + 10, y + 9, {
        size: 7.2,
        bold: true,
        color: colors.roseDark,
        characterSpacing: 0.35
    });
    doc.moveTo(x + 10, y + height - 10).lineTo(x + width - 10, y + height - 10)
        .strokeColor("#CABBC1").lineWidth(0.5).stroke();
}

function drawSectionTitle(doc, title, y){
    text(doc, title, margin, y, {
        size: 11,
        bold: true,
        color: colors.navy
    });
    doc.moveTo(margin + 72, y + 7).lineTo(pageWidth - margin, y + 7)
        .strokeColor(colors.rose).lineWidth(1).stroke();
}

const doc = new PDFDocument({
    size: "A4",
    margins: { top: 44, bottom: 44, left: margin, right: margin },
    info: {
        Title: "PreBana Software Invoice",
        Author: "PreBana Cosmetics",
        Subject: "Software sale and implementation invoice"
    }
});

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
doc.pipe(fs.createWriteStream(outputPath));

drawLetterhead(doc);

let y = 130;
drawField(doc, "Invoice number", margin, y, 145);
drawField(doc, "Invoice date", margin + 153, y, 145);
drawField(doc, "Payment terms", margin + 306, y, contentWidth - 306);

y = 190;
drawField(doc, "Bill to / customer", margin, y, contentWidth * 0.58);
drawField(doc, "Customer reference", margin + contentWidth * 0.58 + 8, y, contentWidth * 0.42 - 8);

y = 250;
drawSectionTitle(doc, "Project scope", y);
text(doc, "Supply and implementation of a complete PreBana cosmetics retail, point-of-sale, and e-commerce software system.",
    margin, y + 22, { size: 9.2, color: colors.ink, width: contentWidth, lineGap: 2 });

const tableTop = 300;
const descriptionWidth = 386;
const priceWidth = 121;
doc.rect(margin, tableTop, contentWidth, 34).fill(colors.navy);
text(doc, "DESCRIPTION", margin + 12, tableTop + 11, {
    size: 8,
    bold: true,
    color: colors.white,
    characterSpacing: 0.6
});
text(doc, "PRICE", margin + descriptionWidth + 12, tableTop + 11, {
    size: 8,
    bold: true,
    color: colors.white,
    width: priceWidth - 24,
    align: "right",
    characterSpacing: 0.6
});

let rowY = tableTop + 34;
const rowHeight = 84;
doc.rect(margin, rowY, contentWidth, rowHeight).fillAndStroke(colors.white, colors.line);
doc.moveTo(margin + descriptionWidth, rowY).lineTo(margin + descriptionWidth, rowY + rowHeight)
    .strokeColor(colors.line).lineWidth(0.7).stroke();

text(doc, "Complete PreBana Software Package", margin + 12, rowY + 14, {
    size: 10.5,
    bold: true,
    color: colors.roseDark
});
text(doc,
    "Includes the storefront, customer accounts, point of sale, M-Pesa payments, administrator and staff management, inventory, reporting, and deployment-ready platform.",
    margin + 12,
    rowY + 34,
    { size: 8.5, color: colors.ink, width: descriptionWidth - 24, lineGap: 3 }
);
text(doc, "—", margin + descriptionWidth + 12, rowY + 28, {
    size: 12,
    bold: true,
    color: colors.muted,
    width: priceWidth - 24,
    align: "right"
});

rowY += rowHeight + 8;
doc.rect(margin, rowY, contentWidth, 28).fill(colors.soft);
text(doc, "Implementation, configuration and feature schedule", margin + 12, rowY + 9, {
    size: 8.5,
    color: colors.ink,
    width: descriptionWidth - 24
});
text(doc, "—", margin + descriptionWidth + 12, rowY + 8, {
    size: 10,
    bold: true,
    color: colors.muted,
    width: priceWidth - 24,
    align: "right"
});

const totalsTop = 466;
text(doc, "Notes", margin, totalsTop, { size: 10, bold: true, color: colors.navy });
text(doc,
    "Final prices, taxes, payment milestones, license terms, hosting charges, support, training, and data migration should be agreed in writing before signature.",
    margin,
    totalsTop + 19,
    { size: 8.2, color: colors.muted, width: 330, lineGap: 2 }
);

const totalsX = 390;
doc.roundedRect(totalsX, totalsTop - 5, 161, 88, 3).fillAndStroke(colors.pale, colors.line);
text(doc, "Subtotal", totalsX + 12, totalsTop + 10, { size: 8.5, color: colors.muted, width: 78 });
text(doc, "—", totalsX + 92, totalsTop + 9, { size: 9.5, bold: true, color: colors.ink, width: 55, align: "right" });
doc.moveTo(totalsX + 12, totalsTop + 31).lineTo(totalsX + 149, totalsTop + 31).strokeColor(colors.line).stroke();
text(doc, "Tax", totalsX + 12, totalsTop + 38, { size: 8.5, color: colors.muted, width: 78 });
text(doc, "—", totalsX + 92, totalsTop + 37, { size: 9.5, bold: true, color: colors.ink, width: 55, align: "right" });
doc.moveTo(totalsX + 12, totalsTop + 59).lineTo(totalsX + 149, totalsTop + 59).strokeColor(colors.rose).lineWidth(1).stroke();
text(doc, "TOTAL", totalsX + 12, totalsTop + 68, { size: 9, bold: true, color: colors.navy, width: 78 });
text(doc, "—", totalsX + 92, totalsTop + 66, { size: 12, bold: true, color: colors.roseDark, width: 55, align: "right" });

const acceptY = 610;
drawSectionTitle(doc, "Acceptance", acceptY);
drawField(doc, "Authorized seller / signature", margin, acceptY + 22, 245, 58);
drawField(doc, "Customer / signature", margin + 262, acceptY + 22, 245, 58);
text(doc, "Date: ____________________", margin + 8, acceptY + 70, { size: 8, color: colors.muted });
text(doc, "Date: ____________________", margin + 270, acceptY + 70, { size: 8, color: colors.muted });

drawFooter(doc, doc.pageNumber);

doc.addPage();
drawLetterhead(doc);
text(doc, "Detailed feature schedule", margin, 132, {
    size: 15,
    bold: true,
    color: colors.navy
});
text(doc, "Included software capabilities", margin, 154, {
    size: 8.5,
    color: colors.muted
});

const cardWidth = 166;
const cardHeight = 94;
const columnGap = 10;
const rowGap = 8;
let featureY = 178;

featureGroups.forEach((group, groupIndex) => {
    const column = groupIndex % 3;
    const row = Math.floor(groupIndex / 3);
    const x = margin + column * (cardWidth + columnGap);
    const yPos = featureY + row * (cardHeight + rowGap);

    doc.roundedRect(x, yPos, cardWidth, cardHeight, 4).fillAndStroke(
        groupIndex % 2 === 0 ? colors.white : colors.soft,
        colors.line
    );
    doc.roundedRect(x, yPos, cardWidth, 24, 4).fill(colors.roseDark);
    doc.rect(x, yPos + 14, cardWidth, 10).fill(colors.roseDark);
    text(doc, group.title, x + 8, yPos + 7, {
        size: 7.2,
        bold: true,
        color: colors.white,
        width: cardWidth - 16
    });

    let itemY = yPos + 29;
    group.items.forEach((item) => {
        text(doc, "•", x + 7, itemY, { size: 6.8, bold: true, color: colors.rose });
        text(doc, item, x + 16, itemY, { size: 6.45, color: colors.ink, width: cardWidth - 22, lineGap: 0 });
        itemY += 10.5;
    });
});

drawFooter(doc, doc.pageNumber);
doc.end();

console.log(outputPath);
