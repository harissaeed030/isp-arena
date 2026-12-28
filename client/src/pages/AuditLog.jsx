import React, { useEffect, useState } from 'react';
import { ShieldCheck, User, Clock } from 'lucide-react';
import { api, fmtDateTime } from '../lib/api';
import { Badge, Card, EmptyState, Pagination, SearchBar, Select, Spinner, SectionTitle } from '../components/ui';

export default function AuditLog() {
  const [data, setData] = useState(null);
  const [q, setQ] = useState('');
  const [role, setRole] = useState('');
  const [page, setPage] = useState(1);
  const [err, setErr] = useState('');

  const load = () => {
    const p = new URLSearchParams({ page: String(page), limit: '20' });
    if (q) p.set('q', q);
    if (role) p.set('role', role);
    api.get(`/audit?${p}`).then(setData).catch((e) => setErr(e.message));
  };
  useEffect(() => { load(); /* eslint-disable-next-line */ }, [page, role]);
  useEffect(() => { const t = setTimeout(load, 300); return () => clearTimeout(t); /* eslint-disable-next-line */ }, [q]);

  if (err) return <Card className="p-6 text-rose-700">{err}</Card>;
  if (!data) return <Spinner />;

  return (
    <div className="space-y-5 fade-in">
      <SectionTitle title="Audit Trail" subtitle="Every state-changing action, who performed it and when." />

      <Card className="p-4">
        <div className="grid gap-3 sm:grid-cols-[1fr_180px]">
          <SearchBar value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search by user, action or path…" />
          <Select value={role} onChange={(e) => { setRole(e.target.value); setPage(1); }}>
            <option value="">All roles</option>
            {['admin', 'manager', 'support', 'technician', 'customer', 'guest'].map((r) => <option key={r} value={r}>{r}</option>)}
          </Select>
        </div>
      </Card>

      <Card className="overflow-hidden">
        {data.items.length === 0 ? <EmptyState title="No audit entries" subtitle="Actions will appear here as soon as your team starts making changes." /> : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-slate-50"><tr><th className="th">When</th><th className="th">User</th><th className="th">Role</th><th className="th">Action</th><th className="th">Endpoint</th><th className="th">IP</th></tr></thead>
                <tbody>
                  {data.items.map((a) => (
                    <tr key={a.id} className="row">
                      <td className="td text-xs text-slate-500 whitespace-nowrap"><Clock size={12} className="mr-1 inline" />{fmtDateTime(a.at)}</td>
                      <td className="td"><span className="inline-flex items-center gap-1.5 font-medium"><User size={13} className="text-slate-400" />{a.userName}</span></td>
                      <td className="td"><Badge tone={a.role}>{a.role}</Badge></td>
                      <td className="td text-sm font-semibold text-slate-800">{a.action}</td>
                      <td className="td text-xs font-mono text-slate-500">{a.method} {a.path}</td>
                      <td className="td text-xs text-slate-400 font-mono">{a.ip}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={data.page} pages={data.pages} total={data.total} onChange={setPage} />
          </>
        )}
      </Card>
    </div>
  );
}
