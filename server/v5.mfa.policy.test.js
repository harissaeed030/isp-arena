/**
 * Org-wide MFA policy: admins can require TOTP for staff roles. An unenrolled user in a
 * required role can sign in but only reach enrollment + read-only security views, so a
 * policy can never be dodged by an unenrolled account. super_admin stays break-glass.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-mfap-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');

const { buildSeed } = require('./seed');
const { writeDB, readDB } = require('./db');
const mfa = require('./mfa');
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
    ['super', 'super@isparena.com', 'super123'],
  ]) {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
    });
    assert.equal(res.status, 200, email);
    tokens[role] = (await res.json()).token;
  }
});
test.after(() => server.close());

function setupSecret(user) { return decryptSecret(user.mfa.secretEnc); }

const call = (method, url, role = 'admin', body) => fetch(`${base}/api${url}`, {
  method,
  headers: { Authorization: `Bearer ${tokens[role]}`, 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

test('policy is off by default and readable by admins', async () => {
  const policy = await (await call('GET', '/security/mfa-policy', 'admin')).json();
  assert.deepEqual(policy.requiredRoles, []);
  assert.equal(policy.enforced, false);
  assert.ok(policy.roles.includes('admin'));
  assert.equal(policy.byRole.admin.users >= 1, true);
});

test('policy writes are admin-only and validated', async () => {
  assert.equal((await call('PUT', '/security/mfa-policy', 'manager', { requiredRoles: ['admin'] })).status, 403);
  assert.equal((await call('PUT', '/security/mfa-policy', 'admin', { requiredRoles: 'admin' })).status, 400);
  const unknown = await call('PUT', '/security/mfa-policy', 'admin', { requiredRoles: ['wizard'] });
  assert.equal(unknown.status, 400);
  assert.equal((await unknown.json()).code, 'INVALID_ROLE');
  const superRole = await call('PUT', '/security/mfa-policy', 'admin', { requiredRoles: ['super_admin'] });
  assert.equal(superRole.status, 400, 'platform owner stays break-glass');
});

test('an unenrolled required role is restricted to enrollment and read-only views', async () => {
  const applied = await call('PUT', '/security/mfa-policy', 'admin', { requiredRoles: ['admin'] });
  assert.equal(applied.status, 200);
  assert.equal((await applied.json()).enforced, true);

  const blocked = await call('GET', '/customers', 'admin');
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).code, 'MFA_ENROLLMENT_REQUIRED');

  assert.equal((await call('GET', '/auth/me', 'admin')).status, 200);
  const me = await (await call('GET', '/auth/me', 'admin')).json();
  assert.equal(me.user.mfaRequiredByPolicy, true);
  assert.equal(me.user.mfaEnabled, false);
  assert.equal((await call('GET', '/security/mfa-policy', 'admin')).status, 200, 'policy remains visible');
  assert.equal((await call('PUT', '/security/mfa-policy', 'admin', { requiredRoles: [] })).status, 403, 'cannot rewrite policy while unenrolled');
  assert.equal((await call('GET', '/customers', 'manager')).status, 200, 'other roles unaffected');
});

test('enrolling lifts the restriction immediately', async () => {
  const setup = await (await call('POST', '/auth/mfa/setup', 'admin', {})).json();
  const enabled = await call('POST', '/auth/mfa/enable', 'admin', { code: mfa.totp(setup.secret) });
  assert.equal(enabled.status, 200);
  assert.equal((await call('GET', '/customers', 'admin')).status, 200);
  const me = await (await call('GET', '/auth/me', 'admin')).json();
  assert.equal(me.user.mfaEnabled, true);
  assert.equal(me.user.mfaRequiredByPolicy, true);
});

test('policy prevents self-disable, and removing the policy restores control', async () => {
  const user = readDB().users.find((u) => u.email === 'admin@isparena.com');
  const secret = setupSecret(user);
  const disabled = await call('POST', '/auth/mfa/disable', 'admin', { password: 'admin123', code: mfa.totp(secret) });
  assert.equal(disabled.status, 403);
  assert.equal((await disabled.json()).code, 'MFA_REQUIRED_BY_POLICY');

  assert.equal((await call('PUT', '/security/mfa-policy', 'admin', { requiredRoles: [] })).status, 200);
  const nowAllowed = await call('POST', '/auth/mfa/disable', 'admin', { password: 'admin123', code: mfa.totp(secret) });
  assert.equal(nowAllowed.status, 200);
  const me = await (await call('GET', '/auth/me', 'admin')).json();
  assert.equal(me.user.mfaRequiredByPolicy, false);
});

test('policy changes are audited and counted in security status', async () => {
  assert.equal((await call('PUT', '/security/mfa-policy', 'admin', { requiredRoles: ['manager'] })).status, 200);
  const audit = await (await call('GET', '/audit?q=Updated MFA policy', 'admin')).json();
  assert.ok(audit.items.some((a) => a.action === 'Updated MFA policy'));
  const status = await (await call('GET', '/security/status', 'admin')).json();
  assert.deepEqual(status.mfa.requiredRoles, ['manager']);
  assert.equal(status.mfa.usersRequiredWithoutMfa >= 1, true);
  assert.equal(typeof status.mfa.usersEnrolled, 'number');
  await call('PUT', '/security/mfa-policy', 'admin', { requiredRoles: [] });
});
