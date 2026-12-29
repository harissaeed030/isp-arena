// Rate limiter backed by a shared store (memory by default, SQLite for
// multi-instance deployments). See middleware/rate-store.js.
const { getStore } = require('./rate-store');

function rateLimit({ windowMs = 60_000, max = 60, keyFn, message, force = false, name = 'limit' } = {}) {
  // Both built-in stores are synchronous (memory map / node:sqlite); keep the
  // middleware synchronous so existing unit tests can drive it directly.
  return (req, res, next) => {
    // keep automated tests deterministic; suites opt in with `force` or RATE_LIMIT_FORCE=1
    if (process.env.NODE_ENV === 'test' && !force && process.env.RATE_LIMIT_FORCE !== '1') return next();
    const suffix = keyFn ? keyFn(req) : req.ip;
    const key = `${name}:${suffix}`;
    try {
      const { count, reset } = getStore().incr(key, windowMs);
      if (count > max) {
        const retryAfter = Math.max(1, Math.ceil((reset - Date.now()) / 1000));
        res.set('Retry-After', String(retryAfter));
        return res.status(429).json({ error: message || `Too many requests. Try again in ${retryAfter}s.` });
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

const loginLimiter = rateLimit({
  windowMs: 10 * 60_000,
  max: 8,
  keyFn: (req) => `login:${req.ip}:${String(req.body?.email || '').toLowerCase()}`,
  message: 'Too many login attempts. Please wait a few minutes and try again.',
});

const apiLimiter = rateLimit({ windowMs: 60_000, max: 600, keyFn: (req) => `api:${req.ip}` });

// Second, IP-independent brake: stops distributed guessing against one account
// even when an attacker rotates source addresses.
const loginEmailLimiter = rateLimit({
  windowMs: 10 * 60_000,
  max: 20,
  keyFn: (req) => `login-email:${String(req.body?.email || '').toLowerCase()}`,
  message: 'Too many attempts for this account. Please wait a few minutes and try again.',
});

function cspDirectives() {
  // Google Fonts is the only third-party origin the UI uses. Inline *styles* are
  // required by React style attributes (Recharts, progress bars); no inline or
  // eval-executed script is allowed.
  const frameAncestors = process.env.FRAME_ANCESTORS
    || (process.env.NODE_ENV === 'production' ? "'none'" : '*');
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-ancestors ${frameAncestors}`,
  ].join('; ');
}

// Standard security headers. frame-ancestors is configurable because the app is
// deliberately embeddable in the preview iframe during development.
function securityHeaders(req, res, next) {
  res.set('Content-Security-Policy', cspDirectives());
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.set('X-XSS-Protection', '0');
  res.set('Permissions-Policy', 'geolocation=(), microphone=(), camera=(), payment=()');
  res.set('Cross-Origin-Opener-Policy', 'same-origin');
  if (process.env.NODE_ENV === 'production') {
    res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
}

module.exports = {
  rateLimit, loginLimiter, loginEmailLimiter, apiLimiter, securityHeaders, cspDirectives,
};
