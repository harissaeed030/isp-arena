/**
 * Workflow rules turn a burst of real events into an approval-gated proposal.
 * They can never execute anything themselves: no ticket, no billing change, no
 * network change, no auto-approval.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-v5w-'));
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
const makeRule = (over = {}) => call('POST', '/workflows/rules', 'admin', {
  name: 'Burst of writes', eventType: 'api.write', count: 2, windowMinutes: 10, ...over,
});
let customerSeq = 0;
const writeCustomers = async (n) => {
  for (let i = 0; i < n; i += 1) {
    customerSeq += 1;
    const res = await call('POST', '/customers', 'admin', {
      name: `Workflow Fixture ${customerSeq}`, email: `wf.${customerSeq}@example.test`,
      phone: '03005550001', status: 'active', planId: readDB().plans[0].id,
    });
    assert.equal(res.status, 201);
  }
};

test('rules are validated and CRUD works', async () => {
  for (const bad of [
    { name: 'x' }, { eventType: 'nope' }, { count: 0 }, { windowMinutes: 5000 },
    { proposalAction: 'delete_everything' }, { actionIncludes: 'x'.repeat(61) },
  ]) {
    const res = await makeRule(bad);
    assert.equal(res.status, 400, JSON.stringify(bad));
  }

  const created = await makeRule();
  assert.equal(created.status, 201);
  const rule = await created.json();
  assert.equal(rule.enabled, true);
  assert.equal(rule.count, 2);
  assert.equal(rule.proposalAction, 'open_review_ticket');
  assert.equal(rule.createdBy.role, 'admin');

  const list = await (await call('GET', '/workflows/rules', 'manager')).json();
  assert.ok(list.rules.some((r) => r.id === rule.id));
  assert.ok(list.eventTypes.includes('api.write'));
  assert.ok(list.proposalActions.includes('open_review_ticket'));

  const disabled = await (await call('PUT', `/workflows/rules/${rule.id}`, 'admin', { enabled: false })).json();
  assert.equal(disabled.enabled, false);
  assert.equal((await call('DELETE', `/workflows/rules/${rule.id}`, 'admin')).status, 200);
  assert.ok(!readDB().workflowRules.some((r) => r.id === rule.id));
});

test('RBAC and tenant limits are enforced', async () => {
  assert.equal((await call('GET', '/workflows/rules', 'support')).status, 403);

  assert.equal((await call('POST', '/workflows/run', 'manager', { dryRun: true })).status, 403);

  await call('PUT', '/settings', 'admin', { workflows: { enabled: true, maxRulesPerTenant: 1, maxProposalsPerRun: 10 } });
  assert.equal((await makeRule({ name: 'First rule' })).status, 201);
  const second = await makeRule({ name: 'Second rule' });
  assert.equal(second.status, 409);
  assert.equal((await second.json()).code, 'RULE_LIMIT');
  await call('PUT', '/settings', 'admin', { workflows: { enabled: true, maxRulesPerTenant: 20, maxProposalsPerRun: 10 } });
  const rules = await (await call('GET', '/workflows/rules', 'admin')).json();
  for (const r of rules.rules) await call('DELETE', `/workflows/rules/${r.id}`, 'admin');
});

test('a dry run reports a match without creating anything', async () => {
  const rule = await (await makeRule({ name: 'Dry run rule', count: 2 })).json();
  await writeCustomers(2);
  const proposalsBefore = readDB().aiProposals.length;
  const ticketsBefore = readDB().tickets.length;
  const out = await (await call('POST', '/workflows/run', 'admin', { dryRun: true })).json();
  const outcome = out.outcomes.find((o) => o.ruleId === rule.id);
  assert.equal(out.dryRun, true);
  assert.equal(outcome.matched, true);
  assert.equal(outcome.observed >= 2, true);
  assert.equal(outcome.proposalId, null);
  assert.deepEqual(out.proposalsCreated, []);
  assert.equal(readDB().aiProposals.length, proposalsBefore);
  assert.equal(readDB().tickets.length, ticketsBefore);
});

test('a real run creates exactly one pending proposal and executes nothing', async () => {
  const proposalsBefore = readDB().aiProposals.length;
  const ticketsBefore = readDB().tickets.length;
  const runsBefore = readDB().aiRuns.length;
  const out = await (await call('POST', '/workflows/run', 'admin', {})).json();
  assert.equal(out.proposalsCreated.length, 1, 'one matching rule yields one proposal');
  assert.equal(readDB().tickets.length, ticketsBefore, 'no ticket without approval');
  assert.equal(readDB().aiRuns.length, runsBefore, 'workflow runs are not agent runs');

  const proposal = readDB().aiProposals.find((p) => p.id === out.proposalsCreated[0]);
  assert.equal(proposal.status, 'pending');
  assert.equal(proposal.source, 'workflow');
  assert.equal(proposal.proposedBy.role, 'system');
  assert.equal(proposal.executable, true);
  assert.equal(proposal.evidence.observed >= 2, true);
  assert.equal(readDB().aiProposals.length, proposalsBefore + 1);
});

test('the same window never proposes twice', async () => {
  const before = readDB().aiProposals.length;
  const out = await (await call('POST', '/workflows/run', 'admin', {})).json();
  assert.equal(out.proposalsCreated.length, 0);
  assert.ok(out.outcomes.some((o) => o.skipped === 'already_proposed'));
  assert.equal(readDB().aiProposals.length, before);
});

test('rules can only propose allowlisted actions; non-executable ones stay manual', async () => {
  await call('PUT', '/settings', 'admin', { workflows: { enabled: true, maxRulesPerTenant: 20, maxProposalsPerRun: 10 } });
  const rules = await (await call('GET', '/workflows/rules', 'admin')).json();
  for (const r of rules.rules) await call('DELETE', `/workflows/rules/${r.id}`, 'admin');

  const rule = await (await makeRule({ name: 'Manual review rule', proposalAction: 'review_billing_anomalies', count: 1 })).json();
  const out = await (await call('POST', '/workflows/run', 'admin', {})).json();
  assert.equal(out.proposalsCreated.length, 1);
  const proposal = readDB().aiProposals.find((p) => p.workflowRuleId === rule.id);
  assert.equal(proposal.executable, false);
  assert.match(proposal.executionNote, /human/i);

  // Even a direct approval cannot execute a non-executable action.
  const approved = await (await call('POST', `/ai/proposals/${proposal.id}/approve`, 'super', {})).json();
  assert.equal(approved.executed, false);
  assert.equal(approved.proposal.status, 'approved');
});

test('the run cap bounds how many proposals one evaluation can create', async () => {
  await call('PUT', '/settings', 'admin', { workflows: { enabled: true, maxRulesPerTenant: 20, maxProposalsPerRun: 1 } });
  const rules = await (await call('GET', '/workflows/rules', 'admin')).json();
  for (const r of rules.rules) await call('DELETE', `/workflows/rules/${r.id}`, 'admin');
  await makeRule({ name: 'Cap rule A', count: 1, windowMinutes: 5 });
  await makeRule({ name: 'Cap rule B', count: 1, windowMinutes: 5 });
  await writeCustomers(1);
  const out = await (await call('POST', '/workflows/run', 'admin', {})).json();
  assert.equal(out.proposalsCreated.length, 1);
  assert.ok(out.outcomes.some((o) => o.skipped === 'run_cap'));
  await call('PUT', '/settings', 'admin', { workflows: { enabled: true, maxRulesPerTenant: 20, maxProposalsPerRun: 10 } });
});

test('kill switch blocks real runs but not dry runs', async () => {
  await call('POST', '/ai/kill-switch', 'admin', { enabled: true });
  const blocked = await call('POST', '/workflows/run', 'admin', {});
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).code, 'AI_DISABLED');
  assert.equal((await call('POST', '/workflows/run', 'admin', { dryRun: true })).status, 200);
  await call('POST', '/ai/kill-switch', 'admin', { enabled: false });
});

test('workflow state is tenant-scoped', async () => {
  writeDB((() => {
    const db = readDB();
    db.workflowRules.unshift({
      id: 'wfr_foreign', tenantId: 'tnt_other', name: 'Foreign rule', eventType: 'api.write',
      count: 1, windowMinutes: 5, actionIncludes: null, proposalAction: 'open_review_ticket',
      proposalTitle: null, proposalSummary: null, enabled: true, createdBy: { userId: 'usr_other', name: 'Other', role: 'admin' },
      createdAt: new Date().toISOString(), lastRunAt: null,
    });
    return db;
  })());
  const asAdmin = await (await call('GET', '/workflows/rules', 'admin')).json();
  assert.ok(!asAdmin.rules.some((r) => r.id === 'wfr_foreign'));
  assert.equal((await call('PUT', '/workflows/rules/wfr_foreign', 'admin', { enabled: false })).status, 404);
  assert.equal((await call('DELETE', '/workflows/rules/wfr_foreign', 'admin')).status, 404);
  const asSuper = await (await call('GET', '/workflows/rules', 'super')).json();
  assert.ok(asSuper.rules.some((r) => r.id === 'wfr_foreign'));
});

test('runs are audited and proposals remain approval-gated end to end', async () => {
  const runs = await (await call('GET', '/workflows/runs', 'manager')).json();
  assert.ok(runs.total >= 1);
  assert.ok(runs.runs[0].by.role === 'admin');
  assert.equal(typeof runs.runs[0].proposalsCreated, 'number');

  const pending = readDB().aiProposals.find((p) => p.source === 'workflow' && p.status === 'pending' && p.executable);
  assert.ok(pending, 'a pending workflow proposal exists');
  const ticketsBefore = readDB().tickets.length;
  const approved = await (await call('POST', `/ai/proposals/${pending.id}/approve`, 'super', { reason: 'workflow follow-up' })).json();
  assert.equal(approved.executed, true);
  assert.equal(approved.proposal.status, 'executed');
  assert.equal(readDB().tickets.length, ticketsBefore + 1);
  const ticket = readDB().tickets.find((t) => t.id === approved.result.ticketId);
  assert.equal(ticket.tenantId, 'tnt_default');
  assert.equal(ticket.source, 'ai_proposal');
});
