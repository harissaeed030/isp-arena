# Installation Guide

## Requirements

| Component | Version | Notes |
|-----------|---------|-------|
| Node.js | **>= 22** | `node:sqlite` (relational core) requires 22+. Node 18/20 runs the app but IPAM/RADIUS/backups are disabled. |
| npm | >= 10 | |
| OS | Linux, macOS, Windows | Any platform Node supports |

## 1. Clone

```bash
git clone https://github.com/harissaeed030/isp-arena.git
cd isp-arena
```

## 2. Install dependencies

```bash
npm run install:all      # API deps + web client deps
```

## 3. Configure environment

```bash
cp .env.example .env
```

Set at minimum:

```env
JWT_SECRET=<64+ random characters>
NODE_ENV=development
```

Generate a secret:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

> In `NODE_ENV=production` the server **refuses to start** without a `JWT_SECRET` of 16+ characters.

## 4. Initialise the database

On first boot the server:

1. seeds the demo dataset (JSON store) if `server/data/db.json` is missing
2. applies SQLite migrations (`server/db/migrations/`)
3. mirrors tenants/branches into SQLite
4. seeds demo IPAM pools and RADIUS users **only if those tables are empty**

To do it explicitly:

```bash
npm run migrate
node server/cli.js status
```

## 5. Run

```bash
npm run dev        # API :4000 + web client :5173
```

Open <http://localhost:5173>.

### Production-style single service

```bash
npm run build      # builds client/dist
NODE_ENV=production npm start   # Express serves API + client on :4000
```

## 6. Demo accounts

| Role | Email | Password |
|------|-------|----------|
| Super admin | super@isparena.com | super123 |
| Admin | admin@isparena.com | admin123 |
| Manager | manager@isparena.com | manager123 |
| Support | support@isparena.com | support123 |
| Technician | tech@isparena.com | tech123 |
| Customer | customer@isparena.com | customer123 |

**Change these before exposing the instance to a network.**

## 7. Verify

```bash
npm test                        # 31 API tests
curl localhost:4000/api/health
```

## Directory layout

```
server/data/db.json          JSON operational store (demo/legacy modules)
server/data/isp-arena.sqlite Relational core (tenants, IPAM, RADIUS, sessions)
server/data/backups/         Full snapshots
```
