/**
 * SQLite is shared by concurrent processes (API workers, CLI, test files). Without a busy
 * timeout, a second writer fails instantly with SQLITE_BUSY — which is what made the
 * RADIUS provisioning test flake in CI. These tests pin the pragmas and prove that two
 * writers can interleave without a single busy error.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-sqlite-'));
const dbPath = path.join(tmpDir, 'concurrency.sqlite');
process.env.ISP_SQLITE_PATH = dbPath;
process.env.ISP_DATA_DIR = tmpDir;

const sqlite = require('./db/sqlite');

test('the connection waits for a busy writer instead of failing instantly', () => {
  if (!sqlite.isAvailable()) return; // node:sqlite requires Node >= 22
  const db = sqlite.getDB();
  const busy = Object.values(db.prepare('PRAGMA busy_timeout').get())[0];
  const journal = Object.values(db.prepare('PRAGMA journal_mode').get())[0];
  const sync = Object.values(db.prepare('PRAGMA synchronous').get())[0];
  assert.equal(Number(busy), 5000);
  assert.equal(String(journal).toLowerCase(), 'wal');
  assert.equal(Number(sync), 1, 'NORMAL sync level under WAL');
});

test('two processes write concurrently without SQLITE_BUSY', () => {
  if (!sqlite.isAvailable()) return;
  sqlite.migrate();
  const db = sqlite.getDB();
  db.exec('CREATE TABLE IF NOT EXISTS concurrency_probe (id INTEGER PRIMARY KEY AUTOINCREMENT, writer TEXT NOT NULL, at TEXT NOT NULL);');

  const script = `
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(process.env.ISP_SQLITE_PATH);
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA journal_mode = WAL;');
    for (let i = 0; i < 40; i += 1) {
      db.prepare('INSERT INTO concurrency_probe (writer, at) VALUES (?, ?)').run(process.argv[1], new Date().toISOString());
    }
    db.close();
  `;
  const run = (name) => execFileSync(process.execPath, ['-e', script, name], {
    env: { ...process.env, ISP_SQLITE_PATH: dbPath }, stdio: 'pipe',
  });
  run('a');
  // Interleave two writers by starting them before awaiting, then verify no gaps.
  const { execFile } = require('node:child_process');
  const spawn = (name) => new Promise((resolve, reject) => {
    execFile(process.execPath, ['-e', script, name], { env: { ...process.env, ISP_SQLITE_PATH: dbPath } },
      (err, stdout, stderr) => (err ? reject(new Error(`${name}: ${stderr || err.message}`)) : resolve()));
  });
  return Promise.all([spawn('b'), spawn('c')]).then(() => {
    const rows = sqlite.getDB().prepare('SELECT writer, COUNT(*) AS n FROM concurrency_probe GROUP BY writer').all();
    const byWriter = Object.fromEntries(rows.map((r) => [r.writer, r.n]));
    assert.equal(byWriter.a, 40);
    assert.equal(byWriter.b, 40);
    assert.equal(byWriter.c, 40);
    assert.equal(rows.reduce((s, r) => s + r.n, 0), 120, 'no write was lost');
  });
});
