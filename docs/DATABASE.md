# Database Documentation

ISP Arena uses **two coordinated stores**. This is a deliberate, documented migration state — not an accident.

| Store | File | Engine | Modules |
|---|---|---|---|
| Operational (legacy) | `server/data/db.json` | JSON document | customers, plans, subscriptions, invoices, payments, tickets, network nodes, jobs, inventory, leads, expenses, notifications, audit log |
| Relational core | `server/data/isp-arena.sqlite` | SQLite (`node:sqlite`) | tenants, branches, sessions, IPAM pools/allocations, RADIUS (radcheck/radreply/radacct), backup metadata, schema migrations |

Both are captured by every backup, so a restore is atomic from the operator's point of view.

## Relational schema (v1)

```
tenants(id PK, name, slug UNIQUE, domain, plan, status, created_at)
  └─ branches(id PK, tenant_id FK→tenants ON DELETE CASCADE, name, code, city, address, phone, status,
              UNIQUE(tenant_id, code))

sessions(id PK, user_id, tenant_id, token_version, ip, user_agent, created_at, revoked_at)

ip_pools(id PK, tenant_id FK→tenants, branch_id FK→branches ON DELETE SET NULL,
         name, cidr, gateway, vlan, created_at, UNIQUE(tenant_id, cidr))
  └─ ip_allocations(id PK, pool_id FK→ip_pools ON DELETE CASCADE, ip, customer_id, status,
                    allocated_at, released_at, UNIQUE(pool_id, ip))

radius_users(id PK, tenant_id, username UNIQUE, password_hash, profile, static_ip,
             enabled, customer_id, created_at, updated_at)
radcheck(id PK, username, attribute, op, value)          -- FreeRADIUS
radreply(id PK, username, attribute, op, value)          -- FreeRADIUS
radacct(id PK, acctsessionid UNIQUE, username, nasipaddress, acctstarttime, acctstoptime,
        acctinputoctets, acctoutputoctets)               -- FreeRADIUS

backups(id PK, kind, filename, checksum, size, created_by, created_at)
schema_migrations(version PK, name, applied_at)
```

Indexes: `branches(tenant_id)`, `ip_pools(tenant_id)`, `ip_allocations(pool_id)`,
`ip_allocations(customer_id)`, `radcheck(username)`, `radreply(username)`,
`radacct(username)`, `sessions(user_id)`.

Constraints that carry real business meaning:

- `UNIQUE(pool_id, ip)` — a duplicate IP can never be allocated, even under concurrency
- `UNIQUE(tenant_id, cidr)` — no overlapping pool definitions per tenant
- `FOREIGN KEY ... ON DELETE CASCADE` — deleting a tenant/pool cannot orphan children
- `PRAGMA foreign_keys = ON` — enforced on every connection

## Migrations

`server/db/migrations/NNNN_name.sql`, applied in filename order inside a transaction,
recorded in `schema_migrations`. Re-running is a no-op.

```bash
npm run migrate
node server/cli.js status
```

Adding a migration:

1. Create `server/db/migrations/0002_your_change.sql`
2. Use `CREATE TABLE IF NOT EXISTS` / `ALTER TABLE ... ADD COLUMN`
3. Never drop or truncate populated tables in a migration
4. Add a test asserting `migrate()` returns `[]` on a second run

## Transactions

Multi-statement writes go through `sqlite.tx(fn)` — commits on success, rolls back on throw:

```js
const sqlite = require('./db/sqlite');
sqlite.tx((db) => {
  db.prepare(...).run(...);
  db.prepare(...).run(...);
});
```

IPAM allocation, RADIUS provisioning and backup restore all use it.

## JSON store integrity

`readDB()` self-heals **schema** only (missing collections are backfilled from the seed
template). It never overwrites existing rows. `ensureShape`, `migrateJSON` and the demo
super-admin upgrade are all idempotent.

Referential checks: `GET /api/backups/integrity` or `node server/cli.js integrity`:
orphan invoices/tickets/subscriptions, duplicate customer ids, overpaid invoices,
SQLite `foreign_key_check` and `integrity_check`.

## Roadmap to PostgreSQL

The route layer already depends on interfaces that map 1:1 to SQL:

| Today | Target |
|---|---|
| `readDB()` / `updateDB()` | `pg` pool + repository functions |
| JSON collections | tables mirroring `db.json` keys |
| `scopeFor()` / `inScoped()` | `WHERE tenant_id = $1` |
| SQLite tables | identical schema, `SERIAL`/`BIGSERIAL` pk |

Order of migration: tenants/branches → customers/subscriptions → invoices/payments →
tickets → the rest. Each step is reversible because backups capture both stores.
