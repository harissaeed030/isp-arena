'use strict';
/**
 * Digital-twin recovery estimator.
 *
 * Answers one question without touching the network: *if this OLT (or node) fails
 * now, how long until subscribers are back, who is affected, and what revenue is
 * exposed?*
 *
 * Design rules that matter:
 *  - **Read-only.** Pure calculation over the recorded JSON snapshot. No router,
 *    OLT, RADIUS or MikroTik call, no writes, no command preview execution.
 *  - **Deterministic.** Same inputs + same clock ⇒ identical numbers. There is no
 *    random jitter and no hidden state, so an operator can re-run a case and get
 *    the same answer.
 *  - **Honest.** Everything is an estimate derived from operator-supplied effort
 *    figures plus data the platform actually stores (ONU→customer mapping, plan
 *    prices, technician job workload). There is no live optical telemetry, so the
 *    result says so in `confidence` and `limitations` instead of pretending.
 */

const DEFAULTS = {
  crewSize: 1,
  diagnosisMinutes: 60,
  repairMinutesPerOnu: 20,
  travelBufferMinutes: 30,
  batchSize: 25,
  partsLeadTimeHours: 0,
  workdayMinutes: 480,
  openJobsPerTechnician: 3,
};

const LIMITS = {
  crewSize: [1, 20],
  diagnosisMinutes: [0, 600],
  repairMinutesPerOnu: [1, 480],
  travelBufferMinutes: [0, 480],
  batchSize: [1, 500],
  partsLeadTimeHours: [0, 720],
  workdayMinutes: [60, 1440],
  openJobsPerTechnician: [1, 20],
};

const MINUTES_PER_MONTH = 730 * 60;
const OPEN_JOB_STATUSES = ['scheduled', 'assigned', 'in_progress', 'pending'];

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function clampInt(raw, fallback, [min, max]) {
  if (raw === undefined || raw === null || raw === '') return { value: fallback };
  const n = Number(raw);
  if (!Number.isFinite(n) || !Number.isInteger(n)) return { error: `must be an integer between ${min} and ${max}.` };
  if (n < min || n > max) return { error: `must be an integer between ${min} and ${max}.` };
  return { value: n };
}

/** Validates every operator input; unknown fields are ignored, not stored. */
function parseInput(raw = {}) {
  const out = {};
  for (const key of Object.keys(DEFAULTS)) {
    const parsed = clampInt(raw[key], DEFAULTS[key], LIMITS[key]);
    if (parsed.error) return { error: `${key} ${parsed.error}` };
    out[key] = parsed.value;
  }
  return { value: out };
}

function mrrOf(db, customer) {
  const plan = (db.plans || []).find((p) => p.id === customer.planId);
  const price = Number(plan?.price || 0);
  const discount = Math.min(100, Math.max(0, Number(customer.discountPercent) || 0));
  return round2(price * (1 - discount / 100));
}

/**
 * Technician pool with workload taken from real field jobs, not from guesses.
 * "Available" means fewer than `openJobsPerTechnician` open jobs.
 */
function technicianPool(db, scopedJobs, technicians, openJobsPerTechnician) {
  const openByTech = new Map();
  for (const job of scopedJobs) {
    if (!OPEN_JOB_STATUSES.includes(job.status)) continue;
    openByTech.set(job.technicianId, (openByTech.get(job.technicianId) || 0) + 1);
  }
  const pool = technicians.filter((u) => u.active !== false).map((u) => {
    const openJobs = openByTech.get(u.id) || 0;
    return {
      id: u.id,
      name: u.name,
      openJobs,
      available: openJobs < openJobsPerTechnician,
      load: round2(openJobs / Math.max(1, openJobsPerTechnician)),
    };
  });
  const available = pool.filter((t) => t.available);
  return {
    pool,
    total: pool.length,
    available: available.length,
    openJobs: [...openByTech.values()].reduce((s, n) => s + n, 0),
    capacityPerTechnician: openJobsPerTechnician,
    names: available.slice(0, 10).map((t) => t.name),
  };
}

/**
 * Elapsed clock time for `workMinutes` of work: shifts of `workdayMinutes` with
 * the night inserted *between* shifts. A 60-minute job inside an 8-hour shift is
 * 60 minutes, not a day; work spilling into a second shift adds the idle night.
 */
function workingElapsedMs(workMinutes, workdayMinutes) {
  if (workMinutes <= 0) return 0;
  const days = Math.ceil(workMinutes / workdayMinutes);
  const nightMinutes = (24 * 60 - workdayMinutes) * (days - 1);
  return (workMinutes + nightMinutes) * 60_000;
}

function addWorkingTime(fromMs, workMinutes, workdayMinutes) {
  return fromMs + workingElapsedMs(workMinutes, workdayMinutes);
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * @param {object} args
 * @param {object} args.db      snapshot (already read)
 * @param {object} args.req     request (for tenant scoping)
 * @param {string} args.type    'olt_failure' | 'node_failure'
 * @param {string} args.id      target id
 * @param {object} args.input   operator inputs (validated by parseInput)
 * @param {number} args.now     clock, injectable for deterministic tests
 */
function estimateRecovery({ db, scope, type, id, input, now = Date.now() }) {
  const opts = { ...DEFAULTS, ...input };
  const jobScope = scope.jobs || [];
  const customers = scope.customers || [];
  const plans = new Map((db.plans || []).map((p) => [p.id, p]));

  let target;
  let onus = [];
  if (type === 'olt_failure') {
    target = (scope.olts || []).find((o) => o.id === id);
    if (!target) return { error: { status: 404, message: 'OLT not found.' } };
    onus = (scope.onus || []).filter((o) => o.oltId === target.id);
  } else if (type === 'node_failure') {
    target = (scope.nodes || []).find((n) => n.id === id);
    if (!target) return { error: { status: 404, message: 'Node not found.' } };
    // No subscriber→node dependency is recorded anywhere in the data model, so
    // this estimator refuses to guess (same contract as /twin/simulate).
    return {
      estimate: {
        type, target: { id: target.id, name: target.name }, mapped: false,
        readOnly: true, executesCommands: false,
        reason: 'No subscriber-to-node dependency is recorded, so a recovery estimate would be invented. Model the dependency before estimating.',
        inputsUsed: { ...opts },
      assumptions: [], limitations: ['Subscriber→node mapping is missing from the data model.'],
        confidence: { level: 'none', score: 0, reasons: ['no dependency data'] },
      },
    };
  } else {
    return { error: { status: 400, message: "type must be 'olt_failure' or 'node_failure'." } };
  }

  const affected = onus
    .map((o) => customers.find((c) => c.id === o.customerId))
    .filter(Boolean);
  const active = affected.filter((c) => c.status === 'active');
  const suspended = affected.filter((c) => c.status !== 'active');

  const technicians = (db.users || []).filter((u) => u.role === 'technician'
    && (scope.technicianIds ? scope.technicianIds.includes(u.id) : true));
  const tech = technicianPool(db, jobScope, technicians, opts.openJobsPerTechnician);
  const crewRequested = opts.crewSize;
  // Crew is capped by the real pool. With no technician records at all the
  // estimate still runs (operators plan before hiring), but it says so instead
  // of pretending a crew exists: timing assumes one external crew of one.
  const crewApplied = Math.max(0, Math.min(crewRequested, tech.total));
  const effectiveCrew = Math.max(1, crewApplied);

  const onuCount = onus.length;
  const repairMinutes = Math.ceil((onuCount * opts.repairMinutesPerOnu) / effectiveCrew);
  const workMinutes = opts.diagnosisMinutes + repairMinutes;
  const partsWaitMinutes = opts.partsLeadTimeHours * 60;
  const workingDays = Math.ceil(workMinutes / opts.workdayMinutes);

  const startMs = now + partsWaitMinutes * 60_000 + opts.travelBufferMinutes * 60_000;
  const restorationMs = addWorkingTime(startMs, workMinutes, opts.workdayMinutes);

  // Batches restore subscribers progressively; ONUs are distributed across the
  // batches proportionally to the subscribers each batch carries.
  const ordered = [...active, ...suspended];
  const groups = chunk(ordered, opts.batchSize);
  let cumulativeOnus = 0;
  const batches = groups.map((group, index) => {
    const share = ordered.length ? group.length / ordered.length : 0;
    const batchOnus = Math.round(onuCount * share);
    // Batches are restored sequentially: each one starts after the previous one
    // finished, so the offset is cumulative, never batch-local.
    cumulativeOnus += batchOnus;
    const elapsedWork = Math.min(
      workMinutes,
      opts.diagnosisMinutes + Math.ceil((cumulativeOnus * opts.repairMinutesPerOnu) / effectiveCrew),
    );
    const at = addWorkingTime(startMs, elapsedWork, opts.workdayMinutes);
    return {
      index: index + 1,
      subscribers: group.length,
      activeSubscribers: group.filter((c) => c.status === 'active').length,
      onus: batchOnus,
      restoreOffsetMinutes: Math.round((at - now) / 60_000),
      estimatedRestoreAt: new Date(at).toISOString(),
      customerIds: group.map((c) => c.id).slice(0, 100),
    };
  });

  const monthlyAtRisk = round2(active.reduce((s, c) => s + mrrOf(db, c), 0));
  const downtimeMinutes = Math.round((restorationMs - now) / 60_000);
  const revenueExposure = round2((monthlyAtRisk / MINUTES_PER_MONTH) * downtimeMinutes);

  const mappedRatio = affected.length ? affected.length / Math.max(1, onuCount) : 0;
  const reasons = [];
  let score = 0;
  if (mappedRatio >= 0.99) { score += 0.35; reasons.push('every ONU on this target is mapped to a subscriber record'); }
  else reasons.push(`only ${Math.round(mappedRatio * 100)}% of ONUs are mapped to subscribers`);
  if (tech.total > 0) { score += 0.25; reasons.push(`${tech.available}/${tech.total} technician(s) free under the current workload`); }
  else reasons.push('no technician records exist, so crew time cannot be staffed');
  if (input && input.partsLeadTimeHours !== undefined && input.partsLeadTimeHours > 0) { score += 0.15; reasons.push('parts lead time supplied by the operator'); }
  else reasons.push('parts assumed in stock (no lead time supplied)');
  reasons.push('no live optical/OLT telemetry exists, so repair effort is an assumption, not a measurement');

  return {
    estimate: {
      type,
      target: { id: target.id, name: target.name, vendor: target.vendor || null },
      mapped: true,
      readOnly: true,
      executesCommands: false,
      impact: {
        onus: onuCount,
        subscribers: affected.length,
        activeSubscribers: active.length,
        inactiveSubscribers: suspended.length,
        unmappedOnus: onus.filter((o) => !o.customerId).length,
      },
      timing: {
        partsWaitMinutes,
        travelBufferMinutes: opts.travelBufferMinutes,
        diagnosisMinutes: opts.diagnosisMinutes,
        repairMinutes,
        totalWorkMinutes: workMinutes,
        workingDays,
        estimatedRepairMinutes: Math.round((restorationMs - now) / 60_000),
        estimatedRestorationAt: new Date(restorationMs).toISOString(),
      },
      technicians: {
        requestedCrew: crewRequested,
        crewApplied,
        staffed: tech.total > 0,
        total: tech.total,
        available: tech.available,
        openJobs: tech.openJobs,
        capacityPerTechnician: tech.capacityPerTechnician,
        availableNames: tech.names,
        workload: tech.pool.slice(0, 25),
      },
      batches,
      revenue: {
        monthlyRecurringAtRisk: monthlyAtRisk,
        downtimeMinutes,
        hourlyRevenueAtRisk: round2(monthlyAtRisk / (MINUTES_PER_MONTH / 60)),
        estimatedRevenueExposure: revenueExposure,
        currency: (db.settings && db.settings.currency) || 'PKR',
      },
      assumptions: [
        `diagnosis takes ${opts.diagnosisMinutes} minute(s) before repair work starts`,
        `each ONU takes ${opts.repairMinutesPerOnu} minute(s) of crew time`,
        tech.total > 0
          ? `${crewApplied} technician(s) work the incident (requested ${crewRequested}, pool of ${tech.total})`
          : 'no technician records exist; timing assumes one external crew of one technician',
        `travel/access buffer of ${opts.travelBufferMinutes} minute(s) before work starts`,
        `${opts.workdayMinutes} working minutes per shift, one shift per day (nights counted between shifts), no weather or access delays`,
        opts.partsLeadTimeHours > 0
          ? `spare parts arrive after ${opts.partsLeadTimeHours} hour(s)`
          : 'spare parts are assumed in stock (no lead time supplied)',
        'revenue exposure prorates each active subscriber\'s monthly recurring revenue over the estimated downtime',
        'only ONUs recorded against this target are counted; splitter/feeder and node-level dependencies are not modelled',
      ],
      confidence: {
        level: score >= 0.6 ? 'medium' : score >= 0.35 ? 'low' : 'very low',
        score: round2(Math.min(0.85, score)),
        reasons,
      },
      limitations: [
        'Estimate only — no live OLT/optical telemetry, alarm correlation or fault localisation is used.',
        'Repair effort comes from operator-supplied minutes per ONU, not from historical ticket durations.',
        'Splitter/feeder topology and upstream transport dependencies are not in the data model.',
        'Subscriber restoration assumes batches complete sequentially with no rework, spares shortage or access denial.',
        'Revenue exposure is MRR proration only; SLA credits, churn and support cost are excluded.',
      ],
      generatedAt: new Date(now).toISOString(),
    },
  };
}

module.exports = { DEFAULTS, LIMITS, parseInput, estimateRecovery, addWorkingTime, workingElapsedMs, technicianPool };
