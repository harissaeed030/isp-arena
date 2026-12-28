import React, { useEffect, useState } from 'react';
import { Network, Plus, Trash2, Wand2, Undo2, Server } from 'lucide-react';
import { api, fmtDate } from '../lib/api';
import { Badge, Card, EmptyState, Field, Input, Modal, Progress, Select, Spinner, StatCard, SectionTitle } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { hasPerm } from '../lib/perms';

export default function Ipam() {
  const { user } = useAuth();
  const [pools, setPools] = useState(null);
  const [stats, setStats] = useState(null);
  const [err, setErr] = useState('');
  const [poolModal, setPoolModal] = useState(false);
  const [form, setForm] = useState({ name: '', cidr: '', gateway: '', vlan: '' });
  const [active, setActive] = useState(null);
  const [allocations, setAllocations] = useState(null);
  const [customers, setCustomers] = useState([]);
  const [allocForm, setAllocForm] = useState({ customerId: '', requestedIp: '' });

  const canManage = hasPerm(user, 'ipam.manage');

  const load = () => {
    api.get('/ipam/pools').then(setPools).catch((e) => setErr(e.message));
    api.get('/ipam/stats').then(setStats).catch(() => {});
  };
  useEffect(() => { load(); api.get('/customers?limit=100').then((r) => setCustomers(r.items)).catch(() => {}); }, []);

  const openPool = (p) => {
    setActive(p);
    api.get(`/ipam/pools/${p.id}/allocations`).then(setAllocations).catch(() => setAllocations([]));
  };
  const refreshActive = () => { if (active) api.get(`/ipam/pools/${active.id}/allocations`).then(setAllocations); load(); };

  const createPool = async () => {
    try { await api.post('/ipam/pools', form); setPoolModal(false); setForm({ name: '', cidr: '', gateway: '', vlan: '' }); load(); }
    catch (e) { setErr(e.message); }
  };
  const deletePool = async (p) => {
    if (!confirm(`Delete pool ${p.name}?`)) return;
    try { await api.del(`/ipam/pools/${p.id}`); load(); } catch (e) { setErr(e.message); }
  };
  const allocate = async () => {
    try {
      await api.post(`/ipam/pools/${active.id}/allocate`, { customerId: allocForm.customerId || undefined, requestedIp: allocForm.requestedIp || undefined });
      setAllocForm({ customerId: '', requestedIp: '' }); refreshActive();
    } catch (e) { setErr(e.message); }
  };
  const release = async (a) => {
    try { await api.post(`/ipam/allocations/${a.id}/release`, {}); refreshActive(); } catch (e) { setErr(e.message); }
  };

  if (!pools || !stats) return <Spinner />;

  return (
    <div className="space-y-5 fade-in">
      <SectionTitle
        title="IP Address Management"
        subtitle="Pools, VLANs and conflict-safe address allocation across branches."
        action={canManage ? <button className="btn-primary btn-sm" onClick={() => setPoolModal(true)}><Plus size={14} /> New pool</button> : null}
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Address pools" value={stats.pools} sub="Across branches" icon={Network} tone="brand" />
        <StatCard label="Total capacity" value={stats.capacity} sub="Usable addresses" icon={Server} tone="violet" />
        <StatCard label="Allocated" value={stats.allocated} sub={`${stats.free} free`} icon={Wand2} tone="emerald" />
        <StatCard label="Utilization" value={`${stats.utilization}%`} sub="Of total capacity" icon={Network} tone={stats.utilization > 80 ? 'rose' : 'amber'} />
      </div>

      {err && <Card className="p-4 text-sm text-rose-700 dark:text-rose-300">{err}</Card>}

      {pools.length === 0 ? (
        <Card><EmptyState title="No address pools yet" subtitle="Create a CIDR pool to start allocating subscriber IPs." action={canManage && <button className="btn-primary btn-sm" onClick={() => setPoolModal(true)}>Create pool</button>} /></Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {pools.map((p) => {
            const pct = p.capacity ? Math.round((p.used / p.capacity) * 100) : 0;
            return (
              <Card key={p.id} className="p-4">
                <div className="flex items-start justify-between">
                  <div>
                    <p className="font-semibold text-slate-800 dark:text-slate-100">{p.name}</p>
                    <p className="font-mono text-xs text-slate-500">{p.cidr}</p>
                  </div>
                  <Badge tone={pct > 85 ? 'overdue' : pct > 60 ? 'pending' : 'active'}>{pct}%</Badge>
                </div>
                <div className="mt-3">
                  <div className="mb-1 flex justify-between text-xs"><span className="text-slate-500">Used</span><span className="font-semibold">{p.used} / {p.capacity}</span></div>
                  <Progress value={pct} tone={pct > 85 ? 'rose' : pct > 60 ? 'amber' : 'emerald'} />
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-lg bg-slate-50 px-2 py-1.5 dark:bg-slate-950"><p className="text-slate-500">Gateway</p><p className="font-mono font-semibold">{p.gateway || '—'}</p></div>
                  <div className="rounded-lg bg-slate-50 px-2 py-1.5 dark:bg-slate-950"><p className="text-slate-500">VLAN</p><p className="font-semibold">{p.vlan ?? '—'}</p></div>
                </div>
                <div className="mt-3 flex gap-2">
                  <button className="btn-ghost btn-sm flex-1" onClick={() => openPool(p)}>Manage IPs</button>
                  {canManage && <button className="btn-danger btn-sm" onClick={() => deletePool(p)}><Trash2 size={13} /></button>}
                </div>
                <p className="mt-2 text-[11px] text-slate-400">Created {fmtDate(p.created_at)}</p>
              </Card>
            );
          })}
        </div>
      )}

      <Modal open={poolModal} onClose={() => setPoolModal(false)} title="New address pool"
        footer={<><button className="btn-ghost" onClick={() => setPoolModal(false)}>Cancel</button><button className="btn-primary" onClick={createPool}>Create pool</button></>}>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="sm:col-span-2"><Field label="Pool name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="PPPoE Residential — Karachi" /></Field></div>
          <Field label="CIDR" hint="e.g. 10.10.0.0/22"><Input value={form.cidr} onChange={(e) => setForm({ ...form, cidr: e.target.value })} placeholder="10.10.0.0/22" /></Field>
          <Field label="Gateway" hint="Defaults to first usable address"><Input value={form.gateway} onChange={(e) => setForm({ ...form, gateway: e.target.value })} /></Field>
          <Field label="VLAN"><Input type="number" value={form.vlan} onChange={(e) => setForm({ ...form, vlan: e.target.value })} /></Field>
        </div>
      </Modal>

      <Modal open={!!active} onClose={() => { setActive(null); setAllocations(null); }} title={active ? `${active.name} — ${active.cidr}` : ''} width="max-w-3xl"
        footer={<button className="btn-ghost" onClick={() => { setActive(null); setAllocations(null); }}>Close</button>}>
        {active && (
          <div className="space-y-4">
            {canManage && (
              <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
                <Select value={allocForm.customerId} onChange={(e) => setAllocForm({ ...allocForm, customerId: e.target.value })}>
                  <option value="">Next free IP (no customer)</option>
                  {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
                <Input value={allocForm.requestedIp} onChange={(e) => setAllocForm({ ...allocForm, requestedIp: e.target.value })} placeholder="Specific IP (optional)" />
                <button className="btn-primary btn-sm" onClick={allocate}><Wand2 size={14} /> Allocate</button>
              </div>
            )}
            {!allocations ? <Spinner /> : allocations.length === 0 ? (
              <p className="py-8 text-center text-sm text-slate-500">No allocations in this pool yet.</p>
            ) : (
              <div className="max-h-72 overflow-y-auto rounded-lg border border-slate-100 dark:border-slate-800">
                <table className="w-full">
                  <thead className="bg-slate-50"><tr><th className="th">IP</th><th className="th">Customer</th><th className="th">Status</th><th className="th">Allocated</th><th className="th" /></tr></thead>
                  <tbody>
                    {allocations.map((a) => (
                      <tr key={a.id} className="row">
                        <td className="td font-mono text-xs">{a.ip}</td>
                        <td className="td">{a.customer?.name || '—'}</td>
                        <td className="td"><Badge tone={a.status === 'allocated' ? 'active' : 'closed'}>{a.status}</Badge></td>
                        <td className="td text-xs text-slate-500">{fmtDate(a.allocated_at)}</td>
                        <td className="td text-right">
                          {canManage && a.status === 'allocated' && (
                            <button onClick={() => release(a)} className="btn-ghost btn-sm"><Undo2 size={13} /> Release</button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
