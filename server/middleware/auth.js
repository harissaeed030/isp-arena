const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { readDB } = require('../db');
const { permissionsFor, can } = require('../tenancy');
const sessions = require('../services/sessions');

const DEV_SECRET = 'isp-arena-development-only-secret';

function resolveSecret() {
  const secret = process.env.JWT_SECRET;
  if (secret && secret.length >= 16) return secret;
  if (process.env.NODE_ENV === 'production') {
    // Fail fast: never fall back to a hardcoded secret in production.
    throw new Error('JWT_SECRET must be set (>=16 chars) when NODE_ENV=production. Refusing to start.');
  }
  return DEV_SECRET;
}

const JWT_SECRET = resolveSecret();

if (JWT_SECRET === DEV_SECRET && !['production', 'test'].includes(process.env.NODE_ENV)) {
  console.warn('[security] Using the development JWT secret. Set JWT_SECRET before exposing this instance.');
}

const SESSION_COOKIE = 'isp_session';
const CSRF_COOKIE = 'isp_csrf';
const CSRF_HEADER = 'x-csrf-token';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function parseCookies(header = '') {
  const out = {};
  String(header).split(';').forEach((part) => {
    const idx = part.indexOf('=');
    if (idx < 0) return;
    const key = part.slice(0, idx).trim();
    if (!key) return;
    try { out[key] = decodeURIComponent(part.slice(idx + 1).trim()); } catch { out[key] = ''; }
  });
  return out;
}

function cookieSecure() {
  if (process.env.COOKIE_SECURE !== undefined) return process.env.COOKIE_SECURE === 'true';
  return process.env.NODE_ENV === 'production';
}

function cookieBase() {
  return {
    httpOnly: true,
    secure: cookieSecure(),
    sameSite: process.env.COOKIE_SAMESITE || 'lax',
    path: '/',
  };
}

// Parse JWT_EXPIRES_IN ("7d", "12h", "30m", "45s", or plain seconds) into ms.
function sessionMaxAgeMs() {
  const raw = String(process.env.JWT_EXPIRES_IN || '7d').trim();
  const m = /^(\d+)\s*([smhd])?$/.exec(raw);
  if (!m) return 7 * 24 * 60 * 60 * 1000;
  const unit = { s: 1000, m: 60000, h: 3600000, d: 86400000 }[m[2] || 's'];
  return Number(m[1]) * unit;
}

function setSessionCookies(res, token) {
  const maxAge = sessionMaxAgeMs();
  res.cookie(SESSION_COOKIE, token, { ...cookieBase(), maxAge });
  // Double-submit token: readable by the SPA, never sufficient on its own.
  res.cookie(CSRF_COOKIE, crypto.randomBytes(24).toString('hex'), {
    ...cookieBase(), httpOnly: false, maxAge,
  });
}

function clearSessionCookies(res) {
  const opts = { ...cookieBase(), maxAge: 0 };
  res.clearCookie(SESSION_COOKIE, opts);
  res.clearCookie(CSRF_COOKIE, { ...opts, httpOnly: false });
}

function tokensMatch(a, b) {
  if (!a || !b) return false;
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

/**
 * CSRF defence for cookie sessions (double-submit + Origin check).
 * Bearer-authenticated requests are exempt: browsers never attach those headers
 * automatically, so they are not forgeable cross-site.
 */
function originRequired() {
  if (process.env.CSRF_REQUIRE_ORIGIN !== undefined) return process.env.CSRF_REQUIRE_ORIGIN === 'true';
  return process.env.NODE_ENV === 'production';
}

function allowedOriginHosts(req) {
  const hosts = new Set();
  if (req.headers.host) hosts.add(req.headers.host);
  for (const raw of (process.env.CORS_ORIGINS || '').split(',')) {
    const value = raw.trim();
    if (!value) continue;
    try { hosts.add(new URL(value).host); } catch { /* ignore malformed entries */ }
  }
  if (process.env.PUBLIC_ORIGIN) {
    try { hosts.add(new URL(process.env.PUBLIC_ORIGIN).host); } catch { /* ignore */ }
  }
  return hosts;
}

function csrfProtection(req, res, next) {
  if (SAFE_METHODS.has(req.method)) return next();
  if (/^Bearer /i.test(req.headers.authorization || '')) return next();
  const cookies = parseCookies(req.headers.cookie);
  if (!cookies[SESSION_COOKIE]) return next(); // no cookie session to protect

  // Sec-Fetch-Site is sent by current browsers and cannot be forged by page
  // scripts. `same-site` is a different origin (subdomain), so treat it as cross.
  const fetchSite = req.headers['sec-fetch-site'];
  if (fetchSite && !['same-origin', 'none'].includes(String(fetchSite))) {
    return res.status(403).json({ error: 'Cross-site request rejected.' });
  }

  const origin = req.headers.origin;
  const hosts = allowedOriginHosts(req);
  if (origin) {
    let originHost = null;
    try { originHost = new URL(origin).host; } catch { originHost = null; }
    if (!originHost || !hosts.has(originHost)) {
      return res.status(403).json({ error: 'Cross-origin request rejected.' });
    }
  } else if (originRequired()) {
    // A browser always sends Origin on cross-origin and same-origin fetch
    // mutations; its absence means a non-browser client, which must use Bearer.
    return res.status(403).json({ error: 'Origin header required for cookie-authenticated requests. Use a bearer token for scripts.' });
  }

  if (!tokensMatch(req.headers[CSRF_HEADER], cookies[CSRF_COOKIE])) {
    return res.status(403).json({ error: 'CSRF token missing or invalid. Reload the page and retry.' });
  }
  next();
}

function signToken(user, { jti, extra = {} } = {}) {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      role: user.role,
      name: user.name,
      tenantId: user.tenantId || null,
      branchId: user.branchId || null,
      tv: user.tokenVersion || 0,
      ...extra,
    },
    JWT_SECRET,
    {
      algorithm: 'HS256',
      expiresIn: process.env.JWT_EXPIRES_IN || '7d',
      jwtid: jti || crypto.randomBytes(12).toString('hex'),
    }
  );
}

/**
 * Session policy (`settings.security`). Defaults are deliberately conservative
 * but non-breaking: 12 h idle timeout, 10 live sessions per user, and step-up
 * required only for accounts that already enrolled MFA.
 */
function sessionPolicy(db) {
  const sec = db?.settings?.security || {};
  const int = (v, fallback, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return {
    idleTimeoutMinutes: int(sec.idleTimeoutMinutes, 720, 5, 43_200),
    maxSessionsPerUser: int(sec.maxSessionsPerUser, 10, 0, 100),
    stepUpForRiskyOps: sec.stepUpForRiskyOps === true,
  };
}

const STEP_UP_TTL_MS = 5 * 60_000;

/** Short-lived proof of a fresh password (+ second factor) check. */
function signStepUp(user, { jti = null, purpose = 'risky', ttlMs = STEP_UP_TTL_MS } = {}) {
  const token = jwt.sign(
    { scope: 'stepup', sub: user.id, tv: user.tokenVersion || 0, sid: jti, purpose },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: Math.max(1, Math.ceil(ttlMs / 1000)), jwtid: crypto.randomBytes(12).toString('hex') },
  );
  return { token, expiresAt: new Date(Date.now() + ttlMs).toISOString() };
}

/**
 * Verifies a step-up token against the *current* user and session, so a token
 * cannot be replayed after a logout, a revoke-all, or by another account.
 */
function verifyStepUp(token, { user, jti = null, purpose = 'risky' } = {}) {
  try {
    const payload = jwt.verify(String(token), JWT_SECRET, { algorithms: ['HS256'] });
    if (payload.scope !== 'stepup') return { ok: false, code: 'STEP_UP_INVALID' };
    if (payload.sub !== user.id) return { ok: false, code: 'STEP_UP_WRONG_USER' };
    if ((payload.tv || 0) !== (user.tokenVersion || 0)) return { ok: false, code: 'STEP_UP_REVOKED' };
    if (payload.sid && jti && payload.sid !== jti) return { ok: false, code: 'STEP_UP_WRONG_SESSION' };
    // 'risky' is the umbrella purpose issued by /auth/step-up; a route-specific
    // purpose is only accepted when it matches exactly.
    if (payload.purpose !== purpose && payload.purpose !== 'risky') return { ok: false, code: 'STEP_UP_WRONG_PURPOSE' };
    return { ok: true, payload };
  } catch (err) {
    return { ok: false, code: err?.name === 'TokenExpiredError' ? 'STEP_UP_EXPIRED' : 'STEP_UP_INVALID' };
  }
}

/**
 * Gate for destructive operations. Enforcement applies when the account has MFA
 * enrolled, or when an admin forces it platform-wide; otherwise the request
 * proceeds so existing API clients without step-up keep working.
 */
function requireStepUp(purpose = 'risky') {
  return (req, res, next) => {
    const db = readDB();
    const policy = sessionPolicy(db);
    const user = db.users.find((u) => u.id === req.user?.id);
    const enforced = Boolean(user?.mfa?.enabled) || policy.stepUpForRiskyOps;
    if (!enforced) return next();
    const token = req.headers['x-step-up-token'];
    if (!token) {
      return res.status(403).json({
        error: 'This action needs a fresh re-authentication.',
        code: 'STEP_UP_REQUIRED',
        purpose,
        hint: 'POST /api/auth/step-up with your password (and MFA code), then send X-Step-Up-Token.',
      });
    }
    const result = verifyStepUp(token, { user: user || {}, jti: req.jti || null, purpose });
    if (!result.ok) {
      return res.status(403).json({ error: 'Re-authentication expired or invalid. Confirm your password again.', code: result.code, purpose });
    }
    req.stepUp = { purpose, at: new Date().toISOString() };
    next();
  };
}

function authRequired(req, res, next) {
  const header = req.headers.authorization || '';
  const bearer = header.startsWith('Bearer ') ? header.slice(7) : null;
  const token = bearer || parseCookies(req.headers.cookie)[SESSION_COOKIE] || null;
  req.authSource = bearer ? 'bearer' : 'cookie';
  if (!token) return res.status(401).json({ error: 'Missing token. Please login.' });
  try {
    // Pin the algorithm: a token claiming alg=none (or any other family) is rejected.
    const payload = jwt.verify(token, JWT_SECRET, { algorithms: ['HS256'] });
    const db = readDB();
    const user = db.users.find((u) => u.id === payload.id);
    if (!user) return res.status(401).json({ error: 'User not found.' });
    if (user.active === false) return res.status(403).json({ error: 'Account disabled.' });
    if ((user.tokenVersion || 0) !== (payload.tv || 0)) {
      return res.status(401).json({ error: 'Session expired. Please sign in again.' });
    }
    // Per-session state: revocation and idle timeout. Tokens issued before the
    // session registry existed (or when SQLite is unavailable) have no row and
    // fall back to the token-version check above.
    if (payload.jti) {
      const row = sessions.getSession(payload.jti);
      if (row) {
        if (row.revoked_at) {
          return res.status(401).json({ error: 'This session was signed out. Please sign in again.', code: 'SESSION_REVOKED' });
        }
        const policy = sessionPolicy(db);
        const lastSeen = Date.parse(row.last_seen_at || row.created_at);
        if (policy.idleTimeoutMinutes > 0 && Number.isFinite(lastSeen)
          && Date.now() - lastSeen > policy.idleTimeoutMinutes * 60_000) {
          sessions.revokeSession(payload.jti);
          return res.status(401).json({
            error: `Session idle for more than ${policy.idleTimeoutMinutes} minutes. Please sign in again.`,
            code: 'SESSION_IDLE_TIMEOUT',
          });
        }
        // One write per minute per session instead of one per request.
        if (!Number.isFinite(lastSeen) || Date.now() - lastSeen > 60_000) sessions.touchSession(payload.jti);
        req.session = sessions.publicSession(row);
      }
    }
    req.jti = payload.jti || null;
    // Policy gate: when an admin requires MFA for this role, an unenrolled user may
    // still sign in but can only reach the enrollment surface until they enroll.
    const requiredRoles = db.settings?.security?.requireMfaForRoles;
    if (Array.isArray(requiredRoles) && requiredRoles.includes(user.role) && !user.mfa?.enabled) {
      // Enrollment plus read-only security visibility; writes stay blocked so an
      // unenrolled account cannot change policy to escape the requirement.
      const allowed = ['/auth/me', '/auth/mfa/setup', '/auth/mfa/enable', '/auth/logout', '/auth/csrf'];
      const readOnlySecurity = ['/security/status', '/security/sessions', '/security/mfa-policy'];
      const permitted = allowed.includes(req.path)
        || (req.method === 'GET' && readOnlySecurity.includes(req.path));
      if (!permitted) {
        return res.status(403).json({
          error: 'Two-factor authentication is required for your role. Enroll to continue.',
          code: 'MFA_ENROLLMENT_REQUIRED',
        });
      }
    }
    const permissions = permissionsFor(user);
    req.user = {
      id: user.id,
      email: user.email,
      role: user.role,
      name: user.name,
      customerId: user.customerId || null,
      tenantId: user.tenantId || null,
      branchId: user.branchId || null,
      permissions,
      permissionsResolved: permissions,
      mfaEnabled: Boolean(user.mfa?.enabled),
      mfaRequiredByPolicy: Array.isArray(db.settings?.security?.requireMfaForRoles)
        && db.settings.security.requireMfaForRoles.includes(user.role),
    };
    next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') return res.status(401).json({ error: 'Token expired. Please sign in again.' });
    return res.status(401).json({ error: 'Invalid token.' });
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' });
    if (!roles.includes(req.user.role) && req.user.role !== 'super_admin') {
      return res.status(403).json({ error: 'Forbidden for this role.' });
    }
    next();
  };
}

function requirePermission(...permissions) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated.' });
    const ok = permissions.some((p) => can(req.user, p));
    if (!ok) return res.status(403).json({ error: `Missing permission: ${permissions.join(' or ')}` });
    next();
  };
}

module.exports = {
  signToken, authRequired, requireRole, requirePermission, requireStepUp,
  signStepUp, verifyStepUp, sessionPolicy, STEP_UP_TTL_MS, JWT_SECRET, resolveSecret,
  csrfProtection, setSessionCookies, clearSessionCookies, parseCookies,
  SESSION_COOKIE, CSRF_COOKIE, CSRF_HEADER, sessionMaxAgeMs, cookieBase,
};
