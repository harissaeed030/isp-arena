/**
 * Tenant-isolation regressions for the staff directory and audit trail, plus the
 * privilege-escalation paths that the original PUT /users/:id allowed.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-tenant-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');

const { buildSeed } = require('./seed');
const { writeDB, readDB } = require('./db');
const { createApp } = require('./app');
writeDB(buildSeed());

let server, base;
test.before(async () => {
  const app = createApp();
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

async function login(email, password) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200, `${email} login`);
  return (await res.json()).token;
}
let superTok, adminTok, tenantUserId;
const call = (method, url, tok, body) => fetch(`${base}/api${url}`, {
  method,
  headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

test('platform owner creates a second tenant and its admin', async () => {
  superTok = await login('super@isparena.com', 'super123');
  adminTok = await login('admin@isparena.com', 'admin123');

  const tenant = await call('POST', '/tenants', superTok, { name: 'Rival ISP', slug: 'rival-isp' });
  assert.equal(tenant.status, 201);
  const { id: tenantId } = await tenant.json();

  const user = await call('POST', '/users', superTok, {
    name: 'Tenant B Admin', email: 'tenantb@example.test', password: 'TenantB123!', role: 'admin', tenantId,
  });
  assert.equal(user.status, 201);
  tenantUserId = (await user.json()).id;
});

test('tenant admins cannot see staff from another tenant', async () => {
  const list = await (await call('GET', '/users', adminTok)).json();
  assert.ok(list.length > 0);
  assert.ok(list.every((u) => u.tenantId === 'tnt_default'), 'only own-tenant staff');
  assert.ok(!list.some((u) => u.id === tenantUserId));
});

test('foreign staff records are invisible and unwritable (404)', async () => {
  assert.equal((await call('PUT', `/users/${tenantUserId}`, adminTok, { name: 'Hijacked' })).status, 404);
});

test('a tenant admin cannot mint or promote super admins', async () => {
  const create = await call('POST', '/users', adminTok, {
    name: 'Escalation', email: 'escalation@example.test', password: 'Whatever123!', role: 'super_admin',
  });
  assert.equal(create.status, 403);

  const promote = await call('PUT', '/users/usr_admin', adminTok, { role: 'super_admin' });
  assert.equal(promote.status, 403);
});

test('tenantId, tokenVersion and password hash are not mass-assignable', async () => {
  const me = readDB().users.find((u) => u.email === 'admin@isparena.com');
  const res = await call('PUT', `/users/${me.id}`, adminTok, {
    name: 'Admin Renamed', tenantId: 'tnt_b', tokenVersion: 99, password: 'injected',
  });
  assert.equal(res.status, 403, 'tenant moves are rejected before field validation');

  const inject = await call('PUT', `/users/${me.id}`, adminTok, { tokenVersion: 99 });
  assert.equal(inject.status, 400, 'tokenVersion is not writable');
  const injectPw = await call('PUT', `/users/${me.id}`, adminTok, { password: 'injected' });
  assert.equal(injectPw.status, 400, 'password hashes only via the reset flow');

  const move = await call('PUT', `/users/${me.id}`, adminTok, { tenantId: 'tnt_b' });
  assert.equal(move.status, 403, 'tenant move rejected for non-owner');
  const after = readDB().users.find((u) => u.id === me.id);
  assert.equal(after.tenantId, 'tnt_default');

  const rename = await call('PUT', `/users/${me.id}`, adminTok, { name: 'Admin Renamed' });
  assert.equal(rename.status, 200);
  assert.equal(readDB().users.find((u) => u.id === me.id).name, 'Admin Renamed', 'allow-listed fields update');
});

test('new staff are created inside the caller tenant, not a supplied one', async () => {
  const res = await call('POST', '/users', adminTok, {
    name: 'Branch Staff', email: 'branchstaff@example.test', password: 'BranchStaff123!',
    role: 'support', tenantId: 'tnt_b',
  });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).tenantId, 'tnt_default');
});

test('audit trail is tenant-scoped', async () => {
  await login('tenantb@example.test', 'TenantB123!');
  await new Promise((r) => setTimeout(r, 150)); // audit rows are written on response finish
  const adminAudit = await (await call('GET', '/audit?limit=100', adminTok)).json();
  const names = adminAudit.items.map((a) => a.userName);
  assert.ok(!names.includes('tenantb@example.test'), 'another tenant\'s login is hidden');

  const superAudit = await (await call('GET', '/audit?limit=100', superTok)).json();
  assert.ok(superAudit.items.some((a) => a.userName === 'tenantb@example.test'), 'platform owner sees everything');
});
