const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-hardening-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');

const { createApp } = require('./app');
const { rateLimit } = require('./middleware/security');

// Serve a deterministic build directory so these tests do not depend on whether
// the client has been built in this checkout (CI runs tests before the build).
const distDir = path.join(tmpDir, 'dist');
fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><div id="root"></div>');
fs.writeFileSync(path.join(distDir, 'assets', 'app-abc123.js'), 'console.log("bundle")');
process.env.CLIENT_DIST = distDir;

let server;
let base;

test.before(async () => {
  const app = createApp();
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

test('client IPs are not trusted from X-Forwarded-For by default', () => {
  const app = createApp({ bootstrapDb: false });
  assert.equal(app.get('trust proxy'), false);
});

test('TRUST_PROXY can be disabled explicitly and set to a hop count', () => {
  const prev = process.env.TRUST_PROXY;
  try {
    process.env.TRUST_PROXY = 'false';
    assert.equal(createApp({ bootstrapDb: false }).get('trust proxy'), false);
    process.env.TRUST_PROXY = '1';
    assert.equal(createApp({ bootstrapDb: false }).get('trust proxy'), 1);
  } finally {
    if (prev === undefined) delete process.env.TRUST_PROXY; else process.env.TRUST_PROXY = prev;
  }
});

test('malformed JSON returns 400, not 500', async () => {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"email": ',
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'Invalid JSON body.');
});

test('oversized payloads are rejected with 413', async () => {
  const big = JSON.stringify({ email: 'x@example.com', pad: 'a'.repeat(1.2 * 1024 * 1024) });
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: big,
  });
  assert.equal(res.status, 413);
});

test('unknown API routes return JSON 404 instead of the SPA shell', async () => {
  const res = await fetch(`${base}/api/definitely-not-a-route`);
  assert.equal(res.status, 404);
  assert.match(res.headers.get('content-type') || '', /application\/json/);
  assert.match((await res.json()).error, /No API route/);
});

test('the SPA shell is served with revalidation headers', async () => {
  const res = await fetch(`${base}/some/client/route`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-cache');
  assert.match(res.headers.get('content-type') || '', /text\/html/);
});

test('hashed assets are cached immutably', async () => {
  const asset = await fetch(`${base}/assets/app-abc123.js`);
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('cache-control') || '', /immutable/);
});

test('security headers are present on every response', async () => {
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.ok(res.headers.get('referrer-policy'));
});

test('rate limiter keys can be scoped to an account, not just an IP', () => {
  const limiter = rateLimit({ windowMs: 60_000, max: 2, force: true, keyFn: (req) => `acct:${req.body.email}` });
  const makeRes = () => {
    const res = { code: 200, headers: {}, set(k, v) { this.headers[k] = v; return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
    return res;
  };
  const next = () => { throw new Error('should have been limited'); };
  const reqA = { ip: '1.1.1.1', body: { email: 'victim@example.com' } };
  const reqB = { ip: '2.2.2.2', body: { email: 'victim@example.com' } };

  let allowed = 0;
  for (const req of [reqA, reqB, { ip: '3.3.3.3', body: { email: 'victim@example.com' } }]) {
    const res = makeRes();
    try { limiter(req, res, () => { allowed += 1; }); } catch { /* limited */ }
    if (res.code === 429) {
      assert.equal(res.code, 429);
      assert.ok(res.headers['Retry-After']);
    }
  }
  assert.equal(allowed, 2, 'third attempt from a new IP for the same account must be blocked');
});
