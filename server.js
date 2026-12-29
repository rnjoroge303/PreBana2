require('dotenv').config();

const express = require('express');
const path = require('path');
const authController = require(path.join(__dirname, 'src', 'controllers', 'authController'));
const {
  handleMpesaCallback,
  handleMpesaC2BConfirmation,
  handleMpesaC2BValidation
} = require(path.join(__dirname, 'src', 'controllers', 'callbackurl'));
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
const configuredPublicAppUrl = String(process.env.PUBLIC_APP_URL || '').trim();
let publicAppUrl = '';
if (configuredPublicAppUrl){
  try{
    const parsedPublicAppUrl = new URL(configuredPublicAppUrl);
    if (!['http:', 'https:'].includes(parsedPublicAppUrl.protocol)
      || parsedPublicAppUrl.username
      || parsedPublicAppUrl.password){
      throw new Error('PUBLIC_APP_URL must be an absolute HTTP or HTTPS URL without credentials.');
    }
    publicAppUrl = parsedPublicAppUrl.origin;
  } catch(error){
    throw new Error(`Invalid PUBLIC_APP_URL: ${error.message}`);
  }
}
app.use((req, res, next) => {
  res.locals.publicAppUrl = publicAppUrl;
  next();
});
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '64kb' }));
app.use(express.urlencoded({ extended: true, limit: '32kb' }));
app.post('/api/mpesa/callback', handleMpesaCallback);
app.post('/api/stk/callback', handleMpesaCallback);
app.post('/api/c2b/validation/:token', handleMpesaC2BValidation);
app.post('/api/c2b/validation', handleMpesaC2BValidation);
app.post('/api/c2b/confirmation/:token', handleMpesaC2BConfirmation);
app.post('/api/c2b/confirmation', handleMpesaC2BConfirmation);
app.post('/api/c2b/pull-sync', async (req, res) => {
  const cronSecret = String(process.env.CRON_SECRET || '').trim();
  const authorization = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!cronSecret || authorization !== cronSecret){
    return res.status(401).json({ error: 'Unauthorized scheduled pull sync.' });
  }
  try{
    const { syncPullTransactions } = require('./src/services/mpesaC2bPull');
    const result = await syncPullTransactions();
    return res.status(200).json({ success: true, ...result });
  } catch(error){
    console.error('[M-Pesa C2B] Scheduled pull sync failed.', {
      errorName: error instanceof Error ? error.name : 'UnknownError'
    });
    return res.status(error.statusCode || 500).json({
      error: error.message || 'Could not synchronize Pull Transactions.'
    });
  }
});
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD'){
    return next();
  }
  const [pathname, search] = req.originalUrl.split(/\?(.*)/s);
  const match = /^\/(admin|staff)(\/.*)?$/i.exec(pathname);
  if (!match){
    return next();
  }
  const workspace = match[1].toLowerCase();
  const suffix = match[2] || '';
  let target;
  if (workspace === 'staff' && suffix === '/login'){
    target = '/pre/admin/login';
  } else {
    target = `/pre/${workspace}${suffix}`;
  }
  if (search){
    target += `?${search}`;
  }
  return res.redirect(302, target);
});
app.use('/pre', mainRoutes);
app.get('/', (req, res) => res.status(200).redirect('/pre/store'));
app.use((req, res) => {
  const pathname = String(req.originalUrl || req.path || '').split('?')[0];

  let fallbackUrl = '/pre/store';
  let fallbackLabel = 'Back to store';
  if (/^\/pre\/admin(?:\/|$)/.test(pathname)) {
    fallbackUrl = '/pre/admin';
    fallbackLabel = 'Back to admin dashboard';
  } else if (/^\/pre\/staff(?:\/|$)/.test(pathname)) {
    fallbackUrl = '/pre/staff';
    fallbackLabel = 'Back to staff dashboard';
  } else if (/^\/pre\/orders(?:\/|$)/.test(pathname)) {
    fallbackUrl = '/pre/orders';
    fallbackLabel = 'Back to my orders';
  } else if (/^\/pre\/checkout(?:\/|$)/.test(pathname)) {
    fallbackUrl = '/pre/store';
    fallbackLabel = 'Back to store';
  } else if (/^\/pre\/client(?:\/|$)/.test(pathname)) {
    fallbackUrl = '/pre/store';
    fallbackLabel = 'Back to store';
  }

  return res.status(404).render('404.ejs', { fallbackUrl, fallbackLabel });
});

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