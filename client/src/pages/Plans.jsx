import React, { useEffect, useState } from 'react';
import { Plus, Pencil, Trash2, Check, Wifi, Users } from 'lucide-react';
import { api, money } from '../lib/api';
import { Badge, Card, Field, Input, Modal, Select, Spinner, SectionTitle } from '../components/ui';

const BLANK = { name: '', speed: 20, upload: 10, price: 2000, dataCap: 250, type: 'home', features: '' };

export default function Plans() {
  const [plans, setPlans] = useState(null);
  const [modal, setModal] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(BLANK);
  const [err, setErr] = useState('');
  const [filter, setFilter] = useState('');

  const load = () => api.get('/plans').then(setPlans).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);

  const openNew = () => { setEditing(null); setForm(BLANK); setErr(''); setModal(true); };
  const openEdit = (p) => {
    setEditing(p);
    setForm({ name: p.name, speed: p.speed, upload: p.upload, price: p.price, dataCap: p.dataCap, type: p.type, features: (p.features || []).join('\n') });
    setErr(''); setModal(true);
  };

  const save = async () => {
    const payload = { ...form, features: String(form.features).split('\n').map((s) => s.trim()).filter(Boolean) };
    try {
      if (editing) await api.put(`/plans/${editing.id}`, payload);
      else await api.post('/plans', payload);
      setModal(false); load();
    } catch (e) { setErr(e.message); }
  };

  const remove = async (plan) => {
    if (plan.subscribers > 0) return alert(`Cannot delete: ${plan.subscribers} active subscribers are on this plan.`);
    if (!confirm(`Delete plan "${plan.name}"?`)) return;
    await api.del(`/plans/${plan.id}`); load();
  };

  if (!plans) return <Spinner />;
  const shown = plans.filter((p) => !filter || p.type === filter);
  const mrr = plans.reduce((s, p) => s + p.subscribers * p.price, 0);

  return (
    <div className="space-y-5 fade-in">
      <SectionTitle
        title="Service Plans"
        subtitle={`${plans.length} plans · ${money(mrr)} MRR from active subscribers`}
        action={<button className="btn-primary btn-sm" onClick={openNew}><Plus size={14} /> New plan</button>}
      />
      <div className="flex flex-wrap gap-2">
        {['', 'home', 'fiber', 'business'].map((t) => (
          <button key={t || 'all'} onClick={() => setFilter(t)}
            className={`rounded-full px-3 py-1.5 text-xs font-semibold capitalize ${filter === t ? 'bg-brand-600 text-white' : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'}`}>
            {t || 'All plans'}
          </button>
        ))}
      </div>

      {err && <Card className="p-4 text-sm text-rose-700">{err}</Card>}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {shown.map((p) => (
          <Card key={p.id} className="flex flex-col p-5">
            <div className="flex items-start justify-between">
              <div>
                <div className="flex items-center gap-2">
                  <div className={`grid h-9 w-9 place-items-center rounded-lg ${p.type === 'fiber' ? 'bg-violet-50 text-violet-600' : p.type === 'business' ? 'bg-sky-50 text-sky-600' : 'bg-brand-50 text-brand-600'}`}><Wifi size={18} /></div>
                  <Badge tone={p.type === 'business' ? 'support' : p.type === 'fiber' ? 'admin' : 'open'}>{p.type}</Badge>
                </div>
                <h3 className="mt-3 font-bold text-slate-900">{p.name}</h3>
                <p className="text-2xl font-extrabold text-slate-900 mt-1">{money(p.price)}<span className="text-sm font-medium text-slate-400">/mo</span></p>
              </div>
              <div className="flex gap-1">
                <button onClick={() => openEdit(p)} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"><Pencil size={15} /></button>
                <button onClick={() => remove(p)} className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"><Trash2 size={15} /></button>
              </div>
            </div>

            <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
              <div className="rounded-lg bg-slate-50 px-3 py-2"><p className="text-[11px] uppercase text-slate-500">Download</p><p className="font-bold">{p.speed} Mbps</p></div>
              <div className="rounded-lg bg-slate-50 px-3 py-2"><p className="text-[11px] uppercase text-slate-500">Upload</p><p className="font-bold">{p.upload} Mbps</p></div>
            </div>

            <ul className="mt-3 flex-1 space-y-1.5">
              {(p.features || []).map((f) => (
                <li key={f} className="flex items-start gap-2 text-xs text-slate-600"><Check size={13} className="mt-0.5 shrink-0 text-emerald-500" /> {f}</li>
              ))}
            </ul>

            <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-sm">
              <span className="inline-flex items-center gap-1.5 text-slate-500"><Users size={14} /> {p.subscribers} subscribers</span>
              <span className="font-semibold text-brand-600">{money(p.subscribers * p.price)}</span>
            </div>
          </Card>
        ))}
      </div>

      <Modal open={modal} onClose={() => setModal(false)} title={editing ? 'Edit plan' : 'New plan'} width="max-w-xl"
        footer={<><button className="btn-ghost" onClick={() => setModal(false)}>Cancel</button><button className="btn-primary" onClick={save}>{editing ? 'Save changes' : 'Create plan'}</button></>}>
        {err && <p className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2"><Field label="Plan name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field></div>
          <Field label="Download (Mbps)"><Input type="number" value={form.speed} onChange={(e) => setForm({ ...form, speed: e.target.value })} /></Field>
          <Field label="Upload (Mbps)"><Input type="number" value={form.upload} onChange={(e) => setForm({ ...form, upload: e.target.value })} /></Field>
          <Field label="Price (PKR)"><Input type="number" value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })} /></Field>
          <Field label="Data cap (GB, -1 = unlimited)"><Input type="number" value={form.dataCap} onChange={(e) => setForm({ ...form, dataCap: e.target.value })} /></Field>
          <Field label="Type">
            <Select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
              {['home', 'fiber', 'business'].map((t) => <option key={t}>{t}</option>)}
            </Select>
          </Field>
          <div className="sm:col-span-2">
            <Field label="Features (one per line)">
              <textarea className="input min-h-[100px]" value={form.features} onChange={(e) => setForm({ ...form, features: e.target.value })} />
            </Field>
          </div>
        </div>
      </Modal>
    </div>
  );
}
