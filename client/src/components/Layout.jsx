import React, { useEffect, useState } from 'react';
import { NavLink, useNavigate, Outlet } from 'react-router-dom';
import {
  LayoutDashboard, Users, Wifi, ReceiptText, LifeBuoy, Network, Wrench, BarChart3, Settings,
  LogOut, Bell, Menu, X, ShieldCheck, Gauge, UserCog, Home,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { api, fmtDateTime, initials } from '../lib/api';
import { Badge, cx } from './ui';

const NAV = [
  { to: '/', label: 'Dashboard', icon: LayoutDashboard, roles: ['admin', 'manager', 'support', 'technician'] },
  { to: '/customers', label: 'Customers', icon: Users, roles: ['admin', 'manager', 'support'] },
  { to: '/plans', label: 'Plans', icon: Wifi, roles: ['admin', 'manager'] },
  { to: '/billing', label: 'Billing', icon: ReceiptText, roles: ['admin', 'manager', 'support'] },
  { to: '/tickets', label: 'Support Tickets', icon: LifeBuoy, roles: ['admin', 'manager', 'support', 'technician'] },
  { to: '/network', label: 'Network', icon: Network, roles: ['admin', 'manager', 'technician'] },
  { to: '/jobs', label: 'Field Jobs', icon: Wrench, roles: ['admin', 'manager', 'support', 'technician'] },
  { to: '/usage', label: 'Usage', icon: Gauge, roles: ['admin', 'manager'] },
  { to: '/reports', label: 'Reports', icon: BarChart3, roles: ['admin', 'manager'] },
  { to: '/users', label: 'Staff & Roles', icon: UserCog, roles: ['admin'] },
  { to: '/settings', label: 'Settings', icon: Settings, roles: ['admin', 'manager'] },
];

function NotificationPanel({ onClose }) {
  const [items, setItems] = useState([]);
  const load = () => api.get('/notifications').then(setItems).catch(() => {});
  useEffect(() => { load(); }, []);
  const readAll = async () => { await api.put('/notifications/read-all'); load(); };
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

export default function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [notif, setNotif] = useState(false);
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    api.get('/notifications').then((n) => setUnread(n.filter((x) => !x.read).length)).catch(() => {});
  }, []);

  const nav = NAV.filter((n) => n.roles.includes(user?.role));
  const doLogout = () => { logout(); navigate('/login'); };

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Sidebar */}
      <aside className={cx('fixed inset-y-0 left-0 z-40 w-64 transform bg-ink-900 text-slate-300 transition-transform lg:translate-x-0', open ? 'translate-x-0' : '-translate-x-full')}>
        <div className="flex h-16 items-center gap-2 border-b border-white/10 px-5">
          <div className="grid h-9 w-9 place-items-center rounded-lg bg-brand-600 text-white"><ShieldCheck size={20} /></div>
          <div>
            <p className="text-sm font-extrabold tracking-wide text-white">ISP ARENA</p>
            <p className="text-[11px] text-slate-400">Management Suite</p>
          </div>
          <button className="ml-auto text-slate-400 lg:hidden" onClick={() => setOpen(false)}><X size={18} /></button>
        </div>
        <nav className="px-3 py-4 space-y-1 overflow-y-auto" style={{ maxHeight: 'calc(100vh - 4rem - 72px)' }}>
          {nav.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to} to={to} end={to === '/'} onClick={() => setOpen(false)}
              className={({ isActive }) => cx('flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition', isActive ? 'bg-brand-600 text-white shadow-sm' : 'hover:bg-white/5 hover:text-white')}
            >
              <Icon size={18} /> {label}
            </NavLink>
          ))}
        </nav>
        <div className="absolute bottom-0 w-full border-t border-white/10 p-3">
          <div className="flex items-center gap-3 rounded-lg bg-white/5 px-3 py-2">
            <div className="grid h-9 w-9 place-items-center rounded-full bg-brand-600 text-sm font-bold text-white">{user?.avatar || initials(user?.name)}</div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-semibold text-white">{user?.name}</p>
              <p className="truncate text-[11px] capitalize text-slate-400">{user?.role}</p>
            </div>
            <button onClick={doLogout} title="Logout" className="text-slate-400 hover:text-white"><LogOut size={16} /></button>
          </div>
        </div>
      </aside>

      {open && <div className="fixed inset-0 z-30 bg-slate-900/40 lg:hidden" onClick={() => setOpen(false)} />}

      {/* Main */}
      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-slate-200 bg-white/90 px-4 backdrop-blur sm:px-6">
          <button className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 lg:hidden" onClick={() => setOpen(true)}><Menu size={20} /></button>
          <div className="hidden sm:block">
            <p className="text-sm font-semibold text-slate-800">Welcome back, {user?.name?.split(' ')[0]} 👋</p>
            <p className="text-xs text-slate-500">Here's what's happening across your network today.</p>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <div className="relative">
              <button onClick={() => setNotif((v) => !v)} className="relative rounded-lg p-2 text-slate-500 hover:bg-slate-100">
                <Bell size={19} />
                {unread > 0 && <span className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-rose-600 px-1 text-[10px] font-bold text-white">{unread}</span>}
              </button>
              {notif && <NotificationPanel onClose={() => setNotif(false)} />}
            </div>
            <div className="hidden items-center gap-2 rounded-lg border border-slate-200 px-2.5 py-1.5 sm:flex">
              <div className="grid h-7 w-7 place-items-center rounded-full bg-brand-600 text-xs font-bold text-white">{user?.avatar || initials(user?.name)}</div>
              <span className="text-xs font-semibold text-slate-700">{user?.name}</span>
            </div>
          </div>
        </header>
        <main className="p-4 sm:p-6">
          <Outlet context={{ user }} />
        </main>
      </div>
    </div>
  );
}

export { Home };
