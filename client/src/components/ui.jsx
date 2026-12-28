import React, { useEffect } from 'react';
import { X, Loader2, Inbox, ChevronLeft, ChevronRight, Search } from 'lucide-react';

export const cx = (...a) => a.filter(Boolean).join(' ');

export function Card({ className = '', children, ...rest }) {
  return <div className={cx('card', className)} {...rest}>{children}</div>;
}

export function SectionTitle({ title, subtitle, action }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
      <div>
        <h2 className="text-lg font-bold text-slate-900">{title}</h2>
        {subtitle && <p className="text-sm text-slate-500 mt-0.5">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}

const BADGE = {
  active: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  online: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  paid: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  resolved: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  completed: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  suspended: 'bg-amber-50 text-amber-700 ring-amber-200',
  pending: 'bg-amber-50 text-amber-700 ring-amber-200',
  degraded: 'bg-amber-50 text-amber-700 ring-amber-200',
  scheduled: 'bg-sky-50 text-sky-700 ring-sky-200',
  in_progress: 'bg-sky-50 text-sky-700 ring-sky-200',
  open: 'bg-brand-50 text-brand-700 ring-brand-200',
  offline: 'bg-rose-50 text-rose-700 ring-rose-200',
  overdue: 'bg-rose-50 text-rose-700 ring-rose-200',
  churned: 'bg-slate-100 text-slate-600 ring-slate-200',
  cancelled: 'bg-slate-100 text-slate-600 ring-slate-200',
  closed: 'bg-slate-100 text-slate-600 ring-slate-200',
  critical: 'bg-rose-50 text-rose-700 ring-rose-200',
  high: 'bg-orange-50 text-orange-700 ring-orange-200',
  medium: 'bg-amber-50 text-amber-700 ring-amber-200',
  low: 'bg-slate-100 text-slate-600 ring-slate-200',
  admin: 'bg-violet-50 text-violet-700 ring-violet-200',
  manager: 'bg-brand-50 text-brand-700 ring-brand-200',
  support: 'bg-sky-50 text-sky-700 ring-sky-200',
  technician: 'bg-teal-50 text-teal-700 ring-teal-200',
  customer: 'bg-slate-100 text-slate-600 ring-slate-200',
};

export function Badge({ children, tone, className = '' }) {
  const key = String(tone ?? children ?? '').toLowerCase();
  return (
    <span className={cx('inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset whitespace-nowrap', BADGE[key] || 'bg-slate-100 text-slate-600 ring-slate-200', className)}>
      {String(children ?? '').replace(/_/g, ' ')}
    </span>
  );
}

export function StatCard({ label, value, sub, icon: Icon, tone = 'brand', trend }) {
  const tones = {
    brand: 'bg-brand-50 text-brand-600',
    emerald: 'bg-emerald-50 text-emerald-600',
    amber: 'bg-amber-50 text-amber-600',
    rose: 'bg-rose-50 text-rose-600',
    violet: 'bg-violet-50 text-violet-600',
    sky: 'bg-sky-50 text-sky-600',
  };
  return (
    <Card className="p-4 flex items-start gap-3">
      {Icon && <div className={cx('h-10 w-10 rounded-lg grid place-items-center shrink-0', tones[tone])}><Icon size={20} /></div>}
      <div className="min-w-0">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
        <p className="text-xl font-extrabold text-slate-900 mt-0.5 truncate">{value}</p>
        {(sub || trend) && (
          <p className="text-xs text-slate-500 mt-0.5 truncate">
            {trend && <span className={trend.startsWith('-') ? 'text-rose-600 font-semibold' : 'text-emerald-600 font-semibold'}>{trend} </span>}
            {sub}
          </p>
        )}
      </div>
    </Card>
  );
}

export function Modal({ open, onClose, title, children, footer, width = 'max-w-lg' }) {
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    if (open) document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/50 p-4 sm:p-8" onMouseDown={onClose}>
      <div className={cx('w-full rounded-xl bg-white shadow-xl fade-in', width)} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <h3 className="text-base font-bold text-slate-900">{title}</h3>
          <button onClick={onClose} className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <div className="px-5 py-4">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-slate-100 px-5 py-3 bg-slate-50/60 rounded-b-xl">{footer}</div>}
      </div>
    </div>
  );
}

export function Field({ label, children, hint }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-slate-400">{hint}</span>}
    </label>
  );
}

export function Input(props) { return <input {...props} className={cx('input', props.className)} />; }
export function Select({ children, ...props }) { return <select {...props} className={cx('input', props.className)}>{children}</select>; }
export function Textarea(props) { return <textarea {...props} className={cx('input', 'min-h-[84px]', props.className)} />; }

export function SearchBar({ value, onChange, placeholder = 'Search…' }) {
  return (
    <div className="relative">
      <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="input pl-9" />
    </div>
  );
}

export function Spinner({ label = 'Loading…' }) {
  return (
    <div className="flex items-center justify-center gap-2 py-16 text-slate-500">
      <Loader2 size={20} className="animate-spin" /> <span className="text-sm">{label}</span>
    </div>
  );
}

export function EmptyState({ title = 'Nothing here yet', subtitle, action }) {
  return (
    <div className="flex flex-col items-center justify-center py-14 text-center">
      <div className="h-12 w-12 rounded-full bg-slate-100 grid place-items-center text-slate-400"><Inbox size={22} /></div>
      <p className="mt-3 font-semibold text-slate-800">{title}</p>
      {subtitle && <p className="mt-1 text-sm text-slate-500 max-w-sm">{subtitle}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Pagination({ page, pages, total, onChange }) {
  if (!pages || pages <= 1) return null;
  return (
    <div className="flex items-center justify-between gap-3 border-t border-slate-100 px-4 py-3 text-sm text-slate-600">
      <span>{total} records · page {page} of {pages}</span>
      <div className="flex items-center gap-1">
        <button className="btn-ghost btn-sm" disabled={page <= 1} onClick={() => onChange(page - 1)}><ChevronLeft size={14} /> Prev</button>
        <button className="btn-ghost btn-sm" disabled={page >= pages} onClick={() => onChange(page + 1)}>Next <ChevronRight size={14} /></button>
      </div>
    </div>
  );
}

export function Progress({ value, tone = 'brand' }) {
  const tones = { brand: 'bg-brand-500', emerald: 'bg-emerald-500', amber: 'bg-amber-500', rose: 'bg-rose-500' };
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
      <div className={cx('h-full rounded-full transition-all', tones[tone])} style={{ width: `${Math.min(100, Math.max(0, value || 0))}%` }} />
    </div>
  );
}
