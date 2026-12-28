import React, { useEffect, useState } from 'react';
import { Plus, Server, Activity, WifiOff, AlertTriangle, Users, Gauge } from 'lucide-react';
import { api, num, fmtDateTime } from '../lib/api';
import { Badge, Card, Field, Input, Modal, Progress, Select, Spinner, StatCard, SectionTitle } from '../components/ui';
import { useAuth } from '../context/AuthContext';

const BLANK = { name: '', city: 'Karachi', type: 'POP', capacity: 5, used: 0, status: 'online', uptime: 99.9, customers: 0 };

export default function Network() {
  const { user } = useAuth();
  const [nodes, setNodes] = useState(null);
  const [stats, setStats] = useState(null);
  const [modal, setModal] = useState(false);
  const [editing, setEditing] = useState(null);
  const [form, setForm] = useState(BLANK);
  const [err, setErr] = useState('');

  const load = () => {
    api.get('/network/nodes').then(setNodes).catch((e) => setErr(e.message));
    api.get('/network/stats').then(setStats).catch(() => {});
  };
  useEffect(() => { load(); }, []);

  const canEdit = ['admin', 'manager'].includes(user?.role);

  const openEdit = (n) => { setEditing(n); setForm({ ...n }); setModal(true); };
  const openNew = () => { setEditing(null); setForm(BLANK); setModal(true); };
  const save = async () => {
    try {
      if (editing) await api.put(`/network/nodes/${editing.id}`, form);
      else await api.post('/network/nodes', form);
      setModal(false); load();
    } catch (e) { setErr(e.message); }
  };
  const toggle = async (n) => {
    await api.put(`/network/nodes/${n.id}`, { status: n.status === 'online' ? 'offline' : 'online' });
    load();
  };

  if (!nodes || !stats) return <Spinner />;

  return (
    <div className="space-y-5 fade-in">
      <SectionTitle
        title="Network Operations"
        subtitle="Monitor POPs, core routers and backbone capacity."
        action={canEdit ? <button className="btn-primary btn-sm" onClick={openNew}><Plus size={14} /> Add node</button> : null}
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Nodes online" value={`${stats.online}/${stats.totalNodes}`} sub={`${stats.degraded} degraded · ${stats.offline} offline`} icon={Server} tone="brand" />
        <StatCard label="Avg uptime" value={`${stats.avgUptime}%`} sub="Last 30 days" icon={Activity} tone="emerald" />
        <StatCard label="Capacity used" value={`${stats.totalUsed} / ${stats.totalCapacity} Gbps`} sub={`${stats.utilization}% utilization`} icon={Gauge} tone="amber" />
        <StatCard label="Served customers" value={num(stats.totalCustomers)} sub="Across all nodes" icon={Users} tone="violet" />
      </div>

      {err && <Card className="p-4 text-sm text-rose-700">{err}</Card>}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {nodes.map((n) => {
          const pct = Math.round((n.used / n.capacity) * 100);
          const tone = n.status === 'offline' ? 'rose' : n.status === 'degraded' || pct > 80 ? 'amber' : 'emerald';
          return (
            <Card key={n.id} className="p-4">
              <div className="flex items-start justify-between">
                <div className="flex items-start gap-3">
                  <div className={`grid h-10 w-10 place-items-center rounded-lg ${n.status === 'online' ? 'bg-emerald-50 text-emerald-600' : n.status === 'degraded' ? 'bg-amber-50 text-amber-600' : 'bg-rose-50 text-rose-600'}`}>
                    {n.status === 'offline' ? <WifiOff size={18} /> : n.status === 'degraded' ? <AlertTriangle size={18} /> : <Server size={18} />}
                  </div>
                  <div>
                    <p className="font-semibold text-slate-800 leading-tight">{n.name}</p>
                    <p className="text-xs text-slate-500">{n.city} · {n.type}</p>
                  </div>
                </div>
                <Badge tone={n.status}>{n.status}</Badge>
              </div>

              <div className="mt-3">
                <div className="flex justify-between text-xs mb-1">
                  <span className="text-slate-500">Capacity</span>
                  <span className="font-semibold">{n.used} / {n.capacity} Gbps ({pct}%)</span>
                </div>
                <Progress value={pct} tone={tone} />
              </div>

              <div className="mt-3 grid grid-cols-2 gap-2 text-center">
                <div className="rounded-lg bg-slate-50 py-1.5"><p className="text-[10px] uppercase text-slate-500">Uptime</p><p className="text-sm font-bold">{n.uptime}%</p></div>
                <div className="rounded-lg bg-slate-50 py-1.5"><p className="text-[10px] uppercase text-slate-500">Customers</p><p className="text-sm font-bold">{num(n.customers)}</p></div>
              </div>

              <p className="mt-2 text-[11px] text-slate-400">Checked {fmtDateTime(n.lastCheck)}</p>
              {canEdit && (
                <div className="mt-2 flex gap-2">
                  <button className="btn-ghost btn-sm flex-1" onClick={() => openEdit(n)}>Configure</button>
                  <button className={`btn-sm flex-1 ${n.status === 'online' ? 'btn-danger' : 'btn-primary'}`} onClick={() => toggle(n)}>
                    {n.status === 'online' ? 'Take offline' : 'Bring online'}
                  </button>
                </div>
              )}
            </Card>
          );
        })}
      </div>

      <Modal open={modal} onClose={() => setModal(false)} title={editing ? 'Configure node' : 'Add network node'} width="max-w-xl"
        footer={<><button className="btn-ghost" onClick={() => setModal(false)}>Cancel</button><button className="btn-primary" onClick={save}>{editing ? 'Save' : 'Add node'}</button></>}>
        {err && <p className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2"><Field label="Node name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field></div>
          <Field label="City"><Input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></Field>
          <Field label="Type">
            <Select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value })}>
              {['POP', 'Core', 'Backbone'].map((t) => <option key={t}>{t}</option>)}
            </Select>
          </Field>
          <Field label="Capacity (Gbps)"><Input type="number" value={form.capacity} onChange={(e) => setForm({ ...form, capacity: e.target.value })} /></Field>
          <Field label="Used (Gbps)"><Input type="number" value={form.used} onChange={(e) => setForm({ ...form, used: e.target.value })} /></Field>
          <Field label="Status">
            <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
              {['online', 'degraded', 'offline'].map((s) => <option key={s}>{s}</option>)}
            </Select>
          </Field>
          <Field label="Uptime (%)"><Input type="number" step="0.01" value={form.uptime} onChange={(e) => setForm({ ...form, uptime: e.target.value })} /></Field>
        </div>
      </Modal>
    </div>
  );
}
