# Production readiness report — hardening pass 4 (enterprise expansion)

_Branch `arena/13132f0f-isp-arena`. Statuses: **PASS** (implemented + tested), **FAIL**, **BLOCKED** (hardware/credentials), **NOT IMPLEMENTED**, **NOT TESTED**._

## Authentication & sessions — PASS

| Item | Status | Evidence |
|---|---|---|
| HttpOnly cookie sessions | **PASS** | `server/session.test.js` (10 tests) — attributes, cookie-only auth |
| CSRF (double-submit + Origin) | **PASS** | token required; production strict-origin mode rejects missing/foreign Origin and cross-site `Sec-Fetch-Site`; bearer exempt (11 session tests) |
| Session revocation | **PASS** | logout clears cookies; logout-all invalidates all devices |
| Fixation / replay | **PASS** | fresh `jti` per login; forged cookie 401 |
| Password hashing & reset | **PASS** | bcrypt 10, single-use hashed reset tokens, rate-limited |
| Role coverage | **PASS** | admin, manager, support, technician, customer logins tested |
| Backward compatibility | **PASS** | login still returns a bearer token; existing API tests unchanged |

## CSP, headers, XSS, CORS — PASS

- Strict CSP (`script-src 'self'`, no `unsafe-eval`, `object-src 'none'`), `nosniff`, strict referrer policy, permissions policy, COOP, HSTS in production, CSP `frame-ancestors` configurable for previews.
- `server/xss.test.js` (4) proves payloads round-trip as JSON and are never reflected into HTML; `client/src/pages/Xss.test.jsx` proves React renders stored payloads as text (no `<script>`/`<img>` nodes).
- `eval()` removed from the seed generator.
- CORS: explicit `CORS_ORIGINS` allowlist with credentials; permissive CORS only outside production.

## Database & integrity — PASS (with documented limits)

| Item | Status | Notes |
|---|---|---|
| Atomic JSON writes | **PASS** | temp file + fsync + rename, mode 0600; failed mutations never hit disk |
| Concurrent writes | **PASS** | inter-process lock file around read-modify-write; 4 processes × 25 increments → 100 (no lost updates); stale-lock takeover; live lock never stolen; clear timeout |
| Corrupt database handling | **PASS** | malformed JSON quarantined; a valid file with a failing migration is preserved byte-for-byte and reported as a migration error (tests) |
| Migration checksums | **PASS** | SHA-256 per migration, drift aborts startup (test) |
| Payment idempotency / overpay | **PASS** | 6 API tests; replay returns original payment |
| Backup / restore drills | **PASS** | previous suite retained |
| PostgreSQL support | **NOT IMPLEMENTED** | no code, no claims — roadmap only |
| Multi-process JSON writes | **PASS (single host)** | lock file guards cross-process writes on a shared filesystem; not safe on network filesystems |

## Rate limiting — PASS (SQLite multi-instance)

Memory (single instance) and SQLite (atomic UPSERT across instances) stores; requesting SQLite in production without it **fails startup** instead of silently degrading, while development keeps a warned memory fallback (tests). login, password reset, payments, reminders, integration tests limited. Tests cover cross-instance limits, spoofed `X-Forwarded-For`, and per-account buckets. Redis: **NOT IMPLEMENTED** (documented as a drop-in third store).

## Tenant isolation — PASS

23-test suite retained; new `server/tenant.extra.test.js` (7) covers staff directory scoping, cross-tenant user writes (404), super-admin minting/promotion (403), `tenantId`/`tokenVersion`/password mass assignment, caller-tenant stamping, and audit-log isolation including logins.

## Testing & CI

`npm test` **230/230**, `npm run test:client` **45/45**, `npm run build` OK, migrations/integrity/preflight via the repo scripts.

- CI: [run 52423707232](https://github.com/harissaeed030/isp-arena/actions/runs/52423707232) — all steps green on `be93f33` (previous pass: run 52420717521 on `3d97c2b`).
- Clean-clone verification (`git clone` → `npm ci` → migrate → `npm test`): 230/230 backend, client 45/45, build OK; no `.lock`/`.tmp` leftovers.
- A clean-clone failure in this pass was fixed, not hidden: `api.test.js` hard-coded another customer's invoice id, which flaked when seed ownership differed; it now resolves ownership via `/portal/me`.

## Enterprise expansion

Implemented and tested: KYC, encrypted PPPoE credentials, subscriber history, CSV import/export, discount/tax invoices, idempotent late fees, cashbook, SLA deadlines + escalation, read-only AI insights/ask, enterprise analytics (MRR/ARPU/branch/SLA), attendance/leave, payroll preview, OLT/ONU **metadata**, gateway status. Partial: recurring card billing, serial/MAC inventory, internal ticket notes, generic approval workflows, payroll. Blocked: MikroTik/RADIUS/OLT live, payment gateway. Not implemented: PDF/Excel exports, vendor OLT protocols, latency/packet-loss polling, fibre mapping. Full matrix: [ENTERPRISE.md](ENTERPRISE.md).

## V5 foundation

Implemented and tested in `server/v5.foundation.test.js` (9 tests, schema v5):
governed read-only AI agents (4 agents, 8 allowlisted tenant-scoped tools, prompt-injection
refusal, per-tenant kill switch, daily budget, SHA-256 prompt hashing instead of prompt
storage), an approval queue with dual control (the proposer cannot approve their own
proposal), 7-day expiry, admin-only decisions, a single allowlisted executor that creates
only an internal ticket, and full audit entries for approve/reject; an append-only event log
(`GET /events`, `server/v5.events.test.js`, 10 tests, schema v7) recording only successful
writes with age/row retention and tenant scoping; a fail-closed upgrade path
(`server/v5.migration.test.js`, 4 tests) where a pre-V5 database gains the new collections
with business data byte-identical but AI arriving **disabled + kill switch on** until an
operator opts in; an OpenAPI 3.1 document generated from the live router stack
(`server/v5.openapi.test.js`, 8 tests) with contract tests proving no invented or missing
operations; a digital twin (`/twin/state` graph from real
OLT/ONU/customer rows, `olt_failure` simulation with revenue-at-risk, `node_failure`
returning `mapped: false` rather than invented impact), and platform status + deep health
(DB read, SQLite `quick_check`, backup dir, rate-limit store). Agents are asserted to leave
business collections byte-identical. Full plan and honest status: [V5_ROADMAP.md](V5_ROADMAP.md).

## Module classification (unchanged unless noted)

PASS: auth/sessions, RBAC, tenant isolation, customers, billing/invoices/payments, tickets, jobs, inventory, leads, expenses/P&L, reports, audit, IPAM, automation, portal, backups, SMTP client, MikroTik client, RADIUS provisioning, SMS/WhatsApp adapters, multi-tenant/branch core.
BLOCKED (hardware/credentials): MikroTik live device, FreeRADIUS NAS, OLT/GPON, SMTP delivery, Twilio, WhatsApp, payment gateway.
NOT IMPLEMENTED: PostgreSQL, Redis rate-limit store, marketplace/plugin signing, event streaming/warehouse, workflow runtime, mobile apps, GIS/fibre maps, MFA/device trust.
NOT TESTED: live provider delivery, real hardware, browser E2E on physical devices, load/performance.

## Known limitations

Tokens remain in `localStorage` only for legacy clients (the SPA no longer writes them). Inline styles are allowed in CSP by necessity. Rate limiting with `RATE_LIMIT_STORE=memory` is per process. JSON persistence is guarded by a host-local file lock (safe for multiple processes on one host, not for network filesystems); the SQLite core remains the multi-instance store. No app-layer hSTS outside production.
