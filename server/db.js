const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// ISP_DATA_DIR moves the whole data directory; ISP_DB_FILE overrides just the JSON file.
const DATA_DIR = process.env.ISP_DB_FILE
  ? path.dirname(process.env.ISP_DB_FILE)
  : (process.env.ISP_DATA_DIR || path.join(__dirname, 'data'));
const DB_FILE = process.env.ISP_DB_FILE || path.join(DATA_DIR, 'db.json');

const REQUIRED_COLLECTIONS = [
  'users', 'plans', 'customers', 'subscriptions', 'invoices', 'payments', 'tickets',
  'nodes', 'jobs', 'notifications', 'usage', 'settings', 'expenses', 'leads',
  'inventory', 'auditLog', 'reminders', 'suspensionLog', 'passwordResets', 'sessions',
  'olts', 'onus', 'attendance', 'leaves', 'aiRuns', 'aiProposals', 'workflows', 'events',
  'workflowRules', 'workflowRuns',
];

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

// Backfill collections added in later versions without touching existing data.
function ensureShape(db) {
  const missing = REQUIRED_COLLECTIONS.filter((k) => db[k] === undefined);
  if (missing.length === 0) return false;
  const { buildSeed } = require('./seed');
  const defaults = buildSeed();
  missing.forEach((key) => { db[key] = defaults[key]; });
  return true;
}

// Additive defaults only: never overwrite values an operator has already set.
function backfillDefaults(db) {
  db.settings = db.settings || {};
  if (db.settings.automation && db.settings.integrations) return false;
  let changed = false;
  const { buildSeed } = require('./seed');
  const defaults = buildSeed().settings;
  if (!db.settings.automation) {
    db.settings.automation = defaults.automation;
    changed = true;
  }
  if (!db.settings.integrations) {
    db.settings.integrations = defaults.integrations;
    changed = true;
  }
  return changed;
}

// ---- inter-process write lock ------------------------------------------------
// The JSON store is a single file: read-modify-write cycles must be serialized
// across processes, otherwise two workers can lose each other's updates. The lock
// is an O_EXCL file with a stale-lock takeover and a bounded wait.
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

// Read at acquire time so operators (and tests) can tune without a restart.
function lockSettings() {
  return {
    retryMs: Number(process.env.ISP_DB_LOCK_RETRY_MS || 10),
    timeoutMs: Number(process.env.ISP_DB_LOCK_TIMEOUT_MS || 5000),
    staleMs: Number(process.env.ISP_DB_LOCK_STALE_MS || 10000),
  };
}
let lockHeldInProcess = false;

function sleepSync(ms) {
  // Atomics.wait is the only synchronous sleep available in Node main threads.
  try { Atomics.wait(sleepBuffer, 0, 0, ms); } catch { /* ignore */ }
}

function lockFilePath() { return `${DB_FILE}.lock`; }

function acquireFileLock() {
  const lock = lockFilePath();
  const started = Date.now();
  const { retryMs, timeoutMs, staleMs } = lockSettings();
  for (;;) {
    try {
      const fd = fs.openSync(lock, 'wx', 0o600);
      try {
        fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
      } finally { fs.closeSync(fd); }
      return lock;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      // Break a lock left behind by a crashed process.
      try {
        const stat = fs.statSync(lock);
        if (Date.now() - stat.mtimeMs > staleMs) {
          fs.unlinkSync(lock);
          continue;
        }
      } catch { continue; }
      if (Date.now() - started > timeoutMs) {
        throw new Error(
          `Timed out after ${timeoutMs}ms waiting for the database lock (${lock}). `
          + 'Another process may be stuck; remove the lock file only after confirming no writer is running.'
        );
      }
      sleepSync(retryMs);
    }
  }
}

function releaseFileLock(lock) {
  try { fs.unlinkSync(lock); } catch { /* already released */ }
}

function withDBLock(fn) {
  // updateDB -> readDB re-enters; the in-process flag keeps that from deadlocking.
  if (lockHeldInProcess) return fn();
  ensureDir();
  const lock = acquireFileLock();
  lockHeldInProcess = true;
  try {
    return fn();
  } finally {
    lockHeldInProcess = false;
    releaseFileLock(lock);
  }
}

function quarantineCorrupt(err) {
  // Only a parse failure reaches here: the bytes are not a database, so keeping
  // them under the active name would make every later boot fail the same way.
  const quarantine = `${DB_FILE}.corrupt-${Date.now()}`;
  try { fs.renameSync(DB_FILE, quarantine); } catch { /* keep original if rename fails */ }
  throw new Error(
    `Database file is unreadable (${err.message}). It was moved to ${quarantine} instead of being replaced with seed data. Restore a verified backup with "node server/cli.js restore".`
  );
}

function parseOrQuarantine() {
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch (err) {
    quarantineCorrupt(err);
  }
  return null; // unreachable: quarantineCorrupt always throws
}

// Returns true when the parsed copy needed normalisation (additive defaults or
// tenant backfill). Persisting only happens under the lock.
function normalize(db, { persist }) {
  try {
    let changed = ensureShape(db);
    const { migrateJSON } = require('./tenancy');
    if (migrateJSON(db)) changed = true;
    if (backfillDefaults(db)) changed = true;
    if (changed && persist) writeDB(db);
    return changed;
  } catch (err) {
    throw new Error(
      `Database migration/backfill failed (${err.message}). The existing database was left untouched; fix the migration and retry.`
    );
  }
}

function readDB() {
  ensureDir();
  if (!fs.existsSync(DB_FILE)) {
    return withDBLock(() => {
      if (!fs.existsSync(DB_FILE)) {
        const { buildSeed } = require('./seed');
        const seed = buildSeed();
        writeDB(seed);
        return seed;
      }
      const db = parseOrQuarantine();
      normalize(db, { persist: true });
      return db;
    });
  }

  // Fast path: reads must not queue behind a slow writer. Atomic rename means a
  // reader always sees a complete file; staleness is bounded by one write.
  const db = parseOrQuarantine();
  let changed = false;
  try {
    changed = normalize(db, { persist: false });
  } catch (err) {
    // Migration/backfill failures are reported as-is, never as corruption.
    throw err;
  }
  if (!changed) return db;

  // Normalisation is needed, so redo it under the lock against a fresh copy to
  // avoid clobbering a concurrent writer.
  return withDBLock(() => {
    const fresh = parseOrQuarantine();
    normalize(fresh, { persist: true });
    return fresh;
  });
}

// Atomic replace: write a private temp file, fsync it, then rename over the live
// file. A crash mid-write can no longer leave a truncated database behind.
function writeDB(db) {
  ensureDir();
  const payload = JSON.stringify(db, null, 2);
  const tmp = `${DB_FILE}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  let fd;
  try {
    fd = fs.openSync(tmp, 'w', 0o600);
    fs.writeFileSync(fd, payload, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  fs.renameSync(tmp, DB_FILE);
  try { fs.chmodSync(DB_FILE, 0o600); } catch { /* best effort on exotic filesystems */ }
}

function updateDB(mutator) {
  // Lock covers read -> mutate -> write, so concurrent processes cannot lose updates.
  return withDBLock(() => {
    const db = readDB();
    const result = mutator(db);
    writeDB(db);
    return result;
  });
}

function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

module.exports = { readDB, writeDB, updateDB, uid, DB_FILE };
