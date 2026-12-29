import React, { useEffect, useState } from 'react';
import { Sparkles, TrendingUp, Users, AlertTriangle, LifeBuoy, Network, Boxes, Download } from 'lucide-react';
import { api, money, num } from '../lib/api';
import { Badge, Card, SectionTitle, Spinner, EmptyState } from '../components/ui';

const SUGGESTIONS = [
  'How is revenue this month?',
  'Which customers are at risk of churn?',
  'Are there billing anomalies?',
  'How are tickets performing against SLA?',
];

export default function Insights() {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState(null);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    api.get('/assistant/insights').then(setData).catch((e) => setErr(e.message));
  }, []);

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
