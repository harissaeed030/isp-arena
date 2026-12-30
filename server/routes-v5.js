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
const scheduler = require('./services/workflow-scheduler');
const twinRecovery = require('./services/twin-recovery');
const orchestrator = require('./services/agent-orchestrator');
const { authRequired, requireRole, requireStepUp } = require('./middleware/auth');
const { getStore } = require('./middleware/rate-store');
const backup = require('./backup');
const { eventConfig } = require('./middleware/events');
const { buildSpec } = require('./openapi');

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
function aiConfig(db) {
  return {
    enabled: true, killSwitch: false, maxRunsPerDay: 200, requireApprovalForActions: true,
    requireDualControl: true, proposalTtlDays: 7, ...(db.settings?.ai || {}),
  };
}

// Every action an agent may propose. `executable` is only true for internal,
// reversible administrative work; billing, permissions, customer contact and
// network configuration always stay manual.
const ACTIONS = {
  review_billing_anomalies: {
    title: 'Review billing anomalies', executable: false,
    reason: 'Money-affecting records must be corrected by a human; no automatic billing change is permitted.',
  },
  contact_churn_risk_customers: {
    title: 'Contact churn-risk subscribers', executable: false,
    reason: 'Outbound customer communication is never automated; a human sends it.',
  },
  open_review_ticket: {
    title: 'Open an internal review ticket', executable: true,
    reason: 'Creates an internal ticket only — no customer contact, billing or network change.',
  },
};

const EXECUTORS = {
  open_review_ticket: (db, proposal) => {
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    const ticket = {
      id: uid('tkt'), customerId: null, subject: `AI review: ${proposal.title}`,
      category: 'AI Review', priority: 'low', status: 'open', assignee: null,
      slaDueAt: new Date(now.getTime() + 72 * 3_600_000).toISOString(), slaHours: 72, slaBreached: false,
      createdAt: day, updatedAt: day, description: proposal.summary,
      messages: [{ from: 'system', text: `Created from approved AI proposal ${proposal.id} (run ${proposal.runId}).`, date: day }],
      tenantId: proposal.tenantId, branchId: null, source: 'ai_proposal', proposalId: proposal.id,
    };
    db.tickets = db.tickets || [];
    db.tickets.push(ticket);
    return { ticketId: ticket.id };
  },
};

function proposalTtlDays(db) {
  const raw = Number(aiConfig(db).proposalTtlDays);
  return Math.min(30, Math.max(1, Number.isFinite(raw) ? raw : 7));
}
function isExpired(proposal) { return Date.parse(proposal.expiresAt) < Date.now(); }
// A pending proposal past its deadline reports as expired without a write.
function displayStatus(p) { return p.status === 'pending' && isExpired(p) ? 'expired' : p.status; }
function publicProposal(p) {
  return {
    id: p.id, runId: p.runId, agentId: p.agentId, actionType: p.actionType, title: p.title,
    summary: p.summary, executable: Boolean(p.executable), executionNote: p.executionNote,
    status: displayStatus(p), proposedBy: p.proposedBy, createdAt: p.createdAt, expiresAt: p.expiresAt,
    decision: p.decision || null, execution: p.execution || null,
  };
}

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

/**
 * Pure computation for one agent: only its declared tools run, nothing is
 * persisted. Shared by `POST /ai/agents/:id/run` and the orchestrator so the two
 * paths can never drift apart in behaviour.
 */
function computeAgentRun(agent, db, req, input = {}) {
  const results = agent.tools.map((toolId) => ({ tool: toolId, ...TOOLS[toolId].run(db, req, input) }));
  const anomalies = results.flatMap((r) => r.data?.anomalies || []);
  const risks = results.flatMap((r) => r.data?.risks || []);
  const actions = [];
  if (anomalies.length) actions.push({ type: 'review_billing_anomalies', summary: `${anomalies.length} billing anomaly(ies) need human review.` });
  if (risks.length) actions.push({ type: 'contact_churn_risk_customers', summary: `${risks.length} subscriber(s) scored as churn risk.` });
  if (actions.length) actions.push({ type: 'open_review_ticket', summary: `${actions.length} finding(s) from ${agent.name} need an internal follow-up.` });
  return { results, actions };
}

function auditRun(db, req, entry) {
  db.aiRuns = db.aiRuns || [];
  db.aiRuns.unshift(entry);
  if (db.aiRuns.length > 2000) db.aiRuns.length = 2000;
}

// -------------------------------------------------------------- AI governance
router.get('/ai/agents', authRequired, requireRole('admin', 'manager'), (req, res) => {
  res.json({
    governance: {
      requireApprovalForActions: true, toolsReadOnly: true, budget: aiConfig(readDB()).maxRunsPerDay,
      requireDualControl: aiConfig(readDB()).requireDualControl !== false,
      executableActions: Object.keys(EXECUTORS),
    },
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
    tools: Object.keys(TOOLS).length, agents: AGENTS.map((a) => a.id),
    pendingProposals: scoped(db.aiProposals || [], req).filter((p) => displayStatus(p) === 'pending').length,
    executedProposals: scoped(db.aiProposals || [], req).filter((p) => p.status === 'executed').length,
    actionsExecuted: scoped(db.aiProposals || [], req).filter((p) => p.status === 'executed').length,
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
  const { results, actions } = computeAgentRun(agent, db, req, req.body || {});
  const durationMs = Date.now() - started;

  const runId = uid('air');
  const ttlMs = proposalTtlDays(db) * 86_400_000;
  const nowMs = Date.now();
  const proposals = actions.map((a) => {
    const meta = ACTIONS[a.type] || { title: a.type, executable: false, reason: 'Unrecognised action; manual handling only.' };
    return {
      id: uid('aip'), runId, tenantId: tenantOf(req), agentId: agent.id,
      actionType: a.type, title: meta.title, summary: a.summary,
      executable: Boolean(meta.executable), executionNote: meta.reason,
      status: 'pending',
      proposedBy: { userId: req.user.id, name: req.user.name, role: req.user.role },
      createdAt: new Date(nowMs).toISOString(), expiresAt: new Date(nowMs + ttlMs).toISOString(),
      decision: null, execution: null,
    };
  });

  const output = {
    agent: agent.id, agentName: agent.name, readOnly: true,
    summary: results.map((r) => r.summary).join(' '),
    results: results.map((r) => ({ tool: r.tool, summary: r.summary, data: r.data })),
    proposedActions: proposals.map((p) => ({
      id: p.id, type: p.actionType, title: p.title, requiresApproval: true,
      executed: false, executable: p.executable,
    })),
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
      id: runId, agentId: agent.id, userId: req.user.id, tenantId: tenantOf(req),
      at: new Date().toISOString(), success: true, durationMs,
      tools: results.map((r) => r.tool), inputLength: input.length,
      inputHash: crypto.createHash('sha256').update(input).digest('hex'),
      proposedActions: proposals.length, executedActions: 0,
    });
    d.aiProposals = d.aiProposals || [];
    d.aiProposals.unshift(...proposals);
    if (d.aiProposals.length > 2000) d.aiProposals.length = 2000;
  });
  res.json(output);
});

// ------------------------------------------------- multi-agent orchestration
// A supervisor runs several governed agents in one pass with per-agent timeouts,
// bounded retries and de-duplicated proposals. It coordinates; it never gains
// authority: actions still require human approval.
function agentExecutor(agentId, db, req, input) {
  const agent = AGENTS.find((a) => a.id === agentId);
  if (!agent) throw Object.assign(new Error(`unknown agent: ${agentId}`), { code: 'UNKNOWN_AGENT' });
  const { results, actions } = computeAgentRun(agent, db, req, { input });
  const anomalies = results.flatMap((r) => r.data?.anomalies || []);
  const risks = results.flatMap((r) => r.data?.risks || []);
  return {
    summary: results.map((r) => r.summary).join(' '),
    toolsUsed: results.map((r) => r.tool),
    actions,
    findings: { anomalies: anomalies.length, risks: risks.length, openTickets: Number(results.find((r) => r.data?.open !== undefined)?.data?.open || 0) },
  };
}

router.post('/ai/orchestrations', authRequired, requireRole('admin', 'manager'), async (req, res) => {
  const requested = req.body?.agents;
  if (!Array.isArray(requested) || requested.length === 0) {
    return res.status(400).json({ error: 'agents must be a non-empty array of agent ids.' });
  }
  const agentIds = [...new Set(requested.map((a) => String(a)))];
  const unknown = agentIds.filter((id) => !AGENTS.some((a) => a.id === id));
  if (unknown.length) {
    return res.status(400).json({ error: `unknown agent(s): ${unknown.join(', ')}`, knownAgents: AGENTS.map((a) => a.id) });
  }
  if (agentIds.length > orchestrator.DEFAULTS.maxAgents) {
    return res.status(400).json({ error: `at most ${orchestrator.DEFAULTS.maxAgents} agents may run in one orchestration.` });
  }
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
  if (runsToday.length + agentIds.length > cfg.maxRunsPerDay) {
    return res.status(429).json({
      error: `Daily AI budget reached (${cfg.maxRunsPerDay} runs); this orchestration needs ${agentIds.length} run(s).`,
      code: 'AI_BUDGET_EXCEEDED',
    });
  }

  const result = await orchestrator.orchestrate({
    db, req, agentIds, input, executor: agentExecutor,
    options: { timeoutMs: Number(cfg.orchestrationTimeoutMs) || undefined, maxRetries: Number(cfg.orchestrationMaxRetries) },
  });

  const nowMs = Date.now();
  const orchestrationId = uid('aor');
  const at = new Date(nowMs).toISOString();
  const ttlMs = proposalTtlDays(db) * 86_400_000;
  const proposalRecords = result.proposals.map((action) => {
    const meta = ACTIONS[action.type] || { title: action.type, executable: false, reason: 'Unrecognised action; manual handling only.' };
    return {
      id: uid('aip'), runId: orchestrationId, orchestrationId, tenantId: tenantOf(req),
      agentId: action.contributors[0], contributors: action.contributors,
      actionType: action.type, title: meta.title, summary: action.summary,
      executable: Boolean(meta.executable), executionNote: meta.reason, status: 'pending',
      proposedBy: { userId: req.user.id, name: req.user.name, role: req.user.role },
      createdAt: at, expiresAt: new Date(nowMs + ttlMs).toISOString(),
      decision: null, execution: null,
    };
  });

  updateDB((d) => {
    d.aiOrchestrations = d.aiOrchestrations || [];
    d.aiOrchestrations.unshift({
      id: orchestrationId, at, tenantId: tenantOf(req),
      requestedBy: { userId: req.user.id, name: req.user.name, role: req.user.role },
      inputLength: input.length,
      inputHash: crypto.createHash('sha256').update(input).digest('hex'),
      agents: result.agents.map((a) => ({ agentId: a.agentId, status: a.status, attempts: a.attempts, durationMs: a.durationMs, error: a.error || null, code: a.code || null })),
      proposals: proposalRecords.map((p) => p.id),
      findings: result.findings,
      quality: result.quality,
      totals: result.totals,
    });
    if (d.aiOrchestrations.length > 200) d.aiOrchestrations.length = 200;

    d.aiProposals = d.aiProposals || [];
    d.aiProposals.unshift(...proposalRecords);
    if (d.aiProposals.length > 2000) d.aiProposals.length = 2000;

    for (const agent of result.agents) {
      auditRun(d, req, {
        id: uid('air'), orchestrationId, agentId: agent.agentId, userId: req.user.id, tenantId: tenantOf(req),
        at: new Date().toISOString(), success: agent.status === 'ok', durationMs: agent.durationMs,
        tools: agent.toolsUsed, attempts: agent.attempts, error: agent.error || null,
        inputLength: input.length, inputHash: crypto.createHash('sha256').update(input).digest('hex'),
        proposedActions: proposalRecords.filter((p) => p.contributors?.includes(agent.agentId)).length,
        executedActions: 0,
      });
    }
  });

  res.status(201).json({
    id: orchestrationId, at, readOnly: true, executesCommands: false,
    agents: result.agents,
    proposals: proposalRecords.map((p) => ({
      id: p.id, type: p.actionType, title: p.title, requiresApproval: true, executed: false,
      executable: p.executable, contributors: p.contributors,
    })),
    findings: result.findings,
    quality: result.quality,
    totals: result.totals,
    governance: result.governance,
    explanation: {
      method: 'deterministic rules over the tenant snapshot; no external model call',
      toolsPerAgent: Object.fromEntries(result.agents.map((a) => [a.agentId, a.toolsUsed])),
      supervision: 'sequential, per-agent timeout, bounded retries, proposals de-duplicated by action type',
      promptStored: false,
      confidence: 'high for recorded data, limited by missing hardware telemetry',
    },
  });
});

router.get('/ai/orchestrations', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  const rows = scoped(db.aiOrchestrations || [], req);
  res.json({
    total: rows.length,
    orchestrations: rows.slice(0, 50).map(({ inputHash, ...safe }) => ({ ...safe, promptHash: inputHash?.slice(0, 12) })),
  });
});

router.get('/ai/orchestrations/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  const row = (db.aiOrchestrations || []).find((o) => o.id === req.params.id);
  if (!row || !canSee(req, row)) return res.status(404).json({ error: 'Orchestration not found.' });
  const proposals = (db.aiProposals || []).filter((p) => p.orchestrationId === row.id && canSee(req, p));
  res.json({
    ...row, inputHash: undefined, promptHash: row.inputHash?.slice(0, 12),
    proposalDetails: proposals.map((p) => ({
      id: p.id, type: p.actionType, title: p.title, status: p.status,
      executable: p.executable, contributors: p.contributors || [],
    })),
  });
});

router.get('/ai/runs', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  const rows = scoped(db.aiRuns || [], req);
  res.json({
    total: rows.length,
    runs: rows.slice(0, 50).map(({ inputHash, ...safe }) => ({ ...safe, promptHash: inputHash?.slice(0, 12) })),
  });
});

// ------------------------------------------------------- approval queue
router.get('/ai/proposals', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  const wanted = String(req.query.status || '').toLowerCase();
  let rows = scoped(db.aiProposals || [], req).map(publicProposal);
  const counts = rows.reduce((acc, p) => { acc[p.status] = (acc[p.status] || 0) + 1; return acc; }, {});
  if (wanted) rows = rows.filter((p) => p.status === wanted);
  res.json({
    total: rows.length, counts,
    governance: {
      requireDualControl: aiConfig(db).requireDualControl !== false,
      executionAllowlist: Object.keys(EXECUTORS),
      nonExecutable: Object.entries(ACTIONS).filter(([, a]) => !a.executable).map(([id]) => id),
    },
    proposals: rows.slice(0, 50),
  });
});

router.post('/ai/proposals/:id/approve', authRequired, requireRole('admin'), (req, res) => {
  const actor = { userId: req.user.id, name: req.user.name, role: req.user.role };
  const at = new Date().toISOString();
  const reason = String(req.body?.reason || '').slice(0, 200);
  const dbBefore = readDB();
  const found = (dbBefore.aiProposals || []).find((p) => p.id === req.params.id);
  if (!found || !canSee(req, found)) return res.status(404).json({ error: 'Proposal not found.' });
  const live = displayStatus(found);
  if (live === 'expired') return res.status(409).json({ error: 'Proposal expired before approval.', code: 'PROPOSAL_EXPIRED' });
  if (live !== 'pending') return res.status(409).json({ error: `Proposal already ${live}.`, code: 'ALREADY_DECIDED', status: live });

  const cfg = aiConfig(dbBefore);
  if (cfg.requireDualControl !== false && found.proposedBy?.userId === req.user.id) {
    return res.status(403).json({ error: 'Dual control: the proposer cannot approve their own proposal.', code: 'DUAL_CONTROL' });
  }
  if (!cfg.enabled || cfg.killSwitch) {
    // Humans may still reject while AI execution is frozen; approving is blocked.
    return res.status(403).json({ error: 'Approval is blocked while AI execution is disabled.', code: 'AI_DISABLED' });
  }

  let execution = null;
  let executionError = null;
  const executor = found.executable ? EXECUTORS[found.actionType] : null;
  const stored = updateDB((d) => {
    const p = (d.aiProposals || []).find((x) => x.id === found.id);
    // Re-check inside the lock: a concurrent decision must not execute twice.
    if (!p) return null;
    if (p.status !== 'pending') return { conflict: p.status };
    if (isExpired(p)) return { conflict: 'expired' };
    p.decision = { by: actor, at, reason: reason || null };
    p.status = 'approved';
    if (executor) {
      try {
        execution = executor(d, p);
        p.status = 'executed';
        p.execution = { at, by: actor, result: execution };
      } catch (err) {
        executionError = err.message;
        p.status = 'execution_failed';
        p.execution = { at, by: actor, error: err.message };
      }
    }
    d.auditLog = d.auditLog || [];
    d.auditLog.unshift({
      id: uid('aud'), at, userId: actor.userId, userName: actor.name, role: actor.role,
      tenantId: p.tenantId, action: 'Approved AI action proposal',
      detail: `${p.id} ${p.actionType} → ${p.status}${reason ? ` (reason: ${reason})` : ''}`,
      status: 200, ip: req.ip,
    });
    return publicProposal(p);
  });
  if (!stored) return res.status(404).json({ error: 'Proposal not found.' });
  if (stored.conflict) {
    return res.status(409).json({
      error: stored.conflict === 'expired' ? 'Proposal expired before approval.' : `Proposal already ${stored.conflict}.`,
      code: stored.conflict === 'expired' ? 'PROPOSAL_EXPIRED' : 'ALREADY_DECIDED', status: stored.conflict,
    });
  }
  res.json({ proposal: stored, executed: Boolean(execution), result: execution, error: executionError });
});

router.post('/ai/proposals/:id/reject', authRequired, requireRole('admin'), (req, res) => {
  const actor = { userId: req.user.id, name: req.user.name, role: req.user.role };
  const at = new Date().toISOString();
  const reason = String(req.body?.reason || '').slice(0, 200);
  const found = (readDB().aiProposals || []).find((p) => p.id === req.params.id);
  if (!found || !canSee(req, found)) return res.status(404).json({ error: 'Proposal not found.' });
  const live = displayStatus(found);
  if (live === 'expired') return res.status(409).json({ error: 'Proposal expired.', code: 'PROPOSAL_EXPIRED' });
  if (live !== 'pending') return res.status(409).json({ error: `Proposal already ${live}.`, code: 'ALREADY_DECIDED', status: live });

  const stored = updateDB((d) => {
    const p = (d.aiProposals || []).find((x) => x.id === found.id);
    if (!p) return null;
    if (p.status !== 'pending') return { conflict: p.status };
    if (isExpired(p)) return { conflict: 'expired' };
    p.status = 'rejected';
    p.decision = { by: actor, at, reason: reason || null };
    d.auditLog = d.auditLog || [];
    d.auditLog.unshift({
      id: uid('aud'), at, userId: actor.userId, userName: actor.name, role: actor.role,
      tenantId: p.tenantId, action: 'Rejected AI action proposal',
      detail: `${p.id} ${p.actionType} rejected${reason ? ` (reason: ${reason})` : ''}`,
      status: 200, ip: req.ip,
    });
    return publicProposal(p);
  });
  if (!stored) return res.status(404).json({ error: 'Proposal not found.' });
  if (stored.conflict) {
    return res.status(409).json({
      error: stored.conflict === 'expired' ? 'Proposal expired.' : `Proposal already ${stored.conflict}.`,
      code: stored.conflict === 'expired' ? 'PROPOSAL_EXPIRED' : 'ALREADY_DECIDED', status: stored.conflict,
    });
  }
  res.json({ proposal: stored, executed: false });
});

router.post('/ai/kill-switch', authRequired, requireRole('admin'), requireStepUp('ai_kill_switch'), (req, res) => {
  const enabled = Boolean(req.body?.enabled);
  const state = updateDB((db) => {
    db.settings.ai = { ...aiConfig(db), killSwitch: enabled };
    return { killSwitch: db.settings.ai.killSwitch, enabled: db.settings.ai.enabled };
  });
  res.json({ ...state, note: enabled ? 'All AI agent execution is halted.' : 'AI agent execution re-enabled.' });
});

// ------------------------------------------------------------- digital twin
/**
 * Provenance block attached to every twin surface. The twin is a model of the
 * records operators entered; it never talks to equipment, so each response has
 * to say which parts are recorded facts and which parts are not measured.
 */
const TWIN_PROVENANCE = Object.freeze({
  dataMode: 'simulated',
  liveTelemetry: false,
  executesCommands: false,
  derivedFrom: 'recorded database snapshot entered by staff',
  recorded: [
    'customers, plans, nodes, OLTs and ONUs as stored in this instance',
    'operator-set status flags and PON port assignments',
  ],
  notRecorded: [
    'device reachability, optical signal levels and live OLT/ONU state (never polled)',
    'traffic counters, queue/QoS state and router configuration',
    'splitter/feeder topology and subscriber-to-node dependencies',
  ],
  note: 'Simulation only — no command is sent to any router, OLT or ONU, and no record is changed.',
});
const twinProvenance = () => ({ ...TWIN_PROVENANCE, recorded: [...TWIN_PROVENANCE.recorded], notRecorded: [...TWIN_PROVENANCE.notRecorded] });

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
    generatedAt: new Date().toISOString(), live: false, provenance: twinProvenance(),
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
      provenance: twinProvenance(),
      assumptions: [
        'every ONU recorded against this OLT loses service at once',
        'revenue at risk is the monthly recurring charge of impacted active subscribers, not downtime-prorated loss',
        'measured optical levels are absent, so nothing here reflects the real link budget',
      ],
      limitations: ['No live optical telemetry is available.', 'Splitter/feeder dependencies are not modelled.', 'Impact is a record-derived upper bound, not a live outage reading.'],
    });
  }

  if (type === 'node_failure') {
    const nodes = scoped(db.nodes || [], req);
    const node = nodes.find((n) => n.id === id);
    if (!node) return res.status(404).json({ error: 'Node not found.' });
    return res.json({
      simulation: 'node_failure', readOnly: true, node: { id: node.id, name: node.name },
      mapped: false, provenance: twinProvenance(), assumptions: [],
      impacted: { customers: [] },
      reason: 'No subscriber-to-node dependency is recorded, so impact cannot be computed without inventing data. Add dependency mapping before using this simulation operationally.',
    });
  }

  return res.status(400).json({ error: 'type must be olt_failure or node_failure.' });
});

/**
 * Deterministic recovery estimate for a failed target. Read-only: it computes
 * from the recorded snapshot and never contacts or configures network equipment.
 * `/twin/simulate` keeps returning `recovery: null` for backward compatibility.
 */
router.post('/twin/recovery/estimate', authRequired, requireRole('admin', 'manager', 'technician'), (req, res) => {
  const { type, id } = req.body || {};
  if (!['olt_failure', 'node_failure'].includes(String(type || ''))) {
    return res.status(400).json({ error: "type must be 'olt_failure' or 'node_failure'." });
  }
  if (!id || typeof id !== 'string' || id.length > 64) {
    return res.status(400).json({ error: 'id is required (the OLT or node id to fail).' });
  }
  const parsed = twinRecovery.parseInput(req.body || {});
  if (parsed.error) return res.status(400).json({ error: parsed.error });

  const db = readDB();
  const tenantOf = (rec) => rec.tenantId || DEFAULT_TENANT;
  const myTenant = req.user.tenantId || DEFAULT_TENANT;
  const scope = {
    olts: scoped(db.olts || [], req),
    onus: scoped(db.onus || [], req),
    nodes: scoped(db.nodes || [], req),
    customers: scoped(db.customers || [], req),
    jobs: scoped(db.jobs || [], req),
    technicianIds: (db.users || [])
      .filter((u) => u.role === 'technician' && (req.user.role === 'super_admin' || tenantOf(u) === myTenant))
      .map((u) => u.id),
  };
  const result = twinRecovery.estimateRecovery({ db, scope, type, id, input: parsed.value });
  if (result.error) return res.status(result.error.status).json({ error: result.error.message });
  // The estimator is deterministic maths over records; label that explicitly so
  // a technician never reads an ETA as a live ETA.
  res.json({ ...result.estimate, provenance: twinProvenance() });
});

// ------------------------------------------------------------ event log (read)
router.get('/events', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  const cfg = eventConfig(db);
  let limit = 50;
  if (req.query.limit !== undefined) {
    if (!/^\d+$/.test(String(req.query.limit))) return res.status(400).json({ error: 'limit must be a positive integer.' });
    limit = Math.min(200, Math.max(1, Number(req.query.limit)));
  }
  let rows = scoped(db.events || [], req);
  if (req.query.type !== undefined) {
    const type = String(req.query.type);
    rows = rows.filter((e) => e.type === type);
  }
  if (req.query.since !== undefined) {
    const since = Date.parse(String(req.query.since));
    if (!Number.isFinite(since)) return res.status(400).json({ error: 'since must be an ISO timestamp.' });
    rows = rows.filter((e) => Date.parse(e.at) >= since);
  }
  const counts = rows.reduce((acc, e) => { acc[e.type] = (acc[e.type] || 0) + 1; return acc; }, {});
  res.json({
    total: rows.length, returned: Math.min(rows.length, limit),
    retention: { enabled: cfg.enabled, retentionDays: cfg.retentionDays, maxRows: cfg.maxRows },
    counts, events: rows.slice(0, limit),
  });
});

// ------------------------------------------------------------ workflow rules
// Rules never act on the network, billing or customer records. A rule can only turn
// a burst of real events into an approval-gated *proposal*, which a human must decide.
const EVENT_TYPES = ['api.write', 'auth.login', 'auth.session', 'ai.agent_run', 'ai.proposal_decision', 'ai.kill_switch', 'workflow.run', 'twin.simulate', 'twin.estimate'];
const RULE_ACTIONS = Object.keys(ACTIONS);

function wfConfig(db) {
  return { enabled: true, maxRulesPerTenant: 20, maxProposalsPerRun: 10, ...(db.settings?.workflows || {}) };
}
function publicRule(r) {
  return {
    id: r.id, name: r.name, eventType: r.eventType, count: r.count, windowMinutes: r.windowMinutes,
    actionIncludes: r.actionIncludes || null, proposalAction: r.proposalAction,
    proposalTitle: r.proposalTitle, proposalSummary: r.proposalSummary,
    enabled: r.enabled !== false, createdBy: r.createdBy, createdAt: r.createdAt, lastRunAt: r.lastRunAt || null,
  };
}
function cleanText(value) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
}
function validateRule(body, { partial = false } = {}) {
  const b = body || {};
  const out = {};
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
  if (!partial || has('name')) {
    const name = cleanText(b.name);
    if (name.length < 3 || name.length > 80) return { error: 'name must be 3-80 characters.' };
    out.name = name;
  }
  if (!partial || has('eventType')) {
    const eventType = cleanText(b.eventType);
    if (!EVENT_TYPES.includes(eventType)) return { error: `eventType must be one of: ${EVENT_TYPES.join(', ')}.` };
    out.eventType = eventType;
  }
  if (!partial || has('count')) {
    const count = Number(b.count ?? 1);
    if (!Number.isInteger(count) || count < 1 || count > 1000) return { error: 'count must be an integer between 1 and 1000.' };
    out.count = count;
  }
  if (!partial || has('windowMinutes')) {
    const windowMinutes = Number(b.windowMinutes ?? 60);
    if (!Number.isInteger(windowMinutes) || windowMinutes < 1 || windowMinutes > 1440) return { error: 'windowMinutes must be an integer between 1 and 1440.' };
    out.windowMinutes = windowMinutes;
  }
  if (has('actionIncludes')) {
    const actionIncludes = cleanText(b.actionIncludes);
    if (actionIncludes.length > 60) return { error: 'actionIncludes must be 60 characters or fewer.' };
    out.actionIncludes = actionIncludes || null;
  }
  if (!partial || has('proposalAction')) {
    const proposalAction = cleanText(b.proposalAction || 'open_review_ticket');
    if (!RULE_ACTIONS.includes(proposalAction)) return { error: `proposalAction must be one of: ${RULE_ACTIONS.join(', ')}.` };
    out.proposalAction = proposalAction;
  }
  if (has('proposalTitle')) {
    const proposalTitle = cleanText(b.proposalTitle);
    if (proposalTitle.length > 120) return { error: 'proposalTitle must be 120 characters or fewer.' };
    out.proposalTitle = proposalTitle || null;
  }
  if (has('proposalSummary')) {
    const proposalSummary = cleanText(b.proposalSummary);
    if (proposalSummary.length > 240) return { error: 'proposalSummary must be 240 characters or fewer.' };
    out.proposalSummary = proposalSummary || null;
  }
  if (has('enabled')) out.enabled = b.enabled !== false;
  return { value: out };
}

function evaluateRules(db, req, { dryRun }) {
  const cfg = wfConfig(db);
  const rules = scoped(db.workflowRules || [], req).filter((r) => r.enabled !== false);
  const now = Date.now();
  const outcomes = [];
  const created = [];
  for (const rule of rules) {
    const from = now - Number(rule.windowMinutes || 60) * 60_000;
    const ruleTenant = rule.tenantId || DEFAULT_TENANT;
    const needle = (rule.actionIncludes || '').toLowerCase();
    const events = (db.events || []).filter((e) => (e.tenantId || DEFAULT_TENANT) === ruleTenant
      && e.type === rule.eventType
      && Date.parse(e.at) >= from
      && (!needle || String(e.action || '').toLowerCase().includes(needle)));
    if (events.length < rule.count) {
      outcomes.push({ ruleId: rule.id, matched: false, observed: events.length, required: rule.count });
      continue;
    }
    const already = (db.aiProposals || []).find((p) => p.workflowRuleId === rule.id && Date.parse(p.createdAt) >= from);
    if (already) {
      outcomes.push({ ruleId: rule.id, matched: true, observed: events.length, skipped: 'already_proposed', existingProposalId: already.id });
      continue;
    }
    if (created.length >= Number(cfg.maxProposalsPerRun)) {
      outcomes.push({ ruleId: rule.id, matched: true, observed: events.length, skipped: 'run_cap' });
      continue;
    }
    const meta = ACTIONS[rule.proposalAction];
    const proposal = {
      id: uid('aip'), runId: null, tenantId: ruleTenant, agentId: 'workflow',
      actionType: rule.proposalAction,
      title: rule.proposalTitle || `${rule.name}: ${rule.proposalAction.replace(/_/g, ' ')}`,
      summary: rule.proposalSummary || `${events.length} matching '${rule.eventType}' event(s) in ${rule.windowMinutes} minute(s).`,
      executable: Boolean(meta?.executable), executionNote: meta?.reason || 'Manual handling only.',
      status: 'pending',
      proposedBy: { userId: `workflow:${rule.id}`, name: `Workflow: ${rule.name}`, role: 'system' },
      workflowRuleId: rule.id, source: 'workflow',
      evidence: { eventType: rule.eventType, observed: events.length, required: rule.count, windowMinutes: rule.windowMinutes },
      createdAt: new Date(now).toISOString(), expiresAt: new Date(now + proposalTtlDays(db) * 86_400_000).toISOString(),
      decision: null, execution: null,
    };
    if (!dryRun) {
      db.aiProposals = db.aiProposals || [];
      db.aiProposals.unshift(proposal);
      created.push(proposal.id);
      rule.lastRunAt = new Date(now).toISOString();
    }
    outcomes.push({ ruleId: rule.id, matched: true, observed: events.length, proposalId: dryRun ? null : proposal.id, proposalAction: proposal.actionType, executable: proposal.executable });
  }
  return { dryRun: Boolean(dryRun), rulesEvaluated: rules.length, outcomes, proposalsCreated: created };
}

router.get('/workflows/rules', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  const cfg = wfConfig(db);
  const rules = scoped(db.workflowRules || [], req);
  res.json({
    total: rules.length,
    limits: { maxRulesPerTenant: cfg.maxRulesPerTenant, maxProposalsPerRun: cfg.maxProposalsPerRun, enabled: cfg.enabled },
    eventTypes: EVENT_TYPES, proposalActions: RULE_ACTIONS,
    rules: rules.slice(0, 100).map(publicRule),
  });
});

router.post('/workflows/rules', authRequired, requireRole('admin'), (req, res) => {
  const parsed = validateRule(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const dbBefore = readDB();
  const cfg = wfConfig(dbBefore);
  if (!cfg.enabled) return res.status(403).json({ error: 'Workflow rules are disabled by policy.', code: 'WORKFLOWS_DISABLED' });
  const existing = scoped(dbBefore.workflowRules || [], req).filter((r) => (r.tenantId || DEFAULT_TENANT) === tenantOf(req));
  if (existing.length >= Number(cfg.maxRulesPerTenant)) {
    return res.status(409).json({ error: `Tenant rule limit reached (${cfg.maxRulesPerTenant}).`, code: 'RULE_LIMIT' });
  }
  const v = parsed.value;
  const rule = {
    id: uid('wfr'), tenantId: tenantOf(req),
    name: v.name, eventType: v.eventType, count: v.count, windowMinutes: v.windowMinutes,
    actionIncludes: v.actionIncludes || null,
    proposalAction: v.proposalAction,
    proposalTitle: v.proposalTitle || null, proposalSummary: v.proposalSummary || null,
    enabled: v.enabled !== false,
    createdBy: { userId: req.user.id, name: req.user.name, role: req.user.role },
    createdAt: new Date().toISOString(), lastRunAt: null,
  };
  updateDB((db) => {
    db.workflowRules = db.workflowRules || [];
    db.workflowRules.unshift(rule);
  });
  res.status(201).json(publicRule(rule));
});

router.put('/workflows/rules/:id', authRequired, requireRole('admin'), (req, res) => {
  const parsed = validateRule(req.body, { partial: true });
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const before = readDB();
  const found = (before.workflowRules || []).find((r) => r.id === req.params.id);
  if (!found || !canSee(req, found)) return res.status(404).json({ error: 'Rule not found.' });
  const updated = updateDB((db) => {
    const rule = (db.workflowRules || []).find((r) => r.id === found.id);
    if (!rule) return null;
    Object.assign(rule, parsed.value);
    return publicRule(rule);
  });
  if (!updated) return res.status(404).json({ error: 'Rule not found.' });
  res.json(updated);
});

router.delete('/workflows/rules/:id', authRequired, requireRole('admin'), (req, res) => {
  const before = readDB();
  const found = (before.workflowRules || []).find((r) => r.id === req.params.id);
  if (!found || !canSee(req, found)) return res.status(404).json({ error: 'Rule not found.' });
  updateDB((db) => { db.workflowRules = (db.workflowRules || []).filter((r) => r.id !== found.id); });
  res.json({ deleted: found.id });
});

router.post('/workflows/run', authRequired, requireRole('admin'), (req, res) => {
  const dryRun = req.body?.dryRun === true;
  const db = readDB();
  const cfg = aiConfig(db);
  const wf = wfConfig(db);
  if (!wf.enabled) return res.status(403).json({ error: 'Workflow rules are disabled by policy.', code: 'WORKFLOWS_DISABLED' });
  if (!dryRun && (!cfg.enabled || cfg.killSwitch)) {
    return res.status(403).json({ error: 'Rules cannot create proposals while AI execution is disabled (dry runs are allowed).', code: 'AI_DISABLED' });
  }
  if (dryRun) {
    return res.json(evaluateRules(db, req, { dryRun: true }));
  }
  let result = null;
  updateDB((d) => {
    result = evaluateRules(d, req, { dryRun: false });
    d.workflowRuns = d.workflowRuns || [];
    d.workflowRuns.unshift({
      id: uid('wfn'), at: new Date().toISOString(), by: { userId: req.user.id, name: req.user.name, role: req.user.role },
      tenantId: tenantOf(req), rulesEvaluated: result.rulesEvaluated,
      proposalsCreated: result.proposalsCreated.length, outcomes: result.outcomes,
    });
    if (d.workflowRuns.length > 500) d.workflowRuns.length = 500;
  });
  res.json(result);
});

router.get('/workflows/runs', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  const rows = scoped(db.workflowRuns || [], req);
  res.json({ total: rows.length, runs: rows.slice(0, 50) });
});

// ---------------------------------------------------- workflow scheduler (ops)
// The scheduler runs the same rules engine on a timer; these endpoints expose
// its configuration, its health and a manual "tick now" for operators.
router.get('/workflows/scheduler', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  const cfg = scheduler.schedulerConfig(db);
  const state = scheduler.schedulerState(db);
  const dueInSeconds = state.nextDueAt ? Math.round((Date.parse(state.nextDueAt) - Date.now()) / 1000) : null;
  const runs = scoped(db.workflowRuns || [], req).filter((r) => r.trigger === 'scheduler');
  const canSeeDeadLetters = ['admin', 'super_admin'].includes(req.user.role);
  res.json({
    enabled: cfg.enabled,
    intervalMinutes: cfg.intervalMinutes,
    maxAttempts: cfg.maxAttempts,
    baseBackoffMs: cfg.baseBackoffMs,
    maxBackoffMs: cfg.maxBackoffMs,
    pauseAfterDeadLetterMs: cfg.pauseAfterDeadLetterMs,
    state: {
      lastTickAt: state.lastTickAt, lastSuccessAt: state.lastSuccessAt, lastSkipped: state.lastSkipped,
      lastError: state.lastError, consecutiveFailures: state.consecutiveFailures, attempts: state.attempts,
      nextDueAt: state.nextDueAt, dueInSeconds,
      lease: state.lease ? { owner: state.lease.owner, expiresAt: state.lease.expiresAt } : null,
    },
    deadLetters: canSeeDeadLetters ? (state.deadLetters || []).slice(0, 20) : [],
    deadLetterCount: (state.deadLetters || []).length,
    runs: runs.slice(0, 20),
    note: 'Ticks only create approval-gated proposals; the scheduler never executes an action.',
  });
});

router.put('/workflows/scheduler', authRequired, requireRole('admin'), (req, res) => {
  const b = req.body || {};
  const patch = {};
  if (b.enabled !== undefined) patch.enabled = b.enabled !== false;
  const intIn = (value, min, max) => Number.isInteger(Number(value)) && Number(value) >= min && Number(value) <= max;
  if (b.intervalMinutes !== undefined) {
    if (!intIn(b.intervalMinutes, 1, 1440)) return res.status(400).json({ error: 'intervalMinutes must be an integer between 1 and 1440.' });
    patch.intervalMinutes = Number(b.intervalMinutes);
  }
  if (b.maxAttempts !== undefined) {
    if (!intIn(b.maxAttempts, 1, 10)) return res.status(400).json({ error: 'maxAttempts must be an integer between 1 and 10.' });
    patch.maxAttempts = Number(b.maxAttempts);
  }
  if (b.baseBackoffMs !== undefined) {
    if (!intIn(b.baseBackoffMs, 100, 600_000)) return res.status(400).json({ error: 'baseBackoffMs must be an integer between 100 and 600000.' });
    patch.baseBackoffMs = Number(b.baseBackoffMs);
  }
  if (b.maxBackoffMs !== undefined) {
    if (!intIn(b.maxBackoffMs, 1_000, 3_600_000)) return res.status(400).json({ error: 'maxBackoffMs must be an integer between 1000 and 3600000.' });
    patch.maxBackoffMs = Number(b.maxBackoffMs);
  }
  if (!Object.keys(patch).length) return res.status(400).json({ error: 'No supported fields supplied.' });
  if (patch.baseBackoffMs !== undefined && patch.maxBackoffMs !== undefined && patch.maxBackoffMs < patch.baseBackoffMs) {
    return res.status(400).json({ error: 'maxBackoffMs must be greater than or equal to baseBackoffMs.' });
  }

  const config = updateDB((db) => {
    db.settings = db.settings || {};
    db.settings.workflowScheduler = { ...(db.settings.workflowScheduler || {}), ...patch };
    const state = scheduler.schedulerState(db);
    db.workflowScheduler = {
      ...state,
      // Re-enabling should not wait for the old due time.
      nextDueAt: patch.enabled === true ? new Date().toISOString() : state.nextDueAt,
    };
    return scheduler.schedulerConfig(db);
  });
  res.json({ ...config, note: 'Applied without a restart; the running scheduler re-reads settings on every tick.' });
});

router.post('/workflows/scheduler/tick', authRequired, requireRole('admin'), async (req, res) => {
  try {
    const result = await scheduler.runCycle({
      force: true,
      actor: `manual:${req.user.email || req.user.id}`,
    });
    res.json({ ...result, note: 'Manual tick. Proposals still require human approval.' });
  } catch (err) {
    res.status(500).json({ error: 'Scheduler tick failed.', detail: String(err.message || err).slice(0, 200) });
  }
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
      collections: {
        customers: db.customers?.length || 0, invoices: db.invoices?.length || 0, payments: db.payments?.length || 0,
        users: db.users?.length || 0, aiRuns: db.aiRuns?.length || 0, aiProposals: db.aiProposals?.length || 0,
        events: db.events?.length || 0,
        workflowRules: db.workflowRules?.length || 0, workflowRuns: db.workflowRuns?.length || 0,
      },
      sqlite: sqliteStatus,
    },
    security: {
      rateLimitStore: (process.env.RATE_LIMIT_STORE || 'memory').toLowerCase(),
      csrfRequireOrigin: process.env.CSRF_REQUIRE_ORIGIN !== undefined ? process.env.CSRF_REQUIRE_ORIGIN === 'true' : process.env.NODE_ENV === 'production',
      cookieSecure: process.env.COOKIE_SECURE !== undefined ? process.env.COOKIE_SECURE === 'true' : process.env.NODE_ENV === 'production',
      trustProxy: process.env.TRUST_PROXY ?? (process.env.NODE_ENV === 'production' ? '1' : 'false'),
      sessions: (() => {
        try {
          const reg = require('./services/sessions');
          return { registry: reg.available(), active: reg.listSessions({ limit: 500, activeOnly: true }).length };
        } catch { return { registry: false, active: 0 }; }
      })(),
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
    events: { ...eventConfig(db), retained: db.events?.length || 0 },
    tenants: req.user.role === 'super_admin' ? (db.tenants || []).length : null,
  };
}

router.get('/openapi.json', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const app = req.app;
  if (!app.__openapiSpec) {
    const version = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version; } catch { return null; } })();
    app.__openapiSpec = buildSpec(app, { version });
  }
  res.json(app.__openapiSpec);
});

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

// The workflow scheduler (server/services/workflow-scheduler.js) evaluates the
// same engine on a timer. Exporting it keeps one implementation of the rules
// semantics instead of a second copy that could drift.
module.exports = router;
module.exports.evaluateRules = evaluateRules;
module.exports.wfConfig = wfConfig;
module.exports.AGENTS = AGENTS;
module.exports.TOOLS = TOOLS;
module.exports.computeAgentRun = computeAgentRun;
module.exports.aiConfig = aiConfig;
module.exports.INJECTION_RE = INJECTION_RE;

