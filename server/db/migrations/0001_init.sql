-- 0001_init.sql — enterprise relational core
-- Runs inside a transaction managed by server/db/sqlite.js

CREATE TABLE IF NOT EXISTS tenants (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  slug        TEXT NOT NULL UNIQUE,
  domain      TEXT,
  plan        TEXT NOT NULL DEFAULT 'standard',
  status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'trial')),
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS branches (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  code       TEXT NOT NULL,
  city       TEXT,
  address    TEXT,
  phone      TEXT,
  status     TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, code)
);
CREATE INDEX IF NOT EXISTS idx_branches_tenant ON branches(tenant_id);

CREATE TABLE IF NOT EXISTS sessions (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  tenant_id     TEXT,
  token_version INTEGER NOT NULL DEFAULT 0,
  ip            TEXT,
  user_agent    TEXT,
  created_at    TEXT NOT NULL,
  revoked_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS ip_pools (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  branch_id  TEXT REFERENCES branches(id) ON DELETE SET NULL,
  name       TEXT NOT NULL,
  cidr       TEXT NOT NULL,
  gateway    TEXT,
  vlan       INTEGER,
  created_at TEXT NOT NULL,
  UNIQUE (tenant_id, cidr)
);
CREATE INDEX IF NOT EXISTS idx_ip_pools_tenant ON ip_pools(tenant_id);

CREATE TABLE IF NOT EXISTS ip_allocations (
  id           TEXT PRIMARY KEY,
  pool_id      TEXT NOT NULL REFERENCES ip_pools(id) ON DELETE CASCADE,
  ip           TEXT NOT NULL,
  customer_id  TEXT,
  status       TEXT NOT NULL DEFAULT 'allocated' CHECK (status IN ('allocated', 'reserved', 'released')),
  allocated_at TEXT NOT NULL,
  released_at  TEXT,
  UNIQUE (pool_id, ip)
);
CREATE INDEX IF NOT EXISTS idx_ip_alloc_pool ON ip_allocations(pool_id);
CREATE INDEX IF NOT EXISTS idx_ip_alloc_customer ON ip_allocations(customer_id);

-- FreeRADIUS-compatible tables (rlm_sql_sqlite).
CREATE TABLE IF NOT EXISTS radcheck (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  username  TEXT NOT NULL,
  attribute TEXT NOT NULL,
  op        TEXT NOT NULL DEFAULT ':=',
  value     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_radcheck_username ON radcheck(username);

CREATE TABLE IF NOT EXISTS radreply (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  username  TEXT NOT NULL,
  attribute TEXT NOT NULL,
  op        TEXT NOT NULL DEFAULT '=',
  value     TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_radreply_username ON radreply(username);

CREATE TABLE IF NOT EXISTS radacct (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  acctsessionid   TEXT NOT NULL UNIQUE,
  username        TEXT NOT NULL,
  nasipaddress    TEXT,
  acctstarttime   TEXT,
  acctstoptime    TEXT,
  acctinputoctets INTEGER NOT NULL DEFAULT 0,
  acctoutputoctets INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_radacct_username ON radacct(username);

CREATE TABLE IF NOT EXISTS radius_users (
  id         TEXT PRIMARY KEY,
  tenant_id  TEXT,
  username   TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  profile    TEXT,
  static_ip  TEXT,
  enabled    INTEGER NOT NULL DEFAULT 1,
  customer_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS backups (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL CHECK (kind IN ('sqlite', 'json', 'full')),
  filename   TEXT NOT NULL,
  checksum   TEXT NOT NULL,
  size       INTEGER NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_backups_created ON backups(created_at DESC);
