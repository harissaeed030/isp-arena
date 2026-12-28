const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-suspender-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');

const { buildSeed } = require('../seed');
const { writeDB, readDB, updateDB } = require('../db');
const suspender = require('./suspender');

const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

function seedWithOverdue({ daysLate = 5, amount = 2500 } = {}) {
  const db = buildSeed();
  db.customers = db.customers.slice(0, 3).map((c, i) => ({ ...c, status: 'active' }));
  const customer = db.customers[0];
  db.subscriptions = [{
    id: 'sub_test', customerId: customer.id, planId: db.plans[0].id, status: 'active',
    startDate: daysAgo(120), nextDueDate: daysAgo(daysLate), price: amount,
  }];
  db.invoices = [{
    id: 'inv_test', customerId: customer.id, month: '2026-12', amount,
    paidAmount: 0, status: 'overdue', issueDate: daysAgo(daysLate + 10), dueDate: daysAgo(daysLate),
    method: 'cash',
  }];
  db.suspensionLog = [];
  db.notifications = [];
  db.payments = [];
  db.settings.automation = { enabled: false, graceDays: 3, disableRadius: false, disableMikrotik: false, notifyCustomer: true };
  writeDB(db);
  return customer;
}

test('disabled automation performs no suspension', async () => {
  const customer = seedWithOverdue();
  const summary = await suspender.run({ actor: 'test' });
  assert.equal(summary.suspended.length, 0);
  assert.equal(summary.skipped[0].reason, 'Automation is disabled (settings.automation.enabled = false).');
  assert.equal(readDB().customers.find((c) => c.id === customer.id).status, 'active');
  assert.equal(suspender.history().length, 0);
});

test('dry run reports defaulters without mutating state', async () => {
  const customer = seedWithOverdue({ daysLate: 9 });
  const summary = await suspender.run({ dryRun: true, actor: 'test' });
  assert.equal(summary.dryRun, true);
  assert.equal(summary.suspended.length, 1);
  assert.equal(summary.suspended[0].customerId, customer.id);
  assert.equal(summary.suspended[0].outstanding, 2500);
  assert.equal(summary.suspended[0].dryRun, true);
  const db = readDB();
  assert.equal(db.customers.find((c) => c.id === customer.id).status, 'active');
  assert.equal(db.suspensionLog.length, 0);
});

test('grace period suppresses suspension until it elapses', () => {
  seedWithOverdue({ daysLate: 2 });
  const db = readDB();
  assert.equal(suspender.findDefaulters(db, { graceDays: 3 }).length, 0);
  const candidates = suspender.findDefaulters(db, { graceDays: 0 });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].daysLate, 2);
});

test('paid invoices are never suspended', async () => {
  const customer = seedWithOverdue({ daysLate: 30 });
  updateDB((db) => {
    const inv = db.invoices[0];
    inv.paidAmount = inv.amount;
    inv.status = 'paid';
  });
  const summary = await suspender.run({ dryRun: true });
  assert.equal(summary.suspended.length, 0);
  assert.equal(readDB().customers.find((c) => c.id === customer.id).status, 'active');
});

test('enabled run suspends the customer, subscription and writes an audit entry', async () => {
  const customer = seedWithOverdue({ daysLate: 6 });
  updateDB((db) => {
    db.settings.automation.enabled = true;
    db.settings.automation.graceDays = 3;
  });
  const summary = await suspender.run({ actor: 'admin@isparena.com' });
  assert.equal(summary.suspended.length, 1);
  assert.equal(summary.suspended[0].customerId, customer.id);

  const db = readDB();
  assert.equal(db.customers.find((c) => c.id === customer.id).status, 'suspended');
  assert.equal(db.subscriptions.find((s) => s.customerId === customer.id).status, 'suspended');
  const entry = db.suspensionLog[0];
  assert.equal(entry.action, 'suspend');
  assert.equal(entry.reason, 'overdue');
  assert.equal(entry.actor, 'admin@isparena.com');
  assert.equal(entry.outstanding, 2500);
  assert.deepEqual(entry.invoices, ['inv_test']);
  assert.ok(db.notifications.some((n) => n.title.startsWith('Suspended')));
});

test('a second run does not double-suspend', async () => {
  seedWithOverdue({ daysLate: 6 });
  updateDB((db) => { db.settings.automation.enabled = true; db.settings.automation.graceDays = 0; });
  await suspender.run({});
  const second = await suspender.run({});
  assert.equal(second.suspended.length, 0);
  assert.ok(second.skipped.some((s) => s.reason === 'already suspended'));
});

test('reactivate restores service and logs who did it', async () => {
  const customer = seedWithOverdue({ daysLate: 6 });
  updateDB((db) => { db.settings.automation.enabled = true; db.settings.automation.graceDays = 0; });
  await suspender.run({});
  const result = await suspender.reactivate(customer.id, { actor: 'manager@isparena.com', reason: 'manual' });
  assert.equal(result.reactivated, true);
  const db = readDB();
  assert.equal(db.customers.find((c) => c.id === customer.id).status, 'active');
  assert.equal(db.subscriptions.find((s) => s.customerId === customer.id).status, 'active');
  assert.equal(db.suspensionLog[0].action, 'reactivate');
  assert.equal(db.suspensionLog[0].actor, 'manager@isparena.com');
});

test('reactivating an unknown customer fails loudly', async () => {
  await assert.rejects(() => suspender.reactivate('cus_missing', {}), /Customer not found/);
});

test('payment clears the balance and auto-reconnects the customer', async () => {
  const customer = seedWithOverdue({ daysLate: 6 });
  updateDB((db) => {
    db.settings.automation.enabled = true;
    db.settings.automation.graceDays = 0;
    const c = db.customers.find((x) => x.id === customer.id);
    c.status = 'suspended';
    c.suspensionSource = 'automation';
    db.invoices[0].paidAmount = 1000;
  });
  // still owes 1500 → no reactivation
  assert.equal(suspender.maybeReactivateAfterPayment(customer.id).reactivated, false);

  updateDB((db) => { db.invoices[0].paidAmount = db.invoices[0].amount; db.invoices[0].status = 'paid'; });
  const result = suspender.maybeReactivateAfterPayment(customer.id, 'billing@isparena.com');
  assert.equal(result.reactivated, true);
  await new Promise((r) => setTimeout(r, 50));
  const db = readDB();
  assert.equal(db.customers.find((c) => c.id === customer.id).status, 'active');
  assert.ok(db.suspensionLog.some((e) => e.action === 'reactivate' && e.actor === 'billing@isparena.com'));
});

test('a manual suspension is never lifted by a payment', async () => {
  const customer = seedWithOverdue();
  updateDB((db) => {
    const c = db.customers.find((x) => x.id === customer.id);
    c.status = 'suspended';
    c.suspensionSource = 'manual';
    db.invoices[0].paidAmount = db.invoices[0].amount;
    db.invoices[0].status = 'paid';
  });
  const result = suspender.maybeReactivateAfterPayment(customer.id, 'billing@isparena.com');
  assert.equal(result.reactivated, false);
  assert.match(result.reason, /manual suspension/);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(readDB().customers.find((c) => c.id === customer.id).status, 'suspended');

  // the automation cycle must not resurrect it either
  updateDB((db) => { db.settings.automation.enabled = true; db.settings.automation.graceDays = 0; });
  const run = await suspender.run({});
  assert.equal(run.reactivated.length, 0);
  assert.equal(readDB().customers.find((c) => c.id === customer.id).status, 'suspended');
});

test('suspension records its origin so support can tell manual from automated', async () => {
  const customer = seedWithOverdue({ daysLate: 6 });
  updateDB((db) => { db.settings.automation.enabled = true; db.settings.automation.graceDays = 0; });
  await suspender.run({});
  const db = readDB();
  const after = db.customers.find((c) => c.id === customer.id);
  assert.equal(after.suspensionSource, 'automation');
  await suspender.reactivate(customer.id, { actor: 'admin@isparena.com' });
  assert.equal(readDB().customers.find((c) => c.id === customer.id).suspensionSource, null);
});

test('maybeReactivateAfterPayment ignores healthy customers', () => {
  const customer = seedWithOverdue();
  updateDB((db) => {
    db.customers.find((c) => c.id === customer.id).status = 'active';
    db.invoices[0].paidAmount = db.invoices[0].amount;
    db.invoices[0].status = 'paid';
  });
  assert.equal(suspender.maybeReactivateAfterPayment(customer.id).reactivated, false);
});

test('history is newest-first and bounded', async () => {
  seedWithOverdue();
  updateDB((db) => {
    db.suspensionLog = Array.from({ length: 600 }, (_, i) => ({
      id: `sus_${i}`, customerId: 'cus_x', action: 'suspend', at: new Date(Date.now() - i * 1000).toISOString(),
    }));
  });
  const entries = suspender.history(5);
  assert.equal(entries.length, 5);
  assert.ok(new Date(entries[0].at) > new Date(entries[4].at));
});
