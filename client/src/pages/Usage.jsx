import React, { useEffect, useState } from 'react';
import { Gauge, Download } from 'lucide-react';
import { api, num } from '../lib/api';
import { Card, Pagination, Progress, Spinner, SectionTitle, StatCard } from '../components/ui';

export default function Usage() {
  const [data, setData] = useState(null);
  const [page, setPage] = useState(1);

  useEffect(() => {
    api.get(`/usage?page=${page}&limit=15`).then(setData).catch(() => setData({ items: [], total: 0, page: 1, pages: 1 }));
  }, [page]);

  if (!data) return <Spinner />;
  const items = data.items || [];
  const totalDown = items.reduce((s, u) => s + (u.totalDownload || 0), 0);
  const capped = items.filter((u) => u.plan?.dataCap > 0 && u.totalDownload >= u.plan.dataCap).length;

  return (
    <div className="space-y-5 fade-in">
      <SectionTitle title="Bandwidth Usage" subtitle="Per-subscriber consumption and data cap tracking." />
      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard label="Total download (page)" value={`${num(totalDown)} GB`} icon={Download} tone="brand" />
        <StatCard label="Capped subscribers" value={capped} sub="Exceeded data cap" icon={Gauge} tone="rose" />
        <StatCard label="Monitored accounts" value={data.total} icon={Gauge} tone="emerald" />
      </div>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-slate-50"><tr><th className="th">Customer</th><th className="th">Plan</th><th className="th">Download</th><th className="th">Upload</th><th className="th w-56">Cap utilization</th></tr></thead>
            <tbody>
              {items.map((u) => {
                const cap = u.plan?.dataCap;
                const pct = cap > 0 ? Math.round((u.totalDownload / cap) * 100) : 0;
                return (
                  <tr key={u.id} className="row">
                    <td className="td font-medium">{u.customer?.name || '—'}</td>
                    <td className="td text-xs">{u.plan?.name || '—'}</td>
                    <td className="td font-semibold">{num(u.totalDownload)} GB</td>
                    <td className="td">{num(u.totalUpload)} GB</td>
                    <td className="td">
                      {cap === -1 ? <span className="text-xs font-semibold text-emerald-600">Unlimited</span> : (
                        <div>
                          <div className="mb-1 flex justify-between text-xs"><span>{pct}%</span><span className="text-slate-400">{cap} GB</span></div>
                          <Progress value={pct} tone={pct > 90 ? 'rose' : pct > 70 ? 'amber' : 'emerald'} />
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Pagination page={data.page} pages={data.pages} total={data.total} onChange={setPage} />
      </Card>
    </div>
  );
}
