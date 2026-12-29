/**
 * Cookie session + CSRF regression suite.
 * Runs the real Express app against a disposable JSON database.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-session-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_DATA_DIR = tmpDir;
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');

const { buildSeed } = require('./seed');
const { writeDB } = require('./db');
const { createApp } = require('./app');

writeDB(buildSeed());

let server;
let base;
test.before(async () => {
  const app = createApp();
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

function cookiesFrom(res) {
  const jar = {};
  for (const raw of res.headers.getSetCookie()) {
    const [pair, ...attrs] = raw.split(';').map((x) => x.trim());
    const idx = pair.indexOf('=');
    const name = pair.slice(0, idx);
    jar[name] = { value: pair.slice(idx + 1), attrs: attrs.join('; ').toLowerCase() };
  }
  return jar;
}
const cookieHeader = (jar) => Object.entries(jar).map(([k, v]) => `${k}=${v.value}`).join('; ');

async function login(email = 'admin@isparena.com', password = 'admin123') {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const body = await res.json();
  return { res, body, jar: cookiesFrom(res) };
}

test('login issues HttpOnly session and readable CSRF cookies', async () => {
  const { res, body, jar } = await login();
  assert.equal(res.status, 200);
  assert.ok(jar.isp_session, 'session cookie set');
  assert.match(jar.isp_session.attrs, /httponly/);
  assert.match(jar.isp_session.attrs, /samesite=lax/);
  assert.match(jar.isp_session.attrs, /path=\//);
  assert.ok(jar.isp_csrf, 'csrf cookie set');
  assert.doesNotMatch(jar.isp_csrf.attrs, /httponly/); // must be readable by the SPA
  assert.ok(body.token, 'bearer token still returned for API clients');
});

test('cookie alone authenticates GET /auth/me', async () => {
  const { jar, body } = await login();
  const me = await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookieHeader(jar) } });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).user.email, body.user.email);
});

test('cookie POST without the CSRF header is rejected', async () => {
  const { jar } = await login();
  const res = await fetch(`${base}/api/auth/logout`, {
    method: 'POST', headers: { Cookie: cookieHeader(jar), 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(res.status, 403);
  assert.match((await res.json()).error, /CSRF/);
});

test('cookie POST with matching CSRF header succeeds', async () => {
  const { jar } = await login();
  const res = await fetch(`${base}/api/auth/logout`, {
    method: 'POST',
    headers: { Cookie: cookieHeader(jar), 'Content-Type': 'application/json', 'X-CSRF-Token': jar.isp_csrf.value },
    body: '{}',
  });
  assert.equal(res.status, 200);
  // Cookies cleared by the server -> the browser session ends here.
  const cleared = cookiesFrom(res);
  assert.match(cleared.isp_session.attrs, /max-age=0/);
});

test('cross-origin cookie mutations are rejected even with a valid CSRF token', async () => {
  const { jar } = await login();
  const res = await fetch(`${base}/api/auth/logout`, {
    method: 'POST',
    headers: {
      Cookie: cookieHeader(jar), 'Content-Type': 'application/json',
      'X-CSRF-Token': jar.isp_csrf.value, Origin: 'https://evil.example',
    },
    body: '{}',
  });
  assert.equal(res.status, 403);
  assert.match((await res.json()).error, /Cross-origin/);
});

test('bearer clients are exempt from CSRF (non-browser automation)', async () => {
  const { body } = await login();
  const res = await fetch(`${base}/api/auth/logout`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${body.token}`, 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(res.status, 200);
});

test('logout-all invalidates cookies and bearer tokens for every device', async () => {
  const a = await login();
  const b = await login();
  assert.notEqual(a.body.token, b.body.token, 'each login is a fresh token (no fixation)');

  const res = await fetch(`${base}/api/auth/logout-all`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${a.body.token}`, 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(res.status, 200);

  const stale = await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookieHeader(b.jar) } });
  assert.equal(stale.status, 401);
});

test('every role can authenticate and is scoped correctly', async () => {
  const roles = [
    ['admin@isparena.com', 'admin123', 'admin'],
    ['manager@isparena.com', 'manager123', 'manager'],
    ['support@isparena.com', 'support123', 'support'],
    ['tech@isparena.com', 'tech123', 'technician'],
    ['customer@isparena.com', 'customer123', 'customer'],
  ];
  for (const [email, password, role] of roles) {
    const { res, jar } = await login(email, password);
    assert.equal(res.status, 200, email);
    const me = await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookieHeader(jar) } });
    const body = await me.json();
    assert.equal(body.user.role, role);
    assert.ok(Array.isArray(body.user.permissions));
    // Bearer from the login response must work identically for API clients.
    const login2 = await login(email, password);
    const api = await fetch(`${base}/api/auth/me`, { headers: { Authorization: `Bearer ${login2.body.token}` } });
    assert.equal(api.status, 200);
    assert.equal((await api.json()).user.role, role);
  }
});

test('security headers include a strict CSP without unsafe-eval', async () => {
  const res = await fetch(`${base}/api/health`);
  const csp = res.headers.get('content-security-policy');
  assert.ok(csp, 'CSP header present');
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-eval/);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/);
  assert.match(csp, /object-src 'none'/);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
  assert.equal(res.headers.get('x-powered-by'), null);
});

test('expired or forged cookies never authenticate', async () => {
  const { jar } = await login();
  jar.isp_session.value = `${jar.isp_session.value}tampered`;
  const res = await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookieHeader(jar) } });
  assert.equal(res.status, 401);
});


test('strict Origin policy rejects missing and foreign origins for cookie mutations', async () => {
  process.env.CSRF_REQUIRE_ORIGIN = 'true';
  try {
    const { jar, body } = await login();
    const headers = {
      Cookie: cookieHeader(jar),
      'Content-Type': 'application/json',
      'X-CSRF-Token': jar.isp_csrf.value,
    };

    const missing = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers, body: '{}' });
    assert.equal(missing.status, 403);
    assert.match((await missing.json()).error, /Origin header required/);

    const foreign = await fetch(`${base}/api/auth/logout`, {
      method: 'POST', headers: { ...headers, Origin: 'https://evil.example' }, body: '{}',
    });
    assert.equal(foreign.status, 403);
    assert.match((await foreign.json()).error, /Cross-origin/);

    const sameOrigin = await fetch(`${base}/api/auth/logout`, {
      method: 'POST', headers: { ...headers, Origin: base }, body: '{}',
    });
    assert.equal(sameOrigin.status, 200);

    const crossSite = await fetch(`${base}/api/auth/logout`, {
      method: 'POST',
      headers: { ...headers, Origin: base, 'Sec-Fetch-Site': 'cross-site' },
      body: '{}',
    });
    assert.equal(crossSite.status, 403);
    assert.match((await crossSite.json()).error, /Cross-site/);

    const sameSite = await fetch(`${base}/api/auth/logout`, {
      method: 'POST',
      headers: { ...headers, Origin: base, 'Sec-Fetch-Site': 'same-site' },
      body: '{}',
    });
    assert.equal(sameSite.status, 403, 'a sibling subdomain is not the same origin');

    // Bearer clients keep working without any Origin header.
    const bearer = await fetch(`${base}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${body.token}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(bearer.status, 200);
  } finally {
    delete process.env.CSRF_REQUIRE_ORIGIN;
  }
});

test('a valid Origin without the CSRF header is still rejected', async () => {
  const { jar } = await login();
  const res = await fetch(`${base}/api/auth/logout`, {
    method: 'POST',
    headers: { Cookie: cookieHeader(jar), 'Content-Type': 'application/json', Origin: base },
    body: '{}',
  });
  assert.equal(res.status, 403);
  assert.match((await res.json()).error, /CSRF/);
});
