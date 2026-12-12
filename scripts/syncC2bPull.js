require("dotenv").config();

const { syncPullTransactions } = require("../src/services/mpesaC2bPull");

syncPullTransactions()
    .then((result) => {
        console.info("[M-Pesa C2B] Pull sync completed.", result);
    })
    .catch((error) => {
        console.error("[M-Pesa C2B] Pull sync failed.", {
            statusCode: error.statusCode || 500,
            message: error.message
        });
        process.exitCode = 1;
    });
