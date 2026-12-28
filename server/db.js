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
  'inventory', 'auditLog', 'reminders', 'suspensionLog',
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

function readDB() {
  ensureDir();
  if (!fs.existsSync(DB_FILE)) {
    const { buildSeed } = require('./seed');
    const seed = buildSeed();
    writeDB(seed);
    return seed;
  }
  try {
    const db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    let changed = ensureShape(db);
    const { migrateJSON } = require('./tenancy');
    if (migrateJSON(db)) changed = true;
    if (backfillDefaults(db)) changed = true;
    if (changed) writeDB(db);
    return db;
  } catch {
    const { buildSeed } = require('./seed');
    const seed = buildSeed();
    writeDB(seed);
    return seed;
  }
}

function writeDB(db) {
  ensureDir();
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
}

function updateDB(mutator) {
  const db = readDB();
  const result = mutator(db);
  writeDB(db);
  return result;
}

function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

module.exports = { readDB, writeDB, updateDB, uid, DB_FILE };
