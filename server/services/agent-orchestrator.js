'use strict';
/**
 * Multi-agent orchestration.
 *
 * Runs a *supervised* set of the governed agents in one pass: shared input, a
 * per-agent timeout, bounded retries, de-duplicated proposals, and a quality
 * score. Everything the agents can do stays the same — read-only tools that
 * produce approval-gated proposals. The orchestrator adds coordination, not
 * authority.
 *
 * Isolation rules kept from the single-agent path:
 *  - only declared tools run (the executor is built from the agent's allowlist);
 *  - nothing is executed (proposals only, `actionsExecuted: 0`);
 *  - the prompt is never stored, only its length and SHA-256;
 *  - tenant scoping comes from the caller's request.
 */

const DEFAULTS = {
  maxAgents: 6,
  timeoutMs: 2_000,
  maxRetries: 1,
  maxProposals: 10,
};

class AgentTimeout extends Error {
  constructor(ms) {
    super(`agent exceeded its ${ms}ms budget`);
    this.code = 'AGENT_TIMEOUT';
  }
}

function withTimeout(fn, ms) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new AgentTimeout(ms)), ms);
    if (timer.unref) timer.unref();
  });
  return Promise.race([Promise.resolve().then(fn), timeout]).finally(() => clearTimeout(timer));
}

/** One agent, with retries. Never throws: failures are returned as data. */
async function runOne({ agentId, executor, db, req, input, timeoutMs, maxRetries }) {
  let attempts = 0;
  let lastError = null;
  const startedAt = Date.now();
  while (attempts <= maxRetries) {
    attempts += 1;
    try {
      const out = await withTimeout(() => executor(agentId, db, req, input), timeoutMs);
      return {
        agentId,
        status: 'ok',
        attempts,
        durationMs: Date.now() - startedAt,
        summary: out.summary || '',
        toolsUsed: out.toolsUsed || [],
        actions: Array.isArray(out.actions) ? out.actions : [],
        findings: out.findings || {},
      };
    } catch (err) {
      lastError = err;
      // A timeout is a budget problem, not a transient bug: do not retry it.
      if (err?.code === 'AGENT_TIMEOUT') break;
    }
  }
  return {
    agentId,
    status: 'failed',
    attempts,
    durationMs: Date.now() - startedAt,
    error: String(lastError?.message || lastError),
    code: lastError?.code || 'AGENT_ERROR',
    actions: [],
    findings: {},
  };
}

/**
 * Deterministic quality score for an orchestration.
 * It scores *coordination health* (agents completed, findings produced, tool
 * coverage), not the truth of an answer — there is no model and no gold set.
 */
function qualityOf(agents, proposals) {
  const total = agents.length;
  const ok = agents.filter((a) => a.status === 'ok').length;
  const withFindings = agents.filter((a) => (a.findings?.anomalies || 0) + (a.findings?.risks || 0) > 0).length;
  const toolsExpected = agents.reduce((s, a) => s + (a.toolsUsed?.length || 0), 0);
  const successRate = total ? ok / total : 0;
  const coverage = ok ? 1 : 0;
  const score = Math.round((0.7 * successRate + 0.2 * coverage + 0.1 * (withFindings / Math.max(1, total))) * 100) / 100;
  const reasons = [
    `${ok}/${total} agent(s) completed`,
    `${withFindings} agent(s) reported findings`,
    `${toolsExpected} tool result(s) collected`,
    proposals.length ? `${proposals.length} approval-gated proposal(s) raised` : 'no actions proposed',
  ];
  return {
    score,
    level: score >= 0.9 ? 'good' : score >= 0.5 ? 'partial' : 'degraded',
    method: 'coordination health (completion, findings, tool coverage) — not answer correctness',
    reasons,
  };
}

/**
 * @param {object} args
 * @param {object} args.db         snapshot
 * @param {object} args.req        request (tenant scope)
 * @param {string[]} args.agentIds agents to run, in order
 * @param {string} args.input      shared, already sanitised input
 * @param {function} args.executor (agentId, db, req, input) => {summary, toolsUsed, actions, findings}
 * @param {object} [args.options]  { timeoutMs, maxRetries, maxProposals }
 */
async function orchestrate({ db, req, agentIds, input = '', executor, options = {} }) {
  const int = (value, fallback, min, max) => {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
  };
  const opts = {
    maxAgents: int(options.maxAgents, DEFAULTS.maxAgents, 1, 20),
    timeoutMs: int(options.timeoutMs, DEFAULTS.timeoutMs, 10, 60_000),
    maxRetries: int(options.maxRetries, DEFAULTS.maxRetries, 0, 3),
    maxProposals: int(options.maxProposals, DEFAULTS.maxProposals, 1, 50),
  };
  const startedAt = Date.now();
  const agents = [];
  for (const agentId of agentIds) {
    // Sequential on purpose: deterministic ordering, and no thundering herd of
    // tool queries against the same JSON snapshot.
    // eslint-disable-next-line no-await-in-loop
    agents.push(await runOne({ agentId, executor, db, req, input, timeoutMs: opts.timeoutMs, maxRetries: opts.maxRetries }));
  }

  const seen = new Map();
  for (const agent of agents) {
    for (const action of agent.actions) {
      if (seen.has(action.type)) {
        const existing = seen.get(action.type);
        existing.contributors.push(agent.agentId);
        continue;
      }
      seen.set(action.type, { ...action, contributors: [agent.agentId] });
    }
  }
  const proposals = [...seen.values()].slice(0, opts.maxProposals);

  const findings = {
    anomalies: agents.reduce((s, a) => s + (a.findings?.anomalies || 0), 0),
    risks: agents.reduce((s, a) => s + (a.findings?.risks || 0), 0),
    openTickets: agents.reduce((s, a) => s + (a.findings?.openTickets || 0), 0),
  };

  return {
    readOnly: true,
    executesCommands: false,
    agents,
    proposals,
    findings,
    quality: qualityOf(agents, proposals),
    totals: {
      agentsRequested: agentIds.length,
      agentsSucceeded: agents.filter((a) => a.status === 'ok').length,
      agentsFailed: agents.filter((a) => a.status === 'failed').length,
      retries: agents.reduce((s, a) => s + Math.max(0, a.attempts - 1), 0),
      durationMs: Date.now() - startedAt,
    },
    governance: {
      requiresApprovalForActions: true,
      actionsExecuted: 0,
      promptStored: false,
      deduplicatedProposals: agents.reduce((s, a) => s + a.actions.length, 0) - proposals.length,
    },
  };
}

module.exports = { orchestrate, qualityOf, runOne, withTimeout, DEFAULTS };
