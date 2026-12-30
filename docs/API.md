# API Documentation

Base URL: `http://<host>:4000/api`

All responses are JSON. Authenticated requests send:

```
Authorization: Bearer <jwt>
Content-Type: application/json
```

Errors: `{ "error": "human readable message" }` with `400` (validation), `401`
(unauthenticated/expired), `403` (permission), `404`, `409` (conflict), `429` (rate limited),
`502` (upstream integration failure).

## Enterprise expansion (additive)

| Area | Endpoints |
|---|---|
| Subscribers | `GET /customers/:id/history`, `PUT/GET /customers/:id/pppoe`, `POST /customers/:id/kyc`, `PUT /customers/:id/kyc/:docId`, `GET /customers/:id/kyc`, `POST /customers/import` |
| Billing | `POST /invoices/apply-late-fees`, `GET /cashbook?date=` |
| SLA | `GET /sla/policy`, `POST /tickets/:id/escalate` |
| Assistant | `GET /assistant/insights`, `POST /assistant/ask` (read-only) |
| Analytics | `GET /analytics/enterprise` |
| Exports | `GET /exports/customers.csv`, `GET /exports/financial.csv`, `GET /exports/branches.csv` |
| HR | `GET/POST /staff/attendance`, `GET /leaves`, `POST /leaves`, `PUT /leaves/:id`, `GET /staff/payroll/preview` |
| OLT/ONU | `GET/POST /olts`, `PUT /olts/:id`, `GET/POST /onus`, `PUT /onus/:id`, `GET /integrations/olt` |
| Gateway | `GET /integrations/gateway` |

PPPoE secrets are encrypted (AES-256-GCM) and never returned; KYC numbers are masked until verified; the assistant and all exports are read-only.

## V5 foundation (additive)

| Area | Endpoints | Notes |
|---|---|---|
| AI agents | `GET /ai/agents`, `GET /ai/tools`, `GET /ai/status` | Registry is static and read-only; roles: admin, manager |
| AI runs | `POST /ai/agents/:id/run`, `GET /ai/runs` | Allowlisted read-only tools only; raw prompt never stored (SHA-256 hash + length) |
| AI governance | `POST /ai/kill-switch` | Admin (super admin / tenant admin); per-tenant daily budget and kill switch |
| AI approvals | `GET /ai/proposals?status=`, `POST /ai/proposals/:id/approve`, `POST /ai/proposals/:id/reject` | Admin-only decisions; dual control; 7-day TTL; only `open_review_ticket` is executable |
| Digital twin | `GET /twin/state`, `POST /twin/simulate` | Graph built from OLT/ONU/customer rows plus configured nodes; simulations are read-only |
| Workflow rules | `GET/POST /workflows/rules`, `PUT/DELETE /workflows/rules/:id`, `POST /workflows/run`, `GET /workflows/runs` | Rules only create approval-gated proposals (`source: workflow`); no execution. Admin writes, admin+manager reads. `dryRun: true` reports matches without creating anything |
| Workflow scheduler | `GET /workflows/scheduler`, `POST /workflows/scheduler/run` | Opt-in background evaluation with persisted retry/backoff state; admin-only manual Run now. Same proposal-only safety as manual runs |
| Events | `GET /events?type=&since=&limit=` | Append-only log of successful writes; tenant-scoped; bounded by `settings.events` (`retentionDays` 30, `maxRows` 5000, min 50); no mutation routes |
| Platform | `GET /platform/status`, `GET /platform/health/deep` | Deep health returns `503` when any probe fails; tenant count only for platform owners |

### Scheduled workflow evaluator

`GET /workflows/scheduler` (admin/manager) returns the background opt-in state,
interval, last/next run, consecutive failures and last error. Tenant staff receive
only their own tenant's run metadata; platform owners receive the global retry
state. `POST /workflows/scheduler/run` (admin only) forces one evaluation through
the same engine as `POST /workflows/run`; a tenant admin is restricted to their
own tenant, while a super admin can run all tenants. It does not bypass the
AI/workflow kill switches.
The background loop starts only when `WORKFLOW_SCHEDULER_INTERVAL_SECONDS` is
positive (default `0`). Optional retry settings are
`WORKFLOW_SCHEDULER_MAX_RETRIES` (default 3), `WORKFLOW_SCHEDULER_BACKOFF_MS`
(default 1000) and `WORKFLOW_SCHEDULER_MAX_BACKOFF_MS` (default 60000).

Each tenant has its own run-history row and audit entry. A failed attempt is
persisted before the response; retries use capped exponential backoff. After the
retry budget the background scheduler pauses until a super admin performs an
authenticated platform-wide manual run. Tenant-admin manual runs use separate
tenant retry state and do not reset the platform-wide budget. Scheduled
evaluation creates pending proposals only and never executes an action.

Agent error codes: `400 PROMPT_INJECTION`, `400 INVALID_INPUT`, `403 AI_DISABLED`,
`403 FORBIDDEN`, `404 UNKNOWN_AGENT`, `429 AI_BUDGET_EXCEEDED`, `403 DUAL_CONTROL`,
`409 PROPOSAL_EXPIRED`, `409 ALREADY_DECIDED`. Every agent response carries
`readOnly: true`, `governance.actionsExecuted: 0` and `proposedActions[]` with
`requiresApproval: true` / `executed: false`, plus a persisted proposal id. A separate
admin must approve the proposal (dual control — the proposer cannot approve their own); only
`open_review_ticket` executes, creating an internal ticket. Billing, customer outreach,
permissions and network configuration are always manual, and approval is refused while the
kill switch is on. Decisions and executions are written to the audit log.
Simulations return `mapped: false` with an explicit `reason` when no dependency data exists
instead of inventing impact. Events are recorded from real, successful API writes only (`auth.login`, `auth.session`,
`ai.agent_run`, `ai.proposal_decision`, `ai.kill_switch`, `api.write`); failed requests are
never recorded and the log holds no credentials. It is a durable bounded log, **not** a
message broker or stream. See [V5 roadmap](V5_ROADMAP.md).

## Authentication

Browser clients authenticate with the `isp_session` HttpOnly cookie issued by `POST /api/auth/login` and must send `X-CSRF-Token` (value of the `isp_csrf` cookie) on POST/PUT/PATCH/DELETE. Scripts may keep using `Authorization: Bearer <token>` (exempt from CSRF). `POST /api/auth/logout` clears cookies; `POST /api/auth/logout-all` revokes every device; `GET /api/auth/csrf` rotates the token.

All responses carry a strict CSP (`script-src 'self'`, no `unsafe-eval`), `nosniff`, a strict referrer policy and a permissions policy; HSTS is added in production.

## Authentication

| Method | Path | Body / notes |
|---|---|---|
| POST | `/auth/login` | `{email, password}` → `{token, user{permissions, tenantId, branchId}}` |
| GET | `/auth/me` | current user + tenant + branch + effective permissions |
| PUT | `/auth/profile` | `{name?, email?}` |
| POST | `/auth/change-password` | `{currentPassword, newPassword}` |
| POST | `/auth/logout-all` | bumps `tokenVersion`, revoking every issued token |
| POST | `/auth/forgot-password` | `{email}` — always 200; returns `devToken` only when SMTP is unconfigured and not production |
| POST | `/auth/reset-password` | `{token, newPassword}` — single use, 30 min TTL |

## Operational modules

| Area | Endpoints |
|---|---|
| Dashboard | `GET /dashboard` |
| Customers | `GET/POST /customers`, `GET/PUT/DELETE /customers/:id`, `POST /customers/bulk` |
| Plans | `GET/POST /plans`, `PUT/DELETE /plans/:id` |
| Subscriptions | `GET/POST /subscriptions`, `PUT /subscriptions/:id` |
| Invoices | `GET /invoices`, `GET /invoices/:id`, `POST /invoices`, `POST /invoices/generate`, `PUT /invoices/:id/pay`, `PUT /invoices/:id` |
| Dunning | `POST /invoices/remind`, `GET /reminders` |
| Payments | `GET/POST /payments` |
| Tickets | `GET/POST /tickets`, `GET/PUT /tickets/:id`, `POST /tickets/:id/message` |
| Network | `GET/POST /network/nodes`, `PUT/DELETE /network/nodes/:id`, `GET /network/stats` |
| Jobs | `GET/POST /jobs`, `PUT/DELETE /jobs/:id` |
| Inventory | `GET/POST /inventory`, `GET /inventory/stats`, `PUT/DELETE /inventory/:id`, `POST /inventory/:id/assign` |
| Leads | `GET/POST /leads`, `PUT/DELETE /leads/:id`, `POST /leads/:id/convert` |
| Expenses | `GET/POST /expenses`, `DELETE /expenses/:id` |
| Usage | `GET /usage`, `GET /usage/:customerId` |
| Reports | `GET /reports` (revenue, P&L, pipeline, inventory) |
| Audit | `GET /audit` |
| Search | `GET /search?q=` |
| Notifications | `GET/POST /notifications`, `PUT /notifications/:id/read`, `PUT /notifications/read-all`, `DELETE /notifications/:id` |
| Staff | `GET/POST /users`, `PUT /users/:id` |
| Settings | `GET/PUT /settings` |
| Portal | `GET /portal/me`, `POST /portal/pay`, `POST /portal/tickets` |
| Health | `GET /health` |

## Enterprise modules

| Area | Endpoint | Permission |
|---|---|---|
| Tenants | `GET /tenants`, `POST /tenants`, `PUT/DELETE /tenants/:id` | `tenants.view` / `tenants.manage` |
| Branches | `GET /branches`, `POST /branches`, `PUT/DELETE /branches/:id` | `branches.view` / `branches.manage` |
| Platform | `GET /platform/stats` | `tenants.view` |
| IPAM | `GET /ipam/pools`, `POST /ipam/pools`, `DELETE /ipam/pools/:id`, `GET /ipam/pools/:id/allocations`, `POST /ipam/pools/:id/allocate`, `POST /ipam/allocations/:id/release`, `GET /ipam/stats` | `ipam.view` / `ipam.manage` |
| Integrations | `GET /integrations`, `PUT /integrations/mikrotik`, `POST /integrations/mikrotik/test`, `GET /integrations/mikrotik/sessions`, `POST /integrations/mikrotik/pppoe` | `integrations.view` / `integrations.manage` |
| RADIUS | `GET/POST /radius/users`, `POST /radius/users/:username/toggle`, `DELETE /radius/users/:username`, `GET /radius/accounting` | `integrations.*` |
| Backups | `GET /backups`, `POST /backups`, `POST /backups/:id/verify`, `POST /backups/:id/restore`, `DELETE /backups/:id`, `GET /backups/integrity` | `backups.view` / `backups.manage` |
| Security | `GET /security/status`, `GET /security/sessions` | `security.view` |
| SMTP | `PUT /integrations/smtp`, `POST /integrations/smtp/test`, `POST /integrations/smtp/send` | `integrations.manage` |
| SMS | `PUT /integrations/sms`, `POST /integrations/sms/test` | `integrations.manage` |
| WhatsApp | `PUT /integrations/whatsapp`, `POST /integrations/whatsapp/test` | `integrations.manage` |
| Automation | `GET /automation/status`, `GET /automation/history`, `PUT /automation/settings`, `POST /automation/run` | `billing.view` / `settings.manage` / `billing.update` |

### Automation endpoints

| Endpoint | Body | Behaviour |
|---|---|---|
| `GET /automation/status` | — | Current policy, candidates past grace, outstanding total, suspended count, last real run, SMTP readiness |
| `PUT /automation/settings` | `{enabled, graceDays, disableRadius, disableMikrotik, notifyCustomer}` | Persists the policy; `graceDays` is clamped to ≥ 0 |
| `POST /automation/run` | `{dryRun?: boolean}` | Runs one cycle. Dry runs change nothing; real runs update customer/subscription state, RADIUS and the suspension log |
| `GET /automation/history?limit=50` | — | Newest-first suspension/reconnection audit entries |

`PUT /invoices/:id/pay` now returns `autoReactivated: true` when the payment clears the balance of a suspended customer, and the service is re-enabled immediately. `POST /auth/forgot-password` sends a real reset email when SMTP is configured; the reset token is only returned in non-production environments when delivery did not happen.

## Examples

```bash
# login
TOKEN=$(curl -s -X POST localhost:4000/api/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"admin@isparena.com","password":"admin123"}' | jq -r .token)

# dashboard KPIs
curl -s localhost:4000/api/dashboard -H "Authorization: Bearer $TOKEN" | jq .kpis

# allocate an address from a pool
curl -s -X POST localhost:4000/api/ipam/pools/pool_demo_pppoe/allocate \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"customerId":"cus_0001"}'

# provision a RADIUS/PPPoE user
curl -s -X POST localhost:4000/api/radius/users \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"username":"pppoe.new","password":"Secret@123","rateLimit":"20M/10M"}'

# create + verify a backup
curl -s -X POST localhost:4000/api/backups -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{}'
```

## Two-factor authentication (TOTP)

Opt-in per user, RFC 6238 (SHA-1, 6 digits, 30 s, ±1 step). Once enabled, a password alone
never yields a session.

| Step | Endpoint | Notes |
|---|---|---|
| Enroll | `POST /auth/mfa/setup` | Returns `secret` + `otpauthUrl` once; stores only `AES-256-GCM` ciphertext |
| Confirm | `POST /auth/mfa/enable` | Requires a current code; returns 10 single-use backup codes **once** |
| Sign in | `POST /auth/login` | For an MFA user returns `{ mfaRequired: true, mfaToken }` — **no token, no cookies** |
| Exchange | `POST /auth/mfa/verify` | `{ mfaToken, code }`; TOTP or backup code; issues the normal session. Challenge is `HS256`, 5 min, `scope: "mfa"`, bound to `tokenVersion` |
| Disable | `POST /auth/mfa/disable` | Requires password + TOTP/backup code |

`GET /auth/me` exposes `mfaEnabled`, `mfaRequiredByPolicy` and `mfaBackupCodesRemaining`; secrets
and hashes are never returned. Backup codes are stored as SHA-256 hashes and consumed on use. MFA state lives on the
user record; no schema bump was required. Login/verify attempts are rate-limited per IP.

### Enforcing MFA for roles

`GET /security/mfa-policy` (security viewers) and `PUT /security/mfa-policy` (admin) manage
`settings.security.requireMfaForRoles`. An unenrolled user in a required role can still sign in
but receives `403 MFA_ENROLLMENT_REQUIRED` everywhere except enrollment (`/auth/me`,
`/auth/mfa/setup`, `/auth/mfa/enable`, `/auth/logout`, `/auth/csrf`) and read-only security
views (`GET /security/status`, `/security/sessions`, `/security/mfa-policy`). Self-disable is
refused with `403 MFA_REQUIRED_BY_POLICY` while the role is required, and `super_admin` is
rejected by policy so the platform owner stays break-glass. Changes are audited.

## OpenAPI document

`GET /api/openapi.json` (admin/manager) returns an OpenAPI 3.1 document **generated from the
live Express router stack** — every documented operation exists, and every API operation is
documented. Authentication requirements are derived from the real `authRequired` middleware,
not hand-maintained. It is explicitly labelled `x-schema-completeness: routes-only`: paths,
methods, tags, summaries and auth are covered; request/response bodies are not yet described.

Offline generation for SDK/CI use: `npm run openapi` (writes to stdout).

## Tenancy headers

Super admins may scope any request with `?tenantId=<id>` or `X-Tenant-Id: <id>`.
All other roles are hard-scoped to their own `tenantId` server-side.

## Rate limits

| Scope | Limit |
|---|---|
| `POST /auth/login` | 8 attempts / 10 min per IP+email → `429` with `Retry-After` |
| All `/api/*` | 600 requests / min per IP |
