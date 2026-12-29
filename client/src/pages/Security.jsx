import React, { useEffect, useState } from 'react';
import { ShieldCheck, Database, Download, RotateCcw, Trash2, KeyRound, Laptop, Smartphone } from 'lucide-react';
import { api, fmtDateTime } from '../lib/api';
import { Badge, Card, Field, Input, Modal, Spinner, StatCard, SectionTitle } from '../components/ui';
import { useAuth } from '../context/AuthContext';
import { hasPerm } from '../lib/perms';

export default function Security() {
  const { user } = useAuth();
  const [status, setStatus] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [backups, setBackups] = useState([]);
  const [integrity, setIntegrity] = useState(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [resetModal, setResetModal] = useState(false);
  const [resetForm, setResetForm] = useState({ email: '' });
  const [resetResult, setResetResult] = useState(null);
  const [pwModal, setPwModal] = useState(false);
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '' });
  const [mfaEnabled, setMfaEnabled] = useState(false);
  const [mfaSetupData, setMfaSetupData] = useState(null);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaBackupCodes, setMfaBackupCodes] = useState(null);
  const [mfaDisable, setMfaDisable] = useState({ password: '', code: '' });
  const [mfaErr, setMfaErr] = useState('');
  const [mfaMsg, setMfaMsg] = useState('');
  const [mfaPolicy, setMfaPolicy] = useState(null);
  const [mfaUsers, setMfaUsers] = useState([]);
  const [recoveryMsg, setRecoveryMsg] = useState('');
  const [policyRoles, setPolicyRoles] = useState([]);
  const [policyMsg, setPolicyMsg] = useState('');

  const canManage = hasPerm(user, 'backups.manage');
  const canViewSecurity = hasPerm(user, 'security.view');

  const load = () => {
    api.get('/security/status').then(setStatus).catch((e) => setErr(e.message));
    api.get('/security/sessions').then(setSessions).catch(() => {});
    api.get('/backups').then(setBackups).catch(() => {});
    api.get('/backups/integrity').then(setIntegrity).catch(() => {});
    api.get('/auth/me').then((r) => setMfaEnabled(Boolean(r.user?.mfaEnabled))).catch(() => {});
    api.get('/security/mfa-policy')
      .then((p) => { setMfaPolicy(p); setPolicyRoles(p.requiredRoles || []); })
      .catch(() => setMfaPolicy(null));
    api.get('/security/users/mfa').then((r) => setMfaUsers(r.users || [])).catch(() => setMfaUsers([]));
  };
  useEffect(() => { load(); }, []);

  const createBackup = async () => {
    setBusy(true); setErr(''); setMsg('');
    try { const b = await api.post('/backups', { note: 'manual backup from UI' }); setMsg(`Backup created: ${b.id}`); load(); }
    catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  const verify = async (b) => {
    try { const v = await api.post(`/backups/${b.id}/verify`, {}); setMsg(`Verified ${v.id}: ${v.customers} customers, ${v.invoices} invoices, checksum OK.`); }
    catch (e) { setErr(e.message); }
  };
  const restore = async (b) => {
    if (!confirm(`Restore backup ${b.id}? A safety snapshot is taken first, then current data is replaced.`)) return;
    try { const r = await api.post(`/backups/${b.id}/restore`, {}); setMsg(`Restored ${r.restoredFrom}. Safety snapshot: ${r.safetyBackup}.`); load(); }
    catch (e) { setErr(e.message); }
  };
  const remove = async (b) => {
    if (!confirm(`Delete backup ${b.id}?`)) return;
    try { await api.del(`/backups/${b.id}`); load(); } catch (e) { setErr(e.message); }
  };
  const revokeSession = async (sessionId) => {
    if (!confirm('Sign this device out? Its next request will be rejected.')) return;
    try {
      await api.del(`/security/sessions/${sessionId}`);
      setMsg('Session revoked.');
      load();
    } catch (e) { setErr(e.message); }
  };

  const logoutAll = async () => {
    await api.post('/auth/logout-all', {});
    localStorage.removeItem('isp_arena_token');
    window.location.href = '/login';
  };
  const forgot = async () => {
    try {
      const r = await api.post('/auth/forgot-password', resetForm);
      setResetResult(r);
    } catch (e) { setErr(e.message); }
  };
  const changePw = async () => {
    try { await api.post('/auth/change-password', pw); setPwModal(false); setPw({ currentPassword: '', newPassword: '' }); setMsg('Password changed.'); }
    catch (e) { setErr(e.message); }
  };

  const startMfa = async () => {
    setMfaErr(''); setMfaMsg('');
    try { setMfaSetupData(await api.post('/auth/mfa/setup', {})); }
    catch (e) { setMfaErr(e.message); }
  };
  const confirmMfa = async () => {
    setMfaErr('');
    try {
      const r = await api.post('/auth/mfa/enable', { code: mfaCode.trim() });
      setMfaBackupCodes(r.backupCodes);
      setMfaSetupData(null); setMfaCode(''); setMfaEnabled(true);
      setMfaMsg('Two-factor authentication enabled. Store the backup codes offline.');
    } catch (e) { setMfaErr(e.message); }
  };
  const disableMfa = async () => {
    setMfaErr(''); setMfaMsg('');
    try {
      await api.post('/auth/mfa/disable', mfaDisable);
      setMfaEnabled(false); setMfaBackupCodes(null); setMfaDisable({ password: '', code: '' });
      setMfaMsg('Two-factor authentication disabled.');
    } catch (e) { setMfaErr(e.message); }
  };

  const resetMfa = async (staff) => {
    setRecoveryMsg('');
    if (!confirm(`Reset two-factor for ${staff.email}? Their sessions will be revoked and backup codes invalidated.`)) return;
    try {
      await api.post(`/security/users/${staff.id}/mfa-reset`, {});
      setRecoveryMsg(`Two-factor reset for ${staff.email}. They must re-enroll.`);
      load();
    } catch (e) { setRecoveryMsg(e.message); }
  };

  const savePolicy = async () => {
    setPolicyMsg('');
    try {
      const p = await api.put('/security/mfa-policy', { requiredRoles: policyRoles });
      setMfaPolicy(p); setPolicyRoles(p.requiredRoles || []);
      setPolicyMsg(p.enforced ? `MFA now required for: ${p.requiredRoles.join(', ')}.` : 'MFA enforcement removed.');
    } catch (e) { setPolicyMsg(e.message); }
  };

  if (!canViewSecurity) return <Card className="p-6 text-sm text-rose-700">You do not have permission to view security settings.</Card>;
  if (!status) return <Spinner />;

  return (
    <div className="space-y-5 fade-in">
      <SectionTitle title="Security & Backups" subtitle="Session control, password resets, backup/restore and integrity verification." />

      {err && <Card className="p-4 text-sm text-rose-700 dark:text-rose-300">{err}</Card>}
      {msg && <Card className="p-4 text-sm text-emerald-700 dark:text-emerald-300">{msg}</Card>}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard label="JWT secret" value={status.jwtSecretConfigured ? 'configured' : 'dev fallback'} sub={status.productionMode ? 'production mode' : 'development mode'} icon={KeyRound} tone={status.jwtSecretConfigured ? 'emerald' : 'amber'} />
        <StatCard label="Active staff" value={status.activeUsers} sub={`${status.usersWithWeakFlag} pending session upgrade`} icon={ShieldCheck} tone="brand" />
        <StatCard label="Audit entries" value={status.auditEntries} sub="Mutations recorded" icon={Database} tone="violet" />
        <StatCard label="Backups" value={status.backups} sub={status.sqlite ? 'SQLite core active' : 'SQLite unavailable'} icon={Download} tone="sky" />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <div className="mb-3 flex items-center gap-2"><ShieldCheck size={16} className="text-brand-600" /><h3 className="font-bold">Security posture</h3></div>
          <ul className="space-y-2 text-sm">
            <li className="flex justify-between"><span className="text-slate-500">Login rate limit</span><span className="font-semibold">{status.loginRateLimit}</span></li>
            <li className="flex justify-between"><span className="text-slate-500">API rate limit</span><span className="font-semibold">{status.apiRateLimit}</span></li>
            <li className="flex justify-between"><span className="text-slate-500">Password hashing</span><span className="font-semibold">bcrypt (10 rounds)</span></li>
            <li className="flex justify-between"><span className="text-slate-500">Session revocation</span><span className="font-semibold">per-session + token versioning</span></li>
            <li className="flex justify-between"><span className="text-slate-500">Tenant isolation</span><span className="font-semibold text-emerald-600">enforced</span></li>
          </ul>
          <div className="mt-3 flex flex-wrap gap-2">
            <button className="btn-ghost btn-sm" onClick={() => setPwModal(true)}><KeyRound size={13} /> Change password</button>
            <button className="btn-ghost btn-sm" onClick={() => setResetModal(true)}>Trigger reset email</button>
            <button className="btn-danger btn-sm" onClick={logoutAll}>Revoke all sessions</button>
          </div>
        </Card>

        <Card className="p-5">
          <div className="mb-3 flex items-center gap-2">
            <Smartphone size={16} className="text-brand-600" />
            <h3 className="font-bold">Two-factor authentication</h3>
            <Badge tone={mfaEnabled ? 'green' : 'slate'}>{mfaEnabled ? 'enabled' : 'not enabled'}</Badge>
          </div>
          {mfaErr && <p className="mb-2 rounded-lg bg-rose-50 px-3 py-2 text-xs text-rose-700">{mfaErr}</p>}
          {mfaMsg && <p className="mb-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-700">{mfaMsg}</p>}
          {mfaBackupCodes && (
            <div className="mb-3 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
              <p className="font-semibold">Backup codes (shown once)</p>
              <div className="mt-1 grid grid-cols-2 gap-1 font-mono">{mfaBackupCodes.map((c) => <span key={c}>{c}</span>)}</div>
            </div>
          )}
          {!mfaEnabled && !mfaSetupData && (
            <>
              <p className="text-sm text-slate-500">Add a TOTP authenticator (Google Authenticator, 1Password, Aegis, …). Password alone will stop being enough to sign in.</p>
              <button className="btn-primary btn-sm mt-3" onClick={startMfa}>Enable two-factor</button>
            </>
          )}
          {!mfaEnabled && mfaSetupData && (
            <div className="space-y-2 text-sm">
              <p className="text-slate-500">Add this secret to your authenticator, then confirm with a current code.</p>
              <p className="rounded-lg bg-slate-100 px-3 py-2 font-mono text-xs break-all dark:bg-slate-800">{mfaSetupData.secret}</p>
              <p className="text-[11px] text-slate-400 break-all">{mfaSetupData.otpauthUrl}</p>
              <div className="flex gap-2">
                <input className="input" placeholder="123456" value={mfaCode} onChange={(e) => setMfaCode(e.target.value)} aria-label="Confirmation code" />
                <button className="btn-primary btn-sm" onClick={confirmMfa} disabled={mfaCode.trim().length < 6}>Confirm</button>
              </div>
            </div>
          )}
          {mfaEnabled && (
            <div className="space-y-2 text-sm">
              <p className="text-slate-500">Disabling requires your password and a current code (or a backup code).</p>
              <input className="input" type="password" placeholder="Account password" value={mfaDisable.password} onChange={(e) => setMfaDisable({ ...mfaDisable, password: e.target.value })} aria-label="Account password" />
              <input className="input" placeholder="123456 or backup code" value={mfaDisable.code} onChange={(e) => setMfaDisable({ ...mfaDisable, code: e.target.value })} aria-label="Disable code" />
              <button className="btn-danger btn-sm" onClick={disableMfa} disabled={!mfaDisable.password || mfaDisable.code.trim().length < 6}>Disable two-factor</button>
            </div>
          )}
        </Card>

        <Card className="p-5">
          <div className="mb-3 flex items-center gap-2">
            <ShieldCheck size={16} className="text-brand-600" />
            <h3 className="font-bold">MFA enforcement</h3>
            <Badge tone={mfaPolicy?.enforced ? 'amber' : 'slate'}>{mfaPolicy?.enforced ? 'policy active' : 'optional'}</Badge>
          </div>
          {!mfaPolicy ? <p className="text-sm text-slate-500">Policy is visible to admins only.</p> : (
            <>
              <p className="text-sm text-slate-500">
                Required roles must enroll before they can use the API beyond enrollment and read-only security views.
                The platform owner stays break-glass.
              </p>
              <div className="mt-3 flex flex-wrap gap-3">
                {(mfaPolicy.roles || []).map((role) => (
                  <label key={role} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={policyRoles.includes(role)}
                      disabled={!canManage}
                      onChange={(e) => setPolicyRoles(e.target.checked ? [...policyRoles, role] : policyRoles.filter((r) => r !== role))}
                    />
                    {role}
                  </label>
                ))}
              </div>
              {mfaPolicy.usersRequiredWithoutMfa?.length > 0 && (
                <p className="mt-2 text-xs text-amber-700">{mfaPolicy.usersRequiredWithoutMfa.length} account(s) still need to enroll.</p>
              )}
              {policyMsg && <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">{policyMsg}</p>}
              {canManage && <button className="btn-primary btn-sm mt-3" onClick={savePolicy}>Save policy</button>}
            </>
          )}
        </Card>

        <Card className="p-5">
          <div className="mb-3 flex items-center gap-2">
            <KeyRound size={16} className="text-brand-600" />
            <h3 className="font-bold">MFA recovery</h3>
            <Badge tone="slate">{mfaUsers.filter((u) => u.mfaEnabled).length} enrolled</Badge>
          </div>
          <p className="text-sm text-slate-500">Lost device? Another administrator can reset the factor here. Sessions are revoked and backup codes invalidated; self-reset is refused.</p>
          {recoveryMsg && <p className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-slate-800 dark:text-slate-300">{recoveryMsg}</p>}
          <ul className="mt-3 divide-y divide-slate-100 text-sm dark:divide-slate-800">
            {mfaUsers.filter((u) => u.mfaEnabled).length === 0 ? (
              <li className="py-2 text-slate-500">No staff member has enrolled yet.</li>
            ) : mfaUsers.filter((u) => u.mfaEnabled).map((staff) => (
              <li key={staff.id} className="flex items-center justify-between gap-3 py-2">
                <div>
                  <p className="font-medium">{staff.name} <span className="text-xs text-slate-500">· {staff.role}</span></p>
                  <p className="text-[11px] text-slate-500">{staff.email} · {staff.backupCodesRemaining} backup code(s)</p>
                </div>
                {canManage && staff.id !== user?.id && (
                  <button className="btn-ghost btn-sm" onClick={() => resetMfa(staff)}>Reset</button>
                )}
              </li>
            ))}
          </ul>
        </Card>

        <Card className="p-5">
          <div className="mb-3 flex items-center gap-2"><Laptop size={16} className="text-brand-600" /><h3 className="font-bold">Recent sessions</h3></div>
          <div className="max-h-56 overflow-y-auto">
            <table className="w-full">
              <thead className="bg-slate-50"><tr><th className="th">User</th><th className="th">Device</th><th className="th">IP</th><th className="th">Last seen</th><th className="th" /></tr></thead>
              <tbody>
                {sessions.slice(0, 20).map((s) => (
                  <tr key={s.id} className="row">
                    <td className="td text-sm">
                      {s.user}
                      {s.current ? <Badge tone="green">this device</Badge> : null}
                      {s.revoked_at ? <Badge tone="slate">revoked</Badge> : null}
                    </td>
                    <td className="td text-xs text-slate-500">{s.device || 'unknown'}</td>
                    <td className="td font-mono text-xs">{s.ip}</td>
                    <td className="td text-xs text-slate-500">{fmtDateTime(s.last_seen_at || s.created_at)}</td>
                    <td className="td text-right">
                      {canManage && !s.revoked_at && !s.current ? (
                        <button className="btn-ghost btn-sm" onClick={() => revokeSession(s.id)}>Sign out</button>
                      ) : null}
                    </td>
                  </tr>
                ))}
                {sessions.length === 0 && <tr><td className="td text-center text-sm text-slate-500" colSpan={5}>No sessions recorded yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-4">
          <div>
            <h3 className="font-bold">Backups</h3>
            <p className="text-xs text-slate-500">Full snapshots (JSON store + relational core) with SHA-256 verification.</p>
          </div>
          {canManage && <button className="btn-primary btn-sm" onClick={createBackup} disabled={busy}><Download size={14} /> {busy ? 'Creating…' : 'Create backup'}</button>}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-slate-50"><tr><th className="th">Backup</th><th className="th">Created</th><th className="th">By</th><th className="th">Size</th><th className="th">Checksum</th><th className="th text-right">Actions</th></tr></thead>
            <tbody>
              {backups.map((b) => (
                <tr key={b.id} className="row">
                  <td className="td font-mono text-xs">{b.id}</td>
                  <td className="td text-xs">{fmtDateTime(b.createdAt)}</td>
                  <td className="td text-xs">{b.createdBy}</td>
                  <td className="td text-xs">{Math.round((b.size || 0) / 1024)} KB</td>
                  <td className="td font-mono text-[10px] text-slate-400">{(b.checksum || '').slice(0, 16)}…</td>
                  <td className="td">
                    <div className="flex justify-end gap-1">
                      <button className="btn-ghost btn-sm" onClick={() => verify(b)}>Verify</button>
                      {canManage && <button className="btn-ghost btn-sm" onClick={() => restore(b)}><RotateCcw size={12} /> Restore</button>}
                      {canManage && <button className="rounded-lg p-1.5 text-rose-500 hover:bg-rose-50" onClick={() => remove(b)}><Trash2 size={14} /></button>}
                    </div>
                  </td>
                </tr>
              ))}
              {backups.length === 0 && <tr><td className="td text-center text-sm text-slate-500" colSpan={6}>No backups yet — create the first snapshot.</td></tr>}
            </tbody>
          </table>
        </div>
        {integrity && (
          <div className={`border-t px-5 py-3 text-xs ${integrity.ok ? 'border-slate-100 bg-emerald-50 text-emerald-800 dark:border-slate-800 dark:bg-emerald-900/20 dark:text-emerald-200' : 'border-slate-100 bg-rose-50 text-rose-800 dark:bg-rose-900/20'}`}>
            Integrity check: {integrity.ok ? 'passed' : `${integrity.issues.length} issue(s) — ${integrity.issues.slice(0, 3).join('; ')}`}
            {integrity.sqlite?.integrity && <span className="ml-2">· SQLite: {integrity.sqlite.integrity}</span>}
          </div>
        )}
      </Card>

      <Modal open={pwModal} onClose={() => setPwModal(false)} title="Change password"
        footer={<><button className="btn-ghost" onClick={() => setPwModal(false)}>Cancel</button><button className="btn-primary" onClick={changePw}>Update password</button></>}>
        <div className="space-y-3">
          <Field label="Current password"><Input type="password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} /></Field>
          <Field label="New password" hint="Minimum 6 characters"><Input type="password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} /></Field>
        </div>
      </Modal>

      <Modal open={resetModal} onClose={() => { setResetModal(false); setResetResult(null); }} title="Password reset"
        footer={<><button className="btn-ghost" onClick={() => setResetModal(false)}>Close</button><button className="btn-primary" onClick={forgot}>Send reset link</button></>}>
        <div className="space-y-3">
          <Field label="Account email"><Input value={resetForm.email} onChange={(e) => setResetForm({ email: e.target.value })} placeholder="user@company.com" /></Field>
          <p className="text-xs text-slate-500">Responses never reveal whether an account exists. Reset tokens are single-use and expire in 30 minutes.</p>
          {resetResult && (
            <div className="rounded-lg bg-slate-50 p-3 text-xs dark:bg-slate-950">
              <p>{resetResult.message}</p>
              {resetResult.devToken && (
                <p className="mt-2 break-all font-mono text-[10px] text-amber-700 dark:text-amber-300">DEV TOKEN: {resetResult.devToken}</p>
              )}
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}
