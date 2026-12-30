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
| Digital twin | `GET /twin/state`, `POST /twin/simulate`, `POST /twin/recovery/estimate` | Graph built from OLT/ONU/customer rows plus configured nodes; simulations and recovery estimates are read-only and never execute network commands |
| Workflow rules | `GET/POST /workflows/rules`, `PUT/DELETE /workflows/rules/:id`, `POST /workflows/run`, `GET /workflows/runs` | Rules only create approval-gated proposals (`source: workflow`); no execution. Admin writes, admin+manager reads. `dryRun: true` reports matches without creating anything |
| Workflow scheduler | `GET/PUT /workflows/scheduler`, `POST /workflows/scheduler/tick` | Background loop over the same rules engine: cross-process lease, exponential backoff with jitter, dead-letter after `maxAttempts`, durable `trigger: scheduler` run rows. Admin config/tick, admin+manager health. Tick is proposal-only |
| Events | `GET /events?type=&since=&limit=` | Append-only log of successful writes; tenant-scoped; bounded by `settings.events` (`retentionDays` 30, `maxRows` 5000, min 50); no mutation routes |
| Platform | `GET /platform/status`, `GET /platform/health/deep` | Deep health returns `503` when any probe fails; tenant count only for platform owners |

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

### Sessions, step-up and conditional access

Sessions are real rows in the SQLite `sessions` table, keyed by the JWT `jti`. That is what makes
per-device sign-out and idle timeouts possible: a token can be cryptographically valid and still
be refused.

| Endpoint | Who | Notes |
|---|---|---|
| `GET /security/sessions` | `security.view` | Array of sessions with `device`, `ip`, `userAgent`, `createdAt`, `lastSeenAt`, `revokedAt`, `current`, `active`. Super admins see every tenant's sessions, everyone else only their own |
| `DELETE /security/sessions/:id` | `security.manage` | Revokes one device (404 unknown, 409 already revoked). Admins may revoke anyone; other roles only their own |
| `GET /security/session-policy` | `security.view` | `{ idleTimeoutMinutes, maxSessionsPerUser, stepUpForRiskyOps, sqliteAvailable }` |
| `PUT /security/session-policy` | `security.manage` | Idle timeout 5–43200 min, cap 0–100 sessions/user (0 = unlimited), `stepUpForRiskyOps` boolean |

Defaults: 12 hour idle timeout, 10 live sessions per user, step-up only for MFA-enrolled accounts.
The idle timeout is enforced on every request; a session idle past the policy is revoked server-side
and answered with `401 SESSION_IDLE_TIMEOUT`. A revoked session answers `401 SESSION_REVOKED`, even
though the JWT has not expired. When SQLite is unavailable the registry degrades to the previous
token-version-only behaviour (documented, not silent).

**Step-up (fresh re-authentication)** — `POST /auth/step-up` with `{ password, code? }` returns a
5-minute `stepUpToken` bound to the account, the issuing session and `tokenVersion`. Send it as
`X-Step-Up-Token`.

Enforcement applies when the account has MFA enrolled, or platform-wide after
`PUT /security/session-policy {"stepUpForRiskyOps": true}`; accounts outside that scope keep working
without the header (no breaking change for existing API clients).

| Purpose | Protected operation |
|---|---|
| `staff_privilege` | `PUT /users/:id` (role, permissions, status) |
| `mfa_reset` | `POST /security/users/:id/mfa-reset` |
| `backup_restore` | `POST /backups/:id/restore` |
| `tenant_delete` | `DELETE /tenants/:id` |
| `ai_kill_switch` | `POST /ai/kill-switch` |

Refusals: `403 STEP_UP_REQUIRED` (no header), `STEP_UP_EXPIRED`, `STEP_UP_INVALID`,
`STEP_UP_WRONG_USER`, `STEP_UP_WRONG_SESSION`, `STEP_UP_REVOKED` (token version changed),
`STEP_UP_WRONG_PURPOSE`. A backup code also completes step-up and is consumed. Wrong-password
attempts are rate-limited in their own bucket so they can never lock the account out of login.

### Enforcing MFA for roles

`GET /security/mfa-policy` (security viewers) and `PUT /security/mfa-policy` (admin) manage
`settings.security.requireMfaForRoles`. An unenrolled user in a required role can still sign in
but receives `403 MFA_ENROLLMENT_REQUIRED` everywhere except enrollment (`/auth/me`,
`/auth/mfa/setup`, `/auth/mfa/enable`, `/auth/logout`, `/auth/csrf`) and read-only security
views (`GET /security/status`, `/security/sessions`, `/security/mfa-policy`). Self-disable is
refused with `403 MFA_REQUIRED_BY_POLICY` while the role is required, and `super_admin` is
rejected by policy so the platform owner stays break-glass. Changes are audited.

### Lost-device recovery

`GET /security/users/mfa` (security viewers) lists enrolled users with `enrolledAt`, remaining
backup-code count and whether the account is inside a required role — never secrets or hashes.
`POST /security/users/:id/mfa-reset` lets **another** admin clear a lost device: it deletes the
user's MFA secret and backup codes, bumps `tokenVersion` (all outstanding sessions and MFA
challenges die), and writes an audit entry. Self-reset is refused with
`403 MFA_SELF_RESET_FORBIDDEN` (use `/auth/mfa/disable`, which needs the password plus a code),
unknown users are `404`, and accounts without MFA are `409 MFA_NOT_ENROLLED`.

## Multi-agent orchestration

`POST /ai/orchestrations` (admin, manager) runs several governed agents in one
supervised pass. It adds coordination, never authority:

| Field | Meaning |
|---|---|
| `agents[]` | one entry per agent: `status` (`ok`/`failed`), `attempts`, `durationMs`, `toolsUsed`, `findings`, `error`/`code` |
| `proposals[]` | de-duplicated by action type; each carries `contributors[]`; all are `pending`, `requiresApproval: true`, `executed: false` |
| `quality` | deterministic **coordination** score (`score`, `level`, `reasons`) — completion, findings and tool coverage, **not** answer correctness |
| `governance` | `actionsExecuted: 0`, `promptStored: false`, `deduplicatedProposals` |

Supervision rules: sequential execution (deterministic ordering), per-agent
timeout (default 2000 ms, configurable via `settings.ai.orchestrationTimeoutMs`),
bounded retries (default 1, `orchestrationMaxRetries`), a timeout is **not**
retried, and one failing agent never blocks the others.

Gates: kill switch / `settings.ai.enabled=false` → `403 AI_DISABLED`; the daily
budget reserves one run per agent → `429 AI_BUDGET_EXCEEDED`; unknown agent →
`400` with the allowlist; injection patterns → `400 PROMPT_INJECTION`.

`GET /ai/orchestrations` lists recent runs (tenant-scoped, prompt hash truncated);
`GET /ai/orchestrations/:id` returns one run with its proposal details; a
cross-tenant id is `404`, identical to a missing one. Each agent execution also
writes an `aiRuns` audit row linked by `orchestrationId`.

## Digital-twin recovery estimate

`POST /twin/recovery/estimate` (admin, manager, technician) answers "if this target
fails now, how long until subscribers are back and what revenue is exposed?" It is
**read-only** (`readOnly: true`, `executesCommands: false`), **deterministic** (same
inputs + same clock ⇒ identical output) and never contacts network equipment.

```json
{
  "type": "olt_failure",
  "id": "olt_abc123",
  "crewSize": 2,
  "batchSize": 25,
  "travelBufferMinutes": 30,
  "diagnosisMinutes": 60,
  "repairMinutesPerOnu": 20,
  "partsLeadTimeHours": 0,
  "workdayMinutes": 480,
  "openJobsPerTechnician": 3
}
```

Every optional input above is validated (`400` with the offending field). Response sections:

| Section | Contents |
|---|---|
| `impact` | ONUs on the target, mapped subscribers, active vs inactive, unmapped ONUs |
| `timing` | parts wait, travel buffer, diagnosis, repair minutes, total work minutes, shifts, `estimatedRepairMinutes`, `estimatedRestorationAt` |
| `technicians` | requested vs applied crew, pool size, available count, open jobs, per-technician load (from the real job board) |
| `batches` | sequential restoration batches: subscribers, ONUs, cumulative `restoreOffsetMinutes`, `estimatedRestoreAt` |
| `revenue` | `monthlyRecurringAtRisk` (active subscribers only), downtime minutes, hourly rate, MRR-prorated `estimatedRevenueExposure` |
| `assumptions` / `limitations` | the exact numbers used and everything the model does **not** know |
| `confidence` | `level` + `score` (≤ 0.85) + reasons; no live telemetry means never "high" |

`node_failure` returns `mapped: false` with a reason: no subscriber→node dependency exists in
the data model, so the estimator refuses to invent one. `POST /twin/simulate` keeps returning
`recovery: null` (unchanged contract). Cross-tenant targets are `404`, identical to missing ones.

## Twin provenance and the Twin console

Every twin payload (`/twin/state`, `/twin/simulate`, `/twin/recovery/estimate`) carries a
`provenance` block, so no client can present a model as telemetry:

| Field | Value |
|---|---|
| `dataMode` | `simulated` |
| `liveTelemetry` | `false` |
| `executesCommands` | `false` |
| `recorded[]` | what the model does know — rows operators entered |
| `notRecorded[]` | what it cannot know — reachability, optical levels, traffic counters, splitter/feeder topology |
| `note` | plain-language statement that no command is sent to any device and no record changes |

The shipped console (`/twin`, admin/manager/technician) renders that block as an amber banner before
any number, shows OLT rows with an explicit “marked live / not polled” record flag, and repeats
`assumptions[]` and `limitations[]` next to each simulation and estimate. Technicians can read the
twin and estimate recovery but cannot run failure simulations.

Read-only POSTs are still audited: `/twin/simulate` and `/twin/recovery/estimate` write an event-log
row with `type: twin.simulate` / `twin.estimate` and `readOnly: true`. Nothing in the log implies a
business record changed.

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
