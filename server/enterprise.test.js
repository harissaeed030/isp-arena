/**
 * Enterprise expansion regression suite (KYC/PPPoE, CSV, billing extras, SLA,
 * assistant, analytics, HR, OLT metadata).
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-ent-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');
process.env.PPPOE_SECRET = 'enterprise-test-pppoe-secret';

const { buildSeed } = require('./seed');
const { writeDB, readDB } = require('./db');
const { decryptSecret } = require('./services/secrets');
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
    ['technician', 'tech@isparena.com', 'tech123'],
    ['customer', 'customer@isparena.com', 'customer123'],
    ['super', 'super@isparena.com', 'super123'],
  ]) {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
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

let customerId;
const PLAN_ID = () => readDB().plans[0].id;

test('fixture: a dedicated subscriber exists', async () => {
  const res = await call('POST', '/customers', 'admin', {
    name: 'Enterprise Fixture', email: 'ent.fixture@example.test', phone: '03007770011',
    city: 'Karachi', area: 'Clifton', address: 'Test', planId: PLAN_ID(), status: 'active',
  });
  assert.equal(res.status, 201);
  customerId = (await res.json()).id;
});

// ------------------------------------------------------------------ PPPoE
test('PPPoE credentials are encrypted at rest and never serialised', async () => {
  const res = await call('PUT', `/customers/${customerId}/pppoe`, 'admin', { username: 'ent.fixture', password: 'SuperSecret123' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.pppoeUsername, 'ent.fixture');
  assert.equal(body.passwordStored, true);
  assert.equal(body.pppoeSecretEnc, undefined);
  assert.doesNotMatch(JSON.stringify(body), /SuperSecret123/);

  const detail = await (await call('GET', `/customers/${customerId}`)).json();
  assert.equal(detail.customer.pppoeConfigured, true);
  assert.equal(detail.customer.pppoeSecretEnc, undefined);
  assert.doesNotMatch(JSON.stringify(detail), /SuperSecret123/);

  const stored = readDB().customers.find((c) => c.id === customerId);
  assert.match(stored.pppoeSecretEnc, /^v1:/);
  assert.equal(decryptSecret(stored.pppoeSecretEnc), 'SuperSecret123');
  assert.doesNotMatch(JSON.stringify(stored), /SuperSecret123/);

  const meta = await (await call('GET', `/customers/${customerId}/pppoe`)).json();
  assert.deepEqual(Object.keys(meta).sort(), ['configured', 'updatedAt', 'username']);

  const dupe = await call('PUT', `/customers/0000/pppoe`, 'admin', { username: 'ent.fixture', password: 'Another123' });
  assert.equal(dupe.status, 404);
  const other = await (await call('POST', '/customers', 'admin', {
    name: 'Second Fixture', email: 'second@example.test', phone: '03007770012', planId: PLAN_ID(),
  })).json();
  const clash = await call('PUT', `/customers/${other.id}/pppoe`, 'admin', { username: 'ent.fixture', password: 'Another123' });
  assert.equal(clash.status, 409);
});

test('PPPoE rejects weak input', async () => {
  assert.equal((await call('PUT', `/customers/${customerId}/pppoe`, 'admin', { username: 'x', password: 'longenough' })).status, 400);
  assert.equal((await call('PUT', `/customers/${customerId}/pppoe`, 'admin', { username: 'validname', password: '123' })).status, 400);
});

// -------------------------------------------------------------------- KYC
let kycId;
test('KYC documents are masked until verified and verification is manager-only', async () => {
  const created = await call('POST', `/customers/${customerId}/kyc`, 'support', { type: 'cnic', documentNumber: '42101-1234567-1' });
  assert.equal(created.status, 201);
  kycId = (await created.json()).id;

  const pending = await (await call('GET', `/customers/${customerId}/kyc`)).json();
  assert.equal(pending.kycStatus, 'pending');
  assert.match(pending.documents[0].documentNumber, /\*\*\*$/);
  assert.doesNotMatch(JSON.stringify(pending), /1234567/);

  const forbidden = await call('PUT', `/customers/${customerId}/kyc/${kycId}`, 'support', { status: 'verified' });
  assert.equal(forbidden.status, 403);

  const verified = await call('PUT', `/customers/${customerId}/kyc/${kycId}`, 'manager', { status: 'verified' });
  assert.equal(verified.status, 200);
  const after = await (await call('GET', `/customers/${customerId}/kyc`)).json();
  assert.equal(after.kycStatus, 'verified');
  assert.equal(after.documents[0].documentNumber, '42101-1234567-1');
});

// -------------------------------------------------------------------- CSV
test('customer export is CSV, scoped, and free of secrets', async () => {
  const res = await call('GET', '/exports/customers.csv', 'manager');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/csv/);
  assert.match(res.headers.get('content-disposition'), /attachment/);
  const text = await res.text();
  assert.match(text, /^id,name,email,phone/);
  assert.match(text, new RegExp(customerId));
  assert.doesNotMatch(text, /v1:/);
});

test('CSV import validates rows, skips duplicates and stamps the tenant', async () => {
  const csv = [
    'name,phone,email,city,planid',
    `Imported One,03008880001,one@import.test,Karachi,${PLAN_ID()}`,
    'Imported Two,03008880002,,Lahore,',
    'Bad Email,03008880003,not-an-email,Karachi,',
    'Duplicate Phone,03008880001,dup@import.test,Karachi,',
  ].join('\n');
  const res = await call('POST', '/customers/import', 'manager', { csv });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.imported, 2);
  assert.equal(body.skipped.length, 2);
  const created = readDB().customers.filter((c) => ['03008880001', '03008880002'].includes(c.phone));
  assert.ok(created.every((c) => c.tenantId === 'tnt_default'));
  assert.ok(created.every((c) => c.kycStatus === 'unverified'));
});

// ---------------------------------------------------------------- billing
test('invoice generation applies customer discount and tax', async () => {
  const plans = await (await call('GET', '/plans')).json();
  const plan = plans[0];
  await call('PUT', '/settings', 'admin', { billing: { taxPercent: 10, lateFeePercent: 0, lateFeeFlat: 0, lateFeeGraceDays: 5 } });
  await call('PUT', `/customers/${customerId}`, 'admin', { discountPercent: 20 });

  const gen = await call('POST', '/invoices/generate', 'admin', { month: '2030-01' });
  assert.equal(gen.status, 200);
  const inv = readDB().invoices.find((i) => i.customerId === customerId && i.month === '2030-01');
  assert.ok(inv, 'invoice generated');
  assert.equal(inv.baseAmount, plan.price);
  assert.equal(inv.discountPercent, 20);
  assert.equal(inv.taxPercent, 10);
  assert.equal(inv.amount, Math.round(plan.price * 0.8 * 1.1 * 100) / 100);
});

test('late fees are bounded, idempotent and configurable', async () => {
  const csv = 'name,phone\nLate Fee Target,03008880009\n';
  const imported = await (await call('POST', '/customers/import', 'manager', { csv })).json();
  const target = imported.ids[0];
  const inv = await (await call('POST', '/invoices', 'admin', {
    customerId: target, amount: 1000, month: '2020-01', dueDate: '2020-01-10', status: 'pending',
  })).json();

  await call('PUT', '/settings', 'admin', { billing: { taxPercent: 0, lateFeePercent: 5, lateFeeFlat: 10, lateFeeGraceDays: 0 } });
  const first = await (await call('POST', '/invoices/apply-late-fees', 'admin')).json();
  assert.ok(first.applied >= 1);
  const after = readDB().invoices.find((i) => i.id === inv.id);
  assert.equal(after.amount, 1060);
  assert.equal(after.lateFee, 60);
  assert.ok(after.lateFeeAppliedAt);

  const second = await (await call('POST', '/invoices/apply-late-fees', 'admin')).json();
  assert.equal(second.applied, 0, 'no fee is applied twice');
  assert.equal(readDB().invoices.find((i) => i.id === inv.id).amount, 1060);
});

test('cashbook reconciles opening, collections, expenses and closing', async () => {
  const day = new Date().toISOString().slice(0, 10);
  const inv = readDB().invoices.find((i) => i.customerId === customerId && i.status !== 'paid');
  if (inv) await call('POST', '/payments', 'admin', { invoiceId: inv.id, amount: 50, method: 'Cash' });
  const book = await (await call('GET', `/cashbook?date=${day}`, 'manager')).json();
  assert.equal(book.date, day);
  assert.equal(book.closing, Math.round((book.opening + book.collections - book.expenses) * 100) / 100);
  assert.ok(book.collections >= 50);
  assert.ok(book.byMethod.Cash >= 50);
});

test('financial and branch exports are CSV', async () => {
  const fin = await call('GET', '/exports/financial.csv', 'manager');
  assert.equal(fin.status, 200);
  assert.match(await fin.text(), /month,billed,collected,outstanding,expenses,net/);
  const branches = await call('GET', '/exports/branches.csv', 'manager');
  assert.equal(branches.status, 200);
  assert.match(await branches.text(), /id,name,city,customers,active,mrr,outstanding/);
  assert.equal((await call('GET', '/exports/financial.csv', 'support')).status, 403);
});

// -------------------------------------------------------------------- SLA
test('tickets carry an SLA deadline and managers can escalate', async () => {
  const created = await call('POST', '/tickets', 'support', {
    customerId, subject: 'SLA fixture', description: 'No internet', priority: 'high', category: 'Outage',
  });
  assert.equal(created.status, 201);
  const ticket = await created.json();
  assert.ok(ticket.slaDueAt);
  const hours = (Date.parse(ticket.slaDueAt) - Date.now()) / 3600_000;
  assert.ok(hours > 3.5 && hours <= 4, `expected ~4h, got ${hours}`);

  const supportEscalate = await call('POST', `/tickets/${ticket.id}/escalate`, 'support');
  assert.equal(supportEscalate.status, 403);

  const escalated = await call('POST', `/tickets/${ticket.id}/escalate`, 'manager');
  assert.equal(escalated.status, 200);
  const body = await escalated.json();
  assert.equal(body.priority, 'urgent');
  assert.equal(body.escalationCount, 1);
});

// -------------------------------------------------------------- assistant
test('assistant is read-only and answers from tenant data', async () => {
  const snapshot = () => {
    const db = readDB();
    return crypto.createHash('sha256').update(JSON.stringify({
      customers: db.customers, invoices: db.invoices, payments: db.payments,
      settings: db.settings, users: db.users, tickets: db.tickets,
    })).digest('hex');
  };
  const before = snapshot();
  const insights = await (await call('GET', '/assistant/insights', 'admin')).json();
  assert.equal(insights.readOnly, true);
  assert.ok(insights.revenue.trend.length === 6);
  assert.ok(Array.isArray(insights.churnRisks));
  assert.ok(Array.isArray(insights.billingAnomalies));

  const ask = await (await call('POST', '/assistant/ask', 'admin', { question: 'How is revenue this month?' })).json();
  assert.equal(ask.topic, 'revenue');
  assert.match(ask.answer, /billed/i);
  assert.equal(ask.readOnly, true);

  const after = snapshot();
  assert.equal(after, before, 'assistant never mutates business data (only the audit trail records the request)');
  assert.equal((await call('POST', '/assistant/ask', 'support', { question: 'revenue?' })).status, 403);
});

// -------------------------------------------------------------- analytics
test('enterprise analytics reports MRR, branches and SLA', async () => {
  const a = await (await call('GET', '/analytics/enterprise', 'manager')).json();
  assert.ok(a.revenue.mrr > 0);
  assert.ok(a.subscribers.active > 0);
  assert.ok(Array.isArray(a.branches) && a.branches.length > 0);
  assert.ok(a.branches.every((b) => typeof b.mrr === 'number' && typeof b.slaBreaches === 'number'));
  assert.ok(a.plans.length > 0);
  assert.ok(a.tickets.open >= 1);
  assert.ok(a.subscribers.bandwidthMbps > 0);
});

// -------------------------------------------------------------------- HR
test('attendance and leave workflows enforce staff-only access', async () => {
  const day = new Date().toISOString().slice(0, 10);
  assert.equal((await call('POST', '/staff/attendance', 'customer', { date: day, checkIn: '09:00' })).status, 403);

  const marked = await call('POST', '/staff/attendance', 'support', { date: day, checkIn: '09:05', checkOut: '18:00' });
  assert.equal(marked.status, 201);
  const record = await marked.json();
  assert.equal(record.userId, 'usr_support');

  const own = await (await call('GET', `/staff/attendance?month=${day.slice(0, 7)}`, 'support')).json();
  assert.ok(own.rows.every((r) => r.userId === 'usr_support'));
  const all = await (await call('GET', `/staff/attendance?month=${day.slice(0, 7)}`, 'manager')).json();
  assert.ok(all.rows.length >= 1);

  const leave = await call('POST', '/leaves', 'support', { from: day, to: day, type: 'sick', reason: 'flu' });
  assert.equal(leave.status, 201);
  const leaveId = (await leave.json()).id;
  assert.equal((await call('PUT', `/leaves/${leaveId}`, 'support', { status: 'approved' })).status, 403);
  const approved = await (await call('PUT', `/leaves/${leaveId}`, 'manager', { status: 'approved' })).json();
  assert.equal(approved.status, 'approved');

  const payroll = await (await call('GET', `/staff/payroll/preview?month=${day.slice(0, 7)}`, 'manager')).json();
  assert.ok(Array.isArray(payroll.rows));
  assert.equal(payroll.configured, false, 'no salaries configured in the seed');
  assert.ok(payroll.rows.every((r) => r.status === 'missing_salary'));
});

// ------------------------------------------------------------- OLT/ONU
test('OLT and ONU inventory is metadata-only and honest about being offline', async () => {
  const created = await call('POST', '/olts', 'admin', {
    name: 'HQ OLT', vendor: 'huawei', host: '10.0.0.2', ponPorts: 8, location: 'HQ',
  });
  assert.equal(created.status, 201);
  const olt = await created.json();
  assert.equal(olt.live, false);

  const onu = await call('POST', '/onus', 'technician', {
    oltId: olt.id, serial: 'HWTC12345678', ponPort: '0/1/0', customerId,
  });
  assert.equal(onu.status, 201);
  const onuBody = await onu.json();
  assert.equal(onuBody.optical, null);
  assert.equal(onuBody.live, false);

  const dupe = await call('POST', '/onus', 'admin', { oltId: olt.id, serial: 'HWTC12345678' });
  assert.equal(dupe.status, 409);

  const badStatus = await call('PUT', `/onus/${onuBody.id}`, 'admin', { status: 'hacked' });
  assert.equal(badStatus.status, 400);

  const caps = await (await call('GET', '/integrations/olt', 'manager')).json();
  assert.equal(caps.configured, false);
  assert.equal(caps.live, false);
  assert.equal(caps.adapters.huawei.implemented, false);
  assert.match(caps.note, /physical hardware|reachable OLT/i);

  const list = await (await call('GET', '/olts', 'technician')).json();
  assert.ok(list.some((o) => o.id === olt.id));
});

test('history aggregates invoices, payments and tickets for one subscriber', async () => {
  const history = await (await call('GET', `/customers/${customerId}/history`, 'manager')).json();
  assert.equal(history.customer.id, customerId);
  assert.ok(history.invoices.length >= 1);
  assert.ok(history.tickets.length >= 1);
  assert.ok(typeof history.totals.outstanding === 'number');
  assert.equal(history.customer.pppoeSecretEnc, undefined);
  const portal = await (await call('GET', '/portal/me', 'customer')).json();
  assert.equal((await call('GET', `/customers/${portal.customer.id}/history`, 'customer')).status, 200);
  assert.equal((await call('GET', `/customers/${customerId}/history`, 'customer')).status, 404);
});
