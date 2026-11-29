function usesVercelStorage(){
    return (Boolean(process.env.VERCEL) && process.env.VERCEL !== "0")
        || ["production", "preview", "development"].includes(process.env.VERCEL_ENV);
}

module.exports = { usesVercelStorage };
