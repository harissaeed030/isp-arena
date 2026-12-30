const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
process.env.WORKFLOW_SCHEDULER_INTERVAL_SECONDS = '0';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-workflow-scheduler-api-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');

const { buildSeed } = require('./seed');
const { writeDB, readDB } = require('./db');
const { createApp } = require('./app');
writeDB(buildSeed());

let server;
let base;
const tokens = {};
test.before(async () => {
  const app = createApp();
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [role, email, password] of [
    ['admin', 'admin@isparena.com', 'admin123'],
    ['manager', 'manager@isparena.com', 'manager123'],
    ['support', 'support@isparena.com', 'support123'],
  ]) {
    const response = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(response.status, 200, email);
    tokens[role] = (await response.json()).token;
  }
});
test.after(() => server.close());

function call(method, url, role, body) {
  return fetch(`${base}/api${url}`, {
    method,
    headers: {
      ...(role ? { Authorization: `Bearer ${tokens[role]}` } : {}),
      'Content-Type': 'application/json',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test('scheduler status and manual run enforce staff RBAC', async () => {
  assert.equal((await call('GET', '/workflows/scheduler')).status, 401);
  assert.equal((await call('GET', '/workflows/scheduler', 'support')).status, 403);
  const managerStatus = await call('GET', '/workflows/scheduler', 'manager');
  assert.equal(managerStatus.status, 200);
  const status = await managerStatus.json();
  assert.equal(status.enabled, false);
  assert.equal(status.status, 'disabled');
  assert.equal((await call('POST', '/workflows/scheduler/run', 'manager', {})).status, 403);
});

test('admin can run the scheduler manually and sees its tenant-scoped history', async () => {
  const ticketsBefore = readDB().tickets.length;
  const db = readDB();
  db.tenants.push({ id: 'tnt_b', name: 'Tenant B', slug: 'tenant-b' });
  db.workflowRules = [{
    id: 'wfr_foreign', tenantId: 'tnt_b', name: 'Foreign burst', eventType: 'api.write',
    count: 1, windowMinutes: 60, proposalAction: 'open_review_ticket', enabled: true,
  }];
  db.events = [{ id: 'evt_foreign', tenantId: 'tnt_b', type: 'api.write', action: 'Foreign write', at: new Date().toISOString() }];
  writeDB(db);
  const response = await call('POST', '/workflows/scheduler/run', 'admin', {});
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.ok, true, result.error);
  assert.equal(result.scheduler.status, 'ok');
  assert.equal(result.scheduler.enabled, false);
  assert.equal(result.scheduler.nextRunAt, null, 'manual-only runs do not advertise a background run');
  assert.equal(result.tenants.length, 1);
  assert.equal(result.tenants[0].tenantId, 'tnt_default');
  assert.equal(readDB().tickets.length, ticketsBefore);
  assert.ok(!readDB().aiProposals.some((proposal) => proposal.tenantId === 'tnt_b'));
  assert.ok(!readDB().workflowRuns.some((run) => run.tenantId === 'tnt_b'));

  const history = await (await call('GET', '/workflows/runs', 'admin')).json();
  assert.ok(history.runs.some((run) => run.source === 'scheduler' && run.tenantId === 'tnt_default'));
  assert.ok(history.runs.filter((run) => run.source === 'scheduler').every((run) => run.by.role === 'system'));

  const withForeignRun = readDB();
  withForeignRun.workflowRuns.unshift({
    id: 'wfn_foreign_status', at: new Date().toISOString(), tenantId: 'tnt_b', source: 'scheduler',
    status: 'failed', rulesEvaluated: 99, proposalsCreated: 99, attempt: 3, error: 'foreign error',
  });
  writeDB(withForeignRun);
  const status = await (await call('GET', '/workflows/scheduler', 'admin')).json();
  assert.ok(!JSON.stringify(status).includes('wfn_foreign_status'));
  assert.ok(!JSON.stringify(status).includes('foreign error'));
});

test('manual scheduler run reports the AI kill switch without creating a run', async () => {
  const db = readDB();
  db.settings.ai.killSwitch = true;
  writeDB(db);
  const runsBefore = readDB().workflowRuns.length;
  const response = await call('POST', '/workflows/scheduler/run', 'admin', {});
  assert.equal(response.status, 403);
  assert.equal((await response.json()).code, 'AI_DISABLED');
  assert.equal(readDB().workflowRuns.length, runsBefore);
  db.settings.ai.killSwitch = false;
  writeDB(db);
});
