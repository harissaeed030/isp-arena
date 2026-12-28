/**
 * SQLite relational core (Node >= 22 built-in `node:sqlite`, no native deps).
 *
 * This database is the system of record for the enterprise modules:
 * tenants, branches, sessions, IPAM, RADIUS provisioning and backup metadata.
 * Legacy modules (customers, billing, tickets, ...) still live in the JSON store
 * and are snapshotted into SQLite for backup/restore and single-file portability.
 *
 * See docs/DATABASE.md for the migration roadmap.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let DatabaseSync;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const DATA_DIR = process.env.ISP_DATA_DIR || path.join(__dirname, '..', 'data');
const DB_PATH = process.env.ISP_SQLITE_PATH || path.join(DATA_DIR, 'isp-arena.sqlite');
const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

let db = null;

function isAvailable() {
  return Boolean(DatabaseSync);
}

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function getDB() {
  if (!isAvailable()) throw new Error('SQLite is unavailable in this Node runtime (requires Node >= 22).');
  if (db) return db;
  ensureDir();
  db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  return db;
}

function closeDB() {
  if (db) { db.close(); db = null; }
}

function listMigrationFiles() {
  if (!fs.existsSync(MIGRATIONS_DIR)) return [];
  return fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
}

function ensureMigrationTable() {
  const d = getDB();
  d.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  );`);
}

/** Apply pending migrations in filename order. Fully idempotent. */
function migrate({ silent = false } = {}) {
  const d = getDB();
  ensureMigrationTable();
  const applied = new Set(d.prepare('SELECT version FROM schema_migrations').all().map((r) => r.version));
  const results = [];
  for (const file of listMigrationFiles()) {
    const version = parseInt(file.split('_')[0], 10);
    if (Number.isNaN(version) || applied.has(version)) continue;
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    d.exec('BEGIN');
    try {
      d.exec(sql);
      d.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
        .run(version, file, new Date().toISOString());
      d.exec('COMMIT');
      results.push({ version, file, applied: true });
      if (!silent) console.log(`migration applied: ${file}`);
    } catch (err) {
      d.exec('ROLLBACK');
      throw new Error(`Migration ${file} failed: ${err.message}`);
    }
  }
  return results;
}

function schemaStatus() {
  const d = getDB();
  const tables = d.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  const applied = d.prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version').all();
  const counts = {};
  for (const t of tables) {
    try { counts[t] = d.prepare(`SELECT COUNT(*) AS c FROM "${t}"`).get().c; } catch { counts[t] = null; }
  }
  return { path: DB_PATH, available: isAvailable(), tables, applied, counts };
}

function tx(fn) {
  const d = getDB();
  d.exec('BEGIN');
  try {
    const result = fn(d);
    d.exec('COMMIT');
    return result;
  } catch (err) {
    d.exec('ROLLBACK');
    throw err;
  }
}

function checksumFile(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

module.exports = {
  isAvailable, getDB, closeDB, migrate, schemaStatus, tx, DB_PATH, DATA_DIR,
  checksumFile, listMigrationFiles,
};
