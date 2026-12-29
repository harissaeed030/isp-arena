/**
 * Enterprise routes: multi-tenancy, branches, IPAM, integrations (MikroTik/RADIUS),
 * backups and security operations. Mounted at /api by app.js.
 */
const express = require('express');
const router = express.Router();
const { readDB, updateDB, uid } = require('./db');
const { authRequired, requirePermission, requireRole } = require('./middleware/auth');
const { scopeFor, isSuperAdmin, demoSuperAdminStatus } = require('./tenancy');
const sqlite = require('./db/sqlite');
const backup = require('./backup');
const mikrotik = require('./integrations/mikrotik');
const radius = require('./integrations/radius');
const mailer = require('./services/mailer');
const sms = require('./integrations/sms');
const whatsapp = require('./integrations/whatsapp');
const suspender = require('./services/suspender');

const need = (...p) => [authRequired, requirePermission(...p)];

// ---------- helpers ----------
function ipToInt(ip) {
  const parts = String(ip).split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) return null;
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}
function intToIp(int) {
  return [24, 16, 8, 0].map((s) => (int >>> s) & 255).join('.');
}
function parseCidr(cidr) {
  const m = String(cidr).match(/^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/);
  if (!m) return null;
  const base = ipToInt(m[1]);
  const prefix = Number(m[2]);
  if (base === null || prefix < 8 || prefix > 30) return null;
  const size = 2 ** (32 - prefix);
  const network = Math.floor(base / size) * size;
  return { network, prefix, size, first: network + 1, last: network + size - 2, broadcast: network + size - 1 };
}
function maskSecret(v) {
  if (!v) return null;
  return `${'•'.repeat(Math.max(4, Math.min(10, String(v).length)))}`;
}
function publicCustomer(customer) {
  if (!customer) return null;
  const { pppoeSecretEnc, ...safe } = customer;
  return { ...safe, pppoeConfigured: Boolean(pppoeSecretEnc) };
}
function integrationConfig(db) {
  db.settings.integrations = db.settings.integrations || {};
  return db.settings.integrations;
}
function mikrotikConfig(db) {
  const cfg = integrationConfig(db).mikrotik || {};
  return { host: cfg.host, port: cfg.port || 8728, username: cfg.username, password: cfg.password, tls: Boolean(cfg.tls), timeout: cfg.timeout || 5000 };
}

// Tenant visibility for relational-backed records (IPAM pools) and branches.
function recordVisible(req, rec) {
  if (!rec) return false;
  if (isSuperAdmin(req.user)) return true;
  return (rec.tenantId || 'tnt_default') === (req.user.tenantId || 'tnt_default');
}

// ================= tenancy =================
router.get('/tenants', ...need('tenants.view'), (req, res) => {
  const db = readDB();
  const list = (db.tenants || []).map((t) => ({
    ...t,
    branches: (db.branches || []).filter((b) => b.tenantId === t.id).length,
    users: db.users.filter((u) => u.tenantId === t.id).length,
    customers: db.customers.filter((c) => c.tenantId === t.id).length,
  }));
  if (isSuperAdmin(req.user)) return res.json(list);
  res.json(list.filter((t) => t.id === req.user.tenantId));
});

router.post('/tenants', ...need('tenants.manage'), (req, res) => {
  const { name, slug, domain, plan } = req.body || {};
  if (!name || !slug) return res.status(400).json({ error: 'name and slug are required.' });
  const created = updateDB((db) => {
    if (db.tenants.some((t) => t.slug === slug)) return null;
    const tenant = { id: uid('tnt'), name, slug, domain: domain || null, plan: plan || 'standard', status: 'active', createdAt: new Date().toISOString() };
    db.tenants.push(tenant);
    if (sqlite.isAvailable()) {
      try {
        sqlite.getDB().prepare('INSERT INTO tenants (id, name, slug, domain, plan, status, created_at) VALUES (?,?,?,?,?,?,?)')
          .run(tenant.id, tenant.name, tenant.slug, tenant.domain, tenant.plan, tenant.status, tenant.createdAt);
      } catch (e) { console.warn('sqlite tenant mirror failed:', e.message); }
    }
    return tenant;
  });
  if (!created) return res.status(409).json({ error: 'A tenant with that slug already exists.' });
  res.status(201).json(created);
});

router.put('/tenants/:id', ...need('tenants.manage'), (req, res) => {
  const updated = updateDB((db) => {
    const t = (db.tenants || []).find((x) => x.id === req.params.id);
    if (!t) return null;
    const { name, domain, plan, status } = req.body || {};
    if (name) t.name = name;
    if (domain !== undefined) t.domain = domain;
    if (plan) t.plan = plan;
    if (status) t.status = status;
    return t;
  });
  if (!updated) return res.status(404).json({ error: 'Tenant not found.' });
  res.json(updated);
});

router.delete('/tenants/:id', ...need('tenants.manage'), (req, res) => {
  const result = updateDB((db) => {
    if (req.params.id === 'tnt_default') return { error: 'The default tenant cannot be deleted.' };
    const hasData = db.customers.some((c) => c.tenantId === req.params.id) || db.users.some((u) => u.tenantId === req.params.id && u.role !== 'super_admin');
    if (hasData) return { error: 'Tenant still has customers or users. Migrate or remove them first.' };
    const before = db.tenants.length;
    db.tenants = db.tenants.filter((t) => t.id !== req.params.id);
    db.branches = db.branches.filter((b) => b.tenantId !== req.params.id);
    return db.tenants.length < before ? { ok: true } : { error: 'Tenant not found.' };
  });
  if (result.error) return res.status(400).json({ error: result.error });
  res.json(result);
});

// ================= branches =================
router.get('/branches', ...need('branches.view'), (req, res) => {
  const db = readDB();
  const scope = scopeFor(req.user, req);
  let list = db.branches || [];
  if (!scope.all) list = list.filter((b) => b.tenantId === scope.tenantId);
  else if (scope.tenantId) list = list.filter((b) => b.tenantId === scope.tenantId);
  res.json(list.map((b) => ({
    ...b,
    customers: db.customers.filter((c) => c.branchId === b.id).length,
    staff: db.users.filter((u) => u.branchId === b.id).length,
  })));
});

router.post('/branches', ...need('branches.manage'), (req, res) => {
  const { name, code, city, address, phone, tenantId } = req.body || {};
  if (!name || !code) return res.status(400).json({ error: 'name and code are required.' });
  // Only the platform owner may create branches for a tenant other than their own.
  if (tenantId && !isSuperAdmin(req.user) && tenantId !== (req.user.tenantId || 'tnt_default')) {
    return res.status(403).json({ error: 'Only the platform owner can create branches for another tenant.' });
  }
  const created = updateDB((db) => {
    const tId = tenantId || req.user.tenantId || 'tnt_default';
    if (!db.tenants.some((t) => t.id === tId)) return { error: 'Unknown tenant.' };
    if (db.branches.some((b) => b.tenantId === tId && b.code === code)) return { error: 'Branch code already exists for this tenant.' };
    const branch = { id: uid('brn'), tenantId: tId, name, code, city: city || '', address: address || '', phone: phone || '', status: 'active', createdAt: new Date().toISOString() };
    db.branches.push(branch);
    if (sqlite.isAvailable()) {
      try {
        sqlite.getDB().prepare('INSERT INTO branches (id, tenant_id, name, code, city, address, phone, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
          .run(branch.id, branch.tenantId, branch.name, branch.code, branch.city, branch.address, branch.phone, branch.status, branch.createdAt);
      } catch (e) { console.warn('sqlite branch mirror failed:', e.message); }
    }
    return { branch };
  });
  if (created.error) return res.status(400).json({ error: created.error });
  res.status(201).json(created.branch);
});

router.put('/branches/:id', ...need('branches.manage'), (req, res) => {
  const before = readDB();
  const existing = (before.branches || []).find((x) => x.id === req.params.id);
  if (!recordVisible(req, existing)) return res.status(404).json({ error: 'Branch not found.' });
  const updated = updateDB((db) => {
    const b = (db.branches || []).find((x) => x.id === req.params.id);
    if (!b) return null;
    const { name, city, address, phone, status } = req.body || {};
    if (name) b.name = name;
    if (city !== undefined) b.city = city;
    if (address !== undefined) b.address = address;
    if (phone !== undefined) b.phone = phone;
    if (status) b.status = status;
    return b;
  });
  if (!updated) return res.status(404).json({ error: 'Branch not found.' });
  res.json(updated);
});

router.delete('/branches/:id', ...need('branches.manage'), (req, res) => {
  const before = readDB();
  const existing = (before.branches || []).find((x) => x.id === req.params.id);
  if (!recordVisible(req, existing)) return res.status(404).json({ error: 'Branch not found.' });
  const result = updateDB((db) => {
    if (req.params.id === 'brn_main') return { error: 'The head office branch cannot be deleted.' };
    const inUse = db.customers.some((c) => c.branchId === req.params.id);
    if (inUse) return { error: 'Branch still has customers assigned.' };
    const before = db.branches.length;
    db.branches = db.branches.filter((b) => b.id !== req.params.id);
    return db.branches.length < before ? { ok: true } : { error: 'Branch not found.' };
  });
  if (result.error) return res.status(400).json({ error: result.error });
  res.json(result);
});

// ================= platform overview =================
router.get('/platform/stats', ...need('tenants.view'), (req, res) => {
  const db = readDB();
  const tenants = (db.tenants || []).map((t) => ({
    id: t.id, name: t.name, status: t.status, plan: t.plan,
    customers: db.customers.filter((c) => c.tenantId === t.id).length,
    users: db.users.filter((u) => u.tenantId === t.id).length,
    branches: (db.branches || []).filter((b) => b.tenantId === t.id).length,
    mrr: db.customers.filter((c) => c.tenantId === t.id && c.status === 'active').reduce((s, c) => {
      const p = db.plans.find((x) => x.id === c.planId); return s + (p ? p.price : 0);
    }, 0),
  }));
  res.json({
    tenants,
    totals: { tenants: tenants.length, branches: (db.branches || []).length, users: db.users.length, customers: db.customers.length, mrr: tenants.reduce((s, t) => s + t.mrr, 0) },
    database: sqlite.isAvailable() ? sqlite.schemaStatus() : { available: false },
  });
});

// ================= IPAM =================
router.get('/ipam/pools', ...need('ipam.view'), (req, res) => {
  if (!sqlite.isAvailable()) return res.status(503).json({ error: 'SQLite is required for IPAM.' });
  const d = sqlite.getDB();
  sqlite.migrate({ silent: true });
  const scope = scopeFor(req.user, req);
  const pools = scope.all && !scope.tenantId
    ? d.prepare('SELECT * FROM ip_pools ORDER BY created_at DESC').all()
    : d.prepare('SELECT * FROM ip_pools WHERE tenant_id = ? ORDER BY created_at DESC').all(scope.tenantId);
  res.json(pools.map((p) => {
    const parsed = parseCidr(p.cidr);
    const used = d.prepare("SELECT COUNT(*) c FROM ip_allocations WHERE pool_id = ? AND status != 'released'").get(p.id).c;
    return { ...p, capacity: parsed ? parsed.last - parsed.first + 1 : 0, used, free: parsed ? (parsed.last - parsed.first + 1) - used : 0 };
  }));
});

router.post('/ipam/pools', ...need('ipam.manage'), (req, res) => {
  if (!sqlite.isAvailable()) return res.status(503).json({ error: 'SQLite is required for IPAM.' });
  const { name, cidr, gateway, vlan, branchId } = req.body || {};
  const parsed = parseCidr(cidr);
  if (!name || !parsed) return res.status(400).json({ error: 'name and a valid cidr (/8../30) are required.' });
  const tenantId = req.user.tenantId || 'tnt_default';
  if (branchId) {
    const branch = (readDB().branches || []).find((b) => b.id === branchId);
    if (!branch || (branch.tenantId || 'tnt_default') !== tenantId) return res.status(404).json({ error: 'Branch not found.' });
  }
  const d = sqlite.getDB();
  sqlite.migrate({ silent: true });
  try {
    const pool = {
      id: `pool_${Date.now().toString(36)}`, tenantId, branchId: branchId || null, name,
      cidr: `${intToIp(parsed.network)}/${parsed.prefix}`, gateway: gateway || intToIp(parsed.first), vlan: vlan ? Number(vlan) : null,
      createdAt: new Date().toISOString(),
    };
    d.prepare('INSERT INTO ip_pools (id, tenant_id, branch_id, name, cidr, gateway, vlan, created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(pool.id, pool.tenantId, pool.branchId, pool.name, pool.cidr, pool.gateway, pool.vlan, pool.createdAt);
    res.status(201).json({ ...pool, capacity: parsed.last - parsed.first + 1, used: 0, free: parsed.last - parsed.first + 1 });
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) return res.status(409).json({ error: 'That CIDR already exists for this tenant.' });
    res.status(400).json({ error: err.message });
  }
});

router.delete('/ipam/pools/:id', ...need('ipam.manage'), (req, res) => {
  const d = sqlite.getDB();
  const pool = d.prepare('SELECT * FROM ip_pools WHERE id = ?').get(req.params.id);
  // IPAM pools are per-tenant: a tenant manager cannot delete another tenant's pool.
  if (!recordVisible(req, pool)) return res.status(404).json({ error: 'Pool not found.' });
  const active = d.prepare("SELECT COUNT(*) c FROM ip_allocations WHERE pool_id = ? AND status != 'released'").get(req.params.id).c;
  if (active > 0) return res.status(400).json({ error: `Pool still has ${active} active allocation(s). Release them first.` });
  const r = d.prepare('DELETE FROM ip_pools WHERE id = ?').run(req.params.id);
  if (!r.changes) return res.status(404).json({ error: 'Pool not found.' });
  res.json({ ok: true });
});

router.get('/ipam/pools/:id/allocations', ...need('ipam.view'), (req, res) => {
  const d = sqlite.getDB();
  const pool = d.prepare('SELECT * FROM ip_pools WHERE id = ?').get(req.params.id);
  if (!recordVisible(req, pool)) return res.status(404).json({ error: 'Pool not found.' });
  const rows = d.prepare('SELECT * FROM ip_allocations WHERE pool_id = ? ORDER BY ip').all(req.params.id);
  const db = readDB();
  res.json(rows.map((r) => {
    const customer = db.customers.find((c) => c.id === r.customerId);
    return { ...r, customer: customer && recordVisible(req, customer) ? publicCustomer(customer) : null };
  }));
});

router.post('/ipam/pools/:id/allocate', ...need('ipam.manage'), (req, res) => {
  const { customerId, requestedIp } = req.body || {};
  const d = sqlite.getDB();
  const pool = d.prepare('SELECT * FROM ip_pools WHERE id = ?').get(req.params.id);
  // A tenant manager cannot allocate addresses from another tenant's pool.
  if (!recordVisible(req, pool)) return res.status(404).json({ error: 'Pool not found.' });
  const parsed = parseCidr(pool.cidr);
  if (!parsed) return res.status(400).json({ error: 'Pool CIDR is invalid.' });

  const taken = new Set(d.prepare("SELECT ip FROM ip_allocations WHERE pool_id = ? AND status != 'released'").all(pool.id).map((r) => r.ip));
  let ip = requestedIp || null;
  if (ip) {
    const asInt = ipToInt(ip);
    if (asInt === null || asInt < parsed.first || asInt > parsed.last) return res.status(400).json({ error: `IP must be inside ${pool.cidr} (usable ${intToIp(parsed.first)}–${intToIp(parsed.last)}).` });
    if (taken.has(ip)) return res.status(409).json({ error: `${ip} is already allocated in this pool.` });
  } else {
    for (let i = parsed.first; i <= parsed.last; i++) {
      const candidate = intToIp(i);
      if (!taken.has(candidate) && candidate !== pool.gateway) { ip = candidate; break; }
    }
    if (!ip) return res.status(409).json({ error: 'Pool is exhausted — no free addresses.' });
  }

  if (customerId) {
    const db = readDB();
    const customer = db.customers.find((c) => c.id === customerId);
    if (!customer || !recordVisible(req, customer)) return res.status(404).json({ error: 'Customer not found.' });
    if ((customer.tenantId || 'tnt_default') !== (pool.tenantId || 'tnt_default')) {
      return res.status(400).json({ error: 'Customer and IP pool must belong to the same tenant.' });
    }
    const existing = d.prepare("SELECT ip FROM ip_allocations WHERE customer_id = ? AND status = 'allocated'").get(customerId);
    if (existing) return res.status(409).json({ error: `Customer already has ${existing.ip} allocated. Release it first.` });
  }

  try {
    const alloc = { id: `ipa_${Date.now().toString(36)}`, poolId: pool.id, ip, customerId: customerId || null, status: 'allocated', allocatedAt: new Date().toISOString() };
    d.prepare('INSERT INTO ip_allocations (id, pool_id, ip, customer_id, status, allocated_at) VALUES (?,?,?,?,?,?)')
      .run(alloc.id, alloc.poolId, alloc.ip, alloc.customerId, alloc.status, alloc.allocatedAt);
    res.status(201).json(alloc);
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) return res.status(409).json({ error: 'Address was allocated concurrently. Retry.' });
    res.status(400).json({ error: err.message });
  }
});

router.post('/ipam/allocations/:id/release', ...need('ipam.manage'), (req, res) => {
  const d = sqlite.getDB();
  const alloc = d.prepare('SELECT * FROM ip_allocations WHERE id = ?').get(req.params.id);
  const pool = alloc ? d.prepare('SELECT * FROM ip_pools WHERE id = ?').get(alloc.pool_id) : null;
  if (!recordVisible(req, pool)) return res.status(404).json({ error: 'Active allocation not found.' });
  const r = d.prepare("UPDATE ip_allocations SET status = 'released', released_at = ? WHERE id = ? AND status != 'released'")
    .run(new Date().toISOString(), req.params.id);
  if (!r.changes) return res.status(404).json({ error: 'Active allocation not found.' });
  res.json({ ok: true });
});

router.get('/ipam/stats', ...need('ipam.view'), (req, res) => {
  if (!sqlite.isAvailable()) return res.status(503).json({ error: 'SQLite is required for IPAM.' });
  const d = sqlite.getDB();
  sqlite.migrate({ silent: true });
  const scope = scopeFor(req.user, req);
  const pools = scope.all && !scope.tenantId ? d.prepare('SELECT * FROM ip_pools').all() : d.prepare('SELECT * FROM ip_pools WHERE tenant_id = ?').all(scope.tenantId);
  let capacity = 0;
  pools.forEach((p) => { const parsed = parseCidr(p.cidr); if (parsed) capacity += parsed.last - parsed.first + 1; });
  const allocated = scope.all && !scope.tenantId
    ? d.prepare("SELECT COUNT(*) c FROM ip_allocations WHERE status = 'allocated'").get().c
    : d.prepare("SELECT COUNT(*) c FROM ip_allocations a JOIN ip_pools p ON p.id = a.pool_id WHERE p.tenant_id = ? AND a.status = 'allocated'").get(scope.tenantId).c;
  res.json({ pools: pools.length, capacity, allocated, free: capacity - allocated, utilization: capacity ? Math.round((allocated / capacity) * 100) : 0 });
});

// ================= integrations =================
router.get('/integrations', ...need('integrations.view'), (req, res) => {
  const db = readDB();
  const cfg = integrationConfig(db);
  res.json({
    mikrotik: {
      configured: Boolean(cfg.mikrotik?.host),
      host: cfg.mikrotik?.host || null,
      port: cfg.mikrotik?.port || 8728,
      username: cfg.mikrotik?.username || null,
      tls: Boolean(cfg.mikrotik?.tls),
      password: maskSecret(cfg.mikrotik?.password),
      lastTest: cfg.mikrotik?.lastTest || null,
    },
    radius: {
      configured: Boolean(cfg.radius?.nasIp),
      nasIp: cfg.radius?.nasIp || null,
      enabled: Boolean(cfg.radius?.enabled),
      dbPath: cfg.radius?.dbPath || sqlite.DB_PATH,
    },
    smtp: {
      configured: Boolean(cfg.smtp?.host),
      host: cfg.smtp?.host || null,
      port: cfg.smtp?.port || 587,
      secure: Boolean(cfg.smtp?.secure),
      user: cfg.smtp?.user || null,
      from: cfg.smtp?.from || null,
      password: maskSecret(cfg.smtp?.pass),
      allowInsecureAuth: Boolean(cfg.smtp?.allowInsecureAuth),
      allowSelfSigned: Boolean(cfg.smtp?.allowSelfSigned),
      lastTest: cfg.smtp?.lastTest || null,
    },
    sms: {
      configured: sms.isConfigured(cfg.sms),
      provider: cfg.sms?.provider || null,
      senderId: cfg.sms?.senderId || null,
      accountSid: cfg.sms?.accountSid || null,
      apiKey: maskSecret(cfg.sms?.apiKey),
    },
    whatsapp: {
      configured: whatsapp.isConfigured(cfg.whatsapp),
      phoneId: cfg.whatsapp?.phoneId || null,
      token: maskSecret(cfg.whatsapp?.token),
    },
    olr: { configured: false, note: 'OLT/GPON adapters pending vendor hardware access' },
  });
});

router.put('/integrations/mikrotik', ...need('integrations.manage'), (req, res) => {
  const { host, port, username, password, tls, timeout } = req.body || {};
  if (!host || !username) return res.status(400).json({ error: 'host and username are required.' });
  const saved = updateDB((db) => {
    db.settings.integrations = db.settings.integrations || {};
    const prev = db.settings.integrations.mikrotik || {};
    db.settings.integrations.mikrotik = {
      ...prev, host, port: Number(port || 8728), username,
      password: password || prev.password || null,
      tls: Boolean(tls), timeout: Number(timeout || 5000),
    };
    return { host, port: Number(port || 8728), username, tls: Boolean(tls), password: maskSecret(db.settings.integrations.mikrotik.password) };
  });
  res.json(saved);
});

router.post('/integrations/mikrotik/test', ...need('integrations.manage'), async (req, res) => {
  const db = readDB();
  const cfg = mikrotikConfig(db);
  if (!cfg.host) return res.status(400).json({ error: 'MikroTik is not configured yet.' });
  const result = await mikrotik.testConnection(cfg);
  updateDB((d) => {
    d.settings.integrations.mikrotik.lastTest = { at: new Date().toISOString(), ok: result.ok, detail: result.ok ? null : result.error, latencyMs: result.latencyMs };
  });
  res.status(result.ok ? 200 : 502).json(result);
});

router.get('/integrations/mikrotik/sessions', ...need('integrations.view'), async (req, res) => {
  const db = readDB();
  const cfg = mikrotikConfig(db);
  if (!cfg.host) return res.status(400).json({ error: 'MikroTik is not configured yet.' });
  try {
    const sessions = await mikrotik.withClient(cfg, (c) => c.activeSessions());
    res.json({ ok: true, count: sessions.length, sessions });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message, category: err.category });
  }
});

router.post('/integrations/mikrotik/pppoe', ...need('integrations.manage'), async (req, res) => {
  const { username, password, profile } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'username and password are required.' });
  const db = readDB();
  const cfg = mikrotikConfig(db);
  if (!cfg.host) return res.status(400).json({ error: 'MikroTik is not configured yet.' });
  try {
    await mikrotik.withClient(cfg, (c) => c.addPppoeSecret({ name: username, password, profile, comment: 'provisioned by ISP Arena' }));
    updateDB((d) => {
      d.notifications.unshift({ id: uid('ntf'), title: 'PPPoE secret created', message: `${username} provisioned on ${cfg.host}.`, type: 'network', read: false, date: new Date().toISOString(), tenantId: req.user.tenantId || 'tnt_default', branchId: req.user.branchId || null });
    });
    res.status(201).json({ ok: true, username, host: cfg.host });
  } catch (err) {
    res.status(502).json({ ok: false, error: err.message, category: err.category });
  }
});

// ---------- RADIUS ----------
router.get('/radius/users', ...need('integrations.view'), (req, res) => {
  if (!sqlite.isAvailable()) return res.status(503).json({ error: 'SQLite is required for RADIUS.' });
  res.json({ users: radius.listUsers({ search: req.query.q || '' }), stats: radius.stats() });
});

router.post('/radius/users', ...need('integrations.manage'), (req, res) => {
  const { username, password, profile, staticIp, customerId, rateLimit } = req.body || {};
  try {
    const user = radius.upsertUser({ username, password, profile, staticIp, customerId, rateLimit, tenantId: req.user.tenantId });
    res.status(201).json(user);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post('/radius/users/:username/toggle', ...need('integrations.manage'), (req, res) => {
  try {
    res.json(radius.setEnabled(req.params.username, Boolean(req.body?.enabled)));
  } catch (err) {
    res.status(404).json({ error: err.message });
  }
});

router.delete('/radius/users/:username', ...need('integrations.manage'), (req, res) => {
  try { res.json(radius.deleteUser(req.params.username)); }
  catch (err) { res.status(400).json({ error: err.message }); }
});

router.get('/radius/accounting', ...need('integrations.view'), (req, res) => {
  if (!sqlite.isAvailable()) return res.status(503).json({ error: 'SQLite is required for RADIUS.' });
  res.json({ rows: radius.accounting({ username: req.query.username || '', limit: Number(req.query.limit || 50) }), stats: radius.stats() });
});

// ================= backups =================
router.get('/backups', ...need('backups.view'), (req, res) => res.json(backup.listBackups()));

router.post('/backups', ...need('backups.manage'), (req, res) => {
  try {
    res.status(201).json(backup.createBackup({ createdBy: req.user.email, note: req.body?.note || '' }));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/backups/:id/verify', ...need('backups.view'), (req, res) => {
  try { res.json(backup.verifyBackup({ id: req.params.id })); }
  catch (err) { res.status(400).json({ error: err.message }); }
});

router.post('/backups/:id/restore', ...need('backups.manage'), (req, res) => {
  // A restore replaces the WHOLE platform (every tenant's JSON store + SQLite
  // tables), so it is a platform-owner action only.
  if (req.user.role !== 'super_admin') return res.status(403).json({ error: 'Only the platform owner can restore backups.' });
  try { res.json(backup.restoreBackup({ id: req.params.id }, { restoredBy: req.user.email })); }
  catch (err) { res.status(400).json({ error: err.message }); }
});

router.delete('/backups/:id', ...need('backups.manage'), (req, res) => {
  try {
    if (!backup.deleteBackup({ id: req.params.id })) return res.status(404).json({ error: 'Backup not found.' });
    res.json({ ok: true });
  } catch {
    res.status(404).json({ error: 'Backup not found.' });
  }
});

router.get('/backups/integrity', ...need('backups.view'), (req, res) => res.json(backup.integrityCheck()));

// ================= security =================
const STAFF_ROLES = ['admin', 'manager', 'support', 'technician', 'customer'];
// The platform owner stays break-glass: policy can never lock the owner out.
const POLICY_ROLES = STAFF_ROLES.filter((r) => r !== 'super_admin');

function mfaPolicyView(db) {
  const requiredRoles = Array.isArray(db.settings?.security?.requireMfaForRoles)
    ? db.settings.security.requireMfaForRoles : [];
  const byRole = {};
  for (const role of STAFF_ROLES) {
    const users = (db.users || []).filter((u) => u.role === role);
    byRole[role] = { users: users.length, enrolled: users.filter((u) => u.mfa?.enabled).length };
  }
  const unenrolledRequired = (db.users || []).filter((u) => requiredRoles.includes(u.role) && !u.mfa?.enabled);
  return {
    requiredRoles,
    enforced: requiredRoles.length > 0,
    roles: STAFF_ROLES,
    byRole,
    usersRequiredWithoutMfa: unenrolledRequired.map((u) => ({ id: u.id, name: u.name, role: u.role })),
  };
}

router.get('/security/mfa-policy', ...need('security.view'), (req, res) => {
  res.json(mfaPolicyView(readDB()));
});

router.put('/security/mfa-policy', authRequired, requireRole('admin'), (req, res) => {
  const raw = req.body?.requiredRoles;
  if (!Array.isArray(raw)) return res.status(400).json({ error: 'requiredRoles must be an array of roles.' });
  const unique = [...new Set(raw.map((r) => String(r)))];
  const invalid = unique.filter((r) => !POLICY_ROLES.includes(r));
  if (invalid.length) {
    return res.status(400).json({
      error: `Role(s) cannot be enforced by policy: ${invalid.join(', ')}. Allowed: ${POLICY_ROLES.join(', ')}. The platform owner remains break-glass.`,
      code: 'INVALID_ROLE',
    });
  }
  const updated = updateDB((db) => {
    db.settings.security = { ...(db.settings.security || {}), requireMfaForRoles: unique };
    db.auditLog = db.auditLog || [];
    db.auditLog.unshift({
      id: uid('aud'), at: new Date().toISOString(), userId: req.user.id, userName: req.user.name, role: req.user.role,
      tenantId: req.user.tenantId || null, action: 'Updated MFA policy',
      detail: unique.length ? `MFA required for: ${unique.join(', ')}` : 'MFA no longer required for any role',
      status: 200, ip: req.ip,
    });
    return mfaPolicyView(db);
  });
  res.json(updated);
});

router.get('/security/status', ...need('security.view'), (req, res) => {
  const db = readDB();
  res.json({
    jwtSecretConfigured: Boolean(process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 16),
    productionMode: process.env.NODE_ENV === 'production',
    loginRateLimit: '8 attempts / 10 min per IP+email',
    apiRateLimit: '600 requests / min per IP',
    activeUsers: db.users.filter((u) => u.active !== false).length,
    usersWithWeakFlag: db.users.filter((u) => !u.tokenVersion).length,
    backups: backup.listBackups().length,
    sqlite: sqlite.isAvailable(),
    auditEntries: (db.auditLog || []).length,
    demoSuperAdmin: demoSuperAdminStatus(db),
    mfa: {
      requiredRoles: Array.isArray(db.settings?.security?.requireMfaForRoles) ? db.settings.security.requireMfaForRoles : [],
      usersEnrolled: (db.users || []).filter((u) => u.mfa?.enabled).length,
      usersRequiredWithoutMfa: (db.users || []).filter((u) => (db.settings?.security?.requireMfaForRoles || []).includes(u.role) && !u.mfa?.enabled).length,
    },
  });
});

router.get('/security/sessions', ...need('security.view'), (req, res) => {
  const db = readDB();
  res.json((db.sessions || []).slice(-100).reverse().map((s) => ({
    ...s,
    user: db.users.find((u) => u.id === s.userId)?.name || s.userId,
  })));
});

// ================= SMTP (real send) =================
router.put('/integrations/smtp', ...need('integrations.manage'), (req, res) => {
  const { host, port, secure, user, pass, from, allowInsecureAuth, allowSelfSigned } = req.body || {};
  if (!host || !from) return res.status(400).json({ error: 'host and from are required.' });
  const saved = updateDB((db) => {
    db.settings.integrations = db.settings.integrations || {};
    const prev = db.settings.integrations.smtp || {};
    db.settings.integrations.smtp = {
      host, port: Number(port || 587), secure: Boolean(secure),
      user: user || prev.user || null, pass: pass || prev.pass || null, from,
      allowInsecureAuth: Boolean(allowInsecureAuth),
      allowSelfSigned: Boolean(allowSelfSigned),
    };
    return {
      host, port: Number(port || 587), secure: Boolean(secure), user: user || prev.user || null, from,
      allowInsecureAuth: Boolean(allowInsecureAuth), allowSelfSigned: Boolean(allowSelfSigned),
      pass: maskSecret(db.settings.integrations.smtp.pass),
    };
  });
  res.json(saved);
});

router.post('/integrations/smtp/test', ...need('integrations.manage'), async (req, res) => {
  const db = readDB();
  const cfg = db.settings?.integrations?.smtp;
  const result = await mailer.verify(cfg);
  updateDB((d) => { d.settings.integrations.smtp.lastTest = { at: new Date().toISOString(), ...result }; });
  res.status(result.ok ? 200 : 502).json(result);
});

router.post('/integrations/smtp/send', ...need('integrations.manage'), async (req, res) => {
  const { to, subject, text } = req.body || {};
  const db = readDB();
  try {
    const result = await mailer.send(db.settings?.integrations?.smtp, { to, subject, text });
    updateDB((d) => {
      d.notifications.unshift({ id: uid('ntf'), title: 'Email sent', message: `${to}: ${subject}`, type: 'info', read: false, date: new Date().toISOString(), tenantId: req.user.tenantId || 'tnt_default', branchId: req.user.branchId || null });
    });
    res.json(result);
  } catch (err) {
    res.status(502).json({ ok: false, stage: err.stage, error: err.message });
  }
});

// ================= SMS / WhatsApp (real adapters) =================
router.put('/integrations/sms', ...need('integrations.manage'), (req, res) => {
  const { provider, accountSid, apiKey, senderId } = req.body || {};
  if (!provider || !senderId) return res.status(400).json({ error: 'provider and senderId are required.' });
  if (!['twilio'].includes(String(provider).toLowerCase())) {
    return res.status(400).json({ error: 'Unsupported provider. Supported: twilio.' });
  }
  const saved = updateDB((db) => {
    db.settings.integrations = db.settings.integrations || {};
    const prev = db.settings.integrations.sms || {};
    db.settings.integrations.sms = {
      provider: String(provider).toLowerCase(),
      accountSid: accountSid || prev.accountSid || null,
      apiKey: apiKey || prev.apiKey || null,
      senderId,
    };
    const out = { ...db.settings.integrations.sms, apiKey: maskSecret(db.settings.integrations.sms.apiKey) };
    return out;
  });
  res.json(saved);
});

router.post('/integrations/sms/test', ...need('integrations.manage'), async (req, res) => {
  const cfg = readDB().settings?.integrations?.sms;
  try {
    const result = await sms.send(cfg, { to: req.body?.to, text: req.body?.text || 'ISP Arena SMS test' });
    res.json(result);
  } catch (err) {
    res.status(502).json({ ok: false, stage: err.stage, status: err.status, error: err.message });
  }
});

router.put('/integrations/whatsapp', ...need('integrations.manage'), (req, res) => {
  const { phoneId, token } = req.body || {};
  if (!phoneId) return res.status(400).json({ error: 'phoneId is required.' });
  const saved = updateDB((db) => {
    db.settings.integrations = db.settings.integrations || {};
    const prev = db.settings.integrations.whatsapp || {};
    db.settings.integrations.whatsapp = { phoneId, token: token || prev.token || null };
    return { phoneId, token: maskSecret(db.settings.integrations.whatsapp.token) };
  });
  res.json(saved);
});

router.post('/integrations/whatsapp/test', ...need('integrations.manage'), async (req, res) => {
  const cfg = readDB().settings?.integrations?.whatsapp;
  try {
    const result = await whatsapp.send(cfg, { to: req.body?.to, text: req.body?.text || 'ISP Arena WhatsApp test' });
    res.json(result);
  } catch (err) {
    res.status(502).json({ ok: false, stage: err.stage, status: err.status, error: err.message });
  }
});

// ================= automation (suspend / reconnect) =================
router.get('/automation/status', ...need('billing.view'), (req, res) => {
  const db = readDB();
  const cfg = suspender.settingsOf(db);
  const defaulters = suspender.findDefaulters(db, cfg);
  const log = db.suspensionLog || [];
  res.json({
    settings: cfg,
    candidates: defaulters.length,
    outstanding: defaulters.reduce((s, d) => s + d.outstanding, 0),
    suspendedCustomers: db.customers.filter((c) => c.status === 'suspended').length,
    lastRun: db.automationLastRun || null,
    recent: log.slice(0, 10),
    smtpConfigured: Boolean(db.settings?.integrations?.smtp?.host),
  });
});

router.put('/automation/settings', ...need('settings.manage'), (req, res) => {
  const allowed = ['enabled', 'graceDays', 'disableRadius', 'disableMikrotik', 'notifyCustomer'];
  const updated = updateDB((db) => {
    db.settings.automation = { ...suspender.DEFAULTS, ...(db.settings.automation || {}) };
    for (const key of allowed) {
      if (req.body?.[key] !== undefined) {
        db.settings.automation[key] = key === 'graceDays' ? Math.max(0, Number(req.body[key])) : Boolean(req.body[key]);
      }
    }
    return db.settings.automation;
  });
  res.json(updated);
});

router.post('/automation/run', ...need('billing.update'), async (req, res) => {
  const dryRun = Boolean(req.body?.dryRun);
  try {
    const summary = await suspender.run({ dryRun, actor: req.user.email });
    if (!dryRun) updateDB((db) => { db.automationLastRun = summary; });
    res.json(summary);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/automation/history', ...need('billing.view'), (req, res) => {
  res.json(suspender.history(Number(req.query.limit || 50)));
});

module.exports = router;
