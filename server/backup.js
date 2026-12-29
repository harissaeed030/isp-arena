/**
 * Backup / restore for a "full" snapshot: JSON operational store + SQLite relational core.
 * Every backup carries a SHA-256 checksum; restores verify it first and take a safety
 * snapshot of current state before overwriting anything.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { readDB, writeDB, DB_FILE } = require('./db');
const sqlite = require('./db/sqlite');

const BACKUP_DIR = process.env.ISP_BACKUP_DIR || path.join(__dirname, 'data', 'backups');
const KEEP = Number(process.env.ISP_BACKUP_KEEP || 20);

const SQLITE_TABLES = ['tenants', 'branches', 'ip_pools', 'ip_allocations', 'radius_users', 'radcheck', 'radreply', 'radacct', 'sessions'];

function ensureDir() {
  if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

function checksum(obj) {
  return crypto.createHash('sha256').update(JSON.stringify(obj)).digest('hex');
}

function dumpSQLite() {
  if (!sqlite.isAvailable()) return { available: false, tables: {} };
  const db = sqlite.getDB();
  const tables = {};
  for (const t of SQLITE_TABLES) {
    try { tables[t] = db.prepare(`SELECT * FROM "${t}"`).all(); } catch { tables[t] = []; }
  }
  return { available: true, tables };
}

function restoreSQLite(payload) {
  if (!sqlite.isAvailable() || !payload?.available) return { restored: 0 };

  const counts = {};
  sqlite.tx((d) => {
    for (const t of SQLITE_TABLES) {
      const rows = payload.tables?.[t] || [];
      d.exec(`DELETE FROM "${t}"`);
      if (!rows.length) { counts[t] = 0; continue; }
      const cols = Object.keys(rows[0]);
      const stmt = d.prepare(`INSERT INTO "${t}" (${cols.map((c) => `"${c}"`).join(',')}) VALUES (${cols.map(() => '?').join(',')})`);
      for (const row of rows) stmt.run(...cols.map((c) => row[c]));
      counts[t] = rows.length;
    }
  });
  return { restored: counts };
}

function createBackup({ createdBy = 'cli', kind = 'full', note = '' } = {}) {
  ensureDir();
  const json = readDB();
  const payload = {
    meta: {
      id: `bkp_${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}_${Math.random().toString(36).slice(2, 7)}`,
      createdAt: new Date().toISOString(),
      createdBy, kind, note,
      schemaVersion: json.schemaVersion || null,
      appVersion: require('../package.json').version,
    },
    json,
    sqlite: dumpSQLite(),
  };
  payload.meta.checksum = checksum({ json: payload.json, sqlite: payload.sqlite });
  const filename = `${payload.meta.id}.json`;
  const file = path.join(BACKUP_DIR, filename);
  fs.writeFileSync(file, JSON.stringify(payload), 'utf8');
  const size = fs.statSync(file).size;

  // record metadata (survives even if the backup file is moved)
  if (sqlite.isAvailable()) {
    try {
      sqlite.getDB().prepare('INSERT INTO backups (id, kind, filename, checksum, size, created_by, created_at) VALUES (?,?,?,?,?,?,?)')
        .run(payload.meta.id, kind, filename, payload.meta.checksum, size, createdBy, payload.meta.createdAt);
    } catch (e) { console.warn('backup metadata not recorded:', e.message); }
  }
  prune();
  return { id: payload.meta.id, filename, size, checksum: payload.meta.checksum, createdAt: payload.meta.createdAt };
}

function listBackups() {
  ensureDir();
  const files = fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.json')).sort().reverse();
  return files.map((f) => {
    const full = path.join(BACKUP_DIR, f);
    const stat = fs.statSync(full);
    let meta;
    try {
      const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
      meta = parsed.meta || {};
    } catch { meta = { corrupt: true }; }
    return { filename: f, size: stat.size, ...meta };
  });
}

function backupFilePath({ id, filename } = {}) {
  ensureDir();
  // Accept either the backup id (bkp_...) or the on-disk filename (id.json).
  // Never let a route/CLI reference escape BACKUP_DIR through `../` or a
  // platform-specific separator.
  const ref = filename ?? id;
  const value = String(ref || '');
  if (!value || value !== path.basename(value) || value.includes('\\') || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)) {
    throw new Error('Backup not found.');
  }
  return path.join(BACKUP_DIR, value.endsWith('.json') ? value : `${value}.json`);
}

function readBackupFile({ id, filename }) {
  const file = backupFilePath({ id, filename });
  if (!fs.existsSync(file)) throw new Error('Backup not found.');
  const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
  const expected = checksum({ json: payload.json, sqlite: payload.sqlite });
  if (payload.meta?.checksum && expected !== payload.meta.checksum) {
    throw new Error('Backup checksum mismatch — file is corrupted. Restore aborted.');
  }
  return { payload, file };
}

/** Verify a backup without restoring it. */
function verifyBackup(ref) {
  const { payload } = readBackupFile(ref);
  return {
    ok: true,
    id: payload.meta?.id,
    createdAt: payload.meta?.createdAt,
    checksum: payload.meta?.checksum,
    customers: payload.json?.customers?.length ?? 0,
    invoices: payload.json?.invoices?.length ?? 0,
    tables: Object.fromEntries(Object.entries(payload.sqlite?.tables || {}).map(([k, v]) => [k, v.length])),
  };
}

function restoreBackup(ref, { restoredBy = 'cli' } = {}) {
  const { payload } = readBackupFile(ref);
  // safety snapshot of current state first
  const safety = createBackup({ createdBy: `${restoredBy} (pre-restore)`, note: 'automatic pre-restore snapshot' });
  if (!payload.json || typeof payload.json !== 'object') throw new Error('Backup payload has no valid JSON store.');

  writeDB(payload.json);
  const sqliteResult = restoreSQLite(payload.sqlite);

  // write a marker so operators can see a restore happened
  const db = readDB();
  db.notifications = db.notifications || [];
  db.notifications.unshift({
    id: `ntf_restore_${Date.now()}`, title: 'Database restored',
    message: `Restored from backup ${payload.meta?.id}. Pre-restore snapshot: ${safety.id}.`,
    type: 'security', read: false, date: new Date().toISOString(),
  });
  db.auditLog = db.auditLog || [];
  db.auditLog.unshift({
    id: `aud_restore_${Date.now()}`, at: new Date().toISOString(),
    userId: restoredBy, userName: restoredBy, role: 'super_admin',
    action: 'Restored backup', detail: `Backup ${payload.meta?.id}; safety snapshot ${safety.id}`,
    status: 200, ip: null, tenantId: null,
  });
  writeDB(db);

  return { restoredFrom: payload.meta?.id, safetyBackup: safety.id, sqlite: sqliteResult, restoredAt: new Date().toISOString() };
}

function deleteBackup(ref) {
  const file = backupFilePath(typeof ref === 'object' && ref !== null ? ref : { id: ref });
  if (!fs.existsSync(file)) return false;
  fs.unlinkSync(file);
  return true;
}

function prune() {
  ensureDir();
  const files = fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.json')).sort().reverse();
  const removed = [];
  for (const f of files.slice(KEEP)) {
    fs.unlinkSync(path.join(BACKUP_DIR, f));
    removed.push(f);
  }
  return removed;
}

function integrityCheck() {
  const db = readDB();
  const issues = [];
  const ids = new Set(db.customers.map((c) => c.id));

  db.invoices.forEach((i) => { if (!ids.has(i.customerId)) issues.push(`invoice ${i.id} → missing customer ${i.customerId}`); });
  db.tickets.forEach((t) => { if (!ids.has(t.customerId)) issues.push(`ticket ${t.id} → missing customer ${t.customerId}`); });
  db.subscriptions.forEach((s) => { if (!ids.has(s.customerId)) issues.push(`subscription ${s.id} → missing customer ${s.customerId}`); });
  const customerIds = new Set(db.customers.map((c) => c.id));
  const dupes = db.customers.length - customerIds.size;
  if (dupes > 0) issues.push(`${dupes} duplicate customer id(s)`);
  db.invoices.forEach((i) => {
    if ((i.paidAmount || 0) > i.amount + 1) issues.push(`invoice ${i.id} paid more than billed`);
  });

  let sqliteReport = { available: false };
  if (sqlite.isAvailable()) {
    try {
      const d = sqlite.getDB();
      const fk = d.prepare('PRAGMA foreign_key_check').all();
      const integrity = d.prepare('PRAGMA integrity_check').get();
      sqliteReport = { available: true, foreignKeyViolations: fk.length, integrity: integrity?.integrity_check || 'unknown' };
      fk.forEach((v) => issues.push(`sqlite FK violation in ${v.table}`));
    } catch (e) { sqliteReport = { available: true, error: e.message }; }
  }
  return { ok: issues.length === 0, issues, sqlite: sqliteReport, checkedAt: new Date().toISOString(), jsonFile: DB_FILE };
}

module.exports = { createBackup, listBackups, verifyBackup, restoreBackup, deleteBackup, prune, integrityCheck, BACKUP_DIR };
