const express = require('express');
const bcrypt = require('bcryptjs');
const { readDB, updateDB, uid } = require('./db');
const jwt = require('jsonwebtoken');
const {
  signToken, authRequired, requireRole, requireStepUp, signStepUp, setSessionCookies, clearSessionCookies,
  sessionPolicy, CSRF_COOKIE, CSRF_HEADER, JWT_SECRET,
} = require('./middleware/auth');
const sessions = require('./services/sessions');
const mfa = require('./mfa');
const { encryptSecret, decryptSecret } = require('./services/secrets');
const {
  loginLimiter, loginEmailLimiter, rateLimit,
} = require('./middleware/security');
const { permissionsFor, scopeFor, inScope } = require('./tenancy');
const suspender = require('./services/suspender');
const mailer = require('./services/mailer');
const smsTransport = require('./integrations/sms');
const whatsappTransport = require('./integrations/whatsapp');
const crypto = require('crypto');

const router = express.Router();

// ---------- helpers ----------
function paginate(list, req) {
  const page = Math.max(1, parseInt(req.query.page || '1', 10));
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '20', 10)));
  const total = list.length;
  const items = list.slice((page - 1) * limit, page * limit);
  return { items, total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) };
}
function scoped(list, req) {
  const s = scopeFor(req.user, req);
  if (s.tenantId) return list.filter((x) => inScope(x, { tenantId: s.tenantId }));
  return list;
}
const DEFAULT_TENANT_ID = 'tnt_default';

const IDEMPOTENCY_RE = /^[A-Za-z0-9_-]{8,128}$/;
// Returns null (absent), a validated key string, or { invalid: true }.
function idempotencyKeyOf(body) {
  const raw = body?.idempotencyKey;
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw !== 'string' || !IDEMPOTENCY_RE.test(raw)) return { invalid: true };
  return raw;
}

// Records created before tenancy (or by system jobs) belong to the default tenant.
function recordTenant(rec) {
  return (rec && rec.tenantId) || DEFAULT_TENANT_ID;
}
function userTenant(req) {
  if (req.user.role === 'super_admin') {
    return req.query.tenantId || req.headers['x-tenant-id'] || null;
  }
  return req.user.tenantId || DEFAULT_TENANT_ID;
}
function canAccessTenant(req, rec) {
  const t = userTenant(req);
  if (!t) return true; // super admin browsing without a tenant filter
  return recordTenant(rec) === t;
}
function scopeStamp(req) {
  return {
    tenantId: userTenant(req) || DEFAULT_TENANT_ID,
    branchId: req.user.branchId || req.body?.branchId || null,
  };
}
function canAccessCustomer(req, customer) {
  if (!customer) return false;
  if (req.user.role === 'customer') return customer.id === req.user.customerId;
  return canAccessTenant(req, customer);
}
function monthKey(offset = 0) { const d = new Date(); d.setMonth(d.getMonth() - offset); return d.toISOString().slice(0, 7); }
function enrichCustomer(db, c) {
  const plan = db.plans.find((p) => p.id === c.planId);
  const sub = db.subscriptions.find((s) => s.customerId === c.id);
  const openTickets = db.tickets.filter((t) => t.customerId === c.id && !['resolved', 'closed'].includes(t.status)).length;
  const overdue = db.invoices.filter((i) => i.customerId === c.id && i.status === 'overdue').length;
  // Never serialise the encrypted PPPoE secret, even to admins.
  const { pppoeSecretEnc, ...safe } = c;
  return { ...safe, pppoeConfigured: Boolean(pppoeSecretEnc), plan, subscription: sub || null, openTickets, overdueCount: overdue };
}

// ---------- auth ----------
// Bcrypt hash used to keep unknown-email login attempts as slow as real ones,
// so response timing does not reveal whether an account exists.
const DUMMY_PASSWORD_HASH = bcrypt.hashSync('isp-arena-timing-guard', 10);

const paymentLimiter = rateLimit({
  windowMs: 60_000,
  max: 30,
  keyFn: (req) => `payment:${req.user?.id || req.ip}`,
  message: 'Too many payment attempts. Please wait a minute.',
});

const passwordLimiter = rateLimit({
  windowMs: 15 * 60_000,
  max: 10,
  keyFn: (req) => `pwd:${req.ip}:${String(req.body?.email || req.body?.token || '').toLowerCase()}`,
  message: 'Too many password requests. Please wait and try again.',
});

function issueSession(req, res, user, extra = {}) {
  // The JWT id doubles as the session row id, so a token can be revoked
  // individually and idle-timed out without bumping every session.
  const jti = crypto.randomBytes(12).toString('hex');
  const token = signToken(user, { jti });
  sessions.recordSession({
    id: jti, userId: user.id, tenantId: user.tenantId || null, tokenVersion: user.tokenVersion || 0,
    ip: req.ip, userAgent: req.headers['user-agent'] || '',
  });
  const policy = sessionPolicy(readDB());
  const superseded = sessions.enforceMaxPerUser(user.id, policy.maxSessionsPerUser, policy.idleTimeoutMinutes * 60_000);
  if (superseded.length) res.locals.auditDetail = `${superseded.length} older session(s) signed out by the per-user session cap`;
  // HttpOnly session cookie + CSRF token (the bearer token stays for API clients
  // and is no longer persisted by the SPA).
  setSessionCookies(res, token);
  res.json({
    token,
    ...extra,
    user: {
      id: user.id, name: user.name, email: user.email, role: user.role, avatar: user.avatar,
      customerId: user.customerId || null, tenantId: user.tenantId || null, branchId: user.branchId || null,
      permissions: permissionsFor(user),
    },
  });
}

router.post('/auth/login', loginLimiter, loginEmailLimiter, (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'Email and password required.' });
  const db = readDB();
  const user = db.users.find((u) => u.email.toLowerCase() === String(email).toLowerCase());
  if (!user) {
    bcrypt.compareSync(String(password), DUMMY_PASSWORD_HASH);
    return res.status(401).json({ error: 'Invalid email or password.' });
  }
  if (!bcrypt.compareSync(password, user.password)) return res.status(401).json({ error: 'Invalid email or password.' });
  if (user.active === false) return res.status(403).json({ error: 'Account disabled. Contact admin.' });
  req.auditTenantId = user.tenantId || null; // audit the login under the real tenant
  if (user.mfa?.enabled) {
    // Password alone is not a session: a 5-minute challenge token is returned and the
    // second factor must be verified before cookies are issued.
    const mfaToken = jwt.sign({ scope: 'mfa', id: user.id, tv: user.tokenVersion || 0 }, JWT_SECRET,
      { algorithm: 'HS256', expiresIn: '5m', jwtid: crypto.randomBytes(12).toString('hex') });
    res.locals.auditDetail = 'MFA challenge issued (no session)';
    return res.json({ mfaRequired: true, mfaToken });
  }
  issueSession(req, res, user);
});

// ---------- MFA (TOTP, RFC 6238) ----------
// Opt-in per user. Password verification alone never yields a session once enabled:
// /auth/login returns a 5-minute challenge token and /auth/mfa/verify exchanges it
// for cookies after a valid TOTP or single-use backup code.
router.post('/auth/mfa/setup', authRequired, (req, res) => {
  const user = readDB().users.find((u) => u.id === req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  if (user.mfa?.enabled) return res.status(409).json({ error: 'Two-factor authentication is already enabled.', code: 'MFA_ALREADY_ENABLED' });
  const secret = mfa.generateSecret();
  updateDB((db) => {
    const u = db.users.find((x) => x.id === req.user.id);
    u.mfa = {
      enabled: false, pendingSecretEnc: encryptSecret(secret), pendingCreatedAt: new Date().toISOString(),
      backupCodeHashes: [], enrolledAt: null, lastUsedAt: null,
    };
  });
  res.json({
    secret,
    otpauthUrl: mfa.otpauthUrl({ account: user.email, secret }),
    digits: 6, period: 30, algorithm: 'SHA1',
    note: 'Confirm with a current code from your authenticator to finish enrollment.',
  });
});

router.post('/auth/mfa/enable', authRequired, (req, res) => {
  const db = readDB();
  const user = db.users.find((u) => u.id === req.user.id);
  if (!user?.mfa?.pendingSecretEnc) {
    return res.status(400).json({ error: 'Start enrollment with POST /auth/mfa/setup first.', code: 'MFA_NOT_STARTED' });
  }
  if (user.mfa.enabled) return res.status(409).json({ error: 'Two-factor authentication is already enabled.', code: 'MFA_ALREADY_ENABLED' });
  let secret;
  try { secret = decryptSecret(user.mfa.pendingSecretEnc); } catch { return res.status(400).json({ error: 'Stored enrollment secret is unreadable; start again.', code: 'MFA_NOT_STARTED' }); }
  if (!mfa.verifyTotp(secret, req.body?.code)) {
    return res.status(400).json({ error: 'That code is not valid. Check your authenticator clock and retry.', code: 'INVALID_CODE' });
  }
  const backupCodes = mfa.generateBackupCodes(10);
  updateDB((d) => {
    const u = d.users.find((x) => x.id === req.user.id);
    u.mfa = {
      enabled: true, secretEnc: u.mfa.pendingSecretEnc,
      backupCodeHashes: backupCodes.map((c) => mfa.hashBackupCode(c)),
      enrolledAt: new Date().toISOString(), lastUsedAt: null,
    };
  });
  res.json({
    enabled: true, backupCodes,
    note: 'Backup codes are shown once. Each can sign in a single time; store them offline.',
  });
});

router.post('/auth/mfa/verify', loginLimiter, (req, res) => {
  const { mfaToken, code } = req.body || {};
  if (!mfaToken) return res.status(400).json({ error: 'mfaToken and code required.' });
  let payload;
  try {
    payload = jwt.verify(String(mfaToken), JWT_SECRET, { algorithms: ['HS256'] });
  } catch {
    return res.status(401).json({ error: 'Two-factor challenge expired. Sign in again.', code: 'MFA_TOKEN_INVALID' });
  }
  if (payload.scope !== 'mfa') return res.status(401).json({ error: 'Invalid two-factor challenge.', code: 'MFA_TOKEN_INVALID' });

  const db = readDB();
  const user = db.users.find((u) => u.id === payload.id);
  if (!user || user.active === false || !user.mfa?.enabled) {
    return res.status(401).json({ error: 'Two-factor challenge is no longer valid.', code: 'MFA_TOKEN_INVALID' });
  }
  req.auditTenantId = user.tenantId || null;
  if ((payload.tv || 0) !== (user.tokenVersion || 0)) {
    return res.status(401).json({ error: 'Two-factor challenge is no longer valid.', code: 'MFA_TOKEN_INVALID' });
  }

  let secret;
  try { secret = decryptSecret(user.mfa.secretEnc); } catch { return res.status(400).json({ error: 'Two-factor configuration is unreadable. Contact an administrator.', code: 'MFA_MISCONFIGURED' }); }

  const candidate = String(code ?? '');
  let ok = mfa.verifyTotp(secret, candidate);
  let usedBackupCode = false;
  if (!ok && candidate.trim()) {
    const hash = mfa.hashBackupCode(candidate);
    if ((user.mfa.backupCodeHashes || []).includes(hash)) {
      usedBackupCode = updateDB((d) => {
        const u = d.users.find((x) => x.id === user.id);
        const before = (u.mfa?.backupCodeHashes || []).length;
        u.mfa.backupCodeHashes = (u.mfa?.backupCodeHashes || []).filter((h) => h !== hash);
        u.mfa.lastUsedAt = new Date().toISOString();
        return before !== u.mfa.backupCodeHashes.length;
      });
      ok = usedBackupCode;
    }
  }
  if (!ok) return res.status(401).json({ error: 'Invalid authentication code.', code: 'INVALID_CODE' });
  if (!usedBackupCode) {
    updateDB((d) => { const u = d.users.find((x) => x.id === user.id); if (u?.mfa) u.mfa.lastUsedAt = new Date().toISOString(); });
  }
  issueSession(req, res, user, { mfaVerified: true, usedBackupCode });
});

router.post('/auth/mfa/disable', authRequired, (req, res) => {
  const db = readDB();
  const user = db.users.find((u) => u.id === req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  if (!user.mfa?.enabled) return res.status(409).json({ error: 'Two-factor authentication is not enabled.', code: 'MFA_NOT_ENABLED' });
  const requiredRoles = readDB().settings?.security?.requireMfaForRoles;
  if (Array.isArray(requiredRoles) && requiredRoles.includes(user.role)) {
    return res.status(403).json({
      error: 'Your role is required to use two-factor authentication by policy. An administrator must change the policy first.',
      code: 'MFA_REQUIRED_BY_POLICY',
    });
  }
  if (!req.body?.password || !bcrypt.compareSync(String(req.body.password), user.password)) {
    return res.status(403).json({ error: 'Password is incorrect.', code: 'INVALID_PASSWORD' });
  }
  let secret;
  try { secret = decryptSecret(user.mfa.secretEnc); } catch { return res.status(400).json({ error: 'Two-factor configuration is unreadable.', code: 'MFA_MISCONFIGURED' }); }
  let ok = mfa.verifyTotp(secret, req.body?.code);
  if (!ok && req.body?.code) ok = (user.mfa.backupCodeHashes || []).includes(mfa.hashBackupCode(req.body.code));
  if (!ok) return res.status(400).json({ error: 'Invalid authentication code.', code: 'INVALID_CODE' });
  updateDB((d) => { const u = d.users.find((x) => x.id === req.user.id); delete u.mfa; });
  res.json({ enabled: false });
});

router.get('/auth/me', authRequired, (req, res) => {
  const db = readDB();
  const user = db.users.find((u) => u.id === req.user.id);
  res.json({
    user: {
      id: user.id, name: user.name, email: user.email, role: user.role, avatar: user.avatar,
      customerId: user.customerId || null, tenantId: user.tenantId || null, branchId: user.branchId || null,
      permissions: permissionsFor(user),
      mfaEnabled: Boolean(user.mfa?.enabled),
      mfaRequiredByPolicy: Array.isArray(db.settings?.security?.requireMfaForRoles)
        && db.settings.security.requireMfaForRoles.includes(user.role),
      mfaBackupCodesRemaining: user.mfa?.enabled ? (user.mfa.backupCodeHashes || []).length : 0,
      stepUpRequiredForRiskyOps: Boolean(user.mfa?.enabled) || sessionPolicy(db).stepUpForRiskyOps,
      sessionId: req.jti || null,
      tenant: (db.tenants || []).find((t) => t.id === user.tenantId) || null,
      branch: (db.branches || []).find((b) => b.id === user.branchId) || null,
    },
  });
});

// ---------- session management ----------
// Clears the browser session cookies. `all: true` additionally revokes every token
// for the account (any other device is signed out on its next request).
router.post('/auth/logout', authRequired, (req, res) => {
  if (req.body?.all === true) {
    updateDB((db) => {
      const u = db.users.find((x) => x.id === req.user.id);
      if (u) u.tokenVersion = (u.tokenVersion || 0) + 1;
    });
  }
  clearSessionCookies(res);
  res.json({ ok: true });
});

// SPA bootstrap: sets/returns the double-submit token for an existing cookie session.
router.get('/auth/csrf', authRequired, (req, res) => {
  const token = crypto.randomBytes(24).toString('hex');
  res.cookie(CSRF_COOKIE, token, {
    httpOnly: false,
    secure: process.env.NODE_ENV === 'production',
    sameSite: process.env.COOKIE_SAMESITE || 'lax',
    path: '/',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
  res.json({ csrfToken: token, header: CSRF_HEADER });
});

// Fresh re-authentication for destructive operations. Password is always required;
// an MFA-enrolled account must also present a TOTP or a backup code.
// Separate bucket: a wrong password here must not lock the account out of login.
const stepUpLimiter = rateLimit({
  windowMs: 10 * 60_000,
  max: 20,
  keyFn: (req) => `stepup:${req.user?.id || req.ip}`,
  message: 'Too many re-authentication attempts. Please wait a few minutes.',
});

router.post('/auth/step-up', authRequired, stepUpLimiter, (req, res) => {
  const db = readDB();
  const user = db.users.find((u) => u.id === req.user.id);
  if (!user) return res.status(401).json({ error: 'User not found.' });
  const password = String(req.body?.password || '');
  if (!password) return res.status(400).json({ error: 'password is required.', code: 'PASSWORD_REQUIRED' });
  if (!bcrypt.compareSync(password, user.password)) {
    res.locals.auditDetail = 'Step-up refused: wrong password';
    return res.status(401).json({ error: 'Password is incorrect.', code: 'INVALID_PASSWORD' });
  }
  if (user.mfa?.enabled) {
    const candidate = String(req.body?.code || '').trim();
    if (!candidate) return res.status(400).json({ error: 'An authenticator or backup code is required.', code: 'MFA_CODE_REQUIRED' });
    let ok = false;
    try {
      const secret = decryptSecret(user.mfa.secretEnc);
      ok = mfa.verifyTotp(secret, candidate);
    } catch { ok = false; }
    if (!ok) {
      const hash = mfa.hashBackupCode(candidate);
      if ((user.mfa.backupCodeHashes || []).includes(hash)) {
        ok = updateDB((d) => {
          const u = d.users.find((x) => x.id === user.id);
          const before = (u.mfa?.backupCodeHashes || []).length;
          u.mfa.backupCodeHashes = (u.mfa?.backupCodeHashes || []).filter((h) => h !== hash);
          u.mfa.lastUsedAt = new Date().toISOString();
          return before !== u.mfa.backupCodeHashes.length;
        });
      }
    }
    if (!ok) {
      res.locals.auditDetail = 'Step-up refused: invalid second factor';
      return res.status(401).json({ error: 'That code is not valid.', code: 'INVALID_CODE' });
    }
  }
  const issued = signStepUp(user, { jti: req.jti || null, purpose: 'risky' });
  res.json({
    stepUpToken: issued.token, expiresAt: issued.expiresAt, purpose: 'risky',
    header: 'X-Step-Up-Token',
    note: 'Valid for 5 minutes and bound to this session; destructive operations accept it once per call.',
  });
});

router.post('/auth/logout-all', authRequired, (req, res) => {
  const revokedRows = sessions.revokeAllForUser(req.user.id);
  updateDB((db) => {
    const u = db.users.find((x) => x.id === req.user.id);
    if (u) u.tokenVersion = (u.tokenVersion || 0) + 1;
  });
  res.json({ ok: true, message: 'All sessions revoked. Please sign in again.', sessionsRevoked: revokedRows });
});

// ---------- password reset ----------
router.post('/auth/forgot-password', passwordLimiter, async (req, res) => {
  const email = String(req.body?.email || '').toLowerCase();
  const generic = { ok: true, message: 'If that address exists, a reset link has been sent.' };
  if (!email) return res.status(400).json({ error: 'Email is required.' });
  const db = readDB();
  const user = db.users.find((u) => u.email.toLowerCase() === email);
  if (!user) return res.json(generic); // no user enumeration

  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  updateDB((d) => {
    d.passwordResets = (d.passwordResets || []).filter((r) => r.userId !== user.id);
    d.passwordResets.push({
      id: uid('pwr'), userId: user.id, tokenHash, used: false,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    });
  });

  const smtp = db.settings?.integrations?.smtp;
  const appUrl = (db.settings?.appUrl || process.env.APP_URL || 'http://localhost:5173').replace(/\/$/, '');
  const resetUrl = `${appUrl}/reset-password?token=${token}`;
  let delivery = { attempted: false, delivered: false };

  if (smtp?.host) {
    delivery.attempted = true;
    try {
      await mailer.send(smtp, {
        to: user.email,
        subject: 'Reset your ISP Arena password',
        text: `Hello ${user.name},\n\nUse this link within 30 minutes to reset your password:\n${resetUrl}\n\nIf you did not request this, ignore this email.`,
      });
      delivery.delivered = true;
    } catch (err) {
      delivery.stage = err.stage;
      delivery.error = err.message;
      updateDB((d) => {
        d.auditLog = d.auditLog || [];
        d.auditLog.unshift({ id: uid('aud'), at: new Date().toISOString(), actor: 'system', action: 'password-reset-email-failed', target: user.email, detail: `${err.stage}: ${err.message}` });
      });
    }
  }

  // Never leak the token in production. In dev/demo we return it so the flow is testable end-to-end.
  const canExposeDevToken = process.env.NODE_ENV !== 'production' && !delivery.delivered;
  if (!canExposeDevToken) return res.json({ ...generic, email: delivery });

  res.json({
    ...generic,
    delivery,
    devToken: token,
    resetUrl,
    note: smtp?.host
      ? 'SMTP delivery failed — dev token returned so the flow stays testable.'
      : 'SMTP not configured — dev token returned for local testing.',
  });
});

router.post('/auth/reset-password', passwordLimiter, (req, res) => {
  const { token, newPassword } = req.body || {};
  if (!token || !newPassword) return res.status(400).json({ error: 'token and newPassword are required.' });
  if (String(newPassword).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  const tokenHash = crypto.createHash('sha256').update(String(token)).digest('hex');
  const db = readDB();
  const reset = (db.passwordResets || []).find((r) => r.tokenHash === tokenHash && !r.used);
  if (!reset) return res.status(400).json({ error: 'Invalid or already used reset token.' });
  if (new Date(reset.expiresAt) < new Date()) return res.status(400).json({ error: 'Reset token has expired.' });

  updateDB((d) => {
    const user = d.users.find((u) => u.id === reset.userId);
    if (!user) return;
    user.password = bcrypt.hashSync(newPassword, 10);
    user.tokenVersion = (user.tokenVersion || 0) + 1; // invalidate existing sessions
    const r = d.passwordResets.find((x) => x.id === reset.id);
    if (r) { r.used = true; r.usedAt = new Date().toISOString(); }
  });
  res.json({ ok: true, message: 'Password updated. Please sign in with your new password.' });
});

// ---------- dashboard ----------
router.get('/dashboard', authRequired, (req, res) => {
  const db = readDB();
  const activeCustomers = db.customers.filter((c) => c.status === 'active').length;
  const totalCustomers = db.customers.length;
  const mrr = db.customers.filter((c) => c.status === 'active').reduce((s, c) => {
    const p = db.plans.find((x) => x.id === c.planId); return s + (p ? p.price : 0);
  }, 0);
  const thisMonth = monthKey(0);
  const monthInvoices = db.invoices.filter((i) => i.month === thisMonth);
  const collected = monthInvoices.reduce((s, i) => s + (i.paidAmount || 0), 0);
  const billed = monthInvoices.reduce((s, i) => s + i.amount, 0);
  const overdue = db.invoices.filter((i) => i.status === 'overdue');
  const overdueAmount = overdue.reduce((s, i) => s + (i.amount - (i.paidAmount || 0)), 0);
  const openTickets = db.tickets.filter((t) => !['resolved', 'closed'].includes(t.status));
  const criticalTickets = openTickets.filter((t) => t.priority === 'critical').length;
  const nodes = db.nodes;
  const avgUptime = nodes.length ? (nodes.reduce((s, n) => s + n.uptime, 0) / nodes.length) : 0;
  const totalCapacity = nodes.reduce((s, n) => s + n.capacity, 0);
  const totalUsed = nodes.reduce((s, n) => s + n.used, 0);

  // revenue last 6 months
  const revenueTrend = [];
  for (let m = 5; m >= 0; m--) {
    const key = monthKey(m);
    const invs = db.invoices.filter((i) => i.month === key);
    revenueTrend.push({ month: key, billed: invs.reduce((s, i) => s + i.amount, 0), collected: invs.reduce((s, i) => s + (i.paidAmount || 0), 0), customers: new Set(invs.map((i) => i.customerId)).size });
  }
  // bandwidth by node
  const bandwidth = nodes.map((n) => ({ name: n.name.split('(')[0].trim(), used: n.used, capacity: n.capacity, pct: Math.round((n.used / n.capacity) * 100) }));
  // plan distribution
  const planDist = db.plans.map((p) => ({ name: p.name, count: db.customers.filter((c) => c.planId === p.id && c.status === 'active').length, revenue: db.customers.filter((c) => c.planId === p.id && c.status === 'active').length * p.price })).filter((x) => x.count > 0);
  // city distribution
  const cityMap = {};
  db.customers.filter((c) => c.status === 'active').forEach((c) => { cityMap[c.city] = (cityMap[c.city] || 0) + 1; });
  const cityDist = Object.entries(cityMap).map(([city, count]) => ({ city, count })).sort((a, b) => b.count - a.count);

  const recentInvoices = [...db.invoices].sort((a, b) => b.issueDate.localeCompare(a.issueDate)).slice(0, 8).map((i) => ({ ...i, customer: db.customers.find((c) => c.id === i.customerId) }));
  const recentTickets = [...db.tickets].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 6).map((t) => ({ ...t, customer: db.customers.find((c) => c.id === t.customerId) }));
  const outages = nodes.filter((n) => n.status !== 'online');

  const leads = db.leads || [];
  const inventory = db.inventory || [];
  const monthExpenses = (db.expenses || []).filter((e) => e.month === thisMonth).reduce((s, e) => s + e.amount, 0);
  const pipelineValue = leads.filter((l) => !['won', 'lost'].includes(l.stage)).reduce((s, l) => s + (l.value || 0), 0);

  res.json({
    kpis: { activeCustomers, totalCustomers, mrr, collected, billed, collectionRate: billed ? Math.round((collected / billed) * 100) : 0, overdueCount: overdue.length, overdueAmount, openTickets: openTickets.length, criticalTickets, avgUptime: Math.round(avgUptime * 100) / 100, totalCapacity, totalUsed, utilization: totalCapacity ? Math.round((totalUsed / totalCapacity) * 100) : 0,
      openLeads: leads.filter((l) => !['won', 'lost'].includes(l.stage)).length, pipelineValue, lowStock: inventory.filter((i) => i.inStock <= i.reorderLevel).length, monthExpenses, netProfit: collected - monthExpenses },
    revenueTrend, bandwidth, planDist, cityDist, recentInvoices, recentTickets, outages,
  });
});

// ---------- customers ----------
router.get('/customers', authRequired, (req, res) => {
  const db = readDB();
  let list = scoped(db.customers, req).map((c) => enrichCustomer(db, c));
  // Portal customers only ever see their own subscriber record.
  if (req.user.role === 'customer') list = list.filter((c) => c.id === req.user.customerId);
  const q = (req.query.q || '').toLowerCase();
  if (q) list = list.filter((c) => c.name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q) || c.phone.includes(q) || c.id.toLowerCase().includes(q));
  if (req.query.status) list = list.filter((c) => c.status === req.query.status);
  if (req.query.city) list = list.filter((c) => c.city === req.query.city);
  if (req.query.planId) list = list.filter((c) => c.planId === req.query.planId);
  list.sort((a, b) => b.joinDate.localeCompare(a.joinDate));
  res.json(paginate(list, req));
});

router.get('/customers/:id', authRequired, (req, res) => {
  const db = readDB();
  const c = db.customers.find((x) => x.id === req.params.id);
  // 404 (not 403) for other tenants/customers so IDs cannot be enumerated
  if (!c || !canAccessCustomer(req, c)) return res.status(404).json({ error: 'Customer not found.' });
  const invoices = db.invoices.filter((i) => i.customerId === c.id).sort((a, b) => b.month.localeCompare(a.month));
  const tickets = db.tickets.filter((t) => t.customerId === c.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const usage = db.usage.find((u) => u.customerId === c.id);
  const payments = db.payments.filter((p) => p.customerId === c.id).sort((a, b) => b.date.localeCompare(a.date));
  res.json({ customer: enrichCustomer(db, c), invoices, tickets, usage: usage || null, payments });
});

router.post('/customers', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.email || !b.phone) return res.status(400).json({ error: 'Name, email and phone required.' });
  const created = updateDB((db) => {
    const id = `cus_${String(db.customers.length + 1).padStart(4, '0')}_${Date.now().toString(36).slice(-3)}`;
    const cust = {
      id, name: b.name, email: b.email, phone: b.phone, cnic: b.cnic || '', city: b.city || 'Karachi',
      area: b.area || '', address: b.address || '', status: b.status || 'pending',
      joinDate: new Date().toISOString().slice(0, 10), planId: b.planId || db.plans[0].id,
      balance: 0, notes: b.notes || '', ...scopeStamp(req),
    };
    db.customers.push(cust);
    db.subscriptions.push({ id: uid('sub'), customerId: id, planId: cust.planId, status: cust.status === 'active' ? 'active' : 'pending', installDate: cust.joinDate, routerModel: b.routerModel || 'TP-Link Archer C6', ipAddress: `10.0.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 250) + 2}`, ontSerial: `ONT${Math.floor(Math.random() * 900000 + 100000)}`, bandwidthUsed: 0 });
    db.usage.push({ id: uid('use'), customerId: id, weekly: [], totalDownload: 0, totalUpload: 0 });
    return cust;
  });
  res.status(201).json(created);
});

const CUSTOMER_EDITABLE = ['name', 'email', 'phone', 'cnic', 'city', 'area', 'address', 'planId', 'status', 'notes', 'discountPercent', 'kycStatus'];

// PPPoE ciphertext and other write-only fields never leave the API.
function sanitizeCustomer(c) {
  if (!c) return c;
  const { pppoeSecretEnc, ...safe } = c;
  return { ...safe, pppoeConfigured: Boolean(pppoeSecretEnc) };
}
const CUSTOMER_STATUSES = ['active', 'pending', 'suspended', 'churned'];

router.put('/customers/:id', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  // Authorize against the stored record before mutating anything.
  const before = readDB();
  const existing = before.customers.find((x) => x.id === req.params.id);
  if (!existing || !canAccessCustomer(req, existing)) return res.status(404).json({ error: 'Customer not found.' });

  const b = req.body || {};
  if (b.status && !CUSTOMER_STATUSES.includes(b.status)) {
    return res.status(400).json({ error: `status must be one of ${CUSTOMER_STATUSES.join(', ')}.` });
  }
  if (b.planId && !before.plans.some((p) => p.id === b.planId)) {
    return res.status(400).json({ error: 'Unknown planId.' });
  }

  const updated = updateDB((db) => {
    const c = db.customers.find((x) => x.id === req.params.id);
    if (!c) return null;
    // Explicit allow-list: tenantId, branchId, balance, id and any other
    // internal fields can never be written through this endpoint.
    CUSTOMER_EDITABLE.forEach((key) => {
      if (b[key] !== undefined) c[key] = b[key];
    });
    const sub = db.subscriptions.find((s) => s.customerId === c.id);
    if (sub) {
      if (b.planId) sub.planId = b.planId;
      if (b.status) sub.status = b.status === 'active' ? 'active' : b.status === 'suspended' ? 'suspended' : b.status === 'churned' ? 'cancelled' : 'pending';
    }
    return c;
  });
  if (!updated) return res.status(404).json({ error: 'Customer not found.' });
  res.json(updated);
});

router.delete('/customers/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const before = readDB();
  const existing = before.customers.find((x) => x.id === req.params.id);
  if (!existing || !canAccessCustomer(req, existing)) return res.status(404).json({ error: 'Customer not found.' });

  // Financial history must survive: refuse hard deletes once money is involved.
  const financial = before.invoices.filter((i) => i.customerId === existing.id).length
    + before.payments.filter((p) => p.customerId === existing.id).length;
  if (financial > 0) {
    return res.status(409).json({
      error: 'Customer has invoices or payments and cannot be deleted. Set status to "churned" to keep the financial history.',
      invoices: before.invoices.filter((i) => i.customerId === existing.id).length,
      payments: before.payments.filter((p) => p.customerId === existing.id).length,
    });
  }

  const ok = updateDB((db) => {
    const idx = db.customers.findIndex((x) => x.id === req.params.id);
    if (idx === -1) return false;
    db.customers.splice(idx, 1);
    db.subscriptions = db.subscriptions.filter((s) => s.customerId !== req.params.id);
    db.tickets = db.tickets.filter((t) => t.customerId !== req.params.id);
    db.jobs = db.jobs.filter((j) => j.customerId !== req.params.id);
    db.usage = db.usage.filter((u) => u.customerId !== req.params.id);
    return true;
  });
  if (!ok) return res.status(404).json({ error: 'Customer not found.' });
  res.json({ ok: true });
});

// ---------- plans ----------
router.get('/plans', authRequired, (req, res) => {
  const db = readDB();
  const list = db.plans.map((p) => ({ ...p, subscribers: db.customers.filter((c) => c.planId === p.id && c.status === 'active').length }));
  res.json(list);
});
router.post('/plans', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.price) return res.status(400).json({ error: 'Name and price required.' });
  const created = updateDB((db) => {
    const plan = { id: uid('pln'), name: b.name, speed: Number(b.speed || 0), upload: Number(b.upload || 0), price: Number(b.price), dataCap: Number(b.dataCap ?? -1), type: b.type || 'home', features: Array.isArray(b.features) ? b.features : [], active: b.active !== false, subscribers: 0 };
    db.plans.push(plan);
    return plan;
  });
  res.status(201).json(created);
});
router.put('/plans/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const updated = updateDB((db) => {
    const p = db.plans.find((x) => x.id === req.params.id);
    if (!p) return null;
    Object.assign(p, req.body || {}); delete p.id; return p;
  });
  if (!updated) return res.status(404).json({ error: 'Plan not found.' });
  res.json(updated);
});
router.delete('/plans/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const ok = updateDB((db) => {
    const idx = db.plans.findIndex((x) => x.id === req.params.id);
    if (idx === -1) return false;
    db.plans.splice(idx, 1); return true;
  });
  if (!ok) return res.status(404).json({ error: 'Plan not found.' });
  res.json({ ok: true });
});

// ---------- subscriptions ----------
router.get('/subscriptions', authRequired, (req, res) => {
  const db = readDB();
  let list = db.subscriptions.map((s) => ({ ...s, customer: db.customers.find((c) => c.id === s.customerId), plan: db.plans.find((p) => p.id === s.planId) }));
  if (req.query.status) list = list.filter((s) => s.status === req.query.status);
  res.json(paginate(list, req));
});
router.post('/subscriptions', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const b = req.body || {};
  if (!b.customerId || !b.planId) return res.status(400).json({ error: 'customerId and planId required.' });
  const created = updateDB((db) => {
    const sub = { id: uid('sub'), customerId: b.customerId, planId: b.planId, status: b.status || 'pending', installDate: b.installDate || new Date().toISOString().slice(0, 10), routerModel: b.routerModel || 'TP-Link Archer C6', ipAddress: b.ipAddress || `10.0.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 250) + 2}`, ontSerial: b.ontSerial || `ONT${Math.floor(Math.random() * 900000 + 100000)}`, bandwidthUsed: 0 };
    db.subscriptions.push(sub);
    const c = db.customers.find((x) => x.id === b.customerId);
    if (c) c.planId = b.planId;
    return sub;
  });
  res.status(201).json(created);
});
router.put('/subscriptions/:id', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const updated = updateDB((db) => {
    const s = db.subscriptions.find((x) => x.id === req.params.id);
    if (!s) return null;
    Object.assign(s, req.body || {}); delete s.id; return s;
  });
  if (!updated) return res.status(404).json({ error: 'Subscription not found.' });
  res.json(updated);
});

// ---------- invoices & payments ----------
router.get('/invoices', authRequired, (req, res) => {
  const db = readDB();
  let list = scoped(db.invoices, req).map((i) => ({ ...i, customer: db.customers.find((c) => c.id === i.customerId), plan: db.plans.find((p) => p.id === i.planId) }));
  if (req.query.status) list = list.filter((i) => i.status === req.query.status);
  if (req.query.month) list = list.filter((i) => i.month === req.query.month);
  if (req.query.customerId) list = list.filter((i) => i.customerId === req.query.customerId);
  const q = (req.query.q || '').toLowerCase();
  if (q) list = list.filter((i) => i.id.toLowerCase().includes(q) || (i.customer && i.customer.name.toLowerCase().includes(q)));
  list.sort((a, b) => b.issueDate.localeCompare(a.issueDate));
  res.json(paginate(list, req));
});

router.post('/invoices/generate', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const { month } = req.body || {};
  const targetMonth = month || monthKey(0);
  const result = updateDB((db) => {
    const active = db.customers.filter((c) => c.status === 'active' && canAccessTenant(req, c));
    let created = 0, skipped = 0;
    active.forEach((c) => {
      const exists = db.invoices.some((i) => i.customerId === c.id && i.month === targetMonth);
      if (exists) { skipped++; return; }
      const plan = db.plans.find((p) => p.id === c.planId);
      const price = plan ? plan.price : 0;
      const billing = db.settings.billing || {};
      const discountPercent = Math.min(100, Math.max(0, Number(c.discountPercent) || 0));
      const taxPercent = Math.max(0, Number(billing.taxPercent) || 0);
      const amount = Math.round(price * (1 - discountPercent / 100) * (1 + taxPercent / 100) * 100) / 100;
      db.invoices.push({
        id: uid('inv'), customerId: c.id, planId: c.planId, month: targetMonth,
        issueDate: `${targetMonth}-05`, dueDate: `${targetMonth}-20`,
        amount, baseAmount: price, discountPercent, taxPercent,
        paidAmount: 0, status: 'pending', method: null,
        createdAt: new Date().toISOString().slice(0, 10), tenantId: recordTenant(c), branchId: c.branchId || null,
      });
      created++;
    });
    return { created, skipped, month: targetMonth };
  });
  res.json(result);
});

router.post('/invoices', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const b = req.body || {};
  if (!b.customerId) return res.status(400).json({ error: 'customerId required.' });
  const before = readDB();
  const target = before.customers.find((x) => x.id === b.customerId);
  if (!target || !canAccessCustomer(req, target)) return res.status(404).json({ error: 'Customer not found.' });
  const amount = Number(b.amount);
  if (b.amount !== undefined && (!Number.isFinite(amount) || amount < 0)) {
    return res.status(400).json({ error: 'amount must be a positive number.' });
  }
  const created = updateDB((db) => {
    const c = db.customers.find((x) => x.id === b.customerId);
    const plan = db.plans.find((p) => p.id === (b.planId || (c && c.planId)));
    const inv = { id: uid('inv'), customerId: b.customerId, planId: b.planId || (c && c.planId), month: b.month || monthKey(0), issueDate: b.issueDate || new Date().toISOString().slice(0, 10), dueDate: b.dueDate || new Date().toISOString().slice(0, 10), amount: b.amount !== undefined ? amount : Number(plan ? plan.price : 0), paidAmount: 0, status: 'pending', method: null, createdAt: new Date().toISOString().slice(0, 10), tenantId: recordTenant(c), branchId: c?.branchId || null };
    db.invoices.push(inv);
    return inv;
  });
  res.status(201).json(created);
});

router.put('/invoices/:id/pay', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const { amount, method } = req.body || {};
  const idempotencyKey = idempotencyKeyOf(req.body);
  if (idempotencyKey?.invalid) return res.status(400).json({ error: 'idempotencyKey must be 8-128 characters (A-Z, 0-9, _ or -).' });
  const before = readDB();
  const existing = before.invoices.find((x) => x.id === req.params.id);
  if (!existing || !canAccessTenant(req, existing)) return res.status(404).json({ error: 'Invoice not found.' });
  if (idempotencyKey) {
    const prior = before.payments.find((p) => p.idempotencyKey === idempotencyKey && p.invoiceId === existing.id);
    if (prior) return res.json({ ...existing, payment: prior, replayed: true });
  }
  if (existing.status === 'paid') return res.status(409).json({ error: 'Invoice is already fully paid.' });

  const outstanding = Math.round((existing.amount - (existing.paidAmount || 0)) * 100) / 100;
  const pay = amount === undefined || amount === null ? outstanding : Number(amount);
  if (!Number.isFinite(pay) || pay <= 0) return res.status(400).json({ error: 'Payment amount must be greater than zero.' });
  if (pay - outstanding > 0.009) return res.status(400).json({ error: `Payment exceeds the outstanding balance of ${outstanding}.` });

  const updated = updateDB((db) => {
    const inv = db.invoices.find((x) => x.id === req.params.id);
    if (!inv) return null;
    // Re-validate inside the write so a concurrent settle cannot be overpaid.
    const remaining = Math.round((inv.amount - (inv.paidAmount || 0)) * 100) / 100;
    if (remaining <= 0) return { conflict: 'paid' };
    if (pay - remaining > 0.009) return { conflict: 'overpay', remaining };
    inv.paidAmount = Math.round(((inv.paidAmount || 0) + pay) * 100) / 100;
    inv.method = method || inv.method || 'Cash';
    inv.status = inv.paidAmount >= inv.amount ? 'paid' : 'pending';
    db.payments.push({ id: uid('pay'), invoiceId: inv.id, customerId: inv.customerId, amount: pay, method: inv.method, date: new Date().toISOString().slice(0, 10), reference: `TXN${Math.floor(Math.random() * 900000 + 100000)}`, tenantId: recordTenant(inv), recordedBy: req.user.id, idempotencyKey: idempotencyKey || undefined });
    return inv;
  });
  if (!updated) return res.status(404).json({ error: 'Invoice not found.' });
  if (updated.conflict === 'paid') return res.status(409).json({ error: 'Invoice is already fully paid.' });
  if (updated.conflict === 'overpay') return res.status(400).json({ error: `Payment exceeds the outstanding balance of ${updated.remaining}.` });
  const reactivation = suspender.maybeReactivateAfterPayment(updated.customerId, req.user.email);
  res.json({ ...updated, autoReactivated: Boolean(reactivation.reactivated) });
});

const INVOICE_EDITABLE = ['amount', 'issueDate', 'dueDate', 'month', 'method', 'status', 'notes'];
const INVOICE_STATUSES = ['pending', 'overdue', 'paid', 'cancelled'];

router.put('/invoices/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const before = readDB();
  const existing = before.invoices.find((x) => x.id === req.params.id);
  if (!existing || !canAccessTenant(req, existing)) return res.status(404).json({ error: 'Invoice not found.' });

  const b = req.body || {};
  if (b.status && !INVOICE_STATUSES.includes(b.status)) return res.status(400).json({ error: 'Invalid invoice status.' });
  if (b.amount !== undefined && (!Number.isFinite(Number(b.amount)) || Number(b.amount) < 0)) return res.status(400).json({ error: 'amount must be a positive number.' });

  const updated = updateDB((db) => {
    const inv = db.invoices.find((x) => x.id === req.params.id);
    if (!inv) return null;
    INVOICE_EDITABLE.forEach((key) => {
      if (b[key] !== undefined) inv[key] = key === 'amount' ? Number(b[key]) : b[key];
    });
    return inv;
  });
  if (!updated) return res.status(404).json({ error: 'Invoice not found.' });
  res.json(updated);
});

router.get('/payments', authRequired, (req, res) => {
  const db = readDB();
  let list = scoped(db.payments, req).map((p) => ({ ...p, customer: db.customers.find((c) => c.id === p.customerId) }));
  if (req.query.customerId) list = list.filter((p) => p.customerId === req.query.customerId);
  list.sort((a, b) => b.date.localeCompare(a.date));
  res.json(paginate(list, req));
});
router.post('/payments', paymentLimiter, authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const b = req.body || {};
  if (!b.invoiceId || !b.amount) return res.status(400).json({ error: 'invoiceId and amount required.' });
  const idempotencyKey = idempotencyKeyOf(b);
  if (idempotencyKey?.invalid) return res.status(400).json({ error: 'idempotencyKey must be 8-128 characters (A-Z, 0-9, _ or -).' });
  const amount = Number(b.amount);
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'amount must be greater than zero.' });

  const preCheck = readDB();
  const targetInvoice = preCheck.invoices.find((x) => x.id === b.invoiceId);
  if (!targetInvoice || !canAccessTenant(req, targetInvoice)) return res.status(404).json({ error: 'Invoice not found.' });
  if (idempotencyKey) {
    const prior = preCheck.payments.find((p) => p.idempotencyKey === idempotencyKey);
    if (prior && prior.invoiceId === b.invoiceId) return res.status(200).json({ ...prior, replayed: true });
  }
  const outstanding = Math.round((targetInvoice.amount - (targetInvoice.paidAmount || 0)) * 100) / 100;
  if (targetInvoice.status === 'paid' || outstanding <= 0) return res.status(409).json({ error: 'Invoice is already fully paid.' });
  if (amount - outstanding > 0.009) return res.status(400).json({ error: `Payment exceeds the outstanding balance of ${outstanding}.` });

  const created = updateDB((db) => {
    const inv = db.invoices.find((x) => x.id === b.invoiceId);
    if (!inv) return { error: 'not_found' };
    if (idempotencyKey) {
      const prior = db.payments.find((p) => p.idempotencyKey === idempotencyKey);
      if (prior) return { replay: prior };
    }
    const remaining = Math.round((inv.amount - (inv.paidAmount || 0)) * 100) / 100;
    if (remaining <= 0) return { error: 'paid' };
    if (amount - remaining > 0.009) return { error: 'overpay', remaining };
    const pay = {
      id: uid('pay'), invoiceId: b.invoiceId, customerId: inv.customerId, amount,
      method: b.method || 'Cash', date: b.date || new Date().toISOString().slice(0, 10),
      reference: b.reference || `TXN${Math.floor(Math.random() * 900000 + 100000)}`,
      tenantId: recordTenant(inv), recordedBy: req.user.id,
      idempotencyKey: idempotencyKey || undefined,
    };
    db.payments.push(pay);
    inv.paidAmount = Math.round(((inv.paidAmount || 0) + pay.amount) * 100) / 100;
    inv.status = inv.paidAmount >= inv.amount ? 'paid' : 'pending';
    return pay;
  });
  if (created?.replay) return res.status(200).json({ ...created.replay, replayed: true });
  if (created?.error === 'not_found') return res.status(404).json({ error: 'Invoice not found.' });
  if (created?.error === 'paid') return res.status(409).json({ error: 'Invoice is already fully paid.' });
  if (created?.error === 'overpay') return res.status(400).json({ error: `Payment exceeds the outstanding balance of ${created.remaining}.` });
  res.status(201).json(created);
});

// ---------- tickets ----------
router.get('/tickets', authRequired, (req, res) => {
  const db = readDB();
  let list = scoped(db.tickets, req).map((t) => ({ ...t, customer: db.customers.find((c) => c.id === t.customerId), assigneeUser: db.users.find((u) => u.id === t.assignee) }));
  if (req.query.status) list = list.filter((t) => t.status === req.query.status);
  if (req.query.priority) list = list.filter((t) => t.priority === req.query.priority);
  if (req.query.customerId) list = list.filter((t) => t.customerId === req.query.customerId);
  const q = (req.query.q || '').toLowerCase();
  if (q) list = list.filter((t) => t.subject.toLowerCase().includes(q) || t.id.toLowerCase().includes(q));
  list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json(paginate(list, req));
});
router.get('/tickets/:id', authRequired, (req, res) => {
  const db = readDB();
  const t = db.tickets.find((x) => x.id === req.params.id);
  if (!t) return res.status(404).json({ error: 'Ticket not found.' });
  const customer = db.customers.find((c) => c.id === t.customerId);
  const allowed = req.user.role === 'customer'
    ? t.customerId === req.user.customerId
    : canAccessTenant(req, t) && (!customer || canAccessTenant(req, customer));
  if (!allowed) return res.status(404).json({ error: 'Ticket not found.' });
  res.json({ ...t, customer });
});
router.post('/tickets', authRequired, (req, res) => {
  const b = req.body || {};
  // A customer can only open tickets for their own account; a spoofed id is a hard error.
  if (req.user.role === 'customer' && b.customerId && b.customerId !== req.user.customerId) {
    return res.status(403).json({ error: 'You can only open tickets for your own account.' });
  }
  const customerId = req.user.role === 'customer' ? req.user.customerId : b.customerId;
  if (!b.subject || !customerId) return res.status(400).json({ error: 'subject and customerId required.' });
  const before = readDB();
  const customer = before.customers.find((c) => c.id === customerId);
  if (!customer || !canAccessCustomer(req, customer)) return res.status(404).json({ error: 'Customer not found.' });
  const created = updateDB((db) => {
    const priority = SLA_HOURS[b.priority] ? b.priority : 'medium';
    const sla = slaDueAt(priority);
    const t = {
      id: uid('tkt'), customerId, subject: b.subject, category: b.category || 'General',
      priority, status: 'open', assignee: b.assignee || null,
      slaDueAt: sla.dueAt, slaHours: sla.hours, slaBreached: false,
      createdAt: new Date().toISOString().slice(0, 10), updatedAt: new Date().toISOString().slice(0, 10),
      description: b.description || '', messages: [{ from: req.user.role === 'customer' ? 'customer' : 'support', text: b.description || b.subject, date: new Date().toISOString().slice(0, 10) }],
      tenantId: recordTenant(customer), branchId: customer.branchId || null,
    };
    db.tickets.push(t);
    return t;
  });
  res.status(201).json(created);
});
// First-response targets used for SLA tracking (hours from creation).
const SLA_HOURS = { urgent: 2, high: 4, medium: 12, normal: 24, low: 72 };
function slaDueAt(priority, from = new Date()) {
  const hours = SLA_HOURS[priority] || SLA_HOURS.normal;
  return { dueAt: new Date(from.getTime() + hours * 3600_000).toISOString(), hours };
}

const TICKET_EDITABLE = ['subject', 'category', 'priority', 'status', 'assignee', 'description'];
const TICKET_STATUSES = ['open', 'in-progress', 'pending', 'resolved', 'closed'];

router.put('/tickets/:id', authRequired, requireRole('admin', 'manager', 'support', 'technician'), (req, res) => {
  const before = readDB();
  const existing = before.tickets.find((x) => x.id === req.params.id);
  if (!existing || !canAccessTenant(req, existing)) return res.status(404).json({ error: 'Ticket not found.' });

  const b = req.body || {};
  if (b.status && !TICKET_STATUSES.includes(b.status)) return res.status(400).json({ error: 'Invalid ticket status.' });
  if (b.priority && !['low', 'medium', 'high', 'urgent'].includes(b.priority)) return res.status(400).json({ error: 'Invalid priority.' });

  const updated = updateDB((db) => {
    const t = db.tickets.find((x) => x.id === req.params.id);
    if (!t) return null;
    TICKET_EDITABLE.forEach((key) => {
      if (b[key] !== undefined) t[key] = b[key];
    });
    t.updatedAt = new Date().toISOString().slice(0, 10);
    return t;
  });
  if (!updated) return res.status(404).json({ error: 'Ticket not found.' });
  res.json(updated);
});
router.post('/tickets/:id/message', authRequired, (req, res) => {
  const { text } = req.body || {};
  if (!text) return res.status(400).json({ error: 'text required.' });
  const before = readDB();
  const ticket = before.tickets.find((x) => x.id === req.params.id);
  const allowed = ticket && (req.user.role === 'customer'
    ? ticket.customerId === req.user.customerId
    : canAccessTenant(req, ticket));
  if (!allowed) return res.status(404).json({ error: 'Ticket not found.' });
  const updated = updateDB((db) => {
    const t = db.tickets.find((x) => x.id === req.params.id);
    if (!t) return null;
    t.messages = t.messages || [];
    t.messages.push({ from: req.user.role === 'customer' ? 'customer' : 'support', text, date: new Date().toISOString().slice(0, 10) });
    t.updatedAt = new Date().toISOString().slice(0, 10);
    return t;
  });
  if (!updated) return res.status(404).json({ error: 'Ticket not found.' });
  res.json(updated);
});

// ---------- network ----------
router.get('/network/nodes', authRequired, (req, res) => {
  const db = readDB();
  res.json(scoped(db.nodes, req));
});
router.post('/network/nodes', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const b = req.body || {};
  if (!b.name) return res.status(400).json({ error: 'name required.' });
  const created = updateDB((db) => {
    const n = { id: uid('nod'), name: b.name, city: b.city || 'Karachi', type: b.type || 'POP', capacity: Number(b.capacity || 5), used: Number(b.used || 0), status: b.status || 'online', uptime: Number(b.uptime || 99.9), customers: Number(b.customers || 0), lastCheck: new Date().toISOString() };
    db.nodes.push(n);
    return n;
  });
  res.status(201).json(created);
});
router.put('/network/nodes/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const updated = updateDB((db) => {
    const n = db.nodes.find((x) => x.id === req.params.id);
    if (!n) return null;
    Object.assign(n, req.body || {}); delete n.id;
    n.lastCheck = new Date().toISOString();
    return n;
  });
  if (!updated) return res.status(404).json({ error: 'Node not found.' });
  res.json(updated);
});
router.delete('/network/nodes/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const ok = updateDB((db) => {
    const idx = db.nodes.findIndex((x) => x.id === req.params.id);
    if (idx === -1) return false;
    db.nodes.splice(idx, 1); return true;
  });
  if (!ok) return res.status(404).json({ error: 'Node not found.' });
  res.json({ ok: true });
});
router.get('/network/stats', authRequired, (req, res) => {
  const db = readDB();
  const nodes = db.nodes;
  const totalCapacity = nodes.reduce((s, n) => s + n.capacity, 0);
  const totalUsed = nodes.reduce((s, n) => s + n.used, 0);
  res.json({
    totalNodes: nodes.length,
    online: nodes.filter((n) => n.status === 'online').length,
    degraded: nodes.filter((n) => n.status === 'degraded').length,
    offline: nodes.filter((n) => n.status === 'offline').length,
    avgUptime: nodes.length ? Math.round((nodes.reduce((s, n) => s + n.uptime, 0) / nodes.length) * 100) / 100 : 0,
    totalCapacity, totalUsed,
    utilization: totalCapacity ? Math.round((totalUsed / totalCapacity) * 100) : 0,
    totalCustomers: nodes.reduce((s, n) => s + (n.customers || 0), 0),
  });
});

// ---------- jobs ----------
router.get('/jobs', authRequired, (req, res) => {
  const db = readDB();
  let list = scoped(db.jobs, req).map((j) => ({ ...j, customer: db.customers.find((c) => c.id === j.customerId), technician: db.users.find((u) => u.id === j.technicianId) }));
  if (req.query.status) list = list.filter((j) => j.status === req.query.status);
  if (req.query.technicianId) list = list.filter((j) => j.technicianId === req.query.technicianId);
  list.sort((a, b) => a.date.localeCompare(b.date));
  res.json(paginate(list, req));
});
router.post('/jobs', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const b = req.body || {};
  if (!b.title) return res.status(400).json({ error: 'title required.' });
  if (b.customerId) {
    const customer = readDB().customers.find((c) => c.id === b.customerId);
    if (!customer || !canAccessCustomer(req, customer)) return res.status(404).json({ error: 'Customer not found.' });
  }
  const created = updateDB((db) => {
    const j = { id: uid('job'), title: b.title, customerId: b.customerId || null, technicianId: b.technicianId || null, type: b.type || 'installation', status: b.status || 'scheduled', date: b.date || new Date().toISOString().slice(0, 10), priority: b.priority || 'medium', notes: b.notes || '', ...scopeStamp(req) };
    db.jobs.push(j);
    return j;
  });
  res.status(201).json(created);
});
const JOB_EDITABLE = ['title', 'customerId', 'technicianId', 'type', 'status', 'date', 'priority', 'notes'];
const JOB_STATUSES = ['scheduled', 'in-progress', 'completed', 'cancelled'];

router.put('/jobs/:id', authRequired, requireRole('admin', 'manager', 'support', 'technician'), (req, res) => {
  const before = readDB();
  const existing = before.jobs.find((x) => x.id === req.params.id);
  if (!existing || !canAccessTenant(req, existing)) return res.status(404).json({ error: 'Job not found.' });
  const b = req.body || {};
  if (b.status && !JOB_STATUSES.includes(b.status)) return res.status(400).json({ error: 'Invalid job status.' });
  const updated = updateDB((db) => {
    const j = db.jobs.find((x) => x.id === req.params.id);
    if (!j) return null;
    JOB_EDITABLE.forEach((key) => {
      if (b[key] !== undefined) j[key] = b[key];
    });
    return j;
  });
  if (!updated) return res.status(404).json({ error: 'Job not found.' });
  res.json(updated);
});
router.delete('/jobs/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const existing = readDB().jobs.find((x) => x.id === req.params.id);
  if (!existing || !canAccessTenant(req, existing)) return res.status(404).json({ error: 'Job not found.' });
  const ok = updateDB((db) => {
    const idx = db.jobs.findIndex((x) => x.id === req.params.id);
    if (idx === -1) return false;
    db.jobs.splice(idx, 1); return true;
  });
  if (!ok) return res.status(404).json({ error: 'Job not found.' });
  res.json({ ok: true });
});

// ---------- reports ----------
router.get('/reports', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  const active = db.customers.filter((c) => c.status === 'active');
  const mrr = active.reduce((s, c) => { const p = db.plans.find((x) => x.id === c.planId); return s + (p ? p.price : 0); }, 0);
  const arpu = active.length ? Math.round(mrr / active.length) : 0;
  const churned = db.customers.filter((c) => c.status === 'churned').length;
  const churnRate = db.customers.length ? Math.round((churned / db.customers.length) * 1000) / 10 : 0;
  const revenueByMonth = [];
  for (let m = 5; m >= 0; m--) {
    const key = monthKey(m);
    const invs = db.invoices.filter((i) => i.month === key);
    revenueByMonth.push({ month: key, billed: invs.reduce((s, i) => s + i.amount, 0), collected: invs.reduce((s, i) => s + (i.paidAmount || 0), 0), overdue: invs.filter((i) => i.status === 'overdue').length });
  }
  const revenueByPlan = db.plans.map((p) => ({ plan: p.name, customers: active.filter((c) => c.planId === p.id).length, revenue: active.filter((c) => c.planId === p.id).length * p.price })).filter((x) => x.customers > 0).sort((a, b) => b.revenue - a.revenue);
  const revenueByCity = {};
  active.forEach((c) => { const p = db.plans.find((x) => x.id === c.planId); revenueByCity[c.city] = (revenueByCity[c.city] || 0) + (p ? p.price : 0); });
  const cityRevenue = Object.entries(revenueByCity).map(([city, revenue]) => ({ city, revenue })).sort((a, b) => b.revenue - a.revenue);
  const paymentMethods = {};
  db.payments.forEach((p) => { paymentMethods[p.method] = (paymentMethods[p.method] || 0) + p.amount; });
  const ticketByStatus = {};
  db.tickets.forEach((t) => { ticketByStatus[t.status] = (ticketByStatus[t.status] || 0) + 1; });
  const ticketByCategory = {};
  db.tickets.forEach((t) => { ticketByCategory[t.category] = (ticketByCategory[t.category] || 0) + 1; });
  const totalBilled = db.invoices.reduce((s, i) => s + i.amount, 0);
  const totalCollected = db.invoices.reduce((s, i) => s + (i.paidAmount || 0), 0);

  // ---- profit & loss ----
  const expenses = db.expenses || [];
  const pnl = [];
  for (let m = 5; m >= 0; m--) {
    const key = monthKey(m);
    const collectedMonth = db.invoices.filter((i) => i.month === key).reduce((s, i) => s + (i.paidAmount || 0), 0);
    const expenseMonth = expenses.filter((e) => e.month === key).reduce((s, e) => s + e.amount, 0);
    pnl.push({ month: key, revenue: collectedMonth, expenses: expenseMonth, profit: collectedMonth - expenseMonth });
  }
  const expenseByCategory = {};
  expenses.forEach((e) => { expenseByCategory[e.category] = (expenseByCategory[e.category] || 0) + e.amount; });
  const expenseCategories = Object.entries(expenseByCategory).map(([category, amount]) => ({ category, amount })).sort((a, b) => b.amount - a.amount);
  const thisMonthKey = monthKey(0);
  const monthRevenue = pnl[pnl.length - 1]?.revenue || 0;
  const monthExpenses = pnl[pnl.length - 1]?.expenses || 0;
  const totalExpenses = expenses.reduce((s, e) => s + e.amount, 0);

  // ---- sales pipeline ----
  const leads = db.leads || [];
  const pipeline = ['new', 'contacted', 'survey', 'proposal', 'won', 'lost'].map((stage) => ({
    stage,
    count: leads.filter((l) => l.stage === stage).length,
    value: leads.filter((l) => l.stage === stage).reduce((s, l) => s + (l.value || 0), 0),
  }));
  const wonLeads = leads.filter((l) => l.stage === 'won').length;
  const conversionRate = leads.length ? Math.round((wonLeads / leads.length) * 1000) / 10 : 0;

  res.json({
    mrr, arpu, churnRate, churned, activeCount: active.length,
    revenueByMonth, revenueByPlan, cityRevenue, paymentMethods, ticketByStatus, ticketByCategory,
    totalBilled, totalCollected, collectionRate: totalBilled ? Math.round((totalCollected / totalBilled) * 100) : 0,
    pnl, expenseCategories, monthRevenue, monthExpenses,
    netProfit: monthRevenue - monthExpenses,
    profitMargin: monthRevenue ? Math.round(((monthRevenue - monthExpenses) / monthRevenue) * 1000) / 10 : 0,
    totalExpenses, pipeline, conversionRate, leadsTotal: leads.length,
    inventory: (() => {
      const items = db.inventory || [];
      return { skus: items.length, stockValue: items.reduce((s, i) => s + i.inStock * i.cost, 0), lowStock: items.filter((i) => i.inStock <= i.reorderLevel).length };
    })(),
    thisMonthKey,
  });
});

// ---------- usage ----------
router.get('/usage/:customerId', authRequired, (req, res) => {
  const db = readDB();
  if (req.user.role === 'customer' && req.user.customerId !== req.params.customerId) return res.status(403).json({ error: 'Forbidden.' });
  const u = db.usage.find((x) => x.customerId === req.params.customerId);
  const c = db.customers.find((x) => x.id === req.params.customerId);
  const plan = c ? db.plans.find((p) => p.id === c.planId) : null;
  res.json({ usage: u || null, customer: c || null, plan });
});
router.get('/usage', authRequired, (req, res) => {
  const db = readDB();
  const list = db.usage.map((u) => ({ ...u, customer: db.customers.find((c) => c.id === u.customerId), plan: db.plans.find((p) => p.id === (db.customers.find((c) => c.id === u.customerId) || {}).planId) }));
  res.json(paginate(list, req));
});

// ---------- notifications ----------
router.get('/notifications', authRequired, (req, res) => {
  const db = readDB();
  res.json([...db.notifications].sort((a, b) => b.date.localeCompare(a.date)));
});
router.post('/notifications', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const b = req.body || {};
  const created = updateDB((db) => {
    const n = { id: uid('ntf'), title: b.title || 'Notification', message: b.message || '', type: b.type || 'info', read: false, date: new Date().toISOString() };
    db.notifications.push(n);
    return n;
  });
  res.status(201).json(created);
});
router.put('/notifications/:id/read', authRequired, (req, res) => {
  updateDB((db) => { const n = db.notifications.find((x) => x.id === req.params.id); if (n) n.read = true; });
  res.json({ ok: true });
});
router.put('/notifications/read-all', authRequired, (req, res) => {
  updateDB((db) => { db.notifications.forEach((n) => (n.read = true)); });
  res.json({ ok: true });
});
router.delete('/notifications/:id', authRequired, (req, res) => {
  updateDB((db) => { db.notifications = db.notifications.filter((x) => x.id !== req.params.id); });
  res.json({ ok: true });
});

// ---------- users ----------
router.get('/users', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  // Tenant admins see their own staff only; super admins see the platform.
  const visible = scoped(db.users, req);
  res.json(visible.map(({ password, ...u }) => u));
});
const ASSIGNABLE_ROLES = ['admin', 'manager', 'support', 'technician', 'customer'];
router.post('/users', authRequired, requireRole('admin'), (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.email || !b.password || !b.role) return res.status(400).json({ error: 'name, email, password, role required.' });
  if (!ASSIGNABLE_ROLES.includes(b.role)) {
    return res.status(403).json({ error: 'Only a platform owner can create super admins.' });
  }
  const created = updateDB((db) => {
    if (db.users.some((u) => u.email.toLowerCase() === b.email.toLowerCase())) return null;
    const u = {
      id: uid('usr'), name: b.name, email: b.email, password: bcrypt.hashSync(b.password, 10), role: b.role,
      avatar: b.name.split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase(),
      customerId: b.customerId || null, active: true, createdAt: new Date().toISOString().slice(0, 10),
      // A tenant admin can only create staff inside their own tenant.
      tenantId: req.user.role === 'super_admin' ? (b.tenantId || req.user.tenantId || 'tnt_default') : (req.user.tenantId || 'tnt_default'),
      branchId: b.branchId || req.user.branchId || 'brn_main',
      permissions: Array.isArray(b.permissions) ? b.permissions : [],
      deniedPermissions: Array.isArray(b.deniedPermissions) ? b.deniedPermissions : [],
      tokenVersion: 0,
    };
    db.users.push(u);
    const { password, ...safe } = u;
    return safe;
  });
  if (!created) return res.status(400).json({ error: 'Email already exists.' });
  res.status(201).json(created);
});
const USER_EDITABLE = ['name', 'email', 'avatar', 'active', 'branchId', 'permissions', 'deniedPermissions', 'customerId', 'notes'];
const USER_ADMIN_ONLY = ['role', 'tenantId'];

router.put('/users/:id', authRequired, requireRole('admin'), requireStepUp('staff_privilege'), (req, res) => {
  const before = readDB();
  const target = before.users.find((x) => x.id === req.params.id);
  if (!target) return res.status(404).json({ error: 'User not found.' });
  if (!canAccessTenant(req, target)) return res.status(404).json({ error: 'User not found.' });

  const b = req.body || {};
  if (b.role !== undefined && !ASSIGNABLE_ROLES.includes(b.role)) {
    return res.status(403).json({ error: 'Only a platform owner can assign that role.' });
  }
  if (b.tenantId !== undefined && b.tenantId !== target.tenantId && req.user.role !== 'super_admin') {
    return res.status(403).json({ error: 'Only a platform owner can move staff between tenants.' });
  }
  if (b.tokenVersion !== undefined || b.password !== undefined) {
    return res.status(400).json({ error: 'tokenVersion and password cannot be set here. Use the reset-password flow.' });
  }

  const updated = updateDB((db) => {
    const u = db.users.find((x) => x.id === req.params.id);
    if (!u) return null;
    for (const key of USER_EDITABLE) if (b[key] !== undefined) u[key] = b[key];
    for (const key of USER_ADMIN_ONLY) {
      if (b[key] === undefined) continue;
      if (req.user.role !== 'super_admin' && key === 'tenantId') continue;
      u[key] = b[key];
    }
    const { password: _p, ...safe } = u;
    return safe;
  });
  if (!updated) return res.status(404).json({ error: 'User not found.' });
  res.json(updated);
});

// ---------- settings ----------
router.get('/settings', authRequired, (req, res) => {
  const db = readDB();
  res.json(db.settings);
});
router.put('/settings', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const updated = updateDB((db) => { Object.assign(db.settings, req.body || {}); return db.settings; });
  res.json(updated);
});

// ---------- customer portal ----------
router.get('/portal/me', authRequired, (req, res) => {
  if (req.user.role !== 'customer') return res.status(403).json({ error: 'Customer role required.' });
  const db = readDB();
  const c = db.customers.find((x) => x.id === req.user.customerId);
  if (!c) return res.status(404).json({ error: 'Customer profile not found.' });
  const invoices = db.invoices.filter((i) => i.customerId === c.id).sort((a, b) => b.month.localeCompare(a.month));
  const tickets = db.tickets.filter((t) => t.customerId === c.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const usage = db.usage.find((u) => u.customerId === c.id);
  const sub = db.subscriptions.find((s) => s.customerId === c.id);
  const plan = db.plans.find((p) => p.id === c.planId);
  const { pppoeSecretEnc, ...customer } = c;
  res.json({ customer: { ...customer, pppoeConfigured: Boolean(pppoeSecretEnc) }, invoices, tickets, usage: usage || null, subscription: sub || null, plan });
});
router.post('/portal/pay', authRequired, (req, res) => {
  if (req.user.role !== 'customer') return res.status(403).json({ error: 'Customer role required.' });
  const { invoiceId, method } = req.body || {};
  const updated = updateDB((db) => {
    const inv = db.invoices.find((x) => x.id === invoiceId && x.customerId === req.user.customerId);
    if (!inv) return null;
    const pay = inv.amount - (inv.paidAmount || 0);
    inv.paidAmount = inv.amount;
    inv.status = 'paid';
    inv.method = method || 'JazzCash';
    db.payments.push({ id: uid('pay'), invoiceId: inv.id, customerId: inv.customerId, amount: pay, method: inv.method, date: new Date().toISOString().slice(0, 10), reference: `TXN${Math.floor(Math.random() * 900000 + 100000)}` });
    return inv;
  });
  if (!updated) return res.status(404).json({ error: 'Invoice not found.' });
  const reactivation = suspender.maybeReactivateAfterPayment(updated.customerId, req.user.email);
  res.json({ ...updated, autoReactivated: Boolean(reactivation.reactivated) });
});
router.post('/portal/tickets', authRequired, (req, res) => {
  if (req.user.role !== 'customer') return res.status(403).json({ error: 'Customer role required.' });
  const b = req.body || {};
  if (!b.subject) return res.status(400).json({ error: 'subject required.' });
  const created = updateDB((db) => {
    const portalCustomer = db.customers.find((c) => c.id === req.user.customerId);
    const t = { id: uid('tkt'), customerId: req.user.customerId, subject: b.subject, category: b.category || 'General', priority: b.priority || 'medium', status: 'open', assignee: null, createdAt: new Date().toISOString().slice(0, 10), updatedAt: new Date().toISOString().slice(0, 10), description: b.description || '', messages: [{ from: 'customer', text: b.description || b.subject, date: new Date().toISOString().slice(0, 10) }], tenantId: recordTenant(portalCustomer), branchId: portalCustomer?.branchId || null };
    db.tickets.push(t);
    return t;
  });
  res.status(201).json(created);
});

// ---------- account / profile ----------
router.put('/auth/profile', authRequired, (req, res) => {
  const { name, email } = req.body || {};
  const updated = updateDB((db) => {
    const u = db.users.find((x) => x.id === req.user.id);
    if (!u) return null;
    if (email && db.users.some((x) => x.id !== u.id && x.email.toLowerCase() === String(email).toLowerCase())) return { conflict: true };
    if (name) { u.name = name; u.avatar = name.split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase(); }
    if (email) u.email = email;
    const { password, ...safe } = u;
    return safe;
  });
  if (!updated) return res.status(404).json({ error: 'User not found.' });
  if (updated.conflict) return res.status(400).json({ error: 'That email is already in use.' });
  res.json(updated);
});

router.post('/auth/change-password', authRequired, (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!currentPassword || !newPassword) return res.status(400).json({ error: 'Current and new password required.' });
  if (String(newPassword).length < 6) return res.status(400).json({ error: 'New password must be at least 6 characters.' });
  const db = readDB();
  const user = db.users.find((u) => u.id === req.user.id);
  if (!user || !bcrypt.compareSync(currentPassword, user.password)) return res.status(400).json({ error: 'Current password is incorrect.' });
  updateDB((d) => { const u = d.users.find((x) => x.id === req.user.id); u.password = bcrypt.hashSync(newPassword, 10); });
  res.json({ ok: true });
});

// ---------- bulk customer actions ----------
router.post('/customers/bulk', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const { ids, action } = req.body || {};
  if (!Array.isArray(ids) || ids.length === 0) return res.status(400).json({ error: 'ids array required.' });
  if (!['activate', 'suspend', 'delete', 'invoice'].includes(action)) return res.status(400).json({ error: 'Unknown bulk action.' });

  const result = updateDB((db) => {
    let affected = 0;
    let skipped = 0;
    ids.forEach((id) => {
      const c = db.customers.find((x) => x.id === id);
      if (!c || !canAccessCustomer(req, c)) { skipped += 1; return; }
      if (action === 'delete') {
        // Bulk delete must never destroy financial history.
        const financial = db.invoices.some((i) => i.customerId === id) || db.payments.some((p) => p.customerId === id);
        if (financial) { skipped += 1; return; }
        db.customers = db.customers.filter((x) => x.id !== id);
        db.subscriptions = db.subscriptions.filter((s) => s.customerId !== id);
      } else if (action === 'invoice') {
        const month = monthKey(0);
        if (db.invoices.some((i) => i.customerId === id && i.month === month)) return;
        const plan = db.plans.find((p) => p.id === c.planId);
        db.invoices.push({ id: uid('inv'), customerId: id, planId: c.planId, month, issueDate: `${month}-05`, dueDate: `${month}-20`, amount: plan ? plan.price : 0, paidAmount: 0, status: 'pending', method: null, createdAt: new Date().toISOString().slice(0, 10) });
      } else {
        c.status = action === 'activate' ? 'active' : 'suspended';
        const sub = db.subscriptions.find((s) => s.customerId === id);
        if (sub) sub.status = action === 'activate' ? 'active' : 'suspended';
      }
      affected++;
    });
    return { affected, skipped, action };
  });
  res.json(result);
});

// ---------- invoice detail / reminders ----------
router.get('/invoices/:id', authRequired, (req, res) => {
  const db = readDB();
  const inv = db.invoices.find((x) => x.id === req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invoice not found.' });
  if (req.user.role === 'customer' && inv.customerId !== req.user.customerId) return res.status(404).json({ error: 'Invoice not found.' });
  if (req.user.role !== 'customer' && !canAccessTenant(req, inv)) return res.status(404).json({ error: 'Invoice not found.' });
  res.json({
    invoice: inv,
    customer: db.customers.find((c) => c.id === inv.customerId),
    plan: db.plans.find((p) => p.id === inv.planId),
    subscription: db.subscriptions.find((s) => s.customerId === inv.customerId),
    payments: db.payments.filter((p) => p.invoiceId === inv.id),
    settings: db.settings,
  });
});

router.post('/invoices/remind', authRequired, requireRole('admin', 'manager', 'support'), async (req, res) => {
  const { ids, channel = 'sms' } = req.body || {};
  const db = readDB();
  const smtp = db.settings?.integrations?.smtp;
  const wanted = Array.isArray(ids) && ids.length ? ids : null;
  const targets = (wanted ? db.invoices.filter((i) => wanted.includes(i.id)) : db.invoices.filter((i) => i.status === 'overdue'))
    .filter((i) => i.status !== 'paid' && canAccessTenant(req, i));

  // Bounded delivery: never hold an HTTP request open for N × SMTP timeout.
  const MAX_EMAILS = 25;
  const CONCURRENCY = 3;
  const emailResult = { attempted: 0, delivered: 0, failed: [], skipped: 0 };
  const outcomes = new Map();

  if (smtp?.host) {
    const queue = targets.filter((inv) => db.customers.find((c) => c.id === inv.customerId)?.email).slice(0, MAX_EMAILS);
    emailResult.skipped = targets.length - queue.length;
    let cursor = 0;
    const worker = async () => {
      while (cursor < queue.length) {
        const inv = queue[cursor++];
        const customer = db.customers.find((c) => c.id === inv.customerId);
        emailResult.attempted += 1;
        try {
          await mailer.send({ ...smtp, timeout: Math.min(Number(smtp.timeout || 10000), 8000) }, {
            to: customer.email,
            subject: `Payment reminder — invoice ${inv.id}`,
            text: `Dear ${customer.name},\n\nInvoice ${inv.id} for ${inv.month} is overdue. Outstanding: ${inv.amount - (inv.paidAmount || 0)}.\nPlease settle to avoid service suspension.\n\n${db.settings.companyName}`,
          });
          emailResult.delivered += 1;
          outcomes.set(inv.id, 'email-sent');
        } catch (err) {
          emailResult.failed.push({ invoiceId: inv.id, error: err.message, stage: err.stage });
          outcomes.set(inv.id, 'email-failed');
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
  }

  // SMS / WhatsApp delivery (only when the selected channel is configured with real credentials).
  const channelResult = { attempted: 0, delivered: 0, failed: [], skipped: 0 };
  if (channel === 'sms' || channel === 'whatsapp') {
    const adapter = channel === 'sms' ? smsTransport : whatsappTransport;
    const cfg = channel === 'sms' ? db.settings?.integrations?.sms : db.settings?.integrations?.whatsapp;
    if (adapter.isConfigured(cfg)) {
      const queue = targets
        .map((inv) => ({ inv, customer: db.customers.find((c) => c.id === inv.customerId) }))
        .filter((x) => x.customer?.phone)
        .slice(0, MAX_EMAILS);
      channelResult.skipped = targets.length - queue.length;
      let cursor = 0;
      const worker = async () => {
        while (cursor < queue.length) {
          const { inv, customer } = queue[cursor++];
          channelResult.attempted += 1;
          try {
            await adapter.send(cfg, {
              to: customer.phone,
              text: `Dear ${customer.name}, invoice ${inv.id} for ${inv.month} is overdue (${inv.amount - (inv.paidAmount || 0)} outstanding). Please pay to avoid suspension.`,
            });
            channelResult.delivered += 1;
            outcomes.set(inv.id, `${channel}-sent`);
          } catch (err) {
            channelResult.failed.push({ invoiceId: inv.id, error: err.message, stage: err.stage });
            outcomes.set(inv.id, `${channel}-failed`);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));
    }
  }

  const result = updateDB((d) => {
    d.reminders = d.reminders || [];
    let logged = 0;
    targets.forEach((inv) => {
      const customer = d.customers.find((c) => c.id === inv.customerId);
      const due = inv.amount - (inv.paidAmount || 0);
      d.reminders.push({
        id: uid('rmd'), invoiceId: inv.id, customerId: inv.customerId, channel,
        amount: due, sentAt: new Date().toISOString(), sentBy: req.user.id,
        // `logged` means the reminder is recorded internally; only email can claim delivery.
        delivery: outcomes.get(inv.id) || (channel === 'email' ? 'email-not-attempted' : 'logged'),
        message: `Dear ${customer?.name || 'customer'}, your invoice ${inv.id} of Rs ${due} is overdue. Please pay to avoid disconnection.`,
      });
      if (d.notifications.length < 200) {
        const via = channel.toUpperCase();
        const delivery = outcomes.get(inv.id);
        const sent = Boolean(delivery && delivery.endsWith('-sent'));
        const failed = Boolean(delivery && delivery.endsWith('-failed'));
        d.notifications.unshift({
          id: uid('ntf'),
          title: `Reminder ${sent ? 'sent' : 'recorded'} for ${customer?.name || 'customer'}`,
          message: failed
            ? `${via} delivery failed for invoice ${inv.id} (${inv.month}) — see reminder log.`
            : `${via} reminder for invoice ${inv.id} (${inv.month}).`,
          type: 'billing', read: false, date: new Date().toISOString(),
        });
      }
      logged += 1;
    });
    return { sent: logged, channel };
  });

  res.json({ ...result, email: emailResult, channelDelivery: channelResult });
});

router.get('/reminders', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const db = readDB();
  const list = (db.reminders || []).map((r) => ({ ...r, customer: db.customers.find((c) => c.id === r.customerId) })).reverse();
  res.json(paginate(list, req));
});

// ---------- inventory ----------
router.get('/inventory', authRequired, (req, res) => {
  const db = readDB();
  let list = db.inventory || [];
  if (req.query.category) list = list.filter((i) => i.category === req.query.category);
  const q = (req.query.q || '').toLowerCase();
  if (q) list = list.filter((i) => i.name.toLowerCase().includes(q) || i.sku.toLowerCase().includes(q));
  res.json(paginate(list, { query: { ...req.query, limit: req.query.limit || '50' } }));
});

router.get('/inventory/stats', authRequired, (req, res) => {
  const db = readDB();
  const items = db.inventory || [];
  const stockValue = items.reduce((s, i) => s + i.inStock * i.cost, 0);
  const totalValue = items.reduce((s, i) => s + i.total * i.cost, 0);
  const lowStock = items.filter((i) => i.inStock <= i.reorderLevel).length;
  const byCategory = {};
  items.forEach((i) => { byCategory[i.category] = (byCategory[i.category] || 0) + i.inStock; });
  res.json({
    skus: items.length,
    totalUnits: items.reduce((s, i) => s + i.total, 0),
    inStock: items.reduce((s, i) => s + i.inStock, 0),
    assigned: items.reduce((s, i) => s + i.assigned, 0),
    stockValue, totalValue, lowStock,
    byCategory: Object.entries(byCategory).map(([category, units]) => ({ category, units })),
  });
});

router.post('/inventory', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.category) return res.status(400).json({ error: 'name and category required.' });
  const created = updateDB((db) => {
    db.inventory = db.inventory || [];
    const total = Number(b.total || 0);
    const item = {
      id: uid('itm'), name: b.name, category: b.category,
      sku: b.sku || `ISP-${String(b.category).toUpperCase().slice(0, 3)}-${Math.floor(Math.random() * 9000 + 1000)}`,
      total, assigned: 0, inStock: total, cost: Number(b.cost || 0),
      location: b.location || 'Central Warehouse Karachi', supplier: b.supplier || '',
      reorderLevel: Number(b.reorderLevel || 5), updatedAt: new Date().toISOString().slice(0, 10),
      ...scopeStamp(req),
    };
    db.inventory.push(item);
    return item;
  });
  res.status(201).json(created);
});

router.put('/inventory/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const updated = updateDB((db) => {
    const item = (db.inventory || []).find((x) => x.id === req.params.id);
    if (!item) return null;
    const { total, assigned } = req.body || {};
    Object.assign(item, req.body || {});
    if (total !== undefined) item.total = Number(total);
    if (assigned !== undefined) item.assigned = Number(assigned);
    item.inStock = Math.max(0, Number(item.total) - Number(item.assigned || 0));
    item.updatedAt = new Date().toISOString().slice(0, 10);
    delete item.id;
    return item;
  });
  if (!updated) return res.status(404).json({ error: 'Item not found.' });
  res.json(updated);
});

router.post('/inventory/:id/assign', authRequired, requireRole('admin', 'manager', 'technician'), (req, res) => {
  const { customerId, quantity = 1 } = req.body || {};
  const result = updateDB((db) => {
    const item = (db.inventory || []).find((x) => x.id === req.params.id);
    if (!item) return { error: 'Item not found.' };
    const customer = db.customers.find((c) => c.id === customerId);
    if (!customer) return { error: 'Customer not found.' };
    const qty = Math.max(1, Number(quantity));
    if (item.inStock < qty) return { error: `Only ${item.inStock} unit(s) in stock.` };
    item.assigned += qty;
    item.inStock -= qty;
    item.updatedAt = new Date().toISOString().slice(0, 10);
    customer.notes = `${customer.notes || ''}${customer.notes ? ' | ' : ''}Assigned ${qty}× ${item.name} on ${new Date().toISOString().slice(0, 10)}`.trim();
    return { item, customerId };
  });
  if (result.error) return res.status(400).json({ error: result.error });
  res.json(result.item);
});

router.delete('/inventory/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const ok = updateDB((db) => {
    const before = (db.inventory || []).length;
    db.inventory = (db.inventory || []).filter((x) => x.id !== req.params.id);
    return db.inventory.length < before;
  });
  if (!ok) return res.status(404).json({ error: 'Item not found.' });
  res.json({ ok: true });
});

// ---------- sales leads ----------
router.get('/leads', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const db = readDB();
  let list = (db.leads || []).map((l) => ({ ...l, plan: db.plans.find((p) => p.id === l.planId) }));
  if (req.query.stage) list = list.filter((l) => l.stage === req.query.stage);
  const q = (req.query.q || '').toLowerCase();
  if (q) list = list.filter((l) => l.name.toLowerCase().includes(q) || l.phone.includes(q));
  list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  res.json(paginate(list, req));
});

router.post('/leads', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.phone) return res.status(400).json({ error: 'name and phone required.' });
  const created = updateDB((db) => {
    db.leads = db.leads || [];
    const lead = {
      id: uid('led'), name: b.name, phone: b.phone, email: b.email || '', city: b.city || 'Karachi',
      area: b.area || '', address: b.address || '', source: b.source || 'Website', stage: b.stage || 'new',
      planId: b.planId || db.plans[0].id, value: Number(b.value || 0), owner: b.owner || req.user.id,
      notes: b.notes || '', createdAt: new Date().toISOString().slice(0, 10), updatedAt: new Date().toISOString().slice(0, 10),
      ...scopeStamp(req),
    };
    db.leads.push(lead);
    return lead;
  });
  res.status(201).json(created);
});

router.put('/leads/:id', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const updated = updateDB((db) => {
    const l = (db.leads || []).find((x) => x.id === req.params.id);
    if (!l) return null;
    Object.assign(l, req.body || {}); delete l.id;
    l.updatedAt = new Date().toISOString().slice(0, 10);
    return l;
  });
  if (!updated) return res.status(404).json({ error: 'Lead not found.' });
  res.json(updated);
});

router.delete('/leads/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const ok = updateDB((db) => {
    const before = (db.leads || []).length;
    db.leads = (db.leads || []).filter((x) => x.id !== req.params.id);
    return db.leads.length < before;
  });
  if (!ok) return res.status(404).json({ error: 'Lead not found.' });
  res.json({ ok: true });
});

router.post('/leads/:id/convert', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const result = updateDB((db) => {
    const lead = (db.leads || []).find((x) => x.id === req.params.id);
    if (!lead) return { error: 'Lead not found.' };
    if (lead.convertedCustomerId) return { error: 'Lead already converted.' };
    const id = `cus_${String(db.customers.length + 1).padStart(4, '0')}_${Date.now().toString(36).slice(-3)}`;
    const customer = {
      id, name: lead.name, email: lead.email || `${lead.id}@example.com`, phone: lead.phone, cnic: '',
      city: lead.city, area: lead.area, address: lead.address, status: 'pending',
      joinDate: new Date().toISOString().slice(0, 10), planId: lead.planId, balance: 0,
      notes: `Converted from lead ${lead.id}`,
      tenantId: recordTenant(lead), branchId: lead.branchId || null,
    };
    db.customers.push(customer);
    db.subscriptions = db.subscriptions || [];
    db.subscriptions.push({ id: uid('sub'), customerId: id, planId: lead.planId, status: 'pending', installDate: customer.joinDate, routerModel: 'TP-Link Archer C6', ipAddress: `10.0.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 250) + 2}`, ontSerial: `ONT${Math.floor(Math.random() * 900000 + 100000)}`, bandwidthUsed: 0 });
    db.usage = db.usage || [];
    db.usage.push({ id: uid('use'), customerId: id, weekly: [], totalDownload: 0, totalUpload: 0 });
    lead.stage = 'won';
    lead.convertedCustomerId = id;
    lead.updatedAt = new Date().toISOString().slice(0, 10);
    return { lead, customer };
  });
  if (result.error) return res.status(400).json({ error: result.error });
  res.status(201).json(result);
});

// ---------- expenses ----------
router.get('/expenses', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  let list = [...(db.expenses || [])];
  if (req.query.month) list = list.filter((e) => e.month === req.query.month);
  if (req.query.category) list = list.filter((e) => e.category === req.query.category);
  list.sort((a, b) => b.date.localeCompare(a.date));
  res.json(paginate(list, req));
});

router.post('/expenses', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const b = req.body || {};
  if (!b.category || !b.amount) return res.status(400).json({ error: 'category and amount required.' });
  const created = updateDB((db) => {
    db.expenses = db.expenses || [];
    const date = b.date || new Date().toISOString().slice(0, 10);
    const exp = { id: uid('exp'), category: b.category, description: b.description || '', amount: Number(b.amount), date, month: date.slice(0, 7), method: b.method || 'Bank Transfer', vendor: b.vendor || '', createdBy: req.user.id, ...scopeStamp(req) };
    db.expenses.push(exp);
    return exp;
  });
  res.status(201).json(created);
});

router.delete('/expenses/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const ok = updateDB((db) => {
    const before = (db.expenses || []).length;
    db.expenses = (db.expenses || []).filter((e) => e.id !== req.params.id);
    return db.expenses.length < before;
  });
  if (!ok) return res.status(404).json({ error: 'Expense not found.' });
  res.json({ ok: true });
});

// ---------- audit log ----------
router.get('/audit', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  // Audit entries carry the actor's tenant; legacy rows default to the HQ tenant.
  let list = req.user.role === 'super_admin'
    ? [...(db.auditLog || [])]
    : (db.auditLog || []).filter((a) => (a.tenantId || 'tnt_default') === (req.user.tenantId || 'tnt_default'));
  if (req.query.role) list = list.filter((a) => a.role === req.query.role);
  const q = (req.query.q || '').toLowerCase();
  if (q) list = list.filter((a) => (a.userName || '').toLowerCase().includes(q) || (a.action || '').toLowerCase().includes(q) || (a.path || '').toLowerCase().includes(q));
  res.json(paginate(list, req));
});

// ---------- global search ----------
router.get('/search', authRequired, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  if (q.length < 2) return res.json({ customers: [], tickets: [], invoices: [], leads: [] });
  const db = readDB();
  const isCustomer = req.user.role === 'customer';
  const customers = isCustomer ? [] : db.customers
    .filter((c) => c.name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q) || c.phone.includes(q) || c.id.toLowerCase().includes(q))
    .slice(0, 5).map((c) => ({ id: c.id, label: c.name, sub: `${c.city} · ${c.status}`, to: `/customers/${c.id}` }));
  const tickets = db.tickets
    .filter((t) => (isCustomer ? t.customerId === req.user.customerId : true) && (t.subject.toLowerCase().includes(q) || t.id.toLowerCase().includes(q)))
    .slice(0, 5).map((t) => ({ id: t.id, label: t.subject, sub: `${t.status} · ${t.priority}`, to: '/tickets' }));
  const invoices = db.invoices
    .filter((i) => (isCustomer ? i.customerId === req.user.customerId : true) && (i.id.toLowerCase().includes(q) || i.month.includes(q)))
    .slice(0, 5).map((i) => ({ id: i.id, label: `${i.id} · ${i.month}`, sub: `Rs ${i.amount} · ${i.status}`, to: '/billing' }));
  const leads = isCustomer ? [] : (db.leads || [])
    .filter((l) => l.name.toLowerCase().includes(q) || l.phone.includes(q))
    .slice(0, 5).map((l) => ({ id: l.id, label: l.name, sub: `lead · ${l.stage}`, to: '/leads' }));
  res.json({ customers, tickets, invoices, leads });
});

// ---------- health ----------
router.get('/health', (req, res) => res.json({ ok: true, service: 'isp-arena-api', time: new Date().toISOString() }));

module.exports = router;
