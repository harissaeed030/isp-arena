const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-rl-'));
process.env.NODE_ENV = 'test';
process.env.RATE_LIMIT_STORE = 'sqlite';
process.env.RATE_LIMIT_FORCE = '1';
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_SQLITE_PATH = path.join(tmpDir, 'core.sqlite');

const sqlite = require('./db/sqlite');
const { MemoryStore, SqliteStore } = require('./middleware/rate-store');
const { rateLimit } = require('./middleware/security');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('memory store counts and expires windows', async () => {
  const store = new MemoryStore();
  assert.equal(store.incr('k', 1000).count, 1);
  assert.equal(store.incr('k', 1000).count, 2);
  await sleep(15);
  const later = store.incr('k', 1, Date.now() + 5000);
  assert.equal(later.count, 1, 'expired window restarts');
});

test('SQLite store increments atomically across independent instances', () => {
  const a = new SqliteStore(() => sqlite.getDB());
  const b = new SqliteStore(() => sqlite.getDB());
  let last;
  for (let i = 0; i < 20; i += 1) last = (i % 2 ? a : b).incr('shared-key', 60_000);
  assert.equal(last.count, 20);
  assert.equal(sqlite.getDB().prepare("SELECT count FROM rate_limits WHERE key='shared-key'").get().count, 20);
});

test('limits are enforced across two app instances sharing one store', async () => {
  const makeApp = () => {
    const app = express();
    app.get('/ping', rateLimit({ windowMs: 60_000, max: 3, name: 'cross' }), (req, res) => res.json({ ok: true }));
    return app;
  };
  const servers = await Promise.all([0, 1].map(() => new Promise((resolve) => {
    const s = makeApp().listen(0, '127.0.0.1', () => resolve(s));
  })));
  const urls = servers.map((s) => `http://127.0.0.1:${s.address().port}/ping`);
  try {
    const statuses = [];
    for (let i = 0; i < 4; i += 1) {
      const res = await fetch(urls[i % 2]);
      statuses.push(res.status);
      if (res.status === 429) assert.ok(Number(res.headers.get('retry-after')) >= 1);
    }
    assert.deepEqual(statuses, [200, 200, 200, 429], 'fourth request is blocked on the other instance');
  } finally {
    servers.forEach((s) => s.close());
  }
});

test('spoofed forwarding headers do not reset the bucket without a trusted proxy', async () => {
  const app = express();
  app.get('/ping', rateLimit({ windowMs: 60_000, max: 2, name: 'spoof' }), (req, res) => res.json({ ok: true }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const url = `http://127.0.0.1:${server.address().port}/ping`;
  try {
    assert.equal((await fetch(url, { headers: { 'X-Forwarded-For': '1.1.1.1' } })).status, 200);
    assert.equal((await fetch(url, { headers: { 'X-Forwarded-For': '2.2.2.2' } })).status, 200);
    assert.equal((await fetch(url, { headers: { 'X-Forwarded-For': '3.3.3.3' } })).status, 429);
  } finally {
    server.close();
  }
});

test('independent accounts keep independent buckets', async () => {
  const app = express();
  app.get('/ping', rateLimit({
    windowMs: 60_000, max: 1, name: 'acct',
    keyFn: (req) => `account:${req.query.user}`,
  }), (req, res) => res.json({ ok: true }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const url = `http://127.0.0.1:${server.address().port}/ping`;
  try {
    assert.equal((await fetch(`${url}?user=alice`)).status, 200);
    assert.equal((await fetch(`${url}?user=bob`)).status, 200);
    assert.equal((await fetch(`${url}?user=alice`)).status, 429);
  } finally {
    server.close();
  }
});


test('sqlite mode refuses a memory fallback in production', () => {
  const sqliteModule = require('./db/sqlite');
  const original = sqliteModule.isAvailable;
  const previousEnv = process.env.NODE_ENV;
  const store = require('./middleware/rate-store');
  sqliteModule.isAvailable = () => false;
  try {
    store.resetStoreForTests();
    process.env.NODE_ENV = 'production';
    assert.throws(() => store.getStore(), /Refusing to start with per-process rate limits/);

    // Development keeps the documented, intentional fallback.
    store.resetStoreForTests();
    process.env.NODE_ENV = 'test';
    assert.ok(store.getStore() instanceof MemoryStore);
  } finally {
    sqliteModule.isAvailable = original;
    process.env.NODE_ENV = previousEnv;
    store.resetStoreForTests();
  }
});

test('app startup fails fast when production asks for sqlite limits without sqlite', () => {
  const sqliteModule = require('./db/sqlite');
  const store = require('./middleware/rate-store');
  const original = sqliteModule.isAvailable;
  const previousEnv = process.env.NODE_ENV;
  const previousSecret = process.env.JWT_SECRET;
  sqliteModule.isAvailable = () => false;
  try {
    store.resetStoreForTests();
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'test-only-secret-value-32-chars-long';
    const { createApp } = require('./app');
    assert.throws(() => createApp({ bootstrapDb: false }), /Refusing to start with per-process rate limits/);
  } finally {
    sqliteModule.isAvailable = original;
    process.env.NODE_ENV = previousEnv;
    if (previousSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = previousSecret;
    store.resetStoreForTests();
  }
});
