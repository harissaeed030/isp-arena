import React, { useEffect, useState } from 'react';
import { Sparkles, TrendingUp, Users, AlertTriangle, LifeBuoy, Network, Boxes, Download, ShieldCheck, Activity, GitBranch, Play, RefreshCw, Clock } from 'lucide-react';
import { api, money, num, fmtDateTime } from '../lib/api';
import { Badge, Card, SectionTitle, Spinner, EmptyState } from '../components/ui';
import { useAuth } from '../context/AuthContext';

const SUGGESTIONS = [
  'How is revenue this month?',
  'Which customers are at risk of churn?',
  'Are there billing anomalies?',
  'How are tickets performing against SLA?',
];

export default function Insights() {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState(null);
  const [asking, setAsking] = useState(false);
  const [queue, setQueue] = useState(null);
  const [events, setEvents] = useState([]);
  const [workflows, setWorkflows] = useState(null);
  const [wfMessage, setWfMessage] = useState('');
  const [scheduler, setScheduler] = useState(null);
  const [runs, setRuns] = useState([]);
  const [schedulerMessage, setSchedulerMessage] = useState('');
  const [schedulerBusy, setSchedulerBusy] = useState(false);
  const [decision, setDecision] = useState('');

  const canDecide = ['admin', 'super_admin'].includes(user?.role);
  const loadQueue = () => api.get('/ai/proposals?status=pending').then(setQueue).catch(() => setQueue({ proposals: [], counts: {} }));
  const loadWorkflowRuntime = () => {
    api.get('/workflows/scheduler').then(setScheduler).catch(() => setScheduler(null));
    api.get('/workflows/runs').then((r) => setRuns(r.runs || [])).catch(() => setRuns([]));
  };

  useEffect(() => {
    api.get('/assistant/insights').then(setData).catch((e) => setErr(e.message));
    loadQueue();
    api.get('/events?limit=8').then((r) => setEvents(r.events || [])).catch(() => setEvents([]));
    api.get('/workflows/rules').then(setWorkflows).catch(() => setWorkflows({ rules: [] }));
    loadWorkflowRuntime();
  }, []);

  const dryRun = async () => {
    setWfMessage('');
    try {
      const out = await api.post('/workflows/run', { dryRun: true });
      const matched = out.outcomes.filter((o) => o.matched).length;
      setWfMessage(`${matched} of ${out.rulesEvaluated} rule(s) matched in a dry run — nothing was created.`);
    } catch (e) {
      setWfMessage(e.message);
    }
  };

  const runScheduler = async () => {
    setSchedulerBusy(true);
    setSchedulerMessage('');
    try {
      const result = await api.post('/workflows/scheduler/run', {});
      setSchedulerMessage(`Scheduled evaluation complete — ${result.rulesEvaluated || 0} rule(s), ${result.proposalsCreated?.length || 0} proposal(s) created. Nothing was executed.`);
    } catch (e) {
      setSchedulerMessage(e.message);
    } finally {
      setSchedulerBusy(false);
      loadWorkflowRuntime();
    }
  };

  const decide = async (id, action) => {
    setDecision('');
    try {
      const res = await api.post(`/ai/proposals/${id}/${action}`, {});
      setDecision(res.executed ? 'Approved and executed (internal ticket created).' : `Proposal ${action === 'approve' ? 'approved for manual handling' : 'rejected'}.`);
      loadQueue();
    } catch (e) {
      setDecision(e.message);
    }
  };

  const ask = async (text) => {
    const q = (text ?? question).trim();
    if (q.length < 3) return;
    setAsking(true); setErr('');
    try {
      setAnswer(await api.post('/assistant/ask', { question: q }));
    } catch (e) {
      setErr(e.message);
    } finally {
      setAsking(false);
    }
  };

  if (err && !data) return <div className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">{err}</div>;
  if (!data) return <Spinner />;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <SectionTitle title="AI Insights" subtitle="Read-only analysis of your tenant data — no automatic changes" />
        </div>
        <div className="flex flex-wrap gap-2">
          <a className="btn-ghost btn-sm" href="/api/exports/financial.csv"><Download size={14} /> Financial CSV</a>
          <a className="btn-ghost btn-sm" href="/api/exports/branches.csv"><Download size={14} /> Branch CSV</a>
        </div>
      </div>

      <Card className="p-5">
        <div className="mb-3 flex items-center gap-2">
          <Sparkles size={16} className="text-brand-600" />
          <h3 className="font-bold">Ask about your business</h3>
          <Badge tone="slate">rules-v1 · read-only</Badge>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <input
            className="input flex-1"
            placeholder="e.g. How is revenue this month?"
            value={question}
            maxLength={300}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') ask(); }}
            aria-label="Ask the assistant"
          />
          <button className="btn-primary" onClick={() => ask()} disabled={asking || question.trim().length < 3}>
            {asking ? 'Analysing…' : 'Ask'}
          </button>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {SUGGESTIONS.map((s) => (
            <button key={s} className="rounded-full bg-slate-100 px-3 py-1 text-xs text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300" onClick={() => { setQuestion(s); ask(s); }}>
              {s}
            </button>
          ))}
        </div>
        {answer && (
          <div className="mt-4 rounded-xl bg-brand-50 p-4 text-sm text-brand-900 dark:bg-brand-900/30 dark:text-brand-100">
            <p className="font-semibold">{answer.answer}</p>
            <p className="mt-1 text-[11px] opacity-70">{answer.disclaimer}</p>
          </div>
        )}
      </Card>


      <Card className="p-5">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <ShieldCheck size={16} className="text-brand-600" />
          <h3 className="font-bold">Action proposals</h3>
          <Badge tone="amber">human approval required</Badge>
          {queue?.counts?.pending ? <span className="text-xs text-slate-500">{queue.counts.pending} pending</span> : null}
        </div>
        {!queue ? <p className="text-sm text-slate-500">Loading queue…</p> : queue.proposals.length === 0 ? (
          <EmptyState title="No pending proposals" hint="Agents only ever propose; nothing runs without approval." />
        ) : (
          <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
            {queue.proposals.map((p) => (
              <li key={p.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between">
                <div>
                  <p className="font-medium">{p.title}</p>
                  <p className="text-xs text-slate-500">{p.summary}</p>
                  <p className="mt-1 text-[11px] text-slate-400">
                    {p.agentId} · proposed by {p.proposedBy?.name || 'unknown'} · {p.executable ? 'executable: internal ticket' : 'manual handling only'}
                  </p>
                </div>
                <div className="flex shrink-0 gap-2">
                  {canDecide ? (
                    <>
                      <button className="btn-primary btn-sm" onClick={() => decide(p.id, 'approve')}>Approve</button>
                      <button className="btn-ghost btn-sm" onClick={() => decide(p.id, 'reject')}>Reject</button>
                    </>
                  ) : <Badge tone="slate">admin approval</Badge>}
                </div>
              </li>
            ))}
          </ul>
        )}
        {decision && <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">{decision}</p>}
        <p className="mt-3 text-[11px] text-slate-500">Dual control: the person who ran the agent cannot approve their own proposal. Billing, customer outreach and network changes always stay manual.</p>
      </Card>


      <Card className="p-5">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <GitBranch size={16} className="text-brand-600" />
          <h3 className="font-bold">Workflow rules</h3>
          <Badge tone="slate">proposals only</Badge>
          {workflows?.rules?.length ? <span className="text-xs text-slate-500">{workflows.rules.length} rule(s)</span> : null}
          {canDecide && workflows?.rules?.length ? (
            <button className="btn-ghost btn-sm ml-auto" onClick={dryRun}>Dry run</button>
          ) : null}
        </div>
        {!workflows ? <p className="text-sm text-slate-500">Loading rules…</p> : workflows.rules.length === 0 ? (
          <EmptyState title="No workflow rules" hint="A rule turns a burst of real events into an approval-gated proposal." />
        ) : (
          <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
            {workflows.rules.map((r) => (
              <li key={r.id} className="flex items-start justify-between gap-3 py-2">
                <div>
                  <p className="font-medium">{r.name}</p>
                  <p className="text-[11px] text-slate-500">
                    {r.count}× {r.eventType} within {r.windowMinutes}m → {r.proposalAction.replace(/_/g, ' ')}
                  </p>
                </div>
                <Badge tone={r.enabled ? 'green' : 'slate'}>{r.enabled ? 'enabled' : 'paused'}</Badge>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-4 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
          <div className="flex flex-wrap items-center gap-2">
            <Clock size={14} className="text-brand-600" />
            <h4 className="text-sm font-semibold">Scheduled evaluator</h4>
            <Badge tone={scheduler?.enabled ? 'green' : 'slate'}>{scheduler?.enabled ? 'background on' : 'manual only'}</Badge>
            {canDecide && (
              <button className="btn-primary btn-sm ml-auto" onClick={runScheduler} disabled={schedulerBusy}>
                {schedulerBusy ? <RefreshCw size={13} className="animate-spin" /> : <Play size={13} />}
                {schedulerBusy ? 'Running…' : 'Run scheduler now'}
              </button>
            )}
          </div>
          <p className="mt-2 text-[11px] text-slate-500">
            {scheduler?.enabled
              ? `Every ${scheduler.intervalSeconds}s · next ${fmtDateTime(scheduler.nextRunAt)}`
              : 'Background loop is off; an admin can run the same evaluation manually.'}
          </p>
          {scheduler?.lastRunAt && <p className="mt-1 text-[11px] text-slate-400">Last run {fmtDateTime(scheduler.lastRunAt)} · {scheduler.status}</p>}
          {scheduler?.lastError && <p className="mt-2 text-xs text-rose-600 dark:text-rose-300">{scheduler.lastError}</p>}
          {schedulerMessage && <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">{schedulerMessage}</p>}
          {runs.length > 0 && (
            <ul className="mt-3 divide-y divide-slate-100 text-[11px] dark:divide-slate-800">
              {runs.slice(0, 3).map((run) => (
                <li key={run.id} className="flex items-center justify-between gap-2 py-1.5">
                  <span>{fmtDateTime(run.at)} · {run.rulesEvaluated} rule(s) · {run.proposalsCreated} proposal(s)</span>
                  <Badge tone={run.status === 'completed' ? 'green' : 'rose'}>{run.status}</Badge>
                </li>
              ))}
            </ul>
          )}
        </div>
        {wfMessage && <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">{wfMessage}</p>}
        <p className="mt-2 text-[11px] text-slate-500">Rules cannot execute anything; matching creates a proposal that still needs a second admin.</p>
      </Card>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Stat icon={TrendingUp} label="Billed this month" value={money(data.revenue.billed)} sub={`${data.revenue.collectionRate}% collected`} />
        <Stat icon={Users} label="Active subscribers" value={num(data.customers.active)} sub={`${data.customers.newThisMonth} new this month`} />
        <Stat icon={AlertTriangle} label="Outstanding" value={money(data.revenue.outstanding)} sub={`${data.billingAnomalies.length} billing anomalies`} />
        <Stat icon={LifeBuoy} label="Open tickets" value={num(data.tickets.open)} sub={`${data.tickets.breached} past SLA`} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <h3 className="mb-3 flex items-center gap-2 font-bold"><AlertTriangle size={16} className="text-amber-500" /> Churn risk</h3>
          {data.churnRisks.length === 0 ? <EmptyState title="No high-risk subscribers" hint="Everyone is paying and active." /> : (
            <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
              {data.churnRisks.map((r) => (
                <li key={r.customerId} className="flex items-start justify-between gap-3 py-2">
                  <div>
                    <p className="font-medium">{r.name}</p>
                    <p className="text-xs text-slate-500">{r.reasons.join(' · ')}</p>
                  </div>
                  <Badge tone={r.score >= 70 ? 'rose' : 'amber'}>{r.score}</Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="p-5">
          <h3 className="mb-3 flex items-center gap-2 font-bold"><AlertTriangle size={16} className="text-rose-500" /> Billing anomalies</h3>
          {data.billingAnomalies.length === 0 ? <EmptyState title="No anomalies detected" hint="Duplicate, over- and orphan payments are checked." /> : (
            <ul className="space-y-2 text-sm">
              {data.billingAnomalies.map((a, i) => (
                <li key={`${a.type}-${i}`} className="rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-800 dark:bg-rose-900/30 dark:text-rose-200">
                  <span className="font-semibold">{a.type}</span> · {a.invoiceId || a.paymentId} {a.amount ? `· ${money(a.amount)}` : ''}
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="p-5">
          <h3 className="mb-3 flex items-center gap-2 font-bold"><Network size={16} className="text-brand-600" /> Network</h3>
          <p className="text-sm text-slate-600 dark:text-slate-300">{data.network.nodes} node(s) monitored · {data.network.down} not online · {data.network.suspendedCustomers} subscriber(s) suspended.</p>
        </Card>

        <Card className="p-5">
          <h3 className="mb-3 flex items-center gap-2 font-bold"><Boxes size={16} className="text-brand-600" /> Inventory</h3>
          {data.inventory.belowReorder.length === 0 ? <p className="text-sm text-slate-500">All stock above reorder level.</p> : (
            <ul className="space-y-1 text-sm">
              {data.inventory.belowReorder.map((i) => (
                <li key={i.id} className="flex justify-between"><span>{i.name}</span><span className="text-rose-600">{i.inStock}/{i.reorderLevel}</span></li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card className="p-5">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Activity size={16} className="text-brand-600" />
          <h3 className="font-bold">Platform activity</h3>
          <Badge tone="slate">append-only log</Badge>
        </div>
        {events.length === 0 ? <EmptyState title="No recorded activity yet" hint="Successful writes appear here, bounded by retention." /> : (
          <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
            {events.map((e) => (
              <li key={e.id} className="flex items-start justify-between gap-3 py-2">
                <div>
                  <p className="font-medium">{e.action}</p>
                  <p className="text-[11px] text-slate-500">{e.actorName || 'System'} · {e.method} {e.path}</p>
                </div>
                <span className="shrink-0 text-[11px] text-slate-400">{fmtDateTime(e.at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function Stat({ icon: Icon, label, value, sub }) {
  return (
    <Card className="p-4">
      <div className="flex items-center gap-2 text-xs text-slate-500"><Icon size={14} /> {label}</div>
      <p className="mt-1 text-xl font-extrabold">{value}</p>
      <p className="text-[11px] text-slate-500">{sub}</p>
    </Card>
  );
}
