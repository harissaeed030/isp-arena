const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-preflight-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');

const { buildSeed } = require('./seed');
const { writeDB } = require('./db');
const { preflight } = require('./preflight');

writeDB(buildSeed());
const distDir = path.join(tmpDir, 'dist');
fs.mkdirSync(distDir, { recursive: true });
fs.writeFileSync(path.join(distDir, 'index.html'), '<html></html>');

const baseEnv = () => ({
  NODE_ENV: 'development',
  ISP_DB_FILE: process.env.ISP_DB_FILE,
  ISP_BACKUP_DIR: process.env.ISP_BACKUP_DIR,
  CLIENT_DIST: distDir,
});

test('development preflight passes but warns about demo credentials', () => {
  const report = preflight({ env: baseEnv() });
  assert.equal(report.ok, true);
  assert.ok(report.warnings.some((w) => /Demo credentials still active/.test(w)));
  assert.ok(report.info.demoAccounts.includes('admin@isparena.com'));
});

test('production preflight fails without a JWT secret', () => {
  const report = preflight({ env: { ...baseEnv(), NODE_ENV: 'production' } });
  assert.equal(report.ok, false);
  assert.ok(report.failures.some((f) => /JWT_SECRET is not set/.test(f)));
});

test('production preflight fails while demo passwords are live', () => {
  const report = preflight({ env: { ...baseEnv(), NODE_ENV: 'production', JWT_SECRET: 'a'.repeat(48) } });
  assert.equal(report.ok, false);
  assert.ok(report.failures.some((f) => /Demo credentials still active/.test(f)));
});

test('production preflight reports the missing client build', () => {
  const report = preflight({ env: { ...baseEnv(), NODE_ENV: 'production', JWT_SECRET: 'a'.repeat(48), CLIENT_DIST: path.join(tmpDir, 'nope') } });
  assert.ok(report.failures.some((f) => /Built client not found/.test(f)));
});

test('preflight reports automation and integration state without mutating it', () => {
  const report = preflight({ env: baseEnv() });
  assert.equal(report.info.automation.enabled, false);
  assert.equal(report.info.integrations.smtp, false);
  assert.equal(report.info.integrity, true);
});
