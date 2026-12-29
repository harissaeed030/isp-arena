/**
 * RADIUS provisioning against FreeRADIUS-compatible SQLite tables
 * (radcheck / radreply / radacct). Point rlm_sql_sqlite at the same
 * database file and these users authenticate for real — see docs/RADIUS.md.
 */
const bcrypt = require('bcryptjs');
const sqlite = require('../db/sqlite');

function db() {
  const d = sqlite.getDB();
  sqlite.migrate({ silent: true });
  return d;
}

function listUsers({ search = '', limit = 100 } = {}) {
  const d = db();
  const rows = d.prepare(`
    SELECT u.*, 
      (SELECT COUNT(*) FROM radacct a WHERE a.username = u.username) AS sessions,
      (SELECT COALESCE(SUM(a.acctinputoctets + a.acctoutputoctets), 0) FROM radacct a WHERE a.username = u.username) AS bytes_total
    FROM radius_users u
    WHERE (? = '' OR u.username LIKE ?)
    ORDER BY u.created_at DESC LIMIT ?
  `).all(search, `%${search}%`, limit);
  return rows.map(({ password_hash, ...u }) => ({ ...u, enabled: Boolean(u.enabled) }));
}

function findUser(username) {
  return db().prepare('SELECT * FROM radius_users WHERE username = ?').get(username) || null;
}

/** Create (or update) a PPPoE/RADIUS user with rate-limit reply attributes. */
function upsertUser({ username, password, profile, staticIp, customerId = null, tenantId = null, enabled = true, rateLimit = null }) {
  if (!username || !password) throw new Error('username and password are required.');
  if (String(password).length < 6) throw new Error('RADIUS password must be at least 6 characters.');
  const now = new Date().toISOString();
  const hash = bcrypt.hashSync(password, 10);
  const existing = findUser(username);

  return sqlite.tx((tx) => {
    if (existing) {
      tx.prepare(`UPDATE radius_users SET password_hash=?, profile=?, static_ip=?, enabled=?, customer_id=?, updated_at=? WHERE username=?`)
        .run(hash, profile || existing.profile, staticIp || existing.static_ip, enabled ? 1 : 0, customerId, now, username);
      tx.prepare('DELETE FROM radcheck WHERE username = ?').run(username);
      tx.prepare('DELETE FROM radreply WHERE username = ?').run(username);
    } else {
      tx.prepare(`INSERT INTO radius_users (id, tenant_id, username, password_hash, profile, static_ip, enabled, customer_id, created_at, updated_at)
                  VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run(`rad_${Date.now().toString(36)}`, tenantId, username, hash, profile || null, staticIp || null, enabled ? 1 : 0, customerId, now, now);
    }

    tx.prepare('INSERT INTO radcheck (username, attribute, op, value) VALUES (?,?,?,?)')
      .run(username, 'Cleartext-Password', ':=', password);
    if (rateLimit) {
      tx.prepare('INSERT INTO radreply (username, attribute, op, value) VALUES (?,?,?,?)')
        .run(username, 'Mikrotik-Rate-Limit', '=', rateLimit);
    }
    if (staticIp) {
      tx.prepare('INSERT INTO radreply (username, attribute, op, value) VALUES (?,?,?,?)')
        .run(username, 'Framed-IP-Address', '=', staticIp);
    }
    return { username, profile: profile || null, staticIp: staticIp || null, enabled, createdAt: existing?.created_at || now };
  });
}

function setEnabled(username, enabled) {
  const d = db();
  const res = d.prepare('UPDATE radius_users SET enabled = ?, updated_at = ? WHERE username = ?')
    .run(enabled ? 1 : 0, new Date().toISOString(), username);
  if (res.changes === 0) throw new Error('RADIUS user not found.');
  if (!enabled) {
    d.prepare('DELETE FROM radcheck WHERE username = ?').run(username);
    d.prepare('INSERT INTO radcheck (username, attribute, op, value) VALUES (?,?,?,?)')
      .run(username, 'Auth-Type', ':=', 'Reject');
  } else {
    d.prepare('DELETE FROM radcheck WHERE username = ? AND attribute = ?').run(username, 'Auth-Type');
  }
  return { username, enabled };
}

function deleteUser(username) {
  db(); // initialize/migrate before using the relational tables
  sqlite.tx((tx) => {
    tx.prepare('DELETE FROM radcheck WHERE username = ?').run(username);
    tx.prepare('DELETE FROM radreply WHERE username = ?').run(username);
    tx.prepare('DELETE FROM radius_users WHERE username = ?').run(username);
  });
  return { deleted: true };
}

/** Simulated accounting import is NOT performed; this reports real radacct rows. */
function accounting({ limit = 50, username = '' } = {}) {
  return db().prepare(`
    SELECT acctsessionid, username, nasipaddress, acctstarttime, acctstoptime,
           acctinputoctets, acctoutputoctets
    FROM radacct
    WHERE (? = '' OR username = ?)
    ORDER BY acctstarttime DESC LIMIT ?
  `).all(username, username, limit);
}

function stats() {
  const d = db();
  const total = d.prepare('SELECT COUNT(*) c FROM radius_users').get().c;
  const enabled = d.prepare('SELECT COUNT(*) c FROM radius_users WHERE enabled = 1').get().c;
  const sessions = d.prepare('SELECT COUNT(*) c FROM radacct WHERE acctstoptime IS NULL').get().c;
  const traffic = d.prepare('SELECT COALESCE(SUM(acctinputoctets + acctoutputoctets),0) t FROM radacct').get().t;
  return { totalUsers: total, enabledUsers: enabled, activeSessions: sessions, totalBytes: traffic };
}

module.exports = { listUsers, findUser, upsertUser, setEnabled, deleteUser, accounting, stats };
