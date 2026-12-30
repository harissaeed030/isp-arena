/**
 * Opt-in scheduled evaluation for the existing proposal-only workflow engine.
 *
 * The scheduler never approves a proposal and never executes an action. It only
 * evaluates real events inside the same database transaction as the workflow
 * engine, then records a tenant-scoped run and retry state.
 */
const { readDB, updateDB, uid } = require('../db');

const DEFAULT_TENANT = 'tnt_default';
const DEFAULTS = Object.freeze({
  intervalSeconds: 300,
  maxRetries: 3,
  backoffMs: 1_000,
  maxBackoffMs: 60_000,
});

function numberSetting(name, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function configFromEnv() {
  // Zero is the safe default: no background work unless an operator opts in.
  const backgroundIntervalSeconds = numberSetting('WORKFLOW_SCHEDULER_INTERVAL_SECONDS', 0, { max: 86_400 });
  return {
    enabled: backgroundIntervalSeconds > 0,
    // Manual runs still need a useful next-run value when the loop is disabled.
    intervalSeconds: backgroundIntervalSeconds || DEFAULTS.intervalSeconds,
    backgroundIntervalSeconds,
    maxRetries: numberSetting('WORKFLOW_SCHEDULER_MAX_RETRIES', DEFAULTS.maxRetries, { min: 1, max: 20 }),
    backoffMs: numberSetting('WORKFLOW_SCHEDULER_BACKOFF_MS', DEFAULTS.backoffMs, { max: 3_600_000 }),
    maxBackoffMs: numberSetting('WORKFLOW_SCHEDULER_MAX_BACKOFF_MS', DEFAULTS.maxBackoffMs, { min: 1, max: 86_400_000 }),
  };
}

function stateOf(db) {
  return db.settings?.workflowScheduler || {};
}

function tenantState(db, tenantId) {
  // A tenant-admin manual run must not reset or reschedule the platform-wide
  // background retry state. Keep its attempt state in a separate tenant map.
  const root = stateOf(db);
  root.tenants = root.tenants || {};
  root.tenants[tenantId] = root.tenants[tenantId] || {};
  return root.tenants[tenantId];
}

function publicState(db, config = configFromEnv(), state = stateOf(db)) {
  return {
    enabled: config.enabled,
    intervalSeconds: config.intervalSeconds,
    backgroundIntervalSeconds: config.backgroundIntervalSeconds,
    maxRetries: config.maxRetries,
    backoffMs: config.backoffMs,
    maxBackoffMs: config.maxBackoffMs,
    status: state.status || (config.enabled ? 'idle' : 'disabled'),
    lastAttemptAt: state.lastAttemptAt || null,
    lastRunAt: state.lastRunAt || null,
    // A manual run can succeed while the background loop is opted out. Do not
    // advertise a nonexistent background run in that case.
    nextRunAt: config.enabled ? (state.nextRunAt || null) : null,
    consecutiveFailures: Number(state.consecutiveFailures) || 0,
    lastError: state.lastError || null,
    lastResult: state.lastResult || null,
  };
}

function schedulerView(db, req = null) {
  const view = publicState(db);
  const user = req?.user;
  // Scheduler configuration is shared operational metadata, but run ids,
  // errors and result counters are tenant data. Tenant staff get a projection
  // derived only from their own scheduler runs; platform owners see the global
  // retry state used to coordinate the background loop.
  if (!user || user.role === 'super_admin') return view;
  const tenantId = user.tenantId || DEFAULT_TENANT;
  const runs = (db.workflowRuns || [])
    .filter((run) => run.source === 'scheduler' && (run.tenantId || DEFAULT_TENANT) === tenantId)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const latest = runs[0] || null;
  return {
    ...view,
    status: latest
      ? (latest.status === 'completed' ? 'ok' : 'failed')
      : (view.status === 'paused' ? 'paused' : (view.enabled ? 'idle' : 'disabled')),
    lastAttemptAt: latest?.at || null,
    lastRunAt: latest?.at || null,
    consecutiveFailures: latest?.status === 'failed' ? (Number(latest.attempt) || view.consecutiveFailures) : 0,
    lastError: latest?.error || null,
    lastResult: latest ? {
      at: latest.at,
      tenants: 1,
      rulesEvaluated: Number(latest.rulesEvaluated) || 0,
      proposalsCreated: Number(latest.proposalsCreated) || 0,
      runIds: [latest.id],
    } : null,
  };
}

function errorMessage(err) {
  return String(err?.message || err || 'Unknown scheduler error').replace(/\s+/g, ' ').slice(0, 300);
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function ruleTenantIds(db, tenantId = null) {
  // An authenticated tenant admin may force only their own tenant. The
  // platform owner and the background system loop omit this scope.
  if (tenantId) return [tenantId];
  const ids = new Set();
  for (const rule of db.workflowRules || []) ids.add(rule.tenantId || DEFAULT_TENANT);
  // A default-tenant run is useful for health/status even before the first rule.
  if (ids.size === 0) ids.add(DEFAULT_TENANT);
  return [...ids];
}

function defaultEvaluate(db, options) {
  // Lazy import avoids a module cycle: routes-v5 lazily imports this service for
  // its status/run endpoints, while the server entrypoint starts this service.
  const { evaluateAllTenantRules } = require('../routes-v5');
  return evaluateAllTenantRules(db, {
    dryRun: options?.dryRun === true,
    ...(options?.tenantId ? { tenantId: options.tenantId } : {}),
  });
}

function proposalsCount(value) {
  if (Array.isArray(value)) return value.length;
  return Number(value) || 0;
}

function tenantResults(evaluation, tenantIds) {
  const allowed = new Set(tenantIds);
  const fallbackTenant = tenantIds.length === 1 ? tenantIds[0] : DEFAULT_TENANT;
  if (Array.isArray(evaluation?.tenants)) {
    // Never trust an evaluator result to widen an authenticated tenant scope.
    return evaluation.tenants
      .filter((result) => allowed.has(result.tenantId || fallbackTenant))
      .map((result) => ({ ...result, tenantId: result.tenantId || fallbackTenant }));
  }
  return tenantIds.map((tenantId) => ({
    tenantId,
    rulesEvaluated: Number(evaluation?.rulesEvaluated) || 0,
    proposalsCreated: evaluation?.proposalsCreated || [],
    outcomes: evaluation?.outcomes || [],
  }));
}

function appendRunHistory(db, results, { at, status, error = null, attempt }) {
  const runs = results.map((result) => ({
    id: uid('wfn'),
    at,
    by: { userId: 'workflow-scheduler', name: 'Workflow scheduler', role: 'system' },
    tenantId: result.tenantId || DEFAULT_TENANT,
    source: 'scheduler',
    status,
    rulesEvaluated: Number(result.rulesEvaluated) || 0,
    proposalsCreated: proposalsCount(result.proposalsCreated),
    outcomes: result.outcomes || [],
    attempt,
    error,
  }));
  db.workflowRuns = db.workflowRuns || [];
  db.workflowRuns.unshift(...runs);
  if (db.workflowRuns.length > 500) db.workflowRuns.length = 500;

  db.auditLog = db.auditLog || [];
  for (const run of runs) {
    db.auditLog.unshift({
      id: uid('aud'),
      at,
      userId: run.by.userId,
      userName: run.by.name,
      role: 'system',
      tenantId: run.tenantId,
      action: status === 'completed' ? 'Scheduled workflow evaluation' : 'Scheduled workflow evaluation failed',
      detail: `${run.rulesEvaluated} rule(s), ${run.proposalsCreated} proposal(s)${error ? `; ${error}` : ''}`,
      status: status === 'completed' ? 200 : 500,
      ip: null,
    });
  }
  if (db.auditLog.length > 1000) db.auditLog.length = 1000;
  return runs;
}

/**
 * Evaluate all tenants with rules in one locked JSON-store transaction.
 * `force` is reserved for the authenticated manual Run now endpoint; it bypasses
 * only the background opt-in/failed-state gate, never the AI/workflow policy.
 * `tenantId` restricts both evaluation and returned run metadata to one tenant;
 * omit it for the system/platform-owner evaluation.
 */
function runScheduledWorkflows({ evaluate = defaultEvaluate, force = false, tenantId = null, now = () => Date.now() } = {}) {
  try {
    return updateDB((db) => {
      const config = configFromEnv();
      db.settings = db.settings || {};
      db.settings.workflowScheduler = db.settings.workflowScheduler || {};
      const state = tenantId ? tenantState(db, tenantId) : stateOf(db);
      const startedAt = now();

      if (!force && !config.enabled) {
        return { ok: true, skipped: 'disabled', scheduler: publicState(db, config, state) };
      }
      if (!force && state.status === 'failed') {
        return { ok: true, skipped: 'failed', scheduler: publicState(db, config, state) };
      }
      if (force) state.consecutiveFailures = 0;

      const workflows = db.settings.workflows || {};
      const ai = db.settings.ai || {};
      if (workflows.enabled === false || ai.enabled === false || ai.killSwitch) {
        state.status = 'paused';
        state.nextRunAt = config.enabled ? iso(startedAt + config.intervalSeconds * 1000) : null;
        return { ok: true, skipped: 'policy', scheduler: publicState(db, config, state) };
      }

      const tenantIds = ruleTenantIds(db, tenantId);
      state.lastAttemptAt = iso(startedAt);
      const attempt = (Number(state.consecutiveFailures) || 0) + 1;

      try {
        const evaluation = evaluate(db, tenantId
          ? { dryRun: false, tenantId }
          : { dryRun: false });
        const finishedAt = now();
        const results = tenantResults(evaluation, tenantIds);
        const runs = appendRunHistory(db, results, {
          at: iso(finishedAt), status: 'completed', attempt,
        });
        state.status = 'ok';
        state.consecutiveFailures = 0;
        state.lastError = null;
        state.lastRunAt = iso(finishedAt);
        state.nextRunAt = config.enabled ? iso(finishedAt + config.intervalSeconds * 1000) : null;
        state.lastResult = {
          at: iso(finishedAt),
          tenants: results.length,
          rulesEvaluated: results.reduce((sum, result) => sum + (Number(result.rulesEvaluated) || 0), 0),
          proposalsCreated: results.reduce((sum, result) => sum + proposalsCount(result.proposalsCreated), 0),
          runIds: runs.map((run) => run.id),
        };
        const proposalsCreated = results.flatMap((result) => (
          Array.isArray(result.proposalsCreated) ? result.proposalsCreated : []
        ));
        const outcomes = results.flatMap((result) => (
          Array.isArray(result.outcomes) ? result.outcomes : []
        ));
        return {
          ok: true,
          dryRun: Boolean(evaluation?.dryRun),
          tenants: results,
          rulesEvaluated: results.reduce((sum, result) => sum + (Number(result.rulesEvaluated) || 0), 0),
          proposalsCreated,
          outcomes,
          scheduler: publicState(db, config, state),
        };
      } catch (err) {
        const message = errorMessage(err);
        const failures = (Number(state.consecutiveFailures) || 0) + 1;
        const exhausted = failures >= config.maxRetries;
        const backoff = Math.min(
          config.maxBackoffMs,
          config.backoffMs * (2 ** Math.max(0, failures - 1)),
        );
        const finishedAt = now();
        state.consecutiveFailures = failures;
        state.status = exhausted ? 'failed' : 'retrying';
        state.lastError = message;
        state.lastRunAt = iso(finishedAt);
        state.nextRunAt = exhausted || !config.enabled ? null : iso(finishedAt + backoff);
        const results = tenantIds.map((tenantId) => ({ tenantId, rulesEvaluated: 0, proposalsCreated: [], outcomes: [] }));
        appendRunHistory(db, results, { at: iso(finishedAt), status: 'failed', error: message, attempt: failures });
        return { ok: false, error: message, scheduler: publicState(db, config, state) };
      }
    });
  } catch (err) {
    // A storage/migration failure can happen before the mutator gets a chance to
    // persist retry state. Return an honest failure rather than crashing a timer.
    return { ok: false, error: errorMessage(err), scheduler: null };
  }
}

/**
 * Start a non-overlapping recursive timer. The next delay comes from persisted
 * state, so a retry survives a process restart. The returned stop() is used by
 * the HTTP server's graceful shutdown path.
 */
function startWorkflowScheduler({ evaluate, logger = console } = {}) {
  const config = configFromEnv();
  if (!config.enabled) return { stop() {}, tick: async () => null };

  let stopped = false;
  let running = false;
  let timer = null;

  const schedule = (delayMs) => {
    if (stopped) return;
    const delay = Number.isFinite(delayMs) ? Math.max(0, delayMs) : config.backgroundIntervalSeconds * 1000;
    timer = setTimeout(tick, delay);
    timer.unref?.();
  };

  const tick = async () => {
    if (stopped || running) return;
    running = true;
    try {
      const result = await runScheduledWorkflows({ evaluate });
      const next = result.scheduler?.nextRunAt;
      const nextMs = next ? Date.parse(next) : Number.NaN;
      schedule(Number.isFinite(nextMs) ? nextMs - Date.now() : config.backgroundIntervalSeconds * 1000);
    } catch (err) {
      logger.error(`[workflow-scheduler] cycle failed: ${errorMessage(err)}`);
      schedule(config.backoffMs);
    } finally {
      running = false;
    }
  };

  let initialDelay = 0;
  try {
    const next = stateOf(readDB()).nextRunAt;
    const nextMs = next ? Date.parse(next) : Number.NaN;
    if (Number.isFinite(nextMs) && nextMs > Date.now()) initialDelay = nextMs - Date.now();
  } catch (err) {
    logger.error(`[workflow-scheduler] could not read retry state: ${errorMessage(err)}`);
    initialDelay = config.backoffMs;
  }
  schedule(initialDelay);
  logger.log(`Workflow scheduler armed — every ${config.backgroundIntervalSeconds} second(s)`);

  return {
    tick,
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}

module.exports = {
  DEFAULTS,
  configFromEnv,
  schedulerView,
  runScheduledWorkflows,
  startWorkflowScheduler,
};
