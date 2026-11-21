'use strict';
/** Auth: first-run setup, registration, login, logout, forgot/reset password.
 *  CSRF handled globally by server middleware (cookie-session works pre-auth). */
const express = require('express');
const crypto = require('crypto');
const { db, seedCategories, usersCount } = require('../db');
const H = require('../helpers');
const { sendMail, mailerConfigured, appUrl } = require('../mailer');

const router = express.Router();

function validEmail(s) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) && s.length <= 200; }

/* shared credential validation for registration + password reset */
function validateCredentials({ name, email, password, confirm }) {
  if (!name) return 'Name is required.';
  if (name.length > 100) return 'Name is too long.';
  if (!validEmail(email)) return 'Please enter a valid email address.';
  if (password.length < 8) return 'Password must be at least 8 characters.';
  if (password.length > 200) return 'Password is too long.';
  if (password !== confirm) return 'Passwords do not match.';
  return null;
}

/* rate limits (env-tunable so automated tests can widen them) */
const REGISTER_MAX = parseInt(process.env.REGISTER_RATE_MAX, 10) || 5;
const FORGOT_MAX = parseInt(process.env.FORGOT_RATE_MAX, 10) || 5;
const RATE_WINDOW_MS = (parseInt(process.env.AUTH_RATE_WINDOW_MIN, 10) || 15) * 60 * 1000;

/* ---------- first-run setup: create the administrator (no hardcoded credentials) ---------- */
router.get('/setup', (req, res) => {
  if (usersCount() > 0) return res.redirect('/login');
  res.render('setup', { error: null, values: { name: '', email: '' } });
});

router.post('/setup', (req, res) => {
  if (usersCount() > 0) return res.redirect('/login');
  const name = H.cleanStr(req.body.name, 100);
  const email = H.cleanStr(req.body.email, 200).toLowerCase();
  const password = String(req.body.password || '');
  const confirm = String(req.body.confirm_password || '');
  const err = (msg) => res.status(400).render('setup', { error: msg, values: { name, email } });

  const invalid = validateCredentials({ name, email, password, confirm });
  if (invalid) return err(invalid);

  const now = new Date().toISOString();
  const info = db.prepare(
    'INSERT INTO users (name, email, password_hash, role, language, theme, currency, timezone, notif_enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(name, email, H.hashPassword(password), 'admin', 'en', 'light', 'PKR', H.DEFAULT_TZ, 1, now, now);
  seedCategories(info.lastInsertRowid);
  req.session.userId = info.lastInsertRowid;
  delete req.session.lang; // adopt the user's stored preference now
  H.flash(req, 'success', 'Welcome to DailyFlow!');
  res.redirect('/dashboard');
});

/* ---------- public registration (normal users only — role is hard-coded) ---------- */
router.get('/register', H.rateLimit({ max: REGISTER_MAX, windowMs: RATE_WINDOW_MS }), (req, res) => {
  if (req.user) return res.redirect('/app');
  res.render('register', { error: null, values: { name: '', email: '' } });
});

router.post('/register', H.rateLimit({ max: REGISTER_MAX, windowMs: RATE_WINDOW_MS }), (req, res) => {
  if (req.user) return res.redirect('/app');
  const name = H.cleanStr(req.body.name, 100);
  const email = H.cleanStr(req.body.email, 200).toLowerCase();
  const password = String(req.body.password || '');
  const confirm = String(req.body.confirm_password || '');
  const err = (msg) => res.status(400).render('register', { error: msg, values: { name, email } });

  const invalid = validateCredentials({ name, email, password, confirm });
  if (invalid) return err(invalid);

  // duplicate email (case-insensitive — users.email is UNIQUE COLLATE NOCASE)
  if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
    return err('An account with this email already exists. Try signing in instead.');
  }

  // SECURITY: role is hard-coded to 'user' — req.body.role is never read.
  const now = new Date().toISOString();
  const info = db.prepare(
    'INSERT INTO users (name, email, password_hash, role, language, theme, currency, timezone, notif_enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(name, email, H.hashPassword(password), 'user', 'en', 'light', 'PKR', H.DEFAULT_TZ, 1, now, now);
  seedCategories(info.lastInsertRowid);

  req.session.userId = info.lastInsertRowid;
  req.session.csrf = crypto.randomBytes(20).toString('hex'); // fresh session + CSRF after privilege change
  delete req.session.lang;
  H.flash(req, 'success', 'Welcome to DailyFlow! Your account is ready.');
  res.redirect('/app');
});

/* ---------- login ---------- */
router.get('/login', (req, res) => {
  if (req.user) {
    return res.redirect(req.query.next && /^\/(app|dashboard)/.test(String(req.query.next)) ? req.query.next : '/dashboard');
  }
  const restored = req.query.restored === '1';
  const reset = req.query.reset === '1';
  res.render('login', {
    error: restored ? 'Database was restored — please log in again.' : null,
    notice: reset ? 'Password updated. Sign in with your new password.' : null,
    email: '',
    next: /^\/(app|dashboard)/.test(String(req.query.next || '')) ? req.query.next : '/app',
  });
});

router.post('/login', H.loginRateLimit, (req, res) => {
  const email = H.cleanStr(req.body.email, 200).toLowerCase();
  const password = String(req.body.password || '');
  const fail = () => {
    H.recordLoginFailure(req);
    res.status(401).render('login', { error: 'Invalid email or password.', email });
  };

  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!user) return fail();
  if (!H.verifyPassword(password, user.password_hash)) return fail();

  // safe session rotation: wipe everything, then set a fresh login id + CSRF token
  for (const k of Object.keys(req.session)) delete req.session[k];
  req.session.userId = user.id;
  req.session.csrf = crypto.randomBytes(20).toString('hex');
  delete req.session.lang;
  H.clearLoginFailures(req);
  res.redirect(req.body.next && /^\/(app|dashboard)/.test(String(req.body.next)) ? req.body.next : '/app');
});

/* ---------- logout ---------- */
router.post('/logout', (req, res) => {
  req.session.userId = null;
  for (const k of Object.keys(req.session)) delete req.session[k]; // wipe session data
  res.clearCookie('df_session', { path: '/' });
  res.redirect('/login');
});

/* ---------- forgot password ---------- */
const RESET_TTL_MIN = parseInt(process.env.RESET_TOKEN_TTL_MIN, 10) || 60;
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

router.get('/forgot-password', (req, res) => {
  if (req.user) return res.redirect('/app');
  res.render('forgot-password', { error: null, notice: null, values: { email: '' } });
});

router.post('/forgot-password', H.rateLimit({ max: FORGOT_MAX, windowMs: RATE_WINDOW_MS }), async (req, res, next) => {
  if (req.user) return res.redirect('/app');
  const email = H.cleanStr(req.body.email, 200).toLowerCase().trim();

  try {
    const user = validEmail(email) ? db.prepare('SELECT id, name, email FROM users WHERE email = ?').get(email) : null;

    if (user) {
      // single-use token: raw value is emailed, only its SHA-256 hash is stored.
      // any previous unused tokens for this user are invalidated.
      const raw = crypto.randomBytes(32).toString('base64url');
      const now = new Date();
      const expiresAt = new Date(now.getTime() + RESET_TTL_MIN * 60 * 1000).toISOString();
      db.prepare('DELETE FROM password_resets WHERE user_id = ? AND used_at IS NULL').run(user.id);
      db.prepare('INSERT INTO password_resets (user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?)')
        .run(user.id, sha256(raw), expiresAt, now.toISOString());

      const link = `${appUrl()}/reset-password?token=${raw}`;
      if (mailerConfigured()) {
        try {
          await sendMail({
            to: user.email,
            subject: 'DailyFlow — password reset',
            text: `Hello ${user.name},\n\nA password reset was requested for your DailyFlow account.\n`
              + `Open this link to choose a new password (valid for ${RESET_TTL_MIN} minutes, single use):\n\n${link}\n\n`
              + `If you did not request this, you can safely ignore this email — your password will not change.\n`,
          });
          // identical generic reply regardless of registration status
          return res.render('forgot-password', {
            error: null, notice: `If that email is registered, a reset link has been sent. It expires in ${RESET_TTL_MIN} minutes.`,
            values: { email: '' },
          });
        } catch (mailErr) {
          console.error('[auth] password reset email failed:', mailErr.message);
          return res.status(503).render('forgot-password', {
            error: 'The email service is temporarily unavailable. Please try again shortly.',
            notice: null, values: { email: '' },
          });
        }
      }

      // SMTP not configured — be honest, do NOT pretend an email was sent.
      // For local development/recovery the link is printed to the server console only.
      console.log(`[auth] SMTP not configured — password reset link for ${user.email} (dev recovery only):\n  ${link}`);
      return res.render('forgot-password', {
        error: null,
        notice: 'Email delivery is not configured on this server, so no email was sent. '
              + 'Please contact the administrator to reset your password.',
        values: { email: '' },
      });
    }

    // Unknown/invalid email — identical wording and page, never reveals whether the account exists.
    if (mailerConfigured()) {
      return res.render('forgot-password', {
        error: null, notice: `If that email is registered, a reset link has been sent. It expires in ${RESET_TTL_MIN} minutes.`,
        values: { email: '' },
      });
    }
    return res.render('forgot-password', {
      error: null,
      notice: 'Email delivery is not configured on this server, so no email was sent. '
            + 'Please contact the administrator to reset your password.',
      values: { email: '' },
    });
  } catch (e) { next(e); }
});

/* ---------- reset password (single-use, expiring token) ---------- */
function consumeToken(rawToken, { markUsed = false } = {}) {
  if (!rawToken || typeof rawToken !== 'string' || rawToken.length > 128) return null;
  const row = db.prepare('SELECT * FROM password_resets WHERE token_hash = ?').get(sha256(rawToken));
  if (!row || row.used_at) return null;                                  // unknown or already used
  if (new Date(row.expires_at).getTime() <= Date.now()) return null;     // expired
  if (markUsed) {
    db.prepare('UPDATE password_resets SET used_at = ? WHERE id = ?').run(new Date().toISOString(), row.id);
    db.prepare('DELETE FROM password_resets WHERE user_id = ? AND id != ?').run(row.user_id, row.id); // invalidate others
  }
  return row;
}

router.get('/reset-password', (req, res) => {
  if (req.user) return res.redirect('/app');
  const row = consumeToken(String(req.query.token || ''));
  if (!row) {
    return res.status(400).render('reset-password', {
      error: 'This password reset link is invalid, expired, or has already been used.',
      token: '', errorOnly: true,
    });
  }
  res.render('reset-password', { error: null, token: String(req.query.token), errorOnly: false });
});

router.post('/reset-password', (req, res) => {
  if (req.user) return res.redirect('/app');
  const token = String(req.body.token || '');
  const password = String(req.body.password || '');
  const confirm = String(req.body.confirm_password || '');

  const row = consumeToken(token);
  if (!row) {
    return res.status(400).render('reset-password', {
      error: 'This password reset link is invalid, expired, or has already been used.',
      token: '', errorOnly: true,
    });
  }
  if (password.length < 8 || password.length > 200) {
    return res.status(400).render('reset-password', { error: 'Password must be at least 8 characters.', token, errorOnly: false });
  }
  if (password !== confirm) {
    return res.status(400).render('reset-password', { error: 'Passwords do not match.', token, errorOnly: false });
  }

  db.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?')
    .run(H.hashPassword(password), new Date().toISOString(), row.user_id);
  consumeToken(token, { markUsed: true });

  H.flash(req, 'success', 'Password updated. You can now sign in with your new password.');
  res.redirect('/login?reset=1');
});

module.exports = router;
