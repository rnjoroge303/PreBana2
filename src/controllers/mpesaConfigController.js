const mpesaConfigStore = require("../models/mpesaConfigStore");
const { registerC2BUrls } = require("../services/mpesaC2bRegistration");
const { registerPullTransactions } = require("../services/mpesaC2bPull");

async function getSettings(req, res, next){
    try{
        res.set("Cache-Control", "no-store");
        return res.json({ settings: await mpesaConfigStore.getPublicSettings() });
    } catch(error){
        return next(error);
    }
}

async function updateSettings(req, res, next){
    try{
        const settings = await mpesaConfigStore.updateSettings(req.body, req.authUser.id);
        return res.json({ success: true, settings });
    } catch(error){
        if (/^(Choose|Enter|Do not enter|MPESA_CONFIG_ENCRYPTION_KEY)/.test(error.message)){
            return res.status(400).json({ error: error.message });
        }
        return next(error);
    }
}

async function registerC2B(req, res, next){
    try{
        const registration = await registerC2BUrls();
        return res.json({ success: true, registration });
    } catch(error){
        if (error.statusCode){
            return res.status(error.statusCode).json({
                error: error.message,
                darajaHttpStatus: error.darajaHttpStatus || null,
                darajaData: error.darajaData || null
            });
        }
        return next(error);
    }
}

async function registerPull(req, res, next){
    try{
        const registration = await registerPullTransactions();
        return res.json({ success: true, registration });
    } catch(error){
        if (error.statusCode){
            return res.status(error.statusCode).json({ error: error.message });
        }
        return next(error);
    }
}

module.exports = { getSettings, registerC2B, registerPull, updateSettings };
