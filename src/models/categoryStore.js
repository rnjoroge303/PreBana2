const { getDb } = require("../db/db");

const defaults = [
    { id: "featured", name: "Featured", subcategories: [] },
    {
        id: "hair",
        name: "Hair care",
        subcategories: [
            "Shampoos & Conditioners",
            "Deep Conditioners & Masks",
            "Leave-In Conditioners & Moisturizers",
            "Hair Oils & Serums",
            "Styling Products",
            "Hair Color & Relaxers",
            "Hair Tools & Accessories"
        ]
    },
    {
        id: "face",
        name: "Face care",
        subcategories: [
            "Cleansers & Makeup Removers",
            "Toners & Mists",
            "Serums & Treatments",
            "Moisturizers & Creams",
            "Sunscreen & SPF",
            "Exfoliators & Masks",
            "Eye & Lip Care"
        ]
    },
    {
        id: "body",
        name: "Body care",
        subcategories: [
            "Shower Gels & Body Washes",
            "Bar Soaps",
            "Bath Soaks & Salts",
            "Intimate Washes",
            "Body Lotions",
            "Body Creams & Butters",
            "Body Oils",
            "Petroleum Jelly & Balms",
            "Body Scrubs",
            "Exfoliating Gloves, Loofahs & Brushes",
            "Roll-On Deodorants",
            "Deodorant Sticks & Gels",
            "Body Sprays & Deodorant Mists",
            "Hand Creams & Lotions",
            "Hand Washes & Sanitizers",
            "Foot Creams & Heel Balms",
            "Foot Scrubs & Pumice Stones",
            "Body Sunscreens & SPF Lotions",
            "After-Sun Lotions & Aloe Gels",
            "Self-Tanners & Bronzers",
            "Stretch Mark & Firming Creams",
            "Body Acne & Blemish Treatments",
            "Hair Removal & Shaving"
        ]
    },
    {
        id: "baby",
        name: "Baby care",
        subcategories: [
            "Baby Bath & Cleansing",
            "Baby Lotions, Oils & Creams",
            "Diaper Care",
            "Baby Grooming & Health",
            "Baby Sun & Laundry Care"
        ]
    },
    {
        id: "nails",
        name: "Nail care",
        subcategories: [
            "Nail Polish & Gels",
            "Nail Treatments & Strengtheners",
            "Nail Polish Removers",
            "Nail Extensions & Press-Ons",
            "Manicure & Pedicure Tools"
        ]
    },
    {
        id: "mens",
        name: "Men's care",
        subcategories: [
            "Beard & Shaving",
            "Men's Body & Hygiene",
            "Men's Face Care",
            "Men's Hair & Grooming",
            "Men's Fragrances"
        ]
    }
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
    const categories = documents.map((item) => normalizeCategory(item)).filter(Boolean);
    const aliasIds = {
        "face care": "face",
        "hair care": "hair",
        "nail care": "nails",
        "baby care": "baby",
        "men's care": "mens",
        "mens care": "mens",
        "body care": "body"
    };
    for (const defaultCategory of defaults){
        let index = categories.findIndex((category) => category.id === defaultCategory.id);
        if (index < 0){
            index = categories.findIndex((category) =>
                aliasIds[String(category.name).trim().toLowerCase()] === defaultCategory.id
            );
        }
        if (index >= 0 && defaultCategory.subcategories.length){
            const existing = categories[index];
            categories[index] = {
                ...existing,
                id: defaultCategory.id,
                name: defaultCategory.name,
                subcategories: [...new Set([
                    ...defaultCategory.subcategories,
                    ...(existing.subcategories || [])
                ])].slice(0, 50)
            };
        }
    }
    return categories;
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
