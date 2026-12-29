import React, { useEffect, useState } from 'react';
import { Save, Building2, CreditCard, ShieldAlert } from 'lucide-react';
import { api } from '../lib/api';
import { Card, Field, Input, Select, Spinner, SectionTitle } from '../components/ui';

export default function Settings() {
  const [s, setS] = useState(null);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => { api.get('/settings').then(setS).catch((e) => setErr(e.message)); }, []);

  const save = async () => {
    try { await api.put('/settings', s); setSaved(true); setTimeout(() => setSaved(false), 2500); }
    catch (e) { setErr(e.message); }
  };
  const updateTaxRate = (value) => {
    // Keep the legacy field and the canonical billing setting in sync.
    setS({ ...s, taxRate: value, billing: { ...(s.billing || {}), taxPercent: value } });
  };

  if (!s) return <Spinner />;

  return (
    <div className="space-y-5 fade-in">
      <SectionTitle
        title="Settings"
        subtitle="Company profile, billing configuration and platform controls."
        action={<button className="btn-primary btn-sm" onClick={save}><Save size={14} /> {saved ? 'Saved!' : 'Save changes'}</button>}
      />
      {err && <Card className="p-4 text-sm text-rose-700">{err}</Card>}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <div className="flex items-center gap-2 mb-3"><Building2 size={16} className="text-brand-600" /><h3 className="font-bold">Company profile</h3></div>
          <div className="space-y-3">
            <Field label="Company name"><Input value={s.companyName} onChange={(e) => setS({ ...s, companyName: e.target.value })} /></Field>
            <Field label="Tagline"><Input value={s.tagline} onChange={(e) => setS({ ...s, tagline: e.target.value })} /></Field>
            <Field label="Support email"><Input value={s.supportEmail} onChange={(e) => setS({ ...s, supportEmail: e.target.value })} /></Field>
            <Field label="Support phone"><Input value={s.supportPhone} onChange={(e) => setS({ ...s, supportPhone: e.target.value })} /></Field>
            <Field label="Address"><Input value={s.address} onChange={(e) => setS({ ...s, address: e.target.value })} /></Field>
          </div>
        </Card>

        <div className="space-y-4">
          <Card className="p-5">
            <div className="flex items-center gap-2 mb-3"><CreditCard size={16} className="text-brand-600" /><h3 className="font-bold">Billing configuration</h3></div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Currency">
                <Select value={s.currency} onChange={(e) => setS({ ...s, currency: e.target.value })}>
                  {['PKR', 'USD', 'AED', 'INR', 'SAR'].map((c) => <option key={c}>{c}</option>)}
                </Select>
              </Field>
              <Field label="Tax rate (%)"><Input type="number" value={s.billing?.taxPercent ?? s.taxRate ?? 0} onChange={(e) => updateTaxRate(Number(e.target.value))} /></Field>
              <Field label="Invoice day"><Input type="number" min="1" max="28" value={s.billingDay} onChange={(e) => setS({ ...s, billingDay: Number(e.target.value) })} /></Field>
            </div>
          </Card>

          <Card className="p-5">
            <div className="flex items-center gap-2 mb-3"><ShieldAlert size={16} className="text-amber-500" /><h3 className="font-bold">Platform controls</h3></div>
            <label className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2.5">
              <div>
                <p className="text-sm font-semibold text-slate-800">Maintenance mode</p>
                <p className="text-xs text-slate-500">Temporarily disable customer portal access.</p>
              </div>
              <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={!!s.maintenanceMode} onChange={(e) => setS({ ...s, maintenanceMode: e.target.checked })} />
            </label>
          </Card>
        </div>
      </div>
    </div>
  );
}
