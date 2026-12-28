import React, { useEffect, useState } from 'react';
import {
  BarChart, Bar, LineChart, Line, PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Legend,
} from 'recharts';
import { Download, TrendingUp, Users, Wallet, Percent } from 'lucide-react';
import { api, money, num } from '../lib/api';
import { Card, Spinner, SectionTitle, StatCard, Badge } from '../components/ui';

const COLORS = ['#3366ff', '#8b5cf6', '#10b981', '#f59e0b', '#ef4444', '#06b6d4', '#ec4899', '#84cc16'];

export default function Reports() {
  const [d, setD] = useState(null);
  const [err, setErr] = useState('');

  useEffect(() => { api.get('/reports').then(setD).catch((e) => setErr(e.message)); }, []);

  if (err) return <Card className="p-6 text-rose-700">{err}</Card>;
  if (!d) return <Spinner />;

  const paymentData = Object.entries(d.paymentMethods).map(([method, amount]) => ({ method, amount }));
  const ticketData = Object.entries(d.ticketByCategory).map(([category, count]) => ({ category, count }));

  const exportReport = () => {
    const lines = [
      'ISP ARENA — Business Report', `Generated: ${new Date().toISOString()}`,
      '', `MRR: ${d.mrr}`, `ARPU: ${d.arpu}`, `Active subscribers: ${d.activeCount}`, `Churn rate: ${d.churnRate}%`,
      '', 'Revenue by month:', 'month,billed,collected,overdue', ...d.revenueByMonth.map((r) => `${r.month},${r.billed},${r.collected},${r.overdue}`),
      '', 'Revenue by plan:', 'plan,customers,revenue', ...d.revenueByPlan.map((r) => `${r.plan},${r.customers},${r.revenue}`),
      '', 'Revenue by city:', 'city,revenue', ...d.cityRevenue.map((r) => `${r.city},${r.revenue}`),
    ].join('\n');
    const blob = new Blob([lines], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'isp-report.csv'; a.click();
  };

  return (
    <div className="space-y-5 fade-in">
      <SectionTitle
        title="Business Reports"
        subtitle="Revenue, churn, ARPU and support performance analytics."
        action={<button className="btn-primary btn-sm" onClick={exportReport}><Download size={14} /> Export report</button>}
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Monthly recurring revenue" value={money(d.mrr)} icon={Wallet} tone="emerald" />
        <StatCard label="ARPU" value={money(d.arpu)} sub="Average revenue per user" icon={TrendingUp} tone="brand" />
        <StatCard label="Active subscribers" value={num(d.activeCount)} icon={Users} tone="violet" />
        <StatCard label="Churn rate" value={`${d.churnRate}%`} sub={`${d.churned} churned accounts`} icon={Percent} tone="rose" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <h3 className="font-bold">Revenue vs collections</h3>
          <p className="text-xs text-slate-500 mb-3">Last 6 months · collection rate {d.collectionRate}%</p>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={d.revenueByMonth} margin={{ left: -14, right: 6 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#eef2f7" vertical={false} />
                <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} tickFormatter={(v) => `${v / 1000}k`} />
                <Tooltip formatter={(v) => money(v)} contentStyle={{ borderRadius: 10, fontSize: 12 }} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="billed" name="Billed" fill="#3366ff" radius={[4, 4, 0, 0]} />
                <Bar dataKey="collected" name="Collected" fill="#10b981" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card className="p-5">
          <h3 className="font-bold">Revenue by plan</h3>
          <p className="text-xs text-slate-500 mb-3">Top performing packages</p>
          <div className="space-y-2">
            {d.revenueByPlan.slice(0, 8).map((p, i) => (
              <div key={p.plan} className="flex items-center gap-3">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: COLORS[i % COLORS.length] }} />
                <span className="w-36 truncate text-sm text-slate-700">{p.plan}</span>
                <div className="h-2 flex-1 overflow-hidden rounded-full bg-slate-100">
                  <div className="h-full rounded-full" style={{ width: `${(p.revenue / d.revenueByPlan[0].revenue) * 100}%`, background: COLORS[i % COLORS.length] }} />
                </div>
                <span className="w-24 text-right text-sm font-semibold">{money(p.revenue)}</span>
                <Badge tone="open">{p.customers}</Badge>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="p-5">
          <h3 className="font-bold">Payment methods</h3>
          <p className="text-xs text-slate-500 mb-2">Collections by channel</p>
          <div className="h-52">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={paymentData} dataKey="amount" nameKey="method" innerRadius={40} outerRadius={72} paddingAngle={2}>
                  {paymentData.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                </Pie>
                <Tooltip formatter={(v) => money(v)} contentStyle={{ borderRadius: 10, fontSize: 12 }} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card className="p-5">
          <h3 className="font-bold">Revenue by city</h3>
          <p className="text-xs text-slate-500 mb-2">Geographic distribution</p>
          <div className="h-52">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={d.cityRevenue.slice(0, 6)} layout="vertical" margin={{ left: 10, right: 10 }}>
                <XAxis type="number" hide />
                <YAxis type="category" dataKey="city" tick={{ fontSize: 11, fill: '#64748b' }} width={80} axisLine={false} tickLine={false} />
                <Tooltip formatter={(v) => money(v)} contentStyle={{ borderRadius: 10, fontSize: 12 }} />
                <Bar dataKey="revenue" fill="#8b5cf6" radius={[0, 4, 4, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card className="p-5">
          <h3 className="font-bold">Support load</h3>
          <p className="text-xs text-slate-500 mb-2">Tickets by category</p>
          <div className="h-52">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={ticketData} margin={{ left: -22, right: 6 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#eef2f7" vertical={false} />
                <XAxis dataKey="category" tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={{ borderRadius: 10, fontSize: 12 }} />
                <Bar dataKey="count" fill="#06b6d4" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>
      </div>

      <Card className="overflow-hidden">
        <div className="px-5 py-4"><h3 className="font-bold">Monthly financial summary</h3></div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-slate-50"><tr><th className="th">Month</th><th className="th">Billed</th><th className="th">Collected</th><th className="th">Outstanding</th><th className="th">Overdue invoices</th></tr></thead>
            <tbody>
              {d.revenueByMonth.map((r) => (
                <tr key={r.month} className="row">
                  <td className="td font-semibold">{r.month}</td>
                  <td className="td">{money(r.billed)}</td>
                  <td className="td text-emerald-700">{money(r.collected)}</td>
                  <td className="td text-rose-600">{money(r.billed - r.collected)}</td>
                  <td className="td">{r.overdue}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
