/**
 * OpenAPI document is generated from the live router stack, so it cannot drift from
 * the API: the contract tests compare the spec to the Express inventory in both
 * directions. It is documented as a route inventory, not a full schema contract.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-v5o-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');

const { buildSeed } = require('./seed');
const { writeDB } = require('./db');
const { createApp } = require('./app');
const { collectRoutes, buildSpec } = require('./openapi');
writeDB(buildSeed());

let server, base, app;
const tokens = {};
test.before(async () => {
  app = createApp();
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

const call = (url, role = 'admin') => fetch(`${base}/api${url}`, {
  headers: { Authorization: `Bearer ${tokens[role]}` },
});

const ops = (spec) => Object.entries(spec.paths).flatMap(([p, item]) => Object.keys(item).map((m) => `${m.toUpperCase()} ${p}`));

test('the spec is RBAC-guarded', async () => {
  assert.equal((await fetch(`${base}/api/openapi.json`)).status, 401);
  assert.equal((await call('/openapi.json', 'support')).status, 403);
  assert.equal((await call('/openapi.json', 'manager')).status, 200);
});

test('structure is OpenAPI 3.1 with the real package version', async () => {
  const spec = await (await call('/openapi.json')).json();
  assert.equal(spec.openapi, '3.1.0');
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.equal(spec.info.version, pkg.version);
  assert.equal(spec['x-schema-completeness'], 'routes-only');
  assert.equal(spec.components.securitySchemes.bearerAuth.scheme, 'bearer');
  assert.equal(spec.components.securitySchemes.cookieAuth.name, 'isp_session');
  assert.ok(spec.tags.length > 0);
});

test('the spec matches the live router inventory in both directions', async () => {
  const spec = await (await call('/openapi.json')).json();
  const live = collectRoutes(app).map((r) => `${r.method} ${r.path}`).sort();
  const documented = ops(spec).sort();
  assert.deepEqual(documented, live, 'no invented and no undocumented API operations');
  assert.equal(new Set(documented).size, documented.length, 'no duplicate operations');
  assert.equal(spec['x-generated-routes'], live.length);
});

test('every operation carries a summary, tag and responses', async () => {
  const spec = await (await call('/openapi.json')).json();
  for (const [p, item] of Object.entries(spec.paths)) {
    assert.ok(!p.includes(':'), `${p} uses {param} templates`);
    for (const [method, op] of Object.entries(item)) {
      assert.ok(op.summary && op.summary.length > 2, `${method} ${p} summary`);
      assert.ok(Array.isArray(op.tags) && op.tags.length === 1, `${method} ${p} tag`);
      assert.ok(op.responses && Object.keys(op.responses).length > 0, `${method} ${p} responses`);
      assert.ok(Array.isArray(op.security), `${method} ${p} security`);
    }
  }
  assert.ok(spec.paths['/api/customers/{id}'].get.summary.length > 2);
});

test('authentication is derived from the real middleware chain', async () => {
  const spec = await (await call('/openapi.json')).json();
  assert.deepEqual(spec.paths['/api/auth/login'].post.security, [], 'login is public');
  assert.deepEqual(spec.paths['/api/health'].get.security, [], 'health is public');
  assert.deepEqual(spec.paths['/api/customers'].get.security, [{ bearerAuth: [] }, { cookieAuth: [] }]);
  assert.deepEqual(spec.paths['/api/ai/agents/{id}/run'].post.security, [{ bearerAuth: [] }, { cookieAuth: [] }]);
});

test('the V5 surface is documented', async () => {
  const spec = await (await call('/openapi.json')).json();
  const expected = [
    'GET /api/ai/agents', 'POST /api/ai/agents/{id}/run', 'GET /api/ai/runs',
    'GET /api/ai/proposals', 'POST /api/ai/proposals/{id}/approve', 'POST /api/ai/proposals/{id}/reject',
    'GET /api/twin/state', 'POST /api/twin/simulate', 'GET /api/events',
    'GET /api/platform/status', 'GET /api/platform/health/deep', 'GET /api/openapi.json',
  ];
  const documented = new Set(ops(spec));
  for (const key of expected) assert.ok(documented.has(key), `${key} missing`);
  assert.equal(spec.paths['/api/events'].get.tags[0], 'events');
  assert.equal(spec.paths['/api/twin/state'].get.tags[0], 'twin');
});

test('the document is deterministic and cached per app instance', async () => {
  const first = await (await call('/openapi.json')).text();
  const second = await (await call('/openapi.json')).text();
  assert.equal(first, second);
  assert.equal(app.__openapiSpec.openapi, '3.1.0');
});

test('buildSpec works offline for CI/SDK generation', () => {
  const spec = buildSpec(app, { version: '9.9.9' });
  assert.equal(spec.info.version, '9.9.9');
  assert.ok(spec['x-generated-routes'] > 100);
});
