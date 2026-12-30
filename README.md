# ISP Arena

**Complete, advanced ISP management platform** — subscribers, plans, billing, network operations, field teams, support tickets, analytics and a self-service customer portal, in one modern web app.

Built with **React + Vite + Tailwind CSS** on the front, **Node.js + Express (JWT auth)** on the back, and a zero-setup JSON data store that seeds itself with realistic demo data on first boot.

```
┌──────────────────────────────────────────────────────────────┐
│  Admin / Manager / Support / Technician dashboards           │
│  Subscribers · Plans · Invoices · Payments · Tickets         │
│  Network POPs · Field jobs · Usage · Reports · Settings      │
├──────────────────────────────────────────────────────────────┤
│  Customer self-service portal (own plan, usage, bills, tickets)│
└──────────────────────────────────────────────────────────────┘
```

---

## ✨ Features

### Subscriber management
- Full customer records (contact, CNIC, address, city/area, join date, status)
- Search, filter by status, pagination, CSV export
- Customer 360° profile: plan, connection details (router, IP, ONT serial), invoices, payments, usage and tickets in one view
- Plan changes and status changes (active / suspended / pending / churned)

### Plans & products
- Home, Fiber and Business plan tiers with speed, data cap, price and feature lists
- Live subscriber count and MRR per plan
- Guardrails: a plan with active subscribers cannot be deleted

### Billing & payments
- One-click **monthly invoice generation** for all active customers (idempotent — skips existing months)
- Partial and full payments, multiple payment methods (Cash, JazzCash, EasyPaisa, Bank Transfer, Card)
- Automatic invoice status transitions (`pending` → `paid`), payment ledger with references
- Overdue tracking and collection-rate KPIs

### Network operations
- POP / Core / Backbone node inventory with capacity, utilization, uptime and status
- Online, degraded and offline states with per-node capacity bars
- Take nodes offline / bring them online, add and configure nodes

### Sales pipeline
- Kanban board across `new → contacted → survey → proposal → won / lost`
- Lead value rollups per stage, source tracking, owner assignment
- **One-click conversion** of a lead into a customer + subscription record

### Support desk
- Tickets with category, priority and lifecycle (`open` → `in_progress` → `resolved` → `closed`)
- Staff assignment and threaded conversations between customer and support
- Filtering by status and priority

### Inventory & equipment
- SKUs for routers, ONTs, switches, OLTs, cabling and power gear
- Stock vs assigned counts, value on hand, low-stock (reorder) alerts
- Assign equipment to a customer — stock levels update automatically

### Finance & P&L
- Operating expense ledger by category, vendor and payment method
- Collected revenue vs expenses vs profit, monthly margin
- Net profit, expense breakdown and 6-month P&L included in reports

### Field operations
- Scheduled / in-progress / completed jobs assigned to technicians
- Installation, repair, maintenance and survey job types

### Analytics
- Dashboard: revenue trend, plan mix, node utilization, city distribution, live alerts
- Reports: MRR, ARPU, churn rate, revenue by plan and city, payment-method breakdown, support load
- Bandwidth usage per subscriber with data-cap utilization

### Invoicing & documents
- Printable invoice / “save as PDF” view per invoice (company header, tax, payments)
- **Dunning**: send SMS reminders to every overdue invoice in one click
- Reminder history with message bodies

### Enterprise platform
- **Multi-tenancy** — isolated tenants and branches with server-enforced data scoping
- **Granular permissions** — 19 permission domains across 6 roles, with per-user grant/deny overrides
- **IP address management** — CIDR pools, VLANs, conflict-safe allocation (unique-index protected), release and utilization
- **RouterOS integration** — real MikroTik binary API client (connect, authenticate, PPPoE secrets, active sessions) with honest failure reporting
- **RADIUS** — provisions FreeRADIUS-compatible `radcheck`/`radreply`/`radacct`; accounts authenticate for real
- **Relational core** — SQLite schema with migrations, foreign keys, indexes and transactions
- **Backups & recovery** — checksummed full snapshots, verified restores, automatic pre-restore safety snapshot, integrity checks
- **Password reset** — hashed single-use tokens, 30-minute expiry, no user enumeration
- **Session control** — real per-device session rows (keyed by JWT id): individual sign-out, 12 h idle timeout, 10-session cap, device/last-seen view, plus token-version "revoke all"
- **Step-up authentication** — destructive operations (role changes, MFA reset, backup restore, tenant delete, AI kill switch) demand a fresh password + authenticator check when the account has MFA enrolled
- **Dark / light theme** and role-specific dashboards (support queue, technician jobs)
- **Operator CLI** — `status`, `migrate`, `backup`, `verify`, `restore`, `integrity`

### Platform
- **JWT authentication** with 6 roles: `super_admin`, `admin`, `manager`, `support`, `technician`, `customer`
- Role-based route and API authorization
- Staff management (create users, change roles, enable/disable)
- In-app notifications with unread badge
- **Audit trail** of every state-changing action (user, role, action, endpoint, IP)
- **Global search** (`⌘K` / `Ctrl+K`) across customers, tickets, invoices and leads
- **Bulk actions** on customers: activate, suspend, invoice or delete in one go
- My Account page: profile update + password change
- Security: login rate limiting, security headers, `trust proxy`, role-guarded APIs
- Company/billing settings incl. maintenance mode switch
- Self-seeding demo database + REST API + automated test suite

---

## 📦 Deploy

Post-deploy verification is built in — `npm run deploy:check -- --url http://127.0.0.1:4000
--email owner@example.com --password '…'` checks liveness, deep health, security headers, the SPA
bundle, the owner login and (most importantly) that the demo passwords are rejected, then exits
non-zero if anything is off.


Production deployment (Docker Compose or systemd + nginx) is documented in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md):

```bash
npm run build && npm run preflight
docker compose up -d --build     # or: sudo systemctl start isp-arena
```

`npm run preflight` refuses to pass with default demo passwords, pending migrations,
a missing build or a short `JWT_SECRET`.

## 🚀 Quick start

Requires **Node.js 18+**.

```bash
# 1. install dependencies (API + web client)
npm run install:all

# 2. run API (:4000) and web app (:5173) together
npm run dev
```

Open **http://localhost:5173** and sign in with a demo account.

### Production-style build (single service)

```bash
npm run build     # builds the React client into client/dist
npm start         # Express serves the API *and* the built client on :4000
```

---

## 🔑 Demo accounts

| Role | Email | Password |
|------|-------|----------|
| Super admin | `super@isparena.com` | `super123` |
| Admin | `admin@isparena.com` | `admin123` |
| Manager | `manager@isparena.com` | `manager123` |
| Support | `support@isparena.com` | `support123` |
| Technician | `tech@isparena.com` | `tech123` |
| Customer (portal) | `customer@isparena.com` | `customer123` |

The login screen has one-click chips for each demo role.

---

## 🧪 Tests

```bash
npm test
```

Uses Node's built-in test runner (**320 tests**) against the real Express app on an ephemeral port, including a 23-test security regression suite (two-tenant IDOR, mass assignment, JWT forgery, payment tampering), a migration/backup drill on disposable copies, cookie sessions/CSRF + strict Origin, inter-process database locking, CSP headers, XSS payloads, payment idempotency, DB corruption handling, migration checksums, distributed rate limits, tenant-staff/audit isolation, a real SMTP conversation against an in-process sink, Twilio/WhatsApp adapters tested against local HTTP mocks, automation dry runs, grace periods and payment-triggered reconnection. On the client, Vitest + Testing Library cover permissions, navigation gating, the UI kit, login, customers, the automation console, the integrations page, AI insights and XSS escaping (**58 tests**).

Agents can run as a supervised team: `POST /ai/orchestrations` executes several governed agents in
one pass with per-agent timeouts, bounded retries and de-duplicated, approval-gated proposals, and
returns a deterministic coordination score plus one audit row per agent. It coordinates; it never
gains authority.

The Digital Twin console (`/twin`) leads with a SIMULATED banner and provenance lists before any
figure, so nobody mistakes a model for telemetry; it pairs failure impact with recovery estimates,
assumptions and confidence.

The digital twin can estimate recovery, not just impact: `POST /twin/recovery/estimate` is a
read-only, deterministic calculator over the recorded topology — repair duration from
operator-supplied effort figures, technician availability from the real job board, sequential
subscriber restoration batches, MRR-prorated revenue exposure, plus explicit assumptions,
confidence and limitations. It never contacts or configures network equipment.

Workflow rules run on a durable background scheduler (`GET/PUT /workflows/scheduler`, admin-only
`POST /workflows/scheduler/tick`): a cross-process lease stops two workers from double-running,
failures back off exponentially with jitter and dead-letter after `maxAttempts`, and every tick
lands in the run log with `trigger: "scheduler"`. Ticks only create approval-gated proposals.

Agent guardrails have their own harness: `npm run eval:agents` runs 50 labelled checks over the
live API (declared tools, read-only output, approval gating, injection/oversize refusal for every
agent, determinism, RBAC, no fabricated telemetry) against a throwaway seeded database and exits
non-zero on any failure. It scores contract compliance, not answer quality — there is no external
model and no hand-written gold answers.

Enterprise coverage: super-admin permissions, **tenant isolation**, permission gating on
integrations/backups/security, password-reset lifecycle (single use + session revocation),
`logout-all` revocation, migration idempotency, IPAM conflicts/exhaustion/range validation,
RADIUS attribute provisioning, backup create/verify/integrity, RouterOS protocol codec
round-trips and honest connection failures.

---

## 📁 Project structure

```
isp-arena/
├── server/
│   ├── index.js          # HTTP entrypoint
│   ├── app.js            # Express app factory (used by tests)
│   ├── routes.js         # REST API (~50 endpoints)
│   ├── middleware/auth.js# JWT sign/verify + requireRole
│   ├── db.js             # JSON persistence helpers
│   ├── seed.js           # Demo data generator
│   ├── api.test.js       # API test suite (31 tests)
│   ├── security.test.js  # tenant isolation, JWT, mass assignment, payments (23)
│   ├── migration.test.js # migration + backup/restore drills (5)
│   ├── automation.api.test.js  # automation + SMTP reset tests (12)
│   ├── services/         # mailer + suspender (with 20 focused tests)
│   ├── routes-enterprise.js # tenancy, IPAM, integrations, backups
│   ├── tenancy.js        # roles, permissions, tenancy migration
│   ├── bootstrap.js      # SQLite migrations + demo seeding
│   ├── backup.js         # snapshot / verify / restore / integrity
│   ├── cli.js            # operator CLI
│   ├── db/sqlite.js      # relational core + migration runner
│   ├── db/migrations/    # versioned SQL schema
│   ├── integrations/     # mikrotik.js (RouterOS API), radius.js
│   └── data/db.json      # Created on first run (git-ignored)
├── client/
│   └── src/
│       ├── pages/        # Dashboard, Customers, Billing, Network, Leads,
│       │                 # Inventory, Finance, Audit, InvoicePrint, Portal, …
│       ├── components/   # Layout, UI kit
│       ├── context/      # Auth context
│       └── lib/api.js    # fetch wrapper + formatters
└── .github/workflows/ci.yml
```

---

## 🔌 API overview

All endpoints are under `/api`. Private routes require `Authorization: Bearer <token>`.

| Area | Endpoints |
|------|-----------|
| Auth | `POST /auth/login`, `GET /auth/me` |
| Dashboard | `GET /dashboard` |
| Customers | `GET/POST /customers`, `GET/PUT/DELETE /customers/:id` |
| Plans | `GET/POST /plans`, `PUT/DELETE /plans/:id` |
| Subscriptions | `GET/POST /subscriptions`, `PUT /subscriptions/:id` |
| Billing | `GET /invoices`, `GET /invoices/:id`, `POST /invoices`, `POST /invoices/generate`, `PUT /invoices/:id/pay`, `POST /customers/bulk` |
| Payments | `GET/POST /payments` |
| Tickets | `GET/POST /tickets`, `GET/PUT /tickets/:id`, `POST /tickets/:id/message` |
| Network | `GET/POST /network/nodes`, `PUT/DELETE /network/nodes/:id`, `GET /network/stats` |
| Inventory | `GET/POST /inventory`, `GET /inventory/stats`, `PUT/DELETE /inventory/:id`, `POST /inventory/:id/assign` |
| Sales | `GET/POST /leads`, `PUT/DELETE /leads/:id`, `POST /leads/:id/convert` |
| Finance | `GET/POST /expenses`, `DELETE /expenses/:id` |
| Audit | `GET /audit` |
| Search | `GET /search?q=` |
| Reminders | `POST /invoices/remind`, `GET /reminders` |
| Account | `PUT /auth/profile`, `POST /auth/change-password` |
| Field jobs | `GET/POST /jobs`, `PUT/DELETE /jobs/:id` |
| Reports | `GET /reports` |
| Usage | `GET /usage`, `GET /usage/:customerId` |
| Notifications | `GET/POST /notifications`, `PUT /notifications/read-all` |
| Staff | `GET/POST /users`, `PUT /users/:id` |
| Settings | `GET/PUT /settings` |
| Portal | `GET /portal/me`, `POST /portal/pay`, `POST /portal/tickets` |
| Health | `GET /health` |

---

## ⚙️ Configuration

| Variable | Default | Purpose |
|----------|---------|---------|
| `PORT` | `4000` | API port |
| `JWT_SECRET` | dev fallback | **Set this in production** |
| `NODE_ENV` | — | `test` silences request logging |

Copy `.env.example` to `.env` and supply a strong `JWT_SECRET` before deploying.

> **Note:** the JSON store (`server/data/db.json`) is ideal for demos and evaluation. For production, swap `server/db.js` for a real database (Postgres/MySQL) — the route layer only depends on the `readDB` / `updateDB` helpers.

---

## 🗺️ Roadmap

- [ ] Postgres/Prisma persistence layer
- [ ] Real payment gateway webhooks (JazzCash / EasyPaisa)
- [ ] RADIUS / MikroTik / OLT integration for live provisioning
- [ ] SMS/email notifications and dunning automation
- [ ] Invoice PDF generation and customer statements
- [ ] Audit log export + retention policy
- [ ] Multi-tenant (per-branch) support

---

## 🖥️ Operator CLI

```bash
node server/cli.js status      # schema, tables, row counts
node server/cli.js migrate     # apply pending SQLite migrations
node server/cli.js backup      # full snapshot (JSON + SQLite)
node server/cli.js backups     # list snapshots
node server/cli.js verify <id> # checksum + content verification
node server/cli.js restore <id># restore (takes a safety snapshot first)
node server/cli.js integrity   # referential + SQLite integrity check
node server/cli.js preflight   # production readiness (secrets, build, demo passwords)
```

## 📚 Documentation

| Guide | Contents |
|---|---|
| [Installation](docs/INSTALLATION.md) | requirements, setup, first run |
| [Development](docs/DEVELOPMENT.md) | architecture, adding modules, permissions |
| [Production](docs/PRODUCTION.md) | env vars, systemd, nginx, monitoring, upgrades |
| [Deployment](docs/DEPLOYMENT.md) | Docker, systemd, nginx, preflight, rollback |
| [Database](docs/DATABASE.md) | schema, migrations, transactions, Postgres roadmap |
| [API](docs/API.md) | every endpoint, permissions, examples |
| [MikroTik](docs/MIKROTIK.md) | router prep, config, protocol notes |
| [RADIUS](docs/RADIUS.md) | FreeRADIUS setup, provisioning, verification |
| [OLT/GPON](docs/OLT.md) | **status: blocked on hardware** + adapter contract |
| [Backup & Recovery](docs/BACKUP_RESTORE.md) | snapshots, drills, off-site copies |
| [Admin Manual](docs/ADMIN_MANUAL.md) | day-to-day operations |
| [Security](docs/SECURITY.md) | auth model, isolation, known limitations |
| [Troubleshooting](docs/TROUBLESHOOTING.md) | symptom → cause → fix |
| [Authentication](docs/AUTHENTICATION.md) | cookie sessions, CSRF, revocation, reset flow |
| [Enterprise expansion](docs/ENTERPRISE.md) | feature status across KYC, billing, SLA, AI, HR, OLT |
| [V5 roadmap](docs/V5_ROADMAP.md) | planet-scale AI platform: what ships today, what is blocked, what is next |
| [V6 Command Center Report](docs/V6_COMMAND_CENTER_REPORT.md) | evidence-based status: scorecard, bugs + root causes, security/DB findings, test + CI results, PR ledger, blockers |
| [Readiness Report](docs/READINESS.md) | PASS/BLOCKED status of every module, CI evidence, known limitations |

## ⚠️ Integration status

| Integration | Status |
|---|---|
| MikroTik RouterOS API | **implemented** (real protocol) — requires a reachable router + credentials |
| FreeRADIUS | **implemented** — tables provisioned; point `rlm_sql_sqlite` at the app DB |
| SMTP email | **implemented** (dependency-free client, live test/send) — requires credentials |
| SMS | **implemented** (Twilio REST, live test) — requires account SID + token |
| WhatsApp | **implemented** (Meta Cloud API, live test) — requires phone ID + token |
| Payment gateways | internal ledger + portal payments; no gateway credentials supplied |
| OLT / ONU / GPON | **not implemented** — no hardware/vendor access (see docs/OLT.md) |

Nothing above is simulated: unconfigured integrations report that state instead of faking success.

Automatic suspension/reconnection is implemented end-to-end: policy + grace period, RADIUS/MikroTik disable, audit log, background scheduler (`AUTOMATION_INTERVAL_MINUTES`), and automatic reconnection when a payment clears the balance.

## 📄 License

MIT — see [LICENSE](LICENSE).
