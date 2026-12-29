/**
 * Durable workflow scheduler: lease, backoff, dead letters, kill-switch respect,
 * proposal-only behaviour and operator endpoints.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-wfs-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');

const { buildSeed } = require('./seed');
const { writeDB, readDB, updateDB } = require('./db');
const { createApp } = require('./app');
const scheduler = require('./services/workflow-scheduler');
writeDB(buildSeed());

let server, base;
const tokens = {};
let ruleId = null;

async function call(token, method, url, body) {
  const res = await fetch(`${base}/api${url}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  const text = await res.text();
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
  ]) {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
    });
    assert.equal(res.status, 200, email);
    tokens[role] = (await res.json()).token;
  }

  const rule = await call(tokens.admin, 'POST', '/workflows/rules', {
    name: 'Scheduler burst rule', eventType: 'api.write', count: 1, windowMinutes: 60,
    proposalAction: 'open_review_ticket', proposalTitle: 'Review write burst',
  });
  assert.equal(rule.status, 201, JSON.stringify(rule.body));
  ruleId = rule.body.id;

  // One real write creates an api.write event the rule can match.
  assert.equal((await call(tokens.admin, 'PUT', '/settings', { tagline: 'Scheduler fixture' })).status, 200);
});

test.after(async () => {
  if (server) await new Promise((r) => server.close(r));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('backoff grows exponentially, stays capped and is jittered', () => {
  const cfg = { baseBackoffMs: 1_000, maxBackoffMs: 8_000 };
  const noJitter = () => 1 / 6; // (0.75 + 0.5/6) === 0.8333…, keeps maths explicit below
  const d1 = scheduler.backoffMs(1, cfg, noJitter);
  const d2 = scheduler.backoffMs(2, cfg, noJitter);
  const d3 = scheduler.backoffMs(3, cfg, noJitter);
  assert.ok(d1 > 0 && d1 <= 1_250);
  assert.ok(d2 > d1, 'second attempt waits longer');
  assert.ok(d3 > d2, 'third attempt waits longer than the second');
  assert.ok(scheduler.backoffMs(10, cfg, () => 1) <= 8_000, 'never exceeds maxBackoffMs');
  assert.ok(scheduler.backoffMs(3, cfg, () => 0) >= 1_000, 'jitter never collapses the delay');
});

test('a tick evaluates rules, creates a proposal and records itself', async () => {
  const before = readDB();
  const ticketsBefore = (before.tickets || []).length;

  const result = await scheduler.runCycle({ force: true, actor: 'test' });
  assert.equal(result.status, 'ran', JSON.stringify(result));
  assert.equal(result.proposalsCreated, 1, JSON.stringify(result.outcomes));

  const db = readDB();
  const run = db.workflowRuns[0];
  assert.equal(run.trigger, 'scheduler');
  assert.equal(run.proposalsCreated, 1);
  assert.equal(run.tenantId, null, 'a platform tick is not attributed to one tenant');
  assert.equal(db.workflowScheduler.lastSuccessAt, run.at);
  assert.ok(Date.parse(db.workflowScheduler.nextDueAt) > Date.now());

  // Proposal-only: nothing was executed and no ticket materialised.
  const proposal = db.aiProposals.find((p) => p.id === result.proposals[0]);
  assert.equal(proposal.status, 'pending');
  assert.equal(proposal.workflowRuleId, ruleId);
  assert.equal(proposal.execution, null);
  assert.equal((db.tickets || []).length, ticketsBefore, 'the scheduler never executes an action');

  const status = await call(tokens.manager, 'GET', '/workflows/scheduler');
  assert.equal(status.status, 200);
  assert.equal(status.body.state.lastSuccessAt, db.workflowScheduler.lastSuccessAt);
  assert.equal(status.body.runs[0].trigger, 'scheduler');
});

test('a second tick inside the window does not duplicate the proposal', async () => {
  const result = await scheduler.runCycle({ force: true, actor: 'test' });
  assert.equal(result.status, 'ran');
  assert.equal(result.proposalsCreated, 0);
  const outcome = result.outcomes.find((o) => o.ruleId === ruleId);
  assert.equal(outcome.skipped, 'already_proposed');
  assert.ok(outcome.existingProposalId);
});

test('the scheduler honours nextDueAt unless forced', async () => {
  const skipped = await scheduler.runCycle({ actor: 'test' });
  assert.equal(skipped.status, 'skipped');
  assert.equal(skipped.reason, 'not_due');
  assert.ok(Date.parse(skipped.nextDueAt) > Date.now());
});

test('a held lease blocks a concurrent tick across processes', async () => {
  const claim = scheduler.claimLease('worker-b', Date.now(), 60_000);
  assert.equal(claim.claimed, true);
  try {
    const blocked = await scheduler.runCycle({ force: true, actor: 'worker-a' });
    assert.equal(blocked.status, 'skipped');
    assert.equal(blocked.reason, 'locked');
    assert.equal(blocked.leaseOwner, 'worker-b');
  } finally {
    scheduler.releaseLease('worker-b');
  }
  const after = await scheduler.runCycle({ force: true, actor: 'test' });
  assert.equal(after.status, 'ran', 'the cycle works again once the lease is released');
});

test('kill switch stops proposal creation and the tick says why', async () => {
  assert.equal((await call(tokens.admin, 'POST', '/ai/kill-switch', { enabled: true })).status, 200);
  try {
    const result = await scheduler.runCycle({ force: true, actor: 'test' });
    assert.equal(result.status, 'skipped');
    assert.equal(result.reason, 'ai_disabled');
    assert.equal(readDB().workflowScheduler.lastSkipped, 'ai_disabled');
    assert.equal(readDB().workflowScheduler.consecutiveFailures, 0, 'a skip is not a failure');
  } finally {
    assert.equal((await call(tokens.admin, 'POST', '/ai/kill-switch', { enabled: false })).status, 200);
  }
});

test('failures back off, are surfaced, and dead-letter after maxAttempts', async () => {
  const engine = require('./routes-v5');
  const original = engine.evaluateRules;
  const invalid = await call(tokens.admin, 'PUT', '/workflows/scheduler', { intervalMinutes: 0 });
  assert.equal(invalid.status, 400);
  assert.equal((await call(tokens.admin, 'PUT', '/workflows/scheduler', { maxAttempts: 1 })).status, 200);

  engine.evaluateRules = () => { throw new Error('engine exploded'); };
  try {
    const failed = await scheduler.runCycle({ force: true, actor: 'test' });
    assert.equal(failed.status, 'failed');
    assert.equal(failed.consecutiveFailures, 1);
    assert.equal(failed.deadLettered, true, 'maxAttempts=1 dead-letters immediately');
    assert.ok(failed.retryInMs >= 60_000, 'dead-letter pause is measured in minutes');

    const db = readDB();
    assert.match(db.workflowScheduler.lastError, /engine exploded/);
    assert.equal(db.workflowScheduler.deadLetters.length, 1);
  } finally {
    engine.evaluateRules = original;
  }

  const admin = await call(tokens.admin, 'GET', '/workflows/scheduler');
  assert.equal(admin.status, 200);
  assert.match(admin.body.state.lastError, /engine exploded/);
  assert.equal(admin.body.deadLetterCount, 1);
  assert.match(admin.body.deadLetters[0].error, /engine exploded/);

  // Managers see the health but not dead-letter payloads.
  const manager = await call(tokens.manager, 'GET', '/workflows/scheduler');
  assert.equal(manager.body.deadLetters.length, 0);
  assert.equal(manager.body.deadLetterCount, 1);

  assert.equal((await call(tokens.support, 'GET', '/workflows/scheduler')).status, 403);
  assert.equal((await call(tokens.admin, 'PUT', '/workflows/scheduler', { maxAttempts: 3 })).status, 200);
});

test('the manual tick endpoint is admin-only and re-runs immediately', async () => {
  assert.equal((await call(tokens.manager, 'POST', '/workflows/scheduler/tick')).status, 403);
  assert.equal((await call(tokens.support, 'POST', '/workflows/scheduler/tick')).status, 403);
  const res = await call(tokens.admin, 'POST', '/workflows/scheduler/tick');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.status, 'ran');
  assert.equal(res.body.rulesEvaluated >= 1, true);
});

test('configuration changes are validated and applied without a restart', async () => {
  const bad = await call(tokens.admin, 'PUT', '/workflows/scheduler', { baseBackoffMs: 5_000, maxBackoffMs: 1_000 });
  assert.equal(bad.status, 400, 'maxBackoffMs must not be below baseBackoffMs');
  assert.equal((await call(tokens.admin, 'PUT', '/workflows/scheduler', {})).status, 400);

  const off = await call(tokens.admin, 'PUT', '/workflows/scheduler', { enabled: false });
  assert.equal(off.status, 200);
  assert.equal(off.body.enabled, false);
  const skipped = await scheduler.runCycle({ actor: 'test' });
  assert.equal(skipped.reason, 'disabled_by_config');

  const on = await call(tokens.admin, 'PUT', '/workflows/scheduler', { enabled: true, intervalMinutes: 5 });
  assert.equal(on.body.enabled, true);
  assert.equal(on.body.intervalMinutes, 5);
  const stateAfter = readDB().workflowScheduler;
  assert.ok(Date.parse(stateAfter.nextDueAt) <= Date.now() + 1_000, 're-enabling schedules an immediate tick');

  // Lease left behind by a crashed worker is reclaimed once it expires.
  updateDB((db) => {
    db.workflowScheduler = { ...scheduler.schedulerState(db), lease: { owner: 'dead-worker', claimedAt: new Date(Date.now() - 120_000).toISOString(), expiresAt: new Date(Date.now() - 60_000).toISOString() } };
  });
  const reclaimed = await scheduler.runCycle({ force: true, actor: 'test' });
  assert.equal(reclaimed.status, 'ran', 'an expired lease does not wedge the scheduler');
});
