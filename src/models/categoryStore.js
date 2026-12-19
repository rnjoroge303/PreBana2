const { getDb } = require("../db/db");

const defaults = [
    { id: "featured", name: "Featured", subcategories: [] },
    { id: "hair", name: "Hair care", subcategories: [] },
    { id: "face", name: "Face care", subcategories: [] },
    { id: "body", name: "Body care", subcategories: [] },
    { id: "baby", name: "Baby care", subcategories: [] },
    { id: "nails", name: "Nail care", subcategories: [] },
    { id: "mens", name: "Men's care", subcategories: [] }
];

async function getCollection(){
    const db = await getDb();
    return db.collection("productCategories");
}

function normalizeCategory(value){
    const name = String(value?.name || "").trim();
    if (!name) return null;
    const id = String(value?.id || name)
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 50);
    const subcategories = [...new Set((Array.isArray(value?.subcategories) ? value.subcategories : [])
        .map((item) => String(item).trim())
        .filter(Boolean))]
        .slice(0, 30);
    return id ? { id, name: name.slice(0, 60), subcategories } : null;
}

async function readCategories(){
    const collection = await getCollection();
    const documents = await collection.find({}).sort({ name: 1 }).toArray();
    if (!documents.length) return defaults;
    return documents.map((item) => normalizeCategory(item)).filter(Boolean);
}

async function saveCategories(categories){
    const normalized = [...new Map((Array.isArray(categories) ? categories : [])
        .map(normalizeCategory)
        .filter(Boolean)
        .map((item) => [item.id, item])).values()];
    if (!normalized.length) throw new Error("Add at least one category.");
    const collection = await getCollection();
    await collection.deleteMany({});
    await collection.insertMany(normalized);
    return normalized;
}

module.exports = { readCategories, saveCategories };
