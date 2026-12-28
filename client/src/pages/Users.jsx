import React, { useEffect, useState } from 'react';
import { Plus, ShieldCheck } from 'lucide-react';
import { api, fmtDate, initials } from '../lib/api';
import { Badge, Card, Field, Input, Modal, Select, Spinner, SectionTitle } from '../components/ui';

const ROLE_DESC = {
  admin: 'Full access to all modules, staff and settings.',
  manager: 'Manage customers, billing, network and reports.',
  support: 'Handle tickets, customers and payments.',
  technician: 'Field jobs, tickets and network visibility.',
  customer: 'Self-service customer portal.',
};

export default function Users() {
  const [users, setUsers] = useState(null);
  const [modal, setModal] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'support' });
  const [err, setErr] = useState('');

  const load = () => api.get('/users').then(setUsers).catch((e) => setErr(e.message));
  useEffect(() => { load(); }, []);

  const create = async () => {
    try { await api.post('/users', form); setModal(false); setForm({ name: '', email: '', password: '', role: 'support' }); load(); }
    catch (e) { setErr(e.message); }
  };
  const toggle = async (u) => { await api.put(`/users/${u.id}`, { active: !u.active }); load(); };
  const changeRole = async (u, role) => { await api.put(`/users/${u.id}`, { role }); load(); };

  if (!users) return <Spinner />;

  return (
    <div className="space-y-5 fade-in">
      <SectionTitle
        title="Staff & Roles"
        subtitle="Manage platform users and permission levels."
        action={<button className="btn-primary btn-sm" onClick={() => setModal(true)}><Plus size={14} /> Add staff</button>}
      />
      {err && <Card className="p-4 text-sm text-rose-700">{err}</Card>}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="overflow-hidden lg:col-span-2">
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50"><tr><th className="th">User</th><th className="th">Role</th><th className="th">Status</th><th className="th">Joined</th><th className="th text-right">Actions</th></tr></thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id} className="row">
                    <td className="td">
                      <div className="flex items-center gap-3">
                        <div className="grid h-9 w-9 place-items-center rounded-full bg-slate-100 text-xs font-bold text-slate-600">{u.avatar || initials(u.name)}</div>
                        <div>
                          <p className="font-semibold text-slate-800">{u.name}</p>
                          <p className="text-xs text-slate-500">{u.email}</p>
                        </div>
                      </div>
                    </td>
                    <td className="td">
                      <Select className="w-auto py-1 text-xs" value={u.role} onChange={(e) => changeRole(u, e.target.value)}>
                        {Object.keys(ROLE_DESC).map((r) => <option key={r} value={r}>{r}</option>)}
                      </Select>
                    </td>
                    <td className="td"><Badge tone={u.active === false ? 'offline' : 'active'}>{u.active === false ? 'disabled' : 'active'}</Badge></td>
                    <td className="td text-xs text-slate-500">{fmtDate(u.createdAt)}</td>
                    <td className="td text-right">
                      <button className="btn-ghost btn-sm" onClick={() => toggle(u)}>{u.active === false ? 'Enable' : 'Disable'}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        <Card className="p-5">
          <div className="flex items-center gap-2"><ShieldCheck size={16} className="text-brand-600" /><h3 className="font-bold">Role permissions</h3></div>
          <div className="mt-3 space-y-3">
            {Object.entries(ROLE_DESC).map(([role, desc]) => (
              <div key={role} className="rounded-lg border border-slate-100 p-3">
                <Badge tone={role}>{role}</Badge>
                <p className="mt-1.5 text-xs text-slate-600">{desc}</p>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <Modal open={modal} onClose={() => setModal(false)} title="Add staff member"
        footer={<><button className="btn-ghost" onClick={() => setModal(false)}>Cancel</button><button className="btn-primary" onClick={create}>Create user</button></>}>
        {err && <p className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
        <div className="space-y-3">
          <Field label="Full name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="Email"><Input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
          <Field label="Password"><Input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
          <Field label="Role">
            <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
              {Object.keys(ROLE_DESC).filter((r) => r !== 'customer').map((r) => <option key={r} value={r}>{r}</option>)}
            </Select>
          </Field>
        </div>
      </Modal>
    </div>
  );
}
