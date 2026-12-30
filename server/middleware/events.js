/**
 * Append-only event log. This records real, successful API writes — it is not a
 * message broker and it does not stream. Retention is bounded by age and row
 * count; failed requests are never recorded.
 */
const { updateDB } = require('../db');
const { describe } = require('./audit');

const DEFAULTS = { enabled: true, retentionDays: 30, maxRows: 5000 };

function eventConfig(db) {
  const raw = db.settings?.events || {};
  const days = Math.min(365, Math.max(1, Number(raw.retentionDays) || DEFAULTS.retentionDays));
  const maxRows = Math.min(50_000, Math.max(50, Number(raw.maxRows) || DEFAULTS.maxRows));
  return { enabled: raw.enabled !== false, retentionDays: days, maxRows };
}

/**
 * Read-only actions that still deserve an audit trail (who simulated an outage?)
 * are logged with `readOnly: true` so nothing in the log implies a mutation.
 */
const READ_ONLY_TYPES = new Set(['twin.simulate', 'twin.estimate']);

function typeOf(path) {
  if (path === '/auth/login') return 'auth.login';
  if (path.startsWith('/auth/')) return 'auth.session';
  if (/^\/ai\/agents\/[^/]+\/run$/.test(path)) return 'ai.agent_run';
  if (/^\/ai\/proposals\/[^/]+\/(approve|reject)$/.test(path)) return 'ai.proposal_decision';
  if (path === '/ai/kill-switch') return 'ai.kill_switch';
  if (path === '/workflows/run') return 'workflow.run';
  if (path === '/twin/simulate') return 'twin.simulate';
  if (path === '/twin/recovery/estimate') return 'twin.estimate';
  return 'api.write';
}

// Newest first, bounded by age and count. Mutates `db`.
function pruneEvents(db, cfg = eventConfig(db)) {
  const cutoff = Date.now() - cfg.retentionDays * 86_400_000;
  const kept = (db.events || []).filter((e) => {
    const t = Date.parse(e.at);
    return Number.isFinite(t) && t >= cutoff;
  });
  db.events = kept.length > cfg.maxRows ? kept.slice(0, cfg.maxRows) : kept;
  return db.events;
}

function recordEvent(db, req, entry) {
  const cfg = eventConfig(db);
  if (!cfg.enabled) return null;
  db.events = db.events || [];
  db.events.unshift(entry);
  pruneEvents(db, cfg);
  return entry;
}

function eventLog(req, res, next) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  if (req.path.startsWith('/events')) return next();

  // Recorded before the response leaves the process so the log is deterministic
  // for callers and tests — never after the fact via a fire-and-forget timer.
  let recorded = false;
  const record = () => {
    if (recorded) return;
    recorded = true;
    if (res.statusCode >= 400) return;
    try {
      const type = typeOf(req.path);
      updateDB((db) => recordEvent(db, req, {
        id: `evt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
        at: new Date().toISOString(),
        type,
        readOnly: READ_ONLY_TYPES.has(type),
        action: describe(req.method, `/api${req.path}`),
        method: req.method,
        path: req.path,
        status: res.statusCode,
        tenantId: req.user?.tenantId || req.auditTenantId || null,
        actorId: req.user?.id || null,
        actorName: req.user?.name || (req.path === '/auth/login' ? String(req.body?.email || 'unknown') : 'System'),
        role: req.user?.role || 'guest',
      }));
    } catch (err) {
      console.error('event log failed:', err.message);
    }
  };

  const json = res.json.bind(res);
  res.json = (body) => { record(); return json(body); };
  const end = res.end.bind(res);
  res.end = (...args) => { record(); return end(...args); };

  next();
}

module.exports = { eventLog, eventConfig, pruneEvents, recordEvent, typeOf, DEFAULTS };
