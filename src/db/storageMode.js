function isVercelDeployment(){
    return (Boolean(process.env.VERCEL) && process.env.VERCEL !== "0")
        || ["production", "preview", "development"].includes(process.env.VERCEL_ENV);
}

function usesBlobStorage(){
    return isVercelDeployment() || Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

module.exports = { isVercelDeployment, usesBlobStorage };
