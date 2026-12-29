/**
 * Shared rate-limit storage.
 *
 * The default in-process store is correct for a single instance and for local
 * development. Setting RATE_LIMIT_STORE=sqlite makes every instance that shares
 * the application SQLite file enforce one atomic counter, so limits survive
 * restarts and apply across processes. A Redis adapter would be a drop-in third
 * implementation of the same two methods (documented as a future option; it is
 * not implemented here).
 */
class MemoryStore {
  constructor() {
    this.map = new Map();
    this.timer = setInterval(() => {
      const now = Date.now();
      for (const [key, entry] of this.map) if (now > entry.reset) this.map.delete(key);
    }, 60_000);
    this.timer.unref?.();
  }

  incr(key, windowMs, now = Date.now()) {
    const entry = this.map.get(key);
    if (!entry || now > entry.reset) {
      const fresh = { count: 1, reset: now + windowMs };
      this.map.set(key, fresh);
      return { ...fresh };
    }
    entry.count += 1;
    return { ...entry };
  }

  reset(key) { this.map.delete(key); }
}

class SqliteStore {
  constructor(getDB) {
    this.getDB = getDB;
    this.ready = false;
  }

  init() {
    if (this.ready) return;
    const db = this.getDB();
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec(`CREATE TABLE IF NOT EXISTS rate_limits (
      key TEXT PRIMARY KEY,
      count INTEGER NOT NULL,
      reset INTEGER NOT NULL
    );`);
    this.ready = true;
  }

  incr(key, windowMs, now = Date.now()) {
    this.init();
    const db = this.getDB();
    const reset = now + windowMs;
    // One atomic UPSERT. The window is anchored to its first request: a later
    // request only restarts the count when the stored window has already expired.
    db.prepare(`
      INSERT INTO rate_limits (key, count, reset) VALUES (?, 1, ?)
      ON CONFLICT(key) DO UPDATE SET
        count = CASE WHEN ? > rate_limits.reset THEN 1 ELSE rate_limits.count + 1 END,
        reset = CASE WHEN ? > rate_limits.reset THEN excluded.reset ELSE rate_limits.reset END
    `).run(key, reset, now, now);
    const row = db.prepare('SELECT count, reset FROM rate_limits WHERE key = ?').get(key);
    return { count: row.count, reset: row.reset };
  }

  reset(key) {
    this.init();
    this.getDB().prepare('DELETE FROM rate_limits WHERE key = ?').run(key);
  }
}

let store = null;

function getStore() {
  if (store) return store;
  const mode = (process.env.RATE_LIMIT_STORE || 'memory').toLowerCase();
  if (mode === 'sqlite') {
    let available = false;
    try {
      available = require('../db/sqlite').isAvailable();
    } catch { available = false; }

    if (available) {
      const sqlite = require('../db/sqlite');
      store = new SqliteStore(() => sqlite.getDB());
      return store;
    }

    // Never silently downgrade in production: per-process counters behind a load
    // balancer are a security regression, so refuse to start instead.
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'RATE_LIMIT_STORE=sqlite was requested but SQLite is unavailable in this runtime. '
        + 'Refusing to start with per-process rate limits. Use a Node build with node:sqlite, '
        + 'or set RATE_LIMIT_STORE=memory explicitly for a single-instance deployment.'
      );
    }
    console.warn('[security] RATE_LIMIT_STORE=sqlite requested but SQLite is unavailable; using in-memory limits (development only).');
  }
  store = new MemoryStore();
  return store;
}

function resetStoreForTests() { store = null; }

module.exports = { MemoryStore, SqliteStore, getStore, resetStoreForTests };
