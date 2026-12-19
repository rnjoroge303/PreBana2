const { getDb } = require("../db/db");

async function collection(name){
    const db = await getDb();
    return db.collection(name);
}

function cleanText(value, maxLength){
    return String(value || "").trim().slice(0, maxLength);
}

async function listPromotions(){
    const promos = await collection("promotions");
    return (await promos.find({}).sort({ createdAt: -1 }).toArray())
        .map((promo) => ({
            id: String(promo._id),
            code: String(promo.code),
            type: promo.type === "fixed" ? "fixed" : "percent",
            value: Number(promo.value) || 0,
            active: promo.active !== false,
            expiresAt: promo.expiresAt || null,
            createdAt: promo.createdAt || null
        }));
}

async function savePromotions(promotions){
    const promos = await collection("promotions");
    await promos.deleteMany({});
    const normalized = (Array.isArray(promotions) ? promotions : []).map((item) => ({
        code: cleanText(item.code, 20).toUpperCase(),
        type: item.type === "fixed" ? "fixed" : "percent",
        value: Number(item.value),
        active: item.active !== false,
        expiresAt: item.expiresAt || null,
        createdAt: new Date().toISOString()
    })).filter((item) => item.code && Number.isFinite(item.value) && item.value > 0);
    if (normalized.length){
        await promos.insertMany(normalized.map((item) => ({ ...item, _id: item.code })));
    }
    return listPromotions();
}

async function validatePromotion(code, subtotal){
    const promos = await collection("promotions");
    const promo = await promos.findOne({ _id: cleanText(code, 20).toUpperCase() });
    if (!promo || promo.active === false) return { valid: false, message: "This promo code is not active." };
    if (promo.expiresAt && new Date(promo.expiresAt).getTime() < Date.now()) return { valid: false, message: "This promo code has expired." };
    const discount = promo.type === "fixed"
        ? Math.min(Number(subtotal), Number(promo.value))
        : Math.min(Number(subtotal), Math.round(Number(subtotal) * Number(promo.value) / 100));
    return { valid: true, code: promo.code, discount: Math.max(0, discount), type: promo.type, value: Number(promo.value) };
}

async function listReviews(productId){
    const reviews = await collection("productReviews");
    return (await reviews.find({ productId: String(productId), approved: true }).sort({ createdAt: -1 }).toArray())
        .map((review) => ({
            id: String(review._id),
            productId: String(review.productId),
            rating: Number(review.rating),
            title: review.title || "",
            comment: review.comment || "",
            authorName: review.authorName || "PreBana customer",
            createdAt: review.createdAt
        }));
}

async function addReview(input){
    const productId = cleanText(input.productId, 64);
    const rating = Number(input.rating);
    const comment = cleanText(input.comment, 500);
    if (!productId) throw new Error("Choose a valid product.");
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new Error("Choose a rating from 1 to 5.");
    if (!comment) throw new Error("Write a short review.");
    const reviews = await collection("productReviews");
    const id = `${productId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const review = {
        _id: id,
        productId,
        rating,
        title: cleanText(input.title, 80),
        comment,
        authorId: cleanText(input.authorId, 64),
        authorName: cleanText(input.authorName, 80) || "PreBana customer",
        approved: true,
        createdAt: new Date().toISOString()
    };
    await reviews.insertOne(review);
    return { id, rating, title: review.title, comment, authorName: review.authorName, createdAt: review.createdAt };
}

async function listAddresses(userId){
    const addresses = await collection("customerAddresses");
    const document = await addresses.findOne({ _id: cleanText(userId, 64) });
    return Array.isArray(document?.addresses) ? document.addresses : [];
}

async function saveAddress(userId, input){
    const label = cleanText(input.label, 40);
    const name = cleanText(input.name, 100);
    const phone = cleanText(input.phone, 20);
    const county = cleanText(input.county, 60);
    const address = cleanText(input.address, 300);
    if (!label || !name || !phone || !county || !address) throw new Error("Complete all address fields.");
    const addresses = await collection("customerAddresses");
    const existing = await addresses.findOne({ _id: cleanText(userId, 64) });
    const current = Array.isArray(existing?.addresses) ? existing.addresses : [];
    const id = cleanText(input.id, 64);
    const entry = { id: id || `address-${Date.now()}`, label, name, phone, county, address, updatedAt: new Date().toISOString() };
    const next = id
        ? current.map((item) => item.id === id ? entry : item)
        : [...current, entry].slice(-20);
    await addresses.updateOne(
        { _id: cleanText(userId, 64) },
        { $set: { addresses: next, updatedAt: new Date().toISOString() } },
        { upsert: true }
    );
    return next;
}

async function deleteAddress(userId, addressId){
    const addresses = await collection("customerAddresses");
    const existing = await addresses.findOne({ _id: cleanText(userId, 64) });
    const current = Array.isArray(existing?.addresses) ? existing.addresses : [];
    const next = current.filter((item) => item.id !== cleanText(addressId, 64));
    await addresses.updateOne({ _id: cleanText(userId, 64) }, { $set: { addresses: next } });
    return next;
}

module.exports = {
    addReview,
    deleteAddress,
    listAddresses,
    listPromotions,
    listReviews,
    saveAddress,
    savePromotions,
    validatePromotion
};
