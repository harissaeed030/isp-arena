import React, { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { Printer, ArrowLeft } from 'lucide-react';
import { api, money, fmtDate } from '../lib/api';
import { Spinner } from '../components/ui';

export default function InvoicePrint() {
  const { id } = useParams();
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');

  useEffect(() => { api.get(`/invoices/${id}`).then(setData).catch((e) => setErr(e.message)); }, [id]);

  if (err) return <div className="p-8 text-rose-700">{err}</div>;
  if (!data) return <Spinner />;

  const { invoice, customer, plan, subscription, payments, settings } = data;
  const balance = invoice.amount - (invoice.paidAmount || 0);
  // Use the rate captured on the invoice when available. The company-wide
  // taxRate is only a fallback for older invoices without that field.
  const taxRate = Number(invoice.taxPercent ?? settings.taxRate ?? 0);
  const effectiveTaxRate = Number.isFinite(taxRate) ? taxRate : 0;
  const tax = Math.round(invoice.amount - invoice.amount / (1 + effectiveTaxRate / 100));
  const subtotal = invoice.amount - tax;

  return (
    <div className="min-h-screen bg-slate-100 py-8 print:bg-white print:py-0">
      <div className="mx-auto max-w-3xl px-4 print:max-w-none print:px-0">
        <div className="mb-4 flex items-center justify-between print:hidden">
          <Link to="/billing" className="btn-ghost btn-sm"><ArrowLeft size={14} /> Back to billing</Link>
          <button className="btn-primary btn-sm" onClick={() => window.print()}><Printer size={14} /> Print / Save PDF</button>
        </div>

        <div className="rounded-xl bg-white p-8 shadow-card print:rounded-none print:p-10 print:shadow-none">
          <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-200 pb-6">
            <div>
              <h1 className="text-2xl font-extrabold text-slate-900">{settings.companyName}</h1>
              <p className="text-sm text-slate-500">{settings.tagline}</p>
              <p className="mt-2 max-w-xs text-xs text-slate-500">{settings.address}</p>
              <p className="text-xs text-slate-500">{settings.supportEmail} · {settings.supportPhone}</p>
            </div>
            <div className="text-right">
              <p className="text-xs font-bold uppercase tracking-widest text-slate-400">Invoice</p>
              <p className="font-mono text-sm font-semibold text-slate-800">{invoice.id}</p>
              <p className="mt-2 text-xs text-slate-500">Issued {fmtDate(invoice.issueDate)}</p>
              <p className="text-xs text-slate-500">Due {fmtDate(invoice.dueDate)}</p>
              <span className={`mt-2 inline-block rounded-full px-2.5 py-1 text-[11px] font-bold uppercase ${invoice.status === 'paid' ? 'bg-emerald-100 text-emerald-700' : invoice.status === 'overdue' ? 'bg-rose-100 text-rose-700' : 'bg-amber-100 text-amber-700'}`}>
                {invoice.status}
              </span>
            </div>
          </div>

          <div className="grid gap-6 py-6 sm:grid-cols-2">
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Billed to</p>
              <p className="mt-1 font-semibold text-slate-900">{customer?.name}</p>
              <p className="text-sm text-slate-600">{customer?.email}</p>
              <p className="text-sm text-slate-600">{customer?.phone}</p>
              <p className="mt-1 text-sm text-slate-600">{customer?.address || `${customer?.area}, ${customer?.city}`}</p>
              <p className="mt-1 font-mono text-xs text-slate-400">{customer?.id}</p>
            </div>
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Service details</p>
              <p className="mt-1 text-sm text-slate-700">{plan?.name}</p>
              <p className="text-xs text-slate-500">{plan?.speed} Mbps down / {plan?.upload} Mbps up</p>
              <p className="text-xs text-slate-500">Billing period: {invoice.month}</p>
              {subscription && <p className="text-xs text-slate-500">Connection IP {subscription.ipAddress}</p>}
            </div>
          </div>

          <table className="w-full">
            <thead>
              <tr className="border-y border-slate-200 bg-slate-50">
                <th className="px-3 py-2 text-left text-[11px] font-bold uppercase text-slate-500">Description</th>
                <th className="px-3 py-2 text-right text-[11px] font-bold uppercase text-slate-500">Period</th>
                <th className="px-3 py-2 text-right text-[11px] font-bold uppercase text-slate-500">Amount</th>
              </tr>
            </thead>
            <tbody>
              <tr className="border-b border-slate-100">
                <td className="px-3 py-3 text-sm text-slate-700">{plan?.name} — monthly subscription</td>
                <td className="px-3 py-3 text-right text-sm text-slate-500">{invoice.month}</td>
                <td className="px-3 py-3 text-right text-sm font-semibold">{money(subtotal)}</td>
              </tr>
              <tr className="border-b border-slate-100">
                <td className="px-3 py-3 text-sm text-slate-700">Tax ({effectiveTaxRate}%)</td>
                <td className="px-3 py-3" />
                <td className="px-3 py-3 text-right text-sm font-semibold">{money(tax)}</td>
              </tr>
            </tbody>
          </table>

          <div className="mt-4 ml-auto w-full max-w-xs space-y-1.5 text-sm">
            <div className="flex justify-between"><span className="text-slate-500">Subtotal</span><span className="font-medium">{money(subtotal)}</span></div>
            <div className="flex justify-between"><span className="text-slate-500">Tax</span><span className="font-medium">{money(tax)}</span></div>
            <div className="flex justify-between border-t border-slate-200 pt-1.5"><span className="font-semibold text-slate-700">Total</span><span className="font-extrabold">{money(invoice.amount)}</span></div>
            <div className="flex justify-between"><span className="text-slate-500">Paid</span><span className="font-medium text-emerald-600">{money(invoice.paidAmount)}</span></div>
            <div className="flex justify-between rounded-lg bg-slate-50 px-2 py-1.5"><span className="font-bold text-slate-700">Balance due</span><span className="font-extrabold text-slate-900">{money(balance)}</span></div>
          </div>

          {payments.length > 0 && (
            <div className="mt-6">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Payments received</p>
              <ul className="mt-1 space-y-1">
                {payments.map((p) => (
                  <li key={p.id} className="flex justify-between text-xs text-slate-600">
                    <span>{fmtDate(p.date)} · {p.method} · {p.reference}</span>
                    <span className="font-semibold">{money(p.amount)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <p className="mt-8 border-t border-slate-200 pt-4 text-center text-[11px] text-slate-400">
            Thank you for your business. For billing queries contact {settings.supportEmail} or call {settings.supportPhone}.
          </p>
        </div>
      </div>
    </div>
  );
}
