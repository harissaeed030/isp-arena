/**
 * Two-factor authentication (TOTP + backup codes). Password alone must never yield a
 * session once MFA is enabled; secrets are encrypted at rest and never returned.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-mfa-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');

const { buildSeed } = require('./seed');
const { writeDB, readDB } = require('./db');
const mfa = require('./mfa');
const { createApp } = require('./app');
writeDB(buildSeed());

let server, base;
test.before(async () => {
  const app = createApp();
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const post = (url, body, token) => fetch(`${base}/api${url}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body || {}),
});
const getMe = (token) => fetch(`${base}/api/auth/me`, { headers: { Authorization: `Bearer ${token}` } });
const login = async () => (await post('/auth/login', { email: 'admin@isparena.com', password: 'admin123' })).json();
const adminUser = () => readDB().users.find((u) => u.email === 'admin@isparena.com');

let secret;
let token;
let backupCodes;

test('enrollment refuses a wrong code and stores only ciphertext', async () => {
  const session = await login();
  token = session.token;
  assert.ok(token);

  const setup = await (await post('/auth/mfa/setup', {}, token)).json();
  assert.ok(setup.secret);
  assert.ok(setup.otpauthUrl.startsWith('otpauth://totp/'));
  secret = setup.secret;

  const wrong = await post('/auth/mfa/enable', { code: '000000' }, token);
  assert.equal(wrong.status, 400);
  assert.equal((await wrong.json()).code, 'INVALID_CODE');

  const enabled = await post('/auth/mfa/enable', { code: mfa.totp(secret) }, token);
  assert.equal(enabled.status, 200);
  const body = await enabled.json();
  backupCodes = body.backupCodes;
  assert.equal(backupCodes.length, 10);

  const stored = adminUser();
  assert.equal(stored.mfa.enabled, true);
  assert.ok(stored.mfa.secretEnc.startsWith('v1:'), 'secret is encrypted');
  assert.ok(!stored.mfa.secretEnc.includes(secret), 'ciphertext does not contain the secret');
  assert.equal(stored.mfa.backupCodeHashes.length, 10);
  assert.ok(!JSON.stringify(stored.mfa.backupCodeHashes).includes(backupCodes[0].replace('-', '')));
});

test('password alone no longer yields a session', async () => {
  const res = await post('/auth/login', { email: 'admin@isparena.com', password: 'admin123' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.mfaRequired, true);
  assert.ok(body.mfaToken);
  assert.equal(body.token, undefined);
  assert.equal(body.user, undefined);
  assert.equal(res.headers.get('set-cookie'), null, 'no session cookie before the second factor');
});

test('a valid code issues a session and never exposes the secret', async () => {
  const challenge = await login();
  const bad = await post('/auth/mfa/verify', { mfaToken: challenge.mfaToken, code: '000000' });
  assert.equal(bad.status, 401);
  assert.equal((await bad.json()).code, 'INVALID_CODE');

  const ok = await post('/auth/mfa/verify', { mfaToken: challenge.mfaToken, code: mfa.totp(secret) });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.mfaVerified, true);
  assert.equal(body.usedBackupCode, false);
  assert.ok(body.token);
  token = body.token;

  const me = await (await getMe(token)).json();
  assert.equal(me.user.mfaEnabled, true);
  assert.equal(me.user.mfaBackupCodesRemaining, 10);
  const raw = JSON.stringify(me);
  assert.ok(!raw.includes(secret));
  assert.ok(!/secretEnc|backupCodeHashes/.test(raw));
});

test('backup codes work exactly once', async () => {
  const code = backupCodes[0];
  const first = await (await post('/auth/login', { email: 'admin@isparena.com', password: 'admin123' })).json();
  const ok = await post('/auth/mfa/verify', { mfaToken: first.mfaToken, code });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.usedBackupCode, true);
  token = body.token;

  const second = await (await post('/auth/login', { email: 'admin@isparena.com', password: 'admin123' })).json();
  const replay = await post('/auth/mfa/verify', { mfaToken: second.mfaToken, code });
  assert.equal(replay.status, 401);
  assert.equal(adminUser().mfa.backupCodeHashes.length, 9);
});

test('challenge tokens are scoped and bound to tokenVersion', async () => {
  const session = await login();
  // A normal session token is not an MFA challenge.
  const wrongScope = await post('/auth/mfa/verify', { mfaToken: token, code: mfa.totp(secret) });
  assert.equal(wrongScope.status, 401);

  const challenge = session.mfaToken;
  writeDB((() => {
    const db = readDB();
    const user = db.users.find((u) => u.email === 'admin@isparena.com');
    user.tokenVersion = (user.tokenVersion || 0) + 1;
    return db;
  })());
  const stale = await post('/auth/mfa/verify', { mfaToken: challenge, code: mfa.totp(secret) });
  assert.equal(stale.status, 401);
});

test('garbage challenges are rejected', async () => {
  assert.equal((await post('/auth/mfa/verify', { mfaToken: 'not-a-jwt', code: '123456' })).status, 401);
  assert.equal((await post('/auth/mfa/verify', { code: '123456' })).status, 400);
});

test('disabling needs the password and a valid code', async () => {
  const signedIn = await (await post('/auth/mfa/verify', {
    mfaToken: (await post('/auth/login', { email: 'admin@isparena.com', password: 'admin123' }).then((r) => r.json())).mfaToken,
    code: mfa.totp(secret),
  })).json();
  const freshToken = signedIn.token;

  assert.equal((await post('/auth/mfa/disable', { password: 'wrong', code: mfa.totp(secret) }, freshToken)).status, 403);
  assert.equal((await post('/auth/mfa/disable', { password: 'admin123', code: '000000' }, freshToken)).status, 400);
  const disabled = await post('/auth/mfa/disable', { password: 'admin123', code: mfa.totp(secret) }, freshToken);
  assert.equal(disabled.status, 200);
  assert.equal(adminUser().mfa, undefined);

  const plain = await (await post('/auth/login', { email: 'admin@isparena.com', password: 'admin123' })).json();
  assert.ok(plain.token, 'login is single-factor again');
  assert.equal(plain.mfaRequired, undefined);
});

test('non-enrolled users are unaffected', async () => {
  const manager = await (await post('/auth/login', { email: 'manager@isparena.com', password: 'manager123' })).json();
  assert.ok(manager.token);
  assert.equal(manager.mfaRequired, undefined);
  const me = await (await getMe(manager.token)).json();
  assert.equal(me.user.mfaEnabled, false);
  assert.equal(me.user.mfaBackupCodesRemaining, 0);
});
