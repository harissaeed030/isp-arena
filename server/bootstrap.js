/**
 * Boot-time bootstrap:
 *  1. apply SQLite migrations
 *  2. mirror tenants/branches from the JSON store into SQLite (idempotent)
 *  3. seed demo IPAM + RADIUS data only when those tables are empty
 *
 * Safe by design: never overwrites existing rows, never reseeds a populated table.
 */
const sqlite = require('./db/sqlite');
const { readDB } = require('./db');
const radius = require('./integrations/radius');

function mirrorTenants(db) {
  if (!sqlite.isAvailable()) return { skipped: true };
  const d = sqlite.getDB();
  let inserted = 0;
  for (const t of db.tenants || []) {
    const exists = d.prepare('SELECT id FROM tenants WHERE id = ?').get(t.id);
    if (!exists) {
      d.prepare('INSERT INTO tenants (id, name, slug, domain, plan, status, created_at) VALUES (?,?,?,?,?,?,?)')
        .run(t.id, t.name, t.slug, t.domain || null, t.plan || 'standard', t.status || 'active', t.createdAt || new Date().toISOString());
      inserted++;
    }
  }
  let branches = 0;
  for (const b of db.branches || []) {
    const exists = d.prepare('SELECT id FROM branches WHERE id = ?').get(b.id);
    if (!exists) {
      d.prepare('INSERT INTO branches (id, tenant_id, name, code, city, address, phone, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(b.id, b.tenantId, b.name, b.code, b.city || '', b.address || '', b.phone || '', b.status || 'active', b.createdAt || new Date().toISOString());
      branches++;
    }
  }
  return { tenants: inserted, branches };
}

function seedDemoIPAM() {
  if (!sqlite.isAvailable()) return { skipped: true };
  const d = sqlite.getDB();
  const existing = d.prepare('SELECT COUNT(*) c FROM ip_pools').get().c;
  if (existing > 0) return { skipped: true, pools: existing };

  const now = new Date().toISOString();
  const branchExists = (id) => Boolean(d.prepare('SELECT id FROM branches WHERE id = ?').get(id));
  const pools = [
    { id: 'pool_demo_pppoe', name: 'PPPoE Residential — Karachi', cidr: '10.10.0.0/22', gateway: '10.10.0.1', vlan: 100 },
    { id: 'pool_demo_biz', name: 'Business Static — Karachi', cidr: '10.20.0.0/24', gateway: '10.20.0.1', vlan: 200 },
    { id: 'pool_demo_lhr', name: 'PPPoE Residential — Lahore', cidr: '10.30.0.0/23', gateway: '10.30.0.1', vlan: 100 },
  ];
  sqlite.tx((tx) => {
    for (const p of pools) {
      tx.prepare('INSERT INTO ip_pools (id, tenant_id, branch_id, name, cidr, gateway, vlan, created_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(p.id, 'tnt_default', branchExists(p.id.includes('lhr') ? 'brn_lhr' : 'brn_main') ? (p.id.includes('lhr') ? 'brn_lhr' : 'brn_main') : null, p.name, p.cidr, p.gateway, p.vlan, now);
    }
  });
  return { seeded: pools.length };
}

function seedDemoRadius() {
  if (!sqlite.isAvailable()) return { skipped: true };
  const d = sqlite.getDB();
  const existing = d.prepare('SELECT COUNT(*) c FROM radius_users').get().c;
  if (existing > 0) return { skipped: true, users: existing };
  const demo = [
    { username: 'pppoe.ahmed', password: 'Demo@12345', profile: 'Home-20M', rateLimit: '20M/10M', staticIp: null },
    { username: 'pppoe.fatima', password: 'Demo@12345', profile: 'Fiber-100M', rateLimit: '100M/50M', staticIp: null },
    { username: 'biz.almadina', password: 'Demo@12345', profile: 'Business-50M', rateLimit: '50M/50M', staticIp: '10.20.0.10' },
  ];
  demo.forEach((u) => radius.upsertUser({ ...u, tenantId: 'tnt_default' }));
  return { seeded: demo.length };
}

function bootstrap() {
  const report = { sqlite: sqlite.isAvailable(), migrations: [], mirror: null, ipam: null, radius: null };
  if (!sqlite.isAvailable()) return report;
  report.migrations = sqlite.migrate({ silent: true }).map((m) => m.file);
  const db = readDB();
  report.mirror = mirrorTenants(db);
  report.ipam = seedDemoIPAM();
  report.radius = seedDemoRadius();
  return report;
}

module.exports = { bootstrap, mirrorTenants, seedDemoIPAM, seedDemoRadius };
