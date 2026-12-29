# Production readiness report

_Last verified: 2026-12-28 · branch `arena/13132f0f-isp-arena` · commit `d059676`_
Honest statuses: **PASS** (implemented and tested), **BLOCKED** (needs hardware/credentials we do not have), **NOT TESTED** (code exists, no live environment).

## CI

| Check | Status | Evidence |
|---|---|---|
| GitHub Actions workflow | **PASS** | [run 52415782298](https://github.com/harissaeed030/isp-arena/actions/runs/52415782298) — install, migrate, API tests, client tests, integrity, build, preflight all green |
| Toolchain | **PASS** | Node 22.22.3; engines `>=22.22.2` (jsdom 31 + `node:sqlite`); pin in CI, Dockerfile, `.nvmrc` |

The previous CI failure was purely a Node 20 vs jsdom 31 engine conflict. The app already required Node ≥ 22.5, so CI moved to 22 LTS instead of downgrading packages.

## Tests

```
npm test            125/125   (API, security, migration, services, adapters)
npm run test:client  39/39    (Vitest + Testing Library + jsdom)
npm run build        OK
node server/cli.js integrity   ok
npm run preflight    ok (dev warnings only)
```

Suites: `api.test.js` (31), `security.test.js` (23), `automation.api.test.js` (12), `migration.test.js` (5), `preflight.test.js` (5), `hardening.test.js` (9), `integrations.api.test.js` (5), mailer (12), suspender (13), SMS (6), WhatsApp (4). Client: permissions, UI kit, login, customers, automation, layout/nav gating, integrations.

## Security

| Area | Status | Notes |
|---|---|---|
| Authentication / JWT | **PASS** | HS256 pinned; `alg=none` rejected; token-version invalidation; expiry handled |
| Password storage / reset | **PASS** | bcrypt cost 10; single-use hashed reset tokens; sessions revoked on reset |
| Login abuse controls | **PASS** | IP+account and account-wide limiters; decoy bcrypt compare hides account existence |
| RBAC | **PASS** | Roles + permission groups enforced server-side; nav gating tested |
| Tenant isolation | **PASS** | Record-level checks on every ID endpoint; create paths stamp tenant; 23 regression tests |
| Customer data access | **PASS** | Portal users can only read their own customer, invoices, tickets |
| Mass assignment | **PASS** | Allow-lists on customers/invoices/tickets/jobs |
| Input validation | **PASS** | JSON limits, status/plan/amount validation, 400/413/404 semantics |
| SQL injection | **PASS** | Prepared statements only in SQLite layer |
| XSS | **PASS** | No `dangerouslySetInnerHTML`; React escaping; CSP not set (see limitations) |
| CORS / proxy trust | **PASS** | Same-origin by default in production; `TRUST_PROXY` is a hop count |
| Sensitive exposure | **PASS** | Passwords/tokens masked or omitted in every response |
| Audit logging | **PASS** | Mutations recorded; suspension + reset-email failures logged |
| Financial integrity | **PASS** | Payment bounds, 409 on settled invoice, deletion guards |

Known limitations: bearer tokens live in `localStorage` (XSS impact), no CSP/hSTS at the app layer (set at nginx), in-memory rate-limit buckets per process, and JSON store writes are whole-file (single-writer).

## Database & data protection

| Item | Status | Notes |
|---|---|---|
| Schema + FKs + indexes | **PASS** | SQLite migrations, FK enforcement, integrity check |
| Migration safety | **PASS** | Test builds a pre-tenancy DB, preserves ids/amounts, second migration is a no-op |
| Transactional migrations | **PASS** | Each migration wrapped in BEGIN/COMMIT with rollback |
| Backup / verify / restore | **PASS** | Checksums; restore takes a pre-restore snapshot; drilled on a disposable copy |
| Preserve production data | **PASS** | Tests use `mkdtemp` copies; no real data modified in this work |
| Postgres cutover | **NOT TESTED** | JSON+SQLite architecture retained; documented roadmap only |

## Modules

| Area | Status | Notes |
|---|---|---|
| Dashboard / analytics | **PASS** | Role-aware KPIs, charts, technician/support focus cards |
| Customers / packages | **PASS** | CRUD, plan changes, bulk actions, history |
| Billing / invoices / payments | **PASS** | Generation, partial payments, balances, print view, reminders |
| Tickets / field jobs | **PASS** | Assignment, status flows, ownership checks |
| CRM / leads | **PASS** | Pipeline stages, conversion to subscriber |
| Inventory / warehouse | **PASS** | Stock, assignment, stats |
| Finance / P&L | **PASS** | Expenses → monthly P&L |
| Reports / audit / search | **PASS** | Date-range reports, global search, audit trail |
| IPAM | **PASS** | Pools, allocations, conflict-safe unique IPs |
| Multi-tenant / branches | **PASS** | Tenant-scoped reads/writes + tests; branch field support |
| Customer portal | **PASS** | Own data, invoices, tickets, password change |
| Automation (suspend/reconnect) | **PASS** | Grace policy, dry runs, scheduler, audit, payment reconnect |
| MikroTik RouterOS | **BLOCKED** | Real binary API client implemented; no router to verify against |
| FreeRADIUS | **BLOCKED** | radcheck/radreply/radacct provisioning implemented; no NAS/live server |
| SMTP | **BLOCKED** | Real client + STARTTLS; needs credentials to deliver externally |
| SMS (Twilio) | **BLOCKED** | Real REST adapter + tests against mocks; needs account SID/token |
| WhatsApp Cloud API | **BLOCKED** | Real Graph API adapter + tests; needs phone ID/token |
| OLT / ONU / GPON | **BLOCKED** | Contract documented only — vendor hardware required |
| Payment gateway | **BLOCKED** | Manual/portal ledger only; no merchant account supplied |
| Employee HR / attendance | **BLOCKED** | Not implemented; staff + permissions exist |
| Barcode/QR inventory labels, PDF export | **NOT TESTED** | Out of scope in this pass |

## Frontend

Full-route smoke was executed against the live API in a jsdom browser for all 24 authenticated routes plus the portal: every page rendered with real data, no console errors; technician/support navigation gating verified; dark-mode toggle persisted. The harness is intentionally not committed (it needs a running server). Component tests cover the same permission logic statically.

## Remaining blockers

1. **Server/VPS access, DNS, TLS** — deployment cannot be executed from this sandbox; `docs/DEPLOYMENT.md` is the runbook.
2. **MikroTik / FreeRADIUS / OLT hardware** — verification requires reachable devices.
3. **SMTP / Twilio / WhatsApp / payment-gateway credentials** — adapters are implemented and fail honestly without them.
4. **Postgres and HR/attendance** — designed but not implemented; no claims made.

## Reproduce

```bash
npm ci && npm --prefix client ci --legacy-peer-deps
npm run migrate && npm test && npm run test:client
npm run build && npm run preflight
```
