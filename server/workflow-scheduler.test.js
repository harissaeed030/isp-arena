const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-workflow-scheduler-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');

const { buildSeed } = require('./seed');
const { writeDB, readDB } = require('./db');
const {
  runScheduledWorkflows,
  schedulerView,
  startWorkflowScheduler,
} = require('./services/workflow-scheduler');

const ENV_KEYS = [
  'WORKFLOW_SCHEDULER_INTERVAL_SECONDS',
  'WORKFLOW_SCHEDULER_MAX_RETRIES',
  'WORKFLOW_SCHEDULER_BACKOFF_MS',
  'WORKFLOW_SCHEDULER_MAX_BACKOFF_MS',
];
const originalEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

function configure({ interval = '60', retries = '3', backoff = '100', maxBackoff = '1000' } = {}) {
  process.env.WORKFLOW_SCHEDULER_INTERVAL_SECONDS = interval;
  process.env.WORKFLOW_SCHEDULER_MAX_RETRIES = retries;
  process.env.WORKFLOW_SCHEDULER_BACKOFF_MS = backoff;
  process.env.WORKFLOW_SCHEDULER_MAX_BACKOFF_MS = maxBackoff;
}

function resetDb() {
  const db = buildSeed();
  writeDB(db);
  return db;
}

test.after(() => {
  for (const key of ENV_KEYS) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
});

test('background evaluation is opt-in and policy gates manual runs', () => {
  configure({ interval: '0' });
  resetDb();
  let calls = 0;
  const evaluate = () => { calls += 1; };

  const disabled = runScheduledWorkflows({ evaluate });
  assert.equal(disabled.ok, true);
  assert.equal(disabled.skipped, 'disabled');
  assert.equal(calls, 0);
  assert.equal(schedulerView(readDB()).enabled, false);

  const db = readDB();
  db.settings.ai.killSwitch = true;
  writeDB(db);
  const blocked = runScheduledWorkflows({ evaluate, force: true });
  assert.equal(blocked.ok, true);
  assert.equal(blocked.skipped, 'policy');
  assert.equal(calls, 0, 'kill switch prevents even a manual scheduled evaluation');
});

test('scheduled evaluation isolates tenants, dedupes proposals and executes nothing', () => {
  configure({ interval: '60' });
  const db = resetDb();
  const at = new Date().toISOString();
  db.tenants.push({ id: 'tnt_b', name: 'Tenant B', slug: 'tenant-b' });
  db.workflowRules = [
    {
      id: 'wfr_scheduler_a', tenantId: 'tnt_default', name: 'A burst', eventType: 'api.write',
      count: 1, windowMinutes: 60, proposalAction: 'open_review_ticket', enabled: true,
    },
    {
      id: 'wfr_scheduler_b', tenantId: 'tnt_b', name: 'B burst', eventType: 'api.write',
      count: 1, windowMinutes: 60, proposalAction: 'open_review_ticket', enabled: true,
    },
  ];
  db.events = [
    { id: 'evt_scheduler_a', tenantId: 'tnt_default', type: 'api.write', action: 'Created customer A', at },
    { id: 'evt_scheduler_b', tenantId: 'tnt_b', type: 'api.write', action: 'Created customer B', at },
  ];
  writeDB(db);
  const ticketsBefore = readDB().tickets.length;

  const first = runScheduledWorkflows({ force: true });
  assert.equal(first.ok, true, first.error);
  assert.equal(first.tenants.length, 2);
  assert.equal(first.proposalsCreated.length, 2);
  const afterFirst = readDB();
  const proposals = afterFirst.aiProposals.filter((p) => p.source === 'workflow');
  assert.deepEqual(new Set(proposals.map((p) => p.tenantId)), new Set(['tnt_default', 'tnt_b']));
  assert.ok(proposals.every((p) => p.status === 'pending' && p.proposedBy.role === 'system'));
  assert.equal(afterFirst.tickets.length, ticketsBefore, 'scheduler never executes an action');
  assert.equal(afterFirst.workflowRuns.filter((r) => r.source === 'scheduler').length, 2);
  assert.ok(afterFirst.workflowRuns.filter((r) => r.source === 'scheduler').every((r) => r.status === 'completed'));
  assert.equal(schedulerView(afterFirst).status, 'ok');
  assert.equal(schedulerView(afterFirst).consecutiveFailures, 0);

  const second = runScheduledWorkflows({ force: true });
  assert.equal(second.ok, true, second.error);
  assert.equal(second.proposalsCreated.length, 0, 'the same event window is not proposed twice');
  assert.equal(readDB().aiProposals.filter((p) => p.source === 'workflow').length, proposals.length);
});

test('a tenant-scoped forced run cannot evaluate or return another tenant', () => {
  configure({ interval: '60' });
  const db = resetDb();
  const at = new Date().toISOString();
  db.tenants.push({ id: 'tnt_b', name: 'Tenant B', slug: 'tenant-b' });
  db.workflowRules = [
    { id: 'wfr_scope_a', tenantId: 'tnt_default', name: 'A burst', eventType: 'api.write', count: 1, windowMinutes: 60, proposalAction: 'open_review_ticket', enabled: true },
    { id: 'wfr_scope_b', tenantId: 'tnt_b', name: 'B burst', eventType: 'api.write', count: 1, windowMinutes: 60, proposalAction: 'open_review_ticket', enabled: true },
  ];
  db.events = [
    { id: 'evt_scope_a', tenantId: 'tnt_default', type: 'api.write', action: 'Created customer A', at },
    { id: 'evt_scope_b', tenantId: 'tnt_b', type: 'api.write', action: 'Created customer B', at },
  ];
  db.settings.workflowScheduler = {
    status: 'failed', consecutiveFailures: 3, lastError: 'platform failure', nextRunAt: null,
  };
  writeDB(db);

  const result = runScheduledWorkflows({ force: true, tenantId: 'tnt_b' });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.tenants.length, 1);
  assert.equal(result.tenants[0].tenantId, 'tnt_b');
  assert.equal(result.proposalsCreated.length, 1);
  const after = readDB();
  const proposals = after.aiProposals.filter((proposal) => proposal.source === 'workflow');
  assert.deepEqual(proposals.map((proposal) => proposal.tenantId), ['tnt_b']);
  const runs = after.workflowRuns.filter((run) => run.source === 'scheduler');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].tenantId, 'tnt_b');
  assert.equal(after.settings.workflowScheduler.status, 'failed');
  assert.equal(after.settings.workflowScheduler.consecutiveFailures, 3);
  assert.equal(after.settings.workflowScheduler.lastError, 'platform failure');
  assert.equal(after.settings.workflowScheduler.tenants.tnt_b.status, 'ok');
});

test('failures back off exponentially, pause after the retry budget, and recover manually', () => {
  configure({ interval: '60', retries: '3', backoff: '100', maxBackoff: '1000' });
  resetDb();
  let clock = 1_800_000_000_000;
  let calls = 0;
  const failing = () => {
    calls += 1;
    throw new Error('synthetic evaluator failure');
  };

  const first = runScheduledWorkflows({ evaluate: failing, now: () => clock });
  assert.equal(first.ok, false);
  assert.equal(first.scheduler.status, 'retrying');
  assert.equal(first.scheduler.consecutiveFailures, 1);
  assert.equal(first.scheduler.nextRunAt, new Date(clock + 100).toISOString());

  clock += 100;
  const second = runScheduledWorkflows({ evaluate: failing, now: () => clock });
  assert.equal(second.scheduler.consecutiveFailures, 2);
  assert.equal(second.scheduler.nextRunAt, new Date(clock + 200).toISOString());

  clock += 200;
  const third = runScheduledWorkflows({ evaluate: failing, now: () => clock });
  assert.equal(third.scheduler.status, 'failed');
  assert.equal(third.scheduler.consecutiveFailures, 3);
  assert.equal(third.scheduler.nextRunAt, null);
  assert.equal(calls, 3);

  const gated = runScheduledWorkflows({ evaluate: failing, now: () => clock + 1000 });
  assert.equal(gated.skipped, 'failed');
  assert.equal(calls, 3, 'an exhausted scheduler waits for an authenticated manual run');

  clock += 1000;
  const recovered = runScheduledWorkflows({
    force: true,
    now: () => clock,
    evaluate: () => ({
      tenants: [{ tenantId: 'tnt_default', rulesEvaluated: 0, proposalsCreated: [], outcomes: [] }],
      rulesEvaluated: 0, proposalsCreated: [], outcomes: [],
    }),
  });
  assert.equal(recovered.ok, true, recovered.error);
  assert.equal(recovered.scheduler.status, 'ok');
  assert.equal(recovered.scheduler.consecutiveFailures, 0);
  assert.equal(recovered.scheduler.lastError, null);
  assert.equal(recovered.scheduler.nextRunAt, new Date(clock + 60_000).toISOString());
  assert.ok(readDB().workflowRuns.some((r) => r.source === 'scheduler' && r.status === 'failed'));
});

test('timer ticks do not overlap and stop prevents later evaluations', async () => {
  configure({ interval: '3600' });
  const db = resetDb();
  // Keep the initial timer far in the future so this test can drive tick()
  // deterministically instead of racing a real timer.
  db.settings.workflowScheduler = {
    status: 'ok', nextRunAt: new Date(Date.now() + 3_600_000).toISOString(),
  };
  writeDB(db);
  let calls = 0;
  const runtime = startWorkflowScheduler({
    logger: { log() {}, error() {} },
    evaluate: () => {
      calls += 1;
      return { tenants: [], rulesEvaluated: 0, proposalsCreated: [], outcomes: [] };
    },
  });
  try {
    const first = runtime.tick();
    const overlapping = runtime.tick();
    await Promise.all([first, overlapping]);
    assert.equal(calls, 1, 'a second tick cannot run while the first is in flight');
  } finally {
    runtime.stop();
  }
  await runtime.tick();
  assert.equal(calls, 1, 'stop() prevents subsequent timer ticks');
});
