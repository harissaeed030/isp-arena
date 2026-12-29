const jwt = require('jsonwebtoken');
const { readDB } = require('../db');
const { permissionsFor, can } = require('../tenancy');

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

function signToken(user) {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      role: user.role,
      name: user.name,
      tenantId: user.tenantId || null,
      branchId: user.branchId || null,
      tv: user.tokenVersion || 0,
    },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: process.env.JWT_EXPIRES_IN || '7d' }
  );
}

function authRequired(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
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

module.exports = { signToken, authRequired, requireRole, requirePermission, JWT_SECRET, resolveSecret };
