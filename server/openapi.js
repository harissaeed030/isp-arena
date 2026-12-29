/**
 * OpenAPI 3.1 document generated from the live Express router stack.
 *
 * Honesty note: this is a *route inventory* with authentication metadata and human
 * summaries. Request/response bodies are not described yet (see docs/V5_ROADMAP.md),
 * so the spec is marked x-schema-completeness: routes-only rather than pretending to
 * be a full contract.
 */
const { describe } = require('./middleware/audit');

function mountOf(layer) {
  const source = layer.regexp && layer.regexp.source;
  if (!source) return '';
  let cleaned = source.startsWith('^') ? source.slice(1) : source;
  const suffix = '\\/?(?=\\/|$)';
  if (cleaned.endsWith(suffix)) cleaned = cleaned.slice(0, -suffix.length);
  cleaned = cleaned.replace(/\\\//g, '/').replace(/\$$/, '');
  return cleaned === '/' ? '' : cleaned;
}

function joinPath(base, path) {
  const b = base.endsWith('/') ? base.slice(0, -1) : base;
  const p = path.startsWith('/') ? path : `/${path}`;
  return `${b}${p}`.replace(/\/{2,}/g, '/');
}

function templatePath(path) {
  return path.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

// Walks the mounted routers and returns every route the API actually serves.
function collectRoutes(app) {
  const routes = [];
  const walk = (router, base) => {
    for (const layer of router.stack || []) {
      if (layer.route) {
        const handlers = (layer.route.stack || []).map((h) => h.handle && h.handle.name);
        const guarded = handlers.includes('authRequired');
        for (const [method, enabled] of Object.entries(layer.route.methods || {})) {
          if (!enabled || method === '_all') continue;
          const rawPath = joinPath(base, layer.route.path);
          // API surface only: the SPA catch-all and static layers are not API routes.
          if (!rawPath.startsWith('/api/')) continue;
          routes.push({ method: method.toUpperCase(), path: templatePath(rawPath), guarded, rawPath });
        }
      } else if (layer.name === 'router' && layer.handle && Array.isArray(layer.handle.stack)) {
        walk(layer.handle, joinPath(base, mountOf(layer)));
      }
    }
  };
  walk(app._router || app.router, '');
  // Deterministic order and no duplicate operations.
  const seen = new Set();
  return routes
    .filter((r) => {
      const key = `${r.method} ${r.path}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => (a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path)));
}

function tagOf(path) {
  const parts = path.split('/').filter(Boolean);
  return parts[1] || parts[0] || 'root';
}

function buildSpec(app, { version = null } = {}) {
  const routes = collectRoutes(app);
  const paths = {};
  for (const route of routes) {
    const key = route.path;
    paths[key] = paths[key] || {};
    paths[key][route.method.toLowerCase()] = {
      summary: describe(route.method, route.rawPath),
      tags: [tagOf(route.path)],
      security: route.guarded ? [{ bearerAuth: [] }, { cookieAuth: [] }] : [],
      responses: route.method === 'POST'
        ? { 200: { description: 'Success' }, 201: { description: 'Created' }, 400: { description: 'Validation error' }, 401: { description: 'Unauthenticated' }, 403: { description: 'Forbidden' }, 404: { description: 'Not found' } }
        : { 200: { description: 'Success' }, 401: { description: 'Unauthenticated' }, 403: { description: 'Forbidden' }, 404: { description: 'Not found' } },
    };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'ISP Arena API',
      version: version || '0.0.0',
      description: 'Generated from the live Express router stack. Route inventory with authentication metadata; request/response schemas are not yet described.',
    },
    'x-schema-completeness': 'routes-only',
    'x-generated-routes': routes.length,
    servers: [{ url: '/' }],
    security: [{ bearerAuth: [] }, { cookieAuth: [] }],
    tags: [...new Set(routes.map((r) => tagOf(r.path)))].sort().map((name) => ({ name })),
    paths,
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
        cookieAuth: { type: 'apiKey', in: 'cookie', name: 'isp_session' },
      },
    },
  };
}

module.exports = { buildSpec, collectRoutes, templatePath, mountOf };
