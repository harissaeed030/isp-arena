'use strict';
/**
 * Session registry.
 *
 * Sessions live in the SQLite `sessions` table (system of record for the
 * enterprise modules). Each row is keyed by the JWT `jti`, which is what makes
 * per-session revocation and idle-timeout enforcement possible: the auth
 * middleware can look a token up and refuse it even though the JWT itself is
 * still cryptographically valid.
 *
 * Everything degrades safely: when SQLite is unavailable (`node:sqlite` missing)
 * every helper returns null/false and the auth middleware falls back to the old
 * token-version-only behaviour instead of failing requests.
 */

function sqlite() {
  try {
    const mod = require('../db/sqlite');
    return mod.isAvailable() ? mod : null;
  } catch {
    return null;
  }
}

function conn() {
  const mod = sqlite();
  if (!mod) return null;
  try { return mod.getDB(); } catch { return null; }
}

function available() {
  return Boolean(conn());
}

/** Coarse device label from the User-Agent; never used for security decisions. */
function deviceLabel(ua = '') {
  const s = String(ua);
  const browser = /Edg\//.test(s) ? 'Edge'
    : /OPR\//.test(s) ? 'Opera'
      : /Firefox\//.test(s) ? 'Firefox'
        : /Chrome\//.test(s) ? 'Chrome'
          : /Safari\//.test(s) ? 'Safari'
            : /curl\//i.test(s) ? 'curl'
              : /node|undici|axios|python-requests/i.test(s) ? 'script'
                : 'unknown';
  const os = /Windows/.test(s) ? 'Windows'
    : /Android/.test(s) ? 'Android'
      : /iPhone|iPad/.test(s) ? 'iOS'
        : /Mac OS X/.test(s) ? 'macOS'
          : /Linux/.test(s) ? 'Linux'
            : '';
  return os ? `${browser} on ${os}` : browser;
}

function recordSession({ id, userId, tenantId = null, tokenVersion = 0, ip = null, userAgent = '', at = new Date().toISOString() }) {
  const db = conn();
  if (!db || !id) return null;
  try {
    db.prepare(`INSERT INTO sessions (id, user_id, tenant_id, token_version, ip, user_agent, created_at, last_seen_at, device_label)
      VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(id, userId, tenantId, tokenVersion, ip, String(userAgent || '').slice(0, 300), at, at, deviceLabel(userAgent));
    return { id, userId, at };
  } catch {
    return null;
  }
}

function getSession(id) {
  const db = conn();
  if (!db || !id) return null;
  try {
    return db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) || null;
  } catch {
    return null;
  }
}

function touchSession(id, at = new Date().toISOString()) {
  const db = conn();
  if (!db || !id) return false;
  try {
    return db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL').run(at, id).changes > 0;
  } catch {
    return false;
  }
}

function revokeSession(id, at = new Date().toISOString()) {
  const db = conn();
  if (!db || !id) return false;
  try {
    return db.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(at, id).changes > 0;
  } catch {
    return false;
  }
}

function revokeAllForUser(userId, at = new Date().toISOString()) {
  const db = conn();
  if (!db || !userId) return 0;
  try {
    return db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(at, userId).changes;
  } catch {
    return 0;
  }
}

/** Newest first. `activeOnly` filters out revoked and expired-idle rows. */
function listSessions({ userId = null, limit = 100, activeOnly = false, idleMs = 0 } = {}) {
  const db = conn();
  if (!db) return [];
  try {
    const sql = `SELECT * FROM sessions ${userId ? 'WHERE user_id = ?' : ''} ORDER BY created_at DESC LIMIT ?`;
    const rows = userId
      ? db.prepare(sql).all(userId, limit)
      : db.prepare(sql).all(limit);
    const now = Date.now();
    return rows.filter((r) => {
      if (!activeOnly) return true;
      if (r.revoked_at) return false;
      if (idleMs > 0) {
        const last = Date.parse(r.last_seen_at || r.created_at);
        if (Number.isFinite(last) && now - last > idleMs) return false;
      }
      return true;
    });
  } catch {
    return [];
  }
}

/** Counts live sessions for a user, ignoring revoked and idle-expired rows. */
function activeCount(userId, idleMs = 0) {
  return listSessions({ userId, limit: 500, activeOnly: true, idleMs }).length;
}

/** Revokes the oldest live sessions so at most `max` remain. Returns revoked ids. */
function enforceMaxPerUser(userId, max, idleMs = 0) {
  if (!Number.isFinite(max) || max <= 0) return [];
  const live = listSessions({ userId, limit: 500, activeOnly: true, idleMs })
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const excess = live.slice(0, Math.max(0, live.length - max));
  return excess.filter((row) => revokeSession(row.id)).map((row) => row.id);
}

function publicSession(row) {
  if (!row) return null;
  return {
    id: row.id,
    userId: row.user_id,
    tenantId: row.tenant_id,
    ip: row.ip,
    userAgent: row.user_agent,
    device: row.device_label || deviceLabel(row.user_agent),
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at || row.created_at,
    revokedAt: row.revoked_at || null,
  };
}

module.exports = {
  available, deviceLabel, recordSession, getSession, touchSession, revokeSession,
  revokeAllForUser, listSessions, activeCount, enforceMaxPerUser, publicSession,
};
