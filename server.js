require('dotenv').config();

const express = require('express');
const session = require('express-session');
const passport = require('passport');
const flash = require('connect-flash');
const MongoStore = require('connect-mongo');
const mongoose = require('mongoose');
const path = require('path');

// Import modules
const connectDB = require('./config/database');
const authRoutes = require('./routes/auth');
const apiRoutes = require('./routes/api');
const packagesRouter = require('./routes/packages');
const paymentRouter = require('./routes/payment');
const externalPaymentsRouter = require('./routes/externalPayments');
const botScriptsRouter = require('./routes/botScripts');
const supportRouter = require('./routes/support');
const userRouter = require('./routes/user');
const smsDeliveryRouter = require('./routes/smsDelivery');
const siteThemeRouter = require('./routes/siteTheme');
const { requireAuth, requireAdmin, getUserFromSession } = require('./middleware/auth');
const { startBillingAutomation } = require('./services/billingAutomation');
const { sendDueScheduledSms, startScheduledSmsAutomation } = require('./services/scheduledSmsAutomation');

const app = express();
const PORT = process.env.PORT || 3000;

async function requireDatabaseForAuth(req, res, next) {
  const isApiRequest = String(req.originalUrl || req.url || '').startsWith('/api/');
  const mongoUri = process.env.MONGODB_URI || '';
  if (!/^mongodb(?:\+srv)?:\/\//i.test(mongoUri)) {
    if (isApiRequest) {
      return res.status(503).json({ success: false, message: 'Database configuration is missing.' });
    }
    req.flash?.('error_msg', '❌ Database haijasanidiwa. Wasiliana na msimamizi.');
    return res.redirect('/login.html?tab=login&error=db');
  }

  try {
    await connectDB();
  } catch (error) {
    console.error('Auth database readiness failed:', error.message);
  }

  if (mongoose.connection.readyState !== 1) {
    if (isApiRequest) {
      return res.status(503).json({ success: false, message: 'Database is unavailable. Try again shortly.' });
    }
    req.flash?.('error_msg', '❌ Database haipatikani kwa sasa. Jaribu tena baada ya muda mfupi.');
    return res.redirect('/login.html?tab=login&error=db');
  }

  next();
}

// ============================================
// 1. CONNECT TO DATABASE (non-fatal for serverless)
// ============================================
connectDB().catch((err) => {
  console.error('❌ DB startup failed:', err);
});
if (!process.env.VERCEL) {
  startBillingAutomation();
  startScheduledSmsAutomation();
}

// ============================================
// 2. PASSPORT CONFIG
// ============================================
require('./config/passport')(passport);

// ============================================
// 3. MIDDLEWARE
// ============================================
// IMEREKEBISHWA: 'trust proxy' imewekwa kuwa true ili kuruhusu Cloudflare/Nginx kupitisha secure cookies vizuri
app.set('trust proxy', true);

app.get(['/api/status', '/api/health'], (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    success: true,
    status: 'ok',
    databaseConfigured: /^mongodb(?:\+srv)?:\/\//i.test(process.env.MONGODB_URI || ''),
    databaseReady: mongoose.connection.readyState === 1,
    environment: process.env.NODE_ENV || 'development'
  });
});

app.get('/', (req, res) => {
  res.redirect('/login.html');
});

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

app.use((req, res, next) => {
  if (req.method !== 'POST') return next();
  const redirect = res.redirect.bind(res);
  res.redirect = (statusOrPath, path) => {
    const target = typeof statusOrPath === 'number' ? path : statusOrPath;
    return redirect(303, target);
  };
  next();
});

const requestBuckets = new Map();
app.use((req, res, next) => {
  if (!(/^\/auth\//.test(req.path) || /^\/api\/payment\//.test(req.path))) return next();
  const key = `${req.ip}:${req.path}`;
  const now = Date.now();
  const bucket = requestBuckets.get(key) || { count: 0, resetAt: now + 60_000 };
  if (now > bucket.resetAt) {
    bucket.count = 0;
    bucket.resetAt = now + 60_000;
  }
  bucket.count += 1;
  requestBuckets.set(key, bucket);
  if (bucket.count > 30) return res.status(429).json({ success: false, error: 'Requests nyingi sana. Jaribu tena baada ya dakika moja.' });
  next();
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

let sessionStore = null;
const mongoUri = process.env.MONGODB_URI || '';
const hasValidMongoUri = /^mongodb(?:\+srv)?:\/\//i.test(mongoUri);
if (hasValidMongoUri) {
  try {
    sessionStore = MongoStore.create({
      mongoUrl: mongoUri,
      collectionName: 'sessions',
      ttl: 24 * 60 * 60,
      autoRemove: 'native',
      touchAfter: 24 * 60 * 60
    });
  } catch (error) {
    console.error('❌ Mongo session store could not be created:', error.message);
  }
}

app.use((req, res, next) => {
  const needsDatabase = /^\/(?:api|auth)(?:\/|$)/.test(req.path) || req.path === '/logout';
  if (!needsDatabase) return next();

  connectDB().then((connection) => {
    if (connection && mongoose.connection.readyState === 1) return next();
    if (req.path.startsWith('/api/')) {
      return res.status(503).json({ success: false, message: 'Database is unavailable. Try again shortly.' });
    }
    return res.redirect('/login.html?tab=login&error=db');
  }).catch((error) => {
    console.error('Database readiness before session failed:', error.message);
    if (req.path.startsWith('/api/')) {
      return res.status(503).json({ success: false, message: 'Database is unavailable. Try again shortly.' });
    }
    return res.redirect('/login.html?tab=login&error=db');
  });
});

// IMEREKEBISHWA: Mipangilio thabiti ya session kwa ajili ya Live Domain (HTTPS)
const isProduction = process.env.NODE_ENV === 'production';
const sessionSecret = process.env.SESSION_SECRET
  || process.env.CRON_SECRET
  || 'mickeypanel-vercel-development-fallback-change-in-production';

if (isProduction && !process.env.SESSION_SECRET) {
  console.warn('⚠️ SESSION_SECRET is not configured. Using fallback session secret; configure a stable secret in Vercel.');
}

app.use(session({
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  rolling: true,
  store: sessionStore || undefined,
  cookie: {
    secure: isProduction, // Itakuwa true kama ipo production na inatumia HTTPS
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 24 * 60 * 60 * 1000 // Saa 24
  }
}));

app.use(flash());
app.use(passport.initialize());
app.use(passport.session());
app.use(getUserFromSession);

// Flash messages middleware
app.use((req, res, next) => {
  res.locals.success_msg = req.flash('success_msg');
  res.locals.error_msg = req.flash('error_msg');
  res.locals.error = req.flash('error');
  res.locals.user = req.user || null;
  next();
});

// ============================================
// 4. ROUTES
// ============================================
app.use(['/auth', '/login', '/login.html', '/api/auth'], requireDatabaseForAuth);
app.use('/', authRoutes);
app.use('/', apiRoutes);
app.use('/api', packagesRouter);
app.use('/api/payment', paymentRouter);
app.use('/api/integration/payments', externalPaymentsRouter);
app.use('/api/sms', smsDeliveryRouter);
app.use('/api/site-theme', siteThemeRouter);
app.use('/api/bot-scripts', botScriptsRouter);
app.use('/api/support', supportRouter);
app.use('/api/user', userRouter);

app.get('/api/cron/scheduled-sms', async (req, res) => {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) return res.status(503).json({ success: false, message: 'CRON_SECRET is not configured.' });
  if (req.headers.authorization !== `Bearer ${cronSecret}`) {
    return res.status(401).json({ success: false, message: 'Unauthorized.' });
  }
  if (!process.env.MONGODB_URI) {
    return res.status(503).json({ success: false, message: 'Database is not configured.' });
  }

  try {
    const connection = await connectDB();
    if (!connection) return res.status(503).json({ success: false, message: 'Database is unavailable.' });
    const processed = await sendDueScheduledSms();
    res.json({ success: true, processed });
  } catch (error) {
    console.error('Scheduled SMS cron failed:', error.message);
    res.status(500).json({ success: false, message: 'Scheduled SMS processing failed.' });
  }
});

// Dashboard (protected)
app.get('/dashboard.html', requireAuth, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'dashboard.html'));
});

app.get('/dashboard/packages', requireAuth, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'dashboard-packages.html'));
});

app.get('/admin/packages', requireAuth, requireAdmin, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.get('/admin.html', requireAuth, requireAdmin, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.get('/admin', requireAuth, requireAdmin, (req, res) => {
  res.redirect('/admin.html');
});

app.use(express.static(path.join(__dirname, 'public')));

app.post('/login.html', (req, res) => {
  res.redirect(303, '/login.html?error=1');
});

// ============================================
// 5. ERROR HANDLER
// ============================================
app.use((err, req, res, next) => {
  const status = Number(err.statusCode || err.status) || 500;
  console.error(`❌ Server Error [${req.method} ${req.path}]:`, err.stack || err);
  if (res.headersSent) return next(err);

  const message = status < 500 || !isProduction
    ? err.message || 'Request failed.'
    : 'Internal server error.';
  res.status(status >= 400 && status < 600 ? status : 500).json({ success: false, message });
});

// ============================================
// 6. START SERVER
// ============================================
if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`🚀 Server running on http://localhost:${PORT}`);
    console.log(`🔗 Login: http://localhost:${PORT}/login.html`);
    console.log(`📊 Dashboard: http://localhost:${PORT}/dashboard.html`);
  });
}

module.exports = app;
