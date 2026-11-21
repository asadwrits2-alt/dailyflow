# DailyFlow — Personal & Jamia Daily Manager

A complete, mobile-first web application that manages **personal daily life** and
**Jamia/school administration** in one place — separate workspaces, one dashboard.

Tasks · Schedule & Calendar · Reminders · Notes · Expenses · Projects · Reports · Settings

> This is a standalone application. It does not connect to, share data with, or
> modify any other system.

## Tech stack (intentionally minimal)

- Node.js 22.5+ (built & tested on Node 24)
- Express 5, EJS templates
- SQLite via the built-in `node:sqlite` module (no native builds needed)
- HTML5 / CSS3 / vanilla JS
- PWA: `manifest.json` + `service-worker.js` (installable, offline fallback)
- Dependencies: `express`, `ejs`, `cookie-session` — nothing else

## Features

- **Dashboard** — greeting + Karachi date, today's stats (total / completed / pending / overdue),
  upcoming schedule, today's reminders, recent notes & expenses, weekly completion chart,
  quick-add buttons. Filterable by **All / Personal / Jamia**.
- **Tasks** — full CRUD, workspace, category, priority, due date/time, status
  (pending / in progress / completed), reminders, recurrence
  (none / daily / weekly / monthly / yearly — completing a recurring task creates the
  next occurrence automatically), search, filters, sort, day/week/month views,
  permanent delete with confirmation.
- **Schedule** — daily / weekly / monthly calendar, events with start & end time,
  categories, recurrence (virtual occurrences expanded in the calendar), reminders
  (minutes before), upcoming list. Timezone default: **Asia/Karachi** (configurable).
- **Reminders** — in-app toasts + browser notifications when permission is granted,
  reminder list with done/dismissed states, exactly-once delivery (`fired_at` dedup).
  *Honest scope:* reminders fire while the app is open. Background push
  (Web Push + VAPID) is **not** included in v1; the data model is ready for it.
- **Notes** — CRUD, workspace, categories, tags, search, pin, timestamps.
- **Expenses** — separate **Personal** and **Jamia** workspaces, income + expense,
  categories, payment methods, daily/weekly/monthly summaries, totals & balance,
  category-wise chart, date filters, CSV export (UTF-8 BOM, Excel-friendly).
  Amounts stored in paisa (integers) to avoid float errors. Default currency PKR (configurable).
- **Projects** — name, description, workspace, start/target dates, status,
  progress slider, related tasks (tasks can link to a project; deleting a project keeps tasks).
- **Reports** — daily tasks, weekly completion, monthly productivity, workspace split,
  Personal & Jamia expenses, project progress — with date filters and CSV exports.
- **Settings** — profile, secure password change, language (English/اردو with full RTL),
  theme (light/dark), currency, timezone, notification preference, category manager,
  **backup / download / restore** (restore requires typing `RESTORE`; a safety snapshot is
  taken first), automatic daily backup option, CSV data export.

## Quick start (local)

```bash
cd dailyflow
npm install
npm start
```

Open http://localhost:3100 (see `.env`). On first run you'll be asked to create the
administrator account — there are no default credentials. Data is stored in `./data/`.

For a different port, edit `PORT` in `.env` or set the environment variable.

## Configuration (`.env` — see `.env.example`)

| Variable         | Meaning                                                        |
|------------------|----------------------------------------------------------------|
| `DATA_DIR`       | Persistent data directory. **Railway: `/data`** (volume). Local dev: leave empty → `./data` |
| `SESSION_SECRET` | Required in production. Long random string. Generate: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `NODE_ENV`       | `production` → secure cookies + proxy trust                    |
| `PORT`           | Defaults to 3000 (Railway injects its own)                     |

Never commit `.env`, `*.db` files, or backups — all are in `.gitignore`.

## Database

Tables: `users, tasks, events, reminders, notes, expenses, projects, categories, settings`
— with foreign keys, indexes, timestamps and constraints. Schema is created and
version-migrated safely on startup (`schema_version` in `settings`). All data lives in
`DATA_DIR` (`dailyflow.db` + WAL), with `uploads/` and `backups/` inside the same
persistent directory — nothing important is written to ephemeral storage.

## Deploying to Railway

1. Push this folder to its own Git repository (it's app-independent).
2. Create a Railway project → deploy from the repo (Railway auto-detects Node).
3. Add a **Volume** mounted at `/data`.
4. Set variables:
   - `DATA_DIR=/data`
   - `NODE_ENV=production`
   - `SESSION_SECRET=<64+ random chars>`
5. Deploy. The app listens on `0.0.0.0` and uses `process.env.PORT`.

`start` script: `node server.js` (already in `package.json`).

## Security

- Passwords hashed with scrypt + per-user salt (never plaintext, no hardcoded credentials)
- Cookie sessions (`httpOnly`, `sameSite=lax`, `secure` in production), session data
  wiped on login/logout
- CSRF token required on every state-changing request
- Login rate limiting (5 attempts / 10 min per IP)
- Strict input validation + parameterized SQL everywhere
- 404/500 error pages that never leak stack traces or secrets
- Service worker caches **only static assets and the offline page** — private pages and
  API responses are never cached, so nothing sensitive remains after logout
- One admin account today; `users.role` is structured for multiple users/roles later

## Backups & data safety

- **Create backup** (Settings → Backup): consistent SQLite snapshot via `VACUUM INTO`
- **Download** any backup file
- **Restore**: type `RESTORE` to confirm → a fresh safety snapshot is taken, the DB is
  closed and swapped, then the app restarts and asks you to log in again
- **Automatic daily backup** (off by default), keeping the latest 14 snapshots
- CSV exports for tasks, notes, expenses, projects, and reports
- No data is ever deleted automatically (only old backup *copies* are pruned)

## PWA installation

Open the site in Chrome (Android) or Safari (iOS) → “Add to Home Screen” /
“Install app”. The manifest provides standalone display mode, icons and shortcuts.
While offline, navigation falls back to a static offline page; static assets are served
from cache.

## Project structure

```
dailyflow/
├── server.js               # app entry: security, middleware, routes
├── src/
│   ├── db.js               # node:sqlite + migrations + seed categories
│   ├── helpers.js          # auth, CSRF, validation, Karachi time, date math
│   ├── i18n.js             # English + Urdu strings
│   └── routes/             # auth, dashboard, tasks, schedule, reminders,
│                           # notes, expenses, projects, reports, settings
├── views/                  # EJS pages (partials + per-module folders)
├── public/
│   ├── css/style.css       # design system (light/dark, RTL, mobile-first)
│   ├── js/app.js           # theme, nav, confirms, reminder polling
│   ├── manifest.json · service-worker.js · icons/
├── scripts/gen-icons.js    # regenerates PWA icons (pure Node)
├── data/                   # local dev data (gitignored)
└── .env.example
```

## Regenerating icons

```bash
node scripts/gen-icons.js
```
