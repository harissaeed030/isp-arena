import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, Download, Trash2, Eye, CheckSquare, Square, Ban, CheckCircle2, ReceiptText } from 'lucide-react';
import { api, money, fmtDate, initials } from '../lib/api';
import { Badge, Card, EmptyState, Field, Input, Modal, Pagination, SearchBar, Select, Spinner, SectionTitle } from '../components/ui';
import { useAuth } from '../context/AuthContext';

const BLANK = { name: '', email: '', phone: '', cnic: '', city: 'Karachi', area: '', address: '', planId: '', status: 'pending', notes: '' };

export default function Customers() {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [plans, setPlans] = useState([]);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [modal, setModal] = useState(false);
  const [form, setForm] = useState(BLANK);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [selected, setSelected] = useState([]);

  const load = () => {
    const params = new URLSearchParams({ page: String(page), limit: '12' });
    if (q) params.set('q', q);
    if (status) params.set('status', status);
    api.get(`/customers?${params}`).then(setData).catch((e) => setErr(e.message));
  };

  useEffect(() => { load(); /* eslint-disable-next-line */ }, [page, status]);
  useEffect(() => {
    const t = setTimeout(load, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line
  }, [q]);
  useEffect(() => { api.get('/plans').then(setPlans).catch(() => {}); }, []);

  const openNew = () => { setForm({ ...BLANK, planId: plans[0]?.id || '' }); setErr(''); setModal(true); };

  const save = async () => {
    setSaving(true); setErr('');
    try {
      await api.post('/customers', form);
      setModal(false); load();
    } catch (e) { setErr(e.message); } finally { setSaving(false); }
  };

  const remove = async (id) => {
    if (!confirm('Delete this customer? This cannot be undone.')) return;
    await api.del(`/customers/${id}`);
    load();
  };

  const exportCsv = () => {
    const rows = data?.items || [];
    const header = ['ID', 'Name', 'Email', 'Phone', 'City', 'Status', 'Plan', 'Joined'];
    const csv = [header.join(','), ...rows.map((c) => [c.id, c.name, c.email, c.phone, c.city, c.status, c.plan?.name || '', c.joinDate].map((v) => `"${v}"`).join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'customers.csv'; a.click();
  };

  const canEdit = ['admin', 'manager', 'support'].includes(user?.role);
  const canBulk = ['admin', 'manager'].includes(user?.role);

  const toggleSelect = (id) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const toggleAll = () => setSelected((s) => (s.length === (data?.items?.length || 0) ? [] : (data?.items || []).map((c) => c.id)));
  const runBulk = async (action) => {
    if (!selected.length) return;
    if (action === 'delete' && !confirm(`Delete ${selected.length} customer(s)? This cannot be undone.`)) return;
    try {
      const r = await api.post('/customers/bulk', { ids: selected, action });
      setSelected([]); load();
      if (action === 'invoice') alert(`Invoices created for ${r.affected} customer(s).`);
    } catch (e) { setErr(e.message); }
  };
  const stats = useMemo(() => {
    const items = data?.items || [];
    return { active: items.filter((c) => c.status === 'active').length, suspended: items.filter((c) => c.status === 'suspended').length };
  }, [data]);

  return (
    <div className="space-y-5 fade-in">
      <SectionTitle
        title="Customers"
        subtitle={`${data?.total ?? 0} subscribers · ${stats.active} active on this page`}
        action={
          <div className="flex gap-2">
            <button className="btn-ghost btn-sm" onClick={exportCsv}><Download size={14} /> Export CSV</button>
            {canEdit && <button className="btn-primary btn-sm" onClick={openNew}><Plus size={14} /> New customer</button>}
          </div>
        }
      />

      <Card className="p-4">
        <div className="grid gap-3 sm:grid-cols-[1fr_180px]">
          <SearchBar value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search by name, email, phone or ID…" />
          <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
            <option value="pending">Pending</option>
            <option value="churned">Churned</option>
          </Select>
        </div>
      </Card>

      {err && <Card className="p-4 text-sm text-rose-700">{err}</Card>}

      {canBulk && selected.length > 0 && (
        <Card className="flex flex-wrap items-center gap-2 border-brand-200 bg-brand-50/60 p-3">
          <span className="text-sm font-semibold text-brand-800">{selected.length} selected</span>
          <div className="ml-auto flex flex-wrap gap-2">
            <button className="btn-ghost btn-sm" onClick={() => runBulk('activate')}><CheckCircle2 size={14} /> Activate</button>
            <button className="btn-ghost btn-sm" onClick={() => runBulk('suspend')}><Ban size={14} /> Suspend</button>
            <button className="btn-ghost btn-sm" onClick={() => runBulk('invoice')}><ReceiptText size={14} /> Invoice</button>
            <button className="btn-danger btn-sm" onClick={() => runBulk('delete')}><Trash2 size={14} /> Delete</button>
            <button className="btn-ghost btn-sm" onClick={() => setSelected([])}>Clear</button>
          </div>
        </Card>
      )}

      <Card className="overflow-hidden">
        {!data ? <Spinner /> : data.items.length === 0 ? (
          <EmptyState title="No customers found" subtitle="Adjust your search or add your first customer." action={canEdit && <button className="btn-primary btn-sm" onClick={openNew}><Plus size={14} /> New customer</button>} />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-slate-50">
                  <tr>
                    {canBulk && (
                      <th className="th w-8">
                        <button onClick={toggleAll} className="text-slate-400 hover:text-brand-600" title="Select all">
                          {selected.length === data.items.length && data.items.length > 0 ? <CheckSquare size={15} /> : <Square size={15} />}
                        </button>
                      </th>
                    )}
                    <th className="th">Customer</th><th className="th">Contact</th><th className="th">Plan</th>
                    <th className="th">Status</th><th className="th">Tickets</th><th className="th">Joined</th><th className="th text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((c) => (
                    <tr key={c.id} className={selected.includes(c.id) ? 'border-t border-slate-100 bg-brand-50/40' : 'row'}>
                      {canBulk && (
                        <td className="td">
                          <button onClick={() => toggleSelect(c.id)} className={selected.includes(c.id) ? 'text-brand-600' : 'text-slate-300 hover:text-slate-500'}>
                            {selected.includes(c.id) ? <CheckSquare size={15} /> : <Square size={15} />}
                          </button>
                        </td>
                      )}
                      <td className="td">
                        <div className="flex items-center gap-3">
                          <div className="grid h-9 w-9 place-items-center rounded-full bg-brand-50 text-xs font-bold text-brand-700">{initials(c.name)}</div>
                          <div>
                            <Link to={`/customers/${c.id}`} className="font-semibold text-slate-800 hover:text-brand-600">{c.name}</Link>
                            <p className="text-xs text-slate-400 font-mono">{c.id}</p>
                          </div>
                        </div>
                      </td>
                      <td className="td">
                        <p className="text-sm">{c.email}</p>
                        <p className="text-xs text-slate-500">{c.phone} · {c.city}</p>
                      </td>
                      <td className="td">
                        <p className="text-sm font-medium">{c.plan?.name || '—'}</p>
                        <p className="text-xs text-slate-500">{money(c.plan?.price)}/mo</p>
                      </td>
                      <td className="td"><Badge tone={c.status}>{c.status}</Badge></td>
                      <td className="td">
                        {c.openTickets > 0 ? <Badge tone="open">{c.openTickets} open</Badge> : <span className="text-xs text-slate-400">None</span>}
                      </td>
                      <td className="td text-xs text-slate-500">{fmtDate(c.joinDate)}</td>
                      <td className="td">
                        <div className="flex items-center justify-end gap-1">
                          <Link to={`/customers/${c.id}`} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" title="View"><Eye size={15} /></Link>
                          {['admin', 'manager'].includes(user?.role) && (
                            <button onClick={() => remove(c.id)} className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50" title="Delete"><Trash2 size={15} /></button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={data.page} pages={data.pages} total={data.total} onChange={setPage} />
          </>
        )}
      </Card>

      <Modal
        open={modal} onClose={() => setModal(false)} title="New customer" width="max-w-2xl"
        footer={<>
          <button className="btn-ghost" onClick={() => setModal(false)}>Cancel</button>
          <button className="btn-primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Create customer'}</button>
        </>}
      >
        {err && <p className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Full name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Ahmed Khan" /></Field>
          <Field label="Email"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Phone"><Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="03xx xxxxxxx" /></Field>
          <Field label="CNIC"><Input value={form.cnic} onChange={(e) => setForm({ ...form, cnic: e.target.value })} placeholder="xxxxx-xxxxxxx-x" /></Field>
          <Field label="City">
            <Select value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })}>
              {['Karachi', 'Hyderabad', 'Lahore', 'Islamabad', 'Rawalpindi', 'Faisalabad', 'Multan', 'Peshawar', 'Quetta'].map((c) => <option key={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Area"><Input value={form.area} onChange={(e) => setForm({ ...form, area: e.target.value })} placeholder="e.g. Gulshan-e-Iqbal" /></Field>
          <Field label="Plan">
            <Select value={form.planId} onChange={(e) => setForm({ ...form, planId: e.target.value })}>
              {plans.map((p) => <option key={p.id} value={p.id}>{p.name} — {money(p.price)}</option>)}
            </Select>
          </Field>
          <Field label="Status">
            <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              {['pending', 'active', 'suspended'].map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </Field>
          <div className="sm:col-span-2">
            <Field label="Address"><Input value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></Field>
          </div>
        </div>
      </Modal>
    </div>
  );
}
