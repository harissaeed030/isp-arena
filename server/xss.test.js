/**
 * XSS regression: the API is JSON-only and stores untrusted text verbatim, so the
 * defence is (a) never reflecting input into HTML and (b) React escaping at render
 * (covered by client/src/pages/Xss.test.jsx). These tests pin both halves.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-xss-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');
// Deterministic SPA shell: CI runs tests before the client build.
const distDir = path.join(tmpDir, 'dist');
fs.mkdirSync(distDir, { recursive: true });
fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><div id="root"></div>');
process.env.CLIENT_DIST = distDir;

const { buildSeed } = require('./seed');
const { writeDB } = require('./db');
const { createApp } = require('./app');
writeDB(buildSeed());

let server, base, token;
test.before(async () => {
  const app = createApp();
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  token = (await (await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'admin@isparena.com', password: 'admin123' }),
  })).json()).token;
});
test.after(() => server.close());

const call = (method, url, body) => fetch(`${base}/api${url}`, {
  method,
  headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

const PAYLOADS = [
  '<script>window.__xss=1</script>',
  '<img src=x onerror="window.__xss=1">',
  '"><svg/onload=window.__xss=1>',
];

test('stored payloads round-trip as inert JSON, never as HTML', async () => {
  const cust = await call('POST', '/customers', {
    name: PAYLOADS[0], phone: '03007770001', email: 'xss1@example.test',
    address: PAYLOADS[1], area: '<b>bold</b>', status: 'pending',
  });
  assert.equal(cust.status, 201);
  const contentType = cust.headers.get('content-type');
  assert.match(contentType, /application\/json/);

  const body = await cust.json();
  assert.equal(body.name, PAYLOADS[0], 'text stored exactly; escaping happens at render time');

  const list = await (await call('GET', '/customers?q=%3Cscript%3E')).json();
  assert.equal(list.items[0].name, PAYLOADS[0]);
});

test('search parameters are never reflected into a response body', async () => {
  const marker = PAYLOADS[2];
  const res = await call('GET', `/customers?q=${encodeURIComponent(marker)}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /application\/json/);
  const raw = await res.text();
  assert.doesNotMatch(raw, /<svg\/onload/, 'no HTML reflection');
  assert.match(raw, /"items"/);
});

test('HTML-bearing ticket subjects are stored as data, not markup', async () => {
  const created = await call('POST', '/tickets', {
    subject: PAYLOADS[1], description: PAYLOADS[0], customerId: 'cus_0001', priority: 'normal',
  });
  assert.equal(created.status, 201);
  const ticket = await created.json();
  assert.equal(ticket.subject, PAYLOADS[1]);
});

test('the SPA shell is not generated from request data', async () => {
  const res = await fetch(`${base}/customers?name=${encodeURIComponent(PAYLOADS[0])}`, { headers: { Accept: 'text/html' } });
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.doesNotMatch(html, /__xss/, 'query strings never end up in served HTML');
});
