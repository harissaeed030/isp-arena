import React, { useEffect, useState } from 'react';
import { Zap, Play, ShieldOff, ShieldCheck, AlertTriangle, RefreshCw, Clock } from 'lucide-react';
import { api, fmtDateTime, money } from '../lib/api';
import { Badge, Card, Field, Input, SectionTitle, Spinner, StatCard } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { hasPerm } from '../lib/perms';

const emptyRun = null;

export default function Automation() {
  const { user } = useAuth();
  const [status, setStatus] = useState(null);
  const [history, setHistory] = useState([]);
  const [form, setForm] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [run, setRun] = useState(emptyRun);

  const canConfigure = hasPerm(user, 'settings.manage');
  const canRun = hasPerm(user, 'billing.update');

  const load = async () => {
    try {
      const [s, h] = await Promise.all([api.get('/automation/status'), api.get('/automation/history?limit=25')]);
      setStatus(s);
      setForm(s.settings);
      setHistory(h);
    } catch (e) { setErr(e.message); }
  };
  useEffect(() => { load(); }, []);

  const save = async () => {
    setErr(''); setMsg(''); setBusy(true);
    try {
      const updated = await api.put('/automation/settings', form);
      setForm(updated); setMsg('Automation settings saved.'); load();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  const trigger = async (dryRun) => {
    if (!dryRun && !confirm('Suspend every customer past the grace period? RADIUS/MikroTik credentials will be disabled.')) return;
    setErr(''); setMsg(''); setBusy(true); setRun(null);
    try {
      const result = await api.post('/automation/run', { dryRun });
      setRun(result);
      setMsg(dryRun ? 'Dry run complete — no changes were made.' : 'Suspension cycle complete.');
      load();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  if (!status || !form) {
    return err
      ? <Card className="p-4 text-sm text-rose-700 dark:text-rose-300">{err}</Card>
      : <Spinner />;
  }

  return (
    <div className="space-y-5 fade-in">
      <SectionTitle title="Automation" subtitle="Automatic suspension of overdue accounts and reconnection once the balance is cleared. Every action is logged." />

      {err && <Card className="p-4 text-sm text-rose-700 dark:text-rose-300">{err}</Card>}
      {msg && <Card className="p-4 text-sm text-emerald-700 dark:text-emerald-300">{msg}</Card>}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Automation" value={form.enabled ? 'Enabled' : 'Disabled'} sub={`${form.graceDays}-day grace period`} icon={Zap} />
        <StatCard label="Past grace period" value={status.candidates} sub={money(status.outstanding) + ' outstanding'} icon={AlertTriangle} />
        <StatCard label="Suspended subscribers" value={status.suspendedCustomers} sub="service disabled" icon={ShieldOff} />
        <StatCard label="Email notifications" value={status.smtpConfigured ? 'Configured' : 'Not configured'} sub={form.notifyCustomer ? 'customer alerts on' : 'alerts off'} icon={ShieldCheck} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <div className="mb-3 flex items-center gap-2"><Zap size={16} className="text-brand-600" /><h3 className="font-bold">Suspension policy</h3></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Grace period (days)" hint="Days after the due date before suspension">
              <Input type="number" min="0" value={form.graceDays} disabled={!canConfigure}
                onChange={(e) => setForm({ ...form, graceDays: Number(e.target.value) })} />
            </Field>
            <div className="space-y-2 pt-5 text-sm">
              {[
                ['enabled', 'Enable automatic suspension'],
                ['disableRadius', 'Disable RADIUS / PPPoE credentials'],
                ['disableMikrotik', 'Disable MikroTik PPPoE secret'],
                ['notifyCustomer', 'Raise a customer notification'],
              ].map(([key, label]) => (
                <label key={key} className="flex items-center gap-2">
                  <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={Boolean(form[key])} disabled={!canConfigure}
                    onChange={(e) => setForm({ ...form, [key]: e.target.checked })} />
                  {label}
                </label>
              ))}
            </div>
          </div>
          {canConfigure && (
            <div className="mt-4 flex flex-wrap gap-2">
              <button className="btn-primary btn-sm" onClick={save} disabled={busy}>Save settings</button>
            </div>
          )}
          <p className="mt-3 rounded-lg bg-slate-50 p-2 text-[11px] text-slate-500 dark:bg-slate-950">
            Reconnection is automatic: when an invoice is paid and the balance reaches zero, the customer and their RADIUS credentials are re-enabled.
          </p>
        </Card>

        <Card className="p-5">
          <div className="mb-3 flex items-center gap-2"><Play size={16} className="text-brand-600" /><h3 className="font-bold">Run a cycle</h3></div>
          <p className="text-sm text-slate-500">Dry runs report who would be affected without changing anything. Real runs write customer status, subscription state and an audit entry per subscriber.</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button className="btn-ghost btn-sm" onClick={() => trigger(true)} disabled={busy}><RefreshCw size={13} /> Dry run</button>
            {canRun && <button className="btn-primary btn-sm" onClick={() => trigger(false)} disabled={busy}><Play size={13} /> Run now</button>}
          </div>
          {status.lastRun && (
            <p className="mt-3 text-[11px] text-slate-400">
              Last real run {fmtDateTime(status.lastRun.ranAt)} by {status.lastRun.actor} — {status.lastRun.suspended.length} suspended, {status.lastRun.reactivated.length} reconnected.
            </p>
          )}
          {run && (
            <div className="mt-3 space-y-2 rounded-lg border border-slate-100 p-3 text-xs dark:border-slate-800">
              <p className="font-semibold">{run.dryRun ? 'Dry run' : 'Run'} result — {run.suspended.length} suspended · {run.reactivated.length} reconnected · {run.skipped.length} skipped · {run.errors.length} errors</p>
              {run.suspended.map((s) => (
                <p key={s.customerId} className="text-slate-600 dark:text-slate-300">
                  {s.name || s.customerId} — {money(s.outstanding)} overdue{s.daysLate ? `, ${s.daysLate}d late` : ''}{s.radiusUser ? ` (RADIUS ${s.radiusUser})` : ''}
                </p>
              ))}
              {run.errors.map((e, i) => <p key={i} className="text-rose-600 dark:text-rose-300">{e.customerId || 'system'} — {e.stage}: {e.error}</p>)}
              {run.skipped.map((s, i) => <p key={i} className="text-slate-400">{s.customerId || ''} {s.reason}</p>)}
            </div>
          )}
        </Card>
      </div>

      <Card className="p-5">
        <div className="mb-3 flex items-center gap-2"><Clock size={16} className="text-brand-600" /><h3 className="font-bold">Suspension history</h3></div>
        {history.length === 0 ? (
          <p className="py-6 text-center text-sm text-slate-500">No suspension events recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50 dark:bg-slate-900"><tr><th className="th">When</th><th className="th">Action</th><th className="th">Customer</th><th className="th">Reason</th><th className="th">Outstanding</th><th className="th">Actor</th></tr></thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id} className="row">
                    <td className="td text-xs">{fmtDateTime(h.at)}</td>
                    <td className="td"><Badge tone={h.action === 'suspend' ? 'suspended' : 'active'}>{h.action}</Badge></td>
                    <td className="td">{h.customerName || h.customerId}</td>
                    <td className="td text-xs">{h.reason}{h.daysLate ? ` · ${h.daysLate}d late` : ''}</td>
                    <td className="td">{h.outstanding ? money(h.outstanding) : '—'}</td>
                    <td className="td text-xs">{h.actor || 'system'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
