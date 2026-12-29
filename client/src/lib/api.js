// Sessions live in HttpOnly cookies; this key only exists to clean up tokens that
// older builds wrote to localStorage.
const LEGACY_TOKEN_KEY = 'isp_arena_token';
const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function getToken() {
  return localStorage.getItem(LEGACY_TOKEN_KEY);
}
export function setToken(t) {
  if (t) localStorage.setItem(LEGACY_TOKEN_KEY, t);
  else localStorage.removeItem(LEGACY_TOKEN_KEY);
}

function readCookie(name) {
  const match = document.cookie.split(';').map((c) => c.trim()).find((c) => c.startsWith(`${name}=`));
  return match ? decodeURIComponent(match.slice(name.length + 1)) : null;
}

async function request(path, options = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const headers = { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) };
  const legacy = getToken();
  if (legacy) headers.Authorization = `Bearer ${legacy}`;
  if (UNSAFE.has(method)) {
    const csrf = readCookie('isp_csrf');
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }
  const res = await fetch(`/api${path}`, { ...options, headers, credentials: 'same-origin' });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
  if (!res.ok) {
    const err = new Error((data && data.error) || `Request failed (${res.status})`);
    err.status = res.status;
    err.stage = data && data.stage;
    err.body = data;
    throw err;
  }
  return data;
}

export const api = {
  get: (p) => request(p),
  post: (p, body) => request(p, { method: 'POST', body: JSON.stringify(body || {}) }),
  put: (p, body) => request(p, { method: 'PUT', body: JSON.stringify(body || {}) }),
  del: (p) => request(p, { method: 'DELETE' }),
};

export const money = (n) =>
  new Intl.NumberFormat('en-PK', { style: 'currency', currency: 'PKR', maximumFractionDigits: 0 }).format(Number(n || 0));

export const num = (n) => new Intl.NumberFormat('en-US').format(Number(n || 0));

export const fmtDate = (d) =>
  d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

export const fmtDateTime = (d) =>
  d ? new Date(d).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';

export const initials = (name = '') =>
  name.split(' ').filter(Boolean).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
