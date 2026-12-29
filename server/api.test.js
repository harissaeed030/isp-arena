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
  const put = await fetch(`${base}/api/settings`, { method: 'PUT', headers: auth, body: JSON.stringify({ tagline: 'Fast. Reliable. Connected.' }) });
  assert.equal(put.status, 200);

  // The audit middleware writes on the response's `finish` event, which can land
  // a moment after the client sees the response. Poll briefly instead of assuming
  // the write is already visible (this used to flake in CI).
  let data;
  let seen = false;
  for (let i = 0; i < 40 && !seen; i += 1) {
    const res = await fetch(`${base}/api/audit?limit=5`, { headers: auth });
    assert.equal(res.status, 200);
    data = await res.json();
    seen = data.items?.[0]?.action === 'Updated settings';
    if (!seen) await new Promise((r) => setTimeout(r, 25));
  }
  assert.ok(data.total > 0);
  assert.ok(seen, `expected the settings audit entry, got ${JSON.stringify(data.items?.[0])}`);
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
  // Resolve ownership from the API: the seeded portal user's customer id is not
  // guaranteed to be a particular index, so never hardcode an invoice id.
  const portalAuth = await tokenFor('customer@isparena.com', 'customer123');
  const portal = await (await fetch(`${base}/api/portal/me`, { headers: portalAuth })).json();
  const ownId = portal.customer.id;

  const adminAuth = await tokenFor('admin@isparena.com', 'admin123');
  const all = await (await fetch(`${base}/api/invoices?limit=100`, { headers: adminAuth })).json();
  const foreign = all.items.find((i) => i.customerId !== ownId);
  assert.ok(foreign, 'fixture has an invoice belonging to another customer');
  const res = await fetch(`${base}/api/invoices/${foreign.id}`, { headers: portalAuth });
  assert.equal(res.status, 404);

  const own = all.items.find((i) => i.customerId === ownId);
  if (own) {
    const ok = await fetch(`${base}/api/invoices/${own.id}`, { headers: portalAuth });
    assert.equal(ok.status, 200, 'the portal user can still read their own invoice');
  }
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

// ---------- enterprise: tenancy, permissions, security, IPAM, RADIUS, backups ----------

test('super admin receives full permissions and tenant info', async () => {
  const { body } = await login('super@isparena.com', 'super123');
  assert.equal(body.user.role, 'super_admin');
  assert.ok(body.user.permissions.length > 20);
  const me = await (await fetch(`${base}/api/auth/me`, { headers: { Authorization: `Bearer ${body.token}` } })).json();
  assert.equal(me.user.tenant.id, 'tnt_default');
  assert.ok(me.user.branch);
});

test('tenant isolation: a tenant user cannot see another tenant\'s customers', async () => {
  const superAuth = await tokenFor('super@isparena.com', 'super123');
  const slug = `qa-${Date.now().toString(36)}`;

  const tenantRes = await fetch(`${base}/api/tenants`, {
    method: 'POST', headers: superAuth, body: JSON.stringify({ name: 'QA Tenant', slug }),
  });
  assert.equal(tenantRes.status, 201);
  const tenant = await tenantRes.json();

  const email = `${slug}@isparena.com`;
  const userRes = await fetch(`${base}/api/users`, {
    method: 'POST', headers: superAuth,
    body: JSON.stringify({ name: 'QA Manager', email, password: 'qa123456', role: 'manager', tenantId: tenant.id }),
  });
  assert.equal(userRes.status, 201);

  const { body: loginBody } = await login(email, 'qa123456');
  const auth = { Authorization: `Bearer ${loginBody.token}`, 'Content-Type': 'application/json' };
  assert.equal(loginBody.user.tenantId, tenant.id);

  const customers = await (await fetch(`${base}/api/customers?limit=100`, { headers: auth })).json();
  assert.equal(customers.total, 0, 'tenant must not see the default tenant customers');

  const invoices = await (await fetch(`${base}/api/invoices?limit=100`, { headers: auth })).json();
  assert.equal(invoices.total, 0);

  // this tenant cannot create another tenant (no tenants.manage)
  const forbidden = await fetch(`${base}/api/tenants`, {
    method: 'POST', headers: auth, body: JSON.stringify({ name: 'Nope', slug: 'nope-x' }),
  });
  assert.equal(forbidden.status, 403);
});

test('granular permissions gate integration and security endpoints', async () => {
  const support = await tokenFor('support@isparena.com', 'support123');
  assert.equal((await fetch(`${base}/api/integrations`, { headers: support })).status, 403);
  assert.equal((await fetch(`${base}/api/backups`, { headers: support })).status, 403);
  assert.equal((await fetch(`${base}/api/security/status`, { headers: support })).status, 403);

  const tech = await tokenFor('tech@isparena.com', 'tech123');
  assert.equal((await fetch(`${base}/api/tenants`, { headers: tech })).status, 403);
  assert.equal((await fetch(`${base}/api/radius/users`, { headers: tech })).status, 403);
  // technician has ipam.view
  assert.equal((await fetch(`${base}/api/ipam/stats`, { headers: tech })).status, 200);
});

test('password reset flow issues a single-use token and revokes sessions', async () => {
  const started = await fetch(`${base}/api/auth/forgot-password`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'support@isparena.com' }),
  });
  assert.equal(started.status, 200);
  const { devToken } = await started.json();
  assert.ok(devToken, 'dev token expected when SMTP is not configured');

  // unknown email must not leak existence
  const unknown = await fetch(`${base}/api/auth/forgot-password`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'nobody@example.com' }),
  });
  assert.equal(unknown.status, 200);
  assert.equal((await unknown.json()).devToken, undefined);

  const reset = await fetch(`${base}/api/auth/reset-password`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: devToken, newPassword: 'NewSupport123' }),
  });
  assert.equal(reset.status, 200);

  // old password no longer works, new one does
  assert.equal((await login('support@isparena.com', 'support123')).status, 401);
  assert.equal((await login('support@isparena.com', 'NewSupport123')).status, 200);

  // token is single use
  const reuse = await fetch(`${base}/api/auth/reset-password`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: devToken, newPassword: 'Again12345' }),
  });
  assert.equal(reuse.status, 400);

  // restore the demo password for other tests / demo logins
  await fetch(`${base}/api/auth/forgot-password`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'support@isparena.com' }) })
    .then((r) => r.json())
    .then((r) => fetch(`${base}/api/auth/reset-password`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: r.devToken, newPassword: 'support123' }),
    }));
  assert.equal((await login('support@isparena.com', 'support123')).status, 200);
});

test('logout-all bumps token version and invalidates existing tokens', async () => {
  const { body } = await login('tech2@isparena.com', 'tech123');
  const auth = { Authorization: `Bearer ${body.token}`, 'Content-Type': 'application/json' };
  assert.equal((await fetch(`${base}/api/auth/me`, { headers: auth })).status, 200);

  const revoked = await fetch(`${base}/api/auth/logout-all`, { method: 'POST', headers: auth });
  assert.equal(revoked.status, 200);

  assert.equal((await fetch(`${base}/api/auth/me`, { headers: auth })).status, 401);
  // fresh login works again
  assert.equal((await login('tech2@isparena.com', 'tech123')).status, 200);
});

test('migrations are idempotent', () => {
  const sqlite = require('./db/sqlite');
  const second = sqlite.migrate({ silent: true });
  assert.deepEqual(second, []);
  const status = sqlite.schemaStatus();
  assert.ok(status.tables.includes('tenants'));
  assert.ok(status.tables.includes('radcheck'));
  assert.ok(status.tables.includes('ip_allocations'));
});

test('IPAM: pool lifecycle, allocation conflicts, release and stats', async () => {
  const auth = await tokenFor('admin@isparena.com', 'admin123');
  const cidr = `10.${Math.floor(Math.random() * 200) + 20}.0.0/29`;
  const poolRes = await fetch(`${base}/api/ipam/pools`, {
    method: 'POST', headers: auth, body: JSON.stringify({ name: `QA Pool ${cidr}`, cidr }),
  });
  assert.equal(poolRes.status, 201);
  const pool = await poolRes.json();
  assert.equal(pool.capacity, 6);

  const first = await fetch(`${base}/api/ipam/pools/${pool.id}/allocate`, {
    method: 'POST', headers: auth, body: JSON.stringify({ customerId: 'cus_0002' }),
  });
  assert.equal(first.status, 201);
  const alloc = await first.json();
  assert.ok(alloc.ip.startsWith('10.'));

  // explicit duplicate must conflict
  const dup = await fetch(`${base}/api/ipam/pools/${pool.id}/allocate`, {
    method: 'POST', headers: auth, body: JSON.stringify({ requestedIp: alloc.ip }),
  });
  assert.equal(dup.status, 409);

  // second allocation for the same customer must conflict
  const sameCustomer = await fetch(`${base}/api/ipam/pools/${pool.id}/allocate`, {
    method: 'POST', headers: auth, body: JSON.stringify({ customerId: 'cus_0002' }),
  });
  assert.equal(sameCustomer.status, 409);

  // out-of-range request rejected
  const outside = await fetch(`${base}/api/ipam/pools/${pool.id}/allocate`, {
    method: 'POST', headers: auth, body: JSON.stringify({ requestedIp: '192.168.99.99' }),
  });
  assert.equal(outside.status, 400);

  // pool with active allocation cannot be deleted
  assert.equal((await fetch(`${base}/api/ipam/pools/${pool.id}`, { method: 'DELETE', headers: auth })).status, 400);

  assert.equal((await fetch(`${base}/api/ipam/allocations/${alloc.id}/release`, { method: 'POST', headers: auth })).status, 200);
  assert.equal((await fetch(`${base}/api/ipam/pools/${pool.id}`, { method: 'DELETE', headers: auth })).status, 200);

  const stats = await (await fetch(`${base}/api/ipam/stats`, { headers: auth })).json();
  assert.ok(stats.pools >= 1);
  assert.ok(stats.capacity > 0);
});

test('RADIUS provisioning writes FreeRADIUS-compatible attributes', async () => {
  const auth = await tokenFor('admin@isparena.com', 'admin123');
  const username = `qa.pppoe.${Date.now().toString(36)}`;

  const created = await fetch(`${base}/api/radius/users`, {
    method: 'POST', headers: auth,
    body: JSON.stringify({ username, password: 'Radius@123', profile: 'Home-20M', rateLimit: '20M/10M', staticIp: '10.20.0.77' }),
  });
  assert.equal(created.status, 201);

  const sqlite = require('./db/sqlite');
  const check = sqlite.getDB().prepare('SELECT value FROM radcheck WHERE username = ?').get(username);
  assert.equal(check.value, 'Radius@123');
  const replies = sqlite.getDB().prepare('SELECT attribute FROM radreply WHERE username = ?').all(username).map((r) => r.attribute);
  assert.ok(replies.includes('Mikrotik-Rate-Limit'));
  assert.ok(replies.includes('Framed-IP-Address'));

  const list = await (await fetch(`${base}/api/radius/users`, { headers: auth })).json();
  assert.ok(list.users.some((u) => u.username === username));
  assert.equal(list.users.find((u) => u.username === username).password_hash, undefined, 'hash must never be returned');

  const disabled = await fetch(`${base}/api/radius/users/${username}/toggle`, {
    method: 'POST', headers: auth, body: JSON.stringify({ enabled: false }),
  });
  assert.equal(disabled.status, 200);
  const reject = sqlite.getDB().prepare('SELECT value FROM radcheck WHERE username = ? AND attribute = ?').get(username, 'Auth-Type');
  assert.equal(reject.value, 'Reject');

  assert.equal((await fetch(`${base}/api/radius/users/${username}`, { method: 'DELETE', headers: auth })).status, 200);
  assert.equal(sqlite.getDB().prepare('SELECT COUNT(*) c FROM radcheck WHERE username = ?').get(username).c, 0);
});

test('backups: create, verify, integrity check', async () => {
  const auth = await tokenFor('admin@isparena.com', 'admin123');
  const created = await fetch(`${base}/api/backups`, { method: 'POST', headers: auth, body: JSON.stringify({ note: 'qa test backup' }) });
  assert.equal(created.status, 201);
  const backup = await created.json();
  assert.ok(backup.id);
  assert.ok(backup.size > 1000);

  const list = await (await fetch(`${base}/api/backups`, { headers: auth })).json();
  assert.ok(list.some((b) => b.id === backup.id));

  const verified = await (await fetch(`${base}/api/backups/${backup.id}/verify`, { method: 'POST', headers: auth })).json();
  assert.equal(verified.ok, true);
  assert.ok(verified.customers >= 40);

  const integrity = await (await fetch(`${base}/api/backups/integrity`, { headers: auth })).json();
  assert.equal(integrity.sqlite.integrity, 'ok');
  assert.equal(integrity.sqlite.foreignKeyViolations, 0);

  assert.equal((await fetch(`${base}/api/backups/${backup.id}`, { method: 'DELETE', headers: auth })).status, 200);
});

test('RouterOS protocol codec round-trips words and lengths', () => {
  const { encodeLength, decodeLength, encodeSentence, decodeWords } = require('./integrations/mikrotik');
  for (const len of [0, 1, 127, 128, 16383, 16384, 2097151, 2097152, 268435456]) {
    const enc = encodeLength(len);
    const dec = decodeLength(enc);
    assert.equal(dec.length, len, `length ${len} roundtrip`);
    assert.equal(dec.bytes, enc.length);
  }
  const words = ['/ppp/secret/add', '=name=qa.user', '=password=p@ss=word', '=service=pppoe'];
  const encoded = encodeSentence(words);
  const { words: decoded } = decodeWords(encoded);
  assert.deepEqual(decoded, [...words, null]);
});

test('MikroTik connection test fails honestly when the router is unreachable', async () => {
  const { testConnection } = require('./integrations/mikrotik');
  const result = await testConnection({ host: '127.0.0.1', port: 1, username: 'x', password: 'y', timeout: 800 });
  assert.equal(result.ok, false);
  assert.ok(['network', 'timeout'].includes(result.category), `unexpected category ${result.category}`);
  assert.ok(typeof result.error === 'string' && result.error.length > 0);
});

test('MikroTik integration requires configuration before use', async () => {
  const auth = await tokenFor('admin@isparena.com', 'admin123');
  const integrations = await (await fetch(`${base}/api/integrations`, { headers: auth })).json();
  assert.equal(typeof integrations.mikrotik.configured, 'boolean');
  // secrets never leave the server in clear text
  if (integrations.mikrotik.password) assert.match(integrations.mikrotik.password, /^•+$/);

  const testRes = await fetch(`${base}/api/integrations/mikrotik/test`, { method: 'POST', headers: auth });
  assert.ok([400, 502].includes(testRes.status));
});

test('platform stats expose tenants, branches and database status', async () => {
  const auth = await tokenFor('super@isparena.com', 'super123');
  const stats = await (await fetch(`${base}/api/platform/stats`, { headers: auth })).json();
  assert.ok(stats.totals.tenants >= 2, 'QA tenant from the isolation test should exist');
  assert.ok(stats.totals.branches >= 1);
  assert.equal(stats.database.available, true);
  assert.ok(stats.database.tables.includes('tenants'));
});
