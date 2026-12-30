# Development Guide

## Stack

- **API** — Node.js 22, Express 4, JWT, bcryptjs, `node:sqlite`
- **Web** — React 18, Vite 5, Tailwind CSS 3, Recharts, lucide-react
- **Storage** — JSON document store (operational modules) + SQLite (relational core)

## Repository layout

```
server/
  index.js               HTTP entrypoint
  app.js                 Express app factory (bootstrap + middleware + mounts)
  routes.js              Operational REST API (customers, billing, tickets, ...)
  routes-enterprise.js   Tenancy, IPAM, integrations, backups, security
  routes-expansion.js    Additive JSON modules (HR, KYC, exports, assistant)
  routes-v5.js           Governance, AI, workflows and platform status
  services/workflow-scheduler.js  Opt-in scheduler, retry state and timer lifecycle
  tenancy.js             Roles, permissions, JSON tenancy migration
  bootstrap.js           Migration + demo seeding for SQLite
  backup.js              Backup / restore / integrity
  cli.js                 Operator CLI
  db.js                  JSON store (readDB / updateDB, schema backfill)
  db/sqlite.js           SQLite connection, migration runner, transactions
  db/migrations/*.sql    Versioned schema
  integrations/          mikrotik.js (RouterOS API), radius.js (FreeRADIUS tables)
  middleware/            auth.js, audit.js, security.js
  api.test.js            API + unit test suite (node:test)
client/src/
  pages/                 14 feature pages
  components/            Layout, UI kit
  context/               Auth, Theme
  lib/                   api client, permissions
```

## Running

```bash
npm run dev          # API + Vite
npm run dev:server   # API only
npm run dev:client   # Vite only
npm test             # API tests
npm run build        # client build
node server/cli.js status
```

Vite proxies `/api` → `http://127.0.0.1:4000`.

## Adding a module

1. **Schema** — add `server/db/migrations/000N_name.sql`, then `npm run migrate`.
2. **Routes** — add to `server/routes-enterprise.js` (relational modules) or `routes.js`.
3. **Auth** — guard with `requirePermission('module.action')`; register permissions in `server/tenancy.js`.
4. **Audit** — mutations are logged automatically by `middleware/audit.js`.
5. **UI** — create `client/src/pages/YourPage.jsx`, add a route in `App.jsx`, add a nav entry in `Layout.jsx` with `perm`.
6. **Tests** — append to `server/api.test.js`; use `tokenFor(email, password)`.

## Permission model

```
ROLE_PERMISSIONS in server/tenancy.js
  super_admin → ['*']
  admin       → everything except tenants.*
  manager     → operational + ipam.manage + audit.view
  support     → customers, billing, tickets, leads
  technician  → tickets, network, inventory, jobs
  customer    → portal.view
```

Per-user overrides: `permissions: []` (grant) and `deniedPermissions: []` (revoke).

```js
router.get('/thing', authRequired, requirePermission('thing.view'), handler);
```

Notes (enforced by tests in `server/improvements.test.js`):

- `permissions` / `deniedPermissions` are a **platform-owner power**: only
  `super_admin` may set them via `POST/PUT /users`. A tenant admin cannot
  self-grant `'*'` and reach `requirePermission` routes.
- Use `requireRole(...)` only when the handler is genuinely role-specific
  (e.g. routes customers also reach, or where the permission map would grant a
  role the UI never shows the module to). Every other guard should be
  `requirePermission` so `deniedPermissions` works end to end.
- A restore (`POST /api/backups/:id/restore`) replaces the whole platform, so
  the server accepts it from `super_admin` only.

## Code style

- CommonJS on the server, ESM on the client
- No new runtime dependencies without discussion — `node:sqlite` replaces an ORM
- Every mutation must be authorization-guarded and validated
- Never log secrets; never return `password_hash`
- `npm run lint` (ESLint, flat config in `eslint.config.js`) must stay clean;
  CI runs it before the test suites. The config forbids `delete record.id` and
  `Object.assign(record, req.body)` in handlers — both caused real bugs.

## Testing conventions

Backend: `node:test` + built-in `fetch`. Tests boot the real Express app on an ephemeral port, so they exercise middleware, auth and storage together. `NODE_ENV=test` disables rate limiting and request logging.

```bash
npm test            # backend tests (API, security, migration, services, adapters)
npm run lint        # ESLint
npm run test:client # React tests (Vitest + Testing Library + jsdom)
npm run test:all    # backend + client
```

Node **22.22.2+** is mandatory: `node:sqlite` ships from 22.5 and jsdom 31 requires ^22.22.2. CI, Docker and `.nvmrc` all use Node 22 LTS.

`server/services/mailer.test.js` talks to an in-process SMTP sink, so the protocol path (EHLO/AUTH/MAIL/RCPT/DATA/QUIT, dot-stuffing, RFC 2047 subjects) is exercised for real. `server/services/suspender.test.js` and `server/automation.api.test.js` write to a temporary database via `ISP_DB_FILE` — they never touch `server/data/db.json` or production data.

Client tests live next to the code (`*.test.jsx`). `client/src/test/setup.js` registers `jest-dom`, resets mocks and stubs `ResizeObserver`/`matchMedia`. Prefer testing behaviour (what the user sees, which request is sent) over implementation details.
