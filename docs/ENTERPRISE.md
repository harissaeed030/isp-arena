# Enterprise expansion — feature status

Statuses: **IMPLEMENTED** (real behaviour + tests) · **PARTIAL** (core backend, known gaps) · **BLOCKED** (needs hardware/credentials) · **NOT IMPLEMENTED** (no code).

## Phase 1 — Subscriber management

| Feature | Status | Detail |
|---|---|---|
| Lifecycle (status, join, churn, suspend/reactivate) | IMPLEMENTED | existing status flow + automation |
| KYC documents | IMPLEMENTED | `POST/PUT/GET /customers/:id/kyc`; document numbers masked until verified; verification is manager/admin only |
| PPPoE credentials | IMPLEMENTED | `PUT/GET /customers/:id/pppoe`; AES-256-GCM at rest (`PPPOE_SECRET`), never serialised; unique username; validated |
| Plans & bandwidth profiles | IMPLEMENTED | existing plans (speed/upload/cap/price) |
| Suspension / auto-reactivation | IMPLEMENTED | existing automation + `suspender` service |
| Customer history | IMPLEMENTED | `GET /customers/:id/history` (invoices, payments, tickets, jobs, suspensions, reminders, totals) |
| Bulk import/export | IMPLEMENTED | `POST /customers/import` (≤1000 rows, validation, dedupe) and `GET /exports/customers.csv` |
| Self-service portal | IMPLEMENTED | existing `/portal/*` |

## Phase 2 — Billing & finance

| Feature | Status | Detail |
|---|---|---|
| Monthly invoice generation | IMPLEMENTED | `POST /invoices/generate` (+ discount/tax) |
| Recurring billing | PARTIAL | monthly generation + automation; no card-on-file charging |
| Payments (manual/portal) | IMPLEMENTED | bounds, idempotency, partial payments |
| Reminders | IMPLEMENTED | email/SMS/WhatsApp with staged delivery |
| Discounts & tax | IMPLEMENTED | `customer.discountPercent`, `settings.billing.taxPercent` applied at generation |
| Late fees | IMPLEMENTED | `POST /invoices/apply-late-fees` (percent + flat + grace, idempotent) |
| Cashbook | IMPLEMENTED | `GET /cashbook?date=` (opening/collections/expenses/closing, by method) |
| P&L / financial reports | IMPLEMENTED | existing reports + `GET /exports/financial.csv` |
| Payment gateway | BLOCKED | `GET /integrations/gateway` reports unconfigured; needs a merchant account, nothing is simulated |

## Phase 3 — MikroTik

| Feature | Status |
|---|---|
| RouterOS client, PPPoE provisioning, sessions, enable/disable | IMPLEMENTED, **BLOCKED for live verification** (no router) |
| Profile sync / interface QoS | PARTIAL (client + endpoints; device verification required) |
| Router config backup/restore, command audit | NOT IMPLEMENTED (device-specific, needs hardware) |

## Phase 4 — Network / NOC

Existing `GET /network/nodes`, `/network/stats`, uptime and status fields; alerts via existing notifications. Latency/packet-loss polling, traffic graphs and topology need real devices → **BLOCKED**. Enterprise analytics exposes node health counts.

## Phase 5 — OLT/ONU/GPON

| Feature | Status |
|---|---|
| OLT inventory | IMPLEMENTED (metadata: `GET/POST /olts`, `PUT /olts/:id`) |
| ONU registry | IMPLEMENTED (`GET/POST /onus`, `PUT /onus/:id`; unique serial, customer binding) |
| Optical levels, PON utilisation, diagnostics, fibre map | BLOCKED — adapters report `implemented:false` (`GET /integrations/olt`); vendor access + hardware required |
| Vendor adapters (Huawei/ZTE/Nokia/VSOL) | NOT IMPLEMENTED (registered as unsupported, never faked) |

## Phase 6 — Support & SLA

Tickets, priorities, assignment, messages, technician jobs: existing. New: SLA deadlines on creation (`slaDueAt`, 2/4/12/24/72h), `GET /sla/policy`, `POST /tickets/:id/escalate` (manager/admin, priority bump, breach flag, notification). Internal staff notes: existing message model (no separate internal flag) → **PARTIAL**.

## Phase 7 — Inventory & field ops

Existing inventory CRUD, assignment, jobs, stats. Serial/MAC tracking and replacement history: **NOT IMPLEMENTED** (needs a schema addition; tracked as roadmap).

## Phase 8 — Staff & business

| Feature | Status |
|---|---|
| RBAC + activity logs + audit | IMPLEMENTED |
| Attendance | IMPLEMENTED (`GET/POST /staff/attendance`, self vs manager) |
| Leave workflow | IMPLEMENTED (`GET/POST /leaves`, approve/reject with audit) |
| Payroll | PARTIAL — read-only `GET /staff/payroll/preview`; no disbursement, no tax rules |
| Branch/franchise management | IMPLEMENTED (existing) |
| Approval workflows | PARTIAL — leave approvals implemented; generic multi-step workflows not |

## Phase 9 — AI assistant

`GET /assistant/insights` and `POST /assistant/ask` are deterministic, tenant-scoped and **read-only** (a test hashes business collections before/after). Covers revenue/trend, churn risk scoring, duplicate/overpaid/orphan payment anomalies, ticket classification counts, network health, stock alerts. No external model, no automatic changes. NL chat beyond keyword routing: **PARTIAL**.

## Phase 10 — Enterprise analytics & exports

`GET /analytics/enterprise` (MRR, ARPU, billed/collected/outstanding, subscriber counts, disconnections, bandwidth, plan mix, branch performance, SLA). Exports: `GET /exports/customers.csv`, `/exports/financial.csv`, `/exports/branches.csv`. PDF/Excel: **NOT IMPLEMENTED** (no dependency added; CSV opens in Excel).

## Phase 11 — Security & reliability

Sessions/CSRF/Origin, rate limits, tenant isolation, backups, audit, migration checksums, inter-process DB lock: see `docs/SECURITY.md` and `docs/READINESS.md`. New endpoints reuse the same middleware; PPPoE secrets encrypted; assistant cannot mutate. Disaster recovery: `docs/BACKUP_RESTORE.md`.

## Phase 12 — UI/UX

New **AI Insights** page (`/insights`) with metric cards, churn/anomaly lists, inventory/network panels and a read-only question box. Existing responsive shell, dark/light theme, tables, pagination and charts retained. Dedicated UIs for attendance/leaves/OLT/KYC are **NOT IMPLEMENTED** (API + docs only in this pass).

## Credentials / hardware required

MikroTik (host/user/password), FreeRADIUS NAS, OLT vendor access, SMTP, Twilio, WhatsApp, payment gateway merchant account. None can be verified in this environment.

## Migrations

No destructive migration. `schemaVersion` bumped to 4; additive collections `olts`, `onus`, `attendance`, `leaves` (+ existing `sessions`, `passwordResets`) are created empty on first read. Existing customers gain `kycStatus`/`kycDocuments`/`pppoe*` and `discountPercent` only when used.
