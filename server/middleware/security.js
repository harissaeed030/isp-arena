// Lightweight in-memory rate limiter (no external deps).
const buckets = new Map();

function rateLimit({ windowMs = 60_000, max = 60, keyFn, message, force = false } = {}) {
  return (req, res, next) => {
    // keep automated tests deterministic; unit tests can opt in with `force`
    if (process.env.NODE_ENV === 'test' && !force) return next();
    const key = keyFn ? keyFn(req) : req.ip;
    const now = Date.now();
    const entry = buckets.get(key);
    if (!entry || now > entry.reset) {
      buckets.set(key, { count: 1, reset: now + windowMs });
      return next();
    }
    entry.count += 1;
    if (entry.count > max) {
      const retryAfter = Math.ceil((entry.reset - now) / 1000);
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({ error: message || `Too many requests. Try again in ${retryAfter}s.` });
    }
    next();
  };
}

// periodically drop expired buckets so memory stays bounded
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of buckets) if (now > entry.reset) buckets.delete(key);
}, 60_000).unref?.();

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

// Standard security headers. Note: intentionally no X-Frame-Options / restrictive
// frame-ancestors so the app can be embedded in preview iframes.
function securityHeaders(req, res, next) {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'no-referrer-when-downgrade');
  res.set('X-XSS-Protection', '0');
  res.set('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  next();
}

module.exports = { rateLimit, loginLimiter, loginEmailLimiter, apiLimiter, securityHeaders };
