# Deployment

ISP Arena is a single Node.js service that serves both the API and the built React
app. It needs a writable data directory and (for production) a secret. Everything
else is optional.

> **Reality check.** This repository can be deployed anywhere Docker or systemd
> runs, but deploying it to *your* server requires access to that server. The Arena
> sandbox has no route to your VPS, so the commands below are the deploy path you
> run on your host — the agent cannot execute them for you.

## 0. Runtime requirement

Node **≥ 22.22.2** (`node:sqlite` + the test toolchain). The Dockerfile uses `node:22-bookworm-slim`; `.nvmrc` pins the LTS line for local work.

## 0.1 Environment variables

| Variable | Production | Purpose |
|---|---|---|
| `NODE_ENV` | `production` | enables secure cookies, HSTS, strict frame policy |
| `JWT_SECRET` | **required** | ≥16 chars; startup fails without it |
| `JWT_EXPIRES_IN` | optional | session lifetime (default `7d`) |
| `COOKIE_SECURE` / `COOKIE_SAMESITE` | optional | override cookie flags |
| `CORS_ORIGINS` | if SPA on another origin | comma-separated allowlist (credentials enabled) |
| `FRAME_ANCESTORS` | if embedded | CSP `frame-ancestors` value |
| `TRUST_PROXY` | `1` behind nginx | number of trusted hops; never `true` |
| `PPPOE_SECRET` | recommended | key material for encrypting PPPoE credentials at rest (falls back to `JWT_SECRET`) |
| `RATE_LIMIT_STORE` | `sqlite` for multi-instance | shared counters; production fails if SQLite is unavailable |
| `CSRF_REQUIRE_ORIGIN` | optional | default true in production; rejects cookie requests without a matching Origin |
| `PUBLIC_ORIGIN` | recommended | canonical origin used by the CSRF Origin check |
| `ISP_DB_LOCK_TIMEOUT_MS` / `ISP_DB_LOCK_STALE_MS` | optional | JSON store lock wait (5s) and stale takeover (10s) |
| `JSON_BODY_LIMIT` | optional | request body cap (default `1mb`) |
| `ADMIN_EMAIL` | **required on first boot** | first platform owner; a production seed refuses to create a database without it |
| `ADMIN_PASSWORD` | **required on first boot** | ≥ 12 characters, hashed with bcrypt; never logged |
| `ADMIN_NAME` | optional | display name for the first owner (default `Platform Owner`) |
| `COMPANY_NAME` / `SUPPORT_EMAIL` | optional | branding + support contact written into `settings` |
| `SEED_DEMO_USERS` | **never in production** | `true` restores the demo dataset (admin/admin123). Only for throwaway demo hosts |
| `ISP_DATA_DIR` / `ISP_DB_FILE` / `ISP_SQLITE_PATH` | optional | data locations |
| `SMTP_*`, `TWILIO_*`, `WHATSAPP_*` | optional | integrations; absent = disabled |

Secrets are never logged or returned by the API (tokens are masked).

### Production checklist

- [ ] `NODE_ENV=production`, `JWT_SECRET` ≥ 32 random chars, TLS terminated at the proxy
- [ ] `TRUST_PROXY=1` (exact hop count, never `true`) and a real client-IP header from the proxy
- [ ] `PUBLIC_ORIGIN=https://your.domain` (and/or `CORS_ORIGINS`) so cookie Origin checks pass
- [ ] `CSRF_REQUIRE_ORIGIN=true` (implicit in production) verified from a browser
- [ ] `RATE_LIMIT_STORE=sqlite` for multiple instances; startup must fail if unavailable (expected)
- [ ] `FRAME_ANCESTORS` set only if the app is embedded
- [ ] First boot: `ADMIN_EMAIL` + `ADMIN_PASSWORD` (≥ 12) exported **before** the database is created; otherwise startup fails by design
- [ ] `node server/cli.js migrate && node server/cli.js integrity && npm run preflight`
- [ ] `node server/cli.js backup` immediately before and after the upgrade; verify the checksum
- [ ] No `.lock` file left behind; `/data` owned by the service user (0600 database)
- [ ] One instance only when using the JSON store without a shared filesystem

## 0.2 Preflight (always)

```bash
npm ci && npm ci --prefix client
npm run build
npm run preflight        # exits non-zero when the deployment would be insecure
```

`preflight` fails on: missing/short `JWT_SECRET`, pending migrations, missing
`client/dist`, broken referential integrity, **demo accounts that still have their default
passwords** in production (protects databases seeded before the production seed existed), and
missing `ADMIN_EMAIL`/`ADMIN_PASSWORD` when no database exists yet. It warns about stale backups, unset CORS
and a missing `.env`.

### First production boot

With `NODE_ENV=production`, a missing database is seeded **without** demo accounts or demo
business data: the only user is the owner from `ADMIN_EMAIL` / `ADMIN_PASSWORD`, business
collections start empty, and plans/tenants/settings (configuration, not demo data) are kept.
If `ADMIN_EMAIL` / `ADMIN_PASSWORD` are missing or the password is under 12 characters, the
boot **fails closed** with an actionable message — it will not fall back to `admin/admin123`.

```bash
export NODE_ENV=production ADMIN_EMAIL=owner@your.domain ADMIN_PASSWORD='<32+ random chars>'
node server/cli.js migrate && npm run preflight
npm start        # creates the database and the first owner
```

`SEED_DEMO_USERS=true` is the explicit escape hatch for a throwaway demo host; never use it
for a real deployment. Databases that were already seeded with the demo accounts keep those
accounts — preflight fails on default demo passwords, so remove or rotate them.

## 1. Docker (recommended)

```bash
cp .env.example .env
# set at least:
#   NODE_ENV=production
#   JWT_SECRET=$(node -e "console.log(require('crypto').randomBytes(48).toString('hex'))")
#   APP_URL=https://billing.example.com

docker compose up -d --build
docker compose exec isp-arena node server/cli.js preflight
curl -fsS localhost:4000/api/health
```

The container:

- runs as UID 10001, read-only root filesystem, all capabilities dropped;
- persists `/data` (JSON store, SQLite, backups) in the `isp-data` volume;
- exposes a `HEALTHCHECK` on `/api/health`;
- restarts unless stopped, and shuts down gracefully on `docker compose down`.

Back up the volume, not the container:

```bash
docker run --rm -v isp-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/isp-data-$(date +%F).tar.gz -C /data .
```

## 2. systemd (bare metal / VM)

```bash
sudo useradd --system --home /var/lib/isp-arena --shell /usr/sbin/nologin isp
sudo mkdir -p /opt/isp-arena /var/lib/isp-arena
sudo chown -R isp:isp /var/lib/isp-arena

# build once, ship the repo + client/dist to /opt/isp-arena
sudo -u isp npm ci --omit=dev && npm --prefix client ci && npm run build

sudo cp deploy/isp-arena.service /etc/systemd/system/
sudo install -m 600 -o root -g root .env /etc/isp-arena.env
sudo systemctl daemon-reload
sudo systemctl enable --now isp-arena
sudo systemctl status isp-arena
```

`deploy/isp-arena.service` hardens the unit (`ProtectSystem=strict`,
`NoNewPrivileges`, no home access) and only allows writes to `/var/lib/isp-arena`.
Set `ISP_DATA_DIR=/var/lib/isp-arena` in `/etc/isp-arena.env` — without it the app tries to
write into `/opt/isp-arena/server/data`, which `ProtectSystem=strict` makes read-only, and the
service crash-loops on first boot.

## 3. nginx + TLS

`deploy/nginx.conf` terminates TLS, forwards `X-Forwarded-For` and keeps the app on
loopback. The app trusts **one** proxy hop (`TRUST_PROXY=1`) so the IP rate limiter
sees the real client without letting clients spoof the header. If you expose the
app directly, set `TRUST_PROXY=false`.

```bash
sudo cp deploy/nginx.conf /etc/nginx/sites-available/isp-arena
sudo ln -s /etc/nginx/sites-available/isp-arena /etc/nginx/sites-enabled/
sudo certbot --nginx -d billing.example.com
sudo nginx -t && sudo systemctl reload nginx
```

## 4. Verification after deploy

`preflight` checks the machine; `deploy-check` checks the **running service from the outside** —
health, security headers, the owner login, and crucially that the demo passwords `admin123`
… `tech123` are **rejected**. It is read-only (it logs in, reads, logs out).

```bash
# from the host (works for Docker and systemd alike)
node server/cli.js deploy-check \
  --url http://127.0.0.1:4000 \
  --email owner@example.com --password '…'

# or with Docker (no host checkout needed)
docker compose exec isp-arena node server/cli.js deploy-check \
  --url http://127.0.0.1:4000 --email owner@example.com --password '…'

# staging with the demo seed — tolerated, but reported as a warning
node server/cli.js deploy-check --url http://127.0.0.1:4000 --email admin@isparena.com \
  --password admin123 --allow-demo --expect-env development
```

Expected output for a healthy production instance:

```
  ok   api.health                 HTTP 200
  ok   api.health.deep            HTTP 200
  ok   security.headers           x-content-type-options=nosniff, csp=present
  ok   web.bundle                 index.html served
  ok   auth.demo_disabled         all demo credentials rejected (401)
  ok   auth.owner                 signed in as super_admin
  ok   platform.status            env=production, schema=9, users=1
  ok   security.sessions          1 session(s) visible
  ok   ai.agents                   4 agent(s) registered
  ok   api.openapi               146 documented operations
  ok   workflows.scheduler        interval 15 min, next due …

  11/11 checks passed · 0 failed · 0 warning(s)
  deployment looks healthy — http://127.0.0.1:4000
```

Exit code is `1` if anything failed, so it drops straight into a pipeline or a
`post-deploy` hook. `npm run deploy:check -- --url …` is the same command.

Also run the local checks:

```bash
curl -fsS https://billing.example.com/api/health
node server/cli.js preflight
node server/cli.js integrity
```

### Troubleshooting (symptom → cause)

| Symptom | Cause / fix |
|---|---|
| Process exits immediately with `JWT_SECRET must be set` | Fail-closed by design: set `JWT_SECRET` (≥16 chars, `openssl rand -base64 48`) |
| Process exits with `ADMIN_EMAIL` / `ADMIN_PASSWORD` error | First production boot needs both; password must be ≥12 chars |
| `auth.demo_disabled` FAIL — `admin123` works | The instance was seeded with demo data. Delete the data directory (or volume) and boot again with `ADMIN_*` set — never leave this running |
| `platform.status` FAIL `env=development (expected production)` | `NODE_ENV` is not `production`; cookies lose `Secure`, CSP/Origin rules relax |
| `web.bundle` WARN (404 at `/`) | API-only deployment (client not built). Fine if intended; otherwise run `npm run build` in the image build |
| `database is locked` on start | Two processes on one SQLite file. One instance per data directory |
| `data.owner_seeded` WARN `users=0` | Seed failed or `ISP_DATA_DIR` points at an empty volume |

Then in the UI:

1. **Settings** — company name, currency, tax rate, billing day.
2. **Integrations** — MikroTik, RADIUS, SMTP. Each has a live test; nothing shows
   "connected" until a real handshake succeeds.
3. **Automation** — leave disabled, run a dry run, review the candidate list, then
   enable. The scheduler respects `AUTOMATION_INTERVAL_MINUTES`.
4. **Security & Backups** — create a backup and restore it once into a scratch
   environment so you know the procedure works.

## 5. Environment reference

| Variable | Default | Notes |
|---|---|---|
| `NODE_ENV` | `development` | `production` enforces secrets and hides dev tokens |
| `PORT` | `4000` | HTTP port |
| `JWT_SECRET` | — | **required** in production, ≥ 16 chars |
| `ISP_DATA_DIR` | `server/data` | JSON store, SQLite, backups |
| `ISP_DB_FILE` | `<data>/db.json` | Override the JSON store only |
| `ISP_SQLITE_PATH` | `<data>/isp-arena.sqlite` | Relational store |
| `ISP_BACKUP_DIR` | `<data>/backups` | Snapshots |
| `ISP_BACKUP_KEEP` | `20` | Snapshots retained |
| `TRUST_PROXY` | `1` in prod, `false` otherwise | Proxy hops to trust |
| `CORS_ORIGINS` | unset | Comma-separated allowlist; unset = same-origin only |
| `APP_URL` | `http://localhost:5173` | Used in password-reset links |
| `AUTOMATION_INTERVAL_MINUTES` | `60` | `0` disables the background cycle |
| `WORKFLOW_SCHEDULER_INTERVAL_MINUTES` | `15` | Default tick interval for the workflow scheduler; `0` disables it. A value stored in `settings.workflowScheduler` (via `PUT /workflows/scheduler`) wins |
| `WORKFLOW_SCHEDULER_START_DELAY_SECONDS` | `30` | Delay before the first tick after boot |

## 6. Upgrades and rollback

1. `node server/cli.js backup "pre-upgrade"` on the running instance.
2. Deploy the new build (`docker compose up -d --build` or restart the unit).
3. Migrations run automatically on boot; `node server/cli.js migrate` is idempotent.
4. If the release is bad: `docker compose down`, restore the previous image tag, and
   `node server/cli.js restore <backup-id>` if data was affected. Restores take a
   safety snapshot before overwriting.

Graceful shutdown is implemented (`SIGTERM` → stop accepting, drain, exit; 10s
deadline), so restarts do not cut live requests mid-flight.

## 7. What is still required from you

| Item | Why it cannot be done here |
|---|---|
| Server/VPS access, DNS, TLS certificate | No route or credentials from the sandbox |
| SMTP credentials | Needed for real reset/reminder email |
| MikroTik / RADIUS host access | Needs a reachable router/NAS |
| SMS / WhatsApp / payment-gateway keys | Commercial accounts |
| OLT / ONU vendor API | Hardware-specific; adapter contract only |
