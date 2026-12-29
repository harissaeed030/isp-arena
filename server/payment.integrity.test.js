const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-pay-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');

const { buildSeed } = require('./seed');
const { writeDB } = require('./db');
const { createApp } = require('./app');

writeDB(buildSeed());
let server, base, token;

test.before(async () => {
  const app = createApp();
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@isparena.com', password: 'admin123' }),
  });
  token = (await res.json()).token;
});
test.after(() => server.close());

const call = (method, url, body) => fetch(`${base}/api${url}`, {
  method,
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

let invoiceId;
test('fixture: create a customer and a 1000 invoice', async () => {
  const planRes = await call('GET', '/plans');
  const plan = (await planRes.json()).items?.[0] || (await call('GET', '/plans').then((r) => r.json()))[0];
  const cust = await call('POST', '/customers', {
    name: 'Payment Fixture', phone: '03009998881', email: 'pay.fixture@example.test',
    planId: plan.id, status: 'active', address: 'Test', area: 'Test',
  });
  assert.equal(cust.status, 201);
  const customer = await cust.json();
  const inv = await call('POST', '/invoices', { customerId: customer.id, amount: 1000, month: '2026-12' });
  assert.equal(inv.status, 201);
  invoiceId = (await inv.json()).id;
  assert.ok(invoiceId);
});

test('overpayment is rejected on POST /payments', async () => {
  const res = await call('POST', '/payments', { invoiceId, amount: 1500 });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /exceeds the outstanding balance/);
});

test('malformed idempotency keys are rejected', async () => {
  const res = await call('POST', '/payments', { invoiceId, amount: 10, idempotencyKey: 'short' });
  assert.equal(res.status, 400);
  assert.match((await res.json()).error, /idempotencyKey/);
});

test('the same idempotency key cannot create a duplicate payment', async () => {
  const key = 'pay_key_AAA111';
  const first = await call('POST', '/payments', { invoiceId, amount: 400, idempotencyKey: key });
  assert.equal(first.status, 201);
  const firstBody = await first.json();
  const replay = await call('POST', '/payments', { invoiceId, amount: 400, idempotencyKey: key });
  assert.equal(replay.status, 200);
  const replayBody = await replay.json();
  assert.equal(replayBody.replayed, true);
  assert.equal(replayBody.id, firstBody.id);

  const detail = await (await call('GET', `/invoices/${invoiceId}`)).json();
  assert.equal(detail.invoice.paidAmount, 400, 'balance charged exactly once');
  assert.equal(detail.payments.filter((p) => p.idempotencyKey === key).length, 1, 'one payment row');
});

test('a second partial payment settles, then further payments are refused', async () => {
  const second = await call('POST', '/payments', { invoiceId, amount: 600 });
  assert.equal(second.status, 201);
  const inv = (await (await call('GET', `/invoices/${invoiceId}`)).json()).invoice;
  assert.equal(inv.paidAmount, 1000);
  assert.equal(inv.status, 'paid');

  const again = await call('POST', '/payments', { invoiceId, amount: 1 });
  assert.equal(again.status, 409);
});

test('PUT /invoices/:id/pay is idempotent and cannot overpay', async () => {
  const plan = (await (await call('GET', '/plans')).json())[0];
  const cust = await (await call('POST', '/customers', {
    name: 'Invoice Pay Fixture', phone: '03009998882', email: 'pay.fixture2@example.test',
    planId: plan.id, status: 'active', address: 'Test', area: 'Test',
  })).json();
  const inv = await (await call('POST', '/invoices', { customerId: cust.id, amount: 500, month: '2026-12' })).json();

  const over = await call('PUT', `/invoices/${inv.id}/pay`, { amount: 700 });
  assert.equal(over.status, 400);

  const key = 'invoice_key_BBB222';
  const first = await call('PUT', `/invoices/${inv.id}/pay`, { amount: 200, idempotencyKey: key });
  assert.equal(first.status, 200);
  const replay = await call('PUT', `/invoices/${inv.id}/pay`, { amount: 200, idempotencyKey: key });
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).replayed, true);

  const after = (await (await call('GET', `/invoices/${inv.id}`)).json()).invoice;
  assert.equal(after.paidAmount, 200);
});
