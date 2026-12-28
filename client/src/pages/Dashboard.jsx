import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AreaChart, Area, BarChart, Bar, PieChart, Pie, Cell, XAxis, YAxis, CartesianGrid,
  Tooltip, ResponsiveContainer, Legend,
} from 'recharts';
import {
  Users, Wallet, ReceiptText, LifeBuoy, Activity, AlertTriangle, ServerCrash, TrendingUp, Boxes, Target, Wrench,
} from 'lucide-react';
import { api, money, num, fmtDate } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { Card, StatCard, Badge, Spinner, Progress, SectionTitle } from '../components/ui';

const COLORS = ['#3366ff', '#8b5cf6', '#10b981', '#f59e0b', '#ef4444', '#06b6d4', '#ec4899', '#84cc16'];

function RoleFocus({ role }) {
  const [items, setItems] = useState(null);
  useEffect(() => {
    const url = role === 'technician' ? '/jobs?status=scheduled&limit=5' : '/tickets?status=open&limit=5';
    api.get(url).then((r) => setItems(r.items)).catch(() => setItems([]));
  }, [role]);
  if (!items) return null;
  const isTech = role === 'technician';
  return (
    <Card className="p-5">
      <div className="mb-3 flex items-center gap-2">
        {isTech ? <Wrench size={16} className="text-brand-600" /> : <LifeBuoy size={16} className="text-brand-600" />}
        <h3 className="font-bold">{isTech ? 'My scheduled jobs' : 'Tickets waiting on support'}</h3>
        <Link to={isTech ? '/jobs' : '/tickets'} className="ml-auto text-xs font-semibold text-brand-600 hover:underline">Open queue</Link>
      </div>
      {items.length === 0 ? (
        <p className="py-4 text-center text-sm text-slate-500">{isTech ? 'No jobs scheduled — you are all caught up.' : 'No open tickets. Nice work.'}</p>
      ) : (
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {items.map((i) => (
            <div key={i.id} className="flex items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{isTech ? i.title : i.subject}</p>
                <p className="text-xs text-slate-500">
                  {isTech ? `${i.type} · ${fmtDate(i.date)}` : `${i.customer?.name || '—'} · ${i.category}`}
                </p>
              </div>
              <Badge tone={i.priority}>{i.priority}</Badge>
              {!isTech && <Badge tone={i.status}>{i.status}</Badge>}
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get('/dashboard').then(setData).catch((e) => setError(e.message));
  }, []);

  if (error) return <Card className="p-6 text-rose-700">{error}</Card>;
  if (!data) return <Spinner />;
  const { kpis, revenueTrend, bandwidth, planDist, cityDist, recentInvoices, recentTickets, outages } = data;

  return (
    <div className="space-y-6 fade-in">
      <SectionTitle
        title="Overview"
        subtitle="Live snapshot of subscribers, revenue and network health."
        action={<Link to="/reports" className="btn-ghost btn-sm"><TrendingUp size={14} /> Full reports</Link>}
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Active subscribers" value={num(kpis.activeCustomers)} sub={`${kpis.totalCustomers} total accounts`} icon={Users} tone="brand" />
        <StatCard label="Monthly recurring revenue" value={money(kpis.mrr)} sub={`${kpis.collectionRate}% of this month's bills collected`} icon={Wallet} tone="emerald" />
        <StatCard label="Outstanding / overdue" value={money(kpis.overdueAmount)} sub={`${kpis.overdueCount} overdue invoices`} icon={ReceiptText} tone="amber" />
        <StatCard label="Open tickets" value={num(kpis.openTickets)} sub={`${kpis.criticalTickets} critical`} icon={LifeBuoy} tone="rose" />
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Open leads" value={num(kpis.openLeads)} sub={`${money(kpis.pipelineValue)} pipeline`} icon={Target} tone="violet" />
        <StatCard label="Net profit (month)" value={money(kpis.netProfit)} sub={`${money(kpis.monthExpenses)} expenses`} icon={TrendingUp} tone={kpis.netProfit >= 0 ? 'emerald' : 'rose'} />
        <StatCard label="Low stock items" value={num(kpis.lowStock)} sub="At or below reorder level" icon={Boxes} tone="amber" />
        <StatCard label="Collected this month" value={money(kpis.collected)} sub={`of ${money(kpis.billed)} billed`} icon={Wallet} tone="sky" />
      </div>

      {['support', 'technician'].includes(user?.role) && <RoleFocus role={user.role} />}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="p-5 lg:col-span-2">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h3 className="font-bold text-slate-900">Revenue trend</h3>
              <p className="text-xs text-slate-500">Billed vs collected — last 6 months</p>
            </div>
            <Badge tone="active">{kpis.collectionRate}% collection</Badge>
          </div>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={revenueTrend} margin={{ left: -12, right: 8, top: 4 }}>
                <defs>
                  <linearGradient id="gBill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#3366ff" stopOpacity={0.35} />
                    <stop offset="100%" stopColor="#3366ff" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="gColl" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#10b981" stopOpacity={0.35} />
                    <stop offset="100%" stopColor="#10b981" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#eef2f7" vertical={false} />
                <XAxis dataKey="month" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} tickFormatter={(v) => `${v / 1000}k`} />
                <Tooltip formatter={(v) => money(v)} contentStyle={{ borderRadius: 10, border: '1px solid #e2e8f0', fontSize: 12 }} />
                <Legend wrapperStyle={{ fontSize: 12 }} />
                <Area type="monotone" dataKey="billed" name="Billed" stroke="#3366ff" strokeWidth={2} fill="url(#gBill)" />
                <Area type="monotone" dataKey="collected" name="Collected" stroke="#10b981" strokeWidth={2} fill="url(#gColl)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <Card className="p-5">
          <h3 className="font-bold text-slate-900">Plan mix</h3>
          <p className="text-xs text-slate-500">Active subscribers by plan</p>
          <div className="h-52 mt-2">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie data={planDist} dataKey="count" nameKey="name" innerRadius={45} outerRadius={78} paddingAngle={2}>
                  {planDist.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                </Pie>
                <Tooltip contentStyle={{ borderRadius: 10, fontSize: 12 }} />
              </PieChart>
            </ResponsiveContainer>
          </div>
          <div className="mt-2 space-y-1.5 max-h-28 overflow-y-auto">
            {planDist.slice(0, 5).map((p, i) => (
              <div key={p.name} className="flex items-center gap-2 text-xs">
                <span className="h-2 w-2 rounded-full" style={{ background: COLORS[i % COLORS.length] }} />
                <span className="flex-1 truncate text-slate-600">{p.name}</span>
                <span className="font-semibold text-slate-800">{p.count}</span>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="p-5 lg:col-span-2">
          <div className="mb-4 flex items-center justify-between">
            <h3 className="font-bold text-slate-900">Network utilization by node</h3>
            <Link to="/network" className="text-xs font-semibold text-brand-600 hover:underline">View network</Link>
          </div>
          <div className="h-56">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={bandwidth} margin={{ left: -20, right: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#eef2f7" vertical={false} />
                <XAxis dataKey="name" tick={{ fontSize: 10, fill: '#64748b' }} axisLine={false} tickLine={false} interval={0} angle={-18} textAnchor="end" height={50} />
                <YAxis tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} unit="G" />
                <Tooltip contentStyle={{ borderRadius: 10, fontSize: 12 }} formatter={(v, n) => [n === 'used' ? `${v} Gbps` : `${v} Gbps`, n === 'used' ? 'Used' : 'Capacity']} />
                <Bar dataKey="capacity" fill="#e2e8f0" radius={[4, 4, 0, 0]} />
                <Bar dataKey="used" fill="#3366ff" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Card>

        <div className="space-y-4">
          <Card className="p-5">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900">Network health</h3>
              <Activity size={16} className="text-emerald-500" />
            </div>
            <div className="mt-3 space-y-3">
              <Row label="Avg uptime" value={`${kpis.avgUptime}%`} />
              <div>
                <div className="flex justify-between text-xs mb-1"><span className="text-slate-500">Backbone utilization</span><span className="font-semibold">{kpis.utilization}%</span></div>
                <Progress value={kpis.utilization} tone={kpis.utilization > 80 ? 'rose' : kpis.utilization > 65 ? 'amber' : 'emerald'} />
              </div>
              <Row label="Capacity" value={`${kpis.totalUsed} / ${kpis.totalCapacity} Gbps`} />
            </div>
          </Card>
          <Card className="p-5">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900">Active alerts</h3>
              <AlertTriangle size={16} className="text-amber-500" />
            </div>
            {outages.length === 0 ? (
              <p className="mt-3 text-sm text-emerald-600">All nodes operational ✅</p>
            ) : (
              <div className="mt-3 space-y-2">
                {outages.map((o) => (
                  <div key={o.id} className="flex items-center gap-2 rounded-lg bg-slate-50 px-2.5 py-2">
                    <ServerCrash size={14} className={o.status === 'offline' ? 'text-rose-500' : 'text-amber-500'} />
                    <span className="flex-1 truncate text-xs font-medium text-slate-700">{o.name}</span>
                    <Badge tone={o.status}>{o.status}</Badge>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <div className="flex items-center justify-between px-5 py-4">
            <h3 className="font-bold text-slate-900">Recent invoices</h3>
            <Link to="/billing" className="text-xs font-semibold text-brand-600 hover:underline">All invoices</Link>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50"><tr><th className="th">Invoice</th><th className="th">Customer</th><th className="th">Amount</th><th className="th">Status</th></tr></thead>
              <tbody>
                {recentInvoices.map((i) => (
                  <tr key={i.id} className="row">
                    <td className="td font-mono text-xs">{i.id.slice(0, 14)}</td>
                    <td className="td">{i.customer?.name || '—'}</td>
                    <td className="td font-semibold">{money(i.amount)}</td>
                    <td className="td"><Badge tone={i.status}>{i.status}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <Card>
          <div className="flex items-center justify-between px-5 py-4">
            <h3 className="font-bold text-slate-900">Latest tickets</h3>
            <Link to="/tickets" className="text-xs font-semibold text-brand-600 hover:underline">All tickets</Link>
          </div>
          <div className="divide-y divide-slate-100">
            {recentTickets.map((t) => (
              <div key={t.id} className="flex items-center gap-3 px-5 py-3">
                <div className="grid h-8 w-8 place-items-center rounded-lg bg-brand-50 text-brand-600"><LifeBuoy size={15} /></div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-slate-800">{t.subject}</p>
                  <p className="text-xs text-slate-500">{t.customer?.name} · {fmtDate(t.createdAt)}</p>
                </div>
                <Badge tone={t.priority}>{t.priority}</Badge>
                <Badge tone={t.status}>{t.status}</Badge>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <Card className="p-5">
        <h3 className="font-bold text-slate-900">Subscribers by city</h3>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {cityDist.slice(0, 8).map((c) => (
            <div key={c.city} className="rounded-lg border border-slate-100 p-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-slate-700">{c.city}</span>
                <span className="text-sm font-bold text-brand-600">{c.count}</span>
              </div>
              <div className="mt-2"><Progress value={(c.count / cityDist[0].count) * 100} /></div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

function Row({ label, value }) {
  return (
    <div className="flex items-center justify-between text-sm">
      <span className="text-slate-500">{label}</span>
      <span className="font-semibold text-slate-800">{value}</span>
    </div>
  );
}
