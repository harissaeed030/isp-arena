/**
 * Production preflight: verifies the things that silently break a deployment
 * or quietly leave it insecure. Read-only — never mutates data.
 */
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');

const DEMO_ACCOUNTS = [
  ['super@isparena.com', 'super123'],
  ['admin@isparena.com', 'admin123'],
  ['manager@isparena.com', 'manager123'],
  ['support@isparena.com', 'support123'],
  ['tech@isparena.com', 'tech123'],
  ['customer@isparena.com', 'customer123'],
];

function preflight({ env = process.env } = {}) {
  const failures = [];
  const warnings = [];
  const info = {};
  const production = env.NODE_ENV === 'production';

  // --- secret ---
  const secret = env.JWT_SECRET || '';
  info.jwtSecretConfigured = secret.length >= 16;
  if (!secret) {
    (production ? failures : warnings).push('JWT_SECRET is not set. Production refuses to start without it.');
  } else if (secret.length < 16) {
    failures.push('JWT_SECRET is shorter than 16 characters.');
  } else if (/changeme|secret|password|dev/i.test(secret) && production) {
    warnings.push('JWT_SECRET looks like a placeholder. Generate one with crypto.randomBytes(48).');
  }

  // --- database ---
  let db = null;
  const { DB_FILE } = require('./db');
  const dbFile = env.ISP_DB_FILE || (env.ISP_DATA_DIR ? path.join(env.ISP_DATA_DIR, 'db.json') : DB_FILE);
  const dbExists = fs.existsSync(dbFile);
  info.databaseFile = dbExists ? dbFile : null;
  if (!dbExists && production) {
    // Reading would create the database; check the first-boot contract instead.
    if (!env.ADMIN_EMAIL || !env.ADMIN_PASSWORD) {
      failures.push('No database exists yet and ADMIN_EMAIL / ADMIN_PASSWORD are not set. A production seed refuses to create demo accounts.');
    } else if (String(env.ADMIN_PASSWORD).length < 12) {
      failures.push('ADMIN_PASSWORD must be at least 12 characters for the first production owner.');
    } else {
      warnings.push(`No database yet — the first boot will create it with owner ${env.ADMIN_EMAIL}.`);
    }
  } else {
    try {
      const { readDB } = require('./db');
      db = readDB();
      info.database = { customers: db.customers?.length || 0, invoices: db.invoices?.length || 0, users: db.users?.length || 0 };
    } catch (err) {
      failures.push(`Cannot read the operational database: ${err.message}`);
    }
  }

  // --- sqlite + migrations ---
  try {
    const sqlite = require('./db/sqlite');
    info.sqlite = { available: sqlite.isAvailable(), path: sqlite.DB_PATH };
    if (!sqlite.isAvailable()) warnings.push('SQLite (node:sqlite) is unavailable — tenants/IPAM/RADIUS/sessions fall back to JSON only.');
    else {
      const status = sqlite.schemaStatus();
      const migrationDir = path.join(__dirname, 'db', 'migrations');
      const files = fs.existsSync(migrationDir)
        ? fs.readdirSync(migrationDir).filter((f) => f.endsWith('.sql')).map((f) => parseInt(f, 10)).filter((v) => !Number.isNaN(v))
        : [];
      const appliedVersions = new Set((status.applied || []).map((a) => a.version));
      const pending = files.filter((v) => !appliedVersions.has(v));
      info.migrations = { applied: appliedVersions.size, pending: pending.length };
      if (pending.length > 0) failures.push(`${pending.length} SQLite migration(s) pending — run "node server/cli.js migrate".`);
    }
  } catch (err) {
    warnings.push(`SQLite check skipped: ${err.message}`);
  }

  // --- build artefacts ---
  const distRoot = env.CLIENT_DIST || path.join(__dirname, '..', 'client', 'dist');
  const dist = path.join(distRoot, 'index.html');
  info.clientBuild = fs.existsSync(dist);
  if (!info.clientBuild) failures.push(`Built client not found at ${dist} — run "npm run build" before deploying.`);

  // --- demo credentials ---
  const demoInUse = [];
  if (db?.users) {
    for (const [email, password] of DEMO_ACCOUNTS) {
      const user = db.users.find((u) => String(u.email || '').toLowerCase() === email && u.active !== false);
      if (user && user.password && bcrypt.compareSync(password, user.password)) demoInUse.push(email);
    }
  }
  info.demoAccounts = demoInUse;
  if (demoInUse.length) {
    const msg = `Demo credentials still active: ${demoInUse.join(', ')}. Rotate these before exposing the app.`;
    (production ? failures : warnings).push(msg);
  }

  // --- backups ---
  try {
    const backup = require('./backup');
    const list = backup.listBackups();
    info.backups = { count: list.length };
    if (!list.length) warnings.push('No backups found. Schedule "node server/cli.js backup".');
    else {
      const latest = list[0];
      const ageDays = Math.floor((Date.now() - new Date(latest.createdAt || latest.at || 0)) / 86_400_000);
      info.backups.latestAgeDays = ageDays;
      if (ageDays > 7) warnings.push(`Newest backup is ${ageDays} days old.`);
    }
  } catch (err) {
    warnings.push(`Backup check skipped: ${err.message}`);
  }

  // --- reversibility ---
  try {
    const { integrityCheck } = require('./backup');
    const integrity = integrityCheck();
    info.integrity = integrity.ok;
    if (!integrity.ok) failures.push('Referential integrity violations found — run "node server/cli.js integrity".');
  } catch (err) {
    warnings.push(`Integrity check skipped: ${err.message}`);
  }

  // --- runtime hints ---
  info.env = { nodeEnv: env.NODE_ENV || 'development', trustProxy: env.TRUST_PROXY ?? (production ? '1' : 'false') };
  info.automation = db?.settings?.automation || null;
  info.integrations = {
    smtp: Boolean(db?.settings?.integrations?.smtp?.host),
    mikrotik: Boolean(db?.settings?.integrations?.mikrotik?.host),
    radius: Boolean(db?.settings?.integrations?.radius?.enabled),
  };
  if (production && !fs.existsSync(path.join(__dirname, '..', '.env')) && !env.JWT_SECRET) {
    warnings.push('No .env file detected. Keep secrets in the environment, not in Git.');
  }
  if (production && !(env.CORS_ORIGINS || '').trim()) {
    warnings.push('CORS_ORIGINS is unset — cross-origin browsers are blocked (fine for a same-origin deployment).');
  }

  return { ok: failures.length === 0, failures, warnings, info };
}

module.exports = { preflight, DEMO_ACCOUNTS };
