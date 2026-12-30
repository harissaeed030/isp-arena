# V5 — Planet-scale AI telecom super platform (roadmap)

The V5 brief describes 25 subsystems across ten stages. This repository now contains a
**tested foundation for four of them** plus the schema room to grow. Everything else is
listed below with an honest status; nothing in this document claims a subsystem exists
because a mockup or placeholder route exists.

Status is summarised end-to-end (with test and CI evidence, confirmed bugs and blocked items) in
[docs/V6_COMMAND_CENTER_REPORT.md](V6_COMMAND_CENTER_REPORT.md).

Legend: **IMPLEMENTED** (backend + DB + permissions + tenant isolation + tests + docs),
**PARTIAL**, **BLOCKED** (hardware, credentials, or an external dependency is required),
**NOT IMPLEMENTED** (V5 scope, no code yet).

## Stage 1 — Governed intelligence

| Subsystem | Status | Notes |
|---|---|---|
| Agent registry + read-only tool allowlist | IMPLEMENTED | `GET /ai/agents`, `GET /ai/tools`; 4 agents, 8 tools, all tenant-scoped and read-only |
| Agent execution + audit | IMPLEMENTED | `POST /ai/agents/:id/run`, `GET /ai/runs`; prompt hash + length only, per-run audit row |
| Kill switch + budget | IMPLEMENTED | `POST /ai/kill-switch`, `settings.ai.maxRunsPerDay`, `AI_DISABLED`/`AI_BUDGET_EXCEEDED` |
| Approval-gated actions | IMPLEMENTED | `GET /ai/proposals`, approve/reject admin-only with **dual control** (proposer ≠ approver), 7-day TTL, audit entries; only `open_review_ticket` executes (internal ticket), everything else stays manual |
| Prompt-injection defence | IMPLEMENTED | Refuses instruction-override patterns with `400 PROMPT_INJECTION`; no model calls leave the tenant |
| Agent evaluation harness | IMPLEMENTED | `npm run eval:agents` (`server/eval/agent-eval.js`): 50 labelled checks over the live API — declared-tool allowlist, read-only output, approval-gated proposals, known data sources, no fabricated telemetry, injection/oversize refusal per agent, determinism, RBAC. Scores **contract compliance only**, not answer quality (no external model, no gold answers) |
| Multi-agent orchestration | IMPLEMENTED | `POST /ai/orchestrations` supervises 2–6 agents: shared input, per-agent timeout, bounded retries, de-duplicated proposals with contributor attribution, deterministic coordination score, per-agent audit rows. Proposals only — `actionsExecuted: 0` |
| Multi-model routing / provider abstraction | NOT IMPLEMENTED | No model provider is called today (deterministic tool summariser) |
| Unrestricted autonomous execution | **REFUSED BY DESIGN** | Contradicts the safety baseline; V5 will not ship unrestricted agents |

## Stage 2 — Digital twin

| Subsystem | Status | Notes |
|---|---|---|
| Topology graph (`/twin/state`) | IMPLEMENTED | OLT → ONU → customer edges from real tables, explicit coverage flags |
| Failure simulation (`/twin/simulate`) | IMPLEMENTED | `olt_failure` (impacted ONUs/customers, revenue at risk), `node_failure` returns `mapped:false` |
| Recovery estimation (`/twin/recovery/estimate`) | IMPLEMENTED | Deterministic, read-only estimator: repair duration from operator-supplied minutes per ONU and crew size, travel buffer, parts lead time, working-shift model, technician availability/workload from the real job board, sequential subscriber restoration batches, MRR-prorated revenue exposure, explicit `assumptions`, `confidence` (never above 0.85) and `limitations`. `/twin/simulate` still returns `recovery: null` |
| Technician / repair-time modelling | IMPLEMENTED | Crew capped by the actual technician pool; per-technician open-job load; repair time is an operator input, not invented telemetry |
| Recovery confidence indicators | IMPLEMENTED | Score built from mapping completeness, technician availability, supplied lead time, and an explicit "no live telemetry" penalty |
| Provenance labelling | IMPLEMENTED | `/twin/*` responses carry `provenance` (`dataMode: simulated`, `liveTelemetry: false`, `executesCommands: false`, `recorded[]`, `notRecorded[]`, `note`) and simulations list `assumptions[]`; `/twin/simulate` + `/twin/recovery/estimate` are logged as `readOnly: true` events |
| Twin console (UI) | IMPLEMENTED | `/twin` page: provenance banner, record flags, coverage stats, OLT failure simulation and recovery estimate with assumptions/limitations/confidence. SIMULATED banner is always visible |
| Live telemetry ingestion | BLOCKED | Requires OLT/ONT polling; no hardware integration is faked |
| Fibre/GIS geometry | NOT IMPLEMENTED | No coordinates or fibre runs in the schema |
| What-if planner UI | NOT IMPLEMENTED | Needs a canvas; the API contract is ready |

## Stage 3 — Platform & reliability

| Subsystem | Status | Notes |
|---|---|---|
| Platform status | IMPLEMENTED | `GET /platform/status`: version, schema, data backend, AI config, security posture, integration readiness |
| Deep health | IMPLEMENTED | `GET /platform/health/deep`: DB read, SQLite `PRAGMA quick_check`, backup dir, rate-limit store; `503` on failure |
| Durable event log | IMPLEMENTED | `GET /events`, schema v7; records successful writes only (`auth.login`, `ai.agent_run`, `api.write`, …), appended synchronously before the response, pruned by age (30 d) and rows (5000, floor 50), tenant-scoped, no credentials |
| Workflow rules engine (proposal-only) | IMPLEMENTED | `GET/POST /workflows/rules`, `POST /workflows/run`, `GET /workflows/runs`; a burst of real events creates an approval-gated proposal, deduped per window, capped per run. Rules cannot execute or auto-approve; dry runs create nothing |
| Workflow scheduler | IMPLEMENTED | `server/services/workflow-scheduler.js` + `GET/PUT /workflows/scheduler`, `POST /workflows/scheduler/tick`: timer chain honouring `nextDueAt`, cross-process lease claimed inside the JSON DB lock, exponential backoff with jitter, dead-letter + pause after `maxAttempts`, durable `trigger: scheduler` run rows, health with `lastError`/`dueInSeconds`. Proposal-only; one loop per process, not a distributed queue |
| Streaming runtime / broker | NOT IMPLEMENTED | No message broker, no event streaming, no distributed work stealing; ticks are periodic polling of the event log |
| Event streaming / time series / warehouse | NOT IMPLEMENTED | No broker, consumer groups or columnar store; the log is polled, not streamed. `workflows` remains reserved |
| Multi-region / cloud orchestration | BLOCKED | No infrastructure access; deployment stays single-host |
| Marketplace + plugin signing | NOT IMPLEMENTED | Requires a trust root and supply-chain policy first |
| OpenAPI document + contract tests | IMPLEMENTED | `GET /api/openapi.json`, `npm run openapi`; generated from the live router stack (196 operations across 154 paths), auth derived from middleware, contract tests prove no drift, labelled `x-schema-completeness: routes-only` |
| Request/response schemas + SDKs | NOT IMPLEMENTED | The document currently describes paths, methods, tags, summaries and auth only; no body schemas, no generated clients |
| MFA (TOTP) + backup codes | IMPLEMENTED | `/auth/mfa/setup|enable|verify|disable`; password alone yields no session; encrypted secrets, hashed single-use backup codes, challenge tokens bound to `tokenVersion`; Login + Security UI |
| MFA enforcement policy | IMPLEMENTED | `GET/PUT /security/mfa-policy`; required roles are restricted to enrollment + read-only security views until enrolled, self-disable refused, `super_admin` break-glass, audited |
| MFA lost-device recovery | IMPLEMENTED | `GET /security/users/mfa` inventory + admin `POST /security/users/:id/mfa-reset` (no self-reset; bumps `tokenVersion`, audited) and a Security UI recovery card |
| Session registry + per-session revocation | IMPLEMENTED | `sessions` rows keyed by JWT `jti`; `GET /security/sessions`, `DELETE /security/sessions/:id`; revoked tokens answer `401 SESSION_REVOKED` |
| Idle timeout + session cap | IMPLEMENTED | `GET/PUT /security/session-policy` (5–43200 min idle, 0–100 sessions/user); enforced per request, idle sessions revoked server-side (`401 SESSION_IDLE_TIMEOUT`) |
| Step-up re-authentication | IMPLEMENTED | `POST /auth/step-up` (password + TOTP/backup code) issues a 5-minute token bound to account, session and `tokenVersion`; gates staff privilege changes, MFA reset, backup restore, tenant delete and the AI kill switch. Enforced for MFA accounts, or platform-wide via `stepUpForRiskyOps` |
| Zero-trust / device trust | PARTIAL | Sessions, revocation, idle timeout, session cap and step-up exist; still no device posture/attestation, managed-device trust or network-based conditional access |
| SaaS entitlement metering | NOT IMPLEMENTED | No billing-of-tenants layer |

## Stages 4–10

Workflow fabric runtime, mobile apps, AI voice/contact-centre, predictive capacity, self-healing
network automation, ecosystem integrations and commercialisation are **NOT IMPLEMENTED**. They
each require a separate design + PR and, for anything touching network devices, an explicit
hardware/credential decision from the operator.

## Rules this foundation follows

1. **No fake hardware.** No OLT/RADIUS/MikroTik call is simulated and reported as real.
2. **No fabricated telemetry.** Simulations are labelled deterministic and read-only; missing
   dependency data is reported as `mapped:false`, never invented.
3. **No autonomous mutation.** Agents cannot write billing, permissions, customer data or
   network configuration; proposed actions are approval-flagged and unexecuted.
4. **Real activity only.** The event log records successful API writes; there are no synthetic or backfilled telemetry events.

5. **Tenant isolation everywhere.** Every tool reads through the same tenant-scoped store as
   the REST API; the 19 V5 tests plus the existing IDOR suites enforce it.
6. **Reversible, fail-closed schema.** JSON schema v8 adds `aiRuns`, `aiProposals`, `workflows`,
   `events`, `workflowRules`, `workflowRuns`, `settings.ai` (dual control + TTL),
   `settings.events` (retention) and `settings.workflows` (rule limits). Upgrading a
   pre-V5 database keeps business rows byte-identical and brings AI up **disabled with the kill
   switch on** until an operator opts in; `migrateJSON` upgrades v4 data in place and fresh seeds are already
   normalised.

## Next safe increments (in dependency order)

1. ~~Approval queue + executor with dual control and full audit~~ (shipped in schema v6).
2. ~~Event log producer + workflow rules over the log~~ (shipped in schemas v7–v8); next: a scheduled evaluator with backoff, or per-endpoint schemas + typed client.
3. Live twin telemetry as a **read-only adapter** once OLT credentials exist (currently BLOCKED).
4. ~~OpenAPI generation from the existing routers + contract tests~~ (shipped). Next: describe request/response schemas, then generate a typed client.
5. MFA + device trust before any marketplace/plugin work.

Each increment ships as its own branch and PR with tests, docs and an honest status update here.
