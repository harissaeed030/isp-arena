/**
 * Concurrent JSON-store writes.
 *
 * The store is a single file; without a cross-process lock, read-modify-write
 * cycles lose updates. These tests use real child processes (not just async
 * interleaving) so the guarantee is about processes, not the event loop.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-conc-'));
process.env.NODE_ENV = 'test';
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
// Generous wait for CI machines: correctness tests must not be timing-flaky.
process.env.ISP_DB_LOCK_TIMEOUT_MS = '20000';

const { buildSeed } = require('./seed');
const { writeDB, readDB, updateDB, DB_FILE } = require('./db');

const WORKERS = 4;
const PER_WORKER = 25;

function freshDb() {
  const seed = buildSeed();
  seed.settings.__counter = 0;
  writeDB(seed);
}

function runWorker() {
  const entry = path.join(__dirname, 'db.js');
  const code = `
    const { updateDB } = require(${JSON.stringify(entry)});
    for (let i = 0; i < ${PER_WORKER}; i += 1) {
      updateDB((db) => {
        db.settings = db.settings || {};
        db.settings.__counter = (db.settings.__counter || 0) + 1;
      });
    }
  `;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', code], {
      env: { ...process.env, ISP_DB_FILE: DB_FILE, ISP_DATA_DIR: tmpDir, NODE_ENV: 'test' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', reject);
    child.on('exit', (codeExit) => (codeExit === 0 ? resolve() : reject(new Error(`worker failed: ${stderr}`))));
  });
}

test('parallel processes never lose an increment', async () => {
  freshDb();
  await Promise.all(Array.from({ length: WORKERS }, runWorker));
  const db = readDB();
  assert.equal(db.settings.__counter, WORKERS * PER_WORKER, 'every read-modify-write landed');

  const leftovers = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.lock') || f.endsWith('.tmp'));
  assert.deepEqual(leftovers, [], 'locks and temp files are released');
  assert.equal(JSON.parse(fs.readFileSync(DB_FILE, 'utf8')).settings.__counter, WORKERS * PER_WORKER);
});

test('a stale lock from a crashed writer is taken over', async () => {
  freshDb();
  const lock = `${DB_FILE}.lock`;
  fs.writeFileSync(lock, JSON.stringify({ pid: 999999, at: new Date(0).toISOString() }));
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, old, old);

  updateDB((db) => { db.settings.__counter = (db.settings.__counter || 0) + 1; });
  assert.equal(readDB().settings.__counter, 1);
  assert.equal(fs.existsSync(lock), false);
});

test('a live lock is never stolen; writers time out with a clear error', () => {
  freshDb();
  const lock = `${DB_FILE}.lock`;
  fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
  process.env.ISP_DB_LOCK_TIMEOUT_MS = '300';
  try {
    assert.throws(
      () => updateDB((db) => { db.settings.__counter = 999; }),
      /Timed out .* waiting for the database lock/,
    );
    assert.equal(fs.existsSync(lock), true, 'the other writer keeps its lock');
    assert.equal(readDB().settings.__counter, 0, 'nothing was written');
  } finally {
    fs.unlinkSync(lock);
    process.env.ISP_DB_LOCK_TIMEOUT_MS = '20000';
  }
});

test('a failed mutator releases the lock for the next writer', () => {
  freshDb();
  assert.throws(() => updateDB(() => { throw new Error('boom'); }), /boom/);
  assert.equal(fs.existsSync(`${DB_FILE}.lock`), false);
  updateDB((db) => { db.settings.__counter = 7; });
  assert.equal(readDB().settings.__counter, 7);
});
