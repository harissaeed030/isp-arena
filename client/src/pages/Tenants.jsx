import React, { useEffect, useState } from 'react';
import { Building2, Plus, Users, Network, Pencil, Trash2, Globe } from 'lucide-react';
import { api, money, fmtDate } from '../lib/api';
import { Badge, Card, Field, Input, Modal, Select, Spinner, StatCard, SectionTitle } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { hasPerm } from '../lib/perms';

export default function Tenants() {
  const { user } = useAuth();
  const [stats, setStats] = useState(null);
  const [tenants, setTenants] = useState(null);
  const [branches, setBranches] = useState(null);
  const [err, setErr] = useState('');
  const [tModal, setTModal] = useState(false);
  const [bModal, setBModal] = useState(false);
  const [editingBranch, setEditingBranch] = useState(null);
  const [tForm, setTForm] = useState({ name: '', slug: '', domain: '', plan: 'standard' });
  const [bForm, setBForm] = useState({ name: '', code: '', city: '', address: '', phone: '' });

  const canManageTenants = hasPerm(user, 'tenants.manage');
  const canManageBranches = hasPerm(user, 'branches.manage');

  const load = () => {
    api.get('/platform/stats').then(setStats).catch((e) => setErr(e.message));
    api.get('/tenants').then(setTenants).catch(() => {});
    api.get('/branches').then(setBranches).catch(() => {});
  };
  useEffect(() => { load(); }, []);

  const createTenant = async () => {
    try { await api.post('/tenants', tForm); setTModal(false); setTForm({ name: '', slug: '', domain: '', plan: 'standard' }); load(); }
    catch (e) { setErr(e.message); }
  };
  const removeTenant = async (t) => {
    if (!confirm(`Delete tenant "${t.name}"? This cannot be undone.`)) return;
    try { await api.del(`/tenants/${t.id}`); load(); } catch (e) { setErr(e.message); }
  };
  const saveBranch = async () => {
    try {
      if (editingBranch) await api.put(`/branches/${editingBranch.id}`, bForm);
      else await api.post('/branches', bForm);
      setBModal(false); setEditingBranch(null); setBForm({ name: '', code: '', city: '', address: '', phone: '' }); load();
    } catch (e) { setErr(e.message); }
  };
  const openBranch = (b) => {
    setEditingBranch(b || null);
    setBForm(b ? { name: b.name, code: b.code, city: b.city, address: b.address, phone: b.phone } : { name: '', code: '', city: '', address: '', phone: '' });
    setBModal(true);
  };

  if (!stats || !tenants || !branches) return <Spinner />;

  return (
    <div className="space-y-5 fade-in">
      <SectionTitle
        title="Tenants & Branches"
        subtitle="Multi-tenant control plane — every tenant is isolated and independently branded."
        action={canManageTenants ? <button className="btn-primary btn-sm" onClick={() => setTModal(true)}><Plus size={14} /> New tenant</button> : null}
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="Tenants" value={stats.totals.tenants} sub="Isolated organisations" icon={Building2} tone="brand" />
        <StatCard label="Branches" value={stats.totals.branches} sub="Across all tenants" icon={Network} tone="violet" />
        <StatCard label="Platform users" value={stats.totals.users} sub="Staff + customers" icon={Users} tone="emerald" />
        <StatCard label="Platform MRR" value={money(stats.totals.mrr)} sub={`${stats.totals.customers} customers`} icon={Globe} tone="amber" />
      </div>

      {err && <Card className="p-4 text-sm text-rose-700 dark:text-rose-300">{err}</Card>}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="overflow-hidden lg:col-span-2">
          <div className="px-5 py-4"><h3 className="font-bold">Tenants</h3></div>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50"><tr><th className="th">Tenant</th><th className="th">Plan</th><th className="th">Customers</th><th className="th">Branches</th><th className="th">MRR</th><th className="th">Status</th><th className="th" /></tr></thead>
              <tbody>
                {tenants.map((t) => (
                  <tr key={t.id} className="row">
                    <td className="td">
                      <p className="font-semibold">{t.name}</p>
                      <p className="text-xs text-slate-400">{t.slug} · <span className="font-mono">{t.id}</span></p>
                    </td>
                    <td className="td"><Badge tone="open">{t.plan}</Badge></td>
                    <td className="td">{t.customers}</td>
                    <td className="td">{t.branches}</td>
                    <td className="td font-semibold">{money(t.mrr)}</td>
                    <td className="td"><Badge tone={t.status === 'active' ? 'active' : 'suspended'}>{t.status}</Badge></td>
                    <td className="td text-right">
                      {canManageTenants && t.id !== 'tnt_default' && (
                        <button onClick={() => removeTenant(t)} className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50"><Trash2 size={14} /></button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <Card className="p-5">
          <h3 className="font-bold">Database</h3>
          <p className="text-xs text-slate-500 mb-3">Relational core (SQLite)</p>
          <div className="space-y-1.5 text-sm">
            <div className="flex justify-between"><span className="text-slate-500">Status</span><span className="font-semibold text-emerald-600">{stats.database.available ? 'connected' : 'unavailable'}</span></div>
            <div className="flex justify-between"><span className="text-slate-500">Tables</span><span className="font-semibold">{stats.database.tables?.length || 0}</span></div>
            <div className="flex justify-between"><span className="text-slate-500">Migrations</span><span className="font-semibold">{stats.database.applied?.length || 0} applied</span></div>
          </div>
          <div className="mt-3 max-h-40 space-y-1 overflow-y-auto rounded-lg bg-slate-50 p-2 text-xs dark:bg-slate-950">
            {Object.entries(stats.database.counts || {}).map(([t, c]) => (
              <div key={t} className="flex justify-between"><span className="text-slate-500 font-mono">{t}</span><span>{c}</span></div>
            ))}
          </div>
        </Card>
      </div>

      <Card className="overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4">
          <h3 className="font-bold">Branches</h3>
          {canManageBranches && <button className="btn-ghost btn-sm" onClick={() => openBranch(null)}><Plus size={14} /> Add branch</button>}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-slate-50"><tr><th className="th">Branch</th><th className="th">Code</th><th className="th">City</th><th className="th">Customers</th><th className="th">Staff</th><th className="th">Status</th><th className="th" /></tr></thead>
            <tbody>
              {branches.map((b) => (
                <tr key={b.id} className="row">
                  <td className="td font-semibold">{b.name}</td>
                  <td className="td"><Badge tone="support">{b.code}</Badge></td>
                  <td className="td">{b.city || '—'}</td>
                  <td className="td">{b.customers}</td>
                  <td className="td">{b.staff}</td>
                  <td className="td"><Badge tone={b.status === 'active' ? 'active' : 'closed'}>{b.status}</Badge></td>
                  <td className="td text-right">
                    {canManageBranches && <button onClick={() => openBranch(b)} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100"><Pencil size={14} /></button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Modal open={tModal} onClose={() => setTModal(false)} title="New tenant"
        footer={<><button className="btn-ghost" onClick={() => setTModal(false)}>Cancel</button><button className="btn-primary" onClick={createTenant}>Create tenant</button></>}>
        <div className="space-y-3">
          <Field label="Tenant name"><Input value={tForm.name} onChange={(e) => setTForm({ ...tForm, name: e.target.value })} /></Field>
          <Field label="Slug" hint="Lowercase, unique. Used for isolation keys."><Input value={tForm.slug} onChange={(e) => setTForm({ ...tForm, slug: e.target.value.toLowerCase() })} /></Field>
          <Field label="Domain"><Input value={tForm.domain} onChange={(e) => setTForm({ ...tForm, domain: e.target.value })} placeholder="client.example.com" /></Field>
          <Field label="Plan">
            <Select value={tForm.plan} onChange={(e) => setTForm({ ...tForm, plan: e.target.value })}>
              {['standard', 'professional', 'enterprise'].map((p) => <option key={p}>{p}</option>)}
            </Select>
          </Field>
        </div>
      </Modal>

      <Modal open={bModal} onClose={() => setBModal(false)} title={editingBranch ? 'Edit branch' : 'New branch'}
        footer={<><button className="btn-ghost" onClick={() => setBModal(false)}>Cancel</button><button className="btn-primary" onClick={saveBranch}>{editingBranch ? 'Save' : 'Create branch'}</button></>}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Branch name"><Input value={bForm.name} onChange={(e) => setBForm({ ...bForm, name: e.target.value })} /></Field>
          <Field label="Code"><Input value={bForm.code} disabled={!!editingBranch} onChange={(e) => setBForm({ ...bForm, code: e.target.value.toUpperCase() })} /></Field>
          <Field label="City"><Input value={bForm.city} onChange={(e) => setBForm({ ...bForm, city: e.target.value })} /></Field>
          <Field label="Phone"><Input value={bForm.phone} onChange={(e) => setBForm({ ...bForm, phone: e.target.value })} /></Field>
          <div className="sm:col-span-2"><Field label="Address"><Input value={bForm.address} onChange={(e) => setBForm({ ...bForm, address: e.target.value })} /></Field></div>
        </div>
      </Modal>
    </div>
  );
}
