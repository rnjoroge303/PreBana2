require('dotenv').config();

const express = require('express');
const path = require('path');
const authController = require(path.join(__dirname, 'src', 'controllers', 'authController'));
const {
  handleMpesaCallback,
  handleMpesaC2BConfirmation,
  handleMpesaC2BValidation
} = require(path.join(__dirname, 'src', 'controllers', 'callbackurl'));
const { runC2bPullReconciliation } = require(path.join(__dirname, 'src', 'controllers', 'mpesaPullController'));
const mainRoutes = require(path.join(__dirname, 'src', 'routes', 'mainRoutes'));
const port = Number(process.env.PORT) || 8080;

const app = express();
const views = [
  path.join(__dirname, 'src', 'views'),
  path.join(__dirname, 'src', 'views', 'client'),
  path.join(__dirname, 'src', 'views', 'client', 'includes'),
  path.join(__dirname, 'src', 'views', 'admin'),
  path.join(__dirname, 'src', 'views', 'admin', 'includes'),
];
// app set and use
app.set('view engine', 'ejs');
app.set('views', views);
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '64kb' }));
app.use(express.urlencoded({ extended: true, limit: '32kb' }));
app.get('/api/cron/c2b-pull', runC2bPullReconciliation);
app.post('/api/mpesa/callback', handleMpesaCallback);
app.post('/api/c2b/validation', handleMpesaC2BValidation);
app.post('/api/c2b/confirmation', handleMpesaC2BConfirmation);
app.use('/pre', mainRoutes);
app.get('/', (req, res) => res.status(200).redirect('/pre/store'));
app.use((req, res) => res.status(404).render('404.ejs'));

if (require.main === module) {
  authController.initializeUserStore()
    .then(() => {
      app.listen(port);
    })
    .catch((error) => {
      console.error('Unable to initialize user store:', error.message);
      process.exitCode = 1;
    });
}

module.exports = app;