import React, { useCallback, useEffect, useRef, useState } from 'react';
import { NavLink, useNavigate, Outlet, Link } from 'react-router-dom';
import {
  LayoutDashboard, Users, Wifi, ReceiptText, LifeBuoy, Network, Wrench, BarChart3, Settings,
  LogOut, Bell, Menu, X, ShieldCheck, Gauge, UserCog, Boxes, TrendingUp, Wallet, Search,
  ScrollText, Command, Building2, Layers, PlugZap, ShieldAlert, Sun, Moon, Zap, Sparkles, GitBranch,
} from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { hasPerm } from '../lib/perms';
import { useAuth } from '../context/AuthContext';
import { api, fmtDateTime, initials } from '../lib/api';
import { Badge, cx } from './ui';

const NAV = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, roles: ['admin', 'manager', 'support', 'technician'] },
  { to: '/customers', label: 'Customers', icon: Users, roles: ['admin', 'manager', 'support'] },
  { to: '/leads', label: 'Sales Pipeline', icon: TrendingUp, roles: ['admin', 'manager', 'support'] },
  { to: '/plans', label: 'Plans', icon: Wifi, roles: ['admin', 'manager'] },
  { to: '/billing', label: 'Billing', icon: ReceiptText, roles: ['admin', 'manager', 'support'] },
  { to: '/finance', label: 'Finance & P&L', icon: Wallet, roles: ['admin', 'manager'] },
  { to: '/tickets', label: 'Support Tickets', icon: LifeBuoy, roles: ['admin', 'manager', 'support', 'technician'] },
  { to: '/network', label: 'Network', icon: Network, roles: ['admin', 'manager', 'technician'] },
  { to: '/inventory', label: 'Inventory', icon: Boxes, roles: ['admin', 'manager', 'technician'] },
  { to: '/jobs', label: 'Field Jobs', icon: Wrench, roles: ['admin', 'manager', 'support', 'technician'] },
  { to: '/usage', label: 'Usage', icon: Gauge, roles: ['admin', 'manager'] },
  { to: '/reports', label: 'Reports', icon: BarChart3, roles: ['admin', 'manager'] },
  { to: '/insights', label: 'AI Insights', icon: Sparkles, roles: ['admin', 'manager'] },
  { to: '/twin', label: 'Digital Twin', icon: GitBranch, roles: ['admin', 'manager', 'technician'] },
  { to: '/audit', label: 'Audit Trail', icon: ScrollText, roles: ['admin', 'manager'] },
  { to: '/tenants', label: 'Tenants & Branches', icon: Building2, roles: ['super_admin', 'admin', 'manager'], perm: 'tenants.view' },
  { to: '/ipam', label: 'IP Addresses', icon: Layers, roles: ['super_admin', 'admin', 'manager', 'technician'], perm: 'ipam.view' },
  { to: '/automation', label: 'Automation', icon: Zap, roles: ['admin', 'manager', 'support'], perm: 'billing.view' },
  { to: '/integrations', label: 'Integrations', icon: PlugZap, roles: ['super_admin', 'admin', 'manager'], perm: 'integrations.view' },
  { to: '/security', label: 'Security & Backups', icon: ShieldAlert, roles: ['super_admin', 'admin', 'manager'], perm: 'security.view' },
  { to: '/users', label: 'Staff & Roles', icon: UserCog, roles: ['admin', 'super_admin'] },
  { to: '/settings', label: 'Settings', icon: Settings, roles: ['admin', 'manager'] },
  { to: '/profile', label: 'My Account', icon: ShieldCheck, roles: ['admin', 'manager', 'support', 'technician'] },
];

function NotificationPanel({ onClose }) {
  const [items, setItems] = useState([]);
  const load = () => api.get('/notifications').then(setItems).catch(() => {});
  useEffect(() => { load(); }, []);
  const readAll = async () => { await api.put('/notifications/read-all'); load(); window.dispatchEvent(new Event('notifications-read')); };
  return (
    <div className="absolute right-0 top-12 z-40 w-80 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl fade-in">
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
        <p className="text-sm font-bold text-slate-900">Notifications</p>
        <button className="text-xs font-semibold text-brand-600 hover:underline" onClick={readAll}>Mark all read</button>
      </div>
      <div className="max-h-80 overflow-y-auto">
        {items.length === 0 && <p className="px-4 py-6 text-center text-sm text-slate-500">No notifications</p>}
        {items.map((n) => (
          <div key={n.id} className={cx('border-b border-slate-50 px-4 py-3 hover:bg-slate-50', !n.read && 'bg-brand-50/40')}>
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold text-slate-800">{n.title}</p>
              <Badge tone={n.type === 'outage' ? 'offline' : n.type === 'billing' ? 'overdue' : 'open'}>{n.type}</Badge>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">{n.message}</p>
            <p className="mt-1 text-[11px] text-slate-400">{fmtDateTime(n.date)}</p>
          </div>
        ))}
      </div>
      <button onClick={onClose} className="w-full bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100">Close</button>
    </div>
  );
}

function CommandPalette({ open, onClose }) {
  const [q, setQ] = useState('');
  const [results, setResults] = useState(null);
  const [active, setActive] = useState(0);
  const navigate = useNavigate();
  const inputRef = useRef(null);

  useEffect(() => {
    if (open) { setQ(''); setResults(null); setActive(0); setTimeout(() => inputRef.current?.focus(), 50); }
  }, [open]);

  useEffect(() => {
    if (!q || q.length < 2) { setResults(null); return; }
    const t = setTimeout(() => { api.get(`/search?q=${encodeURIComponent(q)}`).then(setResults).catch(() => setResults(null)); }, 220);
    return () => clearTimeout(t);
  }, [q]);

  const groups = results ? [
    ['Customers', results.customers, Users],
    ['Tickets', results.tickets, LifeBuoy],
    ['Invoices', results.invoices, ReceiptText],
    ['Leads', results.leads, TrendingUp],
  ].filter(([, items]) => items.length > 0) : [];

  const flat = groups.flatMap(([label, items]) => items.map((i) => ({ ...i, group: label })));

  const go = useCallback((item) => { if (!item) return; navigate(item.to); onClose(); }, [navigate, onClose]);

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => Math.min(flat.length - 1, a + 1)); }
    if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    if (e.key === 'Enter') { e.preventDefault(); go(flat[active]); }
    if (e.key === 'Escape') onClose();
  };

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[60] flex items-start justify-center bg-slate-900/40 p-4 pt-[12vh]" onMouseDown={onClose}>
      <div className="w-full max-w-lg overflow-hidden rounded-xl bg-white shadow-2xl fade-in" onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 border-b border-slate-100 px-4">
          <Search size={16} className="text-slate-400" />
          <input
            ref={inputRef} value={q} onChange={(e) => { setQ(e.target.value); setActive(0); }} onKeyDown={onKeyDown}
            placeholder="Search customers, tickets, invoices, leads…"
            className="w-full bg-transparent py-3.5 text-sm outline-none placeholder:text-slate-400"
          />
          <kbd className="rounded border border-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-400">ESC</kbd>
        </div>
        <div className="max-h-80 overflow-y-auto p-2">
          {!q && <p className="px-3 py-6 text-center text-xs text-slate-400">Type at least 2 characters to search across the platform.</p>}
          {q && !results && <p className="px-3 py-6 text-center text-xs text-slate-400">Searching…</p>}
          {results && flat.length === 0 && <p className="px-3 py-6 text-center text-xs text-slate-400">No matches for “{q}”.</p>}
          {groups.map(([label, items, Icon]) => (
            <div key={label} className="mb-1">
              <p className="px-2 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">{label}</p>
              {items.map((item) => {
                const idx = flat.findIndex((f) => f.id === item.id && f.group === label);
                return (
                  <button
                    key={`${label}-${item.id}`} onMouseEnter={() => setActive(idx)} onClick={() => go(item)}
                    className={cx('flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left', idx === active ? 'bg-brand-50' : 'hover:bg-slate-50')}
                  >
                    <Icon size={15} className="text-slate-400" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-slate-800">{item.label}</span>
                      <span className="block truncate text-[11px] text-slate-500">{item.sub}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function Layout() {
  const { user, logout } = useAuth();
  const { theme, toggle } = useTheme();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [notif, setNotif] = useState(false);
  const [unread, setUnread] = useState(0);
  const [palette, setPalette] = useState(false);

  const loadUnread = () => api.get('/notifications').then((n) => setUnread(n.filter((x) => !x.read).length)).catch(() => {});

  useEffect(() => { loadUnread(); }, []);
  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((v) => !v); }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('notifications-read', loadUnread);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('notifications-read', loadUnread); };
  }, []);

  const nav = NAV.filter((n) => (n.roles.includes(user?.role) || user?.role === 'super_admin') && hasPerm(user, n.perm));
  const doLogout = () => { logout(); navigate('/login'); };

  return (
    <div className="min-h-screen bg-slate-50">
      <aside className={cx('fixed inset-y-0 left-0 z-40 w-64 transform bg-ink-900 text-slate-300 transition-transform lg:translate-x-0', open ? 'translate-x-0' : '-translate-x-full')}>
        <div className="flex h-16 items-center gap-2 border-b border-white/10 px-5">
          <div className="grid h-9 w-9 place-items-center rounded-lg bg-brand-600 text-white"><ShieldCheck size={20} /></div>
          <div>
            <p className="text-sm font-extrabold tracking-wide text-white">ISP ARENA</p>
            <p className="text-[11px] text-slate-400">Management Suite</p>
          </div>
          <button className="ml-auto text-slate-400 lg:hidden" onClick={() => setOpen(false)}><X size={18} /></button>
        </div>
        <nav className="space-y-0.5 overflow-y-auto px-3 py-3" style={{ maxHeight: 'calc(100vh - 4rem - 72px)' }}>
          {nav.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} end={to === '/'} onClick={() => setOpen(false)}
              className={({ isActive }) => cx('flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition', isActive ? 'bg-brand-600 text-white shadow-sm' : 'hover:bg-white/5 hover:text-white')}>
              <Icon size={17} /> {label}
            </NavLink>
          ))}
        </nav>
        <div className="absolute bottom-0 w-full border-t border-white/10 p-3">
          <Link to="/profile" className="flex items-center gap-3 rounded-lg bg-white/5 px-3 py-2 hover:bg-white/10">
            <div className="grid h-9 w-9 place-items-center rounded-full bg-brand-600 text-sm font-bold text-white">{user?.avatar || initials(user?.name)}</div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-white">{user?.name}</p>
              <p className="truncate text-[11px] capitalize text-slate-400">{user?.role}</p>
            </div>
          </Link>
          <button onClick={doLogout} className="mt-1 flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-400 hover:bg-white/5 hover:text-white">
            <LogOut size={14} /> Sign out
          </button>
        </div>
      </aside>

      {open && <div className="fixed inset-0 z-30 bg-slate-900/40 lg:hidden" onClick={() => setOpen(false)} />}

      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-slate-200 bg-white/90 px-4 backdrop-blur dark:border-slate-800 dark:bg-slate-950/80 sm:px-6">
          <button className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 lg:hidden" onClick={() => setOpen(true)}><Menu size={20} /></button>
          <div className="hidden sm:block">
            <p className="text-sm font-semibold text-slate-800">Welcome back, {user?.name?.split(' ')[0]} 👋</p>
            <p className="text-xs text-slate-500">Here's what's happening across your network today.</p>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <button onClick={toggle} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800" title="Toggle theme">
              {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            <button onClick={() => setPalette(true)} className="hidden items-center gap-2 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-500 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 sm:flex">
              <Search size={14} /> Search
              <kbd className="ml-2 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-semibold"><Command size={9} className="inline" /> K</kbd>
            </button>
            <div className="relative">
              <button onClick={() => setNotif((v) => !v)} className="relative rounded-lg p-2 text-slate-500 hover:bg-slate-100">
                <Bell size={19} />
                {unread > 0 && <span className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">{unread}</span>}
              </button>
              {notif && <NotificationPanel onClose={() => setNotif(false)} />}
            </div>
            <Link to="/profile" className="hidden items-center gap-2 rounded-lg border border-slate-200 px-2.5 py-1.5 sm:flex">
              <div className="grid h-7 w-7 place-items-center rounded-full bg-brand-600 text-xs font-bold text-white">{user?.avatar || initials(user?.name)}</div>
              <span className="text-xs font-semibold text-slate-700">{user?.name}</span>
            </Link>
          </div>
        </header>
        <main className="p-4 sm:p-6">
          <Outlet context={{ user }} />
        </main>
      </div>

      <CommandPalette open={palette} onClose={() => setPalette(false)} />
    </div>
  );
}
