/**
 * Multi-tenancy, roles and permissions for the JSON operational store.
 * (Relational tenant/branch/session data lives in SQLite — see db/sqlite.js.)
 */
const DEFAULT_TENANT = 'tnt_default';
const DEFAULT_BRANCH = 'brn_main';

const PERMISSION_GROUPS = {
  plans: ['view', 'manage'],
  customers: ['view', 'create', 'update', 'delete'],
  billing: ['view', 'create', 'update', 'delete'],
  tickets: ['view', 'create', 'update', 'assign'],
  network: ['view', 'manage'],
  inventory: ['view', 'manage'],
  leads: ['view', 'manage', 'convert'],
  finance: ['view', 'manage'],
  reports: ['view', 'export'],
  jobs: ['view', 'manage'],
  users: ['view', 'manage'],
  settings: ['view', 'manage'],
  audit: ['view'],
  tenants: ['view', 'manage'],
  branches: ['view', 'manage'],
  ipam: ['view', 'manage'],
  integrations: ['view', 'manage'],
  backups: ['view', 'manage'],
  security: ['view', 'manage'],
  portal: ['view'],
};

const ALL_PERMISSIONS = Object.entries(PERMISSION_GROUPS).flatMap(([group, actions]) =>
  actions.map((a) => `${group}.${a}`)
);

const ROLE_PERMISSIONS = {
  super_admin: ['*'],
  admin: ALL_PERMISSIONS.filter((p) => !p.startsWith('tenants.')),
  manager: [
    'plans.view', 'plans.manage',
    'customers.view', 'customers.create', 'customers.update', 'customers.delete',
    'billing.view', 'billing.create', 'billing.update', 'billing.delete',
    'tickets.view', 'tickets.create', 'tickets.update', 'tickets.assign',
    'network.view', 'network.manage',
    'inventory.view', 'inventory.manage',
    'leads.view', 'leads.manage', 'leads.convert',
    'finance.view', 'finance.manage',
    'reports.view', 'reports.export',
    'jobs.view', 'jobs.manage',
    'settings.view', 'settings.manage',
    'audit.view', 'ipam.view', 'ipam.manage', 'integrations.view',
    'users.view', 'branches.view', 'backups.view', 'security.view',
  ],
  support: [
    'customers.view', 'customers.create', 'customers.update',
    'billing.view', 'billing.create', 'billing.update',
    'tickets.view', 'tickets.create', 'tickets.update', 'tickets.assign',
    'leads.view', 'leads.manage', 'leads.convert',
    'jobs.view', 'jobs.manage',
    'reports.view', 'ipam.view',
  ],
  technician: [
    'tickets.view', 'tickets.update',
    'network.view', 'network.manage',
    'inventory.view', 'inventory.manage',
    'jobs.view', 'jobs.manage',
    'ipam.view', 'customers.view',
  ],
  customer: ['portal.view'],
};

function permissionsFor(user) {
  if (!user) return [];
  const base = ROLE_PERMISSIONS[user.role] || [];
  if (base.includes('*')) return ALL_PERMISSIONS;
  const extra = Array.isArray(user.permissions) ? user.permissions : [];
  const denied = Array.isArray(user.deniedPermissions) ? user.deniedPermissions : [];
  const merged = new Set([...base, ...extra]);
  denied.forEach((d) => merged.delete(d));
  return [...merged].sort();
}

function can(user, permission) {
  if (!user) return false;
  const perms = user.permissionsResolved ? user.permissionsResolved : permissionsFor(user);
  if (perms.includes('*') || perms.includes(permission)) return true;
  const [group] = permission.split('.');
  return perms.includes(`${group}.*`);
}

function isSuperAdmin(user) {
  return user?.role === 'super_admin';
}

/**
 * Describe the break-glass demo account without exposing its credentials.
 * `wouldInject` is true only when an existing demo database has no owner and
 * the operator explicitly enabled the development/demo injection path.
 */
function demoSuperAdminStatus(db) {
  const users = Array.isArray(db?.users) ? db.users : [];
  const isDemoDatabase = users.some((u) => u.email === 'admin@isparena.com');
  const hasSuperAdmin = users.some((u) => u.role === 'super_admin');
  const injectionEnabled = process.env.ISP_SEED_DEMO === '1' || process.env.NODE_ENV === 'development';
  return {
    injectionEnabled,
    isDemoDatabase,
    accountPresent: hasSuperAdmin,
    wouldInject: Boolean(injectionEnabled && isDemoDatabase && !hasSuperAdmin),
  };
}

/** Tenant scope for a user: super admins see everything (optional ?tenantId=). */
function scopeFor(user, req) {
  if (isSuperAdmin(user)) {
    return { tenantId: req?.query?.tenantId || req?.headers?.['x-tenant-id'] || null, all: true };
  }
  return { tenantId: user?.tenantId || DEFAULT_TENANT, all: false };
}

function inScope(record, scope) {
  if (!scope) return true;
  // `all` means the platform-wide view only when no tenant was explicitly
  // selected. A super admin's ?tenantId=/x-tenant-id must still narrow results.
  if (scope.all && !scope.tenantId) return true;
  return (record.tenantId || DEFAULT_TENANT) === scope.tenantId;
}

/** Idempotent migration of the JSON store for tenancy + sessions. */
const SCHEMA_VERSION = 9;

function migrateJSON(db) {
  let changed = false;
  const now = new Date().toISOString();

  if (!db.tenants) {
    db.tenants = [{
      id: DEFAULT_TENANT, name: 'ISP Arena HQ', slug: 'isp-arena', domain: 'isparena.com',
      plan: 'enterprise', status: 'active', createdAt: now,
    }];
    changed = true;
  }
  if (!db.branches) {
    db.branches = [{
      id: DEFAULT_BRANCH, tenantId: DEFAULT_TENANT, name: 'Head Office', code: 'HQ',
      city: 'Karachi', address: 'Shahrah-e-Faisal', phone: '0800-1234567', status: 'active', createdAt: now,
    }];
    changed = true;
  }
  if (!db.passwordResets) { db.passwordResets = []; changed = true; }
  if (!db.sessions) { db.sessions = []; changed = true; }

  const collections = [
    'users', 'customers', 'subscriptions', 'invoices', 'payments', 'tickets', 'nodes',
    'jobs', 'inventory', 'leads', 'expenses', 'notifications', 'usage', 'auditLog',
  ];
  for (const name of collections) {
    for (const record of db[name] || []) {
      if (!record.tenantId) { record.tenantId = DEFAULT_TENANT; changed = true; }
      if (!record.branchId) { record.branchId = DEFAULT_BRANCH; changed = true; }
    }
  }
  for (const u of db.users || []) {
    if (u.tokenVersion === undefined) { u.tokenVersion = 0; changed = true; }
  }
  // V5 governance arrives fail-closed for databases that predate it: old installs
  // must not silently start executing AI. Fresh seeds opt in explicitly.
  db.settings = db.settings || {};
  if (!db.settings.ai) {
    db.settings.ai = {
      enabled: false, killSwitch: true, maxRunsPerDay: 200, requireApprovalForActions: true,
      requireDualControl: true, proposalTtlDays: 7,
    };
    changed = true;
  }
  if (!db.settings.events) {
    db.settings.events = { enabled: true, retentionDays: 30, maxRows: 5000 };
    changed = true;
  }
  if (!db.settings.workflows) {
    db.settings.workflows = { enabled: true, maxRulesPerTenant: 20, maxProposalsPerRun: 10 };
    changed = true;
  }
  if (!db.settings.security) {
    // Default is opt-in: no role is forced to enroll until an admin says so.
    db.settings.security = { requireMfaForRoles: [] };
    changed = true;
  }
  // Upgrade path: add the platform owner to demo databases, but ONLY when the
  // operator explicitly opts in. A staging environment holding copied production
  // data must never silently gain a known-credential super admin.
  //   NODE_ENV=development  → injected (local demo convenience)
  //   ISP_SEED_DEMO=1       → injected (explicit opt-in for tests/demos)
  //   anything else         → never injected
  const demoStatus = demoSuperAdminStatus(db);
  if (demoStatus.wouldInject) {
    const bcrypt = require('bcryptjs');
    db.users.push({
      id: 'usr_super', name: 'Platform Owner', email: 'super@isparena.com',
      password: bcrypt.hashSync('super123', 10), role: 'super_admin', avatar: 'PO',
      active: true, tenantId: 'tnt_default', branchId: 'brn_main', tokenVersion: 0,
      createdAt: new Date().toISOString().slice(0, 10),
    });
    changed = true;
  }
  // Bump when additive collections/fields are introduced (4 = OLT/ONU/HR data).
  if (db.schemaVersion !== SCHEMA_VERSION) { db.schemaVersion = SCHEMA_VERSION; changed = true; }
  return changed;
}

module.exports = {
  DEFAULT_TENANT, DEFAULT_BRANCH, PERMISSION_GROUPS, ALL_PERMISSIONS, ROLE_PERMISSIONS,
  permissionsFor, can, isSuperAdmin, demoSuperAdminStatus, scopeFor, inScope, migrateJSON,
};
