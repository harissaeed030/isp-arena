/**
 * V5 event log: append-only, real writes only, bounded retention, tenant-scoped.
 * This is a durable log — not a broker, not a stream, no fabrication.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-v5e-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');

const { buildSeed } = require('./seed');
const { writeDB, readDB } = require('./db');
const { createApp } = require('./app');
writeDB(buildSeed());

let server, base;
const tokens = {};
test.before(async () => {
  const app = createApp();
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [role, email, password] of [
    ['admin', 'admin@isparena.com', 'admin123'],
    ['manager', 'manager@isparena.com', 'manager123'],
    ['support', 'support@isparena.com', 'support123'],
    ['super', 'super@isparena.com', 'super123'],
  ]) {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
    });
    assert.equal(res.status, 200, email);
    tokens[role] = (await res.json()).token;
  }
});
test.after(() => server.close());

const call = (method, url, role = 'admin', body) => fetch(`${base}/api${url}`, {
  method,
  headers: { Authorization: `Bearer ${tokens[role]}`, 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const createCustomer = (name = 'Event Fixture') => call('POST', '/customers', 'admin', {
  name, email: `${name.toLowerCase().replace(/\W+/g, '.')}@example.test`, phone: '03006660001',
  status: 'active', planId: readDB().plans[0].id,
});

test('a real write is recorded with actor, tenant and a human label', async () => {
  const before = (await (await call('GET', '/events?type=api.write&limit=200', 'admin')).json()).total;
  const created = await createCustomer('Event Alpha');
  assert.equal(created.status, 201);
  const out = await (await call('GET', '/events?type=api.write&limit=10', 'admin')).json();
  assert.ok(out.total > before);
  const entry = out.events.find((e) => e.action === 'Created customer');
  assert.ok(entry, 'write produced a labelled event');
  assert.equal(entry.status, 201);
  assert.equal(entry.method, 'POST');
  assert.equal(entry.tenantId, 'tnt_default');
  assert.equal(entry.role, 'admin');
  assert.ok(entry.actorName);
  assert.ok(Date.parse(entry.at));
  const raw = JSON.stringify(out);
  assert.ok(!/password|token|secret/i.test(raw), 'no credentials in the event log');
});

test('auth and AI activity use dedicated types', async () => {
  const out = await (await call('GET', '/events?limit=200', 'admin')).json();
  const types = new Set(out.events.map((e) => e.type));
  assert.ok(types.has('auth.login'));
  const run = await call('POST', '/ai/agents/ops-director/run', 'admin', { input: 'events probe' });
  assert.equal(run.status, 200);
  const after = await (await call('GET', '/events?type=ai.agent_run', 'admin')).json();
  assert.ok(after.events.some((e) => e.action === 'Ran AI agent'));
});

test('reads are RBAC-guarded and unauthenticated access is refused', async () => {
  assert.equal((await call('GET', '/events', 'anonymous')).status, 401);
  assert.equal((await call('GET', '/events', 'support')).status, 403);
  assert.equal((await call('GET', '/events', 'manager')).status, 200);
  assert.equal((await call('GET', '/events', 'super')).status, 200);
});

test('the log is append-only from the API', async () => {
  assert.equal((await call('POST', '/events', 'admin', { type: 'fake' })).status, 404);
  assert.equal((await call('DELETE', '/events', 'admin')).status, 404);
  assert.equal((await call('PUT', '/events', 'super', {})).status, 404);
});

test('failed requests never produce events', async () => {
  const before = (await (await call('GET', '/events?limit=1', 'admin')).json()).total;
  const bad = await call('POST', '/customers', 'admin', { name: '' });
  assert.equal(bad.status, 400);
  const after = (await (await call('GET', '/events?limit=1', 'admin')).json()).total;
  assert.equal(after, before, '4xx must not be recorded as activity');
});

test('filters validate input and narrow results', async () => {
  assert.equal((await call('GET', '/events?limit=abc', 'admin')).status, 400);
  assert.equal((await call('GET', '/events?since=not-a-date', 'admin')).status, 400);
  const future = new Date(Date.now() + 60_000).toISOString();
  const empty = await (await call('GET', `/events?since=${encodeURIComponent(future)}`, 'admin')).json();
  assert.equal(empty.total, 0);
  const bogus = await (await call('GET', '/events?type=does.not.exist', 'admin')).json();
  assert.equal(bogus.total, 0);
  assert.deepEqual(bogus.events, []);
  const clamped = await (await call('GET', '/events?limit=9999', 'admin')).json();
  assert.equal(clamped.returned, Math.min(clamped.total, 200));
  assert.equal(clamped.events.length <= 200, true);
});

test('age retention prunes old entries on the next recorded write', async () => {
  writeDB((() => {
    const db = readDB();
    db.events.unshift({
      id: 'evt_old', at: new Date(Date.now() - 90 * 86_400_000).toISOString(), type: 'api.write',
      action: 'Ancient event', method: 'POST', path: '/customers', status: 201,
      tenantId: 'tnt_default', actorId: 'usr_admin', actorName: 'System Administrator', role: 'admin',
    });
    return db;
  })());
  await createCustomer('Event Beta');
  const db = readDB();
  assert.ok(!db.events.some((e) => e.id === 'evt_old'), 'entry older than retentionDays is dropped');
  const out = await (await call('GET', '/events', 'admin')).json();
  assert.equal(out.retention.retentionDays, 30);
});

test('row-count retention is enforced and honest about its limit', async () => {
  // The floor is 50 rows, so the cap is proven with 55 real writes.
  await call('PUT', '/settings', 'admin', { events: { enabled: true, retentionDays: 30, maxRows: 50 } });
  for (let i = 0; i < 55; i += 1) await createCustomer(`Event Cap ${i}`);
  const db = readDB();
  assert.equal(db.events.length, 50, 'maxRows caps the log');
  const out = await (await call('GET', '/events?limit=200', 'admin')).json();
  assert.equal(out.retention.maxRows, 50);
  assert.equal(out.total, 50);
  assert.equal(out.returned, 50);
  await call('PUT', '/settings', 'admin', { events: { enabled: true, retentionDays: 30, maxRows: 5000 } });
});

test('events are tenant-scoped for staff but visible to the platform owner', async () => {
  writeDB((() => {
    const db = readDB();
    db.events.unshift({
      id: 'evt_foreign', at: new Date().toISOString(), type: 'api.write', action: 'Foreign write',
      method: 'POST', path: '/customers', status: 201, tenantId: 'tnt_other',
      actorId: 'usr_other', actorName: 'Other Admin', role: 'admin',
    });
    return db;
  })());
  const asAdmin = await (await call('GET', '/events?limit=200', 'admin')).json();
  assert.ok(!asAdmin.events.some((e) => e.id === 'evt_foreign'));
  const asSuper = await (await call('GET', '/events?limit=200', 'super')).json();
  assert.ok(asSuper.events.some((e) => e.id === 'evt_foreign'));
});

test('platform status reports the real retained row count', async () => {
  const status = await (await call('GET', '/platform/status', 'admin')).json();
  assert.equal(status.data.collections.events, readDB().events.length);
  assert.equal(status.events.retentionDays, 30);
  assert.equal(status.events.retained, readDB().events.length);
});
