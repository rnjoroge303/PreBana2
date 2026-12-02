const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { getDb, withMongoTransaction } = require("../db/db");
const { usesVercelStorage } = require("../db/storageMode");

const bundledProductsFile = path.join(__dirname, "..", "data", "data.json");
const uploadDirectory = path.join(__dirname, "..", "..", "public", "uploads", "products");
const imageContentTypes = new Map([
    [".jpg", "image/jpeg"],
    [".jpeg", "image/jpeg"],
    [".png", "image/png"],
    [".webp", "image/webp"],
    [".avif", "image/avif"]
]);
const productStoreId = "main";
let initialization;

function getBlob(){
    return require("@vercel/blob");
}

function toProductDocument(product){
    return { ...product, _id: String(product.id) };
}

function fromProductDocument(document){
    const { _id, ...product } = document;
    return { ...product, id: String(product.id || _id) };
}

async function readBundledProducts(){
    try{
        const contents = await fs.readFile(bundledProductsFile, "utf8");
        const data = JSON.parse(contents);
        return Array.isArray(data) ? data : Array.isArray(data.products) ? data.products : [];
    } catch(error){
        if (error.code === "ENOENT"){
            return [];
        }
        throw error;
    }
}

async function migrateBundledProductImages(products){
    const { put } = getBlob();
    for (const product of products){
        if (!Array.isArray(product.images)){
            continue;
        }
        for (let index = 0; index < product.images.length; index += 1){
            const image = product.images[index];
            const url = typeof image === "string" ? image : image?.url;
            if (!url?.startsWith("/uploads/products/")){
                continue;
            }

            const filename = path.basename(url);
            const extension = path.extname(filename).toLowerCase();
            const contentType = imageContentTypes.get(extension);
            if (!contentType || url !== `/uploads/products/${filename}`){
                throw new Error(`Cannot migrate bundled product image with unsupported path: ${url}`);
            }
            const contents = await fs.readFile(path.join(uploadDirectory, filename));
            const blob = await put(
                `products/${crypto.randomUUID()}${extension}`,
                contents,
                { access: "public", contentType }
            );
            product.images[index] = {
                ...(typeof image === "object" && image ? image : {}),
                url: blob.url,
                alt: typeof image === "object" && image?.alt ? image.alt : product.name,
                storage: "vercel-blob"
            };
        }
    }
}

async function initialize(){
    const db = await getDb();
    const productsCollection = db.collection("products");
    const stateCollection = db.collection("productStoreState");
    await productsCollection.createIndex({ createdAt: -1 });

    try{
        await stateCollection.insertOne({ _id: productStoreId, seeded: false, revision: 0 });
    } catch(error){
        if (error.code !== 11000){
            throw error;
        }
    }

    const state = await stateCollection.findOne({ _id: productStoreId });
    if (state?.seeded){
        return;
    }

    let bundledProducts = [];
    if (!await productsCollection.countDocuments({})){
        bundledProducts = await readBundledProducts();
        if (usesVercelStorage()){
            await migrateBundledProductImages(bundledProducts);
        }
    }

    await withMongoTransaction(async (session) => {
        await stateCollection.updateOne(
            { _id: productStoreId },
            { $inc: { revision: 1 } },
            { session }
        );
        const currentState = await stateCollection.findOne(
            { _id: productStoreId },
            { session }
        );
        if (currentState?.seeded){
            return;
        }
        if (bundledProducts.length && !await productsCollection.countDocuments({}, { session })){
            await productsCollection.insertMany(
                bundledProducts.map(toProductDocument),
                { session }
            );
        }
        await stateCollection.updateOne(
            { _id: productStoreId },
            { $set: { seeded: true } },
            { session }
        );
    });
}

async function ensureInitialized(){
    if (!initialization){
        initialization = initialize().catch((error) => {
            initialization = null;
            throw error;
        });
    }
    await initialization;
}

async function readProducts(){
    await ensureInitialized();
    const db = await getDb();
    const documents = await db.collection("products")
        .find({})
        .sort({ createdAt: -1 })
        .toArray();
    return documents.map(fromProductDocument);
}

async function changeProducts(change, inventoryOperation = null){
    await ensureInitialized();
    return withMongoTransaction(async (session) => {
        const db = await getDb();
        const productsCollection = db.collection("products");
        const operationsCollection = db.collection("inventoryOperations");
        const stateCollection = db.collection("productStoreState");

        await stateCollection.updateOne(
            { _id: productStoreId },
            { $inc: { revision: 1 } },
            { session }
        );
        const products = (await productsCollection.find({}, { session }).toArray())
            .map(fromProductDocument);

        let result;
        let operationStatus;
        if (inventoryOperation){
            const existingOperation = await operationsCollection.findOne(
                { _id: String(inventoryOperation.orderId) },
                { session }
            );
            operationStatus = existingOperation?.status;
            if (inventoryOperation.action === "reserve" && operationStatus === "reserved"){
                result = { alreadyApplied: true, skipWrite: true };
            } else if (inventoryOperation.action === "reserve" && operationStatus === "restored"){
                result = { error: "Inventory for this order has already been returned.", skipWrite: true };
            } else if (inventoryOperation.action === "restore" && operationStatus !== "reserved"){
                result = { alreadyApplied: true, skipWrite: true };
            }
        }
        if (!result){
            result = await change(products);
        }
        if (!result.skipWrite){
            await productsCollection.deleteMany({}, { session });
            if (products.length){
                await productsCollection.insertMany(products.map(toProductDocument), { session });
            }
            if (inventoryOperation){
                await operationsCollection.updateOne(
                    { _id: String(inventoryOperation.orderId) },
                    {
                        $set: {
                            orderId: String(inventoryOperation.orderId),
                            status: inventoryOperation.action === "restore" ? "restored" : "reserved",
                            updatedAt: new Date()
                        }
                    },
                    { upsert: true, session }
                );
            }
        }
        return { ...result, products, productsCount: products.length };
    });
}

module.exports = { changeProducts, readProducts };
