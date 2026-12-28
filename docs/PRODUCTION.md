# Production Configuration Guide

## Checklist before go-live

Run `npm run preflight` — it fails on missing secrets, pending migrations, a missing
build, broken integrity and default demo passwords. The full deployment walkthrough
(Docker, systemd, nginx) lives in [DEPLOYMENT.md](DEPLOYMENT.md).

- [ ] `NODE_ENV=production`
- [ ] `JWT_SECRET` set to 64+ random characters (server **refuses to start** without it)
- [ ] All demo accounts deleted or passwords rotated
- [ ] HTTPS terminated by a reverse proxy (nginx/Caddy) — never expose port 4000 directly
- [ ] Backups scheduled (`node server/cli.js backup` from cron)
- [ ] Log aggregation configured
- [ ] `server/data/` on a persistent, snapshotted volume
- [ ] Firewall: only the proxy reaches the app; RouterOS API port reachable only from the app host

## Environment variables

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `NODE_ENV` | yes | — | `production` enforces the JWT secret |
| `PORT` | no | `4000` | API/HTTP port |
| `JWT_SECRET` | **yes in prod** | dev fallback | Token signing key |
| `JWT_EXPIRES_IN` | no | `7d` | Access-token lifetime |
| `ISP_DATA_DIR` | no | `server/data` | JSON + SQLite location |
| `ISP_SQLITE_PATH` | no | `<data>/isp-arena.sqlite` | Relational DB file |
| `ISP_BACKUP_DIR` | no | `<data>/backups` | Snapshot location |
| `ISP_BACKUP_KEEP` | no | `20` | Snapshots retained |
| `TRUST_PROXY` | no | `1` in production | Proxy hops trusted for client IPs |
| `CORS_ORIGINS` | no | unset | Comma-separated browser origins; unset = same-origin only |
| `AUTOMATION_INTERVAL_MINUTES` | no | `60` | Background suspension/reconnection cycle; `0` disables it |
| `APP_URL` | no | `http://localhost:5173` | Base URL used in password-reset emails |
| `ISP_DB_FILE` | no | `<data>/db.json` | Override the JSON store path |

## systemd unit

```ini
[Unit]
Description=ISP Arena
After=network.target

[Service]
Type=simple
User=isparena
WorkingDirectory=/opt/isp-arena
EnvironmentFile=/etc/isp-arena.env
ExecStart=/usr/bin/node server/index.js
Restart=always
RestartSec=5
NoNewPrivileges=true
ProtectSystem=full
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

## nginx reverse proxy

```nginx
server {
  listen 443 ssl http2;
  server_name isp.example.com;

  ssl_certificate     /etc/letsencrypt/live/isp.example.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/isp.example.com/privkey.pem;

  client_max_body_size 2m;
  add_header Strict-Transport-Security "max-age=31536000" always;

  location / {
    proxy_pass http://127.0.0.1:4000;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

The app sets `trust proxy`, so rate limiting keys on the real client IP.

## Email

Configure SMTP under **Integrations → Email (SMTP)** and use **Test connection** plus **Send test email**. Password resets, invoice reminders and suspension notices use it; without it those messages are never reported as sent. Port 465 uses implicit TLS, 587 uses STARTTLS-less plaintext + AUTH (put the app behind a network you trust or use 465).

## Automated suspension

`AUTOMATION_INTERVAL_MINUTES=60` arms the background scheduler. Automation stays inert until an admin enables it in **Automation**, so deploying the scheduler cannot suspend anyone by accident. Run a **dry run** after enabling to confirm the candidate list.

## Backups (cron)

```cron
0 2 * * * cd /opt/isp-arena && /usr/bin/node server/cli.js backup nightly >> /var/log/isparena-backup.log 2>&1
```

Ship `server/data/backups/` off-host (S3, rsync, restic).

## Scaling notes

- The app is stateless apart from `server/data/`; run a single instance or share the data volume.
- Horizontal scaling requires moving to PostgreSQL — see [DATABASE.md](DATABASE.md#roadmap-to-postgresql).
- Put a CDN in front of `/assets/*` (hashed filenames).

## Monitoring

- `GET /api/health` — liveness probe
- `GET /api/platform/stats` — tenants, MRR, DB tables (super admin)
- `GET /api/backups/integrity` — referential integrity (super admin/admin)
- `GET /api/security/status` — posture summary

Alert on: health failures, backup age > 26h, integrity `ok:false`, login `429` spikes.

## Upgrades

```bash
git pull
npm run install:all
npm run migrate          # idempotent; applies new SQLite migrations only
npm run build
sudo systemctl restart isp-arena
```

Never delete `server/data/`. Migrations never drop or reseed populated tables.
