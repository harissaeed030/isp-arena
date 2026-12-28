import React, { useEffect, useState } from 'react';
import {
  Wifi, ReceiptText, LifeBuoy, Gauge, LogOut, ShieldCheck, Download, ArrowUpRight, CreditCard, Send, CheckCircle2,
} from 'lucide-react';
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { api, money, fmtDate, fmtDateTime, initials } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { Badge, Card, Modal, Field, Input, Select, Spinner, Progress, EmptyState } from '../components/ui';

export default function Portal() {
  const { user, logout } = useAuth();
  const [d, setD] = useState(null);
  const [tab, setTab] = useState('overview');
  const [payModal, setPayModal] = useState(null);
  const [method, setMethod] = useState('JazzCash');
  const [ticketModal, setTicketModal] = useState(false);
  const [ticket, setTicket] = useState({ subject: '', category: 'General', description: '' });
  const [openTicket, setOpenTicket] = useState(null);
  const [reply, setReply] = useState('');
  const [err, setErr] = useState('');

  const load = () => api.get('/portal/me').then(setD).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);

  if (err) return <Card className="p-6 text-rose-700">{err}</Card>;
  if (!d) return <div className="min-h-screen grid place-items-center bg-slate-50"><Spinner label="Loading your account…" /></div>;

  const { customer, invoices, tickets, usage, subscription, plan } = d;
  const outstanding = invoices.reduce((s, i) => s + (i.amount - (i.paidAmount || 0)), 0);
  const thisMonthInv = invoices.find((i) => i.month === new Date().toISOString().slice(0, 7)) || invoices[0];
  const capPct = plan?.dataCap > 0 ? Math.min(100, Math.round(((usage?.totalDownload || 0) / plan.dataCap) * 100)) : 0;

  const pay = async () => {
    await api.post('/portal/pay', { invoiceId: payModal.id, method });
    setPayModal(null); load();
  };
  const createTicket = async () => {
    await api.post('/portal/tickets', ticket);
    setTicketModal(false); setTicket({ subject: '', category: 'General', description: '' }); load();
  };
  const sendReply = async () => {
    if (!reply.trim()) return;
    const updated = await api.post(`/tickets/${openTicket.id}/message`, { text: reply });
    setOpenTicket(updated); setReply(''); load();
  };

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Header */}
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-5xl items-center gap-3 px-4">
          <div className="grid h-9 w-9 place-items-center rounded-lg bg-ink-900 text-white"><ShieldCheck size={18} /></div>
          <div>
            <p className="text-sm font-extrabold tracking-wide">ISP ARENA</p>
            <p className="text-[11px] text-slate-500">Customer Portal</p>
          </div>
          <div className="ml-auto flex items-center gap-3">
            <div className="hidden items-center gap-2 sm:flex">
              <div className="grid h-8 w-8 place-items-center rounded-full bg-brand-600 text-xs font-bold text-white">{initials(customer.name)}</div>
              <div>
                <p className="text-xs font-semibold text-slate-800">{customer.name}</p>
                <p className="text-[11px] text-slate-500 font-mono">{customer.id}</p>
              </div>
            </div>
            <button onClick={logout} className="btn-ghost btn-sm"><LogOut size={14} /> Sign out</button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-5 px-4 py-6 fade-in">
        {/* Hero */}
        <Card className="overflow-hidden">
          <div className="relative bg-ink-900 p-6 text-white">
            <div className="absolute -right-16 -top-16 h-56 w-56 rounded-full bg-brand-600/30 blur-3xl" />
            <div className="relative flex flex-wrap items-start justify-between gap-4">
              <div>
                <p className="text-sm text-slate-300">Welcome back,</p>
                <h1 className="text-2xl font-extrabold">{customer.name.split(' ')[0]} 👋</h1>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Badge tone={customer.status}>{customer.status}</Badge>
                  <Badge tone="open">{plan?.name}</Badge>
                  <span className="text-xs text-slate-300">{plan?.speed} Mbps down · {plan?.upload} Mbps up</span>
                </div>
              </div>
              <div className="text-right">
                <p className="text-xs uppercase tracking-wide text-slate-400">Amount due</p>
                <p className={`text-3xl font-extrabold ${outstanding > 0 ? 'text-amber-300' : 'text-emerald-300'}`}>{money(outstanding)}</p>
                {thisMonthInv && thisMonthInv.status !== 'paid' && (
                  <button className="btn-primary btn-sm mt-2" onClick={() => setPayModal(thisMonthInv)}>
                    <CreditCard size={14} /> Pay now
                  </button>
                )}
              </div>
            </div>
          </div>
          <div className="grid grid-cols-2 divide-x divide-slate-100 sm:grid-cols-4">
            {[
              ['Router', subscription?.routerModel],
              ['IP address', subscription?.ipAddress],
              ['Connection', fmtDate(subscription?.installDate)],
              ['Data used', `${usage?.totalDownload ?? 0} GB`],
            ].map(([label, value]) => (
              <div key={label} className="px-4 py-3">
                <p className="text-[11px] uppercase tracking-wide text-slate-500">{label}</p>
                <p className="truncate text-sm font-semibold text-slate-800">{value || '—'}</p>
              </div>
            ))}
          </div>
        </Card>

        {/* Tabs */}
        <div className="flex gap-1 overflow-x-auto border-b border-slate-200">
          {[['overview', 'Overview', Gauge], ['invoices', 'Invoices', ReceiptText], ['tickets', 'Support', LifeBuoy]].map(([k, label, Icon]) => (
            <button key={k} onClick={() => setTab(k)}
              className={`-mb-px inline-flex items-center gap-1.5 whitespace-nowrap border-b-2 px-4 py-2.5 text-sm font-semibold ${tab === k ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-700'}`}>
              <Icon size={15} /> {label}
            </button>
          ))}
        </div>

        {tab === 'overview' && (
          <div className="grid gap-4 md:grid-cols-2">
            <Card className="p-5">
              <div className="flex items-center gap-2"><Wifi size={16} className="text-brand-600" /><h3 className="font-bold">Your plan</h3></div>
              <p className="mt-2 text-lg font-extrabold">{plan?.name}</p>
              <p className="text-sm text-slate-500">{money(plan?.price)}/month · {plan?.dataCap === -1 ? 'Unlimited data' : `${plan?.dataCap} GB cap`}</p>
              <ul className="mt-3 space-y-1.5">
                {(plan?.features || []).map((f) => (
                  <li key={f} className="flex items-start gap-2 text-xs text-slate-600"><CheckCircle2 size={13} className="mt-0.5 shrink-0 text-emerald-500" /> {f}</li>
                ))}
              </ul>
              <button className="btn-ghost btn-sm mt-3 w-full" onClick={() => setTicketModal(true)}><ArrowUpRight size={14} /> Request plan upgrade</button>
            </Card>

            <Card className="p-5">
              <div className="flex items-center gap-2"><Gauge size={16} className="text-brand-600" /><h3 className="font-bold">Usage this cycle</h3></div>
              <p className="mt-2 text-3xl font-extrabold">{usage?.totalDownload ?? 0}<span className="text-base font-medium text-slate-400"> GB</span></p>
              <p className="text-xs text-slate-500">{usage?.totalUpload ?? 0} GB uploaded</p>
              {plan?.dataCap > 0 ? (
                <div className="mt-3">
                  <div className="mb-1 flex justify-between text-xs"><span className="text-slate-500">Cap utilization</span><span className="font-semibold">{capPct}%</span></div>
                  <Progress value={capPct} tone={capPct > 90 ? 'rose' : capPct > 70 ? 'amber' : 'emerald'} />
                </div>
              ) : <p className="mt-2 text-xs font-semibold text-emerald-600">Unlimited — no cap on your plan</p>}
              <div className="mt-4 h-32">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={usage?.weekly || []} margin={{ left: -26, right: 4 }}>
                    <defs><linearGradient id="pg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#3366ff" stopOpacity={0.3} /><stop offset="100%" stopColor="#3366ff" stopOpacity={0} /></linearGradient></defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#eef2f7" vertical={false} />
                    <XAxis dataKey="week" tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} />
                    <Tooltip contentStyle={{ borderRadius: 10, fontSize: 12 }} />
                    <Area type="monotone" dataKey="download" stroke="#3366ff" fill="url(#pg)" strokeWidth={2} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </Card>

            <Card className="p-5 md:col-span-2">
              <h3 className="font-bold">Recent activity</h3>
              <div className="mt-2 divide-y divide-slate-100">
                {invoices.slice(0, 3).map((i) => (
                  <div key={i.id} className="flex items-center justify-between py-2 text-sm">
                    <div>
                      <p className="font-medium">Invoice {i.month}</p>
                      <p className="text-xs text-slate-500">Due {fmtDate(i.dueDate)}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">{money(i.amount)}</span>
                      <Badge tone={i.status}>{i.status}</Badge>
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          </div>
        )}

        {tab === 'invoices' && (
          <Card className="overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-slate-50"><tr><th className="th">Month</th><th className="th">Issued</th><th className="th">Due</th><th className="th">Amount</th><th className="th">Status</th><th className="th text-right">Action</th></tr></thead>
                <tbody>
                  {invoices.map((i) => (
                    <tr key={i.id} className="row">
                      <td className="td font-semibold">{i.month}</td>
                      <td className="td text-xs text-slate-500">{fmtDate(i.issueDate)}</td>
                      <td className="td text-xs text-slate-500">{fmtDate(i.dueDate)}</td>
                      <td className="td font-semibold">{money(i.amount)}</td>
                      <td className="td"><Badge tone={i.status}>{i.status}</Badge></td>
                      <td className="td text-right">
                        {i.status !== 'paid'
                          ? <button className="btn-primary btn-sm" onClick={() => setPayModal(i)}>Pay {money(i.amount - (i.paidAmount || 0))}</button>
                          : <button className="btn-ghost btn-sm" onClick={() => alert(`Receipt for ${i.month}: ${money(i.paidAmount)} paid via ${i.method}`)}><Download size={13} /> Receipt</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}

        {tab === 'tickets' && (
          <div className="space-y-4">
            <div className="flex justify-end"><button className="btn-primary btn-sm" onClick={() => setTicketModal(true)}><LifeBuoy size={14} /> New ticket</button></div>
            {tickets.length === 0 ? <Card><EmptyState title="No support tickets" subtitle="Open a ticket and our team will get back to you." /></Card> : (
              <Card className="divide-y divide-slate-100">
                {tickets.map((t) => (
                  <button key={t.id} onClick={() => setOpenTicket(t)} className="flex w-full items-center gap-3 px-5 py-3.5 text-left hover:bg-slate-50">
                    <div className="grid h-9 w-9 place-items-center rounded-lg bg-brand-50 text-brand-600"><LifeBuoy size={16} /></div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold text-slate-800">{t.subject}</p>
                      <p className="text-xs text-slate-500">{t.category} · {fmtDate(t.createdAt)}</p>
                    </div>
                    <Badge tone={t.priority}>{t.priority}</Badge>
                    <Badge tone={t.status}>{t.status}</Badge>
                  </button>
                ))}
              </Card>
            )}
          </div>
        )}
      </main>

      <Modal open={!!payModal} onClose={() => setPayModal(null)} title="Pay invoice"
        footer={<><button className="btn-ghost" onClick={() => setPayModal(null)}>Cancel</button><button className="btn-primary" onClick={pay}>Confirm payment</button></>}>
        {payModal && (
          <div className="space-y-3">
            <div className="rounded-lg bg-slate-50 p-3">
              <div className="flex justify-between text-sm"><span className="text-slate-500">Invoice</span><span className="font-mono text-xs">{payModal.id}</span></div>
              <div className="flex justify-between text-sm mt-1"><span className="text-slate-500">Month</span><span className="font-semibold">{payModal.month}</span></div>
              <div className="flex justify-between text-sm mt-1"><span className="text-slate-500">Amount</span><span className="font-extrabold text-brand-700">{money(payModal.amount - (payModal.paidAmount || 0))}</span></div>
            </div>
            <Field label="Payment method">
              <Select value={method} onChange={(e) => setMethod(e.target.value)}>
                {['JazzCash', 'EasyPaisa', 'Card', 'Bank Transfer'].map((m) => <option key={m}>{m}</option>)}
              </Select>
            </Field>
            <p className="text-xs text-slate-400">Demo payment — no real transaction is processed.</p>
          </div>
        )}
      </Modal>

      <Modal open={ticketModal} onClose={() => setTicketModal(false)} title="New support ticket"
        footer={<><button className="btn-ghost" onClick={() => setTicketModal(false)}>Cancel</button><button className="btn-primary" onClick={createTicket}>Submit ticket</button></>}>
        <div className="space-y-3">
          <Field label="Subject"><Input value={ticket.subject} onChange={(e) => setTicket({ ...ticket, subject: e.target.value })} placeholder="e.g. Slow speed in the evening" /></Field>
          <Field label="Category">
            <Select value={ticket.category} onChange={(e) => setTicket({ ...ticket, category: e.target.value })}>
              {['General', 'Speed', 'Outage', 'Billing', 'Hardware', 'Sales'].map((c) => <option key={c}>{c}</option>)}
            </Select>
          </Field>
          <Field label="Description">
            <textarea className="input min-h-[90px]" value={ticket.description} onChange={(e) => setTicket({ ...ticket, description: e.target.value })} />
          </Field>
        </div>
      </Modal>

      <Modal open={!!openTicket} onClose={() => setOpenTicket(null)} title={openTicket?.subject || ''} width="max-w-xl"
        footer={<button className="btn-ghost" onClick={() => setOpenTicket(null)}>Close</button>}>
        {openTicket && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <Badge tone={openTicket.status}>{openTicket.status}</Badge>
              <Badge tone={openTicket.priority}>{openTicket.priority}</Badge>
              <span className="text-xs text-slate-500">{openTicket.category}</span>
            </div>
            <div className="max-h-56 space-y-2 overflow-y-auto rounded-lg bg-slate-50 p-3">
              {(openTicket.messages || []).map((m, i) => (
                <div key={i} className={`rounded-lg px-3 py-2 text-sm ${m.from === 'customer' ? 'bg-white border border-slate-200' : 'bg-brand-50 text-brand-900'}`}>
                  <p className="text-[10px] font-bold uppercase text-slate-400">{m.from === 'customer' ? 'You' : 'Support'}</p>
                  <p>{m.text}</p>
                  <p className="mt-1 text-[10px] text-slate-400">{fmtDateTime(m.date)}</p>
                </div>
              ))}
            </div>
            <div className="flex gap-2">
              <Input value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Reply…" onKeyDown={(e) => e.key === 'Enter' && sendReply()} />
              <button className="btn-primary" onClick={sendReply}><Send size={15} /></button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
