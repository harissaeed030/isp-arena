const test = require('node:test');
const assert = require('node:assert');
const { createApp } = require('./app');

process.env.NODE_ENV = 'test';

let server;
let base;

test.before(async () => {
  const app = createApp();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => server.close());

async function login(email, password) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  return { status: res.status, body: await res.json() };
}

test('health endpoint responds', async () => {
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
});

test('rejects invalid credentials', async () => {
  const { status } = await login('admin@isparena.com', 'wrong-password');
  assert.equal(status, 401);
});

test('protects private routes without a token', async () => {
  const res = await fetch(`${base}/api/dashboard`);
  assert.equal(res.status, 401);
});

test('admin can read dashboard KPIs', async () => {
  const { body } = await login('admin@isparena.com', 'admin123');
  const res = await fetch(`${base}/api/dashboard`, { headers: { Authorization: `Bearer ${body.token}` } });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(data.kpis.totalCustomers > 0);
  assert.ok(Array.isArray(data.revenueTrend));
});

test('role-based access control blocks customers from reports', async () => {
  const { body } = await login('customer@isparena.com', 'customer123');
  const res = await fetch(`${base}/api/reports`, { headers: { Authorization: `Bearer ${body.token}` } });
  assert.equal(res.status, 403);
});

test('customer portal returns own profile and invoices', async () => {
  const { body } = await login('customer@isparena.com', 'customer123');
  const res = await fetch(`${base}/api/portal/me`, { headers: { Authorization: `Bearer ${body.token}` } });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(data.customer.id);
  assert.ok(Array.isArray(data.invoices));
});

test('support can create a customer but cannot delete one', async () => {
  const { body } = await login('support@isparena.com', 'support123');
  const auth = { Authorization: `Bearer ${body.token}`, 'Content-Type': 'application/json' };
  const created = await fetch(`${base}/api/customers`, {
    method: 'POST',
    headers: auth,
    body: JSON.stringify({ name: 'Test User', email: `test${Date.now()}@example.com`, phone: '03001234567' }),
  });
  assert.equal(created.status, 201);
  const customer = await created.json();

  const del = await fetch(`${base}/api/customers/${customer.id}`, { method: 'DELETE', headers: auth });
  assert.equal(del.status, 403);

  // cleanup with admin
  const admin = await login('admin@isparena.com', 'admin123');
  const adminDel = await fetch(`${base}/api/customers/${customer.id}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${admin.body.token}` },
  });
  assert.equal(adminDel.status, 200);
});

test('invoice payment flow updates status to paid', async () => {
  const { body } = await login('manager@isparena.com', 'manager123');
  const auth = { Authorization: `Bearer ${body.token}`, 'Content-Type': 'application/json' };
  const list = await fetch(`${base}/api/invoices?status=pending&limit=1`, { headers: auth });
  const invoices = await list.json();
  if (!invoices.items.length) return;
  const inv = invoices.items[0];
  const pay = await fetch(`${base}/api/invoices/${inv.id}/pay`, {
    method: 'PUT',
    headers: auth,
    body: JSON.stringify({ amount: inv.amount - (inv.paidAmount || 0), method: 'JazzCash' }),
  });
  assert.equal(pay.status, 200);
  const paid = await pay.json();
  assert.equal(paid.status, 'paid');
});
