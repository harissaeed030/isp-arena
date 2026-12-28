import React, { useEffect, useState } from 'react';
import { Plus, MessageSquare, Send, UserCheck } from 'lucide-react';
import { api, fmtDate, fmtDateTime, initials } from '../lib/api';
import { Badge, Card, EmptyState, Field, Input, Modal, Pagination, SearchBar, Select, Spinner, SectionTitle } from '../components/ui';
import { useAuth } from '../context/AuthContext';

export default function Tickets() {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [staff, setStaff] = useState([]);
  const [customers, setCustomers] = useState([]);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(null);
  const [reply, setReply] = useState('');
  const [newOpen, setNewOpen] = useState(false);
  const [form, setForm] = useState({ customerId: '', subject: '', category: 'General', priority: 'medium', description: '' });
  const [err, setErr] = useState('');

  const load = () => {
    const p = new URLSearchParams({ page: String(page), limit: '12' });
    if (q) p.set('q', q);
    if (status) p.set('status', status);
    if (priority) p.set('priority', priority);
    api.get(`/tickets?${p}`).then(setData).catch((e) => setErr(e.message));
  };

  useEffect(() => { load(); /* eslint-disable-next-line */ }, [page, status, priority]);
  useEffect(() => { const t = setTimeout(load, 300); return () => clearTimeout(t); /* eslint-disable-next-line */ }, [q]);
  useEffect(() => {
    if (['admin', 'manager'].includes(user?.role)) api.get('/users').then(setStaff).catch(() => {});
    api.get('/customers?limit=100').then((r) => setCustomers(r.items)).catch(() => {});
  }, [user]);

  const openTicket = async (t) => {
    const full = await api.get(`/tickets/${t.id}`);
    setOpen(full);
  };

  const sendReply = async () => {
    if (!reply.trim()) return;
    const updated = await api.post(`/tickets/${open.id}/message`, { text: reply });
    setOpen(updated); setReply(''); load();
  };

  const updateTicket = async (patch) => {
    const updated = await api.put(`/tickets/${open.id}`, patch);
    setOpen({ ...open, ...updated }); load();
  };

  const create = async () => {
    try { await api.post('/tickets', form); setNewOpen(false); setForm({ customerId: '', subject: '', category: 'General', priority: 'medium', description: '' }); load(); }
    catch (e) { setErr(e.message); }
  };

  const items = data?.items || [];

  return (
    <div className="space-y-5 fade-in">
      <SectionTitle
        title="Support Tickets"
        subtitle={`${data?.total ?? 0} tickets · ${items.filter((t) => t.status === 'open').length} open on this page`}
        action={<button className="btn-primary btn-sm" onClick={() => setNewOpen(true)}><Plus size={14} /> New ticket</button>}
      />

      <Card className="p-4">
        <div className="grid gap-3 sm:grid-cols-[1fr_160px_160px]">
          <SearchBar value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search subject or ticket ID…" />
          <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All statuses</option>
            {['open', 'in_progress', 'resolved', 'closed'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
          </Select>
          <Select value={priority} onChange={(e) => { setPriority(e.target.value); setPage(1); }}>
            <option value="">All priorities</option>
            {['critical', 'high', 'medium', 'low'].map((p) => <option key={p} value={p}>{p}</option>)}
          </Select>
        </div>
      </Card>

      {err && <Card className="p-4 text-sm text-rose-700">{err}</Card>}

      <Card className="overflow-hidden">
        {!data ? <Spinner /> : items.length === 0 ? <EmptyState title="No tickets found" subtitle="Try a different filter or create a new ticket." /> : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-slate-50"><tr><th className="th">Ticket</th><th className="th">Customer</th><th className="th">Category</th><th className="th">Priority</th><th className="th">Status</th><th className="th">Assignee</th><th className="th">Updated</th></tr></thead>
                <tbody>
                  {items.map((t) => (
                    <tr key={t.id} className="row cursor-pointer" onClick={() => openTicket(t)}>
                      <td className="td">
                        <p className="font-semibold text-slate-800">{t.subject}</p>
                        <p className="text-xs text-slate-400 font-mono">{t.id}</p>
                      </td>
                      <td className="td">{t.customer?.name || '—'}</td>
                      <td className="td text-xs">{t.category}</td>
                      <td className="td"><Badge tone={t.priority}>{t.priority}</Badge></td>
                      <td className="td"><Badge tone={t.status}>{t.status}</Badge></td>
                      <td className="td text-xs">{t.assigneeUser?.name || <span className="text-slate-400">Unassigned</span>}</td>
                      <td className="td text-xs text-slate-500">{fmtDate(t.updatedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={data.page} pages={data.pages} total={data.total} onChange={setPage} />
          </>
        )}
      </Card>

      {/* Ticket detail modal */}
      <Modal open={!!open} onClose={() => setOpen(null)} title={open?.subject || ''} width="max-w-2xl"
        footer={<><button className="btn-ghost" onClick={() => setOpen(null)}>Close</button></>}>
        {open && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={open.status}>{open.status}</Badge>
              <Badge tone={open.priority}>{open.priority}</Badge>
              <Badge tone="open">{open.category}</Badge>
              <span className="text-xs text-slate-500">· {open.customer?.name} · opened {fmtDate(open.createdAt)}</span>
            </div>

            <div className="flex flex-wrap gap-2">
              <Select className="w-auto" value={open.status} onChange={(e) => updateTicket({ status: e.target.value })}>
                {['open', 'in_progress', 'resolved', 'closed'].map((s) => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
              </Select>
              <Select className="w-auto" value={open.priority} onChange={(e) => updateTicket({ priority: e.target.value })}>
                {['low', 'medium', 'high', 'critical'].map((p) => <option key={p} value={p}>{p}</option>)}
              </Select>
              {staff.length > 0 && (
                <Select className="w-auto" value={open.assignee || ''} onChange={(e) => updateTicket({ assignee: e.target.value || null })}>
                  <option value="">Unassigned</option>
                  {staff.filter((s) => ['support', 'technician', 'manager'].includes(s.role)).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
              )}
            </div>

            <div className="max-h-64 space-y-3 overflow-y-auto rounded-lg bg-slate-50 p-3">
              {open.description && <p className="text-sm text-slate-600 italic">{open.description}</p>}
              {(open.messages || []).map((m, i) => (
                <div key={i} className={`flex gap-2 ${m.from === 'customer' ? '' : 'flex-row-reverse'}`}>
                  <div className={`grid h-8 w-8 shrink-0 place-items-center rounded-full text-[11px] font-bold ${m.from === 'customer' ? 'bg-slate-200 text-slate-600' : 'bg-brand-600 text-white'}`}>
                    {m.from === 'customer' ? initials(open.customer?.name) : 'ST'}
                  </div>
                  <div className={`max-w-[78%] rounded-lg px-3 py-2 text-sm ${m.from === 'customer' ? 'bg-white border border-slate-200' : 'bg-brand-50 text-brand-900'}`}>
                    <p>{m.text}</p>
                    <p className="mt-1 text-[10px] text-slate-400">{fmtDateTime(m.date)}</p>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex gap-2">
              <Input value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Type a reply…" onKeyDown={(e) => e.key === 'Enter' && sendReply()} />
              <button className="btn-primary" onClick={sendReply}><Send size={15} /></button>
            </div>
          </div>
        )}
      </Modal>

      {/* New ticket */}
      <Modal open={newOpen} onClose={() => setNewOpen(false)} title="New support ticket"
        footer={<><button className="btn-ghost" onClick={() => setNewOpen(false)}>Cancel</button><button className="btn-primary" onClick={create}>Create ticket</button></>}>
        {err && <p className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
        <div className="space-y-3">
          <Field label="Customer">
            <Select value={form.customerId} onChange={(e) => setForm({ ...form, customerId: e.target.value })}>
              <option value="">Select customer…</option>
              {customers.map((c) => <option key={c.id} value={c.id}>{c.name} — {c.city}</option>)}
            </Select>
          </Field>
          <Field label="Subject"><Input value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Category">
              <Select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                {['General', 'Speed', 'Outage', 'Billing', 'Hardware', 'Sales', 'Network'].map((c) => <option key={c}>{c}</option>)}
              </Select>
            </Field>
            <Field label="Priority">
              <Select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
                {['low', 'medium', 'high', 'critical'].map((p) => <option key={p}>{p}</option>)}
              </Select>
            </Field>
          </div>
          <Field label="Description">
            <textarea className="input min-h-[84px]" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}
