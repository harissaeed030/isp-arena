import React, { useEffect, useState } from 'react';
import { Boxes, Package, PackageCheck, AlertTriangle, Plus, Pencil, Trash2, UserPlus } from 'lucide-react';
import { api, money, num, fmtDate } from '../lib/api';
import { Badge, Card, EmptyState, Field, Input, Modal, Pagination, Progress, SearchBar, Select, Spinner, StatCard, SectionTitle } from '../components/ui';
import { useAuth } from '../context/AuthContext';

const BLANK = { name: '', category: 'Router', sku: '', total: 10, cost: 5000, location: 'Central Warehouse Karachi', supplier: '', reorderLevel: 3 };
const CATEGORIES = ['Router', 'ONT', 'Switch', 'Server', 'Module', 'Cable', 'OLT', 'Power'];

export default function Inventory() {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [stats, setStats] = useState(null);
  const [q, setQ] = useState('');
  const [category, setCategory] = useState('');
  const [page, setPage] = useState(1);
  const [modal, setModal] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(BLANK);
  const [assign, setAssign] = useState(null);
  const [assignForm, setAssignForm] = useState({ customerId: '', quantity: 1 });
  const [customers, setCustomers] = useState([]);
  const [err, setErr] = useState('');

  const load = () => {
    const p = new URLSearchParams({ page: String(page), limit: '12' });
    if (q) p.set('q', q);
    if (category) p.set('category', category);
    api.get(`/inventory?${p}`).then(setData).catch((e) => setErr(e.message));
    api.get('/inventory/stats').then(setStats).catch(() => {});
  };

  useEffect(() => { load(); /* eslint-disable-next-line */ }, [page, category]);
  useEffect(() => { const t = setTimeout(load, 300); return () => clearTimeout(t); /* eslint-disable-next-line */ }, [q]);
  useEffect(() => { api.get('/customers?limit=100').then((r) => setCustomers(r.items)).catch(() => {}); }, []);

  const canEdit = ['admin', 'manager'].includes(user?.role);
  const openNew = () => { setEditing(null); setForm(BLANK); setModal(true); };
  const openEdit = (i) => {
    setEditing(i);
    setForm({ name: i.name, category: i.category, sku: i.sku, total: i.total, cost: i.cost, location: i.location, supplier: i.supplier, reorderLevel: i.reorderLevel });
    setModal(true);
  };

  const save = async () => {
    try {
      if (editing) await api.put(`/inventory/${editing.id}`, form);
      else await api.post('/inventory', form);
      setModal(false); load();
    } catch (e) { setErr(e.message); }
  };
  const remove = async (i) => {
    if (!confirm(`Delete ${i.name}?`)) return;
    await api.del(`/inventory/${i.id}`); load();
  };
  const doAssign = async () => {
    try { await api.post(`/inventory/${assign.id}/assign`, assignForm); setAssign(null); setAssignForm({ customerId: '', quantity: 1 }); load(); }
    catch (e) { setErr(e.message); }
  };

  if (!data || !stats) return <Spinner />;

  return (
    <div className="space-y-5 fade-in">
      <SectionTitle
        title="Inventory & Equipment"
        subtitle="Track routers, ONTs and network hardware in stock and in the field."
        action={canEdit ? <button className="btn-primary btn-sm" onClick={openNew}><Plus size={14} /> Add stock</button> : null}
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="SKUs tracked" value={stats.skus} sub={`${num(stats.totalUnits)} total units`} icon={Boxes} tone="brand" />
        <StatCard label="In stock" value={num(stats.inStock)} sub={`${num(stats.assigned)} assigned to customers`} icon={Package} tone="emerald" />
        <StatCard label="Stock value" value={money(stats.stockValue)} sub={`of ${money(stats.totalValue)} total`} icon={PackageCheck} tone="violet" />
        <StatCard label="Low stock alerts" value={stats.lowStock} sub="At or below reorder level" icon={AlertTriangle} tone="rose" />
      </div>

      <Card className="p-4">
        <div className="grid gap-3 sm:grid-cols-[1fr_200px]">
          <SearchBar value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search item name or SKU…" />
          <Select value={category} onChange={(e) => { setCategory(e.target.value); setPage(1); }}>
            <option value="">All categories</option>
            {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
          </Select>
        </div>
      </Card>

      {err && <Card className="p-4 text-sm text-rose-700">{err}</Card>}

      <Card className="overflow-hidden">
        {data.items.length === 0 ? <EmptyState title="No inventory items" subtitle="Add your first device to start tracking stock." /> : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-slate-50"><tr><th className="th">Item</th><th className="th">Category</th><th className="th">Stock</th><th className="th">Assigned</th><th className="th">Unit cost</th><th className="th">Location</th><th className="th text-right">Actions</th></tr></thead>
                <tbody>
                  {data.items.map((i) => {
                    const low = i.inStock <= i.reorderLevel;
                    const pct = i.total ? Math.round((i.assigned / i.total) * 100) : 0;
                    return (
                      <tr key={i.id} className="row">
                        <td className="td">
                          <p className="font-semibold text-slate-800">{i.name}</p>
                          <p className="text-xs text-slate-400 font-mono">{i.sku}</p>
                        </td>
                        <td className="td"><Badge tone="open">{i.category}</Badge></td>
                        <td className="td">
                          <div className="flex items-center gap-2">
                            <span className={`font-bold ${low ? 'text-rose-600' : 'text-emerald-600'}`}>{i.inStock}</span>
                            {low && <Badge tone="overdue">low</Badge>}
                          </div>
                          <div className="mt-1 w-24"><Progress value={pct} tone={low ? 'rose' : pct > 80 ? 'amber' : 'emerald'} /></div>
                        </td>
                        <td className="td text-sm">{i.assigned} / {i.total}</td>
                        <td className="td">{money(i.cost)}</td>
                        <td className="td text-xs text-slate-500">{i.location}<br /><span className="text-slate-400">upd {fmtDate(i.updatedAt)}</span></td>
                        <td className="td">
                          <div className="flex items-center justify-end gap-1">
                            <button onClick={() => { setAssign(i); setAssignForm({ customerId: '', quantity: 1 }); }} className="rounded-lg p-1.5 text-brand-600 hover:bg-brand-50" title="Assign to customer"><UserPlus size={15} /></button>
                            {canEdit && <button onClick={() => openEdit(i)} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" title="Edit"><Pencil size={15} /></button>}
                            {canEdit && <button onClick={() => remove(i)} className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50" title="Delete"><Trash2 size={15} /></button>}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination page={data.page} pages={data.pages} total={data.total} onChange={setPage} />
          </>
        )}
      </Card>

      <Modal open={modal} onClose={() => setModal(false)} title={editing ? 'Edit inventory item' : 'Add inventory item'} width="max-w-xl"
        footer={<><button className="btn-ghost" onClick={() => setModal(false)}>Cancel</button><button className="btn-primary" onClick={save}>{editing ? 'Save' : 'Add item'}</button></>}>
        {err && <p className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2"><Field label="Item name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field></div>
          <Field label="Category">
            <Select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
              {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="SKU"><Input value={form.sku} onChange={(e) => setForm({ ...form, sku: e.target.value })} placeholder="auto-generated if blank" /></Field>
          <Field label="Total units"><Input type="number" value={form.total} onChange={(e) => setForm({ ...form, total: e.target.value })} /></Field>
          <Field label="Unit cost (PKR)"><Input type="number" value={form.cost} onChange={(e) => setForm({ ...form, cost: e.target.value })} /></Field>
          <Field label="Reorder level"><Input type="number" value={form.reorderLevel} onChange={(e) => setForm({ ...form, reorderLevel: e.target.value })} /></Field>
          <Field label="Supplier"><Input value={form.supplier} onChange={(e) => setForm({ ...form, supplier: e.target.value })} /></Field>
          <div className="sm:col-span-2"><Field label="Location"><Input value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} /></Field></div>
        </div>
      </Modal>

      <Modal open={!!assign} onClose={() => setAssign(null)} title={`Assign ${assign?.name || ''}`}
        footer={<><button className="btn-ghost" onClick={() => setAssign(null)}>Cancel</button><button className="btn-primary" onClick={doAssign}>Assign</button></>}>
        {assign && (
          <div className="space-y-3">
            <p className="text-sm text-slate-600">{assign.inStock} unit(s) available in stock.</p>
            <Field label="Customer">
              <Select value={assignForm.customerId} onChange={(e) => setAssignForm({ ...assignForm, customerId: e.target.value })}>
                <option value="">Select customer…</option>
                {customers.map((c) => <option key={c.id} value={c.id}>{c.name} — {c.city}</option>)}
              </Select>
            </Field>
            <Field label="Quantity"><Input type="number" min="1" value={assignForm.quantity} onChange={(e) => setAssignForm({ ...assignForm, quantity: e.target.value })} /></Field>
          </div>
        )}
      </Modal>
    </div>
  );
}
