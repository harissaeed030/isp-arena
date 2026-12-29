'use strict';
/**
 * Durable workflow scheduler.
 *
 * The workflow rules engine already existed but only ran when an admin pressed
 * `POST /workflows/run`. This module gives it a background loop with the parts
 * an operator actually needs:
 *
 *  - a cross-process lease so two API workers never evaluate the same tick
 *    (claimed inside the existing `updateDB` file lock — no new dependency);
 *  - exponential backoff with jitter on failure, capped, with a pause and a
 *    dead-letter entry after `maxAttempts` consecutive failures;
 *  - a durable run row per tick (`trigger: 'scheduler'`) next to manual runs;
 *  - persistent state (`db.workflowScheduler`) so a restart neither hammers the
 *    engine nor forgets that it is in backoff.
 *
 * It is deliberately *not* a job queue or a broker: there is no distributed
 * work stealing, no per-job retries and no streaming runtime. A tick evaluates
 * every tenant's enabled rules and can only produce approval-gated proposals —
 * the scheduler itself never executes an action.
 */

const { readDB, updateDB } = require('../db');

const DEFAULTS = {
  enabled: true,
  intervalMinutes: 15,
  maxAttempts: 3,
  baseBackoffMs: 2_000,
  maxBackoffMs: 5 * 60_000,
  pauseAfterDeadLetterMs: 30 * 60_000,
  leaseTtlMs: 60_000,
  maxDeadLetters: 50,
};

function schedulerConfig(db) {
  // Precedence: built-in defaults < env (container/deploy default) < stored
  // settings (operator changed it in the UI/API, which survives restarts).
  const envInterval = Number(process.env.WORKFLOW_SCHEDULER_INTERVAL_MINUTES);
  const envDefaults = Number.isFinite(envInterval) && envInterval > 0 ? { intervalMinutes: envInterval } : {};
  const cfg = { ...DEFAULTS, ...envDefaults, ...(db.settings?.workflowScheduler || {}) };
  const num = (v, fallback, min, max) => {
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return {
    ...cfg,
    enabled: cfg.enabled !== false,
    intervalMinutes: num(cfg.intervalMinutes, DEFAULTS.intervalMinutes, 1, 1440),
    maxAttempts: Math.round(num(cfg.maxAttempts, DEFAULTS.maxAttempts, 1, 10)),
    baseBackoffMs: num(cfg.baseBackoffMs, DEFAULTS.baseBackoffMs, 100, 10 * 60_000),
    maxBackoffMs: num(cfg.maxBackoffMs, DEFAULTS.maxBackoffMs, 1_000, 60 * 60_000),
    pauseAfterDeadLetterMs: num(cfg.pauseAfterDeadLetterMs, DEFAULTS.pauseAfterDeadLetterMs, 60_000, 24 * 3_600_000),
    leaseTtlMs: num(cfg.leaseTtlMs, DEFAULTS.leaseTtlMs, 5_000, 10 * 60_000),
    maxDeadLetters: Math.round(num(cfg.maxDeadLetters, DEFAULTS.maxDeadLetters, 1, 500)),
  };
}

/** Exponential backoff with ±50% jitter, capped. attempt=1 → base…base*1.5. */
function backoffMs(attempt, cfg = DEFAULTS, random = Math.random) {
  const n = Math.max(1, Math.round(Number(attempt) || 1));
  const raw = Math.min(cfg.maxBackoffMs, cfg.baseBackoffMs * 2 ** (n - 1));
  const jitter = 0.75 + random() * 0.5; // 0.75x … 1.25x
  return Math.min(cfg.maxBackoffMs, Math.round(raw * jitter));
}

function emptyState() {
  return {
    lease: null,
    lastTickAt: null,
    lastSuccessAt: null,
    lastSkipped: null,
    lastError: null,
    consecutiveFailures: 0,
    attempts: 0,
    nextDueAt: null,
    deadLetters: [],
  };
}

function schedulerState(db) {
  return { ...emptyState(), ...(db.workflowScheduler || {}) };
}

/** Atomic claim inside the JSON DB file lock, so it holds across processes. */
function claimLease(owner, now, ttlMs) {
  return updateDB((db) => {
    const state = schedulerState(db);
    const lease = state.lease;
    if (lease && lease.owner !== owner && Date.parse(lease.expiresAt) > now) {
      return { claimed: false, owner: lease.owner, expiresAt: lease.expiresAt };
    }
    db.workflowScheduler = {
      ...state,
      lease: { owner, claimedAt: new Date(now).toISOString(), expiresAt: new Date(now + ttlMs).toISOString() },
    };
    return { claimed: true, owner };
  });
}

function releaseLease(owner) {
  return updateDB((db) => {
    const state = schedulerState(db);
    if (state.lease?.owner !== owner) return { released: false };
    db.workflowScheduler = { ...state, lease: null };
    return { released: true };
  });
}

function aiDisabled(db) {
  const cfg = { enabled: true, killSwitch: false, ...(db.settings?.ai || {}) };
  return cfg.enabled === false || cfg.killSwitch === true;
}

function workflowsEnabled(db) {
  return (db.settings?.workflows?.enabled !== false);
}

function loadEngine() {
  // Required lazily: routes-v5 pulls in Express and the whole v5 surface.
  const engine = require('../routes-v5');
  if (typeof engine.evaluateRules !== 'function') {
    throw new Error('workflow engine unavailable (routes-v5 did not export evaluateRules)');
  }
  return engine;
}

/**
 * One scheduler iteration.
 *
 * @returns {Promise<{status:'ran'|'skipped'|'failed', reason?:string, nextDueAt?:string,
 *   proposalsCreated?:number, rulesEvaluated?:number, consecutiveFailures?:number, error?:string}>}
 */
async function runCycle({ now = Date.now(), owner = `sched_${process.pid}_${Math.random().toString(36).slice(2, 8)}`, force = false, actor = 'scheduler' } = {}) {
  const pre = readDB();
  const cfg = schedulerConfig(pre);

  if (!cfg.enabled && !force) return { status: 'skipped', reason: 'disabled_by_config' };

  const state = schedulerState(pre);
  if (!force && state.nextDueAt && Date.parse(state.nextDueAt) > now) {
    return { status: 'skipped', reason: 'not_due', nextDueAt: state.nextDueAt };
  }

  const lease = claimLease(owner, now, cfg.leaseTtlMs);
  if (!lease.claimed) {
    return { status: 'skipped', reason: 'locked', leaseOwner: lease.owner, nextDueAt: lease.expiresAt };
  }

  const recordSkip = (reason, extra = {}) => {
    const nextDueAt = new Date(now + cfg.intervalMinutes * 60_000).toISOString();
    updateDB((db) => {
      const s = schedulerState(db);
      db.workflowScheduler = {
        ...s, lease: s.lease?.owner === owner ? null : s.lease,
        lastTickAt: new Date(now).toISOString(), lastSkipped: reason, attempts: 0,
        lastError: null, consecutiveFailures: 0, nextDueAt, ...extra,
      };
    });
    return { status: 'skipped', reason, nextDueAt };
  };

  try {
    const db = readDB();
    if (!workflowsEnabled(db)) return recordSkip('workflows_disabled');
    if (aiDisabled(db)) return recordSkip('ai_disabled');

    const { evaluateRules } = loadEngine();
    const startedAt = Date.now();
    const outcome = updateDB((d) => {
      const result = evaluateRules(d, { user: { role: 'super_admin' } }, { dryRun: false });
      const at = new Date(now).toISOString();
      d.workflowRuns = d.workflowRuns || [];
      d.workflowRuns.unshift({
        id: `wfn_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
        at,
        trigger: 'scheduler',
        by: { userId: `system:${actor}`, name: 'Workflow scheduler', role: 'system' },
        tenantId: null,
        rulesEvaluated: result.rulesEvaluated,
        proposalsCreated: result.proposalsCreated.length,
        outcomes: result.outcomes,
        durationMs: Date.now() - startedAt,
      });
      if (d.workflowRuns.length > 500) d.workflowRuns.length = 500;

      const nextDueAt = new Date(now + cfg.intervalMinutes * 60_000).toISOString();
      const s = schedulerState(d);
      d.workflowScheduler = {
        ...s, lease: null, lastTickAt: at, lastSuccessAt: at, lastSkipped: null,
        lastError: null, consecutiveFailures: 0, attempts: 0, nextDueAt,
      };
      return { ...result, nextDueAt };
    });

    return {
      status: 'ran',
      rulesEvaluated: outcome.rulesEvaluated,
      proposalsCreated: outcome.proposalsCreated.length,
      proposals: outcome.proposalsCreated,
      outcomes: outcome.outcomes,
      nextDueAt: outcome.nextDueAt,
    };
  } catch (err) {
    const message = String(err?.message || err).slice(0, 300);
    const failed = updateDB((db) => {
      const s = schedulerState(db);
      const attempts = Number(s.attempts || 0) + 1;
      const failures = Number(s.consecutiveFailures || 0) + 1;
      const deadLettered = failures >= cfg.maxAttempts;
      const delay = deadLettered ? cfg.pauseAfterDeadLetterMs : backoffMs(attempts, cfg);
      const nextDueAt = new Date(now + delay).toISOString();
      const deadLetters = deadLettered
        ? [{ at: new Date(now).toISOString(), error: message, attempts: failures }, ...(s.deadLetters || [])].slice(0, cfg.maxDeadLetters)
        : (s.deadLetters || []);
      db.workflowScheduler = {
        ...s, lease: null, lastTickAt: new Date(now).toISOString(), lastError: message,
        consecutiveFailures: failures, attempts, nextDueAt, deadLetters,
      };
      return { attempts, failures, deadLettered, delay, nextDueAt };
    });
    return {
      status: 'failed', error: message, attempts: failed.attempts,
      consecutiveFailures: failed.failures, deadLettered: failed.deadLettered,
      retryInMs: failed.delay, nextDueAt: failed.nextDueAt,
    };
  } finally {
    releaseLease(owner);
  }
}

/**
 * Arms a timer chain (not a fixed interval) so each tick honours `nextDueAt`
 * and backoff. Returns `{ stop }`; the timer is unref'd so it never holds the
 * process open.
 */
function start({ logger = console, initialDelayMs = 30_000 } = {}) {
  let stopped = false;
  let timer = null;

  const scheduleNext = (delayMs) => {
    if (stopped) return;
    timer = setTimeout(async () => {
      let delay = 60_000;
      try {
        const result = await runCycle({ actor: 'scheduler' });
        const cfg = schedulerConfig(readDB());
        delay = Math.max(5_000, Date.parse(result.nextDueAt || 0) - Date.now() || cfg.intervalMinutes * 60_000);
        if (result.status === 'failed') logger.error(`[workflow-scheduler] cycle failed: ${result.error} (next attempt in ${Math.round(delay / 1000)}s)`);
        else if (result.status === 'ran' && result.proposalsCreated) logger.log(`[workflow-scheduler] ${result.rulesEvaluated} rule(s), ${result.proposalsCreated} proposal(s)`);
      } catch (err) {
        logger.error(`[workflow-scheduler] unexpected error: ${err.message}`);
      } finally {
        scheduleNext(delay);
      }
    }, Math.max(0, delayMs));
    timer.unref?.();
  };

  scheduleNext(initialDelayMs);
  return {
    stop() { stopped = true; if (timer) clearTimeout(timer); },
  };
}

module.exports = {
  DEFAULTS, schedulerConfig, schedulerState, backoffMs, runCycle, start,
  claimLease, releaseLease, emptyState,
};
