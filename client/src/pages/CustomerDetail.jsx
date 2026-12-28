import React, { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import {
  ArrowLeft, Mail, Phone, MapPin, Wifi, User, CreditCard, Gauge, LifeBuoy, Router, Activity,
} from 'lucide-react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { api, money, fmtDate, initials } from '../lib/api';
import { Badge, Card, Spinner, Progress, SectionTitle, Modal, Field, Select, Input } from '../components/ui';
import { useAuth } from '../context/AuthContext';

export default function CustomerDetail() {
  const { id } = useParams();
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [payModal, setPayModal] = useState(null);
  const [payForm, setPayForm] = useState({ amount: '', method: 'Cash' });
  const [plans, setPlans] = useState([]);
  const [newTicket, setNewTicket] = useState(false);
  const [ticketForm, setTicketForm] = useState({ subject: '', category: 'General', priority: 'medium', description: '' });

  const load = () => api.get(`/customers/${id}`).then(setData).catch((e) => setErr(e.message));
  useEffect(() => { load(); api.get('/plans').then(setPlans).catch(() => {}); /* eslint-disable-next-line */ }, [id]);

  if (err) return <Card className="p-6 text-rose-700">{err}</Card>;
  if (!data) return <Spinner />;

  const { customer, invoices, tickets, usage, payments } = data;

  const openPay = (inv) => { setPayForm({ amount: String(inv.amount - (inv.paidAmount || 0)), method: 'Cash' }); setPayModal(inv); };
  const submitPay = async () => {
    await api.put(`/invoices/${payModal.id}/pay`, { amount: Number(payForm.amount), method: payForm.method });
    setPayModal(null); load();
  };
  const changePlan = async (planId) => { await api.put(`/customers/${id}`, { planId }); load(); };
  const changeStatus = async (status) => { await api.put(`/customers/${id}`, { status }); load(); };
  const createTicket = async () => {
    await api.post('/tickets', { ...ticketForm, customerId: id });
    setNewTicket(false); setTicketForm({ subject: '', category: 'General', priority: 'medium', description: '' }); load();
  };

  const canEdit = ['admin', 'manager', 'support'].includes(user?.role);
  const outstanding = invoices.reduce((s, i) => s + (i.amount - (i.paidAmount || 0)), 0);
  const usageSeries = (usage?.weekly || []).map((w) => ({ ...w }));

  return (
    <div className="space-y-5 fade-in">
      <Link to="/customers" className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-500 hover:text-brand-600">
        <ArrowLeft size={15} /> Back to customers
      </Link>

      <Card className="p-5">
        <div className="flex flex-wrap items-start gap-4">
          <div className="grid h-16 w-16 place-items-center rounded-2xl bg-brand-600 text-xl font-extrabold text-white">{initials(customer.name)}</div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-xl font-extrabold text-slate-900">{customer.name}</h1>
              <Badge tone={customer.status}>{customer.status}</Badge>
              <Badge tone="open">{customer.plan?.name}</Badge>
            </div>
            <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-sm text-slate-600">
              <span className="inline-flex items-center gap-1.5"><Mail size={14} className="text-slate-400" /> {customer.email}</span>
              <span className="inline-flex items-center gap-1.5"><Phone size={14} className="text-slate-400" /> {customer.phone}</span>
              <span className="inline-flex items-center gap-1.5"><MapPin size={14} className="text-slate-400" /> {customer.address || `${customer.area}, ${customer.city}`}</span>
            </div>
            <p className="mt-1 text-xs text-slate-400">Customer since {fmtDate(customer.joinDate)} · ID <span className="font-mono">{customer.id}</span></p>
          </div>
          <div className="text-right">
            <p className="text-xs font-semibold uppercase text-slate-500">Outstanding</p>
            <p className={`text-2xl font-extrabold ${outstanding > 0 ? 'text-rose-600' : 'text-emerald-600'}`}>{money(outstanding)}</p>
          </div>
        </div>

        {canEdit && (
          <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
            <Select className="w-auto" value={customer.planId} onChange={(e) => changePlan(e.target.value)}>
              {plans.map((p) => <option key={p.id} value={p.id}>{p.name} — {money(p.price)}</option>)}
            </Select>
            <Select className="w-auto" value={customer.status} onChange={(e) => changeStatus(e.target.value)}>
              {['active', 'suspended', 'pending', 'churned'].map((s) => <option key={s} value={s}>{s}</option>)}
            </Select>
            <button className="btn-ghost btn-sm" onClick={() => setNewTicket(true)}><LifeBuoy size={14} /> New ticket</button>
          </div>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="p-5">
          <div className="flex items-center gap-2"><Router size={16} className="text-brand-600" /><h3 className="font-bold">Connection</h3></div>
          <dl className="mt-3 space-y-2 text-sm">
            <Row label="Plan" value={customer.plan?.name} />
            <Row label="Speed" value={`${customer.plan?.speed}↓ / ${customer.plan?.upload}↑ Mbps`} />
            <Row label="Data cap" value={customer.plan?.dataCap === -1 ? 'Unlimited' : `${customer.plan?.dataCap} GB`} />
            <Row label="Router" value={customer.subscription?.routerModel} />
            <Row label="IP address" value={<span className="font-mono text-xs">{customer.subscription?.ipAddress}</span>} />
            <Row label="ONT serial" value={<span className="font-mono text-xs">{customer.subscription?.ontSerial}</span>} />
            <Row label="Installed" value={fmtDate(customer.subscription?.installDate)} />
          </dl>
        </Card>

        <Card className="p-5 lg:col-span-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2"><Gauge size={16} className="text-brand-600" /><h3 className="font-bold">Bandwidth usage</h3></div>
            <span className="text-xs text-slate-500">{usage?.totalDownload ?? 0} GB down · {usage?.totalUpload ?? 0} GB up</span>
          </div>
          <div className="mt-3 h-44">
            {usageSeries.length ? (
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={usageSeries} margin={{ left: -22, right: 6 }}>
                  <defs>
                    <linearGradient id="gd" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#3366ff" stopOpacity={0.3} /><stop offset="100%" stopColor="#3366ff" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#eef2f7" vertical={false} />
                  <XAxis dataKey="week" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                  <Tooltip contentStyle={{ borderRadius: 10, fontSize: 12 }} />
                  <Area type="monotone" dataKey="download" stroke="#3366ff" fill="url(#gd)" strokeWidth={2} name="Download GB" />
                  <Area type="monotone" dataKey="upload" stroke="#8b5cf6" fillOpacity={0} strokeWidth={2} name="Upload GB" />
                </AreaChart>
              </ResponsiveContainer>
            ) : <p className="py-12 text-center text-sm text-slate-400">No usage data</p>}
          </div>
          {customer.plan?.dataCap > 0 && (
            <div className="mt-2">
              <div className="mb-1 flex justify-between text-xs"><span className="text-slate-500">Cap utilization</span><span className="font-semibold">{Math.min(100, Math.round(((usage?.totalDownload || 0) / customer.plan.dataCap) * 100))}%</span></div>
              <Progress value={((usage?.totalDownload || 0) / customer.plan.dataCap) * 100} tone="brand" />
            </div>
          )}
        </Card>
      </div>

      <Card className="overflow-hidden">
        <div className="flex items-center gap-2 px-5 py-4"><CreditCard size={16} className="text-brand-600" /><h3 className="font-bold">Invoices</h3></div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-slate-50"><tr><th className="th">Month</th><th className="th">Issued</th><th className="th">Due</th><th className="th">Amount</th><th className="th">Paid</th><th className="th">Status</th><th className="th text-right">Action</th></tr></thead>
            <tbody>
              {invoices.map((i) => (
                <tr key={i.id} className="row">
                  <td className="td font-semibold">{i.month}</td>
                  <td className="td text-xs text-slate-500">{fmtDate(i.issueDate)}</td>
                  <td className="td text-xs text-slate-500">{fmtDate(i.dueDate)}</td>
                  <td className="td font-semibold">{money(i.amount)}</td>
                  <td className="td">{money(i.paidAmount)}</td>
                  <td className="td"><Badge tone={i.status}>{i.status}</Badge></td>
                  <td className="td text-right">
                    {canEdit && i.status !== 'paid' && <button className="btn-primary btn-sm" onClick={() => openPay(i)}>Record payment</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <div className="flex items-center gap-2"><LifeBuoy size={16} className="text-brand-600" /><h3 className="font-bold">Support tickets</h3></div>
          <div className="mt-3 divide-y divide-slate-100">
            {tickets.length === 0 && <p className="py-6 text-center text-sm text-slate-400">No tickets</p>}
            {tickets.map((t) => (
              <div key={t.id} className="flex items-center gap-2 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-800">{t.subject}</p>
                  <p className="text-xs text-slate-500">{t.category} · {fmtDate(t.createdAt)}</p>
                </div>
                <Badge tone={t.priority}>{t.priority}</Badge>
                <Badge tone={t.status}>{t.status}</Badge>
              </div>
            ))}
          </div>
        </Card>

        <Card className="p-5">
          <div className="flex items-center gap-2"><Activity size={16} className="text-brand-600" /><h3 className="font-bold">Payment history</h3></div>
          <div className="mt-3 divide-y divide-slate-100">
            {payments.length === 0 && <p className="py-6 text-center text-sm text-slate-400">No payments recorded</p>}
            {payments.slice(0, 8).map((p) => (
              <div key={p.id} className="flex items-center gap-2 py-2.5 text-sm">
                <div className="min-w-0 flex-1">
                  <p className="font-medium text-slate-800">{p.method}</p>
                  <p className="text-xs text-slate-500">{fmtDate(p.date)} · {p.reference}</p>
                </div>
                <span className="font-semibold text-emerald-600">{money(p.amount)}</span>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <Modal open={!!payModal} onClose={() => setPayModal(null)} title="Record payment"
        footer={<><button className="btn-ghost" onClick={() => setPayModal(null)}>Cancel</button><button className="btn-primary" onClick={submitPay}>Save payment</button></>}>
        {payModal && (
          <div className="space-y-3">
            <p className="text-sm text-slate-600">Invoice <span className="font-mono">{payModal.id}</span> · {payModal.month} · due {money(payModal.amount - (payModal.paidAmount || 0))}</p>
            <Field label="Amount"><Input type="number" value={payForm.amount} onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} /></Field>
            <Field label="Method">
              <Select value={payForm.method} onChange={(e) => setPayForm({ ...payForm, method: e.target.value })}>
                {['Cash', 'JazzCash', 'EasyPaisa', 'Bank Transfer', 'Card'].map((m) => <option key={m}>{m}</option>)}
              </Select>
            </Field>
          </div>
        )}
      </Modal>

      <Modal open={newTicket} onClose={() => setNewTicket(false)} title="New support ticket"
        footer={<><button className="btn-ghost" onClick={() => setNewTicket(false)}>Cancel</button><button className="btn-primary" onClick={createTicket}>Create ticket</button></>}>
        <div className="space-y-3">
          <Field label="Subject"><Input value={ticketForm.subject} onChange={(e) => setTicketForm({ ...ticketForm, subject: e.target.value })} /></Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Category">
              <Select value={ticketForm.category} onChange={(e) => setTicketForm({ ...ticketForm, category: e.target.value })}>
                {['General', 'Speed', 'Outage', 'Billing', 'Hardware', 'Sales', 'Network'].map((c) => <option key={c}>{c}</option>)}
              </Select>
            </Field>
            <Field label="Priority">
              <Select value={ticketForm.priority} onChange={(e) => setTicketForm({ ...ticketForm, priority: e.target.value })}>
                {['low', 'medium', 'high', 'critical'].map((p) => <option key={p}>{p}</option>)}
              </Select>
            </Field>
          </div>
          <Field label="Description">
            <textarea className="input min-h-[84px]" value={ticketForm.description} onChange={(e) => setTicketForm({ ...ticketForm, description: e.target.value })} />
          </Field>
        </div>
      </Modal>
    </div>
  );
}

function Row({ label, value }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <dt className="text-slate-500">{label}</dt>
      <dd className="font-semibold text-slate-800 text-right">{value ?? '—'}</dd>
    </div>
  );
}
