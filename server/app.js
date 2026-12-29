const express = require('express');
const cors = require('cors');
const compression = require('compression');
const path = require('path');
const fs = require('fs');
const routes = require('./routes');
const enterpriseRoutes = require('./routes-enterprise');
const expansionRoutes = require('./routes-expansion');
const v5Routes = require('./routes-v5');
const { securityHeaders, apiLimiter } = require('./middleware/security');
const { csrfProtection } = require('./middleware/auth');
const { auditLog } = require('./middleware/audit');
const { eventLog } = require('./middleware/events');

function createApp({ bootstrapDb = true } = {}) {
  if (bootstrapDb) {
    try {
      const { bootstrap } = require('./bootstrap');
      const report = bootstrap();
      if (process.env.NODE_ENV !== 'test' && report.sqlite) {
        console.log(`SQLite ready — migrations: ${report.migrations.length ? report.migrations.join(', ') : 'up to date'}`);
      }
    } catch (err) {
      console.error('bootstrap failed:', err.message);
    }
  }
  // Fail fast on a misconfigured shared limiter instead of running with
  // per-process counters behind a load balancer.
  if (process.env.NODE_ENV === 'production') require('./middleware/rate-store').getStore();

  const app = express();
  // Trust exactly as many proxy hops as configured. `true` would let any client spoof
  // X-Forwarded-For and dodge the IP rate limiter, so the default is one hop in
  // production (nginx/docker) and none elsewhere.
  const trustProxy = process.env.TRUST_PROXY;
  const trustSetting = trustProxy === undefined
    ? (process.env.NODE_ENV === 'production' ? 1 : false)
    : (trustProxy === 'false' ? false : (/^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy));
  app.set('trust proxy', trustSetting);
  app.disable('x-powered-by');

  app.use(securityHeaders);
  app.use(compression());

  // CORS is only enabled when explicitly allowlisted; the SPA is served same-origin.
  const corsOrigins = (process.env.CORS_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean);
  if (corsOrigins.length) app.use(cors({ origin: corsOrigins, credentials: true }));
  else if (process.env.NODE_ENV !== 'production') app.use(cors());

  // Cookie bodies are capped so a compromised page cannot post arbitrarily large payloads.
  app.use(express.json({ limit: process.env.JSON_BODY_LIMIT || '1mb' }));

  // CSRF applies to cookie-authenticated mutations only (Bearer flows are exempt).
  app.use(csrfProtection);

  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      if (!req.path.startsWith('/assets') && process.env.NODE_ENV !== 'test') {
        console.log(`${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - start}ms`);
      }
    });
    next();
  });

  app.use('/api', apiLimiter);
  app.use('/api', auditLog);
  app.use('/api', eventLog);
  app.use('/api', routes);
  app.use('/api', enterpriseRoutes);
  app.use('/api', expansionRoutes);
  app.use('/api', v5Routes);
  app.use('/api', (req, res) => res.status(404).json({ error: `No API route for ${req.method} ${req.originalUrl}` }));

  // CLIENT_DIST lets tests and alternative layouts serve a different build directory.
  const clientDist = process.env.CLIENT_DIST || path.join(__dirname, '..', 'client', 'dist');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist, {
      setHeaders(res, filePath) {
        // Vite emits content-hashed assets; index.html must always be revalidated.
        if (filePath.includes(`${path.sep}assets${path.sep}`)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
          res.setHeader('Cache-Control', 'no-cache');
        }
      },
    }));
    app.get('*', (req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  app.use((err, req, res, _next) => {
    if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
      return res.status(400).json({ error: 'Invalid JSON body.' });
    }
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Payload too large (1 MB limit).' });
    console.error('API error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}

module.exports = { createApp };
