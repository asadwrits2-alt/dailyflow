'use strict';
/**
 * DailyFlow mailer — minimal SMTP client built on node core (net/tls).
 * No external dependencies, matching the project's node:sqlite / crypto style.
 *
 * Configuration (environment variables):
 *   SMTP_HOST     — server hostname, e.g. smtp.gmail.com        (required to enable email)
 *   SMTP_PORT     — default 587
 *   SMTP_SECURE   — "1"/"true" = implicit TLS (typically port 465); otherwise STARTTLS
 *   SMTP_USER     — username (optional; omit for unauthenticated relay)
 *   SMTP_PASS     — password
 *   SMTP_FROM     — From header, e.g. "DailyFlow <no-reply@yourdomain>"
 *   APP_URL       — public base URL used to build reset links
 *
 * Email is only attempted when SMTP_HOST is set. Callers must check
 * mailerConfigured() and never claim an email was sent otherwise.
 */
const net = require('net');
const tls = require('tls');

function smtpConfig() {
  return {
    host: process.env.SMTP_HOST || '',
    port: parseInt(process.env.SMTP_PORT, 10) || 587,
    secure: /^(1|true|yes)$/i.test(process.env.SMTP_SECURE || ''),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.SMTP_FROM || 'DailyFlow <no-reply@dailyflow.local>',
  };
}

function mailerConfigured() {
  const cfg = smtpConfig();
  return Boolean(cfg.host && extractAddr(cfg.from));
}

function appUrl() {
  return (process.env.APP_URL || 'http://localhost:3100').replace(/\/+$/, '');
}

function extractAddr(maybeNamed) {
  const m = /<([^>]+)>/.exec(String(maybeNamed || ''));
  return m ? m[1] : String(maybeNamed || '').replace(/[\r\n]/g, '').trim();
}

/* ---------- minimal sequential SMTP session ---------- */

/**
 * smtpSession(cfg, steps) — runs a command/reply conversation over SMTP.
 * steps: array of { expect: [codes...], cmd: string|null }
 *   - cmd null means "await reply only" (e.g. greeting, final DATA confirmation)
 *   - the first step's reply is the greeting (or EHLO ack when secure)
 * On success resolves { accepted: true }; on any unexpected reply/timing rejects.
 */
function smtpSession(cfg, steps) {
  return new Promise((resolve, reject) => {
    const connectOpts = { host: cfg.host, port: cfg.port, servername: cfg.host };
    const socket = cfg.secure
      ? tls.connect({ ...connectOpts, rejectUnauthorized: false })
      : net.connect(connectOpts);

    let buffer = '';
    let idx = 0;          // which step's reply we are waiting for
    let done = false;

    const timer = setTimeout(() => fail(new Error('SMTP timeout after 25s')), 25000);

    function fail(err) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket.destroy(); } catch (_) { /* ignore */ }
      reject(err);
    }
    function finish() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket.write('QUIT\r\n'); } catch (_) { /* ignore */ }
      setTimeout(() => { try { socket.destroy(); } catch (_) { /* ignore */ } }, 200);
      resolve({ accepted: true });
    }

    socket.once('error', (err) => fail(new Error('SMTP socket error: ' + err.message)));
    socket.once('close', () => { if (!done) fail(new Error('SMTP connection closed unexpectedly')); });

    function handleReply() {
      // Match (possibly multi-line) reply: "NNN-text\r\n" lines then "NNN text\r\n"
      const m = buffer.match(/^(?:\d{3}-[^\r\n]*\r?\n)*(\d{3}) ([^\r\n]*)\r\n$/);
      if (!m) return; // incomplete — keep buffering
      const code = parseInt(m[1], 10);
      buffer = '';

      const step = steps[idx];
      if (!step) return finish();
      if (!step.expect.includes(code)) {
        return fail(new Error(`SMTP reply ${code}, expected ${step.expect.join(' or ')} (after "${step.cmd || 'greeting'}")`));
      }
      idx += 1;
      if (idx >= steps.length) return finish();
      const next = steps[idx];
      if (next.cmd !== null && next.cmd !== undefined) socket.write(next.cmd + '\r\n');
    }

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      handleReply();
    });

    if (cfg.secure) {
      socket.once('secureConnect', () => { socket.write('EHLO dailyflow.local\r\n'); });
    }
    // Plain sockets: the greeting arrives via 'data' and is consumed by steps[0].
  });
}

function messageText({ fromHeader, to, subject, text }) {
  const safeSubject = String(subject).replace(/[\r\n]+/g, ' ').trim();
  const safeTo = String(to).replace(/[\r\n]/g, ' ').trim();
  const safeFrom = String(fromHeader).replace(/[\r\n]/g, ' ').trim();
  const body = String(text).replace(/\r\n/g, '\n').replace(/\n\./g, '\n..'); // dot-stuffing
  return [
    `From: ${safeFrom}`,
    `To: ${safeTo}`,
    `Subject: ${safeSubject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8',
    `Date: ${new Date().toUTCString()}`,
    '',
    body,
    '',
  ].join('\r\n') + '\r\n.';
}

/**
 * sendMail({ to, subject, text }) — resolves { accepted: true } or rejects.
 */
async function sendMail({ to, subject, text }) {
  const cfg = smtpConfig();
  if (!cfg.host) throw new Error('SMTP is not configured (SMTP_HOST missing)');
  const fromAddr = extractAddr(cfg.from);
  const toAddr = extractAddr(to);
  const message = messageText({ fromHeader: cfg.from, to, subject, text });

  const authSteps = [];
  if (cfg.user) {
    authSteps.push(
      { expect: [334], cmd: 'AUTH LOGIN' },
      { expect: [334], cmd: Buffer.from(cfg.user).toString('base64') },
      { expect: [235], cmd: Buffer.from(cfg.pass).toString('base64') },
    );
  }
  const sendSteps = [
    ...authSteps,
    { expect: [250], cmd: `MAIL FROM:<${fromAddr}>` },
    { expect: [250, 251], cmd: `RCPT TO:<${toAddr}>` },
    { expect: [354], cmd: 'DATA' },
    { expect: [250], cmd: message },          // message payload ends with CRLF.CRLF
    { expect: [250], cmd: null },             // final acceptance
  ];

  if (cfg.secure) {
    // Implicit TLS: greeting → EHLO ack → sendSteps (skip the EHLO ack? no — EHLO was sent
    // on secureConnect, so the first step below consumes its 250 reply)
    const steps = [{ expect: [250], cmd: null }, ...sendSteps];
    await smtpSession(cfg, steps);
    return { accepted: true };
  }

  // Plain → STARTTLS → re-run the authenticated part over a fresh TLS session
  // NOTE: a step's `cmd` is transmitted when the previous step's reply is consumed,
  // so the first step only consumes the greeting (cmd=null).
  const preSteps = [
    { expect: [220], cmd: null },                 // greeting
    { expect: [250], cmd: 'EHLO dailyflow.local' },
    { expect: [250], cmd: 'STARTTLS' },
    { expect: [220], cmd: null },                 // "ready for TLS"
  ];
  await smtpSession(cfg, preSteps);

  const tlsCfg = { ...cfg, secure: true };
  const postSteps = [{ expect: [250], cmd: null }, ...sendSteps]; // EHLO over TLS, then same flow
  await smtpSession(tlsCfg, postSteps);
  return { accepted: true };
}

module.exports = { sendMail, mailerConfigured, smtpConfig, appUrl, extractAddr };
