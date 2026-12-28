# Troubleshooting Guide

## Startup

| Symptom | Cause | Fix |
|---|---|---|
| `JWT_SECRET must be set (>=16 chars) when NODE_ENV=production` | missing secret | generate one and set it in the environment file |
| `SQLite is unavailable in this Node runtime` | Node < 22 | upgrade to Node 22+ (IPAM/RADIUS/backups need it) |
| Server starts but `/api/ipam/*` returns 503 | SQLite disabled | upgrade Node, or run without IPAM |
| `EADDRINUSE :4000` | port busy | `PORT=4001 npm start` or stop the other process |
| Demo data missing | `server/data/db.json` deleted | it is re-seeded on next boot; check logs |

## Login and sessions

| Symptom | Cause | Fix |
|---|---|---|
| `429 Too many login attempts` | 8 failures / 10 min per IP+email | wait 10 minutes, or restart to clear the in-memory bucket |
| `Session expired. Please sign in again.` | password changed, reset, or sessions revoked | log in again — this is intentional |
| `Invalid or expired token` | `JWT_SECRET` changed or token older than 7 days | re-login; rotate secrets only during a maintenance window |
| Login works, then immediately 401 | clock skew on the host | fix NTP (`timedatectl`) |

## Permissions

| Symptom | Cause | Fix |
|---|---|---|
| `403 Missing permission: integrations.view` | role lacks it | grant via role or per-user `permissions: []` |
| Menu item missing | nav is permission-filtered | check effective permissions in **My Account** / `GET /api/auth/me` |
| Tenant user sees nothing | expected isolation | data must belong to that tenant; verify `tenantId` on records |
| `403 Forbidden for this role` | route uses a role allowlist (e.g. restore) | use admin/super admin |

## MikroTik

| Symptom | Cause | Fix |
|---|---|---|
| `Connection ... timed out` | firewall / API disabled | allow 8728 from the app host, `/ip service enable api` |
| `Socket error: ECONNREFUSED` | wrong host/port | verify `/ip service print` |
| `RouterOS login failed` | wrong credentials or missing `api` policy | check `/user print` policies |
| `Router rejected the command` | insufficient policy (read-only user) | add `write` policy or use a dedicated user |
| Works in terminal, fails in app | TLS on 8729 with plain port | enable *Use api-ssl* in Integrations |

## RADIUS / PPPoE

| Symptom | Cause | Fix |
|---|---|---|
| `radtest` returns `Access-Reject` | user disabled, or RADIUS not pointed at this DB | check `radcheck` for `Auth-Type := Reject`; verify `mods-enabled/sql` filename |
| User exists in app, unknown to FreeRADIUS | FreeRADIUS using a different DB file | both must point at `server/data/isp-arena.sqlite` |
| No accounting rows | NAS not sending accounting | `/ppp aaa set accounting=yes`; check `/radius` config on the NAS |
| `permission denied` opening the SQLite file | file ownership | `chown freerad:isparena` + `chmod 660` |
| Rate limit ignored | wrong attribute | must be `Mikrotik-Rate-Limit` in `radreply` (e.g. `20M/10M`) |

## IPAM

| Symptom | Cause | Fix |
|---|---|---|
| `Pool is exhausted` | no free address | add a pool or release stale allocations |
| `409 ... already allocated` | duplicate/concurrent request | expected — pick another IP; the unique index prevents double allocation |
| `Customer already has X allocated` | one IP per customer policy | release the old allocation first |
| `Pool still has N active allocation(s)` | deleting a pool in use | release allocations, then delete |
| `IP must be inside ...` | requested IP outside CIDR | use an address inside the pool (gateway/broadcast excluded) |

## Billing

| Symptom | Cause | Fix |
|---|---|---|
| Duplicate invoices | generation is idempotent per month+customer | check the month filter; duplicates can only come from manual creation |
| Invoice stuck `pending` after payment | partial payment | balance remains — pay the remainder |
| Portal payment fails | invoice already paid | refresh; the portal only charges outstanding invoices |
| Collection rate looks low | overdue invoices from previous months | dunning via **Remind overdue**, then review Reports |

## Backups and restores

| Symptom | Cause | Fix |
|---|---|---|
| `Backup checksum mismatch` | file corrupted/altered | do not force; restore an earlier backup |
| `Backup not found` | pruned (default keep 20) or wrong id | list with `node server/cli.js backups` |
| Restore leaves empty SQLite tables | backup taken on Node < 22 | restore JSON only, re-provision IPAM/RADIUS |
| Disk filling up | many snapshots | lower `ISP_BACKUP_KEEP`, ship files off-host |

## Deployment and proxies

| Symptom | Cause / fix |
|---|---|
| Everyone shares one rate-limit bucket / 429s behind a proxy | `TRUST_PROXY` is `false`; set it to the number of proxies in front of the app (usually `1`). |
| Login limiter can be dodged by changing `X-Forwarded-For` | `TRUST_PROXY=true` trusts every hop. Use a hop count, not `true`. |
| `preflight` fails: demo credentials | Rotate the six seed passwords (or delete the demo users) before exposing the app. |
| Container exits immediately | `JWT_SECRET` missing or shorter than 16 characters, or `/data` not writable by UID 10001. |
| `SIGTERM` leaves requests hanging | Should not happen: shutdown drains for 10s. Check process manager timeouts (`TimeoutStopSec`). |
| Assets served with `no-cache` | Only hashed `/assets/*` are immutable; `index.html` must revalidate by design. |

## Email and automation

| Symptom | Cause / fix |
|---|---|
| `POST /integrations/smtp/test` → `stage: config` | Host/from are blank. Save the SMTP card first. |
| `stage: connect`, `ETIMEDOUT`/`ECONNREFUSED` | Wrong host/port, or the host blocks outbound SMTP. Try 587 or 465 (implicit TLS). |
| `stage: auth` / `535` | Use an app password (Gmail/Workspace) and the full address as the username. |
| Reminders return `email.delivered: 0` | Delivery is reported honestly; inspect `email.failed[].stage` — nothing is retried silently. |
| Customer still suspended after paying | Payment must zero the balance. Check the invoice `paidAmount`; `PUT /invoices/:id/pay` reactivates only fully settled accounts. |
| Automation never runs on its own | `settings.automation.enabled` is false, or `AUTOMATION_INTERVAL_MINUTES=0`. Run a cycle from **Automation** to confirm candidates. |
| `mikrotik-disable` error in a run summary | `disableMikrotik` is on but no router is configured. Disable that option or configure MikroTik first. |

## Frontend

| Symptom | Cause | Fix |
|---|---|---|
| Blank page, console 404 on `/api/...` | API not running or proxy misconfigured | start the API; Vite proxies to `127.0.0.1:4000` |
| `401` loops | stale token in localStorage | clear site data or use *Revoke all sessions* |
| Charts empty | no data for the selected range | verify records exist; Recharts needs a non-zero container size |
| Dark mode not applied | theme stored per browser | toggle again; setting lives in `localStorage.isp_arena_theme` |
| Tables unreadable in dark mode | custom markup outside the shared classes | use `.card`, `.td`, `.th`, `.row` (they carry dark variants) |

## Diagnostics

```bash
curl -s localhost:4000/api/health | jq
node server/cli.js status          # schema + row counts
node server/cli.js integrity       # referential integrity
curl -s localhost:4000/api/security/status -H "Authorization: Bearer $TOKEN" | jq
npm test                           # 31 tests
```

Logs: request lines plus `API error:` / `audit log failed:` / `bootstrap failed:`.
Raise verbosity by inspecting `NODE_ENV` (test silences request logging).
