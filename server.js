'use strict';
/**
 * DailyFlow — Personal & Jamia Daily Manager
 * Express 5 + EJS + node:sqlite. Completely separate from any other system.
 */
const path = require('path');
const crypto = require('crypto');

/* .env support (built into Node) — must run BEFORE src/db resolves DATA_DIR,
   otherwise DATA_DIR set in .env would be silently ignored. */
try { process.loadEnvFile(path.join(__dirname, '.env')); } catch (_) { /* no .env — fine */ }

const express = require('express');
const cookieSession = require('cookie-session');
const { usersCount } = require('./src/db');
const H = require('./src/helpers');

const app = express();
const PORT = process.env.PORT || 3000;
const isProd = process.env.NODE_ENV === 'production';

/* ---------- security: session secret from environment ---------- */
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.SESSION_SECRET) {
  console.warn('[security] SESSION_SECRET not set — using a temporary random secret (sessions reset on restart). Set SESSION_SECRET in .env before deploying.');
}

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.set('trust proxy', isProd ? 1 : 0); // Railway/nginx proxy → correct req.ip + secure cookies

app.disable('x-powered-by');
app.use((req, res, next) => { // basic hardening headers
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(express.json({ limit: '1mb' }));
app.use(cookieSession({
  name: 'df_session',
  keys: [SESSION_SECRET],
  maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  secure: isProd,                  // HTTPS-only cookies in production
  sameSite: 'lax',
  httpOnly: true,
}));

/* ---------- shared locals: user, language, i18n, csrf, flash ---------- */
app.use(H.attach);

/* static assets (cacheable, never private) */
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1d', setHeaders(res, p) {
  if (p.endsWith('service-worker.js')) res.setHeader('Cache-Control', 'no-cache');
  if (p.endsWith('manifest.json')) res.setHeader('Cache-Control', 'no-cache');
} }));

/* ---------- health check (public, no auth, no DB writes) ---------- */
app.get('/healthz', (req, res) => {
  res.status(200).json({ status: 'ok', service: 'dailyflow' });
});

/* ---------- first-run: no users yet → setup page ---------- */
const needsSetup = (req) => usersCount() === 0;
app.use((req, res, next) => {
  if (needsSetup(req)) {
    if (req.path === '/setup' || req.path.startsWith('/setup/')) return next();
    if (req.method === 'GET') return res.redirect('/setup');
    return res.status(403).json({ error: 'Setup required' });
  }
  if (req.path === '/setup') return res.redirect('/login');
  next();
});

app.use(H.csrfGuard);                                  // CSRF on all state-changing requests (login/setup included — session works pre-auth)
app.use('/', require('./src/routes/auth'));
app.get('/app', (req, res) => {
  // If user already authenticated, render the offline shell; otherwise redirect to login with next=/app
  if (req.user) return res.render('app');
  res.redirect('/login?next=/app');
});       // offline-first PWA shell (no user data → safe to cache)
app.use('/api', H.requireLogin, require('./src/routes/sync')); // JSON sync API (CSRF via X-CSRF-Token header)
app.get('/offline', (req, res) => res.render('offline')); // PWA offline fallback (safe, no user data)
app.use(H.requireLogin);

app.get('/', (req, res) => res.redirect('/dashboard'));
app.use('/dashboard', require('./src/routes/dashboard'));
app.use('/tasks', require('./src/routes/tasks'));
app.use('/schedule', require('./src/routes/schedule'));
app.use('/reminders', require('./src/routes/reminders'));
app.use('/notes', require('./src/routes/notes'));
app.use('/expenses', require('./src/routes/expenses'));
app.use('/projects', require('./src/routes/projects'));
app.use('/reports', require('./src/routes/reports'));
app.use('/settings', require('./src/routes/settings'));

/* ---------- 404 + error handling ---------- */
app.use((req, res) => res.status(404).render('error', { message: req.t('not_found') }));
app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  console.error('[error]', req.method, req.path, err.message); // never log secrets or stack to client
  res.status(500).render('error', { message: req.t('server_error') });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`DailyFlow running at http://localhost:${PORT} (${isProd ? 'production' : 'development'})`);
});
