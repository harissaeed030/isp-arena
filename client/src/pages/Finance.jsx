import React, { useEffect, useState } from 'react';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from 'recharts';
import { Plus, Trash2, Wallet, TrendingDown, TrendingUp, Percent } from 'lucide-react';
import { api, money, fmtDate } from '../lib/api';
import { Badge, Card, Field, Input, Modal, Pagination, Select, Spinner, StatCard, SectionTitle } from '../components/ui';
import { useAuth } from '../context/AuthContext';

const CATEGORIES = ['Bandwidth & Transit', 'Salaries', 'Office Rent', 'Electricity', 'Equipment', 'Marketing', 'Maintenance', 'Licenses & Fees', 'Other'];
const BLANK = { category: 'Bandwidth & Transit', description: '', amount: '', date: new Date().toISOString().slice(0, 10), method: 'Bank Transfer', vendor: '' };

export default function Finance() {
  const { user } = useAuth();
  const [expenses, setExpenses] = useState(null);
  const [reports, setReports] = useState(null);
  const [page, setPage] = useState(1);
  const [month, setMonth] = useState('');
  const [category, setCategory] = useState('');
  const [modal, setModal] = useState(false);
  const [form, setForm] = useState(BLANK);
  const [err, setErr] = useState('');

  const load = () => {
    const p = new URLSearchParams({ page: String(page), limit: '12' });
    if (month) p.set('month', month);
    if (category) p.set('category', category);
    api.get(`/expenses?${p}`).then(setExpenses).catch((e) => setErr(e.message));
    api.get('/reports').then(setReports).catch(() => {});
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [page, month, category]);

  const canEdit = ['admin', 'manager'].includes(user?.role);
  const create = async () => {
    try { await api.post('/expenses', { ...form, amount: Number(form.amount) }); setModal(false); setForm(BLANK); load(); }
    catch (e) { setErr(e.message); }
  };
  const remove = async (e) => {
    if (!confirm(`Delete expense "${e.description || e.category}"?`)) return;
    await api.del(`/expenses/${e.id}`); load();
  };

  if (!expenses || !reports) return <Spinner />;

  return (
    <div className="space-y-5 fade-in">
      <SectionTitle
        title="Finance & P&L"
        subtitle="Operating expenses, profit and loss against collected revenue."
        action={canEdit ? <button className="btn-primary btn-sm" onClick={() => setModal(true)}><Plus size={14} /> Record expense</button> : null}
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Revenue this month" value={money(reports.monthRevenue)} icon={Wallet} tone="emerald" />
        <StatCard label="Expenses this month" value={money(reports.monthExpenses)} icon={TrendingDown} tone="amber" />
        <StatCard label="Net profit" value={money(reports.netProfit)} sub={`${reports.profitMargin}% margin`} icon={TrendingUp} tone={reports.netProfit >= 0 ? 'emerald' : 'rose'} />
        <StatCard label="Total expenses (6 mo)" value={money(reports.totalExpenses)} icon={Percent} tone="violet" />
      </div>

      {err && <Card className="p-4 text-sm text-rose-700">{err}</Card>}

      <Card className="p-5">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h3 className="font-bold">Profit & loss trend</h3>
            <p className="text-xs text-slate-500">Collected revenue vs operating expenses — last 6 months</p>
          </div>
          <Badge tone={reports.netProfit >= 0 ? 'active' : 'overdue'}>{reports.profitMargin}% margin</Badge>
        </div>
        <div className="h-64">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={reports.pnl} margin={{ left: -10, right: 8 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#eef2f7" vertical={false} />
              <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
              <YAxis tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} tickFormatter={(v) => `${v / 1000}k`} />
              <Tooltip formatter={(v) => money(v)} contentStyle={{ borderRadius: 10, fontSize: 12 }} />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Bar dataKey="revenue" name="Revenue" fill="#10b981" radius={[4, 4, 0, 0]} />
              <Bar dataKey="expenses" name="Expenses" fill="#f59e0b" radius={[4, 4, 0, 0]} />
              <Bar dataKey="profit" name="Profit" fill="#3366ff" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="p-5">
          <h3 className="font-bold">Spend by category</h3>
          <p className="text-xs text-slate-500 mb-3">Total over 6 months</p>
          <div className="space-y-2">
            {reports.expenseCategories.map((c) => (
              <div key={c.category}>
                <div className="mb-1 flex justify-between text-xs"><span className="text-slate-600">{c.category}</span><span className="font-semibold">{money(c.amount)}</span></div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div className="h-full rounded-full bg-amber-400" style={{ width: `${Math.round((c.amount / reports.expenseCategories[0].amount) * 100)}%` }} />
                </div>
              </div>
            ))}
          </div>
        </Card>

        <Card className="overflow-hidden lg:col-span-2">
          <div className="flex flex-wrap items-center gap-2 px-4 py-3">
            <h3 className="font-bold">Expense ledger</h3>
            <div className="ml-auto flex gap-2">
              <Select className="w-auto py-1.5 text-xs" value={month} onChange={(e) => { setMonth(e.target.value); setPage(1); }}>
                <option value="">All months</option>
                {reports.pnl.map((p) => <option key={p.month} value={p.month}>{p.month}</option>)}
              </Select>
              <Select className="w-auto py-1.5 text-xs" value={category} onChange={(e) => { setCategory(e.target.value); setPage(1); }}>
                <option value="">All categories</option>
                {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
              </Select>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50"><tr><th className="th">Date</th><th className="th">Category</th><th className="th">Vendor</th><th className="th">Method</th><th className="th">Amount</th><th className="th" /></tr></thead>
              <tbody>
                {expenses.items.map((e) => (
                  <tr key={e.id} className="row">
                    <td className="td text-xs text-slate-500">{fmtDate(e.date)}</td>
                    <td className="td"><Badge tone="pending">{e.category}</Badge></td>
                    <td className="td text-sm">{e.vendor || '—'}</td>
                    <td className="td text-xs">{e.method}</td>
                    <td className="td font-semibold">{money(e.amount)}</td>
                    <td className="td text-right">
                      {canEdit && <button onClick={() => remove(e)} className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50"><Trash2 size={14} /></button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={expenses.page} pages={expenses.pages} total={expenses.total} onChange={setPage} />
        </Card>
      </div>

      <Modal open={modal} onClose={() => setModal(false)} title="Record expense"
        footer={<><button className="btn-ghost" onClick={() => setModal(false)}>Cancel</button><button className="btn-primary" onClick={create}>Save expense</button></>}>
        {err && <p className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Category">
            <Select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
              {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Amount (PKR)"><Input type="number" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></Field>
          <Field label="Date"><Input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} /></Field>
          <Field label="Payment method">
            <Select value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>
              {['Bank Transfer', 'Cash', 'Card'].map((m) => <option key={m}>{m}</option>)}
            </Select>
          </Field>
          <Field label="Vendor"><Input value={form.vendor} onChange={(e) => setForm({ ...form, vendor: e.target.value })} /></Field>
          <Field label="Description"><Input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
        </div>
      </Modal>
    </div>
  );
}
