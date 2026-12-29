const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const productStore = require("../models/productStore");
const categoryStore = require("../models/categoryStore");
const { verifyRequestUser } = require("../middleware/auth");
const { usesBlobStorage } = require("../db/storageMode");
const { calculateProductPricing, validateSaleDiscount } = require("../services/productPricing");

const uploadDirectory = path.join(__dirname, "..", "..", "public", "uploads", "products");
const imageExtensions = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/avif": ".avif"
};
let writeQueue = Promise.resolve();

function generateProductId(products = []){
    const existingIds = new Set(products.map((product) => product.id));
    let productId;

    do{
        const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
        const suffix = crypto.randomBytes(3).toString("hex").toUpperCase();
        productId = `PB-${date}-${suffix}`;
    } while (existingIds.has(productId));

    return productId;
}

async function readProducts(){
    return (await productStore.readProducts()).map((product) => ({
        ...product,
        ...calculateProductPricing(product)
    }));
}

async function removeUploadedFiles(files){
    await Promise.all((files || [])
        .filter((file) => file.path)
        .map((file) => fs.unlink(file.path).catch(() => {})));
}

async function removeBlobImages(images){
    const blobImages = (images || []).filter((image) => image.storage === "vercel-blob");
    if (!blobImages.length){
        return;
    }
    try{
        const { del } = require("@vercel/blob");
        await del(blobImages.map((image) => image.url));
    } catch(error){
        console.error("[Product images] Could not delete uploaded Vercel Blob images:", error.message);
    }
}

async function removeUnreferencedUploads(previousImages, products){
    const referencedImages = new Set(products.flatMap((product) => (product.images || []).map((image) => image.url)));
    const obsoleteImages = (previousImages || []).filter((image) =>
        !referencedImages.has(image.url)
        && (image.url.startsWith("/uploads/products/") || image.storage === "vercel-blob")
    );
    const obsoleteBlobImages = obsoleteImages.filter((image) => image.storage === "vercel-blob");
    await removeBlobImages(obsoleteBlobImages);
    const obsoleteLocalImages = usesBlobStorage()
        ? []
        : obsoleteImages.filter((image) => image.url.startsWith("/uploads/products/"));
    await Promise.all(obsoleteLocalImages.map((image) => {
        const filename = path.basename(image.url);
        return fs.unlink(path.join(uploadDirectory, filename)).catch(() => {});
    }));
}

async function isValidImageFile(file){
    let bytes;
    if (Buffer.isBuffer(file.buffer)){
        bytes = file.buffer.subarray(0, 12);
    } else {
        const handle = await fs.open(file.path, "r");
        try{
            const header = Buffer.alloc(12);
            const { bytesRead } = await handle.read(header, 0, header.length, 0);
            bytes = header.subarray(0, bytesRead);
        } finally{
            await handle.close();
        }
    }

    if (file.mimetype === "image/jpeg"){
        return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    }
    if (file.mimetype === "image/png"){
        return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    }
    if (file.mimetype === "image/webp"){
        return bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
    }
    if (file.mimetype === "image/avif"){
        return bytes.length >= 12 && bytes.toString("ascii", 4, 8) === "ftyp" && ["avif", "avis"].includes(bytes.toString("ascii", 8, 12));
    }
    return false;
}

async function storeUploadedFiles(files, alt){
    if (!files.length){
        return [];
    }
    if (!usesBlobStorage()){
        return files.map((file) => ({
            url: `/uploads/products/${file.filename}`,
            alt
        }));
    }

    const { put } = require("@vercel/blob");
    const storedImages = [];
    try{
        for (const file of files){
            const extension = imageExtensions[file.mimetype];
            const blob = await put(
                `products/${crypto.randomUUID()}${extension}`,
                file.buffer,
                { access: "public", contentType: file.mimetype }
            );
            storedImages.push({
                url: blob.url,
                alt,
                storage: "vercel-blob"
            });
        }
        return storedImages;
    } catch(error){
        await removeBlobImages(storedImages);
        throw error;
    }
}

function queueProductChange(change, inventoryOperation = null){
    const writeOperation = writeQueue.then(async () => {
        const result = await productStore.changeProducts(change, inventoryOperation);
        if (result.previousImages){
            await removeUnreferencedUploads(result.previousImages, result.products);
        }
        return result;
    });

    writeQueue = writeOperation.catch(() => {});
    return writeOperation;
}

async function saveProduct(product){
    const result = await queueProductChange((products) => {
        if (products.some((existing) => existing.id === product.id)){
            product.id = generateProductId(products);
        }
        products.unshift(product);
        return { product };
    });
    return result.productsCount;
}

async function updateProductRecord(productId, updates){
    return queueProductChange((products) => {
        const productIndex = products.findIndex((product) => product.id === productId);
        if (productIndex < 0){
            return { notFound: true, skipWrite: true };
        }
        const previousProduct = products[productIndex];
        const product = {
            ...previousProduct,
            ...updates,
            images: updates.images.map((image) => {
                const previousImage = (previousProduct.images || []).find((entry) => entry.url === image.url);
                return previousImage?.storage
                    ? { ...image, storage: previousImage.storage }
                    : image;
            }),
            id: previousProduct.id,
            updatedAt: new Date().toISOString()
        };
        products[productIndex] = product;
        return { product, previousImages: previousProduct.images || [] };
    });
}

async function deleteProductRecord(productId){
    return queueProductChange((products) => {
        const productIndex = products.findIndex((product) => product.id === productId);
        if (productIndex < 0){
            return { notFound: true, skipWrite: true };
        }
        const [product] = products.splice(productIndex, 1);
        return { product, previousImages: product.images || [] };
    });
}

function prepareStockItems(products, items){
    const orderProducts = [];
    for (const item of items){
        const product = products.find((entry) => entry.id === item.productId);
        if (!product){
            return { error: "A product in your bag is no longer available." };
        }
        const variants = Array.isArray(product.variants) ? product.variants : [];
        const variant = item.variantId
            ? variants.find((entry) => entry.id === item.variantId)
            : null;
        if (variants.length && !variant){
            return { error: `Choose an available option for ${product.name}.` };
        }
        if (item.variantId && !variant){
            return { error: `That option for ${product.name} is no longer available.` };
        }
        const inventory = variant || product;
        if (item.quantity > inventory.stock){
            return { error: `${product.name}${variant ? ` - ${variant.name}` : ""} has only ${inventory.stock} available.` };
        }
        orderProducts.push({ product, variant, inventory, quantity: item.quantity });
    }

    return {
        orderProducts,
        itemsForOrder: orderProducts.map(({ product, variant, quantity }) => {
            const price = Number(variant?.price ?? product.price);
            const pricing = calculateProductPricing({ ...product, price });
            return {
                productId: product.id,
                ...(variant ? { variantId: variant.id, variantName: variant.name } : {}),
                name: variant ? `${product.name} - ${variant.name}` : product.name,
                quantity,
                regularUnitPrice: price,
                unitPrice: pricing.salePrice,
                productDiscount: pricing.saleDiscountAmount * quantity,
                regularLineTotal: price * quantity,
                lineTotal: pricing.salePrice * quantity
            };
        })
    };
}

async function checkStock(items){
    return queueProductChange((products) => {
        const result = prepareStockItems(products, items);
        return result.error
            ? { error: result.error, skipWrite: true }
            : { itemsForOrder: result.itemsForOrder, skipWrite: true };
    });
}

async function reserveStock(items){
    return queueProductChange((products) => {
        const result = prepareStockItems(products, items);
        if (result.error){
            return { error: result.error, skipWrite: true };
        }
        result.orderProducts.forEach(({ product, variant, inventory, quantity }) => {
            inventory.stock -= quantity;
            if (variant) product.stock -= quantity;
        });
        return { itemsForOrder: result.itemsForOrder };
    });
}

async function reserveStockForOrder(orderId, items){
    return queueProductChange((products) => {
        const result = prepareStockItems(products, items);
        if (result.error){
            return { error: result.error, skipWrite: true };
        }
        result.orderProducts.forEach(({ product, variant, inventory, quantity }) => {
            inventory.stock -= quantity;
            if (variant) product.stock -= quantity;
        });
        return { itemsForOrder: result.itemsForOrder };
    }, { orderId: String(orderId), action: "reserve" });
}

async function restoreStock(items){
    return queueProductChange((products) => {
        items.forEach((item) => {
            const product = products.find((entry) => entry.id === item.productId);
            if (product){
                const variant = (product.variants || []).find((entry) => entry.id === item.variantId);
                if (variant){
                    variant.stock += item.quantity;
                    product.stock += item.quantity;
                } else if (!Array.isArray(product.variants) || !product.variants.length){
                    product.stock += item.quantity;
                }
            }
        });
        return {};
    });
}

async function restoreStockForOrder(orderId, items){
    return queueProductChange((products) => {
        items.forEach((item) => {
            const product = products.find((entry) => entry.id === item.productId);
            if (product){
                const variant = (product.variants || []).find((entry) => entry.id === item.variantId);
                if (variant){
                    variant.stock += item.quantity;
                    product.stock += item.quantity;
                } else if (!Array.isArray(product.variants) || !product.variants.length){
                    product.stock += item.quantity;
                }
            }
        });
        return {};
    }, { orderId: String(orderId), action: "restore" });
}

function normalizeImageUrls(value){
    const submitted = Array.isArray(value) ? value : value ? [value] : [];
    return submitted.map((url) => String(url).trim()).filter(Boolean);
}

function parseImageUrl(value){
    if (/^\/uploads\/products\/[a-z0-9-]+\.(?:jpg|jpeg|png|webp|avif)$/i.test(value)){
        return true;
    }
    let parsedUrl;
    try{
        parsedUrl = new URL(value);
    } catch{
        return false;
    }
    return parsedUrl.protocol === "https:" || parsedUrl.protocol === "http:";
}

async function validateProductFields(req, uploadedFiles){
    const name = String(req.body.name || "").trim();
    const category = String(req.body.category || "").trim();
    const subcategoryInput = req.body.subcategories ?? req.body.subcategory;
    const subcategories = [...new Set((Array.isArray(subcategoryInput)
        ? subcategoryInput
        : String(subcategoryInput || "").split(","))
        .map((item) => String(item).trim())
        .filter(Boolean))]
        .slice(0, 30)
        .map((item) => item.slice(0, 60));
    const description = String(req.body.description || "").trim();
    const price = Number(req.body.price);
    const saleType = String(req.body.saleType || "none");
    const saleValue = Number(req.body.saleValue || 0);
    const stock = Number(req.body.stock || 0);
    const variantNames = Array.isArray(req.body.variantName)
        ? req.body.variantName
        : req.body.variantName ? [req.body.variantName] : [];
    const variantPrices = Array.isArray(req.body.variantPrice)
        ? req.body.variantPrice
        : req.body.variantPrice ? [req.body.variantPrice] : [];
    const variantStocks = Array.isArray(req.body.variantStock)
        ? req.body.variantStock
        : req.body.variantStock ? [req.body.variantStock] : [];
    const variantIds = Array.isArray(req.body.variantId)
        ? req.body.variantId
        : req.body.variantId ? [req.body.variantId] : [];
    const variants = variantNames.map((value, index) => ({
        id: String(variantIds[index] || crypto.randomUUID()).trim(),
        name: String(value || "").trim(),
        price: Number(variantPrices[index]),
        stock: Number(variantStocks[index])
    }));
    const imageUrls = normalizeImageUrls(req.body.imageUrls);

    if (!name || name.length > 80){
        return { error: "Enter a product name up to 80 characters." };
    }
    if (!description || description.length > 240){
        return { error: "Enter a product description up to 240 characters." };
    }
    const categories = await categoryStore.readCategories();
    if (!categories.some((entry) => entry.id === category)){
        return { error: "Choose a valid product category." };
    }
    const configuredCategory = categories.find((entry) => entry.id === category);
    const configuredSubcategories = new Set(configuredCategory?.subcategories || []);
    if (subcategories.some((item) => configuredSubcategories.size && !configuredSubcategories.has(item))){
        return { error: "Choose sub-categories from the selected category." };
    }
    if (!variants.length && (!Number.isFinite(price) || price <= 0)){
        return { error: "Enter a price greater than zero." };
    }
    if (variants.length > 30
        || variantPrices.length !== variants.length
        || variantStocks.length !== variants.length
        || variantIds.length && variantIds.length !== variants.length){
        return { error: "Enter complete details for up to 30 product options." };
    }
    if (variants.some((variant) => !variant.name || variant.name.length > 80
        || !variant.id || variant.id.length > 64
        || !Number.isFinite(variant.price) || variant.price <= 0
        || !Number.isInteger(variant.stock) || variant.stock < 0)){
        return { error: "Each product option needs a name, a price above zero, and whole-number stock." };
    }
    if (new Set(variants.map((variant) => variant.id)).size !== variants.length
        || new Set(variants.map((variant) => variant.name.toLowerCase())).size !== variants.length){
        return { error: "Product option names and IDs must be unique." };
    }
    const effectivePrice = variants.length
        ? Math.min(...variants.map((variant) => variant.price))
        : price;
    const effectiveStock = variants.length
        ? variants.reduce((total, variant) => total + variant.stock, 0)
        : stock;
    const saleDiscount = validateSaleDiscount(effectivePrice, saleType, saleValue);
    if (saleDiscount.error){
        return { error: saleDiscount.error };
    }
    if (!variants.length && (!Number.isInteger(stock) || stock < 0)){
        return { error: "Stock must be a whole number of zero or more." };
    }
    if (uploadedFiles.length + imageUrls.length > 6){
        return { error: "Add no more than six images or image links." };
    }
    for (const file of uploadedFiles){
        if (!await isValidImageFile(file)){
            return { error: "An uploaded file is not a valid supported image." };
        }
    }
    if (imageUrls.some((url) => !parseImageUrl(url))){
        return { error: "Image links must be HTTP or HTTPS links, or previously uploaded product images." };
    }
    for (const url of imageUrls){
        if (url.startsWith("/uploads/products/")){
            try{
                await fs.access(path.join(uploadDirectory, path.basename(url)));
            } catch{
                return { error: "An existing uploaded image could not be found." };
            }
        }
    }

    return {
        fields: {
            name,
            category,
            subcategories,
            subcategory: subcategories[0] || "",
            description,
            price: effectivePrice,
            saleType: saleDiscount.saleType,
            saleValue: saleDiscount.saleValue,
            stock: effectiveStock,
            variants,
            images: imageUrls.map((url) => ({ url, alt: name }))
        }
    };
}

async function showStore(req, res, next){
    try{
        const products = (await readProducts()).filter((product) => Number(product.stock) > 0);
        const categories = await categoryStore.readCategories();
        const featured = products.filter((product) =>
            product.featured === true
            || product.onOffer === true
            || String(product.category).toLowerCase() === "featured"
            || (Array.isArray(product.subcategories) && product.subcategories.some((item) =>
                /offer|sale|featured|new arrival/i.test(String(item))
            ))
        );
        const heroProducts = (featured.length ? featured : products).slice(0, 5);
        res.render("home", {
            products,
            categories,
            heroProducts,
            isAuthenticated: Boolean(verifyRequestUser(req, "client"))
        });
    } catch(error){
        next(error);
    }
}

async function showAdmin(req, res, next){
    try{
        const products = await readProducts();
        res.render("dashboard", {
            products,
            productId: generateProductId(products)
        });
    } catch(error){
        next(error);
    }
}

async function createProduct(req, res, next){
    const uploadedFiles = req.files || [];
    let storedImages = [];
    let productSaved = false;
    try{
        const validation = await validateProductFields(req, uploadedFiles);
        if (validation.error){
            await removeUploadedFiles(uploadedFiles);
            return res.status(400).json({ error: validation.error });
        }

        storedImages = await storeUploadedFiles(uploadedFiles, validation.fields.name);
        validation.fields.images = [...storedImages, ...validation.fields.images];
        const products = await readProducts();
        const id = generateProductId(products);
        const product = {
            id,
            ...validation.fields,
            createdAt: new Date().toISOString()
        };

        const productsCount = await saveProduct(product);
        productSaved = true;
        const savedProducts = await readProducts();
        return res.status(201).json({
            product: { ...product, ...calculateProductPricing(product) },
            productsCount,
            nextProductId: generateProductId(savedProducts)
        });
    } catch(error){
        await removeUploadedFiles(uploadedFiles);
        if (!productSaved){
            await removeBlobImages(storedImages);
        }
        return next(error);
    }
}

async function updateProduct(req, res, next){
    const uploadedFiles = req.files || [];
    let storedImages = [];
    let productSaved = false;
    try{
        const validation = await validateProductFields(req, uploadedFiles);
        if (validation.error){
            await removeUploadedFiles(uploadedFiles);
            return res.status(400).json({ error: validation.error });
        }

        storedImages = await storeUploadedFiles(uploadedFiles, validation.fields.name);
        validation.fields.images = [...storedImages, ...validation.fields.images];
        const result = await updateProductRecord(req.params.id, validation.fields);
        if (result.notFound){
            await removeUploadedFiles(uploadedFiles);
            await removeBlobImages(storedImages);
            return res.status(404).json({ error: "Product not found." });
        }
        productSaved = true;
        return res.json({
            product: { ...result.product, ...calculateProductPricing(result.product) },
            productsCount: result.productsCount
        });
    } catch(error){
        await removeUploadedFiles(uploadedFiles);
        if (!productSaved){
            await removeBlobImages(storedImages);
        }
        return next(error);
    }
}

async function updateBulkSaleDiscount(req, res, next){
    try{
        const productIds = [...new Set((Array.isArray(req.body?.productIds) ? req.body.productIds : [])
            .map((id) => String(id).trim())
            .filter(Boolean))];
        const saleType = String(req.body?.saleType || "none");
        const saleValue = Number(req.body?.saleValue || 0);
        if (!productIds.length || productIds.length > 200){
            return res.status(400).json({ error: "Select between 1 and 200 products." });
        }
        const result = await queueProductChange((products) => {
            const selectedProducts = productIds.map((id) => products.find((product) => product.id === id));
            if (selectedProducts.some((product) => !product)){
                return { error: "One or more selected products could not be found.", skipWrite: true };
            }
            const normalizedDiscounts = selectedProducts.map((product) =>
                validateSaleDiscount(product.price, saleType, saleValue)
            );
            const invalidDiscount = normalizedDiscounts.find((discount) => discount.error);
            if (invalidDiscount){
                return { error: invalidDiscount.error, skipWrite: true };
            }
            selectedProducts.forEach((product, index) => {
                product.saleType = normalizedDiscounts[index].saleType;
                product.saleValue = normalizedDiscounts[index].saleValue;
                product.updatedAt = new Date().toISOString();
            });
            return { updatedProductIds: productIds };
        });
        if (result.error){
            return res.status(400).json({ error: result.error });
        }
        return res.json({
            products: result.products
                .filter((product) => productIds.includes(product.id))
                .map((product) => ({ ...product, ...calculateProductPricing(product) })),
            productsCount: result.productsCount
        });
    } catch(error){
        return next(error);
    }
}

async function deleteProduct(req, res, next){
    try{
        const result = await deleteProductRecord(req.params.id);
        if (result.notFound){
            return res.status(404).json({ error: "Product not found." });
        }
        return res.json({ productId: req.params.id, productsCount: result.productsCount });
    } catch(error){
        return next(error);
    }
}

module.exports = {
    createProduct,
    checkStock,
    deleteProduct,
    generateProductId,
    readProducts,
    reserveStockForOrder,
    reserveStock,
    restoreStock,
    restoreStockForOrder,
    showAdmin,
    showStore,
    updateBulkSaleDiscount,
    updateProduct
};
