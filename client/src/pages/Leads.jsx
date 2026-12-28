import React, { useEffect, useState } from 'react';
import { Plus, Phone, Mail, MapPin, ArrowRight, UserCheck, Trash2 } from 'lucide-react';
import { api, money, fmtDate } from '../lib/api';
import { Badge, Card, Field, Input, Modal, SearchBar, Select, Spinner, SectionTitle } from '../components/ui';

const STAGES = [
  { key: 'new', label: 'New', tone: 'bg-slate-100 text-slate-700 border-slate-200' },
  { key: 'contacted', label: 'Contacted', tone: 'bg-sky-50 text-sky-700 border-sky-200' },
  { key: 'survey', label: 'Survey', tone: 'bg-violet-50 text-violet-700 border-violet-200' },
  { key: 'proposal', label: 'Proposal', tone: 'bg-amber-50 text-amber-700 border-amber-200' },
  { key: 'won', label: 'Won', tone: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  { key: 'lost', label: 'Lost', tone: 'bg-rose-50 text-rose-700 border-rose-200' },
];
const SOURCES = ['Website', 'Facebook', 'Referral', 'Walk-in', 'Call Center', 'Field Canvass'];
const BLANK = { name: '', phone: '', email: '', city: 'Karachi', area: '', source: 'Website', stage: 'new', planId: '', notes: '' };

export default function Leads() {
  const [board, setBoard] = useState(null);
  const [plans, setPlans] = useState([]);
  const [q, setQ] = useState('');
  const [modal, setModal] = useState(false);
  const [form, setForm] = useState(BLANK);
  const [err, setErr] = useState('');

  const load = () => api.get('/leads?limit=100').then((r) => {
    const grouped = {};
    STAGES.forEach((s) => (grouped[s.key] = []));
    r.items.forEach((l) => (grouped[l.stage] || grouped.new).push(l));
    setBoard({ grouped, total: r.total, items: r.items });
  }).catch((e) => setErr(e.message));

  useEffect(() => { load(); api.get('/plans').then(setPlans).catch(() => {}); }, []);

  const move = async (lead, stage) => { await api.put(`/leads/${lead.id}`, { stage }); load(); };
  const convert = async (lead) => {
    if (!confirm(`Convert "${lead.name}" into a customer?`)) return;
    try { await api.post(`/leads/${lead.id}/convert`); load(); } catch (e) { setErr(e.message); }
  };
  const remove = async (lead) => {
    if (!confirm(`Delete lead "${lead.name}"?`)) return;
    await api.del(`/leads/${lead.id}`); load();
  };
  const create = async () => {
    try { await api.post('/leads', form); setModal(false); setForm(BLANK); load(); }
    catch (e) { setErr(e.message); }
  };

  if (!board) return <Spinner />;

  const filtered = q
    ? board.items.filter((l) => l.name.toLowerCase().includes(q.toLowerCase()) || l.phone.includes(q))
    : null;

  const pipelineValue = board.items.filter((l) => !['won', 'lost'].includes(l.stage)).reduce((s, l) => s + (l.value || 0), 0);
  const won = board.items.filter((l) => l.stage === 'won');

  return (
    <div className="space-y-5 fade-in">
      <SectionTitle
        title="Sales Pipeline"
        subtitle={`${board.total} leads · ${money(pipelineValue)} open pipeline · ${won.length} won`}
        action={<button className="btn-primary btn-sm" onClick={() => { setForm({ ...BLANK, planId: plans[0]?.id || '' }); setModal(true); }}><Plus size={14} /> New lead</button>}
      />

      <Card className="p-4"><SearchBar value={q} onChange={setQ} placeholder="Search leads by name or phone…" /></Card>
      {err && <Card className="p-4 text-sm text-rose-700">{err}</Card>}

      {filtered ? (
        <Card className="divide-y divide-slate-100">
          {filtered.length === 0 && <p className="p-6 text-center text-sm text-slate-500">No matching leads</p>}
          {filtered.map((l) => (
            <LeadRow key={l.id} lead={l} onMove={move} onConvert={convert} onDelete={remove} />
          ))}
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-3 xl:grid-cols-6">
          {STAGES.map((s) => {
            const items = board.grouped[s.key] || [];
            const value = items.reduce((sum, l) => sum + (l.value || 0), 0);
            return (
              <div key={s.key} className="flex flex-col gap-2">
                <div className={`rounded-lg border px-3 py-2 ${s.tone}`}>
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-bold">{s.label}</span>
                    <span className="text-xs font-semibold">{items.length}</span>
                  </div>
                  <p className="text-[11px] opacity-80">{money(value)}</p>
                </div>
                <div className="space-y-2">
                  {items.map((l) => (
                    <Card key={l.id} className="p-3">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-sm font-semibold text-slate-800 leading-tight">{l.name}</p>
                        <button onClick={() => remove(l)} className="text-slate-300 hover:text-rose-500"><Trash2 size={13} /></button>
                      </div>
                      <p className="mt-1 text-[11px] text-slate-500">{l.city}{l.area ? ` · ${l.area}` : ''}</p>
                      <p className="text-[11px] text-slate-500">{l.plan?.name || '—'} · {money(l.value)}</p>
                      <p className="mt-1 text-[10px] text-slate-400">{l.source} · {fmtDate(l.updatedAt)}</p>
                      <div className="mt-2 flex items-center gap-1">
                        {s.key === 'won' ? (
                          <Badge tone="active">converted</Badge>
                        ) : (
                          <>
                            <select
                              className="w-full rounded-md border border-slate-200 bg-white px-1.5 py-1 text-[11px] outline-none focus:border-brand-400"
                              value={l.stage}
                              onChange={(e) => move(l, e.target.value)}
                            >
                              {STAGES.map((st) => <option key={st.key} value={st.key}>{st.label}</option>)}
                            </select>
                            <button onClick={() => convert(l)} title="Convert to customer" className="shrink-0 rounded-md bg-brand-50 p-1.5 text-brand-600 hover:bg-brand-100"><UserCheck size={13} /></button>
                          </>
                        )}
                      </div>
                    </Card>
                  ))}
                  {items.length === 0 && <p className="rounded-lg border border-dashed border-slate-200 py-6 text-center text-[11px] text-slate-400">Empty</p>}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <Modal open={modal} onClose={() => setModal(false)} title="New lead" width="max-w-xl"
        footer={<><button className="btn-ghost" onClick={() => setModal(false)}>Cancel</button><button className="btn-primary" onClick={create}>Create lead</button></>}>
        {err && <p className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Full name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Phone"><Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
          <Field label="Email"><Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="City"><Input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></Field>
          <Field label="Area"><Input value={form.area} onChange={(e) => setForm({ ...form, area: e.target.value })} /></Field>
          <Field label="Source">
            <Select value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })}>
              {SOURCES.map((s) => <option key={s}>{s}</option>)}
            </Select>
          </Field>
          <Field label="Interested plan">
            <Select value={form.planId} onChange={(e) => { const p = plans.find((x) => x.id === e.target.value); setForm({ ...form, planId: e.target.value, value: p?.price || 0 }); }}>
              {plans.map((p) => <option key={p.id} value={p.id}>{p.name} — {money(p.price)}</option>)}
            </Select>
          </Field>
          <Field label="Notes"><Input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field>
        </div>
      </Modal>
    </div>
  );
}

function LeadRow({ lead, onMove, onConvert, onDelete }) {
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-3">
      <div className="min-w-[160px] flex-1">
        <p className="font-semibold text-slate-800">{lead.name}</p>
        <p className="text-xs text-slate-500 inline-flex items-center gap-1"><Phone size={11} /> {lead.phone}</p>
      </div>
      <p className="text-xs text-slate-500 inline-flex items-center gap-1"><MapPin size={11} /> {lead.city}</p>
      <p className="text-xs text-slate-500 inline-flex items-center gap-1"><Mail size={11} /> {lead.email || '—'}</p>
      <p className="text-sm font-semibold text-brand-700">{money(lead.value)}</p>
      <Badge tone={lead.stage === 'won' ? 'active' : lead.stage === 'lost' ? 'overdue' : 'open'}>{lead.stage}</Badge>
      <div className="flex gap-1">
        <Select className="w-auto py-1 text-xs" value={lead.stage} onChange={(e) => onMove(lead, e.target.value)}>
          {STAGES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
        </Select>
        <button onClick={() => onConvert(lead)} className="btn-primary btn-sm"><ArrowRight size={13} /> Convert</button>
        <button onClick={() => onDelete(lead)} className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50"><Trash2 size={14} /></button>
      </div>
    </div>
  );
}
