const { usesVercelStorage } = require("../db/storageMode");

const shippingBlobPath = "shipping/rates.json";
const defaultRates = { Nairobi: 200 };
let initialization;

const COUNTIES = [
    "Baringo", "Bomet", "Bungoma", "Busia", "Elgeyo-Marakwet", "Embu", "Garissa",
    "Homa Bay", "Isiolo", "Kajiado", "Kakamega", "Kericho", "Kiambu", "Kilifi",
    "Kirinyaga", "Kisii", "Kisumu", "Kitui", "Kwale", "Laikipia", "Lamu",
    "Machakos", "Makueni", "Mandera", "Marsabit", "Meru", "Migori", "Mombasa",
    "Murang'a", "Nairobi", "Nakuru", "Nandi", "Narok", "Nyamira", "Nyandarua",
    "Nyeri", "Samburu", "Siaya", "Taita-Taveta", "Tana River", "Tharaka-Nithi",
    "Trans Nzoia", "Turkana", "Uasin Gishu", "Vihiga", "Wajir", "West Pokot"
];

function getPool() {
    return require("../db/db");
}

function normalizeRates(value) {
    const source = value && typeof value === "object" ? value : {};
    const rates = {};
    for (const county of COUNTIES) {
        const fee = Number(source[county]);
        rates[county] = Number.isFinite(fee) && fee >= 0 ? Math.round(fee * 100) / 100 : 0;
    }
    return rates;
}

async function readExistingBlobRates() {
    if (!usesVercelStorage()) {
        return null;
    }
    const blob = require("@vercel/blob");
    const result = await blob.list({ prefix: shippingBlobPath, limit: 1 });
    if (!result.blobs.length) {
        return null;
    }
    const response = await fetch(result.blobs[0].downloadUrl);
    if (!response.ok) {
        throw new Error("Could not load existing shipping rates from Vercel Blob.");
    }
    const data = await response.json();
    return normalizeRates(data.rates);
}

async function initialize() {
    const pool = getPool();
    await pool.query(`
        CREATE TABLE IF NOT EXISTS prebana_shipping_config (
            id TINYINT NOT NULL PRIMARY KEY,
            rates JSON NOT NULL
        ) ENGINE=InnoDB
    `);
    await pool.query(`
        CREATE TABLE IF NOT EXISTS prebana_shipping_store_lock (
            id TINYINT NOT NULL PRIMARY KEY,
            seeded TINYINT NOT NULL DEFAULT 0
        ) ENGINE=InnoDB
    `);
    await pool.execute("INSERT IGNORE INTO prebana_shipping_store_lock (id, seeded) VALUES (1, 0)");

    const connection = await pool.getConnection();
    let transactionStarted = false;
    try {
        await connection.beginTransaction();
        transactionStarted = true;
        const [rows] = await connection.execute(
            "SELECT seeded FROM prebana_shipping_store_lock WHERE id = 1 FOR UPDATE"
        );
        if (!Number(rows[0]?.seeded)) {
            const rates = await readExistingBlobRates() || normalizeRates(defaultRates);
            await connection.execute(
                `INSERT INTO prebana_shipping_config (id, rates) VALUES (1, ?)
                 ON DUPLICATE KEY UPDATE rates = VALUES(rates)`,
                [JSON.stringify({ rates })]
            );
            await connection.execute(
                "UPDATE prebana_shipping_store_lock SET seeded = 1 WHERE id = 1"
            );
        }
        await connection.commit();
        transactionStarted = false;
    } catch (error) {
        if (transactionStarted) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                throw new AggregateError(
                    [error, rollbackError],
                    "Shipping storage initialization failed and its transaction could not be rolled back."
                );
            }
        }
        throw error;
    } finally {
        connection.release();
    }
}

async function ensureInitialized() {
    if (!initialization) {
        initialization = initialize().catch((error) => {
            initialization = null;
            throw error;
        });
    }
    await initialization;
}

async function readRates() {
    await ensureInitialized();
    const [rows] = await getPool().execute(
        "SELECT rates FROM prebana_shipping_config WHERE id = 1"
    );
    if (!rows.length) {
        throw new Error("Shipping rates are missing from the database.");
    }
    const value = typeof rows[0].rates === "string" ? JSON.parse(rows[0].rates) : rows[0].rates;
    return normalizeRates(value.rates);
}

async function updateRates(input) {
    const rates = normalizeRates(input);
    await ensureInitialized();
    const connection = await getPool().getConnection();
    let transactionStarted = false;
    try {
        await connection.beginTransaction();
        transactionStarted = true;
        await connection.execute("SELECT id FROM prebana_shipping_store_lock WHERE id = 1 FOR UPDATE");
        await connection.execute(
            `INSERT INTO prebana_shipping_config (id, rates) VALUES (1, ?)
             ON DUPLICATE KEY UPDATE rates = VALUES(rates)`,
            [JSON.stringify({ rates })]
        );
        await connection.commit();
        transactionStarted = false;
        return rates;
    } catch (error) {
        if (transactionStarted) {
            try {
                await connection.rollback();
            } catch (rollbackError) {
                throw new AggregateError(
                    [error, rollbackError],
                    "Shipping rates could not be saved and the transaction could not be rolled back."
                );
            }
        }
        throw error;
    } finally {
        connection.release();
    }
}

module.exports = { COUNTIES, normalizeRates, readRates, updateRates };
