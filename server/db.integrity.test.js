const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-dbint-'));
process.env.NODE_ENV = 'test';
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_SQLITE_PATH = path.join(tmpDir, 'core.sqlite');

const { readDB, writeDB, updateDB } = require('./db');
const sqlite = require('./db/sqlite');
const { buildSeed } = require('./seed');

test('writes are atomic, private, and leave no temp files behind', () => {
  const db = buildSeed();
  db.settings.companyName = 'Atomic Co';
  writeDB(db);
  const content = JSON.parse(fs.readFileSync(process.env.ISP_DB_FILE, 'utf8'));
  assert.equal(content.settings.companyName, 'Atomic Co');
  const stray = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(stray, [], 'no partial temp files');
  const mode = fs.statSync(process.env.ISP_DB_FILE).mode & 0o777;
  assert.equal(mode, 0o600, 'database file is owner-only');
});

test('a failed mutation never reaches disk', () => {
  assert.throws(() => updateDB((db) => { db.settings.companyName = 'Half Written'; throw new Error('boom'); }));
  const onDisk = JSON.parse(fs.readFileSync(process.env.ISP_DB_FILE, 'utf8'));
  assert.equal(onDisk.settings.companyName, 'Atomic Co');
  assert.equal(readDB().settings.companyName, 'Atomic Co');
});

test('a corrupt database is quarantined, never silently reseeded', () => {
  writeDB(buildSeed());
  const file = process.env.ISP_DB_FILE;
  fs.writeFileSync(file, '{"users":[{"id":"u1"', 'utf8');
  assert.throws(() => readDB(), /unreadable/i);
  assert.equal(fs.existsSync(file), false, 'corrupt file was moved, not overwritten');
  const quarantined = fs.readdirSync(tmpDir).filter((f) => f.startsWith('db.json.corrupt-'));
  assert.equal(quarantined.length, 1);
  assert.match(fs.readFileSync(path.join(tmpDir, quarantined[0]), 'utf8'), /"users"/, 'original bytes preserved');
});

test('valid JSON with a failing migration is preserved, not quarantined', () => {
  const db = buildSeed();
  // Valid JSON, but a collection is not iterable: migrateJSON will throw.
  db.customers = 42;
  writeDB(db);
  const before = fs.readFileSync(process.env.ISP_DB_FILE, 'utf8');
  const quarantinedBefore = fs.readdirSync(tmpDir).filter((f) => f.startsWith('db.json.corrupt-')).length;

  assert.throws(() => readDB(), /migration\/backfill failed/i);
  assert.equal(fs.existsSync(process.env.ISP_DB_FILE), true, 'valid file is still in place');
  assert.equal(fs.readFileSync(process.env.ISP_DB_FILE, 'utf8'), before, 'bytes untouched');
  const quarantinedAfter = fs.readdirSync(tmpDir).filter((f) => f.startsWith('db.json.corrupt-')).length;
  assert.equal(quarantinedAfter, quarantinedBefore, 'migration failures never quarantine data');
});

test('SQLite migrations record checksums and reject drift', () => {
  const applied = sqlite.migrate({ silent: true });
  assert.ok(applied.length >= 1);
  const rows = sqlite.getDB().prepare('SELECT version, checksum FROM schema_migrations ORDER BY version').all();
  assert.ok(rows.every((r) => /^[a-f0-9]{64}$/.test(r.checksum || '')), 'every applied migration has a sha256');

  assert.equal(sqlite.migrate({ silent: true }).length, 0, 'second run is a no-op');

  sqlite.getDB().prepare("UPDATE schema_migrations SET checksum = 'tampered' WHERE version = ?").run(rows[0].version);
  assert.throws(() => sqlite.migrate({ silent: true }), /checksum mismatch/i);

  // Restore the true checksum so the shared DB stays usable for later tests.
  const file = sqlite.listMigrationFiles().find((f) => parseInt(f, 10) === rows[0].version);
  const hash = sqlite.checksumFile(path.join(__dirname, 'db', 'migrations', file));
  sqlite.getDB().prepare('UPDATE schema_migrations SET checksum = ? WHERE version = ?').run(hash, rows[0].version);
  assert.doesNotThrow(() => sqlite.migrate({ silent: true }));
});
