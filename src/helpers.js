'use strict';
/**
 * DailyFlow shared helpers: auth, CSRF, rate limiting, validation,
 * Asia/Karachi timezone handling, date math, recurring dates, formatting.
 */
const crypto = require('crypto');
const { db } = require('./db');

/* ================= passwords (scrypt — no plaintext, no external deps) ================= */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  try {
    const [scheme, salt, hash] = String(stored).split(':');
    if (scheme !== 'scrypt' || !salt || !hash) return false;
    const candidate = crypto.scryptSync(password, salt, 64);
    const expected = Buffer.from(hash, 'hex');
    return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
  } catch {
    return false;
  }
}

/* ================= timezone (default Asia/Karachi, configurable) ================= */
const DEFAULT_TZ = 'Asia/Karachi';

function nowParts(tz = DEFAULT_TZ) {
  const d = new Date();
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'long' }).format(d);
  return { date, time, weekday, stamp: `${date}T${time}` }; // stamp: sortable local datetime "YYYY-MM-DDTHH:MM"
}

/* ================= date math on plain YYYY-MM-DD strings ================= */
function parseYmd(s) { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); }
function toYmd(dt) { return dt.toISOString().slice(0, 10); }

function addDays(ymd, n) {
  const dt = parseYmd(ymd);
  dt.setUTCDate(dt.getUTCDate() + n);
  return toYmd(dt);
}
function addMonths(ymd, n) {
  const dt = parseYmd(ymd);
  const day = dt.getUTCDate();
  dt.setUTCDate(1); // avoid overflow (e.g. Jan 31 -> Feb 31)
  dt.setUTCMonth(dt.getUTCMonth() + n);
  const lastDay = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
  dt.setUTCDate(Math.min(day, lastDay));
  return toYmd(dt);
}
function nextOccurrence(ymd, recurrence) {
  switch (recurrence) {
    case 'daily': return addDays(ymd, 1);
    case 'weekly': return addDays(ymd, 7);
    case 'monthly': return addMonths(ymd, 1);
    case 'yearly': return addMonths(ymd, 12);
    default: return null;
  }
}
function addMinutesToStamp(stamp, minutes) {
  // stamp "YYYY-MM-DDTHH:MM" (local) -> new stamp
  const [date, time] = stamp.split('T');
  const [h, m] = time.split(':').map(Number);
  const dt = parseYmd(date);
  dt.setUTCMinutes(dt.getUTCMinutes() + h * 60 + m + minutes);
  return `${toYmd(dt)}T${String(dt.getUTCHours()).padStart(2, '0')}:${String(dt.getUTCMinutes()).padStart(2, '0')}`;
}
function weekStart(ymd) { // Monday-based week
  const dt = parseYmd(ymd);
  const dow = (dt.getUTCDay() + 6) % 7;
  return addDays(ymd, -dow);
}
function monthDays(ymd) {
  const dt = parseYmd(ymd);
  const total = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
  return total;
}

/* ================= validation ================= */
const WORKSPACES = ['personal', 'jamia'];
const PRIORITIES = ['low', 'medium', 'high', 'urgent'];
const TASK_STATUSES = ['pending', 'in_progress', 'completed'];
const RECURRENCES = ['none', 'daily', 'weekly', 'monthly', 'yearly'];
const EXPENSE_TYPES = ['income', 'expense'];
const PAYMENT_METHODS = ['cash', 'card', 'bank', 'easypaisa', 'jazzcash', 'other'];
const PROJECT_STATUSES = ['planning', 'active', 'on_hold', 'completed', 'cancelled'];

function cleanStr(v, max = 500) {
  return String(v ?? '').replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, max);
}
function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return null;
  const dt = parseYmd(s);
  return toYmd(dt) === s ? s : null;
}
function validTime(s) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(s || '') ? s : null;
}
function validStamp(s) { // "YYYY-MM-DDTHH:MM"
  if (!s) return null;
  const [d, t] = String(s).split('T');
  return validDate(d) && validTime(t) ? `${validDate(d)}T${validTime(t)}` : null;
}
function enumVal(v, list, fallback) {
  const s = String(v ?? '').toLowerCase().trim();
  return list.includes(s) ? s : fallback;
}
function intVal(v, fallback = null, min = -Infinity, max = Infinity) {
  const n = parseInt(v, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
function moneyToPaisa(v) {
  const s = String(v ?? '').replace(/,/g, '').trim();
  const n = Number(s);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}
function paisaToNumber(p) { return (p || 0) / 100; }

/* ================= money formatting ================= */
const CURRENCY_SYMBOLS = { PKR: 'Rs', USD: '$', EUR: '€', GBP: '£', SAR: 'SAR', AED: 'AED', INR: '₹', BDT: 'Tk' };
function fmtMoney(paisa, currency = 'PKR') {
  const sym = CURRENCY_SYMBOLS[currency] || currency;
  const n = paisaToNumber(paisa);
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  const whole = Math.floor(abs);
  const cents = Math.round((abs - whole) * 100);
  const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return cents ? `${sign}${sym} ${grouped}.${String(cents).padStart(2, '0')}` : `${sign}${sym} ${grouped}`;
}

/* ================= auth ================= */
function currentUser(req) {
  if (!req.session || !req.session.userId) return null;
  return db.prepare('SELECT * FROM users WHERE id = ?').get(req.session.userId) || null;
}
function attach(req, res, next) {
  // explicit ?lang= override (works pre-login and post-login)
  if (req.query.lang && ['en', 'ur'].includes(req.query.lang)) req.session.lang = req.query.lang;
  const user = currentUser(req);
  req.user = user || null;
  const lang = (user && user.language) || req.session.lang || 'en';
  const tz = (user && user.timezone) || DEFAULT_TZ;
  const { i18n } = require('./i18n');
  req.lang = lang;
  req.dir = lang === 'ur' ? 'rtl' : 'ltr';
  req.tz = tz;
  req.t = i18n.t(lang);
  req.now = () => nowParts(tz);
  req.fmtMoney = (p) => fmtMoney(p, (user && user.currency) || 'PKR');
  req.fmtDate = (ymd) => fmtDate(ymd, lang);

  // CSRF
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(20).toString('hex');
  res.locals.csrf = req.session.csrf;
  res.locals.t = req.t;
  res.locals.lang = req.lang;
  res.locals.dir = req.dir;
  res.locals.user = req.user;
  res.locals.currentPath = req.path;
  res.locals.fmtDate = (ymd) => fmtDate(ymd, lang);
  res.locals.fmtDateShort = (ymd) => fmtDateShort(ymd, lang);
  res.locals.fmtMoney = (p) => fmtMoney(p, (user && user.currency) || 'PKR');
  res.locals.addDaysSafe = (ymd, n) => addDays(ymd, n);
  res.locals.addMonthsSafe = (ymd, n) => addMonths(ymd, n);
  res.locals.fmtMonth = (ym) => {
    const [y, m] = ym.split('-').map(Number);
    const names = lang === 'ur'
      ? ['جنوری','فروری','مارچ','اپریل','مئی','جون','جولائی','اگست','ستمبر','اکتوبر','نومبر','دسمبر']
      : ['January','February','March','April','May','June','July','August','September','October','November','December'];
    return `${names[m - 1]} ${y}`;
  };

  // flash
  if (req.session.flash) {
    res.locals.flash = req.session.flash;
    delete req.session.flash;
  }

  if (user) {
    db.prepare('UPDATE users SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), user.id);
  }
  next();
}
function requireLogin(req, res, next) {
  if (!req.user) {
    // app.use('/api', ...) strips the prefix — use originalUrl to detect API calls
    if (req.originalUrl.startsWith('/api/')) return res.status(401).json({ error: 'unauthorized' });
    return res.redirect('/login');
  }
  next();
}
function requireAdmin(req, res, next) { // structured for future multi-user roles
  if (!req.user || req.user.role !== 'admin') return res.status(403).render('error', { message: req.t ? req.t('forbidden') : 'Forbidden' });
  next();
}

/* CSRF guard for all state-changing requests */
function csrfGuard(req, res, next) {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const token = (req.body && req.body._csrf) || req.get('x-csrf-token');
    if (!req.session || !req.session.csrf || token !== req.session.csrf) {
      return res.status(403).render('error', { message: 'Invalid CSRF token. Please go back and try again.' });
    }
  }
  next();
}

/* login rate limiting — in-memory, per IP: 5 attempts / 10 minutes */
const loginAttempts = new Map();
function loginRateLimit(req, res, next) {
  const key = req.ip || 'unknown';
  const nowMs = Date.now();
  const rec = loginAttempts.get(key);
  if (rec && rec.count >= 5 && nowMs - rec.firstAt < 10 * 60 * 1000) {
    const waitMin = Math.ceil((10 * 60 * 1000 - (nowMs - rec.firstAt)) / 60000);
    return res.status(429).render('login', { error: `Too many attempts. Try again in ${waitMin} minute(s).`, email: '' });
  }
  if (!rec || nowMs - rec.firstAt >= 10 * 60 * 1000) {
    loginAttempts.set(key, { count: 0, firstAt: nowMs });
  }
  next();
}
function recordLoginFailure(req) {
  const key = req.ip || 'unknown';
  const rec = loginAttempts.get(key);
  if (rec) rec.count += 1;
}
function clearLoginFailures(req) {
  loginAttempts.delete(req.ip || 'unknown');
}

/* generic in-memory rate limiter (per IP) — used for registration and password-reset
   token requests. Every request counts, unlike loginRateLimit which counts failures. */
function rateLimit({ max = 5, windowMs = 15 * 60 * 1000 } = {}) {
  const hits = new Map();
  return function (req, res, next) {
    const key = req.ip || 'unknown';
    const nowMs = Date.now();
    const rec = hits.get(key);
    if (rec) {
      if (nowMs - rec.firstAt >= windowMs) { rec.count = 1; rec.firstAt = nowMs; }
      else if (++rec.count > max) {
        const waitMin = Math.ceil((windowMs - (nowMs - rec.firstAt)) / 60000);
        return res.status(429).render('error', { message: `Too many requests. Please try again in about ${waitMin} minute(s).` });
      }
    } else {
      hits.set(key, { count: 1, firstAt: nowMs });
    }
    next();
  };
}

/* ================= flash + date formatting ================= */
function flash(req, type, text) {
  req.session.flash = { type, text };
}
const MONTHS = {
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  ur: ['جنوری', 'فروری', 'مارچ', 'اپریل', 'مئی', 'جون', 'جولائی', 'اگست', 'ستمبر', 'اکتوبر', 'نومبر', 'دسمبر'],
};
function fmtDate(ymd, lang = 'en') {
  if (!ymd) return '';
  const dt = parseYmd(ymd);
  const m = MONTHS[lang] || MONTHS.en;
  return `${dt.getUTCDate()} ${m[dt.getUTCMonth()]} ${dt.getUTCFullYear()}`;
}
function fmtDateShort(ymd, lang = 'en') {
  if (!ymd) return '';
  const dt = parseYmd(ymd);
  const m = MONTHS[lang] || MONTHS.en;
  return `${dt.getUTCDate()} ${m[dt.getUTCMonth()].slice(0, 3)}`;
}

/* ================= recurring date iteration (events) ================= */
function* occurrences(startYmd, recurrence, fromDate, untilYmd) {
  // yields virtual occurrence dates >= fromDate up to untilYmd
  let d = startYmd;
  let guard = 0;
  while (d && untilYmd && d <= untilYmd && guard < 400) {
    if (d >= fromDate) yield d;
    d = nextOccurrence(d, recurrence);
    guard++;
  }
}

function wsFilter(req) { // workspace query filter: all | personal | jamia
  const s = String(req.query.ws || 'all').toLowerCase();
  return ['all', 'personal', 'jamia'].includes(s) ? s : 'all';
}

module.exports = {
  hashPassword, verifyPassword,
  DEFAULT_TZ, nowParts,
  parseYmd, toYmd, addDays, addMonths, nextOccurrence, addMinutesToStamp, weekStart, monthDays,
  WORKSPACES, PRIORITIES, TASK_STATUSES, RECURRENCES, EXPENSE_TYPES, PAYMENT_METHODS, PROJECT_STATUSES,
  cleanStr, validDate, validTime, validStamp, enumVal, intVal, moneyToPaisa, paisaToNumber,
  CURRENCY_SYMBOLS, fmtMoney, fmtDate, fmtDateShort,
  currentUser, attach, requireLogin, requireAdmin, csrfGuard,
  loginRateLimit, recordLoginFailure, clearLoginFailures, flash,
  rateLimit,
  occurrences, wsFilter,
};
