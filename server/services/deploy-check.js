'use strict';
/**
 * Post-deployment verification.
 *
 * `preflight` checks the *machine* before it starts (secrets, build artefacts,
 * demo accounts in the data directory). This checks the *running service* from
 * the outside, over HTTP, the way a load balancer or an operator's browser would:
 * health, auth, governance surfaces, and — most importantly — that the demo
 * password `admin123` does **not** work on a production instance.
 *
 * Read-only: it logs in, reads and logs out. It never writes application data
 * (login produces an audit/event row, which is expected and harmless).
 */

const DEMO_ACCOUNTS = [
  ['admin@isparena.com', 'admin123'],
  ['super@isparena.com', 'super123'],
  ['manager@isparena.com', 'manager123'],
  ['support@isparena.com', 'support123'],
  ['tech@isparena.com', 'tech123'],
];

async function request(url, { method = 'GET', token, body, timeoutMs = 10_000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    return { status: res.status, headers: res.headers, json, text };
  } catch (err) {
    return { status: 0, error: err?.name === 'AbortError' ? `timed out after ${timeoutMs}ms` : String(err?.message || err), headers: new Headers(), json: null, text: '' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {object} args
 * @param {string} args.baseUrl       e.g. http://127.0.0.1:4000
 * @param {string} [args.email]       owner account (enables authenticated checks)
 * @param {string} [args.password]
 * @param {boolean} [args.allowDemo]  downgrade "demo credentials still work" to a warning
 * @param {string} [args.expectEnv]   expected NODE_ENV reported by /platform/status
 */
async function runDeployCheck({ baseUrl, email, password, allowDemo = false, expectEnv = 'production', timeoutMs = 10_000 } = {}) {
  if (!baseUrl) throw new Error('baseUrl is required');
  const base = String(baseUrl).replace(/\/+$/, '');
  const checks = [];
  const add = (id, ok, detail, extra = {}) => checks.push({ id, ok, detail, ...extra });

  // 1. liveness
  const health = await request(`${base}/api/health`, { timeoutMs });
  add('api.health', health.status === 200 && health.json?.ok === true, health.status ? `HTTP ${health.status}` : health.error);

  // 2. deep health (db reachable, schema readable)
  const deep = await request(`${base}/api/health?deep=1`, { timeoutMs });
  const deepOk = deep.status === 200 && (deep.json?.ok === true || deep.json?.status === 'ok');
  add('api.health.deep', deepOk, deep.status ? `HTTP ${deep.status}${deep.json?.ok === false ? ` — ${JSON.stringify(deep.json).slice(0, 160)}` : ''}` : deep.error);

  // 3. security headers on an API response
  const nosniff = health.headers?.get?.('x-content-type-options') === 'nosniff';
  const csp = Boolean(health.headers?.get?.('content-security-policy'));
  add('security.headers', nosniff && csp, `x-content-type-options=${health.headers?.get?.('x-content-type-options') || 'missing'}, csp=${csp ? 'present' : 'missing'}`);

  // 4. single-page app served (API-only deployments are allowed, but say so)
  const root = await request(`${base}/`, { timeoutMs });
  const html = /text\/html/.test(root.headers?.get?.('content-type') || '') && /<div id="root"|<html/i.test(root.text || '');
  if (html) add('web.bundle', true, 'index.html served');
  else checks.push({ id: 'web.bundle', ok: true, warning: true, detail: `no SPA bundle at / (HTTP ${root.status}) — API-only deployment is fine if that is intended` });

  // 5. demo credentials must not work on a production instance
  const demoHits = [];
  for (const [demoEmail, demoPassword] of DEMO_ACCOUNTS) {
    const res = await request(`${base}/api/auth/login`, { method: 'POST', body: { email: demoEmail, password: demoPassword }, timeoutMs });
    if (res.status === 200) demoHits.push(demoEmail);
  }
  if (demoHits.length === 0) add('auth.demo_disabled', true, 'all demo credentials rejected (401)');
  else if (allowDemo) checks.push({ id: 'auth.demo_disabled', ok: true, warning: true, detail: `demo accounts still active: ${demoHits.join(', ')} (allowed by --allow-demo)` });
  else add('auth.demo_disabled', false, `demo credentials still work: ${demoHits.join(', ')} — production must be seeded with ADMIN_EMAIL/ADMIN_PASSWORD`);

  let token = null;
  let role = null;
  if (email && password) {
    const login = await request(`${base}/api/auth/login`, { method: 'POST', body: { email, password }, timeoutMs });
    role = login.json?.user?.role || null;
    if (login.json?.mfaRequired) {
      token = null;
      checks.push({
        id: 'auth.owner', ok: true, warning: true,
        detail: `${email} requires MFA; authenticated checks skipped — verify with a TOTP-capable client`,
      });
    } else {
      token = login.json?.token || null;
      add('auth.owner', login.status === 200 && Boolean(token), login.status === 200
        ? `signed in as ${role}`
        : `HTTP ${login.status} — ${login.json?.error || 'login failed'}`);
    }
  } else {
    checks.push({ id: 'auth.owner', ok: true, warning: true, detail: 'no owner credentials supplied (--email/--password); authenticated checks skipped' });
  }

  if (token) {
    const status = await request(`${base}/api/platform/status`, { token, timeoutMs });
    const env = status.json?.app?.env || null;
    const schema = status.json?.data?.schemaVersion ?? null;
    const users = status.json?.data?.collections?.users ?? null;
    const envOk = expectEnv ? env === expectEnv : true;
    add('platform.status', status.status === 200 && envOk && schema !== null,
      status.status === 200 ? `env=${env}${expectEnv && !envOk ? ` (expected ${expectEnv})` : ''}, schema=${schema}, users=${users}` : `HTTP ${status.status}`);
    checks.push({
      id: 'data.owner_seeded', ok: users !== null && users >= 1, warning: users === 0,
      detail: `users=${users}${users === 0 ? ' — no accounts, check ADMIN_EMAIL/ADMIN_PASSWORD' : ''}`,
    });

    const sessions = await request(`${base}/api/security/sessions`, { token, timeoutMs });
    add('security.sessions', sessions.status === 200 && Array.isArray(sessions.json),
      sessions.status === 200 ? `${sessions.json.length} session(s) visible` : `HTTP ${sessions.status}`);

    const agents = await request(`${base}/api/ai/agents`, { token, timeoutMs });
    const agentCount = Array.isArray(agents.json?.agents) ? agents.json.agents.length : 0;
    add('ai.agents', agents.status === 200 && agentCount > 0, agents.status === 200 ? `${agentCount} agent(s) registered` : `HTTP ${agents.status}`);

    const spec = await request(`${base}/api/openapi.json`, { token, timeoutMs });
    const ops = spec.status === 200 && spec.json?.paths ? Object.keys(spec.json.paths).length : 0;
    add('api.openapi', spec.status === 200 && ops > 50, spec.status === 200 ? `${ops} documented operations` : `HTTP ${spec.status}`);

    const scheduler = await request(`${base}/api/workflows/scheduler`, { token, timeoutMs });
    add('workflows.scheduler', scheduler.status === 200 && typeof scheduler.json?.intervalMinutes === 'number',
      scheduler.status === 200 ? `interval ${scheduler.json.intervalMinutes} min, next due ${scheduler.json.state?.nextDueAt || 'unknown'}` : `HTTP ${scheduler.status}`);

    await request(`${base}/api/auth/logout`, { method: 'POST', token, timeoutMs });
  }

  const failures = checks.filter((c) => !c.ok);
  const warnings = checks.filter((c) => c.ok && c.warning);
  return {
    ok: failures.length === 0,
    baseUrl: base,
    checkedAt: new Date().toISOString(),
    passed: checks.length - failures.length,
    failed: failures.length,
    warnings: warnings.length,
    checks,
  };
}

function formatReport(report) {
  const lines = [];
  for (const c of report.checks) {
    const mark = !c.ok ? 'FAIL' : c.warning ? 'WARN' : 'ok  ';
    lines.push(`  ${mark} ${c.id.padEnd(26)} ${c.detail || ''}`);
  }
  lines.push('');
  lines.push(`  ${report.passed}/${report.checks.length} checks passed · ${report.failed} failed · ${report.warnings} warning(s)`);
  lines.push(`  ${report.ok ? 'deployment looks healthy' : 'deployment FAILED verification'} — ${report.baseUrl}`);
  return lines.join('\n');
}

module.exports = { runDeployCheck, formatReport, DEMO_ACCOUNTS };
