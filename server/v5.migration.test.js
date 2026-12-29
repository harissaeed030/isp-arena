/**
 * Upgrading a pre-V5 database: additive collections are backfilled, business data is
 * untouched, and AI governance arrives fail-closed (disabled + kill switch) so an old
 * install can never start executing agents without an operator opting in.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-v5m-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');

const { buildSeed } = require('./seed');
const { DB_FILE, readDB } = require('./db');
const { migrateJSON } = require('./tenancy');

// A v4-era database: no AI/event data, no governance settings.
const legacy = buildSeed();
delete legacy.aiRuns;
delete legacy.aiProposals;
delete legacy.workflows;
delete legacy.events;
delete legacy.settings.ai;
delete legacy.settings.events;
delete legacy.settings.workflows;
delete legacy.settings.security;
legacy.schemaVersion = 4;
fs.mkdirSync(tmpDir, { recursive: true });
fs.writeFileSync(DB_FILE, JSON.stringify(legacy, null, 2), { mode: 0o600 });

const before = {
  customers: legacy.customers.length,
  customerName: legacy.customers[0].name,
  invoices: legacy.invoices.length,
  invoiceSum: legacy.invoices.reduce((s, i) => s + i.amount, 0),
};

const { createApp } = require('./app');
let server, base, token;
test.before(async () => {
  const app = createApp();
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
async function signIn() {
  if (token) return token;
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@isparena.com', password: 'admin123' }),
  });
  assert.equal(res.status, 200);
  token = (await res.json()).token;
  return token;
}
test.after(() => server.close());

const call = (method, url, body) => fetch(`${base}/api${url}`, {
  method,
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

test('the upgrade backfills V5 state without touching business data', () => {
  const db = readDB();
  assert.equal(db.schemaVersion, 9);
  assert.deepEqual(db.aiRuns, []);
  assert.deepEqual(db.aiProposals, []);
  assert.deepEqual(db.events, []);
  assert.deepEqual(db.workflows, []);
  assert.deepEqual(db.workflowRules, []);
  assert.deepEqual(db.workflowRuns, []);
  assert.deepEqual(db.settings.workflows, { enabled: true, maxRulesPerTenant: 20, maxProposalsPerRun: 10 });
  assert.deepEqual(db.settings.security, { requireMfaForRoles: [] });
  assert.equal(db.customers.length, before.customers);
  assert.equal(db.customers[0].name, before.customerName);
  assert.equal(db.invoices.length, before.invoices);
  assert.equal(db.invoices.reduce((s, i) => s + i.amount, 0), before.invoiceSum);
});

test('AI governance is fail-closed until an operator opts in', async () => {
  await signIn();
  const status = await (await call('GET', '/ai/status')).json();
  assert.equal(status.enabled, false);
  assert.equal(status.killSwitch, true);
  const run = await call('POST', '/ai/agents/ops-director/run', { input: 'should be blocked' });
  assert.equal(run.status, 403);
  assert.equal((await run.json()).code, 'AI_DISABLED');
});

test('the migration is idempotent', () => {
  const db = readDB();
  assert.equal(migrateJSON(db), false, 'second run must be a no-op');
});

test('opting in enables agents, proposals and the event log', async () => {
  await signIn();
  const settings = await (await call('PUT', '/settings', {
    ai: { enabled: true, killSwitch: false, maxRunsPerDay: 200, requireApprovalForActions: true, requireDualControl: true, proposalTtlDays: 7 },
    events: { enabled: true, retentionDays: 30, maxRows: 5000 },
  })).json();
  assert.equal(settings.ai.enabled, true);

  const run = await call('POST', '/ai/agents/ops-director/run', { input: 'post-upgrade probe' });
  assert.equal(run.status, 200);
  assert.equal((await run.json()).governance.actionsExecuted, 0);

  const events = await (await call('GET', '/events?type=ai.agent_run')).json();
  assert.ok(events.events.length >= 1);
  const db = readDB();
  assert.ok(db.aiRuns.length >= 1);
  assert.equal(db.settings.events.retentionDays, 30);
});
