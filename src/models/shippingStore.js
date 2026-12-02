const { getDb } = require("../db/db");

const defaultRates = { Nairobi: 200 };
const shippingDocumentId = "default";

const COUNTIES = [
    "Baringo", "Bomet", "Bungoma", "Busia", "Elgeyo-Marakwet", "Embu", "Garissa",
    "Homa Bay", "Isiolo", "Kajiado", "Kakamega", "Kericho", "Kiambu", "Kilifi",
    "Kirinyaga", "Kisii", "Kisumu", "Kitui", "Kwale", "Laikipia", "Lamu",
    "Machakos", "Makueni", "Mandera", "Marsabit", "Meru", "Migori", "Mombasa",
    "Murang'a", "Nairobi", "Nakuru", "Nandi", "Narok", "Nyamira", "Nyandarua",
    "Nyeri", "Samburu", "Siaya", "Taita-Taveta", "Tana River", "Tharaka-Nithi",
    "Trans Nzoia", "Turkana", "Uasin Gishu", "Vihiga", "Wajir", "West Pokot"
];

function normalizeRates(value){
    const source = value && typeof value === "object" ? value : {};
    const rates = {};
    for (const county of COUNTIES){
        const fee = Number(source[county]);
        rates[county] = Number.isFinite(fee) && fee >= 0 ? Math.round(fee * 100) / 100 : 0;
    }
    return rates;
}

async function getShippingCollection(){
    const db = await getDb();
    const collection = db.collection("shippingConfig");
    await collection.updateOne(
        { _id: shippingDocumentId },
        { $setOnInsert: { rates: normalizeRates(defaultRates) } },
        { upsert: true }
    );
    return collection;
}

async function readRates(){
    const collection = await getShippingCollection();
    const document = await collection.findOne({ _id: shippingDocumentId });
    if (!document){
        throw new Error("Shipping rates are missing from the database.");
    }
    return normalizeRates(document.rates);
}

async function updateRates(input){
    const rates = normalizeRates(input);
    const collection = await getShippingCollection();
    await collection.updateOne(
        { _id: shippingDocumentId },
        { $set: { rates } },
        { upsert: true }
    );
    return rates;
}

module.exports = { COUNTIES, normalizeRates, readRates, updateRates };
