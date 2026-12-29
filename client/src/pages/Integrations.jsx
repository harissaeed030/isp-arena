import React, { useEffect, useState } from 'react';
import { Router, Radio, ShieldCheck, Wifi, MessageSquare, Mail, PlugZap, Play, UserPlus } from 'lucide-react';
import { api, fmtDateTime, fmtDate } from '../lib/api';
import { Badge, Card, Field, Input, Modal, Select, Spinner, SectionTitle } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { hasPerm } from '../lib/perms';

const STATUS = {
  connected: { tone: 'active', label: 'connected' },
  configured: { tone: 'pending', label: 'configured' },
  unconfigured: { tone: 'closed', label: 'not configured' },
};

export default function Integrations() {
  const { user } = useAuth();
  const [data, setData] = useState(null);
  const [radius, setRadius] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [mtForm, setMtForm] = useState({ host: '', port: 8728, username: '', password: '', tls: false });
  const [radModal, setRadModal] = useState(false);
  const [radForm, setRadForm] = useState({ username: '', password: '', profile: 'Home-20M', rateLimit: '20M/10M', staticIp: '' });
  const [acct, setAcct] = useState(null);
  const [smtpForm, setSmtpForm] = useState({ host: '', port: 587, secure: false, user: '', pass: '', from: '', allowInsecureAuth: false, allowSelfSigned: false });
  const [smtpTest, setSmtpTest] = useState(null);
  const [smtpBusy, setSmtpBusy] = useState(false);
  const [mailTo, setMailTo] = useState('');
  const [smsForm, setSmsForm] = useState({ provider: 'twilio', accountSid: '', apiKey: '', senderId: '' });
  const [waForm, setWaForm] = useState({ phoneId: '', token: '' });
  const [notifyTo, setNotifyTo] = useState('');
  const [notifyResult, setNotifyResult] = useState(null);
  const [notifyBusy, setNotifyBusy] = useState(false);

  const canManage = hasPerm(user, 'integrations.manage');

  const load = () => {
    api.get('/integrations').then((d) => {
      setData(d);
      setMtForm({
        host: d.mikrotik.host || '', port: d.mikrotik.port || 8728,
        username: d.mikrotik.username || '', password: '', tls: Boolean(d.mikrotik.tls),
      });
    }).catch((e) => setErr(e.message));
    api.get('/radius/users').then(setRadius).catch(() => {});
    // SMTP form is seeded from the integrations payload above; keep it in sync on reload
    api.get('/integrations').then((d) => setSmtpForm((f) => ({
      host: d.smtp.host || '', port: d.smtp.port || 587, secure: Boolean(d.smtp.secure),
      user: d.smtp.user || '', pass: '', from: d.smtp.from || '',
      allowInsecureAuth: Boolean(d.smtp.allowInsecureAuth), allowSelfSigned: Boolean(d.smtp.allowSelfSigned),
    }))).catch(() => {});
    api.get('/radius/accounting?limit=10').then(setAcct).catch(() => {});
  };
  useEffect(() => { load(); }, []);

  const saveMikrotik = async () => {
    setErr(''); setMsg('');
    try { await api.put('/integrations/mikrotik', mtForm); setMsg('MikroTik configuration saved.'); load(); }
    catch (e) { setErr(e.message); }
  };
  const testMikrotik = async () => {
    setTesting(true); setTestResult(null); setErr('');
    try {
      const r = await api.post('/integrations/mikrotik/test', {});
      setTestResult(r);
    } catch (e) {
      setTestResult({ ok: false, error: e.message });
    } finally { setTesting(false); load(); }
  };
  const saveSmtp = async () => {
    setErr(''); setMsg(''); setSmtpBusy(true);
    try { await api.put('/integrations/smtp', smtpForm); setMsg('SMTP configuration saved.'); load(); }
    catch (e) { setErr(e.message); } finally { setSmtpBusy(false); }
  };
  const testSmtp = async () => {
    setErr(''); setMsg(''); setSmtpBusy(true); setSmtpTest(null);
    try {
      const r = await api.post('/integrations/smtp/test', {});
      setSmtpTest({ ok: true, ...r });
    } catch (e) {
      setSmtpTest({ ok: false, error: e.message, stage: e.stage || 'unknown' });
    } finally { setSmtpBusy(false); load(); }
  };
  const sendTestMail = async () => {
    setErr(''); setMsg(''); setSmtpBusy(true); setSmtpTest(null);
    try {
      const r = await api.post('/integrations/smtp/send', { to: mailTo, subject: 'ISP Arena SMTP test', text: 'This is a real message sent through your configured SMTP server.' });
      setSmtpTest({ ok: true, message: `Delivered to ${r.to} in ${r.latencyMs}ms` });
    } catch (e) {
      setSmtpTest({ ok: false, error: e.message, stage: e.stage || 'unknown' });
    } finally { setSmtpBusy(false); }
  };
  const saveSms = async () => {
    setErr(''); setMsg(''); setNotifyBusy(true);
    try { await api.put('/integrations/sms', smsForm); setMsg('SMS configuration saved.'); load(); }
    catch (e) { setErr(e.message); } finally { setNotifyBusy(false); }
  };
  const saveWhatsapp = async () => {
    setErr(''); setMsg(''); setNotifyBusy(true);
    try { await api.put('/integrations/whatsapp', waForm); setMsg('WhatsApp configuration saved.'); load(); }
    catch (e) { setErr(e.message); } finally { setNotifyBusy(false); }
  };
  const testChannel = async (channel) => {
    setErr(''); setMsg(''); setNotifyBusy(true); setNotifyResult(null);
    try {
      const r = await api.post(`/integrations/${channel}/test`, { to: notifyTo });
      setNotifyResult({ ok: true, channel, message: `Delivered (${r.id}) via ${r.provider}` });
    } catch (e) {
      setNotifyResult({ ok: false, channel, message: `Failed [${e.stage || 'unknown'}]: ${e.message}` });
    } finally { setNotifyBusy(false); }
  };
  const createRadiusUser = async () => {
    try { await api.post('/radius/users', radForm); setRadModal(false); setRadForm({ username: '', password: '', profile: 'Home-20M', rateLimit: '20M/10M', staticIp: '' }); load(); }
    catch (e) { setErr(e.message); }
  };
  const toggleRadius = async (u) => {
    try { await api.post(`/radius/users/${u.username}/toggle`, { enabled: !u.enabled }); load(); } catch (e) { setErr(e.message); }
  };
  const deleteRadius = async (u) => {
    if (!confirm(`Delete RADIUS user ${u.username}?`)) return;
    try { await api.del(`/radius/users/${u.username}`); load(); } catch (e) { setErr(e.message); }
  };

  if (!data) return <Spinner />;

  const mkStatus = testResult?.ok ? STATUS.connected : data.mikrotik.configured ? STATUS.configured : STATUS.unconfigured;
  const cards = [
    { key: 'mikrotik', title: 'MikroTik RouterOS', icon: Router, status: mkStatus, detail: data.mikrotik.host ? `${data.mikrotik.host}:${data.mikrotik.port}` : 'No router configured' },
    { key: 'radius', title: 'FreeRADIUS', icon: Radio, status: data.radius.configured ? STATUS.configured : STATUS.unconfigured, detail: data.radius.dbPath },
    { key: 'smtp', title: 'Email (SMTP)', icon: Mail, status: data.smtp.configured ? STATUS.configured : STATUS.unconfigured, detail: data.smtp.host || 'Not configured' },
    { key: 'sms', title: 'SMS Gateway', icon: MessageSquare, status: data.sms.configured ? STATUS.configured : STATUS.unconfigured, detail: data.sms.provider || 'No provider' },
    { key: 'whatsapp', title: 'WhatsApp Business', icon: Wifi, status: data.whatsapp.configured ? STATUS.configured : STATUS.unconfigured, detail: data.whatsapp.phoneId || 'Not configured' },
    { key: 'olt', title: 'OLT / GPON', icon: PlugZap, status: STATUS.unconfigured, detail: data.olr?.note || 'Requires vendor API access' },
  ];

  return (
    <div className="space-y-5 fade-in">
      <SectionTitle title="Integrations" subtitle="Real, configurable connections — nothing is simulated. Unconfigured integrations report honestly." />

      {err && <Card className="p-4 text-sm text-rose-700 dark:text-rose-300">{err}</Card>}
      {msg && <Card className="p-4 text-sm text-emerald-700 dark:text-emerald-300">{msg}</Card>}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map(({ key, title, icon: Icon, status, detail }) => (
          <Card key={key} className="p-4">
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-3">
                <div className="grid h-10 w-10 place-items-center rounded-lg bg-brand-50 text-brand-600 dark:bg-brand-900/40 dark:text-brand-300"><Icon size={18} /></div>
                <div>
                  <p className="font-semibold text-slate-800 dark:text-slate-100">{title}</p>
                  <p className="text-[11px] text-slate-500 truncate max-w-[180px]">{detail}</p>
                </div>
              </div>
              <Badge tone={status.tone}>{status.label}</Badge>
            </div>
          </Card>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <div className="mb-3 flex items-center gap-2"><Router size={16} className="text-brand-600" /><h3 className="font-bold">MikroTik RouterOS API</h3></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Host / IP"><Input value={mtForm.host} onChange={(e) => setMtForm({ ...mtForm, host: e.target.value })} placeholder="192.168.88.1" disabled={!canManage} /></Field>
            <Field label="API port"><Input type="number" value={mtForm.port} onChange={(e) => setMtForm({ ...mtForm, port: Number(e.target.value) })} disabled={!canManage} /></Field>
            <Field label="API user"><Input value={mtForm.username} onChange={(e) => setMtForm({ ...mtForm, username: e.target.value })} disabled={!canManage} /></Field>
            <Field label="API password" hint={data.mikrotik.password ? 'Leave blank to keep the stored password' : 'Stored server-side, never returned'}>
              <Input type="password" value={mtForm.password} onChange={(e) => setMtForm({ ...mtForm, password: e.target.value })} disabled={!canManage} />
            </Field>
            <label className="flex items-center gap-2 text-sm sm:col-span-2">
              <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={mtForm.tls} onChange={(e) => setMtForm({ ...mtForm, tls: e.target.checked })} disabled={!canManage} />
              Use api-ssl (port 8729, self-signed allowed)
            </label>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {canManage && <button className="btn-primary btn-sm" onClick={saveMikrotik}>Save configuration</button>}
            <button className="btn-ghost btn-sm" onClick={testMikrotik} disabled={testing || !data.mikrotik.configured}>
              <Play size={13} /> {testing ? 'Testing…' : 'Test connection'}
            </button>
          </div>

          {testResult && (
            <div className={`mt-3 rounded-lg px-3 py-2 text-xs ${testResult.ok ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-200' : 'bg-rose-50 text-rose-800 dark:bg-rose-900/30 dark:text-rose-200'}`}>
              {testResult.ok
                ? `Connected to ${testResult.identity} (RouterOS ${testResult.version}) in ${testResult.latencyMs}ms`
                : `Connection failed [${testResult.category}]: ${testResult.error}`}
            </div>
          )}
          {data.mikrotik.lastTest && (
            <p className="mt-2 text-[11px] text-slate-400">
              Last test {fmtDateTime(data.mikrotik.lastTest.at)} — {data.mikrotik.lastTest.ok ? 'successful' : `failed (${data.mikrotik.lastTest.detail})`}
            </p>
          )}
          <p className="mt-3 rounded-lg bg-slate-50 p-2 text-[11px] text-slate-500 dark:bg-slate-950">
            The client speaks the real RouterOS binary API. It cannot succeed without a reachable router — test results above are live.
          </p>
        </Card>

        <Card className="p-5">
          <div className="mb-3 flex items-center gap-2"><Radio size={16} className="text-brand-600" /><h3 className="font-bold">FreeRADIUS (PPPoE authentication)</h3></div>
          <div className="grid grid-cols-2 gap-2 text-sm">
            <Stat label="Users" value={radius?.stats?.totalUsers ?? '—'} />
            <Stat label="Enabled" value={radius?.stats?.enabledUsers ?? '—'} />
            <Stat label="Active sessions" value={radius?.stats?.activeSessions ?? '—'} />
            <Stat label="Traffic" value={`${Math.round((radius?.stats?.totalBytes || 0) / 1024 / 1024)} MB`} />
          </div>
          <p className="mt-3 text-[11px] text-slate-500">
            Provisioned into FreeRADIUS-compatible tables (radcheck / radreply / radacct). Point <code className="font-mono">rlm_sql_sqlite</code> at this database to authenticate for real.
          </p>
          <div className="mt-3 flex gap-2">
            {canManage && <button className="btn-primary btn-sm" onClick={() => setRadModal(true)}><UserPlus size={13} /> Provision user</button>}
          </div>

          <div className="mt-3 max-h-56 overflow-y-auto rounded-lg border border-slate-100 dark:border-slate-800">
            <table className="w-full">
              <thead className="bg-slate-50"><tr><th className="th">User</th><th className="th">Profile</th><th className="th">Status</th><th className="th" /></tr></thead>
              <tbody>
                {(radius?.users || []).map((u) => (
                  <tr key={u.username} className="row">
                    <td className="td font-mono text-xs">{u.username}</td>
                    <td className="td text-xs">{u.profile || '—'}</td>
                    <td className="td"><Badge tone={u.enabled ? 'active' : 'suspended'}>{u.enabled ? 'enabled' : 'disabled'}</Badge></td>
                    <td className="td text-right">
                      {canManage && (
                        <div className="flex justify-end gap-1">
                          <button className="btn-ghost btn-sm" onClick={() => toggleRadius(u)}>{u.enabled ? 'Disable' : 'Enable'}</button>
                          <button className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50" onClick={() => deleteRadius(u)}>✕</button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {(radius?.users || []).length === 0 && <tr><td className="td text-center text-slate-500" colSpan={4}>No RADIUS users provisioned.</td></tr>}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      <Card className="p-5">
        <div className="mb-3 flex items-center gap-2"><Mail size={16} className="text-brand-600" /><h3 className="font-bold">Email (SMTP)</h3></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="SMTP host"><Input value={smtpForm.host} onChange={(e) => setSmtpForm({ ...smtpForm, host: e.target.value })} placeholder="smtp.gmail.com" disabled={!canManage} /></Field>
          <Field label="Port"><Input type="number" value={smtpForm.port} onChange={(e) => setSmtpForm({ ...smtpForm, port: Number(e.target.value) })} disabled={!canManage} /></Field>
          <Field label="Username"><Input value={smtpForm.user} onChange={(e) => setSmtpForm({ ...smtpForm, user: e.target.value })} disabled={!canManage} /></Field>
          <Field label="Password / app password" hint={data.smtp.password ? 'Leave blank to keep the stored password' : 'Stored server-side, never returned'}>
            <Input type="password" value={smtpForm.pass} onChange={(e) => setSmtpForm({ ...smtpForm, pass: e.target.value })} disabled={!canManage} />
          </Field>
          <Field label="From address" hint="Envelope sender for invoices and resets"><Input value={smtpForm.from} onChange={(e) => setSmtpForm({ ...smtpForm, from: e.target.value })} placeholder="billing@yourisp.com" disabled={!canManage} /></Field>
          <div className="space-y-2 pt-5 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={smtpForm.secure} onChange={(e) => setSmtpForm({ ...smtpForm, secure: e.target.checked })} disabled={!canManage} />
              Implicit TLS (port 465)
            </label>
            <label className="flex items-center gap-2" title="Only for a trusted local relay — credentials would travel in plaintext">
              <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={smtpForm.allowInsecureAuth} onChange={(e) => setSmtpForm({ ...smtpForm, allowInsecureAuth: e.target.checked })} disabled={!canManage} />
              Allow plaintext AUTH (no STARTTLS)
            </label>
            <label className="flex items-center gap-2" title="Skip certificate verification for a self-signed internal relay">
              <input type="checkbox" className="h-4 w-4 accent-brand-600" checked={smtpForm.allowSelfSigned} onChange={(e) => setSmtpForm({ ...smtpForm, allowSelfSigned: e.target.checked })} disabled={!canManage} />
              Allow self-signed certificate
            </label>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-end gap-2">
          {canManage && <button className="btn-primary btn-sm" onClick={saveSmtp} disabled={smtpBusy}>Save</button>}
          <button className="btn-ghost btn-sm" onClick={testSmtp} disabled={smtpBusy || !data.smtp.configured}>Test connection</button>
          <div className="flex items-end gap-2">
            <Field label="Send test email"><Input value={mailTo} onChange={(e) => setMailTo(e.target.value)} placeholder="you@example.com" /></Field>
            <button className="btn-ghost btn-sm" onClick={sendTestMail} disabled={smtpBusy || !data.smtp.configured || !mailTo}>Send</button>
          </div>
        </div>
        {smtpTest && (
          <div className={`mt-3 rounded-lg px-3 py-2 text-xs ${smtpTest.ok ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-200' : 'bg-rose-50 text-rose-800 dark:bg-rose-900/30 dark:text-rose-200'}`}>
            {smtpTest.ok ? (smtpTest.message || `Connected — ${smtpTest.greeting || 'SMTP ready'}${smtpTest.auth ? ', AUTH advertised' : ''}`) : `Failed [${smtpTest.stage}]: ${smtpTest.error}`}
          </div>
        )}
        <p className="mt-3 rounded-lg bg-slate-50 p-2 text-[11px] text-slate-500 dark:bg-slate-950">
          Password resets, invoice reminders and suspension notices use this server. When it is not configured those messages are never reported as sent.
        </p>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <div className="mb-3 flex items-center gap-2"><MessageSquare size={16} className="text-brand-600" /><h3 className="font-bold">SMS gateway (Twilio)</h3></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Provider"><Input value={smsForm.provider} onChange={(e) => setSmsForm({ ...smsForm, provider: e.target.value })} disabled={!canManage} /></Field>
            <Field label="Sender ID / from"><Input value={smsForm.senderId} onChange={(e) => setSmsForm({ ...smsForm, senderId: e.target.value })} placeholder="+15550001111" disabled={!canManage} /></Field>
            <Field label="Account SID"><Input value={smsForm.accountSid} onChange={(e) => setSmsForm({ ...smsForm, accountSid: e.target.value })} placeholder="ACxxxxxxxx" disabled={!canManage} /></Field>
            <Field label="Auth token" hint={data.sms.apiKey ? 'Leave blank to keep the stored token' : 'Stored server-side, never returned'}>
              <Input type="password" value={smsForm.apiKey} onChange={(e) => setSmsForm({ ...smsForm, apiKey: e.target.value })} disabled={!canManage} />
            </Field>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {canManage && <button className="btn-primary btn-sm" onClick={saveSms} disabled={notifyBusy}>Save</button>}
            <button className="btn-ghost btn-sm" onClick={() => testChannel('sms')} disabled={notifyBusy || !data.sms.configured || !notifyTo}>Send test SMS</button>
          </div>
          <p className="mt-3 rounded-lg bg-slate-50 p-2 text-[11px] text-slate-500 dark:bg-slate-950">
            Calls the provider REST API directly. Without valid credentials the test reports the failure stage — nothing is queued or simulated.
          </p>
        </Card>

        <Card className="p-5">
          <div className="mb-3 flex items-center gap-2"><Wifi size={16} className="text-brand-600" /><h3 className="font-bold">WhatsApp Cloud API</h3></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Phone number ID"><Input value={waForm.phoneId} onChange={(e) => setWaForm({ ...waForm, phoneId: e.target.value })} disabled={!canManage} /></Field>
            <Field label="Access token" hint={data.whatsapp.token ? 'Leave blank to keep the stored token' : 'Stored server-side, never returned'}>
              <Input type="password" value={waForm.token} onChange={(e) => setWaForm({ ...waForm, token: e.target.value })} disabled={!canManage} />
            </Field>
            <div className="sm:col-span-2">
              <Field label="Test recipient" hint="E.164 format, e.g. +923001234567">
                <Input value={notifyTo} onChange={(e) => setNotifyTo(e.target.value)} placeholder="+923001234567" />
              </Field>
            </div>
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            {canManage && <button className="btn-primary btn-sm" onClick={saveWhatsapp} disabled={notifyBusy}>Save</button>}
            <button className="btn-ghost btn-sm" onClick={() => testChannel('whatsapp')} disabled={notifyBusy || !data.whatsapp.configured || !notifyTo}>Send test message</button>
          </div>
          {notifyResult && (
            <div className={`mt-3 rounded-lg px-3 py-2 text-xs ${notifyResult.ok ? 'bg-emerald-50 text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-200' : 'bg-rose-50 text-rose-800 dark:bg-rose-900/30 dark:text-rose-200'}`}>
              {notifyResult.channel.toUpperCase()}: {notifyResult.message}
            </div>
          )}
        </Card>
      </div>

      <Card className="p-5">
        <div className="mb-3 flex items-center gap-2"><ShieldCheck size={16} className="text-brand-600" /><h3 className="font-bold">RADIUS accounting (radacct)</h3></div>
        {!acct?.rows?.length ? (
          <p className="py-6 text-center text-sm text-slate-500">No accounting records yet. FreeRADIUS writes here once NAS traffic flows.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead className="bg-slate-50"><tr><th className="th">Session</th><th className="th">User</th><th className="th">NAS</th><th className="th">Started</th><th className="th">In / Out</th></tr></thead>
              <tbody>
                {acct.rows.map((r) => (
                  <tr key={r.acctsessionid} className="row">
                    <td className="td font-mono text-xs">{r.acctsessionid}</td>
                    <td className="td">{r.username}</td>
                    <td className="td font-mono text-xs">{r.nasipaddress}</td>
                    <td className="td text-xs">{fmtDate(r.acctstarttime)}</td>
                    <td className="td text-xs">{Math.round(r.acctinputoctets / 1024 / 1024)} / {Math.round(r.acctoutputoctets / 1024 / 1024)} MB</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal open={radModal} onClose={() => setRadModal(false)} title="Provision RADIUS / PPPoE user"
        footer={<><button className="btn-ghost" onClick={() => setRadModal(false)}>Cancel</button><button className="btn-primary" onClick={createRadiusUser}>Provision user</button></>}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Username"><Input value={radForm.username} onChange={(e) => setRadForm({ ...radForm, username: e.target.value })} placeholder="pppoe.customer" /></Field>
          <Field label="Password" hint="Min 6 characters"><Input value={radForm.password} onChange={(e) => setRadForm({ ...radForm, password: e.target.value })} /></Field>
          <Field label="Profile"><Input value={radForm.profile} onChange={(e) => setRadForm({ ...radForm, profile: e.target.value })} /></Field>
          <Field label="Rate limit" hint="Mikrotik-Rate-Limit, e.g. 20M/10M"><Input value={radForm.rateLimit} onChange={(e) => setRadForm({ ...radForm, rateLimit: e.target.value })} /></Field>
          <div className="sm:col-span-2"><Field label="Static IP (optional)"><Input value={radForm.staticIp} onChange={(e) => setRadForm({ ...radForm, staticIp: e.target.value })} /></Field></div>
        </div>
      </Modal>
    </div>
  );
}

function Stat({ label, value }) {
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-950">
      <p className="text-[10px] uppercase tracking-wide text-slate-500">{label}</p>
      <p className="font-bold">{value}</p>
    </div>
  );
}
