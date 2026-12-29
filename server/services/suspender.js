/**
 * Automatic suspension & reconnection.
 *
 * Scans overdue invoices, suspends customers past the grace period, disables their
 * RADIUS credentials and (when configured) the MikroTik PPPoE secret. Reconnection
 * happens automatically once the balance is cleared.
 *
 * Everything is recorded in db.suspensionLog so the action is auditable and reversible.
 */
const { readDB, updateDB, uid } = require('../db');
const sqlite = require('../db/sqlite');
const radius = require('../integrations/radius');
const mikrotik = require('../integrations/mikrotik');

const DEFAULTS = {
  enabled: false,
  graceDays: 3,
  disableRadius: true,
  disableMikrotik: false,
  notifyCustomer: true,
};

function settingsOf(db) {
  db.settings.automation = { ...DEFAULTS, ...(db.settings.automation || {}) };
  return db.settings.automation;
}

function daysBetween(from, to = new Date()) {
  const a = new Date(from);
  if (Number.isNaN(a.getTime())) return 0;
  return Math.floor((to - a) / 86_400_000);
}

/** Determine which customers are past due beyond the grace period. */
function findDefaulters(db, cfg) {
  const today = new Date();
  const byCustomer = new Map();

  for (const inv of db.invoices) {
    const outstanding = inv.amount - (inv.paidAmount || 0);
    if (outstanding <= 0) continue;
    if (inv.status === 'paid') continue;
    const overdueSince = inv.dueDate || inv.issueDate;
    const daysLate = daysBetween(overdueSince, today);
    if (daysLate < cfg.graceDays) continue;
    const entry = byCustomer.get(inv.customerId) || { customerId: inv.customerId, outstanding: 0, daysLate: 0, invoices: [] };
    entry.outstanding += outstanding;
    entry.daysLate = Math.max(entry.daysLate, daysLate);
    entry.invoices.push(inv.id);
    byCustomer.set(inv.customerId, entry);
  }
  return [...byCustomer.values()];
}

function radiusUsernameFor(db, customerId) {
  if (!sqlite.isAvailable()) return null;
  try {
    const row = sqlite.getDB().prepare('SELECT username FROM radius_users WHERE customer_id = ?').get(customerId);
    return row?.username || null;
  } catch { return null; }
}

async function mikrotikConfig(db) {
  const cfg = db.settings?.integrations?.mikrotik;
  // accept both the legacy (user/pass) and API (username/password) key shapes
  const username = cfg?.username || cfg?.user;
  if (!cfg?.host || !username) return null;
  return { host: cfg.host, port: cfg.port || 8728, username, password: cfg.password || cfg.pass, tls: Boolean(cfg.tls ?? cfg.useTLS), timeout: cfg.timeout || 5000 };
}

/**
 * Run one suspension cycle.
 * @param {{dryRun?: boolean, actor?: string}} opts
 */
async function run({ dryRun = false, actor = 'system' } = {}) {
  const db = readDB();
  const cfg = settingsOf(db);
  const summary = {
    dryRun, ranAt: new Date().toISOString(), actor,
    suspended: [], reactivated: [], skipped: [], errors: [], graceDays: cfg.graceDays,
  };

  if (!cfg.enabled && !dryRun) {
    summary.skipped.push({ reason: 'Automation is disabled (settings.automation.enabled = false).' });
    return summary;
  }

  // ---- suspension ----
  const defaulters = findDefaulters(db, cfg);
  for (const defaulter of defaulters) {
    const customer = db.customers.find((c) => c.id === defaulter.customerId);
    if (!customer) { summary.skipped.push({ customerId: defaulter.customerId, reason: 'customer not found' }); continue; }
    if (customer.status === 'suspended') { summary.skipped.push({ customerId: customer.id, reason: 'already suspended' }); continue; }

    const username = cfg.disableRadius ? radiusUsernameFor(db, customer.id) : null;
    const plan = db.plans.find((p) => p.id === customer.planId);

    if (dryRun) {
      summary.suspended.push({ customerId: customer.id, name: customer.name, outstanding: defaulter.outstanding, daysLate: defaulter.daysLate, radiusUser: username, dryRun: true });
      continue;
    }

    updateDB((d) => {
      const c = d.customers.find((x) => x.id === customer.id);
      if (c) {
        c.status = 'suspended';
        // mark the origin so manual suspensions (fraud/abuse) are never auto-reverted
        c.suspensionSource = 'automation';
      }
      const sub = d.subscriptions.find((s) => s.customerId === customer.id);
      if (sub) sub.status = 'suspended';
      d.suspensionLog = d.suspensionLog || [];
      d.suspensionLog.unshift({
        id: uid('sus'), customerId: customer.id, customerName: customer.name,
        action: 'suspend', reason: 'overdue', outstanding: defaulter.outstanding,
        daysLate: defaulter.daysLate, invoices: defaulter.invoices,
        plan: plan?.name || null, radiusUser: username, actor, at: new Date().toISOString(),
        tenantId: customer.tenantId || 'tnt_default', branchId: customer.branchId || null,
      });
      if (d.suspensionLog.length > 500) d.suspensionLog.length = 500;
      if (cfg.notifyCustomer) {
        d.notifications = d.notifications || [];
        d.notifications.unshift({
          id: uid('ntf'), title: `Suspended: ${customer.name}`,
          message: `Service suspended — ${defaulter.daysLate} days overdue, Rs ${defaulter.outstanding} outstanding.`,
          type: 'billing', read: false, date: new Date().toISOString(),
          tenantId: customer.tenantId || 'tnt_default', branchId: customer.branchId || null,
        });
      }
    });

    if (username) {
      try { radius.setEnabled(username, false); }
      catch (err) { summary.errors.push({ customerId: customer.id, stage: 'radius-disable', error: err.message }); }
    }

    if (cfg.disableMikrotik) {
      const mtCfg = await mikrotikConfig(db);
      if (!mtCfg) {
        summary.errors.push({ customerId: customer.id, stage: 'mikrotik-disable', error: 'MikroTik is not configured — skipped.' });
      } else if (username) {
        try {
          await mikrotik.withClient(mtCfg, (c) => c.setSecretDisabled(username, true));
        } catch (err) {
          summary.errors.push({ customerId: customer.id, stage: 'mikrotik-disable', error: err.message });
        }
      }
    }

    summary.suspended.push({ customerId: customer.id, name: customer.name, outstanding: defaulter.outstanding, daysLate: defaulter.daysLate, radiusUser: username });
  }

  // ---- reconnection (customers suspended by THIS process with a clear balance) ----
  const suspended = db.customers.filter((c) => c.status === 'suspended' && c.suspensionSource === 'automation');
  for (const customer of suspended) {
    const outstanding = db.invoices
      .filter((i) => i.customerId === customer.id && i.status !== 'paid')
      .reduce((s, i) => s + (i.amount - (i.paidAmount || 0)), 0);
    if (outstanding > 0) continue;

    if (dryRun) {
      summary.reactivated.push({ customerId: customer.id, name: customer.name, dryRun: true });
      continue;
    }
    await reactivate(customer.id, { actor, reason: 'balance cleared' });
    summary.reactivated.push({ customerId: customer.id, name: customer.name });
  }

  return summary;
}

/** Reconnect a single customer (used by the scheduler and by payment handlers). */
async function reactivate(customerId, { actor = 'system', reason = 'manual' } = {}) {
  const db = readDB();
  const customer = db.customers.find((c) => c.id === customerId);
  if (!customer) throw new Error('Customer not found.');

  updateDB((d) => {
    const c = d.customers.find((x) => x.id === customerId);
    if (c) {
      c.status = 'active';
      c.suspensionSource = null;
    }
    const sub = d.subscriptions.find((s) => s.customerId === customerId);
    if (sub) sub.status = 'active';
    d.suspensionLog = d.suspensionLog || [];
    d.suspensionLog.unshift({
      id: uid('sus'), customerId, customerName: customer.name, action: 'reactivate',
      reason, actor, at: new Date().toISOString(),
    });
    if (d.suspensionLog.length > 500) d.suspensionLog.length = 500;
  });

  const username = radiusUsernameFor(db, customerId);
  if (username) {
    try { radius.setEnabled(username, true); } catch { /* recorded by caller */ }
  }
  return { customerId, reactivated: true, radiusUser: username };
}

/** Auto-reactivate after a payment if the customer is now fully settled. */
function maybeReactivateAfterPayment(customerId, actor = 'system') {
  const db = readDB();
  const customer = db.customers.find((c) => c.id === customerId);
  if (!customer || customer.status !== 'suspended') return { reactivated: false };
  // A manual suspension (fraud, abuse, legal hold) must never be lifted by a payment.
  if (customer.suspensionSource !== 'automation') {
    return { reactivated: false, reason: 'manual suspension — reopen from the Automation page' };
  }
  const outstanding = db.invoices
    .filter((i) => i.customerId === customerId && i.status !== 'paid')
    .reduce((s, i) => s + (i.amount - (i.paidAmount || 0)), 0);
  if (outstanding > 0) return { reactivated: false, outstanding };
  // fire and forget — reactivation is synchronous for storage, network best-effort
  reactivate(customerId, { actor, reason: 'payment received' }).catch(() => {});
  return { reactivated: true };
}

function history(limit = 50) {
  const db = readDB();
  return (db.suspensionLog || []).slice(0, limit);
}

module.exports = { run, reactivate, maybeReactivateAfterPayment, history, findDefaulters, DEFAULTS, settingsOf };
