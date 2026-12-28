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

### Platform
- **JWT authentication** with 5 roles: `admin`, `manager`, `support`, `technician`, `customer`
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

Uses Node's built-in test runner (18 tests) against the real Express app on an ephemeral port. Covers health, auth rejection, token enforcement, dashboard KPIs, role-based access control, the customer portal, invoice payments, inventory stats & assignment, lead conversion, expense → P&L propagation, bulk action permissions, audit trail capture, global search, invoice print payloads, profile/password validation and the rate limiter.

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
│   ├── api.test.js       # API test suite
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

## 📄 License

MIT — see [LICENSE](LICENSE).
