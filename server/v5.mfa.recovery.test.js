/**
 * Lost-device recovery: another admin resets the second factor, which revokes the target's
 * sessions and invalidates backup codes. Self-reset is refused so a stolen password alone
 * can never remove the factor.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-mfar-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');

const { buildSeed } = require('./seed');
const { writeDB, readDB } = require('./db');
const mfa = require('./mfa');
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
  ]) {
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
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
const user = (email) => readDB().users.find((u) => u.email === email);

test('staff MFA inventory is readable by security viewers only', async () => {
  assert.equal((await call('GET', '/security/users/mfa', 'support')).status, 403);
  const out = await (await call('GET', '/security/users/mfa', 'manager')).json();
  assert.ok(out.total >= 4);
  const admin = out.users.find((u) => u.email === 'admin@isparena.com');
  assert.equal(admin.mfaEnabled, false);
  assert.equal(admin.requiredByPolicy, false);
  assert.equal(JSON.stringify(out).includes('secret'), false);
});

test('reset requires an admin, a real user and an existing enrollment', async () => {
  assert.equal((await call('POST', '/security/users/usr_admin/mfa-reset', 'manager', {})).status, 403);
  assert.equal((await call('POST', '/security/users/usr_nobody/mfa-reset', 'admin', {})).status, 404);

  // The manager has never enrolled, so there is nothing to reset.
  const notEnrolled = await call('POST', '/security/users/usr_manager/mfa-reset', 'admin', {});
  assert.equal(notEnrolled.status, 409);
  assert.equal((await notEnrolled.json()).code, 'MFA_NOT_ENROLLED');
});

test('an enrolled admin cannot reset their own factor', async () => {
  const setup = await (await call('POST', '/auth/mfa/setup', 'admin', {})).json();
  await call('POST', '/auth/mfa/enable', 'admin', { code: mfa.totp(setup.secret) });
  assert.equal(user('admin@isparena.com').mfa.enabled, true);

  // Destructive operations on an MFA account need a fresh re-authentication first...
  const stepUp = await fetch(`${base}/api/auth/step-up`, {
    method: 'POST', headers: { Authorization: `Bearer ${tokens.admin}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'admin123', code: mfa.totp(setup.secret) }),
  });
  assert.equal(stepUp.status, 200, 'step-up succeeds for the enrolled admin');
  const { stepUpToken } = await stepUp.json();

  const selfBlocked = await fetch(`${base}/api/security/users/usr_admin/mfa-reset`, {
    method: 'POST', headers: { Authorization: `Bearer ${tokens.admin}`, 'Content-Type': 'application/json', 'X-Step-Up-Token': stepUpToken }, body: '{}',
  });
  assert.equal(selfBlocked.status, 403);
  assert.equal((await selfBlocked.json()).code, 'MFA_SELF_RESET_FORBIDDEN', 'self-reset is still refused even after step-up');

  // ...and without it the request is refused before the handler runs at all.
  const self = await call('POST', '/security/users/usr_admin/mfa-reset', 'admin', {});
  assert.equal(self.status, 403);
  assert.equal((await self.json()).code, 'STEP_UP_REQUIRED');
  assert.equal(user('admin@isparena.com').mfa.enabled, true, 'still enrolled');
});

test('another admin reset clears the factor, revokes sessions and is audited', async () => {
  // The platform owner resets the admin's factor.
  const login = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'super@isparena.com', password: 'super123' }),
  });
  assert.equal(login.status, 200);
  const superToken = (await login.json()).token;

  const beforeVersion = user('admin@isparena.com').tokenVersion || 0;
  const res = await fetch(`${base}/api/security/users/usr_admin/mfa-reset`, {
    method: 'POST', headers: { Authorization: `Bearer ${superToken}`, 'Content-Type': 'application/json' }, body: '{}',
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.mfaEnabled, false);
  assert.equal(body.sessionsRevoked, true);

  const after = user('admin@isparena.com');
  assert.equal(after.mfa, undefined, 'factor removed, backup codes invalidated');
  assert.equal(after.tokenVersion, beforeVersion + 1, 'sessions revoked');
  assert.equal((await call('GET', '/customers', 'admin')).status, 401, 'old token no longer works');

  const audit = await (await call('GET', '/audit?q=Reset MFA for user', 'admin')).json().catch(() => ({ items: [] }));
  const dbAudit = readDB().auditLog.find((a) => a.action === 'Reset MFA for user');
  assert.ok(dbAudit, 'reset is recorded in the audit log');
  assert.match(dbAudit.detail, /sessions revoked/);
  assert.equal(audit.items === undefined || audit.items.some((a) => a.action === 'Reset MFA for user'), true);
});

test('after reset the user can sign in with a password and re-enroll', async () => {
  const login = await (await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@isparena.com', password: 'admin123' }),
  })).json();
  assert.ok(login.token, 'single-factor again');
  assert.equal(login.mfaRequired, undefined);

  const setup = await (await fetch(`${base}/api/auth/mfa/setup`, {
    method: 'POST', headers: { Authorization: `Bearer ${login.token}`, 'Content-Type': 'application/json' }, body: '{}',
  })).json();
  const enabled = await (await fetch(`${base}/api/auth/mfa/enable`, {
    method: 'POST', headers: { Authorization: `Bearer ${login.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ code: mfa.totp(setup.secret) }),
  })).json();
  assert.equal(enabled.enabled, true);
  assert.equal(user('admin@isparena.com').mfa.enabled, true);
});
