const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const routes = require('./routes');
const enterpriseRoutes = require('./routes-enterprise');
const { securityHeaders, apiLimiter } = require('./middleware/security');
const { auditLog } = require('./middleware/audit');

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
  const app = express();
  app.set('trust proxy', true);
  app.disable('x-powered-by');

  app.use(securityHeaders);
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));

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
  app.use('/api', routes);
  app.use('/api', enterpriseRoutes);

  const clientDist = path.join(__dirname, '..', 'client', 'dist');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  app.use((err, req, res, next) => {
    console.error('API error:', err.message);
    res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}

module.exports = { createApp };
