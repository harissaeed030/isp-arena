/**
 * Security regression suite.
 *
 * Every test here maps to a vulnerability that was confirmed by hand against an
 * earlier build: tenant IDOR on ID-based endpoints, customer-role data leaks,
 * mass assignment, financial-record destruction, payment tampering, and JWT
 * algorithm confusion.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'security-test-secret-0123456789abcdef';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-security-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');

const { buildSeed } = require('./seed');
const { writeDB, readDB } = require('./db');
const { createApp } = require('./app');

const seed = buildSeed();
const tenantA = seed.tenants[0].id;
const tenantB = 'tnt_bravo';
seed.tenants.push({ id: tenantB, name: 'Bravo Networks', slug: 'bravo', plan: 'business', status: 'active', createdAt: new Date().toISOString() });
seed.users.push({
  id: 'usr_bravo_admin', name: 'Bravo Admin', email: 'bravo@example.com',
  password: bcrypt.hashSync('bravo12345', 10), role: 'admin', active: true,
  tenantId: tenantB, branchId: null, tokenVersion: 0,
});
const customerA = seed.customers.find((c) => (c.tenantId || tenantA) === tenantA);
// The demo portal user is linked to a random subscriber at seed time — resolve it,
// never assume it is the first customer.
const portalUser = seed.users.find((u) => u.email === 'customer@isparena.com');
const portalCustomer = seed.customers.find((c) => c.id === portalUser.customerId);
seed.customers.push({
  id: 'cus_bravo', name: 'Bravo Customer', email: 'bravo.customer@example.com', phone: '03001112223',
  city: 'Lahore', area: 'DHA', address: 'DHA Phase 5', status: 'active', joinDate: '2026-01-05',
  planId: seed.plans[0].id, balance: 0, notes: '', tenantId: tenantB, branchId: null,
});
seed.invoices.push({
  id: 'inv_bravo', customerId: 'cus_bravo', planId: seed.plans[0].id, month: '2026-06',
  issueDate: '2026-06-01', dueDate: '2026-06-10', amount: 2199, paidAmount: 0,
  status: 'pending', method: null, createdAt: '2026-06-01', tenantId: tenantB,
});
seed.tickets.push({
  id: 'tkt_bravo', customerId: 'cus_bravo', subject: 'Bravo secret ticket', category: 'Speed',
  priority: 'high', status: 'open', assignee: null, createdAt: '2026-06-01', updatedAt: '2026-06-01',
  description: 'tenant B only', messages: [], tenantId: tenantB,
});
seed.invoices.push({
  id: 'inv_portal', customerId: portalCustomer.id, planId: portalCustomer.planId, month: '2026-05',
  issueDate: '2026-05-01', dueDate: '2026-05-10', amount: 1999, paidAmount: 0,
  status: 'pending', method: null, createdAt: '2026-05-01', tenantId: portalCustomer.tenantId || tenantA,
});
seed.invoices.push({
  id: 'inv_customer_a', customerId: customerA.id, planId: seed.plans[0].id, month: '2026-06',
  issueDate: '2026-06-01', dueDate: '2026-06-10', amount: 2199, paidAmount: 0,
  status: 'pending', method: null, createdAt: '2026-06-01', tenantId: customerA.tenantId || tenantA,
});
writeDB(seed);

let server;
let base;
test.before(async () => {
  const app = createApp();
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

async function token(email, password) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200, `login failed for ${email}`);
  return (await res.json()).token;
}
const call = (method, url, tok, body) => fetch(`${base}/api${url}`, {
  method,
  headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
  body: body === undefined ? undefined : JSON.stringify(body),
});

// ---------- JWT ----------
test('rejects unsigned alg=none tokens', async () => {
  const payload = Buffer.from(JSON.stringify({ id: 'usr_admin', role: 'admin', tv: 0, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
  const forged = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${payload}.`;
  const res = await call('GET', '/auth/me', forged);
  assert.equal(res.status, 401);
});

test('rejects tokens signed with a different secret', async () => {
  const forged = jwt.sign({ id: 'usr_admin', role: 'admin', tv: 0 }, 'not-the-real-secret-at-all');
  assert.equal((await call('GET', '/auth/me', forged)).status, 401);
});

test('rejects expired tokens with a clear message', async () => {
  const expired = jwt.sign({ id: 'usr_admin', role: 'admin', tv: 0 }, process.env.JWT_SECRET, { expiresIn: -60 });
  const res = await call('GET', '/auth/me', expired);
  assert.equal(res.status, 401);
  assert.match((await res.json()).error, /expired/i);
});

test('an unauthenticated request never reaches a protected route', async () => {
  for (const url of ['/customers', '/invoices', '/tickets', '/security/status', '/automation/status']) {
    assert.equal((await call('GET', url)).status, 401, url);
  }
});

// ---------- tenant isolation on ID-based endpoints ----------
test('tenant B admin cannot read tenant A customer details', async () => {
  const tok = await token('bravo@example.com', 'bravo12345');
  const res = await call('GET', `/customers/${customerA.id}`, tok);
  assert.equal(res.status, 404);
  assert.equal((await res.json()).customer, undefined);
});

test('tenant B admin cannot modify or delete tenant A customers', async () => {
  const tok = await token('bravo@example.com', 'bravo12345');
  assert.equal((await call('PUT', `/customers/${customerA.id}`, tok, { name: 'Hijacked' })).status, 404);
  assert.equal((await call('DELETE', `/customers/${customerA.id}`, tok)).status, 404);
  const still = readDB().customers.find((c) => c.id === customerA.id);
  assert.notEqual(still.name, 'Hijacked');
});

test('tenant B admin cannot read, edit or pay tenant A invoices', async () => {
  const tok = await token('bravo@example.com', 'bravo12345');
  assert.equal((await call('GET', `/invoices/${customerA.id === 'x' ? '' : 'inv_customer_a'}`, tok)).status, 404);
  assert.equal((await call('PUT', '/invoices/inv_customer_a', tok, { amount: 1 })).status, 404);
  assert.equal((await call('PUT', '/invoices/inv_customer_a/pay', tok, { amount: 10 })).status, 404);
});

test('tenant B admin cannot create an invoice for a tenant A customer', async () => {
  const tok = await token('bravo@example.com', 'bravo12345');
  const res = await call('POST', '/invoices', tok, { customerId: customerA.id, amount: 100 });
  assert.equal(res.status, 404);
});

test('tenant B admin cannot read or mutate tenant A tickets', async () => {
  const tok = await token('bravo@example.com', 'bravo12345');
  const ticketA = readDB().tickets.find((t) => (t.tenantId || tenantA) === tenantA);
  assert.equal((await call('GET', `/tickets/${ticketA.id}`, tok)).status, 404);
  assert.equal((await call('PUT', `/tickets/${ticketA.id}`, tok, { status: 'closed' })).status, 404);
  assert.equal((await call('POST', `/tickets/${ticketA.id}/message`, tok, { text: 'intrusion' })).status, 404);
});

test('customer lists are tenant-scoped', async () => {
  const tok = await token('bravo@example.com', 'bravo12345');
  const list = await (await call('GET', '/customers?limit=100', tok)).json();
  assert.ok(list.items.every((c) => (c.tenantId || tenantA) === tenantB));
  assert.ok(list.items.some((c) => c.id === 'cus_bravo'));
});

test('records created by a tenant user are stamped with that tenant', async () => {
  const tok = await token('bravo@example.com', 'bravo12345');
  const created = await (await call('POST', '/customers', tok, {
    name: 'Bravo New', email: `bravo.new.${Date.now()}@example.com`, phone: '03005556667',
  })).json();
  assert.equal(created.tenantId, tenantB);
  const ticket = await (await call('POST', '/tickets', tok, {
    customerId: 'cus_bravo', subject: 'Bravo stamped ticket',
  })).json();
  assert.equal(ticket.tenantId, tenantB);

  // tenant A staff must not see either record
  const adminA = await token('admin@isparena.com', 'admin123');
  const list = await (await call('GET', '/customers?limit=100', adminA)).json();
  assert.ok(!list.items.some((c) => c.id === created.id));
});

// ---------- customer-role privilege boundaries ----------
test('a portal customer cannot read another customer by ID', async () => {
  const tok = await token('customer@isparena.com', 'customer123');
  assert.equal((await call('GET', `/customers/${portalCustomer.id}`, tok)).status, 200);
  const other = readDB().customers.find((c) => c.id !== portalCustomer.id);
  assert.equal((await call('GET', `/customers/${other.id}`, tok)).status, 404);
  const list = await (await call('GET', '/customers?limit=100', tok)).json();
  assert.ok(list.items.every((c) => c.id === portalCustomer.id));
});

test('a portal customer cannot read or edit other customers invoices', async () => {
  const tok = await token('customer@isparena.com', 'customer123');
  assert.equal((await call('GET', '/invoices/inv_portal', tok)).status, 200);
  assert.equal((await call('GET', '/invoices/inv_bravo', tok)).status, 404);
  assert.equal((await call('PUT', '/invoices/inv_customer_a/pay', tok, { amount: 1 })).status, 403);
  assert.equal((await call('PUT', '/invoices/inv_customer_a', tok, { amount: 1 })).status, 403);
});

test('a portal customer cannot open a ticket for someone else', async () => {
  const tok = await token('customer@isparena.com', 'customer123');
  const spoof = await call('POST', '/tickets', tok, { customerId: 'cus_bravo', subject: 'Spoof attempt' });
  assert.equal(spoof.status, 403);
  // A ticket without customerId must be created against the caller's own account.
  const implicit = await call('POST', '/tickets', tok, { subject: 'Implicit own ticket' });
  assert.equal(implicit.status, 201);
  assert.equal((await implicit.json()).customerId, portalCustomer.id);
});

test('a portal customer cannot change ticket fields', async () => {
  const tok = await token('customer@isparena.com', 'customer123');
  const myTicket = readDB().tickets.find((t) => t.customerId === portalCustomer.id);
  assert.equal((await call('PUT', `/tickets/${myTicket.id}`, tok, { status: 'closed' })).status, 403);
});

// ---------- mass assignment ----------
test('customer updates cannot rewrite tenant, id or balance', async () => {
  const tok = await token('admin@isparena.com', 'admin123');
  const before = readDB().customers.find((c) => c.id === customerA.id);
  const res = await call('PUT', `/customers/${customerA.id}`, tok, {
    name: 'Renamed Safely', tenantId: tenantB, id: 'cus_hacked', balance: 999999, suspensionSource: 'manual',
  });
  assert.equal(res.status, 200);
  const after = readDB().customers.find((c) => c.id === customerA.id);
  assert.equal(after.name, 'Renamed Safely');
  assert.equal(after.tenantId, before.tenantId);
  assert.equal(after.balance, before.balance);
  assert.equal(after.suspensionSource, before.suspensionSource);
});

test('customer updates reject unknown plans and invalid statuses', async () => {
  const tok = await token('admin@isparena.com', 'admin123');
  assert.equal((await call('PUT', `/customers/${customerA.id}`, tok, { planId: 'pln_nope' })).status, 400);
  assert.equal((await call('PUT', `/customers/${customerA.id}`, tok, { status: 'deleted' })).status, 400);
});

// ---------- financial integrity ----------
test('customers with invoices cannot be deleted', async () => {
  const tok = await token('admin@isparena.com', 'admin123');
  const res = await call('DELETE', `/customers/${customerA.id}`, tok);
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /churned/);
  assert.ok(readDB().customers.some((c) => c.id === customerA.id));
});

test('payment amounts cannot be zero, negative, or above the balance', async () => {
  const tok = await token('admin@isparena.com', 'admin123');
  for (const amount of [0, -50, 999999]) {
    const res = await call('PUT', '/invoices/inv_customer_a/pay', tok, { amount });
    assert.equal(res.status, 400, `amount ${amount}`);
  }
  const before = readDB().invoices.find((i) => i.id === 'inv_customer_a');
  assert.equal(before.paidAmount, 0);
});

test('partial payment keeps the invoice open and a second payment settles it', async () => {
  const tok = await token('admin@isparena.com', 'admin123');
  const first = await call('PUT', '/invoices/inv_customer_a/pay', tok, { amount: 500, method: 'Cash' });
  assert.equal(first.status, 200);
  assert.equal((await first.json()).status, 'pending');

  const second = await call('PUT', '/invoices/inv_customer_a/pay', tok, { amount: 1699 });
  assert.equal(second.status, 200);
  assert.equal((await second.json()).status, 'paid');

  assert.equal((await call('PUT', '/invoices/inv_customer_a/pay', tok, { amount: 1 })).status, 409);
});

test('bulk delete skips customers that hold financial history', async () => {
  const tok = await token('admin@isparena.com', 'admin123');
  const res = await call('POST', '/customers/bulk', tok, { ids: [customerA.id], action: 'delete' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.affected, 0);
  assert.equal(body.skipped, 1);
  assert.ok(readDB().customers.some((c) => c.id === customerA.id));
});

test('invoice writes reject invalid status and amounts', async () => {
  const tok = await token('admin@isparena.com', 'admin123');
  assert.equal((await call('PUT', '/invoices/inv_bravo', tok, { status: 'whatever' })).status, 404); // cross-tenant first
  const adminB = await token('bravo@example.com', 'bravo12345');
  assert.equal((await call('PUT', '/invoices/inv_bravo', adminB, { status: 'whatever' })).status, 400);
  assert.equal((await call('PUT', '/invoices/inv_bravo', adminB, { amount: -5 })).status, 400);
});

test('sensitive user fields are never returned by user endpoints', async () => {
  const tok = await token('admin@isparena.com', 'admin123');
  const users = await (await call('GET', '/users', tok)).json();
  const list = Array.isArray(users) ? users : users.items || [];
  assert.ok(list.length > 0);
  for (const u of list) {
    assert.equal(u.password, undefined);
    assert.equal(u.passwordHash, undefined);
  }
});
