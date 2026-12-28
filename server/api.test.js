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

// ---------- advanced modules ----------

async function tokenFor(email, password) {
  const { body } = await login(email, password);
  return { Authorization: `Bearer ${body.token}`, 'Content-Type': 'application/json' };
}

test('inventory stats, creation and assignment to a customer', async () => {
  const auth = await tokenFor('admin@isparena.com', 'admin123');
  const before = await (await fetch(`${base}/api/inventory/stats`, { headers: auth })).json();

  const created = await fetch(`${base}/api/inventory`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({ name: `Test Router ${Date.now()}`, category: 'Router', total: 5, cost: 4000 }),
  });
  assert.equal(created.status, 201);
  const item = await created.json();
  assert.equal(item.inStock, 5);

  const assigned = await fetch(`${base}/api/inventory/${item.id}/assign`, {
    method: 'POST', headers: auth, body: JSON.stringify({ customerId: 'cus_0001', quantity: 2 }),
  });
  assert.equal(assigned.status, 200);
  const after = await assigned.json();
  assert.equal(after.inStock, 3);
  assert.equal(after.assigned, 2);

  const statsAfter = await (await fetch(`${base}/api/inventory/stats`, { headers: auth })).json();
  assert.equal(statsAfter.skus, before.skus + 1);

  const del = await fetch(`${base}/api/inventory/${item.id}`, { method: 'DELETE', headers: auth });
  assert.equal(del.status, 200);
});

test('lead can be created and converted into a customer', async () => {
  const auth = await tokenFor('manager@isparena.com', 'manager123');
  const phone = `0300${Date.now().toString().slice(-7)}`;

  const created = await fetch(`${base}/api/leads`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({ name: 'Converted Lead', phone, city: 'Lahore', value: 2199 }),
  });
  assert.equal(created.status, 201);
  const lead = await created.json();

  const conv = await fetch(`${base}/api/leads/${lead.id}/convert`, { method: 'POST', headers: auth });
  assert.equal(conv.status, 201);
  const { customer, lead: updatedLead } = await conv.json();
  assert.equal(customer.name, 'Converted Lead');
  assert.equal(updatedLead.stage, 'won');

  const detail = await fetch(`${base}/api/customers/${customer.id}`, { headers: auth });
  assert.equal(detail.status, 200);

  // converting twice must fail
  const twice = await fetch(`${base}/api/leads/${lead.id}/convert`, { method: 'POST', headers: auth });
  assert.equal(twice.status, 400);

  // cleanup
  const admin = await tokenFor('admin@isparena.com', 'admin123');
  await fetch(`${base}/api/customers/${customer.id}`, { method: 'DELETE', headers: admin });
  await fetch(`${base}/api/leads/${lead.id}`, { method: 'DELETE', headers: admin });
});

test('expenses flow into the P&L report and clean up', async () => {
  const auth = await tokenFor('admin@isparena.com', 'admin123');
  const month = new Date().toISOString().slice(0, 7);
  const before = await (await fetch(`${base}/api/reports`, { headers: auth })).json();

  const created = await fetch(`${base}/api/expenses`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({ category: 'Other', description: 'CI test expense', amount: 5000 }),
  });
  assert.equal(created.status, 201);
  const expense = await created.json();

  const after = await (await fetch(`${base}/api/reports`, { headers: auth })).json();
  const beforeMonth = before.pnl.find((p) => p.month === month)?.expenses || 0;
  const afterMonth = after.pnl.find((p) => p.month === month)?.expenses || 0;
  assert.equal(afterMonth, beforeMonth + 5000);
  assert.ok(Array.isArray(after.pipeline));
  assert.ok(after.pipeline.length >= 4);

  await fetch(`${base}/api/expenses/${expense.id}`, { method: 'DELETE', headers: auth });
});

test('bulk customer actions are restricted to managers', async () => {
  const support = await tokenFor('support@isparena.com', 'support123');
  const denied = await fetch(`${base}/api/customers/bulk`, {
    method: 'POST', headers: support, body: JSON.stringify({ ids: ['cus_0001'], action: 'activate' }),
  });
  assert.equal(denied.status, 403);

  const manager = await tokenFor('manager@isparena.com', 'manager123');
  const allowed = await fetch(`${base}/api/customers/bulk`, {
    method: 'POST', headers: manager, body: JSON.stringify({ ids: ['cus_0001'], action: 'activate' }),
  });
  assert.equal(allowed.status, 200);
  const body = await allowed.json();
  assert.equal(body.affected, 1);
});

test('audit trail records mutations and is admin/manager only', async () => {
  const auth = await tokenFor('admin@isparena.com', 'admin123');
  await fetch(`${base}/api/settings`, { method: 'PUT', headers: auth, body: JSON.stringify({ tagline: 'Fast. Reliable. Connected.' }) });

  const res = await fetch(`${base}/api/audit?limit=5`, { headers: auth });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(data.total > 0);
  assert.equal(data.items[0].action, 'Updated settings');
  assert.equal(data.items[0].role, 'admin');

  const tech = await tokenFor('tech@isparena.com', 'tech123');
  const forbidden = await fetch(`${base}/api/audit`, { headers: tech });
  assert.equal(forbidden.status, 403);
});

test('global search returns grouped results', async () => {
  const auth = await tokenFor('admin@isparena.com', 'admin123');
  const res = await fetch(`${base}/api/search?q=ahmed`, { headers: auth });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(['customers', 'tickets', 'invoices', 'leads'].every((k) => Array.isArray(data[k])));
  assert.ok(data.customers.length + data.tickets.length + data.leads.length > 0);
});

test('invoice detail returns customer, plan and settings for printing', async () => {
  const auth = await tokenFor('admin@isparena.com', 'admin123');
  const list = await (await fetch(`${base}/api/invoices?limit=1`, { headers: auth })).json();
  const res = await fetch(`${base}/api/invoices/${list.items[0].id}`, { headers: auth });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.ok(data.invoice.id);
  assert.ok(data.customer.name);
  assert.ok(data.settings.companyName);
});

test('customers cannot read other customers invoices', async () => {
  const auth = await tokenFor('customer@isparena.com', 'customer123');
  const res = await fetch(`${base}/api/invoices/inv_0002_m0`, { headers: auth });
  assert.equal(res.status, 403);
});

test('profile update and change-password validation', async () => {
  const auth = await tokenFor('admin@isparena.com', 'admin123');
  const profile = await fetch(`${base}/api/auth/profile`, {
    method: 'PUT', headers: auth, body: JSON.stringify({ name: 'System Administrator' }),
  });
  assert.equal(profile.status, 200);

  const badPw = await fetch(`${base}/api/auth/change-password`, {
    method: 'POST', headers: auth, body: JSON.stringify({ currentPassword: 'nope', newPassword: 'abcdef' }),
  });
  assert.equal(badPw.status, 400);

  const shortPw = await fetch(`${base}/api/auth/change-password`, {
    method: 'POST', headers: auth, body: JSON.stringify({ currentPassword: 'admin123', newPassword: 'abc' }),
  });
  assert.equal(shortPw.status, 400);
});

test('rate limiter blocks excessive requests', async () => {
  const { rateLimit } = require('./middleware/security');
  const limiter = rateLimit({ windowMs: 60_000, max: 3, keyFn: () => 'unit-test-key', force: true });
  const run = () => new Promise((resolve) => {
    const res = {
      statusCode: 200,
      set() { return this; },
      status(code) { this.statusCode = code; return this; },
      json() { resolve(this.statusCode); return this; },
    };
    limiter({ ip: '127.0.0.1', body: {} }, res, () => resolve(200));
  });
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push(await run());
  assert.deepEqual(codes, [200, 200, 200, 429, 429]);
});
