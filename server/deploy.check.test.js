/**
 * Post-deployment verification (`node server/cli.js deploy-check`).
 *
 * The checks are the last line of defence between "a container started" and "the
 * platform is actually usable and not seeded with demo passwords". These tests
 * point them at a real Express instance and assert both directions: a healthy
 * production-like instance passes, and a demo-seeded one fails loudly.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const bcrypt = require('bcryptjs');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-deploy-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');
process.env.ISP_SQLITE_PATH = path.join(tmpDir, 'core.sqlite');

const { buildSeed } = require('./seed');
const { writeDB, readDB, updateDB } = require('./db');
const { createApp } = require('./app');
const { runDeployCheck, formatReport } = require('./services/deploy-check');
const { encryptSecret } = require('./services/secrets');
const mfa = require('./mfa');

writeDB(buildSeed());
let server, base;

test.before(async () => {
  const app = createApp();
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) await new Promise((r) => server.close(r));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('a demo-seeded instance fails verification', async () => {
  const report = await runDeployCheck({ baseUrl: base, expectEnv: 'test' });
  assert.equal(report.ok, false, 'demo passwords must never pass as a deployment');
  const demo = report.checks.find((c) => c.id === 'auth.demo_disabled');
  assert.equal(demo.ok, false);
  assert.match(demo.detail, /admin@isparena\.com/);
  // The unauthenticated checks still pass, so the failure is specific.
  assert.equal(report.checks.find((c) => c.id === 'api.health').ok, true);
  assert.equal(report.checks.find((c) => c.id === 'security.headers').ok, true);
  assert.match(formatReport(report), /deployment FAILED verification/);
});

test('--allow-demo downgrades it to a warning (staging)', async () => {
  const report = await runDeployCheck({ baseUrl: base, expectEnv: 'test', allowDemo: true });
  assert.equal(report.ok, true);
  const demo = report.checks.find((c) => c.id === 'auth.demo_disabled');
  assert.equal(demo.ok, true);
  assert.equal(demo.warning, true);
  assert.match(demo.detail, /allowed by --allow-demo/);
});

test('a production-style owner account passes every authenticated check', async () => {
  // Replace the demo seed with a single owner account, the way production boots.
  updateDB((db) => {
    db.users = [{
      id: 'usr_owner', name: 'Platform Owner', email: 'owner@example.com',
      password: bcrypt.hashSync('owner-strong-pass-1', 10), role: 'super_admin',
      active: true, tenantId: 'tnt_default', branchId: null, permissions: ['*'],
      tokenVersion: 0, createdAt: new Date().toISOString(),
    }];
  });

  const report = await runDeployCheck({
    baseUrl: base, email: 'owner@example.com', password: 'owner-strong-pass-1', expectEnv: 'test',
  });
  const failures = report.checks.filter((c) => !c.ok);
  assert.deepEqual(failures, [], `unexpected failures: ${JSON.stringify(failures)}`);
  assert.equal(report.ok, true);

  const byId = (id) => report.checks.find((c) => c.id === id);
  assert.match(byId('auth.owner').detail, /super_admin/);
  assert.match(byId('platform.status').detail, /env=test/);
  assert.match(byId('platform.status').detail, /schema=\d+/);
  assert.match(byId('security.sessions').detail, /\d+ session/);
  assert.match(byId('ai.agents').detail, /4 agent/);
  assert.match(byId('api.openapi').detail, /\d+ documented operations/);
  assert.match(byId('workflows.scheduler').detail, /interval \d+ min/);
  assert.match(formatReport(report), /deployment looks healthy/);
});

test('an environment mismatch is reported, not hidden', async () => {
  const report = await runDeployCheck({
    baseUrl: base, email: 'owner@example.com', password: 'owner-strong-pass-1', expectEnv: 'production',
  });
  assert.equal(report.ok, false);
  const status = report.checks.find((c) => c.id === 'platform.status');
  assert.equal(status.ok, false);
  assert.match(status.detail, /env=test \(expected production\)/);
});

test('wrong owner credentials fail, and the check says why', async () => {
  const report = await runDeployCheck({ baseUrl: base, email: 'owner@example.com', password: 'wrong-password', expectEnv: 'test' });
  const owner = report.checks.find((c) => c.id === 'auth.owner');
  assert.equal(owner.ok, false);
  assert.match(owner.detail, /HTTP 401/);
});

test('an MFA-protected owner is a warning, not a failure', async () => {
  const secret = mfa.generateSecret();
  updateDB((db) => {
    const owner = db.users.find((u) => u.email === 'owner@example.com');
    owner.mfa = { enabled: true, secretEnc: encryptSecret(secret), backupCodeHashes: [], enrolledAt: new Date().toISOString() };
  });
  const report = await runDeployCheck({ baseUrl: base, email: 'owner@example.com', password: 'owner-strong-pass-1', expectEnv: 'test' });
  const owner = report.checks.find((c) => c.id === 'auth.owner');
  assert.equal(owner.ok, true);
  assert.equal(owner.warning, true);
  assert.match(owner.detail, /requires MFA/);
  assert.equal(report.ok, true, 'MFA on the owner account must not be treated as a broken deployment');
  assert.equal(readDB().users.length, 1);
});
