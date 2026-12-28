import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Zap, Plus, Download, CheckCircle2, Search, Printer, BellRing } from 'lucide-react';
import { api, money, fmtDate } from '../lib/api';
import { Badge, Card, EmptyState, Field, Input, Modal, Pagination, SearchBar, Select, Spinner, SectionTitle, StatCard } from '../components/ui';
import { useAuth } from '../context/AuthContext';

export default function Billing() {
  const { user } = useAuth();
  const [tab, setTab] = useState('invoices');
  const [invoices, setInvoices] = useState(null);
  const [payments, setPayments] = useState(null);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [payModal, setPayModal] = useState(null);
  const [payForm, setPayForm] = useState({ amount: '', method: 'Cash' });
  const [genOpen, setGenOpen] = useState(false);
  const [genMonth, setGenMonth] = useState(new Date().toISOString().slice(0, 7));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const loadInvoices = () => {
    const p = new URLSearchParams({ page: String(page), limit: '15' });
    if (q) p.set('q', q);
    if (status) p.set('status', status);
    api.get(`/invoices?${p}`).then(setInvoices).catch((e) => setErr(e.message));
  };
  const loadPayments = () => api.get('/payments?limit=50').then(setPayments).catch((e) => setErr(e.message));

  useEffect(() => { loadInvoices(); /* eslint-disable-next-line */ }, [page, status]);
  useEffect(() => { const t = setTimeout(loadInvoices, 300); return () => clearTimeout(t); /* eslint-disable-next-line */ }, [q]);
  useEffect(() => { loadPayments(); }, []);

  const canManage = ['admin', 'manager'].includes(user?.role);
  const clickable = ['admin', 'manager', 'support'].includes(user?.role);

  const generate = async () => {
    setBusy(true); setErr('');
    try {
      await api.post('/invoices/generate', { month: genMonth });
      setGenOpen(false); loadInvoices();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  const sendReminders = async () => {
    if (!confirm('Send payment reminders to all overdue invoices?')) return;
    try {
      const r = await api.post('/invoices/remind', {});
      alert(`Sent ${r.sent} ${r.channel.toUpperCase()} reminder(s).`);
      loadInvoices();
    } catch (e) { setErr(e.message); }
  };

  const openPay = (inv) => { setPayForm({ amount: String(inv.amount - (inv.paidAmount || 0)), method: 'Cash' }); setPayModal(inv); };
  const submitPay = async () => {
    try {
      await api.put(`/invoices/${payModal.id}/pay`, { amount: Number(payForm.amount), method: payForm.method });
      setPayModal(null); loadInvoices(); loadPayments();
    } catch (e) { setErr(e.message); }
  };

  const exportCsv = () => {
    const rows = invoices?.items || [];
    const csv = ['Invoice,Customer,Month,Amount,Paid,Status', ...rows.map((i) => [i.id, i.customer?.name, i.month, i.amount, i.paidAmount, i.status].map((v) => `"${v}"`).join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'invoices.csv'; a.click();
  };

  const items = invoices?.items || [];
  const billed = items.reduce((s, i) => s + i.amount, 0);
  const collected = items.reduce((s, i) => s + (i.paidAmount || 0), 0);
  const overdue = items.filter((i) => i.status === 'overdue').length;

  return (
    <div className="space-y-5 fade-in">
      <SectionTitle
        title="Billing & Payments"
        subtitle="Generate invoices, record payments and track collections."
        action={
          <div className="flex gap-2">
            <button className="btn-ghost btn-sm" onClick={exportCsv}><Download size={14} /> Export</button>
            {clickable && <button className="btn-ghost btn-sm" onClick={sendReminders}><BellRing size={14} /> Remind overdue</button>}
            {canManage && <button className="btn-primary btn-sm" onClick={() => setGenOpen(true)}><Zap size={14} /> Generate invoices</button>}
          </div>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Billed (page)" value={money(billed)} icon={Zap} tone="brand" />
        <StatCard label="Collected (page)" value={money(collected)} icon={CheckCircle2} tone="emerald" />
        <StatCard label="Outstanding (page)" value={money(billed - collected)} icon={Zap} tone="amber" />
        <StatCard label="Overdue invoices" value={overdue} icon={Zap} tone="rose" />
      </div>

      <div className="flex gap-1 border-b border-slate-200">
        {['invoices', 'payments'].map((t) => (
          <button key={t} onClick={() => setTab(t)}
            className={`-mb-px border-b-2 px-4 py-2.5 text-sm font-semibold capitalize ${tab === t ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-700'}`}>
            {t}
          </button>
        ))}
      </div>

      {err && <Card className="p-4 text-sm text-rose-700">{err}</Card>}

      {tab === 'invoices' && (
        <Card className="overflow-hidden">
          <div className="grid gap-3 p-4 sm:grid-cols-[1fr_180px]">
            <SearchBar value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search invoice or customer…" />
            <Select value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }}>
              <option value="">All statuses</option>
              {['paid', 'pending', 'overdue'].map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
          </div>
          {!invoices ? <Spinner /> : items.length === 0 ? <EmptyState title="No invoices" subtitle="Generate invoices for the current month to get started." /> : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full">
                  <thead className="bg-slate-50"><tr><th className="th">Invoice</th><th className="th">Customer</th><th className="th">Month</th><th className="th">Due</th><th className="th">Amount</th><th className="th">Paid</th><th className="th">Status</th><th className="th text-right">Action</th></tr></thead>
                  <tbody>
                    {items.map((i) => (
                      <tr key={i.id} className="row">
                        <td className="td font-mono text-xs">{i.id}</td>
                        <td className="td">
                          <p className="font-medium">{i.customer?.name || '—'}</p>
                          <p className="text-xs text-slate-400">{i.customer?.city}</p>
                        </td>
                        <td className="td">{i.month}</td>
                        <td className="td text-xs text-slate-500">{fmtDate(i.dueDate)}</td>
                        <td className="td font-semibold">{money(i.amount)}</td>
                        <td className="td text-emerald-700">{money(i.paidAmount)}</td>
                        <td className="td"><Badge tone={i.status}>{i.status}</Badge></td>
                        <td className="td">
                          <div className="flex items-center justify-end gap-1">
                            <Link to={`/billing/invoice/${i.id}`} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" title="Print / PDF"><Printer size={15} /></Link>
                            {clickable && i.status !== 'paid' && <button className="btn-ghost btn-sm" onClick={() => openPay(i)}>Record payment</button>}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Pagination page={invoices.page} pages={invoices.pages} total={invoices.total} onChange={setPage} />
            </>
          )}
        </Card>
      )}

      {tab === 'payments' && (
        <Card className="overflow-hidden">
          {!payments ? <Spinner /> : (
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-slate-50"><tr><th className="th">Reference</th><th className="th">Customer</th><th className="th">Method</th><th className="th">Date</th><th className="th">Amount</th></tr></thead>
                <tbody>
                  {payments.items.map((p) => (
                    <tr key={p.id} className="row">
                      <td className="td font-mono text-xs">{p.reference}</td>
                      <td className="td">{p.customer?.name || '—'}</td>
                      <td className="td"><Badge tone="active">{p.method}</Badge></td>
                      <td className="td text-xs text-slate-500">{fmtDate(p.date)}</td>
                      <td className="td font-semibold text-emerald-700">{money(p.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      <Modal open={genOpen} onClose={() => setGenOpen(false)} title="Generate monthly invoices"
        footer={<><button className="btn-ghost" onClick={() => setGenOpen(false)}>Cancel</button><button className="btn-primary" disabled={busy} onClick={generate}>{busy ? 'Generating…' : 'Generate'}</button></>}>
        <p className="text-sm text-slate-600">Creates invoices for every <strong>active</strong> customer for the selected month. Existing invoices are skipped.</p>
        <div className="mt-3"><Field label="Month"><Input type="month" value={genMonth} onChange={(e) => setGenMonth(e.target.value)} /></Field></div>
      </Modal>

      <Modal open={!!payModal} onClose={() => setPayModal(null)} title="Record payment"
        footer={<><button className="btn-ghost" onClick={() => setPayModal(null)}>Cancel</button><button className="btn-primary" onClick={submitPay}>Save payment</button></>}>
        {payModal && (
          <div className="space-y-3">
            <p className="text-sm text-slate-600">{payModal.customer?.name} · invoice {payModal.id} · outstanding {money(payModal.amount - (payModal.paidAmount || 0))}</p>
            <Field label="Amount"><Input type="number" value={payForm.amount} onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} /></Field>
            <Field label="Method">
              <Select value={payForm.method} onChange={(e) => setPayForm({ ...payForm, method: e.target.value })}>
                {['Cash', 'JazzCash', 'EasyPaisa', 'Bank Transfer', 'Card'].map((m) => <option key={m}>{m}</option>)}
              </Select>
            </Field>
          </div>
        )}
      </Modal>
    </div>
  );
}
