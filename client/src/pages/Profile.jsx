import React, { useState } from 'react';
import { UserCog, KeyRound, ShieldCheck, Save } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { Badge, Card, Field, Input, SectionTitle } from '../components/ui';

export default function Profile() {
  const { user, refresh } = useAuth();
  const [profile, setProfile] = useState({ name: user?.name || '', email: user?.email || '' });
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [msg, setMsg] = useState('');
  const [pwMsg, setPwMsg] = useState('');
  const [err, setErr] = useState('');
  const [pwErr, setPwErr] = useState('');

  const saveProfile = async (e) => {
    e.preventDefault(); setErr(''); setMsg('');
    try { await api.put('/auth/profile', profile); await refresh(); setMsg('Profile updated.'); }
    catch (e) { setErr(e.message); }
  };

  const changePassword = async (e) => {
    e.preventDefault(); setPwErr(''); setPwMsg('');
    if (pw.newPassword !== pw.confirm) return setPwErr('New passwords do not match.');
    try {
      await api.post('/auth/change-password', { currentPassword: pw.currentPassword, newPassword: pw.newPassword });
      setPw({ currentPassword: '', newPassword: '', confirm: '' });
      setPwMsg('Password changed successfully.');
    } catch (e) { setPwErr(e.message); }
  };

  return (
    <div className="space-y-5 fade-in">
      <SectionTitle title="My Account" subtitle="Update your profile details and password." />

      <Card className="p-5">
        <div className="flex items-center gap-4">
          <div className="grid h-16 w-16 place-items-center rounded-2xl bg-brand-600 text-xl font-extrabold text-white">
            {(user?.name || '').split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase()}
          </div>
          <div>
            <p className="text-lg font-extrabold text-slate-900">{user?.name}</p>
            <p className="text-sm text-slate-500">{user?.email}</p>
            <div className="mt-1 flex items-center gap-2">
              <Badge tone={user?.role}>{user?.role}</Badge>
              <span className="inline-flex items-center gap-1 text-xs text-emerald-600"><ShieldCheck size={12} /> authenticated</span>
            </div>
          </div>
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="p-5">
          <div className="mb-3 flex items-center gap-2"><UserCog size={16} className="text-brand-600" /><h3 className="font-bold">Profile details</h3></div>
          <form onSubmit={saveProfile} className="space-y-3">
            <Field label="Full name"><Input value={profile.name} onChange={(e) => setProfile({ ...profile, name: e.target.value })} /></Field>
            <Field label="Email address"><Input type="email" value={profile.email} onChange={(e) => setProfile({ ...profile, email: e.target.value })} /></Field>
            {err && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
            {msg && <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{msg}</p>}
            <button className="btn-primary"><Save size={15} /> Save changes</button>
          </form>
        </Card>

        <Card className="p-5">
          <div className="mb-3 flex items-center gap-2"><KeyRound size={16} className="text-brand-600" /><h3 className="font-bold">Change password</h3></div>
          <form onSubmit={changePassword} className="space-y-3">
            <Field label="Current password"><Input type="password" value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} /></Field>
            <Field label="New password" hint="Minimum 6 characters."><Input type="password" value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} /></Field>
            <Field label="Confirm new password"><Input type="password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} /></Field>
            {pwErr && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{pwErr}</p>}
            {pwMsg && <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{pwMsg}</p>}
            <button className="btn-primary"><KeyRound size={15} /> Update password</button>
          </form>
        </Card>
      </div>
    </div>
  );
}
