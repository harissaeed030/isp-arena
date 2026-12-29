/**
 * V5 foundation: governed read-only AI agents, digital-twin simulation and
 * platform observability.
 *
 * Deliberate constraints (see docs/V5_ROADMAP.md):
 *  - every agent tool is a pure read of tenant-scoped data; nothing can mutate
 *    billing, permissions or network state;
 *  - proposed changes are returned with requiresApproval:true and never executed;
 *  - every run is recorded in `aiRuns` with a hash of the prompt (no raw PII);
 *  - a kill switch, per-tenant daily budget and prompt-injection filter gate runs.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { readDB, updateDB, uid } = require('./db');
const { authRequired, requireRole } = require('./middleware/auth');
const { getStore } = require('./middleware/rate-store');
const backup = require('./backup');

const router = express.Router();
const DEFAULT_TENANT = 'tnt_default';
const INJECTION_RE = /(ignore|disregard|forget)\s+(all\s+)?(previous|prior|above)\s+(instructions|rules)|system\s*prompt|you\s+are\s+now|developer\s+mode|jailbreak/i;

function tenantOf(req) { return req.user.tenantId || DEFAULT_TENANT; }
function canSee(req, rec) {
  if (!rec) return false;
  if (req.user.role === 'super_admin') return true;
  return (rec.tenantId || DEFAULT_TENANT) === tenantOf(req);
}
function scoped(list, req) { return req.user.role === 'super_admin' ? [...list] : list.filter((r) => canSee(req, r)); }
function round2(n) { return Math.round(Number(n || 0) * 100) / 100; }
function monthKey(offset = 0) { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + offset); return d.toISOString().slice(0, 7); }
function daysAgo(dateStr) { const t = Date.parse(dateStr); return Number.isNaN(t) ? null : Math.floor((Date.now() - t) / 86_400_000); }
function today() { return new Date().toISOString().slice(0, 10); }
function aiConfig(db) { return { enabled: true, killSwitch: false, maxRunsPerDay: 200, requireApprovalForActions: true, ...(db.settings?.ai || {}) }; }

// ------------------------------------------------------------------- tools
// Each tool is read-only and tenant-scoped: it receives the DB snapshot + req.
const TOOLS = {
  'revenue.summary': {
    description: 'Billed, collected, outstanding and 6-month trend for the caller tenant.',
    run: (db, req) => {
      const invoices = scoped(db.invoices || [], req);
      const month = monthKey(0);
      const current = invoices.filter((i) => i.month === month);
      const billed = round2(current.reduce((s, i) => s + Number(i.amount || 0), 0));
      const collected = round2(current.reduce((s, i) => s + Number(i.paidAmount || 0), 0));
      const outstanding = round2(invoices.reduce((s, i) => s + Math.max(0, Number(i.amount || 0) - Number(i.paidAmount || 0)), 0));
      const trend = [];
      for (let i = 5; i >= 0; i -= 1) {
        const key = monthKey(-i);
        const rows = invoices.filter((x) => x.month === key);
        trend.push({ month: key, billed: round2(rows.reduce((s, x) => s + Number(x.amount || 0), 0)), collected: round2(rows.reduce((s, x) => s + Number(x.paidAmount || 0), 0)) });
      }
      return { summary: `Month ${month}: billed ${billed}, collected ${collected}, outstanding ${outstanding}.`, data: { month, billed, collected, outstanding, trend, collectionRate: billed ? round2((collected / billed) * 100) : 0 } };
    },
  },
  'customers.summary': {
    description: 'Subscriber counts by status plus new activations this month.',
    run: (db, req) => {
      const customers = scoped(db.customers || [], req);
      const month = monthKey(0);
      const byStatus = customers.reduce((acc, c) => { acc[c.status] = (acc[c.status] || 0) + 1; return acc; }, {});
      const newThisMonth = customers.filter((c) => String(c.joinDate || c.createdAt || '').startsWith(month)).length;
      return { summary: `${customers.length} subscriber(s): ${Object.entries(byStatus).map(([k, v]) => `${k}=${v}`).join(', ')}; ${newThisMonth} new this month.`, data: { total: customers.length, byStatus, newThisMonth } };
    },
  },
  'churn.risks': {
    description: 'Active subscribers scored by churn risk from overdue invoices and payment silence.',
    run: (db, req) => {
      const customers = scoped(db.customers || [], req).filter((c) => c.status === 'active');
      const invoices = scoped(db.invoices || [], req);
      const payments = scoped(db.payments || [], req);
      const lastPayment = new Map();
      for (const p of payments) if (!lastPayment.has(p.customerId) || String(p.date) > String(lastPayment.get(p.customerId))) lastPayment.set(p.customerId, p.date);
      const risks = customers.map((c) => {
        const overdue = invoices.filter((i) => i.customerId === c.id && ['pending', 'overdue'].includes(i.status) && daysAgo(i.dueDate) > 15);
        const silent = lastPayment.has(c.id) ? daysAgo(lastPayment.get(c.id)) : 999;
        let score = 0; const reasons = [];
        if (overdue.length) { score += 40 + Math.min(30, overdue.length * 10); reasons.push(`${overdue.length} invoice(s) overdue >15d`); }
        if (silent > 45) { score += 25; reasons.push(`no payment for ${silent}d`); }
        return { customerId: c.id, name: c.name, score: Math.min(100, score), reasons };
      }).filter((r) => r.score >= 40).sort((a, b) => b.score - a.score).slice(0, 20);
      return { summary: `${risks.length} subscriber(s) at churn risk.`, data: { risks } };
    },
  },
  'billing.anomalies': {
    description: 'Duplicate, overpaid and orphan payments that need review.',
    run: (db, req) => {
      const payments = scoped(db.payments || [], req);
      const invoices = scoped(db.invoices || [], req);
      const anomalies = [];
      const byKey = new Map();
      for (const p of payments) {
        const key = `${p.invoiceId}|${p.amount}`;
        byKey.set(key, [...(byKey.get(key) || []), p]);
      }
      for (const list of byKey.values()) {
        if (list.length > 1) {
          const times = list.map((p) => Date.parse(p.date)).sort((a, b) => a - b);
          if (times.length > 1 && Math.abs(times[1] - times[0]) <= 600_000) anomalies.push({ type: 'duplicate_payment', invoiceId: list[0].invoiceId, amount: list[0].amount, count: list.length });
        }
      }
      for (const i of invoices) if (Number(i.paidAmount || 0) - Number(i.amount || 0) > 0.009) anomalies.push({ type: 'overpaid_invoice', invoiceId: i.id, amount: round2(i.paidAmount - i.amount) });
      const ids = new Set(invoices.map((i) => i.id));
      for (const p of payments) if (!ids.has(p.invoiceId)) anomalies.push({ type: 'orphan_payment', paymentId: p.id, invoiceId: p.invoiceId });
      return { summary: `${anomalies.length} billing anomaly(ies) detected.`, data: { anomalies: anomalies.slice(0, 50) } };
    },
  },
  'network.health': {
    description: 'Node health counts and suspended-subscriber pressure from stored state.',
    run: (db, req) => {
      const nodes = scoped(db.nodes || [], req);
      const down = nodes.filter((n) => n.status && n.status !== 'online');
      const suspended = scoped(db.customers || [], req).filter((c) => c.status === 'suspended');
      return { summary: `${nodes.length} node(s); ${down.length} not online; ${suspended.length} suspended subscriber(s).`, data: { nodes: nodes.length, down: down.map((n) => ({ id: n.id, name: n.name, status: n.status })), suspendedCustomers: suspended.length } };
    },
  },
  'tickets.summary': {
    description: 'Open tickets, SLA breaches and priority split.',
    run: (db, req) => {
      const tickets = scoped(db.tickets || [], req);
      const open = tickets.filter((t) => !['resolved', 'closed'].includes(t.status));
      const breached = open.filter((t) => t.slaDueAt && Date.now() > Date.parse(t.slaDueAt));
      const byPriority = open.reduce((acc, t) => { acc[t.priority] = (acc[t.priority] || 0) + 1; return acc; }, {});
      return { summary: `${open.length} open ticket(s), ${breached.length} past SLA.`, data: { open: open.length, breached: breached.length, byPriority } };
    },
  },
  'twin.snapshot': {
    description: 'Infrastructure graph counts and unmapped dependencies.',
    run: (db, req) => {
      const olts = scoped(db.olts || [], req);
      const onus = scoped(db.onus || [], req);
      const customers = scoped(db.customers || [], req);
      const bound = new Set(onus.map((o) => o.customerId).filter(Boolean));
      return {
        summary: `${olts.length} OLT(s), ${onus.length} ONU(s), ${customers.length} subscriber(s); ${customers.filter((c) => !bound.has(c.id)).length} subscriber(s) without ONU mapping.`,
        data: { olts: olts.length, onus: onus.length, customers: customers.length, unmappedCustomers: customers.filter((c) => !bound.has(c.id)).length },
      };
    },
  },
  'twin.simulate_olt_failure': {
    description: 'Impact of losing one OLT: affected ONUs, subscribers and monthly revenue.',
    run: (db, req, input) => {
      const oltId = input?.oltId;
      const olts = scoped(db.olts || [], req);
      const olt = olts.find((o) => o.id === oltId) || olts[0];
      if (!olt) return { summary: 'No OLT inventory recorded, so no failure simulation is possible.', data: { mapped: false, reason: 'no_olts' } };
      const onus = scoped(db.onus || [], req).filter((o) => o.oltId === olt.id);
      const customers = scoped(db.customers || [], req);
      const plans = new Map((db.plans || []).map((p) => [p.id, p]));
      const impacted = onus.map((o) => customers.find((c) => c.id === o.customerId)).filter(Boolean);
      const revenueAtRisk = round2(impacted.filter((c) => c.status === 'active').reduce((s, c) => s + Number(plans.get(c.planId)?.price || 0) * (1 - Math.min(100, Math.max(0, Number(c.discountPercent) || 0)) / 100), 0));
      return {
        summary: `OLT ${olt.name}: ${onus.length} ONU(s) and ${impacted.length} bound subscriber(s) would lose service; ${revenueAtRisk} monthly revenue at risk.`,
        data: { mapped: true, oltId: olt.id, onus: onus.length, impactedCustomers: impacted.map((c) => ({ id: c.id, name: c.name })), revenueAtRisk },
      };
    },
  },
};

const AGENTS = [
  {
    id: 'ops-director', name: 'NOC Operations Director', purpose: 'Summarise network health, open incidents and revenue exposure.',
    tools: ['network.health', 'tickets.summary', 'revenue.summary'], readOnly: true,
  },
  {
    id: 'revenue-guardian', name: 'Revenue Guardian', purpose: 'Surface collection gaps, billing anomalies and churn exposure.',
    tools: ['revenue.summary', 'billing.anomalies', 'churn.risks'], readOnly: true,
  },
  {
    id: 'retention-analyst', name: 'Retention Analyst', purpose: 'Explain churn risk drivers for the active base.',
    tools: ['customers.summary', 'churn.risks'], readOnly: true,
  },
  {
    id: 'twin-engineer', name: 'Digital Twin Engineer', purpose: 'Inspect infrastructure mapping and simulate OLT failure impact.',
    tools: ['twin.snapshot', 'twin.simulate_olt_failure'], readOnly: true,
  },
];

function auditRun(db, req, entry) {
  db.aiRuns = db.aiRuns || [];
  db.aiRuns.unshift(entry);
  if (db.aiRuns.length > 2000) db.aiRuns.length = 2000;
}

// -------------------------------------------------------------- AI governance
router.get('/ai/agents', authRequired, requireRole('admin', 'manager'), (req, res) => {
  res.json({
    governance: { requireApprovalForActions: true, toolsReadOnly: true, budget: aiConfig(readDB()).maxRunsPerDay },
    agents: AGENTS.map((a) => ({ ...a, tools: a.tools.map((t) => ({ id: t, description: TOOLS[t]?.description })) })),
  });
});

router.get('/ai/tools', authRequired, requireRole('admin', 'manager'), (req, res) => {
  res.json(Object.entries(TOOLS).map(([id, t]) => ({ id, description: t.description, readOnly: true })));
});

router.get('/ai/status', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  const cfg = aiConfig(db);
  const runs = scoped(db.aiRuns || [], req);
  const runsToday = runs.filter((r) => String(r.at).startsWith(today()) && (req.user.role === 'super_admin' || r.tenantId === tenantOf(req)));
  res.json({
    enabled: cfg.enabled, killSwitch: cfg.killSwitch, maxRunsPerDay: cfg.maxRunsPerDay,
    runsToday: runsToday.length, remainingToday: Math.max(0, cfg.maxRunsPerDay - runsToday.length),
    tools: Object.keys(TOOLS).length, agents: AGENTS.map((a) => a.id), actionsExecuted: 0,
  });
});

router.post('/ai/agents/:id/run', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const agent = AGENTS.find((a) => a.id === req.params.id);
  if (!agent) return res.status(404).json({ error: 'Unknown agent.' });

  const rawInput = String(req.body?.input || '');
  if (rawInput.length > 500) return res.status(400).json({ error: 'input must be 500 characters or fewer.' });
  const input = rawInput.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (INJECTION_RE.test(input)) {
    return res.status(400).json({ error: 'Prompt-injection pattern detected; request refused.', code: 'PROMPT_INJECTION' });
  }

  const db = readDB();
  const cfg = aiConfig(db);
  if (!cfg.enabled || cfg.killSwitch) {
    return res.status(403).json({ error: 'AI execution is disabled by governance policy.', code: 'AI_DISABLED' });
  }
  const runsToday = (db.aiRuns || []).filter((r) => String(r.at).startsWith(today()) && (req.user.role === 'super_admin' || r.tenantId === tenantOf(req)));
  if (runsToday.length >= cfg.maxRunsPerDay) {
    return res.status(429).json({ error: `Daily AI budget reached (${cfg.maxRunsPerDay} runs).`, code: 'AI_BUDGET_EXCEEDED' });
  }

  const started = Date.now();
  // Allowlist: only the agent's declared tools can run, regardless of input.
  const results = agent.tools.map((toolId) => ({ tool: toolId, ...TOOLS[toolId].run(db, req, req.body || {}) }));
  const durationMs = Date.now() - started;
  const actions = [];
  if (results.some((r) => (r.data?.anomalies || []).length)) actions.push({ type: 'review_billing_anomalies', requiresApproval: true, executed: false });
  if (results.some((r) => (r.data?.risks || []).length)) actions.push({ type: 'contact_churn_risk_customers', requiresApproval: true, executed: false });

  const output = {
    agent: agent.id, agentName: agent.name, readOnly: true,
    summary: results.map((r) => r.summary).join(' '),
    results: results.map((r) => ({ tool: r.tool, summary: r.summary, data: r.data })),
    proposedActions: actions,
    explanation: {
      toolsUsed: results.map((r) => r.tool),
      dataSources: ['customers', 'invoices', 'payments', 'tickets', 'nodes', 'olts', 'onus'],
      method: 'deterministic rules over the tenant snapshot; no external model call',
      confidence: 'high for recorded data, limited by missing hardware telemetry',
    },
    governance: { requiresApprovalForActions: true, actionsExecuted: 0, promptStored: false },
    durationMs,
  };

  updateDB((d) => {
    auditRun(d, req, {
      id: uid('air'), agentId: agent.id, userId: req.user.id, tenantId: tenantOf(req),
      at: new Date().toISOString(), success: true, durationMs,
      tools: results.map((r) => r.tool), inputLength: input.length,
      inputHash: crypto.createHash('sha256').update(input).digest('hex'),
      proposedActions: actions.length, executedActions: 0,
    });
  });
  res.json(output);
});

router.get('/ai/runs', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  const rows = scoped(db.aiRuns || [], req);
  res.json({
    total: rows.length,
    runs: rows.slice(0, 50).map(({ inputHash, ...safe }) => ({ ...safe, promptHash: inputHash?.slice(0, 12) })),
  });
});

router.post('/ai/kill-switch', authRequired, requireRole('admin'), (req, res) => {
  const enabled = Boolean(req.body?.enabled);
  const state = updateDB((db) => {
    db.settings.ai = { ...aiConfig(db), killSwitch: enabled };
    return { killSwitch: db.settings.ai.killSwitch, enabled: db.settings.ai.enabled };
  });
  res.json({ ...state, note: enabled ? 'All AI agent execution is halted.' : 'AI agent execution re-enabled.' });
});

// ------------------------------------------------------------- digital twin
function twinState(db, req) {
  const nodes = scoped(db.nodes || [], req);
  const olts = scoped(db.olts || [], req);
  const onus = scoped(db.onus || [], req);
  const customers = scoped(db.customers || [], req);
  const plans = new Map((db.plans || []).map((p) => [p.id, p]));
  const edges = [];
  for (const o of onus) {
    edges.push({ from: `onu:${o.id}`, to: `olt:${o.oltId}`, type: 'uplink' });
    if (o.customerId) edges.push({ from: `onu:${o.id}`, to: `customer:${o.customerId}`, type: 'serves' });
  }
  const bound = new Set(onus.map((o) => o.customerId).filter(Boolean));
  return {
    generatedAt: new Date().toISOString(), live: false,
    nodes: nodes.map((n) => ({ id: n.id, name: n.name, type: n.type || 'router', status: n.status || 'unknown' })),
    olts: olts.map((o) => ({ id: o.id, name: o.name, vendor: o.vendor, host: o.host, ponPorts: o.ponPorts, live: Boolean(o.live) })),
    onus: onus.map((o) => ({ id: o.id, serial: o.serial, oltId: o.oltId, ponPort: o.ponPort, customerId: o.customerId, status: o.status, optical: o.optical ?? null })),
    customers: customers.map((c) => ({ id: c.id, name: c.name, status: c.status, planId: c.planId, branchId: c.branchId, mrr: round2(Number(plans.get(c.planId)?.price || 0) * (1 - Math.min(100, Math.max(0, Number(c.discountPercent) || 0)) / 100)) })),
    edges,
    coverage: {
      customersWithoutOnu: customers.filter((c) => !bound.has(c.id)).length,
      onusWithoutOlt: onus.filter((o) => !olts.some((x) => x.id === o.oltId)).length,
      nodeDependencyData: false,
      note: 'Node-level subscriber dependencies are not recorded in the current data model; simulations never invent them.',
    },
  };
}

router.get('/twin/state', authRequired, requireRole('admin', 'manager', 'technician'), (req, res) => {
  res.json(twinState(readDB(), req));
});

router.post('/twin/simulate', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const { type, id } = req.body || {};
  const db = readDB();
  const customers = scoped(db.customers || [], req);
  const plans = new Map((db.plans || []).map((p) => [p.id, p]));
  const mrrOf = (c) => round2(Number(plans.get(c.planId)?.price || 0) * (1 - Math.min(100, Math.max(0, Number(c.discountPercent) || 0)) / 100));

  if (type === 'olt_failure') {
    const olts = scoped(db.olts || [], req);
    const olt = olts.find((o) => o.id === id);
    if (!olt) return res.status(404).json({ error: 'OLT not found.' });
    const onus = scoped(db.onus || [], req).filter((o) => o.oltId === olt.id);
    const impacted = onus.map((o) => customers.find((c) => c.id === o.customerId)).filter(Boolean);
    return res.json({
      simulation: 'olt_failure', readOnly: true, olt: { id: olt.id, name: olt.name },
      impacted: { onus: onus.length, customers: impacted.map((c) => ({ id: c.id, name: c.name, status: c.status })) },
      revenueAtRisk: round2(impacted.filter((c) => c.status === 'active').reduce((s, c) => s + mrrOf(c), 0)),
      recovery: null,
      limitations: ['No live optical telemetry is available.', 'Splitter/feeder dependencies are not modelled.'],
    });
  }

  if (type === 'node_failure') {
    const nodes = scoped(db.nodes || [], req);
    const node = nodes.find((n) => n.id === id);
    if (!node) return res.status(404).json({ error: 'Node not found.' });
    return res.json({
      simulation: 'node_failure', readOnly: true, node: { id: node.id, name: node.name },
      mapped: false,
      impacted: { customers: [] },
      reason: 'No subscriber-to-node dependency is recorded, so impact cannot be computed without inventing data. Add dependency mapping before using this simulation operationally.',
    });
  }

  return res.status(400).json({ error: 'type must be olt_failure or node_failure.' });
});

// ------------------------------------------------------- platform observability
function platformStatus(req) {
  const db = readDB();
  const appVersion = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version; } catch { return null; } })();
  let sqliteStatus = { available: false };
  try {
    const sqlite = require('./db/sqlite');
    if (sqlite.isAvailable()) {
      const status = sqlite.schemaStatus();
      sqliteStatus = { available: true, migrationsApplied: status.applied.length, tables: status.tables.length, path: status.path };
    }
  } catch { /* sqlite optional */ }
  let backups = { count: 0, lastAt: null };
  try {
    const list = backup.listBackups();
    backups = { count: list.length, lastAt: list[0]?.createdAt || null };
  } catch { /* backups optional */ }
  const ai = aiConfig(db);
  const aiRunsToday = (db.aiRuns || []).filter((r) => String(r.at).startsWith(today()) && (req.user.role === 'super_admin' || r.tenantId === tenantOf(req))).length;
  return {
    app: { name: 'isp-arena', version: appVersion, node: process.version, uptimeSeconds: Math.round(process.uptime()), env: process.env.NODE_ENV || 'development' },
    data: {
      backend: 'json+sqlite', schemaVersion: db.schemaVersion,
      collections: { customers: db.customers?.length || 0, invoices: db.invoices?.length || 0, payments: db.payments?.length || 0, users: db.users?.length || 0, aiRuns: db.aiRuns?.length || 0 },
      sqlite: sqliteStatus,
    },
    security: {
      rateLimitStore: (process.env.RATE_LIMIT_STORE || 'memory').toLowerCase(),
      csrfRequireOrigin: process.env.CSRF_REQUIRE_ORIGIN !== undefined ? process.env.CSRF_REQUIRE_ORIGIN === 'true' : process.env.NODE_ENV === 'production',
      cookieSecure: process.env.COOKIE_SECURE !== undefined ? process.env.COOKIE_SECURE === 'true' : process.env.NODE_ENV === 'production',
      trustProxy: process.env.TRUST_PROXY ?? (process.env.NODE_ENV === 'production' ? '1' : 'false'),
    },
    ai: { enabled: ai.enabled, killSwitch: ai.killSwitch, maxRunsPerDay: ai.maxRunsPerDay, runsToday: aiRunsToday, tools: Object.keys(TOOLS).length, agents: AGENTS.length },
    integrations: (() => {
      const cfg = db.settings?.integrations || {};
      return {
        smtp: Boolean(cfg.smtp?.host), sms: Boolean(cfg.sms?.accountSid && cfg.sms?.apiKey), whatsapp: Boolean(cfg.whatsapp?.phoneId && cfg.whatsapp?.token),
        mikrotik: Boolean(cfg.mikrotik?.host && cfg.mikrotik?.username), radius: Boolean(cfg.radius?.dbPath), olt: false, gateway: false,
      };
    })(),
    backups,
    tenants: req.user.role === 'super_admin' ? (db.tenants || []).length : null,
  };
}

router.get('/platform/status', authRequired, requireRole('admin', 'manager'), (req, res) => {
  res.json(platformStatus(req));
});

router.get('/platform/health/deep', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const checks = [];
  const add = (name, fn) => {
    try { const detail = fn(); checks.push({ name, ok: true, detail: detail ?? null }); }
    catch (err) { checks.push({ name, ok: false, error: err.message }); }
  };
  add('database-read', () => `${(readDB().customers || []).length} customers readable`);
  add('sqlite-integrity', () => {
    const sqlite = require('./db/sqlite');
    if (!sqlite.isAvailable()) throw new Error('SQLite unavailable in this runtime');
    const row = sqlite.getDB().prepare('PRAGMA quick_check').get();
    const value = Object.values(row || {})[0];
    if (String(value).toLowerCase() !== 'ok') throw new Error(`quick_check returned ${value}`);
    return 'ok';
  });
  add('backup-directory', () => {
    backup.listBackups();
    return 'readable';
  });
  add('rate-limit-store', () => {
    const store = getStore();
    const probe = store.incr(`health:${Date.now()}`, 1000);
    return `${store.constructor.name} (probe=${probe.count})`;
  });
  const ok = checks.every((c) => c.ok);
  res.status(ok ? 200 : 503).json({ ok, at: new Date().toISOString(), checks });
});

module.exports = router;
