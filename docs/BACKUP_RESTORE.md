# Backup and Recovery Guide

Every backup is a **full snapshot** of both stores, checksummed with SHA-256:

```
server/data/backups/bkp_<timestamp>_<rand>.json
{ "meta": { id, createdAt, createdBy, kind, note, checksum, schemaVersion, appVersion },
  "json":   { ...entire JSON operational store... },
  "sqlite": { available, tables: { tenants: [...], branches: [...], ip_pools: [...], ... } } }
```

## Creating backups

```bash
node server/cli.js backup "before upgrade"
npm run backup
```

Admin UI: **Security & Backups → Create backup**.
API: `POST /api/backups` (permission `backups.manage`).

Automatic: the last `ISP_BACKUP_KEEP` (default 20) snapshots are retained; older ones are pruned.

Cron:

```cron
0 2 * * * cd /opt/isp-arena && node server/cli.js backup nightly >> /var/log/isparena-backup.log 2>&1
```

## Verifying (do this regularly)

```bash
node server/cli.js verify bkp_20261228233000_ab12c
```

Returns counts plus the stored checksum, and **fails if the payload no longer matches the
checksum** — a corrupted backup is caught before you need it.

```json
{ "ok": true, "customers": 48, "invoices": 288,
  "tables": { "tenants": 1, "branches": 2, "ip_pools": 3, "radcheck": 6 } }
```

## Restoring

```bash
node server/cli.js restore bkp_20261228233000_ab12c
```

The order of operations is deliberate:

1. read and verify the checksum — abort on mismatch
2. **take a safety snapshot of current state** (`createdBy: "... (pre-restore)"`)
3. write the JSON store
4. restore SQLite tables inside a single transaction (delete + insert per table)
5. append an audit notification recording the restore

Result:

```json
{ "restoredFrom": "bkp_...", "safetyBackup": "bkp_...", "restoredAt": "...",
  "sqlite": { "restored": { "tenants": 1, "ip_pools": 3, "radcheck": 6 } } }
```

If step 3 succeeds but step 4 throws, the SQLite transaction rolls back and the JSON store is
recoverable from the safety snapshot — nothing is silently left half-restored.

## Recovery testing (quarterly drill)

1. `node server/cli.js backup drill`
2. `node server/cli.js verify <id>` → expect `ok: true` and non-zero counts
3. On a **staging copy**: `node server/cli.js restore <id>`, then run `npm test`
4. `GET /api/backups/integrity` → `ok: true`, `foreignKeyViolations: 0`
5. Log the drill result with date, backup id and tester

## Integrity checks

```bash
node server/cli.js integrity
```

Checks orphaned invoices/tickets/subscriptions, duplicate customer ids, overpaid invoices,
plus SQLite `foreign_key_check` and `integrity_check`.

## Off-site copies

Backups live next to the database, which is **not** disaster recovery. Ship them off-host:

```bash
rsync -az server/data/backups/ backup@nas:/srv/isparena/
# or
restic -r s3:s3.amazonaws.com/your-bucket backup server/data/backups/
```

## What is not backed up

- `.env` / `JWT_SECRET` — keep these in a secrets manager; losing the secret invalidates all
  outstanding tokens (safe failure, users must log in again)
- `node_modules/`, `client/dist/` — reproducible from source
- Log files

## Restore troubleshooting

| Symptom | Meaning | Action |
|---|---|---|
| `Backup checksum mismatch` | file altered/corrupted | use an earlier backup; never force-restore |
| `Backup not found` | pruned or wrong id | check `node server/cli.js backups` |
| `Restore aborted` + safety id | restore threw mid-way | current data intact in the safety snapshot |
| Empty tables after restore | backup had `sqlite.available: false` | was taken on Node < 22; restore JSON only, re-provision IPAM/RADIUS |
