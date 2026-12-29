/**
 * Migration & backup safety.
 *
 * Everything runs against disposable copies in the OS temp directory — the real
 * server/data store is never opened for writing.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-migrate-'));
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_SQLITE_PATH = path.join(tmpDir, 'db.sqlite');
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');

const { buildSeed } = require('./seed');
const { writeDB, readDB } = require('./db');
const { migrateJSON } = require('./tenancy');
const backup = require('./backup');
const sqlite = require('./db/sqlite');
const { bootstrap } = require('./bootstrap');

// Bootstrap applies SQLite migrations (and the JSON backfill) against the temp copy.
bootstrap();

// A pre-tenancy database: no tenants/branches, no tenantId on any record,
// none of the newer settings/collections.
function legacyDb() {
  const db = buildSeed();
  delete db.tenants;
  delete db.branches;
  delete db.suspensionLog;
  delete db.auditLog;
  delete db.settings.automation;
  delete db.settings.integrations;
  for (const key of ['customers', 'subscriptions', 'invoices', 'payments', 'tickets', 'jobs', 'leads', 'inventory', 'expenses', 'nodes']) {
    for (const row of db[key] || []) delete row.tenantId;
  }
  return db;
}

test('legacy data survives the tenancy migration untouched', () => {
  const legacy = legacyDb();
  writeDB(legacy);

  const invoiceSum = legacy.invoices.reduce((s, i) => s + i.amount, 0);
  const paymentSum = legacy.payments.reduce((s, p) => s + p.amount, 0);
  const customerIds = legacy.customers.map((c) => c.id).sort();
  const invoiceIds = legacy.invoices.map((i) => i.id).sort();

  const migrated = readDB();

  assert.equal(migrated.customers.length, legacy.customers.length);
  assert.deepEqual(migrated.customers.map((c) => c.id).sort(), customerIds);
  assert.deepEqual(migrated.invoices.map((i) => i.id).sort(), invoiceIds);
  assert.equal(migrated.invoices.reduce((s, i) => s + i.amount, 0), invoiceSum);
  assert.equal(migrated.payments.reduce((s, p) => s + p.amount, 0), paymentSum);

  // structure added, values preserved
  assert.ok(Array.isArray(migrated.tenants) && migrated.tenants.length >= 1);
  assert.ok(Array.isArray(migrated.branches) && migrated.branches.length >= 1);
  assert.ok(migrated.settings.automation);
  assert.ok(migrated.settings.integrations);
  assert.deepEqual(migrated.suspensionLog, []);

  // every row is now attributable to a tenant
  for (const key of ['customers', 'tickets', 'jobs', 'invoices']) {
    for (const row of migrated[key]) assert.ok(row.tenantId, `${key} ${row.id} missing tenantId`);
  }
});

test('migrations are idempotent and do not rewrite existing values', () => {
  const first = readDB();
  const snapshot = {
    customers: first.customers.length,
    invoices: first.invoices.length,
    tenantId: first.customers[0].tenantId,
    name: first.customers[0].name,
    automation: { ...first.settings.automation },
  };

  const db = readDB();
  const changed = migrateJSON(db);
  assert.equal(changed, false, 'second migration must be a no-op');

  assert.equal(db.customers.length, snapshot.customers);
  assert.equal(db.invoices.length, snapshot.invoices);
  assert.equal(db.customers[0].tenantId, snapshot.tenantId);
  assert.equal(db.customers[0].name, snapshot.name);
  assert.deepEqual(db.settings.automation, snapshot.automation);
});

test('backup -> mutate -> restore returns the original data', () => {
  const before = readDB();
  const originalCount = before.customers.length;

  const created = backup.createBackup({ createdBy: 'test', note: 'migration safety' });
  assert.ok(created.id);
  const verified = backup.verifyBackup({ id: created.id });
  assert.equal(verified.ok, true);

  const mutated = readDB();
  mutated.customers.push({
    id: 'cus_should_disappear', name: 'Restore Probe', email: 'probe@example.com', phone: '03000000000',
    status: 'active', joinDate: '2026-01-01', planId: mutated.plans[0].id, balance: 0, tenantId: 'tnt_default',
  });
  writeDB(mutated);
  assert.equal(readDB().customers.length, originalCount + 1);

  backup.restoreBackup({ id: created.id }, { restoredBy: 'test' });
  const restored = readDB();
  assert.equal(restored.customers.length, originalCount);
  assert.ok(!restored.customers.some((c) => c.id === 'cus_should_disappear'));

  // a restore takes its own safety snapshot before overwriting
  const backups = backup.listBackups();
  assert.ok(backups.length >= 2);
});

test('SQLite migrations apply once and keep row counts stable', () => {
  if (!sqlite.isAvailable()) return; // node:sqlite unavailable on this runtime
  sqlite.migrate();
  const status = sqlite.schemaStatus();
  const tableCount = Array.isArray(status.tables) ? status.tables.length : status.tables;
  assert.ok(tableCount >= 5, `expected >=5 tables, saw ${tableCount}`);
  assert.ok(status.applied.length >= 1, 'at least the init migration must be recorded');

  const second = sqlite.migrate();
  assert.deepEqual(second, [], 'no migration should apply twice');

  const counts = sqlite.schemaStatus().counts;
  sqlite.migrate();
  assert.deepEqual(sqlite.schemaStatus().counts, counts);
});

test('integrity check passes on the migrated copy', () => {
  const report = backup.integrityCheck();
  assert.equal(report.ok, true);
  assert.equal((report.foreignKeyViolations || []).length, 0);
});
