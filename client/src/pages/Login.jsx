import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ShieldCheck, ArrowRight, Loader2, Wifi, Users, ReceiptText, Network as NetIcon } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

const DEMOS = [
  { role: 'Admin', email: 'admin@isparena.com', password: 'admin123', tone: 'bg-violet-100 text-violet-700' },
  { role: 'Manager', email: 'manager@isparena.com', password: 'manager123', tone: 'bg-brand-100 text-brand-700' },
  { role: 'Support', email: 'support@isparena.com', password: 'support123', tone: 'bg-sky-100 text-sky-700' },
  { role: 'Technician', email: 'tech@isparena.com', password: 'tech123', tone: 'bg-teal-100 text-teal-700' },
  { role: 'Customer', email: 'customer@isparena.com', password: 'customer123', tone: 'bg-amber-100 text-amber-700' },
];

export default function Login() {
  const { login, verifyMfa } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('admin@isparena.com');
  const [password, setPassword] = useState('admin123');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [mfaToken, setMfaToken] = useState(null);
  const [code, setCode] = useState('');

  const submit = async (e) => {
    e.preventDefault();
    setError(''); setLoading(true);
    try {
      const user = await login(email, password);
      if (user?.mfaRequired) {
        setMfaToken(user.mfaToken);
        return;
      }
      navigate(user.role === 'customer' ? '/portal' : '/');
    } catch (err) {
      setError(err.message || 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  const submitCode = async (e) => {
    e.preventDefault();
    setError(''); setLoading(true);
    try {
      const user = await verifyMfa(mfaToken, code.trim());
      navigate(user.role === 'customer' ? '/portal' : '/');
    } catch (err) {
      setError(err.message || 'Verification failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      {/* Brand panel */}
      <div className="relative hidden flex-col justify-between overflow-hidden bg-ink-900 p-10 text-white lg:flex">
        <div className="absolute -right-24 -top-24 h-96 w-96 rounded-full bg-brand-600/30 blur-3xl" />
        <div className="absolute -bottom-32 -left-20 h-96 w-96 rounded-full bg-violet-600/20 blur-3xl" />
        <div className="relative">
          <div className="flex items-center gap-3">
            <div className="grid h-11 w-11 place-items-center rounded-xl bg-brand-600"><ShieldCheck size={24} /></div>
            <div>
              <p className="text-lg font-extrabold tracking-wide">ISP ARENA</p>
              <p className="text-xs text-slate-400">Complete ISP Management Suite</p>
            </div>
          </div>
          <h1 className="mt-16 max-w-md text-4xl font-extrabold leading-tight">
            Run your entire ISP from <span className="text-brand-400">one dashboard.</span>
          </h1>
          <p className="mt-4 max-w-md text-slate-300">
            Subscribers, billing, network health, field teams and support — unified in a single, modern control center built for growing ISPs.
          </p>
          <div className="mt-10 grid max-w-md grid-cols-2 gap-3">
            {[[Users, 'Subscribers', '48 seeded'], [ReceiptText, 'Invoicing', 'Auto-billing'], [NetIcon, 'Network', '12 nodes'], [Wifi, 'Plans', '12 plans']].map(([Icon, title, sub]) => (
              <div key={title} className="rounded-xl border border-white/10 bg-white/5 p-4">
                <Icon size={18} className="text-brand-400" />
                <p className="mt-2 text-sm font-semibold">{title}</p>
                <p className="text-xs text-slate-400">{sub}</p>
              </div>
            ))}
          </div>
        </div>
        <p className="relative text-xs text-slate-500">© {new Date().getFullYear()} ISP Arena. Demo environment.</p>
      </div>

      {/* Form panel */}
      <div className="flex items-center justify-center bg-slate-50 p-6">
        <div className="w-full max-w-md">
          <div className="mb-8 lg:hidden">
            <div className="flex items-center gap-2">
              <div className="grid h-10 w-10 place-items-center rounded-xl bg-ink-900 text-white"><ShieldCheck size={20} /></div>
              <p className="text-lg font-extrabold">ISP ARENA</p>
            </div>
          </div>
          <h2 className="text-2xl font-extrabold text-slate-900">Sign in to your account</h2>
          <p className="mt-1 text-sm text-slate-500">Use a demo account below or enter credentials.</p>

          {mfaToken ? (
            <form onSubmit={submitCode} className="mt-6 space-y-4">
              <p className="rounded-lg bg-brand-50 px-3 py-2 text-sm text-brand-900 dark:bg-brand-900/30 dark:text-brand-100">
                Two-factor authentication is enabled. Enter the current code from your authenticator app, or one unused backup code.
              </p>
              <div>
                <label className="label" htmlFor="mfa-code">Authentication code</label>
                <input
                  id="mfa-code" className="input" inputMode="numeric" autoComplete="one-time-code"
                  value={code} onChange={(e) => setCode(e.target.value)} autoFocus
                  placeholder="123456 or ABCD-EFGH" required
                />
              </div>
              {error && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm font-medium text-rose-700">{error}</p>}
              <button disabled={loading || code.trim().length < 6} className="btn-primary w-full py-2.5">
                {loading ? <><Loader2 size={16} className="animate-spin" /> Verifying…</> : <>Verify <ArrowRight size={16} /></>}
              </button>
              <button type="button" className="btn-ghost w-full" onClick={() => { setMfaToken(null); setCode(''); setError(''); }}>
                Back to sign in
              </button>
            </form>
          ) : (
          <form onSubmit={submit} className="mt-6 space-y-4">
            <div>
              <label className="label">Email address</label>
              <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="username" />
            </div>
            <div>
              <label className="label">Password</label>
              <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required autoComplete="current-password" />
            </div>
            {error && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm font-medium text-rose-700">{error}</p>}
            <button disabled={loading} className="btn-primary w-full py-2.5">
              {loading ? <><Loader2 size={16} className="animate-spin" /> Signing in…</> : <>Sign in <ArrowRight size={16} /></>}
            </button>
          </form>
          )}

          <div className="mt-6">
            <p className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">Quick demo login</p>
            <div className="flex flex-wrap gap-2">
              {DEMOS.map((d) => (
                <button
                  key={d.role}
                  type="button"
                  onClick={() => { setEmail(d.email); setPassword(d.password); }}
                  className={`rounded-full px-3 py-1.5 text-xs font-semibold ${d.tone} hover:brightness-95`}
                >
                  {d.role}
                </button>
              ))}
            </div>
            <p className="mt-3 text-xs text-slate-400">Password is the role name in lowercase + 123 (e.g. admin123).</p>
          </div>
        </div>
      </div>
    </div>
  );
}
