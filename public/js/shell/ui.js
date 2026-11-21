/* DailyFlow offline shell — shared UI helpers */
'use strict';

const UI = (function () {
  const MONTHS = {
    en: ['January','February','March','April','May','June','July','August','September','October','November','December'],
    ur: ['جنوری','فروری','مارچ','اپریل','مئی','جون','جولائی','اگست','ستمبر','اکتوبر','نومبر','دسمبر'],
  };
  const MON3 = { en: ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'], ur: null };
  const WD = { en: ['sun','mon','tue','wed','thu','fri','sat'], ur: ['sun','mon','tue','wed','thu','fri','sat'] };
  const CURRENCY_SYMBOLS = { PKR: 'Rs', USD: '$', EUR: '€', GBP: '£', SAR: 'SAR', AED: 'AED', INR: '₹', BDT: 'Tk' };

  function todayYmd(tz) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'Asia/Karachi', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  }
  function nowTime(tz) {
    return new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'Asia/Karachi', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
  }
  function parseYmd(s) { const [y, m, d] = s.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)); }
  function toYmd(dt) { return dt.toISOString().slice(0, 10); }
  function addDays(ymd, n) { const dt = parseYmd(ymd); dt.setUTCDate(dt.getUTCDate() + n); return toYmd(dt); }
  function addMonths(ymd, n) {
    const dt = parseYmd(ymd); const day = dt.getUTCDate(); dt.setUTCDate(1);
    dt.setUTCMonth(dt.getUTCMonth() + n);
    const last = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
    dt.setUTCDate(Math.min(day, last)); return toYmd(dt);
  }
  function weekStart(ymd) { const dt = parseYmd(ymd); return addDays(ymd, -((dt.getUTCDay() + 6) % 7)); }
  function monthDays(ymd) { const dt = parseYmd(ymd); return new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate(); }

  function fmtDate(ymd, lang) {
    if (!ymd) return '';
    const dt = parseYmd(ymd); const m = (MONTHS[lang] || MONTHS.en);
    return `${dt.getUTCDate()} ${m[dt.getUTCMonth()]} ${dt.getUTCFullYear()}`;
  }
  function fmtDateShort(ymd, lang) {
    if (!ymd) return '';
    const dt = parseYmd(ymd);
    const m = MON3[lang] || MON3.en;
    return `${dt.getUTCDate()} ${m[dt.getUTCMonth()]}`;
  }
  function fmtMonth(ym, lang) {
    const [y, m] = ym.split('-').map(Number);
    return `${(MONTHS[lang] || MONTHS.en)[m - 1]} ${y}`;
  }

  function fmtMoney(paisa, currency) {
    const sym = CURRENCY_SYMBOLS[currency] || currency;
    const n = (paisa || 0) / 100;
    const sign = n < 0 ? '-' : '';
    const abs = Math.abs(n);
    const whole = Math.floor(abs);
    const cents = Math.round((abs - whole) * 100);
    const grouped = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return cents ? `${sign}${sym} ${grouped}.${String(cents).padStart(2, '0')}` : `${sign}${sym} ${grouped}`;
  }
  function toPaisa(v) {
    const n = Number(String(v ?? '').replace(/,/g, ''));
    return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null;
  }

  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function toast(text, kind) {
    const host = document.getElementById('spa-toast');
    if (!host) return;
    const el = document.createElement('div');
    el.className = 'toast';
    if (kind) el.style.borderInlineStartColor = kind === 'error' ? 'var(--red)' : kind === 'warn' ? 'var(--amber)' : 'var(--primary)';
    el.textContent = text;
    host.appendChild(el);
    setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .4s'; setTimeout(() => el.remove(), 450); }, 3500);
  }

  let confirmResolver = null;
  function confirm(text) {
    return new Promise(resolve => {
      confirmResolver = resolve;
      document.getElementById('spa-confirm-text').textContent = text;
      document.getElementById('spa-confirm').hidden = false;
    });
  }
  function resolveConfirm(val) {
    document.getElementById('spa-confirm').hidden = true;
    if (confirmResolver) { confirmResolver(val); confirmResolver = null; }
  }

  function download(filename, content, mime) {
    const blob = new Blob([content], { type: mime || 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  function csvEscape(v) { return '"' + String(v ?? '').replace(/"/g, '""') + '"'; }

  return {
    todayYmd, nowTime, addDays, addMonths, weekStart, monthDays,
    fmtDate, fmtDateShort, fmtMonth, fmtMoney, toPaisa, esc, toast, confirm, resolveConfirm, download, csvEscape,
    WD,
  };
})();
window.UI = UI;
