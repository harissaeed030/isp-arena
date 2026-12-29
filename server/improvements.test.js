/**
 * Regression suite for the security & integrity fixes:
 *   - PUT allow-lists (plans/subscriptions/nodes/inventory/leads) keep record ids
 *   - plan deletion guardrail for service-bearing plans
 *   - customer-role list scoping and staff tenant scoping
 *   - cross-tenant guards on subscriptions, IPAM and branches
 *   - permission self-grant blocked; backup restore platform-owner only
 *   - invoice edits cannot contradict the payment ledger; idempotency conflicts
 *   - settings redaction; login input hardening; demo super-admin opt-in
 *
 * Everything runs against a disposable copy in the OS temp directory.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-fix-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');
process.env.PPPOE_SECRET = 'fix-test-pppoe-secret';

const { buildSeed } = require('./seed');
const { writeDB, readDB, updateDB } = require('./db');
const { migrateJSON } = require('./tenancy');
const { createApp } = require('./app');
writeDB(buildSeed());

let server;
let base;
const tokens = {};
// A dedicated tenant + admin for isolation checks, created in the same before
// hook that logs the roles in (Node runs multiple root before hooks per suite
// unreliably when one depends on state from another).
let tenantB;
let tokB;
test.before(async () => {
  const app = createApp();
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [role, email, password] of [
    ['admin', 'admin@isparena.com', 'admin123'],
    ['manager', 'manager@isparena.com', 'manager123'],
    ['support', 'support@isparena.com', 'support123'],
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

  const res = await call('POST', '/tenants', 'super', { name: 'Tenant B', slug: `b-${Date.now()}` });
  assert.equal(res.status, 201);
  tenantB = await res.json();
  const user = await (await call('POST', '/users', 'super', {
    name: 'B Admin', email: `b-admin-${Date.now()}@example.test`, password: 'bpass12345', role: 'admin', tenantId: tenantB.id,
  })).json();
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: user.email, password: 'bpass12345' }),
  });
  assert.equal(login.status, 200);
  tokB = (await login.json()).token;
});
test.after(() => server.close());

const call = (method, url, role = 'admin', body) => fetch(`${base}/api${url}`, {
  method,
  headers: { Authorization: `Bearer ${tokens[role]}`, 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

const callB = (method, url, body) => fetch(`${base}/api${url}`, {
  method,
  headers: { Authorization: `Bearer ${tokB}`, 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

// ---------------------------------------------------------------- plans
test('PUT /plans/:id keeps the record id and rejects mass assignment', async () => {
  const plan = readDB().plans[0];
  const res = await call('PUT', `/plans/${plan.id}`, 'admin', {
    price: 1234, subscribers: 999, tenantId: 'tnt_other', id: 'hacked', name: 'Renamed',
  });
  assert.equal(res.status, 200);
  const after = readDB().plans.find((p) => p.id === plan.id);
  assert.ok(after, 'plan is still findable by its original id');
  assert.equal(after.price, 1234);
  assert.equal(after.name, 'Renamed');
  assert.equal(after.subscribers, 0, 'subscriber counts cannot be rewritten');
  assert.equal(after.tenantId, undefined, 'tenant stamps cannot be rewritten');
  const bad = await call('PUT', `/plans/${plan.id}`, 'admin', { price: -5 });
  assert.equal(bad.status, 400);
});

test('a plan with active or suspended subscribers cannot be deleted', async () => {
  const busy = readDB().plans.find((p) => readDB().customers.some((c) => c.planId === p.id && ['active', 'suspended'].includes(c.status)));
  assert.ok(busy, 'seed has a service-bearing plan');
  const denied = await call('DELETE', `/plans/${busy.id}`, 'admin');
  assert.equal(denied.status, 409);
  assert.ok(readDB().plans.some((p) => p.id === busy.id), 'busy plan survives');

  const fresh = await (await call('POST', '/plans', 'admin', { name: 'Delete Me', price: 500 })).json();
  const ok = await call('DELETE', `/plans/${fresh.id}`, 'admin');
  assert.equal(ok.status, 200);
  assert.equal(readDB().plans.some((p) => p.id === fresh.id), false);
});

// -------------------------------------------------------- subscriptions
test('subscriptions are tenant-guarded and allow-listed', async () => {
  const sub = readDB().subscriptions[0];
  const cross = await callB('PUT', `/subscriptions/${sub.id}`);
  assert.equal(cross.status, 404, 'tenant B admin cannot touch tenant A subscriptions');

  const res = await call('PUT', `/subscriptions/${sub.id}`, 'support', {
    status: 'active', tenantId: 'tnt_other', branchId: 'brn_other', subscribers: 42, customerId: 'cus_0002',
  });
  assert.equal(res.status, 200);
  const after = readDB().subscriptions.find((s) => s.id === sub.id);
  assert.equal(after.status, 'active');
  assert.equal(after.tenantId, 'tnt_default', 'tenant stamp survives an update');
  assert.equal(after.customerId, sub.customerId, 'subscriptions cannot be repointed');
  assert.equal(after.subscribers, undefined);

  const foreignPost = await callB('POST', '/subscriptions', { customerId: sub.customerId, planId: readDB().plans[0].id });
  assert.equal(foreignPost.status, 404, 'tenant B admin cannot subscribe a tenant A customer');
  const badPlan = await call('POST', '/subscriptions', 'admin', { customerId: sub.customerId, planId: 'pln_missing' });
  assert.equal(badPlan.status, 400);
  const good = await call('POST', '/subscriptions', 'admin', { customerId: sub.customerId, planId: readDB().plans[1].id });
  assert.equal(good.status, 201);
  assert.equal((await good.json()).tenantId, 'tnt_default', 'new subscriptions are tenant-stamped');
});

// ------------------------------------------------- customer-role scoping
test('customer lists only ever return their own records', async () => {
  const portal = await (await call('GET', '/portal/me', 'customer')).json();
  const own = portal.customer.id;

  const tickets = await (await call('GET', '/tickets?limit=100', 'customer')).json();
  assert.ok(tickets.items.length > 0);
  assert.ok(tickets.items.every((t) => t.customerId === own));

  const invoices = await (await call('GET', '/invoices?limit=100', 'customer')).json();
  assert.ok(invoices.items.length > 0);
  assert.ok(invoices.items.every((i) => i.customerId === own));

  const subs = await (await call('GET', '/subscriptions?limit=100', 'customer')).json();
  assert.ok(subs.items.every((s) => s.customerId === own));

  const usage = await call('GET', '/usage', 'customer');
  assert.equal(usage.status, 403, 'usage list is staff-only');

  const notifications = await call('GET', '/notifications', 'customer');
  assert.equal(notifications.status, 403, 'ops notifications are staff-only');
  const del = await call('DELETE', '/notifications/ntf_0001', 'customer');
  assert.equal(del.status, 403);
});

// --------------------------------------------------- staff tenant scoping
test('dashboard, reports and search are tenant-scoped for staff', async () => {
  const created = await callB('POST', '/customers', { name: 'B Fixture', email: `b-fixture-${Date.now()}@example.test`, phone: '03001112233' });
  assert.equal(created.status, 201);

  const dash = await (await callB('GET', '/dashboard')).json();
  const expectedB = readDB().customers.filter((c) => (c.tenantId || 'tnt_default') === tenantB.id).length;
  assert.equal(dash.kpis.totalCustomers, expectedB);
  assert.ok(expectedB >= 1);

  const dashA = await (await call('GET', '/dashboard', 'admin')).json();
  const expectedA = readDB().customers.filter((c) => (c.tenantId || 'tnt_default') === 'tnt_default').length;
  assert.equal(dashA.kpis.totalCustomers, expectedA);

  const search = await (await callB('GET', '/search?q=ahmed')).json();
  assert.deepEqual(search.customers, [], 'tenant B admin cannot search tenant A customers');

  const filteredSuper = await (await call('GET', `/customers?tenantId=${tenantB.id}&limit=100`, 'super')).json();
  assert.ok(filteredSuper.items.length > 0);
  assert.ok(filteredSuper.items.every((c) => c.tenantId === tenantB.id), 'super-admin tenant filter is honored');

  const repA = await (await call('GET', '/reports', 'admin')).json();
  const tenantACustomers = readDB().customers.filter((c) => (c.tenantId || 'tnt_default') === 'tnt_default');
  assert.equal(repA.activeCount, tenantACustomers.filter((c) => c.status === 'active').length);
});

// ------------------------------------------------------------ permissions
test('granular permissions are a platform-owner power', async () => {
  const me = await (await call('GET', '/auth/me', 'admin')).json();
  const denied = await call('PUT', `/users/${me.user.id}`, 'admin', { permissions: ['*'] });
  assert.equal(denied.status, 403);
  const selfRole = await call('PUT', `/users/${me.user.id}`, 'admin', { role: 'manager' });
  assert.equal(selfRole.status, 403, 'staff cannot change their own role');
  const equalRoleCreate = await call('POST', '/users', 'admin', {
    name: 'Equal Role', email: `equal-${Date.now()}@example.test`, password: 'password1', role: 'admin',
  });
  assert.equal(equalRoleCreate.status, 403, 'staff cannot mint an equal-clearance admin');

  const tenants = await call('GET', '/tenants', 'admin');
  assert.equal(tenants.status, 403, 'no silent escalation after the refused grant');

  const created = await call('POST', '/users', 'admin', { name: 'X', email: `x-${Date.now()}@example.test`, password: 'password1', role: 'support', permissions: ['*'] });
  assert.equal(created.status, 403, 'staff creation cannot carry permission grants either');

  const otherStaff = readDB().users.find((u) => u.role === 'admin' && u.id !== me.user.id && (u.tenantId || 'tnt_default') === 'tnt_default');
  if (otherStaff) {
    const equalTarget = await call('PUT', `/users/${otherStaff.id}`, 'admin', { role: 'support' });
    assert.equal(equalTarget.status, 403, 'staff cannot demote an equal-clearance admin');
  }
  const foreignCustomer = readDB().customers.find((c) => (c.tenantId || 'tnt_default') !== 'tnt_default');
  if (foreignCustomer) {
    const crossCustomer = await call('PUT', `/users/${me.user.id}`, 'admin', { customerId: foreignCustomer.id });
    assert.equal(crossCustomer.status, 404, 'cannot bind staff to another tenant customer');
  }

  const meSuper = await (await call('GET', '/auth/me', 'super')).json();
  const grant = await call('PUT', `/users/${meSuper.user.id}`, 'super', { permissions: ['*'] });
  assert.equal(grant.status, 200);
});

// --------------------------------------------------------------- backups
test('backup restore is platform-owner only', async () => {
  const created = await (await call('POST', '/backups', 'admin', { note: 'regression' })).json();
  assert.ok(created.id);
  const denied = await call('POST', `/backups/${created.id}/restore`, 'admin');
  assert.equal(denied.status, 403);
  const ok = await call('POST', `/backups/${created.id}/restore`, 'super');
  assert.equal(ok.status, 200);
});

// ------------------------------------------------------ invoice ledger
test('invoice edits cannot contradict the payment ledger', async () => {
  const inv = await (await call('POST', '/invoices', 'admin', {
    customerId: 'cus_0001', amount: 1000, month: '2099-01',
  })).json();
  assert.equal(inv.status, 'pending');

  const markPaid = await call('PUT', `/invoices/${inv.id}`, 'admin', { status: 'paid' });
  assert.equal(markPaid.status, 400, 'cannot be marked paid without payments');

  const pay = await call('POST', '/payments', 'admin', { invoiceId: inv.id, amount: 400 });
  assert.equal(pay.status, 201);

  const editAmount = await call('PUT', `/invoices/${inv.id}`, 'admin', { amount: 2000 });
  assert.equal(editAmount.status, 400, 'amount is frozen once payments exist');

  const flag = await call('PUT', `/invoices/${inv.id}`, 'admin', { status: 'overdue' });
  assert.equal(flag.status, 200, 'non-settling flags are still allowed while partially paid');

  const badMonth = await call('PUT', `/invoices/${inv.id}`, 'admin', { month: '2099-13' });
  assert.equal(badMonth.status, 400);

  const badGenerate = await call('POST', '/invoices/generate', 'admin', { month: '2099-1' });
  assert.equal(badGenerate.status, 400);
});

test('an idempotency key cannot be replayed against a different invoice', async () => {
  const inv1 = await (await call('POST', '/invoices', 'admin', { customerId: 'cus_0001', amount: 100, month: '2099-02' })).json();
  const inv2 = await (await call('POST', '/invoices', 'admin', { customerId: 'cus_0001', amount: 100, month: '2099-03' })).json();
  const key = 'idem-conflict-01';

  const first = await call('POST', '/payments', 'admin', { invoiceId: inv1.id, amount: 100, idempotencyKey: key });
  assert.equal(first.status, 201);

  const second = await call('POST', '/payments', 'admin', { invoiceId: inv2.id, amount: 100, idempotencyKey: key });
  assert.equal(second.status, 409);
  const paymentsForInv2 = readDB().payments.filter((p) => p.invoiceId === inv2.id).length;
  assert.equal(paymentsForInv2, 0, 'no payment was recorded for the second invoice');

  const replay = await call('POST', '/payments', 'admin', { invoiceId: inv1.id, amount: 100, idempotencyKey: key });
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).replayed, true);
});

test('portal pay refuses an already-paid invoice', async () => {
  const portal = await (await call('GET', '/portal/me', 'customer')).json();
  const paid = portal.invoices.find((i) => i.status === 'paid');
  assert.ok(paid, 'seed gives the portal customer a paid invoice');
  const before = readDB().payments.filter((p) => p.invoiceId === paid.id).length;
  const res = await call('POST', '/portal/pay', 'customer', { invoiceId: paid.id, method: 'Cash' });
  assert.equal(res.status, 409);
  const after = readDB().payments.filter((p) => p.invoiceId === paid.id).length;
  assert.equal(after, before, 'no zero-value payment row was appended');
});

// -------------------------------------------------------------- settings
test('settings hide integration secrets and reject mass-assignment', async () => {
  const asCustomer = await call('GET', '/settings', 'customer');
  assert.equal(asCustomer.status, 403);

  const asAdmin = await (await call('GET', '/settings', 'admin')).json();
  assert.equal(asAdmin.integrations, undefined, 'integration credentials are not served here');
  assert.ok(asAdmin.companyName);

  const inject = await call('PUT', '/settings', 'admin', { integrations: { smtp: { host: 'evil.example', pass: 'x' } } });
  assert.equal(inject.status, 400);
  assert.equal(readDB().settings.integrations?.smtp?.host ?? null, null);

  const save = await call('PUT', '/settings', 'admin', { tagline: 'Regression tagline' });
  assert.equal(save.status, 200);
  assert.equal((await save.json()).integrations, undefined);

  const portal = await (await call('GET', '/portal/me', 'customer')).json();
  const portalInvoice = readDB().invoices.find((i) => i.customerId === portal.customer.id);
  assert.ok(portalInvoice, 'portal customer has an invoice');
  const detail = await (await call('GET', `/invoices/${portalInvoice.id}`, 'customer')).json();
  assert.ok(detail.settings.companyName);
  assert.equal(detail.settings.integrations, undefined, 'invoice responses carry only public settings');
});

// ------------------------------------------------------------------ usage
test('usage is ownership- and tenant-scoped', async () => {
  const customerA = readDB().customers[0];
  const ok = await call('GET', `/usage/${customerA.id}`, 'support');
  assert.equal(ok.status, 200);

  const cross = await callB('GET', `/usage/${customerA.id}`);
  assert.equal(cross.status, 404, 'tenant B admin cannot read tenant A usage');

  const portal = await (await call('GET', '/portal/me', 'customer')).json();
  const other = await call('GET', `/usage/${customerA.id}`, 'customer');
  assert.equal(other.status, customerA.id === portal.customer.id ? 200 : 403);
});

// ------------------------------------------------------------- IPAM etc.
test('IPAM pools and branches are tenant-guarded', async () => {
  const pool = await (await call('POST', '/ipam/pools', 'super', { name: 'Guard Pool', cidr: '10.123.0.0/24' })).json();
  assert.equal(pool.tenantId, 'tnt_default');
  const crossDel = await callB('DELETE', `/ipam/pools/${pool.id}`);
  assert.equal(crossDel.status, 404);
  const crossAlloc = await callB('POST', `/ipam/pools/${pool.id}/allocate`, {});
  assert.equal(crossAlloc.status, 404);
  const okDel = await call('DELETE', `/ipam/pools/${pool.id}`, 'admin');
  assert.equal(okDel.status, 200);

  const crossBranch = await callB('PUT', '/branches/brn_main', { name: 'Hijacked' });
  assert.equal(crossBranch.status, 404);
  const foreignCreate = await callB('POST', '/branches', { name: 'B B', code: 'BB1', tenantId: 'tnt_default' });
  assert.equal(foreignCreate.status, 403);
  const ownBranch = await callB('POST', '/branches', { name: 'B Local', code: 'BL1' });
  assert.equal(ownBranch.status, 201, 'a tenant admin can still create their own branches');
});

// ------------------------------------------------------------------ auth
test('login rejects non-string credentials with 400, not 500', async () => {
  const objectBody = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: { $gt: '' }, password: 123 }),
  });
  assert.equal(objectBody.status, 400);

  const numeric = await call('POST', '/auth/login', 'admin', undefined);
  assert.equal(numeric.status, 400);

  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@isparena.com', password: 'wrong-password' }),
  });
  assert.equal(res.status, 401);
});

// ------------------------------------------------- scopeStamp validation
test('branch stamps are validated against the caller tenant', async () => {
  // The caller's own branch wins; a body branchId is only a fallback, never a
  // way to place records in someone else's branch.
  const adminJob = await (await call('POST', '/jobs', 'admin', { title: 'Stamp own', branchId: 'brn_lhr' })).json();
  assert.equal(adminJob.branchId, 'brn_main', 'the caller branch wins over the request body');

  const foreign = await callB('POST', '/jobs', { title: 'Stamp foreign', branchId: 'brn_main' });
  assert.equal(foreign.status, 201);
  const foreignJob = await foreign.json();
  assert.equal(foreignJob.branchId, null, 'another tenant branch cannot be stamped');
  assert.equal(foreignJob.tenantId, tenantB.id, 'the record still lands in the caller tenant');
});

// ------------------------------------------------- demo super-admin gate
test('the demo super admin is injected only when opted in', () => {
  const without = buildSeed();
  without.users = without.users.filter((u) => u.role !== 'super_admin');
  migrateJSON(without);
  assert.equal(without.users.some((u) => u.role === 'super_admin'), false, 'NODE_ENV=test never injects');

  const previous = process.env.ISP_SEED_DEMO;
  process.env.ISP_SEED_DEMO = '1';
  try {
    const withOptIn = buildSeed();
    withOptIn.users = withOptIn.users.filter((u) => u.role !== 'super_admin');
    migrateJSON(withOptIn);
    assert.equal(withOptIn.users.some((u) => u.role === 'super_admin'), true, 'explicit opt-in injects the break-glass account');
  } finally {
    if (previous === undefined) delete process.env.ISP_SEED_DEMO;
    else process.env.ISP_SEED_DEMO = previous;
  }
});

// --------------------------------------- password change input hardening
test('change password rejects malformed credentials without a 500', async () => {
  const email = `password-${Date.now()}@example.test`;
  const createdResponse = await call('POST', '/users', 'admin', {
    name: 'Password Tester', email, password: 'password1', role: 'support',
  });
  assert.equal(createdResponse.status, 201);
  const login = (password) => fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const initialLogin = await login('password1');
  assert.equal(initialLogin.status, 200);
  const token = (await initialLogin.json()).token;
  const change = (body) => fetch(`${base}/api/auth/change-password`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  assert.equal((await change({ currentPassword: { $gt: '' }, newPassword: 'newpass123' })).status, 400);
  assert.equal((await change({ currentPassword: 'password1', newPassword: 123 })).status, 400);
  assert.equal((await change({ currentPassword: 'wrong-password', newPassword: 'newpass123' })).status, 400);
  assert.equal((await change({ currentPassword: 'password1', newPassword: 'newpass123' })).status, 200);
  assert.equal((await login('password1')).status, 401);
  assert.equal((await login('newpass123')).status, 200);
});

// ------------------------------------------------ security status metadata
test('security status reports demo super-admin injection without secrets', async () => {
  const previous = process.env.ISP_SEED_DEMO;
  try {
    delete process.env.ISP_SEED_DEMO;
    const disabled = await (await call('GET', '/security/status', 'admin')).json();
    assert.equal(disabled.demoSuperAdmin.injectionEnabled, false);
    assert.equal(typeof disabled.demoSuperAdmin.accountPresent, 'boolean');

    process.env.ISP_SEED_DEMO = '1';
    const enabledResponse = await call('GET', '/security/status', 'admin');
    assert.equal(enabledResponse.status, 200);
    const enabled = await enabledResponse.json();
    assert.equal(enabled.demoSuperAdmin.injectionEnabled, true);
    assert.equal(enabled.demoSuperAdmin.accountPresent, true);
    assert.equal('password' in enabled.demoSuperAdmin, false);
    assert.equal(JSON.stringify(enabled.demoSuperAdmin).includes('super123'), false);
  } finally {
    if (previous === undefined) delete process.env.ISP_SEED_DEMO;
    else process.env.ISP_SEED_DEMO = previous;
  }
});

// -------------------------------------------------- customer history extras
test('customer history resolves reminders through invoiceId', async () => {
  const db = readDB();
  const target = db.customers[0];
  const other = db.customers.find((c) => c.id !== target.id);
  const targetInvoice = db.invoices.find((i) => i.customerId === target.id);
  const otherInvoice = db.invoices.find((i) => i.customerId === other.id);
  assert.ok(targetInvoice && otherInvoice, 'seed has invoices for two customers');
  const suffix = Date.now();
  updateDB((d) => {
    d.reminders = d.reminders || [];
    // Deliberately stale customerId values prove that invoiceId is authoritative.
    d.reminders.push({ id: `rmd_target_${suffix}`, invoiceId: targetInvoice.id, customerId: other.id });
    d.reminders.push({ id: `rmd_other_${suffix}`, invoiceId: otherInvoice.id, customerId: target.id });
  });

  const history = await (await call('GET', `/customers/${target.id}/history`, 'admin')).json();
  assert.ok(history.reminders.some((r) => r.id === `rmd_target_${suffix}`));
  assert.equal(history.reminders.some((r) => r.id === `rmd_other_${suffix}`), false);
});

// ------------------------------------------------------------- tax settings
test('tax settings stay synchronized and invoice detail keeps its issuance rate', async () => {
  const originalSettings = readDB().settings;
  try {
    const legacy = await call('PUT', '/settings', 'admin', { taxRate: 7 });
    assert.equal(legacy.status, 200);
    assert.equal((await legacy.json()).taxRate, 7);
    assert.equal(readDB().settings.billing.taxPercent, 7);

    const canonical = await call('PUT', '/settings', 'admin', {
      billing: { ...readDB().settings.billing, taxPercent: 11 },
    });
    assert.equal(canonical.status, 200);
    assert.equal((await canonical.json()).taxRate, 11);
    assert.equal(readDB().settings.taxRate, 11);

    const customer = readDB().customers.find((c) => c.status === 'active');
    assert.ok(customer, 'seed has an active customer for generation');
    const generatedResponse = await call('POST', '/invoices/generate', 'admin', { month: '2098-10' });
    assert.equal(generatedResponse.status, 200);
    const generated = readDB().invoices.find((i) => i.customerId === customer.id && i.month === '2098-10');
    assert.ok(generated, 'generation created the fixture invoice');
    assert.equal(generated.taxPercent, 11, 'generation uses the canonical billing tax setting');

    const invoice = {
      id: `inv_tax_${Date.now()}`, customerId: customer.id, planId: customer.planId,
      month: '2098-11', issueDate: '2098-11-05', dueDate: '2098-11-20',
      amount: 110, paidAmount: 0, status: 'pending', taxPercent: 11,
      tenantId: customer.tenantId || 'tnt_default', branchId: customer.branchId || null,
    };
    updateDB((d) => { d.invoices.push(invoice); });
    await call('PUT', '/settings', 'admin', {
      billing: { ...readDB().settings.billing, taxPercent: 16 },
    });
    const detail = await (await call('GET', `/invoices/${invoice.id}`, 'admin')).json();
    assert.equal(detail.invoice.taxPercent, 11);
    assert.equal(detail.settings.taxRate, 11, 'printing uses the rate captured at issuance');
  } finally {
    updateDB((d) => { d.settings = originalSettings; });
  }
});

// --------------------------------------- operational tenant isolation
test('operational lists and writes stay inside the caller tenant', async () => {
  const suffix = Date.now();
  const create = async (responsePromise) => {
    const response = await responsePromise;
    assert.equal(response.status, 201);
    return response.json();
  };
  const aCustomer = readDB().customers[0];
  const aNode = await create(call('POST', '/network/nodes', 'admin', { name: `A node ${suffix}` }));
  const aItem = await create(call('POST', '/inventory', 'admin', { name: `A item ${suffix}`, category: 'test', total: 2 }));
  const aLead = await create(call('POST', '/leads', 'admin', { name: `A lead ${suffix}`, phone: '03001112200' }));
  const aExpense = await create(call('POST', '/expenses', 'admin', { category: 'test', amount: 10, date: '2026-01-15' }));
  const aNotice = await create(call('POST', '/notifications', 'admin', { title: `A notice ${suffix}` }));

  const bCustomer = await create(callB('POST', '/customers', {
    name: `B customer ${suffix}`, email: `b-iso-${suffix}@example.test`, phone: '03001112201',
  }));
  const bNode = await create(callB('POST', '/network/nodes', { name: `B node ${suffix}` }));
  const bItem = await create(callB('POST', '/inventory', { name: `B item ${suffix}`, category: 'test', total: 2 }));
  const bLead = await create(callB('POST', '/leads', { name: `B lead ${suffix}`, phone: '03001112202' }));
  const bExpense = await create(callB('POST', '/expenses', { category: 'test', amount: 20, date: '2026-01-16' }));
  const bNotice = await create(callB('POST', '/notifications', { title: `B notice ${suffix}` }));

  const aInventory = await (await call('GET', '/inventory?limit=100', 'admin')).json();
  const aLeads = await (await call('GET', '/leads?limit=100', 'admin')).json();
  const aExpenses = await (await call('GET', '/expenses?limit=100', 'admin')).json();
  const aNodes = await (await call('GET', '/network/nodes', 'admin')).json();
  const aNotices = await (await call('GET', '/notifications', 'admin')).json();
  assert.equal(aInventory.items.some((x) => x.id === bItem.id), false);
  assert.equal(aLeads.items.some((x) => x.id === bLead.id), false);
  assert.equal(aExpenses.items.some((x) => x.id === bExpense.id), false);
  assert.equal(aNodes.some((x) => x.id === bNode.id), false);
  assert.equal(aNotices.some((x) => x.id === bNotice.id), false);

  const bInventory = await (await callB('GET', '/inventory?limit=100')).json();
  const bLeads = await (await callB('GET', '/leads?limit=100')).json();
  const bExpenses = await (await callB('GET', '/expenses?limit=100')).json();
  const bNodes = await (await callB('GET', '/network/nodes')).json();
  const bNotices = await (await callB('GET', '/notifications')).json();
  assert.equal(bInventory.items.some((x) => x.id === bItem.id), true);
  assert.equal(bLeads.items.some((x) => x.id === bLead.id), true);
  assert.equal(bExpenses.items.some((x) => x.id === bExpense.id), true);
  assert.equal(bNodes.some((x) => x.id === bNode.id), true);
  assert.equal(bNotices.some((x) => x.id === bNotice.id), true);

  const denied = await Promise.all([
    callB('PUT', `/network/nodes/${aNode.id}`, { name: 'cross-tenant' }),
    callB('PUT', `/inventory/${aItem.id}`, { name: 'cross-tenant' }),
    callB('PUT', `/leads/${aLead.id}`, { name: 'cross-tenant' }),
    callB('DELETE', `/expenses/${aExpense.id}`),
    callB('PUT', `/notifications/${aNotice.id}/read`, {}),
    callB('POST', `/inventory/${aItem.id}/assign`, { customerId: aCustomer.id, quantity: 1 }),
    callB('POST', `/leads/${aLead.id}/convert`, {}),
  ]);
  assert.deepEqual(denied.map((r) => r.status), Array(denied.length).fill(404));
  const after = readDB();
  assert.equal(after.nodes.find((x) => x.id === aNode.id).name, aNode.name);
  assert.equal(after.inventory.find((x) => x.id === aItem.id).name, aItem.name);
  assert.equal(after.leads.find((x) => x.id === aLead.id).name, aLead.name);
  assert.ok(after.expenses.some((x) => x.id === aExpense.id));
  assert.equal(after.notifications.find((x) => x.id === aNotice.id).read, false);
  assert.ok(bCustomer.id);
});

// --------------------------------------- nested payload redaction
test('related customer and staff payloads never expose secrets', async () => {
  const tickets = await (await call('GET', '/tickets?limit=100', 'admin')).json();
  const jobs = await (await call('GET', '/jobs?limit=100', 'admin')).json();
  const users = await (await call('GET', '/users?limit=100', 'admin')).json();
  for (const ticket of tickets.items) {
    assert.equal(ticket.customer?.pppoeSecretEnc, undefined);
    assert.equal(ticket.assigneeUser?.password, undefined);
    assert.equal(ticket.assigneeUser?.mfa, undefined);
  }
  for (const job of jobs.items) {
    assert.equal(job.customer?.pppoeSecretEnc, undefined);
    assert.equal(job.technician?.password, undefined);
    assert.equal(job.technician?.mfa, undefined);
  }
  for (const user of users) {
    assert.equal(user.password, undefined);
    assert.equal(user.mfa, undefined);
  }
});

// --------------------------------------- backup path containment
test('backup references cannot escape the backup directory', () => {
  const backup = require('./backup');
  assert.throws(() => backup.verifyBackup({ id: '../outside' }), /Backup not found/);
  assert.throws(() => backup.deleteBackup({ id: '..\\outside' }), /Backup not found/);
});
