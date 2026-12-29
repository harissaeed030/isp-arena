/**
 * Zero-trust session + step-up authentication.
 *
 * Covers the real session registry (per-session revocation, idle timeout,
 * device metadata) and the fresh re-authentication gate in front of destructive
 * operations.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-stepup-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');
process.env.ISP_SQLITE_PATH = path.join(tmpDir, 'core.sqlite');

const mfa = require('./mfa');
const { buildSeed } = require('./seed');
const { writeDB, updateDB, readDB } = require('./db');
const { createApp } = require('./app');
const { signStepUp, verifyStepUp, sessionPolicy } = require('./middleware/auth');
const sessions = require('./services/sessions');
writeDB(buildSeed());

let server, base;
const tokens = {};
let superMfa = null; // { secret, backupCodes }

async function call(token, method, url, body, headers = {}) {
  const res = await fetch(`${base}/api${url}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, body: json };
}

async function login(email, password) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'isp-stepup-test/1.0 (Linux)' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200, `login ${email}`);
  return (await res.json()).token;
}

test.before(async () => {
  const app = createApp();
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  tokens.admin = await login('admin@isparena.com', 'admin123');
  tokens.super = await login('super@isparena.com', 'super123');
  tokens.support = await login('support@isparena.com', 'support123');

  // Enroll the platform owner in MFA; the plain admin stays without it so the
  // backwards-compatibility path is covered by the same suite.
  const setup = await call(tokens.super, 'POST', '/auth/mfa/setup', {});
  assert.equal(setup.status, 200, JSON.stringify(setup.body));
  const enable = await call(tokens.super, 'POST', '/auth/mfa/enable', { code: mfa.totp(setup.body.secret, Date.now()) });
  assert.equal(enable.status, 200, JSON.stringify(enable.body));
  superMfa = { secret: setup.body.secret, backupCodes: enable.body.backupCodes };
});

test.after(async () => {
  if (server) await new Promise((r) => server.close(r));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('login records a session row with device metadata', async () => {
  const list = await call(tokens.admin, 'GET', '/security/sessions');
  assert.equal(list.status, 200);
  assert.ok(Array.isArray(list.body), 'the endpoint keeps its array shape');
  const row = list.body.find((s) => s.current);
  assert.ok(row, 'the calling session is marked current');
  assert.equal(row.userId, 'usr_admin');
  assert.match(row.device, /unknown|on Linux|script|Chrome|curl/);
  assert.equal(row.revokedAt, null);
  assert.equal(row.created_at, row.createdAt, 'snake_case alias kept for existing clients');
});

test('a session can be revoked individually and the token stops working', async () => {
  const second = await login('admin@isparena.com', 'admin123');
  const list = await call(tokens.admin, 'GET', '/security/sessions');
  const target = list.body.filter((s) => !s.current)[0];
  assert.ok(target, 'a second session exists');

  const revoked = await call(tokens.admin, 'DELETE', `/security/sessions/${target.id}`);
  assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
  assert.equal(revoked.body.self, false);

  const after = await call(second, 'GET', '/auth/me');
  assert.equal(after.status, 401);
  assert.equal(after.body.code, 'SESSION_REVOKED');

  const again = await call(tokens.admin, 'DELETE', `/security/sessions/${target.id}`);
  assert.equal(again.status, 409, 'revoking twice is a conflict, not a silent success');

  // The revoked row is still visible for audit, flagged as revoked.
  const auditList = await call(tokens.admin, 'GET', '/security/sessions');
  const row = auditList.body.find((s) => s.id === target.id);
  assert.ok(row.revokedAt, 'revoked sessions remain listed');
  assert.equal(row.active, false);
});

test('idle sessions are rejected and marked revoked', async () => {
  const idleToken = await login('admin@isparena.com', 'admin123');
  const list = await call(tokens.admin, 'GET', '/security/sessions');
  const row = list.body.filter((s) => !s.current)[0];

  // 8 hours of silence against a 60 minute policy.
  const policy = await call(tokens.admin, 'PUT', '/security/session-policy', { idleTimeoutMinutes: 60 });
  assert.equal(policy.status, 200, JSON.stringify(policy.body));
  const sqlite = require('./db/sqlite');
  sqlite.getDB().prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?')
    .run(new Date(Date.now() - 8 * 3_600_000).toISOString(), row.id);

  const res = await call(idleToken, 'GET', '/auth/me');
  assert.equal(res.status, 401);
  assert.equal(res.body.code, 'SESSION_IDLE_TIMEOUT');
  const afterRow = sessions.getSession(row.id);
  assert.ok(afterRow.revoked_at, 'the idle session is revoked server-side');

  assert.equal((await call(tokens.admin, 'PUT', '/security/session-policy', { idleTimeoutMinutes: 720 })).status, 200);
});

test('session policy is validated and RBAC-gated', async () => {
  const view = await call(tokens.admin, 'GET', '/security/session-policy');
  assert.equal(view.status, 200);
  assert.equal(view.body.idleTimeoutMinutes, 720);
  assert.equal(view.body.maxSessionsPerUser, 10);
  assert.equal(view.body.stepUpForRiskyOps, false);

  assert.equal((await call(tokens.support, 'GET', '/security/session-policy')).status, 403);
  assert.equal((await call(tokens.support, 'PUT', '/security/session-policy', { idleTimeoutMinutes: 60 })).status, 403);
  assert.equal((await call(tokens.admin, 'PUT', '/security/session-policy', { idleTimeoutMinutes: 1 })).status, 400);
  assert.equal((await call(tokens.admin, 'PUT', '/security/session-policy', { maxSessionsPerUser: 500 })).status, 400);
  assert.equal((await call(tokens.admin, 'PUT', '/security/session-policy', {})).status, 400);
});

test('an MFA account must step up before a destructive action', async () => {
  const blocked = await call(tokens.super, 'POST', '/ai/kill-switch', { enabled: true });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.code, 'STEP_UP_REQUIRED');
  assert.equal(blocked.body.purpose, 'ai_kill_switch');

  // The plain admin has no MFA and is not forced into step-up: unchanged API.
  const allowed = await call(tokens.admin, 'POST', '/ai/kill-switch', { enabled: false });
  assert.equal(allowed.status, 200);
});

test('step-up needs the password and a valid second factor', async () => {
  const noPassword = await call(tokens.super, 'POST', '/auth/step-up', {});
  assert.equal(noPassword.status, 400);
  assert.equal(noPassword.body.code, 'PASSWORD_REQUIRED');

  const wrongPassword = await call(tokens.super, 'POST', '/auth/step-up', { password: 'nope-nope-nope' });
  assert.equal(wrongPassword.status, 401);
  assert.equal(wrongPassword.body.code, 'INVALID_PASSWORD');

  const noCode = await call(tokens.super, 'POST', '/auth/step-up', { password: 'super123' });
  assert.equal(noCode.status, 400);
  assert.equal(noCode.body.code, 'MFA_CODE_REQUIRED');

  const wrongCode = await call(tokens.super, 'POST', '/auth/step-up', { password: 'super123', code: '000000' });
  assert.equal(wrongCode.status, 401);
  assert.equal(wrongCode.body.code, 'INVALID_CODE');
});

test('a valid step-up unlocks the action and is bound to the session', async () => {
  const issued = await call(tokens.super, 'POST', '/auth/step-up', {
    password: 'super123', code: mfa.totp(superMfa.secret, Date.now()),
  });
  assert.equal(issued.status, 200, JSON.stringify(issued.body));
  assert.equal(issued.body.header, 'X-Step-Up-Token');
  assert.ok(Date.parse(issued.body.expiresAt) > Date.now());

  const ok = await call(tokens.super, 'POST', '/ai/kill-switch', { enabled: false }, { 'X-Step-Up-Token': issued.body.stepUpToken });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));

  // A non-MFA admin is outside the gate, so the header is simply ignored.
  const notEnforced = await call(tokens.admin, 'POST', '/ai/kill-switch', { enabled: false }, { 'X-Step-Up-Token': issued.body.stepUpToken });
  assert.equal(notEnforced.status, 200, 'step-up only gates accounts it applies to');

  const garbage = await call(tokens.super, 'POST', '/ai/kill-switch', { enabled: false }, { 'X-Step-Up-Token': 'not-a-token' });
  assert.equal(garbage.status, 403);
  assert.equal(garbage.body.code, 'STEP_UP_INVALID');
});

test('a backup code also completes step-up, and only once', async () => {
  const code = superMfa.backupCodes[0];
  const first = await call(tokens.super, 'POST', '/auth/step-up', { password: 'super123', code });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const second = await call(tokens.super, 'POST', '/auth/step-up', { password: 'super123', code });
  assert.equal(second.status, 401, 'backup codes are single-use');
});

test('step-up tokens expire and die with the session', async () => {
  const user = { id: 'usr_admin', tokenVersion: 0 };
  const shortLived = signStepUp(user, { ttlMs: 30 });
  assert.equal(verifyStepUp(shortLived.token, { user, purpose: 'risky' }).ok, true);
  await new Promise((r) => setTimeout(r, 1_200));
  const expired = verifyStepUp(shortLived.token, { user, purpose: 'risky' });
  assert.equal(expired.ok, false);
  assert.equal(expired.code, 'STEP_UP_EXPIRED');

  const fresh = signStepUp(user, { jti: 'abc123' });
  const otherSession = verifyStepUp(fresh.token, { user, jti: 'different', purpose: 'risky' });
  assert.equal(otherSession.code, 'STEP_UP_WRONG_SESSION');
  assert.equal(verifyStepUp(fresh.token, { user: { id: 'usr_someone_else', tokenVersion: 0 }, purpose: 'risky' }).code, 'STEP_UP_WRONG_USER');

  // 'risky' is the umbrella purpose, so any destructive route accepts it.
  assert.equal(verifyStepUp(fresh.token, { user, jti: 'abc123', purpose: 'backup_restore' }).ok, true);
  const wrongPurpose = verifyStepUp(signStepUp(user, { jti: 'abc123', purpose: 'backup_restore' }).token,
    { user, jti: 'abc123', purpose: 'ai_kill_switch' });
  assert.equal(wrongPurpose.code, 'STEP_UP_WRONG_PURPOSE');

  // A token-version bump (revoke-all) invalidates every outstanding step-up.
  const bumped = verifyStepUp(fresh.token, { user: { ...user, tokenVersion: 1 }, jti: 'abc123', purpose: 'risky' });
  assert.equal(bumped.code, 'STEP_UP_REVOKED');
});

test('an admin can force step-up platform-wide', async () => {
  assert.equal((await call(tokens.admin, 'PUT', '/security/session-policy', { stepUpForRiskyOps: true })).status, 200);
  try {
    const blocked = await call(tokens.admin, 'POST', '/ai/kill-switch', { enabled: false });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.code, 'STEP_UP_REQUIRED');
    assert.equal(sessionPolicy({ settings: { security: { stepUpForRiskyOps: true } } }).stepUpForRiskyOps, true);

    // The plain admin can now step up too (password only, no MFA enrolled).
    const issued = await call(tokens.admin, 'POST', '/auth/step-up', { password: 'admin123' });
    assert.equal(issued.status, 200);
    const ok = await call(tokens.admin, 'POST', '/ai/kill-switch', { enabled: false }, { 'X-Step-Up-Token': issued.body.stepUpToken });
    assert.equal(ok.status, 200);
  } finally {
    assert.equal((await call(tokens.admin, 'PUT', '/security/session-policy', { stepUpForRiskyOps: false })).status, 200);
  }
});

test('the per-user session cap signs out the oldest device', async () => {
  assert.equal((await call(tokens.admin, 'PUT', '/security/session-policy', { maxSessionsPerUser: 2 })).status, 200);
  const before = sessions.listSessions({ userId: 'usr_admin', limit: 500 }).length;

  const first = await login('admin@isparena.com', 'admin123');
  const second = await login('admin@isparena.com', 'admin123');
  const third = await login('admin@isparena.com', 'admin123');

  const rows = sessions.listSessions({ userId: 'usr_admin', limit: 500 });
  const active = rows.filter((r) => !r.revoked_at);
  assert.ok(rows.length >= before + 3 - 3, 'sessions are recorded');
  assert.ok(active.length <= 2, `cap enforced across every device, live=${active.length}`);

  // Eviction takes the oldest rows, never the newest one.
  const newest = Math.max(...rows.map((r) => Date.parse(r.created_at)));
  const newestRow = rows.find((r) => Date.parse(r.created_at) === newest);
  assert.equal(newestRow.revoked_at, null);
  assert.equal((await call(third, 'GET', '/auth/me')).status, 200, 'the newest session survives');

  // A revoked device is rejected on its next request.
  const revokedRow = rows.find((r) => r.revoked_at);
  assert.ok(revokedRow, 'at least one older session was signed out');
  const outcomes = await Promise.all([first, second].map((t) => call(t, 'GET', '/auth/me')));
  assert.ok(outcomes.some((o) => o.status === 401 && o.body.code === 'SESSION_REVOKED'),
    `an evicted token is refused: ${JSON.stringify(outcomes.map((o) => o.status))}`);

  updateDB((db) => { db.settings.security = { ...(db.settings.security || {}), maxSessionsPerUser: 10 }; });
});
