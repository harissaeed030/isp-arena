/**
 * V5 approval queue: dual control, expiry, rejection and the single executable
 * action (an internal ticket). Nothing else may be executed by an approval.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-v5a-'));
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
    ['super', 'super@isparena.com', 'super123'],
    ['support', 'support@isparena.com', 'support123'],
  ]) {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
    });
    assert.equal(res.status, 200, email);
    tokens[role] = (await res.json()).token;
  }
  // Fixture: an active subscriber with a 30-day-overdue invoice and a duplicate
  // payment pair, which is what makes the revenue agent propose actions.
  const plan = readDB().plans[0];
  const customer = await (await fetch(`${base}/api/customers`, {
    method: 'POST', headers: { Authorization: `Bearer ${tokens.admin}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Approval Fixture', email: 'approval.fixture@example.test', phone: '03007770001', status: 'active', planId: plan.id }),
  })).json();
  const due = new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
  const invoice = await (await fetch(`${base}/api/invoices`, {
    method: 'POST', headers: { Authorization: `Bearer ${tokens.admin}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ customerId: customer.id, amount: 1000, dueDate: due }),
  })).json();
  for (let i = 0; i < 2; i += 1) {
    const res = await fetch(`${base}/api/payments`, {
      method: 'POST', headers: { Authorization: `Bearer ${tokens.admin}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ invoiceId: invoice.id, amount: 400, method: 'Cash' }),
    });
    assert.equal(res.status, 201);
  }
  global.fixture = { customerId: customer.id, invoiceId: invoice.id };
});
test.after(() => server.close());

const call = (method, url, role = 'admin', body) => fetch(`${base}/api${url}`, {
  method,
  headers: { Authorization: `Bearer ${tokens[role]}`, 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

let managerProposalIds = [];

test('a run persists approval-gated proposals and executes nothing', async () => {
  const ticketsBefore = readDB().tickets.length;
  const res = await call('POST', '/ai/agents/revenue-guardian/run', 'manager', { input: 'Monthly review' });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.governance.actionsExecuted, 0);
  assert.equal(out.proposedActions.length, 3);
  assert.ok(out.proposedActions.every((a) => a.id && a.requiresApproval === true && a.executed === false));
  assert.equal(out.proposedActions.filter((a) => a.executable).map((a) => a.type).join(), 'open_review_ticket');
  managerProposalIds = out.proposedActions.map((a) => a.id);
  assert.equal(readDB().tickets.length, ticketsBefore, 'proposals never create tickets by themselves');

  const list = await (await call('GET', '/ai/proposals?status=pending', 'manager')).json();
  assert.ok(list.total >= 3);
  assert.equal(list.governance.requireDualControl, true);
  assert.deepEqual(list.governance.executionAllowlist, ['open_review_ticket']);
  const mine = list.proposals.filter((p) => managerProposalIds.includes(p.id));
  assert.equal(mine.length, 3);
  assert.ok(mine.every((p) => p.proposedBy.role === 'manager' && p.status === 'pending' && p.expiresAt > p.createdAt));
});

test('proposal detail never leaks the agent prompt', async () => {
  const list = await (await call('GET', '/ai/proposals', 'manager')).json();
  const body = JSON.stringify(list);
  assert.ok(!body.includes('Monthly review'));
  assert.ok(!body.includes('inputHash'));
});

test('approval is admin-only and proposers cannot approve their own proposal', async () => {
  assert.equal((await call('POST', `/ai/proposals/${managerProposalIds[0]}/approve`, 'manager', {})).status, 403);

  const own = await (await call('POST', '/ai/agents/revenue-guardian/run', 'admin', { input: 'Self approval attempt' })).json();
  const ownId = own.proposedActions[0].id;
  const self = await call('POST', `/ai/proposals/${ownId}/approve`, 'admin', {});
  assert.equal(self.status, 403);
  assert.equal((await self.json()).code, 'DUAL_CONTROL');
});

test('a second admin executes only the allowlisted internal action', async () => {
  const ticketsBefore = readDB().tickets.length;
  const executable = readDB().aiProposals.find((p) => p.id === managerProposalIds[2]);
  assert.equal(executable.actionType, 'open_review_ticket');

  const res = await call('POST', `/ai/proposals/${executable.id}/approve`, 'super', { reason: 'Reviewed in morning huddle' });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.executed, true);
  assert.equal(out.proposal.status, 'executed');
  assert.equal(out.proposal.decision.by.role, 'super_admin');
  assert.ok(out.result.ticketId);

  const db = readDB();
  assert.equal(db.tickets.length, ticketsBefore + 1);
  const ticket = db.tickets.find((t) => t.id === out.result.ticketId);
  assert.equal(ticket.source, 'ai_proposal');
  assert.equal(ticket.proposalId, executable.id);
  assert.equal(ticket.tenantId, 'tnt_default');
  assert.equal(ticket.priority, 'low');

  const again = await call('POST', `/ai/proposals/${executable.id}/approve`, 'super', {});
  assert.equal(again.status, 409);
  assert.equal((await again.json()).code, 'ALREADY_DECIDED');

  const audit = await (await call('GET', '/audit?q=Approved AI action proposal', 'admin')).json();
  assert.ok(audit.items.some((a) => a.action === 'Approved AI action proposal' && (a.detail || '').includes(executable.id)));
});

test('non-executable proposals are recorded as approved but never executed', async () => {
  const review = readDB().aiProposals.find((p) => p.id === managerProposalIds[0]);
  assert.equal(review.actionType, 'review_billing_anomalies');
  const ticketsBefore = readDB().tickets.length;
  const out = await (await call('POST', `/ai/proposals/${review.id}/approve`, 'super', {})).json();
  assert.equal(out.executed, false);
  assert.equal(out.proposal.status, 'approved');
  assert.equal(out.proposal.executable, false);
  assert.match(out.proposal.executionNote, /human/i);
  assert.equal(readDB().tickets.length, ticketsBefore);
});

test('rejection is audited and blocks later approval', async () => {
  const churn = readDB().aiProposals.find((p) => p.id === managerProposalIds[1]);
  assert.equal(churn.actionType, 'contact_churn_risk_customers');
  const res = await call('POST', `/ai/proposals/${churn.id}/reject`, 'admin', { reason: 'Campaign already scheduled' });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.proposal.status, 'rejected');
  assert.equal(out.proposal.decision.reason, 'Campaign already scheduled');
  assert.equal((await call('POST', `/ai/proposals/${churn.id}/approve`, 'super', {})).status, 409);
  const audit = await (await call('GET', '/audit?q=Rejected AI action proposal', 'admin')).json();
  assert.ok(audit.items.some((a) => (a.detail || '').includes(churn.id)));
});

test('kill switch blocks approval but still allows rejection', async () => {
  const runOut = await (await call('POST', '/ai/agents/revenue-guardian/run', 'manager', { input: 'freeze test' })).json();
  const ids = runOut.proposedActions.map((a) => a.id);
  await call('POST', '/ai/kill-switch', 'admin', { enabled: true });
  const blocked = await call('POST', `/ai/proposals/${ids[0]}/approve`, 'super', {});
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).code, 'AI_DISABLED');
  assert.equal((await call('POST', `/ai/proposals/${ids[0]}/reject`, 'super', { reason: 'frozen' })).status, 200);
  await call('POST', '/ai/kill-switch', 'admin', { enabled: false });
});

test('expired proposals cannot be approved', async () => {
  const runOut = await (await call('POST', '/ai/agents/revenue-guardian/run', 'manager', { input: 'expiry test' })).json();
  const id = runOut.proposedActions[0].id;
  writeDB((() => {
    const db = readDB();
    db.aiProposals.find((p) => p.id === id).expiresAt = new Date(Date.now() - 1000).toISOString();
    return db;
  })());
  const list = await (await call('GET', '/ai/proposals?status=expired', 'manager')).json();
  assert.ok(list.proposals.some((p) => p.id === id));
  const res = await call('POST', `/ai/proposals/${id}/approve`, 'super', {});
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, 'PROPOSAL_EXPIRED');
});

test('proposals are tenant-scoped', async () => {
  writeDB((() => {
    const db = readDB();
    db.tenants.push({ id: 'tnt_other', name: 'Other ISP', slug: 'other', status: 'active', createdAt: new Date().toISOString() });
    db.aiProposals.unshift({
      id: 'aip_foreign', runId: 'air_foreign', tenantId: 'tnt_other', agentId: 'revenue-guardian',
      actionType: 'open_review_ticket', title: 'Open an internal review ticket', summary: 'foreign',
      executable: true, executionNote: 'x', status: 'pending',
      proposedBy: { userId: 'usr_other', name: 'Other Admin', role: 'admin' },
      createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      decision: null, execution: null,
    });
    return db;
  })());
  const asAdmin = await (await call('GET', '/ai/proposals', 'admin')).json();
  assert.ok(!asAdmin.proposals.some((p) => p.id === 'aip_foreign'));
  const asSuper = await (await call('GET', '/ai/proposals', 'super')).json();
  assert.ok(asSuper.proposals.some((p) => p.id === 'aip_foreign'));
  assert.equal((await call('POST', '/ai/proposals/aip_foreign/approve', 'admin', {})).status, 404);
  assert.equal((await call('POST', '/ai/proposals/aip_foreign/reject', 'admin', {})).status, 404);
});

test('status endpoint reports the queue honestly', async () => {
  const status = await (await call('GET', '/ai/status', 'manager')).json();
  assert.equal(typeof status.pendingProposals, 'number');
  assert.ok(status.pendingProposals >= 0);
  assert.equal(status.executedProposals >= 1, true);
  const platform = await (await call('GET', '/platform/status', 'admin')).json();
  assert.equal(typeof platform.data.collections.aiProposals, 'number');
});

test('concurrent approvals execute at most once', async () => {
  const runOut = await (await call('POST', '/ai/agents/revenue-guardian/run', 'manager', { input: 'race test' })).json();
  const target = runOut.proposedActions.find((a) => a.executable);
  const ticketsBefore = readDB().tickets.length;
  const responses = await Promise.all([
    call('POST', `/ai/proposals/${target.id}/approve`, 'super', {}),
    call('POST', `/ai/proposals/${target.id}/approve`, 'admin', {}),
  ]);
  const codes = responses.map((r) => r.status).sort();
  assert.deepEqual(codes, [200, 409], 'exactly one approval wins');
  assert.equal(readDB().tickets.length, ticketsBefore + 1, 'no duplicate ticket under a race');
  const winner = (await responses.find((r) => r.status === 200).json());
  assert.equal(winner.proposal.status, 'executed');
});
