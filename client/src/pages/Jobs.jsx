import React, { useEffect, useState } from 'react';
import { Plus, Wrench, CalendarDays, CheckCircle2, Clock } from 'lucide-react';
import { api, fmtDate, initials } from '../lib/api';
import { Badge, Card, EmptyState, Field, Input, Modal, Pagination, Select, Spinner, StatCard, SectionTitle } from '../components/ui';

const BLANK = { title: '', customerId: '', technicianId: '', type: 'installation', status: 'scheduled', date: new Date().toISOString().slice(0, 10), priority: 'medium', notes: '' };

export default function Jobs() {
  const [data, setData] = useState(null);
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [modal, setModal] = useState(false);
  const [form, setForm] = useState(BLANK);
  const [customers, setCustomers] = useState([]);
  const [techs, setTechs] = useState([]);
  const [err, setErr] = useState('');

  const load = () => {
    const p = new URLSearchParams({ page: String(page), limit: '12' });
    if (status) p.set('status', status);
    api.get(`/jobs?${p}`).then(setData).catch((e) => setErr(e.message));
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [page, status]);
  useEffect(() => {
    api.get('/customers?limit=100').then((r) => setCustomers(r.items)).catch(() => {});
    api.get('/users').then((u) => setTechs(u.filter((x) => x.role === 'technician'))).catch(() => {});
  }, []);

  const create = async () => {
    try { await api.post('/jobs', form); setModal(false); setForm(BLANK); load(); }
    catch (e) { setErr(e.message); }
  };
  const setJobStatus = async (job, s) => { await api.put(`/jobs/${job.id}`, { status: s }); load(); };

  const items = data?.items || [];
  const counts = {
    scheduled: items.filter((j) => j.status === 'scheduled').length,
    in_progress: items.filter((j) => j.status === 'in_progress').length,
    completed: items.filter((j) => j.status === 'completed').length,
  };

  return (
    <div className="space-y-5 fade-in">
      <SectionTitle
        title="Field Operations"
        subtitle="Installations, repairs and maintenance jobs for your technicians."
        action={<button className="btn-primary btn-sm" onClick={() => setModal(true)}><Plus size={14} /> Schedule job</button>}
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Scheduled" value={counts.scheduled} icon={CalendarDays} tone="sky" />
        <StatCard label="In progress" value={counts.in_progress} icon={Clock} tone="amber" />
        <StatCard label="Completed" value={counts.completed} icon={CheckCircle2} tone="emerald" />
      </div>

      <Card className="p-4">
        <Select className="max-w-xs" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
          <option value="">All statuses</option>
          {['scheduled', 'in_progress', 'completed'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
        </Select>
      </Card>

      {err && <Card className="p-4 text-sm text-rose-700">{err}</Card>}

      {!data ? <Spinner /> : items.length === 0 ? <Card><EmptyState title="No jobs scheduled" action={<button className="btn-primary btn-sm" onClick={() => setModal(true)}>Schedule a job</button>} /></Card> : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {items.map((j) => (
            <Card key={j.id} className="p-4">
              <div className="flex items-start justify-between">
                <div className="flex items-start gap-3">
                  <div className="grid h-10 w-10 place-items-center rounded-lg bg-brand-50 text-brand-600"><Wrench size={18} /></div>
                  <div>
                    <p className="font-semibold text-slate-800 leading-tight">{j.title}</p>
                    <p className="text-xs text-slate-500 capitalize">{j.type} · {fmtDate(j.date)}</p>
                  </div>
                </div>
                <Badge tone={j.priority}>{j.priority}</Badge>
              </div>

              <div className="mt-3 space-y-1.5 text-xs text-slate-600">
                <p><span className="text-slate-400">Customer:</span> {j.customer?.name || 'Internal / network'}</p>
                <p className="flex items-center gap-1.5">
                  <span className="text-slate-400">Technician:</span>
                  {j.technician ? (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="grid h-5 w-5 place-items-center rounded-full bg-slate-200 text-[9px] font-bold text-slate-600">{initials(j.technician.name)}</span>
                      {j.technician.name}
                    </span>
                  ) : <span className="text-amber-600">Unassigned</span>}
                </p>
                {j.notes && <p className="text-slate-500 italic">{j.notes}</p>}
              </div>

              <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-3">
                <Badge tone={j.status}>{j.status.replace('_', ' ')}</Badge>
                <div className="flex gap-1">
                  {j.status === 'scheduled' && <button className="btn-ghost btn-sm" onClick={() => setJobStatus(j, 'in_progress')}>Start</button>}
                  {j.status === 'in_progress' && <button className="btn-primary btn-sm" onClick={() => setJobStatus(j, 'completed')}>Complete</button>}
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      {data && <Card><Pagination page={data.page} pages={data.pages} total={data.total} onChange={setPage} /></Card>}

      <Modal open={modal} onClose={() => setModal(false)} title="Schedule field job" width="max-w-xl"
        footer={<><button className="btn-ghost" onClick={() => setModal(false)}>Cancel</button><button className="btn-primary" onClick={create}>Schedule job</button></>}>
        {err && <p className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2"><Field label="Job title"><Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field></div>
          <Field label="Customer">
            <Select value={form.customerId} onChange={(e) => setForm({ ...form, customerId: e.target.value })}>
              <option value="">Internal / network</option>
              {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label="Technician">
            <Select value={form.technicianId} onChange={(e) => setForm({ ...form, technicianId: e.target.value })}>
              <option value="">Unassigned</option>
              {techs.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </Field>
          <Field label="Type">
            <Select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
              {['installation', 'repair', 'maintenance', 'survey'].map((t) => <option key={t}>{t}</option>)}
            </Select>
          </Field>
          <Field label="Priority">
            <Select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
              {['low', 'medium', 'high', 'critical'].map((p) => <option key={p}>{p}</option>)}
            </Select>
          </Field>
          <Field label="Date"><Input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></Field>
          <Field label="Status">
            <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              {['scheduled', 'in_progress', 'completed'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
            </Select>
          </Field>
          <div className="sm:col-span-2"><Field label="Notes"><Input value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></Field></div>
        </div>
      </Modal>
    </div>
  );
}
