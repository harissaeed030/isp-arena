const express = require('express');
const bcrypt = require('bcryptjs');
const { readDB, updateDB, uid } = require('./db');
const { signToken, authRequired, requireRole } = require('./middleware/auth');

const router = express.Router();

// ---------- helpers ----------
function paginate(list, req) {
  const page = Math.max(1, parseInt(req.query.page || '1', 10));
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit || '20', 10)));
  const total = list.length;
  const items = list.slice((page - 1) * limit, page * limit);
  return { items, total, page, limit, pages: Math.max(1, Math.ceil(total / limit)) };
}
function monthKey(offset = 0) { const d = new Date(); d.setMonth(d.getMonth() - offset); return d.toISOString().slice(0, 7); }
function enrichCustomer(db, c) {
  const plan = db.plans.find((p) => p.id === c.planId);
  const sub = db.subscriptions.find((s) => s.customerId === c.id);
  const openTickets = db.tickets.filter((t) => t.customerId === c.id && !['resolved', 'closed'].includes(t.status)).length;
  const overdue = db.invoices.filter((i) => i.customerId === c.id && i.status === 'overdue').length;
  return { ...c, plan, subscription: sub || null, openTickets, overdueCount: overdue };
}

// ---------- auth ----------
router.post('/auth/login', (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'Email and password required.' });
  const db = readDB();
  const user = db.users.find((u) => u.email.toLowerCase() === String(email).toLowerCase());
  if (!user || !bcrypt.compareSync(password, user.password)) return res.status(401).json({ error: 'Invalid email or password.' });
  if (user.active === false) return res.status(403).json({ error: 'Account disabled. Contact admin.' });
  const token = signToken(user);
  res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role, avatar: user.avatar, customerId: user.customerId || null } });
});

router.get('/auth/me', authRequired, (req, res) => {
  const db = readDB();
  const user = db.users.find((u) => u.id === req.user.id);
  res.json({ user: { id: user.id, name: user.name, email: user.email, role: user.role, avatar: user.avatar, customerId: user.customerId || null } });
});

// ---------- dashboard ----------
router.get('/dashboard', authRequired, (req, res) => {
  const db = readDB();
  const activeCustomers = db.customers.filter((c) => c.status === 'active').length;
  const totalCustomers = db.customers.length;
  const mrr = db.customers.filter((c) => c.status === 'active').reduce((s, c) => {
    const p = db.plans.find((x) => x.id === c.planId); return s + (p ? p.price : 0);
  }, 0);
  const thisMonth = monthKey(0);
  const monthInvoices = db.invoices.filter((i) => i.month === thisMonth);
  const collected = monthInvoices.reduce((s, i) => s + (i.paidAmount || 0), 0);
  const billed = monthInvoices.reduce((s, i) => s + i.amount, 0);
  const overdue = db.invoices.filter((i) => i.status === 'overdue');
  const overdueAmount = overdue.reduce((s, i) => s + (i.amount - (i.paidAmount || 0)), 0);
  const openTickets = db.tickets.filter((t) => !['resolved', 'closed'].includes(t.status));
  const criticalTickets = openTickets.filter((t) => t.priority === 'critical').length;
  const nodes = db.nodes;
  const avgUptime = nodes.length ? (nodes.reduce((s, n) => s + n.uptime, 0) / nodes.length) : 0;
  const totalCapacity = nodes.reduce((s, n) => s + n.capacity, 0);
  const totalUsed = nodes.reduce((s, n) => s + n.used, 0);

  // revenue last 6 months
  const revenueTrend = [];
  for (let m = 5; m >= 0; m--) {
    const key = monthKey(m);
    const invs = db.invoices.filter((i) => i.month === key);
    revenueTrend.push({ month: key, billed: invs.reduce((s, i) => s + i.amount, 0), collected: invs.reduce((s, i) => s + (i.paidAmount || 0), 0), customers: new Set(invs.map((i) => i.customerId)).size });
  }
  // bandwidth by node
  const bandwidth = nodes.map((n) => ({ name: n.name.split('(')[0].trim(), used: n.used, capacity: n.capacity, pct: Math.round((n.used / n.capacity) * 100) }));
  // plan distribution
  const planDist = db.plans.map((p) => ({ name: p.name, count: db.customers.filter((c) => c.planId === p.id && c.status === 'active').length, revenue: db.customers.filter((c) => c.planId === p.id && c.status === 'active').length * p.price })).filter((x) => x.count > 0);
  // city distribution
  const cityMap = {};
  db.customers.filter((c) => c.status === 'active').forEach((c) => { cityMap[c.city] = (cityMap[c.city] || 0) + 1; });
  const cityDist = Object.entries(cityMap).map(([city, count]) => ({ city, count })).sort((a, b) => b.count - a.count);

  const recentInvoices = [...db.invoices].sort((a, b) => b.issueDate.localeCompare(a.issueDate)).slice(0, 8).map((i) => ({ ...i, customer: db.customers.find((c) => c.id === i.customerId) }));
  const recentTickets = [...db.tickets].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 6).map((t) => ({ ...t, customer: db.customers.find((c) => c.id === t.customerId) }));
  const outages = nodes.filter((n) => n.status !== 'online');

  res.json({
    kpis: { activeCustomers, totalCustomers, mrr, collected, billed, collectionRate: billed ? Math.round((collected / billed) * 100) : 0, overdueCount: overdue.length, overdueAmount, openTickets: openTickets.length, criticalTickets, avgUptime: Math.round(avgUptime * 100) / 100, totalCapacity, totalUsed, utilization: totalCapacity ? Math.round((totalUsed / totalCapacity) * 100) : 0 },
    revenueTrend, bandwidth, planDist, cityDist, recentInvoices, recentTickets, outages,
  });
});

// ---------- customers ----------
router.get('/customers', authRequired, (req, res) => {
  const db = readDB();
  let list = db.customers.map((c) => enrichCustomer(db, c));
  const q = (req.query.q || '').toLowerCase();
  if (q) list = list.filter((c) => c.name.toLowerCase().includes(q) || c.email.toLowerCase().includes(q) || c.phone.includes(q) || c.id.toLowerCase().includes(q));
  if (req.query.status) list = list.filter((c) => c.status === req.query.status);
  if (req.query.city) list = list.filter((c) => c.city === req.query.city);
  if (req.query.planId) list = list.filter((c) => c.planId === req.query.planId);
  list.sort((a, b) => b.joinDate.localeCompare(a.joinDate));
  res.json(paginate(list, req));
});

router.get('/customers/:id', authRequired, (req, res) => {
  const db = readDB();
  const c = db.customers.find((x) => x.id === req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found.' });
  const invoices = db.invoices.filter((i) => i.customerId === c.id).sort((a, b) => b.month.localeCompare(a.month));
  const tickets = db.tickets.filter((t) => t.customerId === c.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const usage = db.usage.find((u) => u.customerId === c.id);
  const payments = db.payments.filter((p) => p.customerId === c.id).sort((a, b) => b.date.localeCompare(a.date));
  res.json({ customer: enrichCustomer(db, c), invoices, tickets, usage: usage || null, payments });
});

router.post('/customers', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.email || !b.phone) return res.status(400).json({ error: 'Name, email and phone required.' });
  const created = updateDB((db) => {
    const id = `cus_${String(db.customers.length + 1).padStart(4, '0')}_${Date.now().toString(36).slice(-3)}`;
    const cust = { id, name: b.name, email: b.email, phone: b.phone, cnic: b.cnic || '', city: b.city || 'Karachi', area: b.area || '', address: b.address || '', status: b.status || 'pending', joinDate: new Date().toISOString().slice(0, 10), planId: b.planId || db.plans[0].id, balance: 0, notes: b.notes || '' };
    db.customers.push(cust);
    db.subscriptions.push({ id: uid('sub'), customerId: id, planId: cust.planId, status: cust.status === 'active' ? 'active' : 'pending', installDate: cust.joinDate, routerModel: b.routerModel || 'TP-Link Archer C6', ipAddress: `10.0.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 250) + 2}`, ontSerial: `ONT${Math.floor(Math.random() * 900000 + 100000)}`, bandwidthUsed: 0 });
    db.usage.push({ id: uid('use'), customerId: id, weekly: [], totalDownload: 0, totalUpload: 0 });
    return cust;
  });
  res.status(201).json(created);
});

router.put('/customers/:id', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const updated = updateDB((db) => {
    const c = db.customers.find((x) => x.id === req.params.id);
    if (!c) return null;
    Object.assign(c, req.body || {});
    delete c.id;
    const sub = db.subscriptions.find((s) => s.customerId === c.id);
    if (sub) { if (req.body.planId) sub.planId = req.body.planId; if (req.body.status) sub.status = req.body.status === 'active' ? 'active' : req.body.status === 'suspended' ? 'suspended' : req.body.status === 'churned' ? 'cancelled' : 'pending'; }
    return c;
  });
  if (!updated) return res.status(404).json({ error: 'Customer not found.' });
  res.json(updated);
});

router.delete('/customers/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const ok = updateDB((db) => {
    const idx = db.customers.findIndex((x) => x.id === req.params.id);
    if (idx === -1) return false;
    db.customers.splice(idx, 1);
    db.subscriptions = db.subscriptions.filter((s) => s.customerId !== req.params.id);
    return true;
  });
  if (!ok) return res.status(404).json({ error: 'Customer not found.' });
  res.json({ ok: true });
});

// ---------- plans ----------
router.get('/plans', authRequired, (req, res) => {
  const db = readDB();
  const list = db.plans.map((p) => ({ ...p, subscribers: db.customers.filter((c) => c.planId === p.id && c.status === 'active').length }));
  res.json(list);
});
router.post('/plans', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.price) return res.status(400).json({ error: 'Name and price required.' });
  const created = updateDB((db) => {
    const plan = { id: uid('pln'), name: b.name, speed: Number(b.speed || 0), upload: Number(b.upload || 0), price: Number(b.price), dataCap: Number(b.dataCap ?? -1), type: b.type || 'home', features: Array.isArray(b.features) ? b.features : [], active: b.active !== false, subscribers: 0 };
    db.plans.push(plan);
    return plan;
  });
  res.status(201).json(created);
});
router.put('/plans/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const updated = updateDB((db) => {
    const p = db.plans.find((x) => x.id === req.params.id);
    if (!p) return null;
    Object.assign(p, req.body || {}); delete p.id; return p;
  });
  if (!updated) return res.status(404).json({ error: 'Plan not found.' });
  res.json(updated);
});
router.delete('/plans/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const ok = updateDB((db) => {
    const idx = db.plans.findIndex((x) => x.id === req.params.id);
    if (idx === -1) return false;
    db.plans.splice(idx, 1); return true;
  });
  if (!ok) return res.status(404).json({ error: 'Plan not found.' });
  res.json({ ok: true });
});

// ---------- subscriptions ----------
router.get('/subscriptions', authRequired, (req, res) => {
  const db = readDB();
  let list = db.subscriptions.map((s) => ({ ...s, customer: db.customers.find((c) => c.id === s.customerId), plan: db.plans.find((p) => p.id === s.planId) }));
  if (req.query.status) list = list.filter((s) => s.status === req.query.status);
  res.json(paginate(list, req));
});
router.post('/subscriptions', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const b = req.body || {};
  if (!b.customerId || !b.planId) return res.status(400).json({ error: 'customerId and planId required.' });
  const created = updateDB((db) => {
    const sub = { id: uid('sub'), customerId: b.customerId, planId: b.planId, status: b.status || 'pending', installDate: b.installDate || new Date().toISOString().slice(0, 10), routerModel: b.routerModel || 'TP-Link Archer C6', ipAddress: b.ipAddress || `10.0.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 250) + 2}`, ontSerial: b.ontSerial || `ONT${Math.floor(Math.random() * 900000 + 100000)}`, bandwidthUsed: 0 };
    db.subscriptions.push(sub);
    const c = db.customers.find((x) => x.id === b.customerId);
    if (c) c.planId = b.planId;
    return sub;
  });
  res.status(201).json(created);
});
router.put('/subscriptions/:id', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const updated = updateDB((db) => {
    const s = db.subscriptions.find((x) => x.id === req.params.id);
    if (!s) return null;
    Object.assign(s, req.body || {}); delete s.id; return s;
  });
  if (!updated) return res.status(404).json({ error: 'Subscription not found.' });
  res.json(updated);
});

// ---------- invoices & payments ----------
router.get('/invoices', authRequired, (req, res) => {
  const db = readDB();
  let list = db.invoices.map((i) => ({ ...i, customer: db.customers.find((c) => c.id === i.customerId), plan: db.plans.find((p) => p.id === i.planId) }));
  if (req.query.status) list = list.filter((i) => i.status === req.query.status);
  if (req.query.month) list = list.filter((i) => i.month === req.query.month);
  if (req.query.customerId) list = list.filter((i) => i.customerId === req.query.customerId);
  const q = (req.query.q || '').toLowerCase();
  if (q) list = list.filter((i) => i.id.toLowerCase().includes(q) || (i.customer && i.customer.name.toLowerCase().includes(q)));
  list.sort((a, b) => b.issueDate.localeCompare(a.issueDate));
  res.json(paginate(list, req));
});

router.post('/invoices/generate', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const { month } = req.body || {};
  const targetMonth = month || monthKey(0);
  const result = updateDB((db) => {
    const active = db.customers.filter((c) => c.status === 'active');
    let created = 0, skipped = 0;
    active.forEach((c) => {
      const exists = db.invoices.some((i) => i.customerId === c.id && i.month === targetMonth);
      if (exists) { skipped++; return; }
      const plan = db.plans.find((p) => p.id === c.planId);
      const price = plan ? plan.price : 0;
      db.invoices.push({ id: uid('inv'), customerId: c.id, planId: c.planId, month: targetMonth, issueDate: `${targetMonth}-05`, dueDate: `${targetMonth}-20`, amount: price, paidAmount: 0, status: 'pending', method: null, createdAt: new Date().toISOString().slice(0, 10) });
      created++;
    });
    return { created, skipped, month: targetMonth };
  });
  res.json(result);
});

router.post('/invoices', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const b = req.body || {};
  if (!b.customerId) return res.status(400).json({ error: 'customerId required.' });
  const created = updateDB((db) => {
    const c = db.customers.find((x) => x.id === b.customerId);
    const plan = db.plans.find((p) => p.id === (b.planId || (c && c.planId)));
    const inv = { id: uid('inv'), customerId: b.customerId, planId: b.planId || (c && c.planId), month: b.month || monthKey(0), issueDate: b.issueDate || new Date().toISOString().slice(0, 10), dueDate: b.dueDate || new Date().toISOString().slice(0, 10), amount: Number(b.amount || (plan ? plan.price : 0)), paidAmount: 0, status: 'pending', method: null, createdAt: new Date().toISOString().slice(0, 10) };
    db.invoices.push(inv);
    return inv;
  });
  res.status(201).json(created);
});

router.put('/invoices/:id/pay', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const { amount, method } = req.body || {};
  const updated = updateDB((db) => {
    const inv = db.invoices.find((x) => x.id === req.params.id);
    if (!inv) return null;
    const pay = Number(amount ?? (inv.amount - (inv.paidAmount || 0)));
    inv.paidAmount = (inv.paidAmount || 0) + pay;
    inv.method = method || inv.method || 'Cash';
    inv.status = inv.paidAmount >= inv.amount ? 'paid' : 'pending';
    db.payments.push({ id: uid('pay'), invoiceId: inv.id, customerId: inv.customerId, amount: pay, method: inv.method, date: new Date().toISOString().slice(0, 10), reference: `TXN${Math.floor(Math.random() * 900000 + 100000)}` });
    return inv;
  });
  if (!updated) return res.status(404).json({ error: 'Invoice not found.' });
  res.json(updated);
});

router.put('/invoices/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const updated = updateDB((db) => {
    const inv = db.invoices.find((x) => x.id === req.params.id);
    if (!inv) return null;
    Object.assign(inv, req.body || {}); delete inv.id; return inv;
  });
  if (!updated) return res.status(404).json({ error: 'Invoice not found.' });
  res.json(updated);
});

router.get('/payments', authRequired, (req, res) => {
  const db = readDB();
  let list = db.payments.map((p) => ({ ...p, customer: db.customers.find((c) => c.id === p.customerId) }));
  if (req.query.customerId) list = list.filter((p) => p.customerId === req.query.customerId);
  list.sort((a, b) => b.date.localeCompare(a.date));
  res.json(paginate(list, req));
});
router.post('/payments', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const b = req.body || {};
  if (!b.invoiceId || !b.amount) return res.status(400).json({ error: 'invoiceId and amount required.' });
  const created = updateDB((db) => {
    const inv = db.invoices.find((x) => x.id === b.invoiceId);
    if (!inv) return null;
    const pay = { id: uid('pay'), invoiceId: b.invoiceId, customerId: inv.customerId, amount: Number(b.amount), method: b.method || 'Cash', date: b.date || new Date().toISOString().slice(0, 10), reference: b.reference || `TXN${Math.floor(Math.random() * 900000 + 100000)}` };
    db.payments.push(pay);
    inv.paidAmount = (inv.paidAmount || 0) + pay.amount;
    inv.status = inv.paidAmount >= inv.amount ? 'paid' : 'pending';
    return pay;
  });
  if (!created) return res.status(404).json({ error: 'Invoice not found.' });
  res.status(201).json(created);
});

// ---------- tickets ----------
router.get('/tickets', authRequired, (req, res) => {
  const db = readDB();
  let list = db.tickets.map((t) => ({ ...t, customer: db.customers.find((c) => c.id === t.customerId), assigneeUser: db.users.find((u) => u.id === t.assignee) }));
  if (req.query.status) list = list.filter((t) => t.status === req.query.status);
  if (req.query.priority) list = list.filter((t) => t.priority === req.query.priority);
  if (req.query.customerId) list = list.filter((t) => t.customerId === req.query.customerId);
  const q = (req.query.q || '').toLowerCase();
  if (q) list = list.filter((t) => t.subject.toLowerCase().includes(q) || t.id.toLowerCase().includes(q));
  list.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json(paginate(list, req));
});
router.get('/tickets/:id', authRequired, (req, res) => {
  const db = readDB();
  const t = db.tickets.find((x) => x.id === req.params.id);
  if (!t) return res.status(404).json({ error: 'Ticket not found.' });
  res.json({ ...t, customer: db.customers.find((c) => c.id === t.customerId) });
});
router.post('/tickets', authRequired, (req, res) => {
  const b = req.body || {};
  if (!b.subject || !b.customerId) return res.status(400).json({ error: 'subject and customerId required.' });
  const created = updateDB((db) => {
    const t = { id: uid('tkt'), customerId: b.customerId, subject: b.subject, category: b.category || 'General', priority: b.priority || 'medium', status: 'open', assignee: b.assignee || null, createdAt: new Date().toISOString().slice(0, 10), updatedAt: new Date().toISOString().slice(0, 10), description: b.description || '', messages: [{ from: 'customer', text: b.description || b.subject, date: new Date().toISOString().slice(0, 10) }] };
    db.tickets.push(t);
    return t;
  });
  res.status(201).json(created);
});
router.put('/tickets/:id', authRequired, (req, res) => {
  const updated = updateDB((db) => {
    const t = db.tickets.find((x) => x.id === req.params.id);
    if (!t) return null;
    Object.assign(t, req.body || {}); delete t.id; delete t.messages;
    t.updatedAt = new Date().toISOString().slice(0, 10);
    return t;
  });
  if (!updated) return res.status(404).json({ error: 'Ticket not found.' });
  res.json(updated);
});
router.post('/tickets/:id/message', authRequired, (req, res) => {
  const { text } = req.body || {};
  if (!text) return res.status(400).json({ error: 'text required.' });
  const updated = updateDB((db) => {
    const t = db.tickets.find((x) => x.id === req.params.id);
    if (!t) return null;
    t.messages = t.messages || [];
    t.messages.push({ from: req.user.role === 'customer' ? 'customer' : 'support', text, date: new Date().toISOString().slice(0, 10) });
    t.updatedAt = new Date().toISOString().slice(0, 10);
    return t;
  });
  if (!updated) return res.status(404).json({ error: 'Ticket not found.' });
  res.json(updated);
});

// ---------- network ----------
router.get('/network/nodes', authRequired, (req, res) => {
  const db = readDB();
  res.json(db.nodes);
});
router.post('/network/nodes', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const b = req.body || {};
  if (!b.name) return res.status(400).json({ error: 'name required.' });
  const created = updateDB((db) => {
    const n = { id: uid('nod'), name: b.name, city: b.city || 'Karachi', type: b.type || 'POP', capacity: Number(b.capacity || 5), used: Number(b.used || 0), status: b.status || 'online', uptime: Number(b.uptime || 99.9), customers: Number(b.customers || 0), lastCheck: new Date().toISOString() };
    db.nodes.push(n);
    return n;
  });
  res.status(201).json(created);
});
router.put('/network/nodes/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const updated = updateDB((db) => {
    const n = db.nodes.find((x) => x.id === req.params.id);
    if (!n) return null;
    Object.assign(n, req.body || {}); delete n.id;
    n.lastCheck = new Date().toISOString();
    return n;
  });
  if (!updated) return res.status(404).json({ error: 'Node not found.' });
  res.json(updated);
});
router.delete('/network/nodes/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const ok = updateDB((db) => {
    const idx = db.nodes.findIndex((x) => x.id === req.params.id);
    if (idx === -1) return false;
    db.nodes.splice(idx, 1); return true;
  });
  if (!ok) return res.status(404).json({ error: 'Node not found.' });
  res.json({ ok: true });
});
router.get('/network/stats', authRequired, (req, res) => {
  const db = readDB();
  const nodes = db.nodes;
  const totalCapacity = nodes.reduce((s, n) => s + n.capacity, 0);
  const totalUsed = nodes.reduce((s, n) => s + n.used, 0);
  res.json({
    totalNodes: nodes.length,
    online: nodes.filter((n) => n.status === 'online').length,
    degraded: nodes.filter((n) => n.status === 'degraded').length,
    offline: nodes.filter((n) => n.status === 'offline').length,
    avgUptime: nodes.length ? Math.round((nodes.reduce((s, n) => s + n.uptime, 0) / nodes.length) * 100) / 100 : 0,
    totalCapacity, totalUsed,
    utilization: totalCapacity ? Math.round((totalUsed / totalCapacity) * 100) : 0,
    totalCustomers: nodes.reduce((s, n) => s + (n.customers || 0), 0),
  });
});

// ---------- jobs ----------
router.get('/jobs', authRequired, (req, res) => {
  const db = readDB();
  let list = db.jobs.map((j) => ({ ...j, customer: db.customers.find((c) => c.id === j.customerId), technician: db.users.find((u) => u.id === j.technicianId) }));
  if (req.query.status) list = list.filter((j) => j.status === req.query.status);
  if (req.query.technicianId) list = list.filter((j) => j.technicianId === req.query.technicianId);
  list.sort((a, b) => a.date.localeCompare(b.date));
  res.json(paginate(list, req));
});
router.post('/jobs', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const b = req.body || {};
  if (!b.title) return res.status(400).json({ error: 'title required.' });
  const created = updateDB((db) => {
    const j = { id: uid('job'), title: b.title, customerId: b.customerId || null, technicianId: b.technicianId || null, type: b.type || 'installation', status: b.status || 'scheduled', date: b.date || new Date().toISOString().slice(0, 10), priority: b.priority || 'medium', notes: b.notes || '' };
    db.jobs.push(j);
    return j;
  });
  res.status(201).json(created);
});
router.put('/jobs/:id', authRequired, requireRole('admin', 'manager', 'support', 'technician'), (req, res) => {
  const updated = updateDB((db) => {
    const j = db.jobs.find((x) => x.id === req.params.id);
    if (!j) return null;
    Object.assign(j, req.body || {}); delete j.id; return j;
  });
  if (!updated) return res.status(404).json({ error: 'Job not found.' });
  res.json(updated);
});
router.delete('/jobs/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const ok = updateDB((db) => {
    const idx = db.jobs.findIndex((x) => x.id === req.params.id);
    if (idx === -1) return false;
    db.jobs.splice(idx, 1); return true;
  });
  if (!ok) return res.status(404).json({ error: 'Job not found.' });
  res.json({ ok: true });
});

// ---------- reports ----------
router.get('/reports', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  const active = db.customers.filter((c) => c.status === 'active');
  const mrr = active.reduce((s, c) => { const p = db.plans.find((x) => x.id === c.planId); return s + (p ? p.price : 0); }, 0);
  const arpu = active.length ? Math.round(mrr / active.length) : 0;
  const churned = db.customers.filter((c) => c.status === 'churned').length;
  const churnRate = db.customers.length ? Math.round((churned / db.customers.length) * 1000) / 10 : 0;
  const revenueByMonth = [];
  for (let m = 5; m >= 0; m--) {
    const key = monthKey(m);
    const invs = db.invoices.filter((i) => i.month === key);
    revenueByMonth.push({ month: key, billed: invs.reduce((s, i) => s + i.amount, 0), collected: invs.reduce((s, i) => s + (i.paidAmount || 0), 0), overdue: invs.filter((i) => i.status === 'overdue').length });
  }
  const revenueByPlan = db.plans.map((p) => ({ plan: p.name, customers: active.filter((c) => c.planId === p.id).length, revenue: active.filter((c) => c.planId === p.id).length * p.price })).filter((x) => x.customers > 0).sort((a, b) => b.revenue - a.revenue);
  const revenueByCity = {};
  active.forEach((c) => { const p = db.plans.find((x) => x.id === c.planId); revenueByCity[c.city] = (revenueByCity[c.city] || 0) + (p ? p.price : 0); });
  const cityRevenue = Object.entries(revenueByCity).map(([city, revenue]) => ({ city, revenue })).sort((a, b) => b.revenue - a.revenue);
  const paymentMethods = {};
  db.payments.forEach((p) => { paymentMethods[p.method] = (paymentMethods[p.method] || 0) + p.amount; });
  const ticketByStatus = {};
  db.tickets.forEach((t) => { ticketByStatus[t.status] = (ticketByStatus[t.status] || 0) + 1; });
  const ticketByCategory = {};
  db.tickets.forEach((t) => { ticketByCategory[t.category] = (ticketByCategory[t.category] || 0) + 1; });
  const totalBilled = db.invoices.reduce((s, i) => s + i.amount, 0);
  const totalCollected = db.invoices.reduce((s, i) => s + (i.paidAmount || 0), 0);
  res.json({ mrr, arpu, churnRate, churned, activeCount: active.length, revenueByMonth, revenueByPlan, cityRevenue, paymentMethods, ticketByStatus, ticketByCategory, totalBilled, totalCollected, collectionRate: totalBilled ? Math.round((totalCollected / totalBilled) * 100) : 0 });
});

// ---------- usage ----------
router.get('/usage/:customerId', authRequired, (req, res) => {
  const db = readDB();
  if (req.user.role === 'customer' && req.user.customerId !== req.params.customerId) return res.status(403).json({ error: 'Forbidden.' });
  const u = db.usage.find((x) => x.customerId === req.params.customerId);
  const c = db.customers.find((x) => x.id === req.params.customerId);
  const plan = c ? db.plans.find((p) => p.id === c.planId) : null;
  res.json({ usage: u || null, customer: c || null, plan });
});
router.get('/usage', authRequired, (req, res) => {
  const db = readDB();
  const list = db.usage.map((u) => ({ ...u, customer: db.customers.find((c) => c.id === u.customerId), plan: db.plans.find((p) => p.id === (db.customers.find((c) => c.id === u.customerId) || {}).planId) }));
  res.json(paginate(list, req));
});

// ---------- notifications ----------
router.get('/notifications', authRequired, (req, res) => {
  const db = readDB();
  res.json([...db.notifications].sort((a, b) => b.date.localeCompare(a.date)));
});
router.post('/notifications', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const b = req.body || {};
  const created = updateDB((db) => {
    const n = { id: uid('ntf'), title: b.title || 'Notification', message: b.message || '', type: b.type || 'info', read: false, date: new Date().toISOString() };
    db.notifications.push(n);
    return n;
  });
  res.status(201).json(created);
});
router.put('/notifications/:id/read', authRequired, (req, res) => {
  updateDB((db) => { const n = db.notifications.find((x) => x.id === req.params.id); if (n) n.read = true; });
  res.json({ ok: true });
});
router.put('/notifications/read-all', authRequired, (req, res) => {
  updateDB((db) => { db.notifications.forEach((n) => (n.read = true)); });
  res.json({ ok: true });
});
router.delete('/notifications/:id', authRequired, (req, res) => {
  updateDB((db) => { db.notifications = db.notifications.filter((x) => x.id !== req.params.id); });
  res.json({ ok: true });
});

// ---------- users ----------
router.get('/users', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  res.json(db.users.map(({ password, ...u }) => u));
});
router.post('/users', authRequired, requireRole('admin'), (req, res) => {
  const b = req.body || {};
  if (!b.name || !b.email || !b.password || !b.role) return res.status(400).json({ error: 'name, email, password, role required.' });
  const created = updateDB((db) => {
    if (db.users.some((u) => u.email.toLowerCase() === b.email.toLowerCase())) return null;
    const u = { id: uid('usr'), name: b.name, email: b.email, password: bcrypt.hashSync(b.password, 10), role: b.role, avatar: b.name.split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase(), customerId: b.customerId || null, active: true, createdAt: new Date().toISOString().slice(0, 10) };
    db.users.push(u);
    const { password, ...safe } = u;
    return safe;
  });
  if (!created) return res.status(400).json({ error: 'Email already exists.' });
  res.status(201).json(created);
});
router.put('/users/:id', authRequired, requireRole('admin'), (req, res) => {
  const updated = updateDB((db) => {
    const u = db.users.find((x) => x.id === req.params.id);
    if (!u) return null;
    const { password, ...rest } = req.body || {};
    Object.assign(u, rest); delete u.id;
    if (password) u.password = bcrypt.hashSync(password, 10);
    const { password: _p, ...safe } = u;
    return safe;
  });
  if (!updated) return res.status(404).json({ error: 'User not found.' });
  res.json(updated);
});

// ---------- settings ----------
router.get('/settings', authRequired, (req, res) => {
  const db = readDB();
  res.json(db.settings);
});
router.put('/settings', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const updated = updateDB((db) => { Object.assign(db.settings, req.body || {}); return db.settings; });
  res.json(updated);
});

// ---------- customer portal ----------
router.get('/portal/me', authRequired, (req, res) => {
  if (req.user.role !== 'customer') return res.status(403).json({ error: 'Customer role required.' });
  const db = readDB();
  const c = db.customers.find((x) => x.id === req.user.customerId);
  if (!c) return res.status(404).json({ error: 'Customer profile not found.' });
  const invoices = db.invoices.filter((i) => i.customerId === c.id).sort((a, b) => b.month.localeCompare(a.month));
  const tickets = db.tickets.filter((t) => t.customerId === c.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const usage = db.usage.find((u) => u.customerId === c.id);
  const sub = db.subscriptions.find((s) => s.customerId === c.id);
  const plan = db.plans.find((p) => p.id === c.planId);
  res.json({ customer: c, invoices, tickets, usage: usage || null, subscription: sub || null, plan });
});
router.post('/portal/pay', authRequired, (req, res) => {
  if (req.user.role !== 'customer') return res.status(403).json({ error: 'Customer role required.' });
  const { invoiceId, method } = req.body || {};
  const updated = updateDB((db) => {
    const inv = db.invoices.find((x) => x.id === invoiceId && x.customerId === req.user.customerId);
    if (!inv) return null;
    const pay = inv.amount - (inv.paidAmount || 0);
    inv.paidAmount = inv.amount;
    inv.status = 'paid';
    inv.method = method || 'JazzCash';
    db.payments.push({ id: uid('pay'), invoiceId: inv.id, customerId: inv.customerId, amount: pay, method: inv.method, date: new Date().toISOString().slice(0, 10), reference: `TXN${Math.floor(Math.random() * 900000 + 100000)}` });
    return inv;
  });
  if (!updated) return res.status(404).json({ error: 'Invoice not found.' });
  res.json(updated);
});
router.post('/portal/tickets', authRequired, (req, res) => {
  if (req.user.role !== 'customer') return res.status(403).json({ error: 'Customer role required.' });
  const b = req.body || {};
  if (!b.subject) return res.status(400).json({ error: 'subject required.' });
  const created = updateDB((db) => {
    const t = { id: uid('tkt'), customerId: req.user.customerId, subject: b.subject, category: b.category || 'General', priority: b.priority || 'medium', status: 'open', assignee: null, createdAt: new Date().toISOString().slice(0, 10), updatedAt: new Date().toISOString().slice(0, 10), description: b.description || '', messages: [{ from: 'customer', text: b.description || b.subject, date: new Date().toISOString().slice(0, 10) }] };
    db.tickets.push(t);
    return t;
  });
  res.status(201).json(created);
});

// ---------- health ----------
router.get('/health', (req, res) => res.json({ ok: true, service: 'isp-arena-api', time: new Date().toISOString() }));

module.exports = router;
