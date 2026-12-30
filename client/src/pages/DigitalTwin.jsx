import React, { useEffect, useState } from 'react';
import { Boxes, Users, Radio, PlayCircle, Timer, AlertTriangle, Info } from 'lucide-react';
import { api, money, num, fmtDateTime } from '../lib/api';
import { Badge, Card, SectionTitle, Spinner, EmptyState, StatCard, Select, Field } from '../components/ui';
import { useAuth } from '../context/AuthContext';

const ROLE_CAN_SIMULATE = ['admin', 'manager', 'super_admin'];

/** Every block on this page reads derived records, never equipment. */
function ProvenanceBanner({ provenance }) {
  if (!provenance) return null;
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 p-4" role="status">
      <div className="flex items-start gap-2">
        <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-600" />
        <div className="min-w-0 space-y-2">
          <p className="text-sm font-bold text-amber-900">
            Simulated digital twin — no live device telemetry
          </p>
          <p className="text-xs text-amber-800">{provenance.note}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-900">From your records</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-amber-800">
                {(provenance.recorded || []).map((r) => <li key={r}>{r}</li>)}
              </ul>
            </div>
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-900">Not measured (simulated)</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-amber-800">
                {(provenance.notRecorded || []).map((r) => <li key={r}>{r}</li>)}
              </ul>
            </div>
          </div>
          <p className="text-[11px] font-semibold text-amber-900">
            Commands executed: {provenance.executesCommands ? 'yes' : 'none'} · data mode: {provenance.dataMode}
          </p>
        </div>
      </div>
    </div>
  );
}

function ListBlock({ title, items, tone = 'text-slate-600' }) {
  if (!items || items.length === 0) return null;
  return (
    <div>
      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{title}</p>
      <ul className={`mt-1 list-disc space-y-0.5 pl-4 text-xs ${tone}`}>
        {items.map((i) => <li key={i}>{i}</li>)}
      </ul>
    </div>
  );
}

export default function DigitalTwin() {
  const { user } = useAuth();
  const canSimulate = ROLE_CAN_SIMULATE.includes(user?.role);
  const [state, setState] = useState(null);
  const [err, setErr] = useState('');
  const [oltId, setOltId] = useState('');
  const [simulation, setSimulation] = useState(null);
  const [estimate, setEstimate] = useState(null);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    api.get('/twin/state')
      .then((s) => {
        setState(s);
        setOltId((prev) => prev || s.olts?.[0]?.id || '');
      })
      .catch((e) => setErr(e.message));
  }, []);

  const simulate = async () => {
    setBusy('simulate'); setNotice(''); setEstimate(null);
    try {
      const out = await api.post('/twin/simulate', { type: 'olt_failure', id: oltId });
      setSimulation(out);
    } catch (e) {
      setSimulation(null);
      setNotice(e.message);
    } finally {
      setBusy('');
    }
  };

  const estimateRecovery = async () => {
    setBusy('estimate'); setNotice('');
    try {
      const out = await api.post('/twin/recovery/estimate', { type: 'olt_failure', id: oltId });
      setEstimate(out);
    } catch (e) {
      setEstimate(null);
      setNotice(e.message);
    } finally {
      setBusy('');
    }
  };

  if (err) return <EmptyState title="Digital twin unavailable" subtitle={err} />;
  if (!state) return <Spinner label="Loading twin snapshot…" />;

  const coverage = state.coverage || {};
  const provenance = state.provenance;
  const selectedOlt = (state.olts || []).find((o) => o.id === oltId);

  return (
    <div className="space-y-5">
      <SectionTitle
        title="Digital Twin"
        subtitle="A read-only model of your recorded network. Nothing here polls or configures equipment."
      />

      <ProvenanceBanner provenance={provenance} />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="OLTs" value={num((state.olts || []).length)} sub={`${num((state.olts || []).filter((o) => o.live).length)} marked live`} icon={Radio} tone="brand" />
        <StatCard label="ONUs" value={num((state.onus || []).length)} sub={`${num(coverage.onusWithoutOlt || 0)} without an OLT`} icon={Boxes} tone="sky" />
        <StatCard label="Mapped subscribers" value={num((state.customers || []).length)} sub={`MRR ${money((state.customers || []).reduce((s, c) => s + Number(c.mrr || 0), 0))}`} icon={Users} tone="violet" />
        <StatCard label="Unmapped subscribers" value={num(coverage.customersWithoutOnu || 0)} sub="No ONU record — invisible to simulations" icon={AlertTriangle} tone="amber" />
      </div>

      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Optical line terminals</h3>
            <p className="text-xs text-slate-500">
              The <em>live</em> flag is an operator-set record, not a poll result. Snapshot {fmtDateTime(state.generatedAt)}.
            </p>
          </div>
          <Badge tone="medium">simulated</Badge>
        </div>
        {(state.olts || []).length === 0 ? (
          <EmptyState title="No OLTs recorded" subtitle="Add an OLT record to model its ONUs here." />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="py-2 pr-3">Name</th>
                  <th className="py-2 pr-3">Vendor</th>
                  <th className="py-2 pr-3">Host</th>
                  <th className="py-2 pr-3">PON ports</th>
                  <th className="py-2 pr-3">ONUs</th>
                  <th className="py-2">Record flag</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(state.olts || []).map((o) => (
                  <tr key={o.id} className="text-slate-700">
                    <td className="py-2 pr-3 font-semibold text-slate-900">{o.name}</td>
                    <td className="py-2 pr-3">{o.vendor || '—'}</td>
                    <td className="py-2 pr-3">{o.host || '—'}</td>
                    <td className="py-2 pr-3">{num(o.ponPorts || 0)}</td>
                    <td className="py-2 pr-3">{num((state.onus || []).filter((x) => x.oltId === o.id).length)}</td>
                    <td className="py-2">
                      {o.live ? <Badge tone="low">marked live</Badge> : <Badge tone="low">not polled</Badge>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card className="p-4 space-y-3">
        <h3 className="text-sm font-bold text-slate-900">Simulate an OLT failure</h3>
        <p className="text-xs text-slate-500">
          Answers “who loses service and what revenue is at stake?” from recorded ONU→customer links.
          It does not take the device down, notify anyone, or open tickets.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="OLT">
            <Select value={oltId} onChange={(e) => { setOltId(e.target.value); setSimulation(null); setEstimate(null); }} aria-label="OLT to simulate">
              {(state.olts || []).length === 0 && <option value="">No OLTs recorded</option>}
              {(state.olts || []).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </Select>
          </Field>
          <button
            type="button"
            className="btn-primary"
            onClick={simulate}
            disabled={!canSimulate || !oltId || busy !== ''}
            title={canSimulate ? '' : 'Requires admin or manager'}
          >
            <PlayCircle size={16} /> {busy === 'simulate' ? 'Simulating…' : 'Simulate failure'}
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={estimateRecovery}
            disabled={!oltId || busy !== ''}
          >
            <Timer size={16} /> {busy === 'estimate' ? 'Estimating…' : 'Estimate recovery'}
          </button>
        </div>
        {!canSimulate && (
          <p className="text-xs text-slate-500">Your role can read the twin and estimate recovery, but not run failure simulations.</p>
        )}
        {notice && <p className="text-xs font-semibold text-rose-600" role="alert">{notice}</p>}

        {simulation && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="medium">simulation</Badge>
              <p className="text-sm font-semibold text-slate-900">{simulation.olt?.name} fails — {num(simulation.impacted?.onus || 0)} ONU(s) affected</p>
            </div>
            <p className="text-xs text-slate-600">
              {num(simulation.impacted?.customers?.length || 0)} subscriber(s) lose service ·{' '}
              <strong>{money(simulation.revenueAtRisk || 0)}</strong> monthly recurring revenue at risk
            </p>
            {selectedOlt && <p className="text-xs text-slate-500">Target: {selectedOlt.name}{selectedOlt.host ? ` (${selectedOlt.host})` : ''}</p>}
            <ListBlock title="Assumptions" items={simulation.assumptions} />
            <ListBlock title="Limitations" items={simulation.limitations} tone="text-amber-700" />
          </div>
        )}

        {estimate && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="medium">estimate</Badge>
              <p className="text-sm font-semibold text-slate-900">
                Restoration ≈ {fmtDateTime(estimate.timing?.estimatedRestorationAt)}
              </p>
              <Badge tone="low">{`confidence ${estimate.confidence?.level}`}</Badge>
            </div>
            {estimate.mapped === false ? (
              <p className="text-xs text-slate-600">{estimate.reason}</p>
            ) : (
              <>
                <p className="text-xs text-slate-600">
                  {num(estimate.timing?.estimatedRepairMinutes || 0)} minutes · {num(estimate.batches?.length || 0)} restore batch(es) ·{' '}
                  crew {num(estimate.technicians?.crewApplied || 0)} of {num(estimate.technicians?.requestedCrew || 0)} requested
                  {estimate.technicians?.staffed ? '' : ' (no technician records)'}
                </p>
                <p className="text-xs text-slate-600">
                  Revenue exposure ≈ <strong>{money(estimate.revenue?.estimatedRevenueExposure || 0)}</strong> over the estimated downtime
                </p>
                <ListBlock title="Why this confidence" items={estimate.confidence?.reasons} />
                <ListBlock title="Assumptions" items={estimate.assumptions} />
                <ListBlock title="Limitations" items={estimate.limitations} tone="text-amber-700" />
              </>
            )}
          </div>
        )}

        <div className="flex items-start gap-2 rounded-lg bg-slate-50 p-2 text-xs text-slate-500">
          <Info size={14} className="mt-0.5 shrink-0" />
          <p>
            Twin coverage: node-level subscriber dependencies are{' '}
            {coverage.nodeDependencyData ? 'recorded' : 'not recorded'}, so node failures report “mapped: false”
            instead of inventing impact. {coverage.note}
          </p>
        </div>
      </Card>
    </div>
  );
}
