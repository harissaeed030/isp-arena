/**
 * Digital-twin provenance: every twin surface must say what is recorded and
 * what is simulated, and must never imply it talked to equipment.
 *
 * These tests also pin that a simulation is read-only: it creates no job, no
 * ticket, no proposal and no event, and the twin snapshot is unchanged.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-twinp-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');
process.env.ISP_SQLITE_PATH = path.join(tmpDir, 'core.sqlite');

const { buildSeed } = require('./seed');
const { writeDB, readDB } = require('./db');
const { createApp } = require('./app');
writeDB(buildSeed());

let server, base;
const tokens = {};
const fx = {};

async function call(token, method, url, body) {
  const res = await fetch(`${base}/api${url}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, body: json };
}

test.before(async () => {
  const app = createApp();
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [role, email, password] of [
    ['admin', 'admin@isparena.com', 'admin123'],
    ['manager', 'manager@isparena.com', 'manager123'],
    ['support', 'support@isparena.com', 'support123'],
    ['tech', 'tech@isparena.com', 'tech123'],
  ]) {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
    });
    assert.equal(res.status, 200, email);
    tokens[role] = (await res.json()).token;
  }

  const plan = readDB().plans.find((p) => p.price > 0);
  const olt = await call(tokens.admin, 'POST', '/olts', { name: 'Provenance OLT', vendor: 'other', ponPorts: 4 });
  assert.equal(olt.status, 201, JSON.stringify(olt.body));
  fx.oltId = olt.body.id;

  const customer = await call(tokens.admin, 'POST', '/customers', {
    name: 'Provenance Subscriber', email: 'provenance@example.test', phone: '03001234567',
    status: 'active', planId: plan.id,
  });
  assert.equal(customer.status, 201, JSON.stringify(customer.body));
  const onu = await call(tokens.admin, 'POST', '/onus', {
    oltId: fx.oltId, serial: 'PRV-0001', ponPort: '1/1', customerId: customer.body.id, status: 'registered',
  });
  assert.equal(onu.status, 201, JSON.stringify(onu.body));
});

test.after(async () => {
  if (server) await new Promise((r) => server.close(r));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function assertProvenance(provenance, where) {
  assert.ok(provenance, `${where}: provenance missing`);
  assert.equal(provenance.dataMode, 'simulated', where);
  assert.equal(provenance.liveTelemetry, false, where);
  assert.equal(provenance.executesCommands, false, where);
  assert.ok(/recorded database snapshot/i.test(provenance.derivedFrom), where);
  assert.ok(provenance.recorded.length > 0 && provenance.notRecorded.length > 0, where);
  // The honest part: it must name what it cannot see.
  assert.ok(provenance.notRecorded.some((x) => /optical/i.test(x)), where);
  assert.ok(/no command is sent/i.test(provenance.note), where);
}

test('twin snapshot labels every value as recorded, and says it is not live', async () => {
  const res = await call(tokens.admin, 'GET', '/twin/state');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.live, false);
  assertProvenance(res.body.provenance, '/twin/state');

  const olt = res.body.olts.find((o) => o.id === fx.oltId);
  assert.ok(olt, 'created OLT must appear in the snapshot');
  // The `live` flag on an OLT is an operator-recorded field, defaulting to false.
  assert.equal(olt.live, false);
  assert.equal(res.body.coverage.nodeDependencyData, false);
});

test('failure simulation carries provenance + assumptions and never invents recovery', async () => {
  const res = await call(tokens.admin, 'POST', '/twin/simulate', { type: 'olt_failure', id: fx.oltId });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.readOnly, true);
  assert.equal(res.body.recovery, null, 'simulate must not invent a recovery estimate');
  assertProvenance(res.body.provenance, '/twin/simulate');
  assert.ok(res.body.assumptions.length > 0);
  assert.ok(res.body.assumptions.some((a) => /loses service at once/i.test(a)));
  assert.ok(res.body.limitations.some((l) => /no live optical telemetry/i.test(l)));
  assert.equal(res.body.impacted.onus, 1);
  assert.equal(res.body.impacted.customers.length, 1);
});

test('node failure refuses to invent impact instead of guessing', async () => {
  const node = readDB().nodes[0];
  const res = await call(tokens.admin, 'POST', '/twin/simulate', { type: 'node_failure', id: node.id });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.mapped, false);
  assert.equal(res.body.impacted.customers.length, 0);
  assertProvenance(res.body.provenance, 'node_failure');
  assert.match(res.body.reason, /invent/i);
});

test('recovery estimate is labelled as an estimate over records', async () => {
  const res = await call(tokens.manager, 'POST', '/twin/recovery/estimate', { type: 'olt_failure', id: fx.oltId });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.readOnly, true);
  assert.equal(res.body.executesCommands, false);
  assertProvenance(res.body.provenance, '/twin/recovery/estimate');
  assert.ok(res.body.limitations.some((l) => /estimate only/i.test(l)));
});

test('a simulation writes no domain data, and its audit entries are labelled read-only', async () => {
  const before = readDB();
  const counts = (db) => [
    (db.jobs || []).length,
    (db.tickets || []).length,
    (db.aiProposals || []).length,
    (db.nodes || []).length,
    (db.olts || []).length,
    (db.onus || []).length,
  ];
  const snapshot = counts(before);

  const sim = await call(tokens.admin, 'POST', '/twin/simulate', { type: 'olt_failure', id: fx.oltId });
  const est = await call(tokens.admin, 'POST', '/twin/recovery/estimate', { type: 'olt_failure', id: fx.oltId });
  assert.equal(sim.status, 200);
  assert.equal(est.status, 200);

  const after = readDB();
  assert.deepEqual(counts(after), snapshot);
  // Nothing about the OLT record changes either.
  assert.deepEqual(after.olts.find((o) => o.id === fx.oltId), before.olts.find((o) => o.id === fx.oltId));

  // The event log still records who simulated what, but flags it as a read.
  const newEvents = (after.events || []).slice(0, (after.events || []).length - (before.events || []).length);
  const simEvent = newEvents.find((e) => e.type === 'twin.simulate');
  const estEvent = newEvents.find((e) => e.type === 'twin.estimate');
  assert.ok(simEvent && estEvent, JSON.stringify(newEvents));
  assert.equal(simEvent.readOnly, true);
  assert.equal(estEvent.readOnly, true);
  assert.equal(simEvent.actorId, before.users.find((u) => u.role === 'admin').id);
});

test('twin RBAC: technician reads and estimates, support cannot, only admin/manager simulate', async () => {
  assert.equal((await call(tokens.tech, 'GET', '/twin/state')).status, 200);
  assert.equal((await call(tokens.tech, 'POST', '/twin/recovery/estimate', { type: 'olt_failure', id: fx.oltId })).status, 200);
  assert.equal((await call(tokens.tech, 'POST', '/twin/simulate', { type: 'olt_failure', id: fx.oltId })).status, 403);
  assert.equal((await call(tokens.support, 'GET', '/twin/state')).status, 403);
  assert.equal((await call(tokens.support, 'POST', '/twin/recovery/estimate', { type: 'olt_failure', id: fx.oltId })).status, 403);
});
