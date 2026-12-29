/**
 * Digital-twin recovery estimator (`POST /twin/recovery/estimate`).
 *
 * The estimator is read-only and deterministic: these tests pin the maths, the
 * tenant scoping, the validation, and the promise that nothing is written or
 * executed. `/twin/simulate` must keep returning `recovery: null`.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-twinr-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');
process.env.ISP_SQLITE_PATH = path.join(tmpDir, 'core.sqlite');

const { buildSeed } = require('./seed');
const { writeDB, readDB, updateDB } = require('./db');
const { createApp } = require('./app');
const recovery = require('./services/twin-recovery');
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
    ['super', 'super@isparena.com', 'super123'],
  ]) {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
    });
    assert.equal(res.status, 200, email);
    tokens[role] = (await res.json()).token;
  }

  const plan = readDB().plans.find((p) => p.price > 0);
  const olt = await call(tokens.admin, 'POST', '/olts', { name: 'Recovery Fixture OLT', vendor: 'other', ponPorts: 8 });
  assert.equal(olt.status, 201, JSON.stringify(olt.body));
  fx.oltId = olt.body.id;
  fx.planPrice = plan.price;

  fx.customers = [];
  const specs = [
    { name: 'Recovery Active One', status: 'active', serial: 'RCV-0001' },
    { name: 'Recovery Active Two', status: 'active', serial: 'RCV-0002' },
    { name: 'Recovery Suspended', status: 'suspended', serial: 'RCV-0003' },
  ];
  // Customers + ONUs created explicitly so each id is known.
  for (const spec of specs) {
    const customer = await call(tokens.admin, 'POST', '/customers', {
      name: spec.name, email: `${spec.serial.toLowerCase()}@example.test`, phone: `0300${spec.serial.slice(-4)}`,
      status: spec.status, planId: plan.id,
    });
    assert.equal(customer.status, 201, JSON.stringify(customer.body));
    const onu = await call(tokens.admin, 'POST', '/onus', {
      oltId: fx.oltId, serial: spec.serial, ponPort: '1/1', customerId: customer.body.id, status: 'registered',
    });
    assert.equal(onu.status, 201, JSON.stringify(onu.body));
    fx.customers.push({ id: customer.body.id, status: spec.status, onuId: onu.body.id });
  }
});

test.after(async () => {
  if (server) await new Promise((r) => server.close(r));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('estimates impact, timing, batches and revenue exposure', async () => {
  const res = await call(tokens.admin, 'POST', '/twin/recovery/estimate', {
    type: 'olt_failure', id: fx.oltId, crewSize: 2, batchSize: 2, travelBufferMinutes: 45,
    diagnosisMinutes: 30, repairMinutesPerOnu: 20, partsLeadTimeHours: 2,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const e = res.body;

  assert.equal(e.readOnly, true);
  assert.equal(e.executesCommands, false);
  assert.equal(e.mapped, true);
  assert.equal(e.type, 'olt_failure');
  assert.equal(e.impact.onus, 3);
  assert.equal(e.impact.subscribers, 3);
  assert.equal(e.impact.activeSubscribers, 2);
  assert.equal(e.impact.inactiveSubscribers, 1);

  // 3 ONUs / 2 technicians → 2 rounds of 20 minutes each, plus 30 min diagnosis.
  assert.equal(e.timing.repairMinutes, 30);
  assert.equal(e.timing.totalWorkMinutes, 60);
  assert.equal(e.timing.workingDays, 1);
  assert.equal(e.timing.partsWaitMinutes, 120);
  assert.equal(e.timing.travelBufferMinutes, 45);
  assert.equal(e.timing.estimatedRepairMinutes, 120 + 45 + 60);

  // Batches partition the subscriber list and restore progressively.
  assert.equal(e.batches.length, 2);
  assert.equal(e.batches.reduce((s, b) => s + b.subscribers, 0), 3);
  assert.ok(e.batches[1].restoreOffsetMinutes > e.batches[0].restoreOffsetMinutes);
  assert.equal(e.batches[e.batches.length - 1].restoreOffsetMinutes, e.timing.estimatedRepairMinutes);

  // Revenue: two active subscribers at plan price, prorated over the downtime.
  const expectedMonthly = Math.round(fx.planPrice * 2 * 100) / 100;
  assert.equal(e.revenue.monthlyRecurringAtRisk, expectedMonthly);
  assert.equal(e.revenue.downtimeMinutes, e.timing.estimatedRepairMinutes);
  const expectedExposure = Math.round((expectedMonthly / (730 * 60)) * e.revenue.downtimeMinutes * 100) / 100;
  assert.equal(e.revenue.estimatedRevenueExposure, expectedExposure);

  assert.ok(Array.isArray(e.assumptions) && e.assumptions.length >= 6);
  assert.ok(Array.isArray(e.limitations) && e.limitations.some((l) => /no live/i.test(l)));
  assert.ok(['low', 'medium', 'very low'].includes(e.confidence.level));
  assert.ok(e.confidence.score <= 0.85, 'confidence never claims certainty without telemetry');
  assert.ok(e.confidence.reasons.some((r) => /no live optical/i.test(r)));
});

test('the estimate is deterministic for the same inputs and clock', () => {
  const db = readDB();
  const scope = {
    olts: db.olts, onus: db.onus, nodes: db.nodes || [], customers: db.customers, jobs: db.jobs,
    technicianIds: db.users.filter((u) => u.role === 'technician').map((u) => u.id),
  };
  const now = 1_800_000_000_000;
  const input = recovery.parseInput({ crewSize: 2, batchSize: 2 }).value;
  const a = recovery.estimateRecovery({ db, scope, type: 'olt_failure', id: fx.oltId, input, now });
  const b = recovery.estimateRecovery({ db, scope, type: 'olt_failure', id: fx.oltId, input, now });
  assert.deepEqual(a, b);
  assert.equal(a.estimate.generatedAt, new Date(now).toISOString());

  // A different clock moves the wall-clock times but not the effort figures.
  const later = recovery.estimateRecovery({ db, scope, type: 'olt_failure', id: fx.oltId, input, now: now + 3_600_000 });
  assert.equal(later.estimate.timing.totalWorkMinutes, a.estimate.timing.totalWorkMinutes);
  assert.notEqual(later.estimate.timing.estimatedRestorationAt, a.estimate.timing.estimatedRestorationAt);
});

test('input validation rejects nonsense instead of guessing', async () => {
  const cases = [
    [{ type: 'olt_failure' }, /id is required/],
    [{ type: 'meteor_strike', id: fx.oltId }, /type must be/],
    [{ type: 'olt_failure', id: fx.oltId, crewSize: 0 }, /crewSize must be an integer between 1 and 20/],
    [{ type: 'olt_failure', id: fx.oltId, crewSize: 99 }, /crewSize/],
    [{ type: 'olt_failure', id: fx.oltId, batchSize: 0 }, /batchSize/],
    [{ type: 'olt_failure', id: fx.oltId, repairMinutesPerOnu: 1.5 }, /repairMinutesPerOnu/],
    [{ type: 'olt_failure', id: fx.oltId, partsLeadTimeHours: -1 }, /partsLeadTimeHours/],
    [{ type: 'olt_failure', id: fx.oltId, travelBufferMinutes: 1000 }, /travelBufferMinutes/],
  ];
  for (const [body, pattern] of cases) {
    const res = await call(tokens.admin, 'POST', '/twin/recovery/estimate', body);
    assert.equal(res.status, 400, `${JSON.stringify(body)} → ${res.status}`);
    assert.match(res.body.error, pattern);
  }
});

test('unknown targets are 404 and unmapped types refuse to invent data', async () => {
  const missing = await call(tokens.admin, 'POST', '/twin/recovery/estimate', { type: 'olt_failure', id: 'olt_nope' });
  assert.equal(missing.status, 404);

  const missingNode = await call(tokens.admin, 'POST', '/twin/recovery/estimate', { type: 'node_failure', id: 'nod_nope' });
  assert.equal(missingNode.status, 404);

  const node = readDB().nodes?.[0];
  if (node) {
    const res = await call(tokens.admin, 'POST', '/twin/recovery/estimate', { type: 'node_failure', id: node.id });
    assert.equal(res.status, 200);
    assert.equal(res.body.mapped, false);
    assert.equal(res.body.confidence.level, 'none');
    assert.equal(res.body.executesCommands, false);
  }
});

test('the estimator writes nothing and executes nothing', async () => {
  const counts = () => {
    const db = readDB();
    return {
      olts: (db.olts || []).length, onus: (db.onus || []).length, jobs: (db.jobs || []).length,
      tickets: (db.tickets || []).length, proposals: (db.aiProposals || []).length,
      aiRuns: (db.aiRuns || []).length, workflowRuns: (db.workflowRuns || []).length,
    };
  };
  const before = counts();
  const res = await call(tokens.admin, 'POST', '/twin/recovery/estimate', { type: 'olt_failure', id: fx.oltId });
  assert.equal(res.status, 200);
  assert.deepEqual(counts(), before, 'a read-only estimate must not mutate any collection');
});

test('technician workload comes from real open jobs', async () => {
  const res = await call(tokens.admin, 'POST', '/twin/recovery/estimate', { type: 'olt_failure', id: fx.oltId, crewSize: 5 });
  assert.equal(res.status, 200);
  const tech = res.body.technicians;
  const db = readDB();
  const technicians = db.users.filter((u) => u.role === 'technician');
  assert.equal(tech.total, technicians.length);
  const openJobs = db.jobs.filter((j) => technicians.some((t) => t.id === j.technicianId)
    && ['scheduled', 'assigned', 'in_progress', 'pending'].includes(j.status)).length;
  assert.equal(tech.openJobs, openJobs, 'workload reflects the real job board');
  assert.equal(tech.requestedCrew, 5);
  assert.equal(tech.crewApplied, Math.min(5, technicians.length), 'crew is capped by the real pool');
  assert.equal(tech.staffed, technicians.length > 0, 'staffing is reported, never assumed');
});

test('tenant isolation: another tenant cannot estimate this OLT', async () => {
  const other = await call(tokens.super, 'POST', '/tenants', { name: 'Recovery Other Tenant', slug: 'recovery-other' });
  assert.equal(other.status, 201, JSON.stringify(other.body));
  const otherOltId = 'olt_other_tenant';
  updateDB((db) => {
    db.olts = db.olts || [];
    db.olts.push({ id: otherOltId, name: 'Other tenant OLT', vendor: 'other', host: null, ponPorts: 4, live: false, tenantId: other.body.id, branchId: null });
  });

  const denied = await call(tokens.admin, 'POST', '/twin/recovery/estimate', { type: 'olt_failure', id: otherOltId });
  assert.equal(denied.status, 404, 'cross-tenant targets are indistinguishable from missing ones');

  const superUser = await call(tokens.super, 'POST', '/twin/recovery/estimate', { type: 'olt_failure', id: otherOltId });
  assert.equal(superUser.status, 200);
  assert.equal(superUser.body.target.id, otherOltId);
});

test('RBAC: technicians may estimate, support may not', async () => {
  assert.equal((await call(tokens.support, 'POST', '/twin/recovery/estimate', { type: 'olt_failure', id: fx.oltId })).status, 403);
  assert.equal((await call(tokens.tech, 'POST', '/twin/recovery/estimate', { type: 'olt_failure', id: fx.oltId })).status, 200);
  assert.equal((await call(tokens.manager, 'POST', '/twin/recovery/estimate', { type: 'olt_failure', id: fx.oltId })).status, 200);
});

test('/twin/simulate keeps its existing contract (recovery stays null)', async () => {
  const res = await call(tokens.admin, 'POST', '/twin/simulate', { type: 'olt_failure', id: fx.oltId });
  assert.equal(res.status, 200);
  assert.equal(res.body.recovery, null);
  assert.equal(res.body.simulation, 'olt_failure');

  const state = await call(tokens.tech, 'GET', '/twin/state');
  assert.equal(state.status, 200);
  assert.equal(state.body.live, false);
});
