/**
 * A fresh production database must never contain demo accounts (admin/admin123) or demo
 * business data. The first owner comes from ADMIN_EMAIL / ADMIN_PASSWORD, and boot fails
 * closed when they are missing.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-prod-'));
process.env.NODE_ENV = 'production';
process.env.JWT_SECRET = 'production-test-secret-value-32-chars';
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');
process.env.ADMIN_EMAIL = 'owner@example-isp.test';
process.env.ADMIN_PASSWORD = 'correct-horse-battery-staple';
process.env.ADMIN_NAME = 'Founder';
process.env.COMPANY_NAME = 'Example ISP';

const { buildSeed, productionSeed } = require('./seed');
const { writeDB, readDB } = require('./db');

test('a production seed ignores demo accounts and demo data', () => {
  const seed = buildSeed();
  assert.equal(seed.users.length, 1);
  const owner = seed.users[0];
  assert.equal(owner.email, 'owner@example-isp.test');
  assert.equal(owner.role, 'super_admin');
  assert.equal(owner.name, 'Founder');
  assert.equal(bcrypt.compareSync('correct-horse-battery-staple', owner.password), true);
  assert.ok(!seed.users.some((u) => u.email === 'admin@isparena.com' || u.email === 'super@isparena.com'));
  for (const key of ['customers', 'invoices', 'payments', 'tickets', 'auditLog', 'nodes', 'aiRuns', 'events']) {
    assert.deepEqual(seed[key], [], `${key} must be empty in production`);
  }
  assert.ok(seed.plans.length > 0, 'plans are configuration, not demo data');
  assert.equal(seed.settings.companyName, 'Example ISP');
  assert.equal(seed.settings.supportEmail, 'owner@example-isp.test');
  assert.deepEqual(seed.settings.security.requireMfaForRoles, []);
  assert.equal(seed.schemaVersion, 9);
});

test('missing or weak owner credentials fail closed', () => {
  const saved = { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD };
  delete process.env.ADMIN_EMAIL;
  assert.throws(() => productionSeed(), /ADMIN_EMAIL and ADMIN_PASSWORD/);
  process.env.ADMIN_EMAIL = saved.email;
  process.env.ADMIN_PASSWORD = 'short';
  assert.throws(() => productionSeed(), /at least 12 characters/);
  process.env.ADMIN_PASSWORD = saved.password;
});

test('demo data is only available through an explicit throwaway flag', () => {
  process.env.SEED_DEMO_USERS = 'true';
  const demo = buildSeed();
  delete process.env.SEED_DEMO_USERS;
  assert.ok(demo.users.some((u) => u.email === 'admin@isparena.com'));
  assert.ok(demo.customers.length > 0);
});

test('a production instance signs in only with the seeded owner', async () => {
  writeDB(buildSeed());
  const { createApp } = require('./app');
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const owner = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example-isp.test', password: 'correct-horse-battery-staple' }),
    });
    assert.equal(owner.status, 200);
    const ownerBody = await owner.json();
    assert.equal(ownerBody.user.role, 'super_admin');
    assert.ok(ownerBody.user.permissions.length > 10, 'super admin resolves every permission');
    assert.ok(ownerBody.user.permissions.includes('security.view'));

    const demo = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'admin@isparena.com', password: 'admin123' }),
    });
    assert.equal(demo.status, 401, 'demo credentials do not exist in production');

    assert.equal(readDB().users.length, 1);
  } finally {
    server.close();
  }
});

test('preflight enforces the first-boot contract before a database exists', () => {
  const { preflight } = require('./preflight');
  const base = {
    NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(40),
    ISP_DB_FILE: path.join(tmpDir, 'missing', 'db.json'), CLIENT_DIST: path.join(__dirname, '..', 'client', 'dist'),
  };
  const withoutCreds = preflight({ env: base });
  assert.ok(withoutCreds.failures.some((f) => /ADMIN_EMAIL \/ ADMIN_PASSWORD/.test(f)));
  assert.equal(withoutCreds.info.databaseFile, null);

  const weak = preflight({ env: { ...base, ADMIN_EMAIL: 'owner@example-isp.test', ADMIN_PASSWORD: 'short' } });
  assert.ok(weak.failures.some((f) => /at least 12 characters/.test(f)));

  const ready = preflight({ env: { ...base, ADMIN_EMAIL: 'owner@example-isp.test', ADMIN_PASSWORD: 'correct-horse-battery-staple' } });
  assert.ok(!ready.failures.some((f) => /ADMIN_/.test(f)));
  assert.ok(ready.warnings.some((w) => /first boot will create it/.test(w)));
});
