# ISP Arena — V6 Enterprise Command Center Report

**Report date:** 2026-12-28 · **Repository:** `harissaeed030/isp-arena`
**Branch worked:** `arena/13132f0f-isp-arena` (base `6c1f8f9`, on top of merged main `46e41c5`)
**Head at report time:** the branch tip of PR #25 (this report ships in that PR; run `git log -1` on the branch for the exact SHA, so the document cannot go stale) · **Open PR:** [#25](https://github.com/harissaeed030/isp-arena/pull/25)
**Environment:** local sandbox — Node 22, npm, SQLite + JSON document store. No Docker binary, no router, no OLT, no payment gateway, no paid service.
**Constraints honoured:** no deployment, no merge, no production data touched, no secrets rotated or exposed, no router configuration pushed, no security control weakened to make a test pass.

---

## 1. Executive summary

ISP Arena is a working, tested ISP operations platform: multi-tenant subscribers, billing and payments, tickets, network inventory, staff permissions, audit/event logs, backups, a governed AI layer and a simulation-only digital twin.

This V6 pass did **not** rebuild the platform. It did three things, in small reversible increments:

1. **Audited what actually exists** and corrected documentation that overstated or understated it (e.g. the OpenAPI count said 177 operations; the live router stack now exposes **196 operations across 154 paths**).
2. **Closed the highest-value honest gap in the AI layer**: added *supervised multi-agent orchestration* — several governed agents run as a team, with timeouts, retries, de-duplicated, approval-gated proposals and per-agent audit rows — without granting any new execution authority.
3. **Closed the highest-value honesty gap in the digital twin**: every twin payload now states what is recorded versus simulated, read-only POSTs are labelled `readOnly: true` in the event log, and a `/twin` console leads with a SIMULATED banner before any number.

**Completion, stated two ways so neither flatters the work:** **62 %** of a 94-criteria decomposition is implemented or partially implemented with tests, **but only ≈ 40 %** of the brief's forward-looking ambition — the network-automation, forecasting/mobile and live-telemetry blocks that carry most of the “autonomous enterprise platform” promise are early or **BLOCKED** on hardware/credentials/approval. Both numbers and their definitions are in §2; nothing unfinished is hidden behind the higher one.

---

## 2. Completion scorecard

Counting method: the brief was decomposed into **94 concrete acceptance criteria** (grouped below). `IMPLEMENTED` requires code **+** permissions **+** tenant scoping where relevant **+** tests **+** docs. `PARTIAL = 0.5` (usually: real implementation, but unverified against hardware, or missing one of the required layers). Blocked items are scored 0 but listed with the exact unblocking requirement.

Two totals are reported: **criteria coverage** (equal weight per criterion — what exists on paper is real) and **ambition coverage** (the brief's forward-looking emphasis: network automation, intelligence, live telemetry, mobile — weighted as roughly half the value of a V6 platform).

| Area (V6 phase) | Criteria | Implemented | Partial | Not implemented | Blocked | Score |
|---|---|---|---|---|---|---|
| A. Multi-tenant core | 10 | 8 | 1 | 1 | 0 | 85 % |
| B. Network automation | 14 | 0 | 4 | 6 | 4 | 14 % |
| C. AI agents & governance | 12 | 9 | 1 | 2 | 0 | 79 % |
| D. Digital twin | 8 | 5 | 0 | 1 | 2 | 63 % |
| E. Intelligence engine | 8 | 0 | 3 | 5 | 0 | 19 % |
| F. Security & governance audit | 10 | 8 | 1 | 1 | 0 | 85 % |
| G. Database reliability | 7 | 6 | 1 | 0 | 0 | 93 % |
| H. Enterprise frontend | 8 | 4 | 2 | 2 | 0 | 63 % |
| I. Observability & DevOps | 8 | 4 | 2 | 2 | 0 | 63 % |
| J. Testing | 9 | 7 | 0 | 2 | 0 | 78 % |
| **Total** | **94** | **51** | **15** | **22** | **6** | **62 %** |

- **Criteria coverage** = `(implemented + 0.5 × partial) / 94 = (51 + 7.5) / 94 = 62 %`.
- **Ambition coverage ≈ 40 %** — areas B, E and H–I (the parts of the brief that make this an “autonomous enterprise platform” rather than a very good ISP back office) sit at 14–63 % and average ≈ 40 %. Hardware- and credential-dependent work cannot be moved by more code alone.
- The difference between 62 % and 30 % is the honest story of this repository: solid, tested foundations; early, mostly-blocked ambition.

Read this honestly: the *foundation* is strong (A, C, F, G), the *aspirational half* of the brief (B, E, H, I) is early. Nothing is marked implemented on the strength of a mockup or a placeholder route.

---

## 3. Architecture as built

```
Browser (React 18 + Vite + Tailwind)
  │  cookie session (SameSite, CSRF, strict Origin) + optional TOTP MFA
  ├─ Dashboard · Customers · Billing · Tickets · Network · IPAM · Jobs · Reports
  ├─ AI Insights (agents, proposals, workflows, event log)
  ├─ Digital Twin (NEW: /twin — provenance banner, simulate, recover)
  └─ Security (sessions, MFA, backups) · Settings · Tenants
        │
Express app (server/app.js)  ── 196 operations / 154 paths, OpenAPI 3 generated from live routers
  ├─ middleware: auth, RBAC + permissions, tenant scope, rate limit, CSRF/Origin, CSP,
  │              event log, audit, step-up re-auth, request-id, error handler
  ├─ routes.js / routes-expansion.js / routes-enterprise.js / routes-v5.js
  ├─ services: agent-orchestrator (NEW), workflow-scheduler, twin-recovery,
  │            sessions, suspender, deploy-check, mailer, secrets
  ├─ integrations: mikrotik (RouterOS v1 protocol), radius (FreeRADIUS SQL),
  │                olt (adapter registry, unconfigured by design), sms, whatsapp
  └─ data: JSON document store + SQLite mirror, versioned schema (v9), checksums,
           backups with verify/restore, inter-process file lock
```

The AI layer is deliberately **not** a model-provider client. Agents are deterministic tool summarisers over allowlisted read-only tools (`GET /ai/tools`), so every answer is reproducible and every claim is traceable to a query. That is a design decision, and it is why the eval harness can score contract compliance but **not** answer quality.

---

## 4. What existed before this V6 pass vs what V6 added

| Ship | Increment | State |
|---|---|---|
| #14–#18, merged | TOTP MFA → enforcement policy → lost-device recovery → agent eval harness → durable workflow scheduler | shipped |
| #19–#23, merged | workflow scheduler → session registry + step-up → twin recovery estimator → **deploy-check** | shipped |
| #25, **open** | **Commit 1 `2c3fe31`** supervised multi-agent orchestration · **Commit 2 `33693de`** twin provenance + `/twin` console | awaiting review, CI green |

No existing API was changed incompatibly. `/twin/simulate` still returns `recovery: null`; the estimator remains a separate additive route.

---

## 5. Confirmed bugs found, with root causes

Every item below was reproduced, fixed, and pinned by a test. These are the only bugs I am claiming — no speculative defects are listed.

| # | Symptom | Root cause | Fix | Test |
|---|---|---|---|---|
| 1 | Orchestration returned `status: "failed"`, `attempts: 0`, `error: null` for every agent | Supervisor merged `{...DEFAULTS, ...options}` where `options.maxRetries` was `Number(undefined) = NaN`; `attempts(0) <= NaN` is false, so the retry loop body never ran | Sanitise every option through a bounded integer helper inside the orchestrator (defence in depth, not only at the route) | `v5.orchestration.test.js` |
| 2 | A 7-agent request silently succeeded | Cap was applied **after** de-duplication, so duplicate ids reduced the request below the limit; the test's intent (“reject >6”) was never actually exercised | Cap stays on the de-duplicated set (correct semantics), and the test now asserts de-dup behaviour **and** the unknown-agent rejection separately | `v5.orchestration.test.js` |
| 3 | `deploy-check` emitted a duplicate `auth.owner` entry when the owner had MFA enabled | Two `add()` calls in the same check branch | Single warning-flagged entry with `token: null` | `deploy.check.test.js` (6 tests) |
| 4 | Twin estimator returned HTTP 500 for some inputs | Route destructured an optional key that was absent from `LIMITS`, propagating `undefined` into the timing maths | Validation returns the offending field; estimator only reads validated inputs | `v5.twin.recovery.test.js` (9 tests) |
| 5 | Event log recorded `api.write` for read-only twin simulations and estimates — the log implied business records changed | Middleware classified every successful POST as a write | Types `twin.simulate` / `twin.estimate` with `readOnly: true`; `EVENT_TYPES` updated; docs corrected | `v5.twin.provenance.test.js` |
| 6 | Twin UI (pre-existing gap) had no provenance surface, so a simulation could be read as telemetry | API was honest, the presentation layer did not exist | Provenance block on every twin payload + banner rendered before any figure | `v5.twin.provenance.test.js`, `DigitalTwin.test.jsx` |

---

## 6. Security posture

**Controls in place and tested** (23-test security regression suite plus dedicated suites):

- Two-tenant IDOR checks across resources; mass-assignment rejection; JWT forgery rejection; payment tampering rejected by idempotency + integrity checks.
- Cookie sessions with CSRF + strict Origin; CSP headers; XSS payload suite (server + client escaping tests).
- TOTP MFA (encrypted secrets, hashed single-use backup codes, challenge bound to `tokenVersion`), org-wide enforcement policy with `super_admin` break-glass, admin-only lost-device reset that bumps `tokenVersion`.
- Session registry keyed by `jti`, per-session revocation (`401 SESSION_REVOKED`), idle timeout and session caps enforced server-side (`401 SESSION_IDLE_TIMEOUT`), step-up re-authentication for destructive actions.
- Distributed rate limits with a store, inter-process database locking, audit isolation per tenant, fail-closed production seed (no demo accounts on first boot).

**V6 additions:** orchestration enforces kill switch (`403 AI_DISABLED`), daily budget with per-agent reservation (`429 AI_BUDGET_EXCEEDED`), unknown-agent rejection with the allowlist attached, `PROMPT_INJECTION` refusal, admin/manager RBAC, and cross-tenant reads that return `404` identical to missing records. `actionsExecuted` is hard-coded to `0`; prompts are hashed (sha256), never stored.

**Known gaps (honest):** no dependency-vulnerability gate in CI; no third-party penetration test; no zero-trust/device posture; `super_admin` break-glass is audited but not dual-controlled.

---

## 7. Data layer and migrations

- Single versioned schema (**v9**) with migration checksums; migration tests prove checksum drift is detected and that upgrades are deterministic on disposable copies.
- Backups: create → verify → restore, exercised by a drill on disposable copies; `PRAGMA quick_check` in deep health; corruption-handling test.
- Concurrency: inter-process file lock with a lock-owner protocol; SQLite concurrency tests cover the mirror path.
- Tenant boundaries: enforced in queries and proven by isolation tests (tenant-staff, audit, twin, orchestration).
- **V6 migration impact: none.** New collections (`aiOrchestrations`, proposals with `contributors`, typed twin events) are additive, created on demand, capped (200 / 2000 / event retention) and require no schema rewrite.
- Reversibility: migrations are forward-only with documented rollback (restore from verified backup); true down-migrations are **PARTIAL** by design.

---

## 8. AI system status

| Capability | Status | Evidence |
|---|---|---|
| Agent registry | PARTIAL — 4 agents (`ops-director`, `revenue-guardian`, `retention-analyst`, `twin-engineer`), brief asks for 12 | `GET /ai/agents` |
| Read-only tool allowlist | IMPLEMENTED — 8 tools, tenant-scoped | `GET /ai/tools`, eval harness |
| Permissions / RBAC | IMPLEMENTED — admin/manager run, admin decides | security + orchestration tests |
| Task queues | NOT IMPLEMENTED — orchestration is a synchronous supervised pass, no durable queue/broker | — |
| Retries / timeouts | IMPLEMENTED — per-agent timeout 2000 ms, 1 bounded retry, timeout never retried | `v5.orchestration.test.js` |
| Human approval gates | IMPLEMENTED — proposals `requiresApproval`, dual control (proposer ≠ approver), 7-day TTL, only `open_review_ticket` executable | `GET /ai/proposals` |
| Logs / audit | IMPLEMENTED — one `aiRuns` row per agent with `orchestrationId`, `attempts`, `executedActions: 0` | API.md |
| Cost / token monitoring | NOT IMPLEMENTED — no model provider is called, so there is nothing to meter; labelled rather than faked | V5_ROADMAP |
| Evaluation | IMPLEMENTED — 50 labelled contract checks over the live API, scores compliance not quality | `npm run eval:agents` |
| Prompt versioning | NOT IMPLEMENTED — prompts are templates in code; no registry | — |
| Guardrails | IMPLEMENTED — injection refusal, read-only outputs, budget, kill switch, no execution authority | security + eval tests |
| Multi-agent orchestration | IMPLEMENTED (new) — supervision, de-dup, coordination score, per-agent audit | `POST /ai/orchestrations` |

**Deliberate refusal:** “unrestricted autonomous execution” from the brief is **refused by design**. Agents cannot delete data, change billing, modify routers, alter permissions or deploy software. That is a product decision, documented in `docs/V5_ROADMAP.md`, not a missing feature.

---

## 9. Network automation status

| Capability | Status | Reality |
|---|---|---|
| MikroTik API client | PARTIAL | Real RouterOS protocol v1 implementation (socket, length-prefixed words, login, `/ppp/secret` ops, timeouts, typed errors) — **never verified against a physical router** in this sandbox |
| PPPoE secret management | PARTIAL | Adapter methods exist and are unit-tested against a mock; no live device |
| RADIUS provisioning | PARTIAL | Real FreeRADIUS-compatible SQLite writes (`radcheck`/`radreply`/`radacct`); not validated against a running FreeRADIUS radiusd |
| IPAM | IMPLEMENTED | `/ipam` API + UI, tenant-scoped |
| OLT/ONU inventory | IMPLEMENTED (metadata) | `/olts`, `/onus` CRUD; vendor adapters report “not configured” honestly instead of faking a poll |
| Device discovery, DHCP/VLAN automation, multi-WAN/PCC, QoS queues, config backup, live device health, hotspot, TR-069, L2 topology discovery | **NOT IMPLEMENTED / BLOCKED** | No hardware, credentials or approval. Router config backup is explicitly **not** the same as database backup and is not claimed |

Every network write path is operator-triggered and audited; nothing in this pass pushed configuration to any device.

---

## 10. Digital twin status

Now the most defensible part of the “AI + simulation” story:

- `GET /twin/state` — OLT → ONU → customer graph from real tables, coverage flags (`customersWithoutOnu`, `onusWithoutOlt`, `nodeDependencyData: false`).
- `POST /twin/simulate` — `olt_failure` impact + revenue at risk; `node_failure` returns `mapped: false` and **refuses to invent** impact.
- `POST /twin/recovery/estimate` — deterministic, read-only estimator (repair minutes from operator inputs, crew capped by the real technician pool, working-shift model, sequential restoration batches, MRR-prorated exposure) with assumptions, confidence ≤ 0.85 and limitations.
- **NEW** `provenance` on every payload: `dataMode: simulated`, `liveTelemetry: false`, `executesCommands: false`, `recorded[]`, `notRecorded[]`, plain-language note.
- **NEW** `/twin` console: banner first, “marked live / not polled” record flags, assumptions and limitations beside every figure, technicians can read and estimate but not simulate.

Still missing: live telemetry (BLOCKED — needs OLT credentials), subscriber→node dependency mapping (needed before node failures mean anything), fibre/GIS geometry, what-if planner canvas.

---

## 11. Frontend / UX

Shipped: responsive shell with light/dark theme, dashboards, customer/billing/ticket/network/IPAM/jobs/reports/security/integrations/automation pages, AI Insights (agents, proposals queue, workflow rules, scheduler health, event log), **Digital Twin console**, loading spinners and error states on the pages covered by tests.

Gaps: no dedicated NOC wallboard, no agent-monitoring screen (orchestration is API + event log only), no mobile app, accessibility is partial (semantic tables, aria labels on interactive controls, keyboard-reachable modals — no formal WCAG audit).

Client tests: **58/58** across permissions, navigation gating, UI kit, login, customers, automation, integrations, AI insights, twin console and XSS escaping.

---

## 12. Observability & DevOps

- Event log: append-only, typed (`api.write`, `auth.login`, `ai.agent_run`, `ai.proposal_decision`, `ai.kill_switch`, `workflow.run`, `twin.simulate`, `twin.estimate`), retention-bounded, `readOnly` flag on non-mutating entries.
- Queue observability: scheduler exposes `nextDueAt`, `dueInSeconds`, `lastSuccessAt`, `lastError`, `consecutiveFailures`, dead-letter count.
- Deep health + platform status; **deploy-check** verifies 12 invariants of a running instance over HTTP (`npm run deploy:check`).
- CI: GitHub Actions `build-and-test` runs backend + client tests and the build; every merged PR and PR #25 is green.
- Runbooks: `docs/DEPLOYMENT.md` (verification + symptom→cause table), `docs/TROUBLESHOOTING.md`, `docs/BACKUP_RESTORE.md`, `docs/SECURITY.md`, `docs/AUTHENTICATION.md`.
- Missing: metrics endpoint (Prometheus), distributed tracing, log shipping. Structured logging is **partial** (JSON-ish console events, no correlation ids end-to-end).

---

## 13. Test and CI evidence

All numbers below were produced locally in this sandbox; nothing is estimated.

| Gate | Command | Result |
|---|---|---|
| Backend unit + integration + security | `npm test` | **320 / 320 pass** (38 test files across `server/`, `server/services/`, `server/integrations/`) |
| Client | `npm run test:client` | **58 / 58 pass** (10 test files) |
| Build | `npm run build` | **OK**, 5.9 s |
| OpenAPI contract | `npm run openapi` + `server/v5.openapi.test.js` | **8 / 8 pass** |
| Preflight | `npm run preflight` | `"ok": true` |
| Agent evaluation | `npm run eval:agents` | 50 labelled contract checks (last run green) |
| Deploy verification | `npm run deploy:check` against a production-mode boot | **12 / 12 checks passed** (merged increment #23) |
| CI | GitHub Actions `build-and-test` | **success** on `2c3fe31`, `33693de` and the final docs commit |

New tests added in this pass: `server/v5.orchestration.test.js` (7), `server/v5.twin.provenance.test.js` (6), `client/src/pages/DigitalTwin.test.jsx` (4).

**Not executed, and why:**
- Docker image build / compose stack — no `docker` binary in the sandbox.
- Any test against a real MikroTik, OLT, FreeRADIUS daemon, SMTP relay, Twilio/WhatsApp or payment gateway — no hardware, credentials or approval; adapters are tested against local mocks and report unconfigured state honestly.
- Browser E2E (Playwright/Cypress) — not present in the repo; client coverage is jsdom-level.
- Load/performance testing at scale — no representative dataset; a local probe is reported in §14 with explicit caveats.
- Multi-region, mobile-app and marketplace tests — feature does not exist.

---

## 14. Performance (local probe, small demo dataset)

Measured with a one-off script against a freshly seeded instance on an ephemeral port (Node 22, single process, JSON + SQLite, demo data of a few dozen records). Absolute numbers are meaningless for production sizing; the ratios are the useful part.

| Endpoint | p50 | p95 | n |
|---|---|---|---|
| `GET /twin/state` | 7.3 ms | 13.0 ms | 60 |
| `POST /ai/agents/ops-director/run` | 29.8 ms | 34.1 ms | 20 |
| `POST /ai/orchestrations` (3 agents) | 34.0 ms | 45.2 ms | 20 |
| `GET /assistant/insights` | 9.4 ms | 14.2 ms | 60 |
| `GET /customers?limit=50` | 9.0 ms | 13.5 ms | 60 |

Orchestration costs roughly one single-agent run plus ~4 ms of supervision overhead for three agents — consistent with sequential execution and per-agent audit writes. No optimisation was needed; no claim is made about performance beyond these paths.

---

## 15. Pull request ledger

| PR | Title | Commits | State |
|---|---|---|---|
| [#14](https://github.com/harissaeed030/isp-arena/pull/14) | Opt-in TOTP two-factor authentication | `214fb69` | merged |
| [#15](https://github.com/harissaeed030/isp-arena/pull/15) | Org-wide MFA enforcement with break-glass owner | `f7bc7f8` | merged |
| [#16](https://github.com/harissaeed030/isp-arena/pull/16) | Docs: correct roadmap status | `b4ef867` | merged |
| [#17](https://github.com/harissaeed030/isp-arena/pull/17) | Deployment hardening: fail-closed production seed | `ac690b9` | merged |
| [#18](https://github.com/harissaeed030/isp-arena/pull/18) | MFA lost-device recovery | `405e9da` | merged |
| [#19](https://github.com/harissaeed030/isp-arena/pull/19) | Offline agent evaluation harness | `276a8cf` | merged |
| [#20](https://github.com/harissaeed030/isp-arena/pull/20) | Durable workflow scheduler (lease, backoff, dead letters) | `ff0b36e` | merged |
| [#21](https://github.com/harissaeed030/isp-arena/pull/21) | Session registry + step-up re-authentication | `87f3bee` | merged |
| [#22](https://github.com/harissaeed030/isp-arena/pull/22) | Deterministic read-only twin recovery estimator | `0af75d7` | merged |
| [#23](https://github.com/harissaeed030/isp-arena/pull/23) | One-command post-deploy verification | `46e41c5` | merged |
| **[#25](https://github.com/harissaeed030/isp-arena/pull/25)** | **Supervised multi-agent orchestration + Digital Twin provenance & console** | `2c3fe31`, `33693de` | **open, CI green, not merged** |

PR #24 (`Harden tenant isolation and API security`) is external main-line work and was deliberately left untouched.

---

## 16. Blockers (documented, not hidden)

| Blocker | Why it stops work | What is needed |
|---|---|---|
| Live OLT/GPON telemetry | No device, no credentials, no vendor protocol access | Read-only OLT credentials + a lab ONU; adapter already reports honest state |
| MikroTik / RADIUS write verification | No router, no FreeRADIUS daemon | Lab CHR + radiusd, explicit operator authorization for any config push |
| Payment gateway | No merchant account | Sandbox credentials from a PK provider |
| Docker image / compose verification | No `docker` binary in sandbox | A host with Docker; artifacts already exist |
| E2E browser suite | No Playwright/Cypress dependency or budget to add one | Approved dependency addition |
| 12-agent roster | Only 4 agent purposes have real tool backing | Define the remaining 8 purposes **and** the tools they may read; otherwise they would be puppets |
| Mobile apps | Out of scope for a Node+Vite repo pass | Separate client project |

---

## 17. Phase A–H mapping to the brief

| Brief phase | This pass |
|---|---|
| A. Discovery / audit | Done: inventory of routes, agents, integrations, tests; corrected two stale doc claims |
| B. Security & data-integrity blockers | Done: no unfixed blocker found in the audit; twin event mislabel fixed; security suites green |
| C. AI governance | Done: orchestration supervision contract + docs; kill switch, budget, approvals, audit unchanged and re-tested |
| D. Network automation | Audited only; BLOCKED items listed with unblocking requirements |
| E. Digital twin honesty + UI | Done: provenance + console + read-only event typing |
| F. Intelligence engine | Audited; forecasting/RCA/predictive maintenance remain NOT IMPLEMENTED (no labelled datasets, no telemetry) |
| G. Observability | Partial: scheduler/queue observability and deploy-check exist; metrics/tracing do not |
| H. Documentation & report | Done: this report, `docs/API.md`, `docs/V5_ROADMAP.md`, README counts corrected |

---

## 18. Recommended next phase (smallest valuable, in order)

1. **Orchestration console** in AI Insights: show orchestration runs, per-agent status, coordination score and de-duplicated proposals. Pure read-only UI over an existing API; no new authority.
2. **Prompt/agent version registry**: versioned agent definitions with a changelog and an eval run pinned per version — this is what makes “prompt versioning” real instead of a checkbox.
3. **Metrics endpoint** (`/platform/metrics`, Prometheus text format) for request counts, latencies, queue depth, AI budget consumption and error rates; then a Grafana-ready runbook.
4. **Lab verification of the MikroTik adapter** once a CHR is available: connection, PPPoE secret CRUD, dry-run diff before apply, and an explicit operator authorization gate.
5. **Node↔subscriber dependency model** so node-failure simulation can stop answering `mapped: false`.

Each of those is a self-contained PR with the same evidence standard as #25.

---

## 19. Risk register & rollback

| Risk | Mitigation |
|---|---|
| Coordination score mistaken for answer quality | Named `coordination` in API and docs; reasons array explains the inputs; eval harness scores contract compliance only |
| Twin estimates mistaken for telemetry | `provenance` block, amber banner in UI, assumptions/limitations in every payload, read-only event typing |
| Orchestration still synchronous → long requests if agents grow | Per-agent timeout (2 s) bounds the pass; a durable queue is the documented next step |
| Heuristic model drift as data grows | Deterministic and test-pinned; any change to weights must update tests |
| Additive collections grow | Caps enforced (200 orchestrations, 2000 proposals, event retention) |

**Rollback:** revert `2c3fe31` and/or `33693de` independently. No migration to unwind; orphaned records are inert, capped and unread. Deployment was never performed, so there is nothing to un-deploy.

---

*Report generated from the branch tip of PR #25, with test results produced by the commands in §13. Where a number could not be measured, it is marked as not measured rather than estimated.*
