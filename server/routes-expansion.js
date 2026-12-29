/**
 * Enterprise expansion routes (PR #9).
 *
 * Everything here is additive: no existing endpoint changes shape. All reads are
 * tenant-scoped, all writes are tenant-stamped, secrets are encrypted at rest and
 * never serialised, and the assistant is read-only.
 */
const express = require('express');
const { readDB, updateDB, uid } = require('./db');
const { authRequired, requireRole } = require('./middleware/auth');
const { encryptSecret } = require('./services/secrets');
const { parseCSV, toCSV } = require('./services/csv');
const olt = require('./integrations/olt');

const router = express.Router();

const DEFAULT_TENANT = 'tnt_default';
const DEFAULT_BRANCH = 'brn_main';
const KYC_TYPES = ['cnic', 'passport', 'license', 'utility_bill', 'other'];
const ONU_STATUSES = ['registered', 'online', 'offline', 'disabled'];
const SLA_HOURS = { urgent: 2, high: 4, medium: 12, normal: 24, low: 72 };
const PRIORITY_BUMP = { low: 'medium', medium: 'high', high: 'urgent', urgent: 'urgent' };
const MANAGEMENT = ['admin', 'manager'];

function tenantOf(req) { return req.user.tenantId || DEFAULT_TENANT; }
function canSee(req, rec) {
  if (!rec) return false;
  if (req.user.role === 'super_admin') return true;
  return (rec.tenantId || DEFAULT_TENANT) === tenantOf(req);
}
function scopedList(list, req) {
  return req.user.role === 'super_admin' ? [...list] : list.filter((r) => canSee(req, r));
}
function customerVisible(req, c) {
  if (!c) return false;
  if (req.user.role === 'customer') return c.id === req.user.customerId;
  return canSee(req, c);
}
function todayISO() { return new Date().toISOString().slice(0, 10); }
function monthKey(offset = 0) {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + offset);
  return d.toISOString().slice(0, 7);
}
function round2(n) { return Math.round(Number(n || 0) * 100) / 100; }
function daysAgo(dateStr) {
  const t = Date.parse(dateStr);
  if (Number.isNaN(t)) return null;
  return Math.floor((Date.now() - t) / 86_400_000);
}
function publicCustomer(c) {
  const { pppoeSecretEnc, ...safe } = c;
  return { ...safe, pppoeConfigured: Boolean(pppoeSecretEnc) };
}
function isEmail(value) { return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(value || '')); }
function isPhone(value) { return /^[0-9+\-\s()]{6,20}$/.test(String(value || '')); }

// ---------------------------------------------------------------- subscribers
router.get('/customers/:id/history', authRequired, (req, res) => {
  const db = readDB();
  const c = db.customers.find((x) => x.id === req.params.id);
  if (!customerVisible(req, c)) return res.status(404).json({ error: 'Customer not found.' });

  const invoices = db.invoices.filter((i) => i.customerId === c.id).sort((a, b) => b.month.localeCompare(a.month));
  const payments = db.payments.filter((p) => p.customerId === c.id).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const tickets = db.tickets.filter((t) => t.customerId === c.id).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const jobs = (db.jobs || []).filter((j) => j.customerId === c.id).sort((a, b) => String(b.createdAt || b.date || '').localeCompare(String(a.createdAt || a.date || '')));
  const suspensions = (db.suspensionLog || []).filter((s) => s.customerId === c.id);
  const reminders = (db.reminders || []).filter((r) => {
    // Reminder rows store invoiceId/customerId, not an `invoices` collection.
    // Prefer the invoice relation so a stale customerId cannot leak history.
    const invoice = r.invoiceId ? db.invoices.find((i) => i.id === r.invoiceId) : null;
    return invoice ? invoice.customerId === c.id : r.customerId === c.id;
  });

  const billed = round2(invoices.reduce((s, i) => s + Number(i.amount || 0), 0));
  const collected = round2(invoices.reduce((s, i) => s + Number(i.paidAmount || 0), 0));
  res.json({
    customer: publicCustomer(c),
    invoices, payments, tickets, jobs, suspensions, reminders,
    totals: { billed, collected, outstanding: round2(billed - collected), invoices: invoices.length },
  });
});

router.put('/customers/:id/pppoe', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const { username, password } = req.body || {};
  if (!/^[A-Za-z0-9._@-]{3,64}$/.test(String(username || ''))) {
    return res.status(400).json({ error: 'username must be 3-64 characters (letters, digits, . _ @ -).' });
  }
  if (typeof password !== 'string' || password.length < 6 || password.length > 128) {
    return res.status(400).json({ error: 'password must be 6-128 characters.' });
  }
  const before = readDB();
  const target = before.customers.find((x) => x.id === req.params.id);
  if (!customerVisible(req, target) || req.user.role === 'customer') return res.status(404).json({ error: 'Customer not found.' });
  const clash = before.customers.find((c) => c.id !== target.id && c.pppoeUsername === username);
  if (clash) return res.status(409).json({ error: 'That PPPoE username is already assigned to another subscriber.' });

  const now = new Date().toISOString();
  const updated = updateDB((db) => {
    const c = db.customers.find((x) => x.id === req.params.id);
    c.pppoeUsername = username;
    c.pppoeSecretEnc = encryptSecret(password);
    c.pppoeUpdatedAt = now;
    const { pppoeSecretEnc, ...safe } = c;
    return { ...safe, pppoeConfigured: true };
  });
  res.json({ ...updated, passwordStored: true, note: 'Secret is encrypted at rest and never returned by the API.' });
});

router.get('/customers/:id/pppoe', authRequired, (req, res) => {
  const db = readDB();
  const c = db.customers.find((x) => x.id === req.params.id);
  if (!customerVisible(req, c)) return res.status(404).json({ error: 'Customer not found.' });
  res.json({
    username: c.pppoeUsername || null,
    configured: Boolean(c.pppoeSecretEnc),
    updatedAt: c.pppoeUpdatedAt || null,
  });
});

router.post('/customers/:id/kyc', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const { type, documentNumber, notes } = req.body || {};
  if (!KYC_TYPES.includes(type)) return res.status(400).json({ error: `type must be one of: ${KYC_TYPES.join(', ')}.` });
  const number = String(documentNumber || '').trim();
  if (number.length < 3 || number.length > 40) return res.status(400).json({ error: 'documentNumber must be 3-40 characters.' });
  const before = readDB();
  const target = before.customers.find((x) => x.id === req.params.id);
  if (!customerVisible(req, target) || req.user.role === 'customer') return res.status(404).json({ error: 'Customer not found.' });

  const doc = updateDB((db) => {
    const c = db.customers.find((x) => x.id === req.params.id);
    c.kycDocuments = c.kycDocuments || [];
    if (c.kycDocuments.some((d) => d.type === type && d.documentNumber === number)) return { duplicate: true };
    const entry = {
      id: uid('kyc'), type, documentNumber: number, notes: String(notes || '').slice(0, 500),
      status: 'pending', uploadedBy: req.user.id, uploadedAt: new Date().toISOString(),
    };
    c.kycDocuments.push(entry);
    c.kycStatus = c.kycStatus === 'verified' ? 'pending' : (c.kycStatus || 'pending');
    return entry;
  });
  if (doc?.duplicate) return res.status(409).json({ error: 'That document is already on file.' });
  res.status(201).json(doc);
});

router.put('/customers/:id/kyc/:docId', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const { status, notes } = req.body || {};
  if (!['verified', 'rejected'].includes(status)) return res.status(400).json({ error: 'status must be verified or rejected.' });
  const before = readDB();
  const target = before.customers.find((x) => x.id === req.params.id);
  if (!canSee(req, target)) return res.status(404).json({ error: 'Customer not found.' });

  const doc = updateDB((db) => {
    const c = db.customers.find((x) => x.id === req.params.id);
    const entry = (c.kycDocuments || []).find((d) => d.id === req.params.docId);
    if (!entry) return null;
    entry.status = status;
    entry.notes = String(notes || entry.notes || '').slice(0, 500);
    entry.decidedBy = req.user.id;
    entry.decidedAt = new Date().toISOString();
    const docs = c.kycDocuments || [];
    c.kycStatus = docs.some((d) => d.status === 'rejected') ? 'rejected'
      : (docs.length && docs.every((d) => d.status === 'verified') ? 'verified' : 'pending');
    return entry;
  });
  if (!doc) return res.status(404).json({ error: 'KYC document not found.' });
  res.json(doc);
});

router.get('/customers/:id/kyc', authRequired, (req, res) => {
  const db = readDB();
  const c = db.customers.find((x) => x.id === req.params.id);
  if (!customerVisible(req, c)) return res.status(404).json({ error: 'Customer not found.' });
  const docs = (c.kycDocuments || []).map((d) => ({ ...d, documentNumber: d.status === 'verified' ? d.documentNumber : `${String(d.documentNumber).slice(0, 3)}***` }));
  res.json({ kycStatus: c.kycStatus || 'unverified', documents: docs });
});

router.get('/exports/customers.csv', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const db = readDB();
  const list = scopedList(db.customers, req);
  const csv = toCSV(list, [
    { key: 'id' }, { key: 'name' }, { key: 'email' }, { key: 'phone' }, { key: 'cnic' },
    { key: 'city' }, { key: 'area' }, { key: 'status' }, { key: 'planId' }, { key: 'joinDate' },
    { key: 'kycStatus', value: (r) => r.kycStatus || 'unverified' },
    { key: 'pppoeUsername', value: (r) => r.pppoeUsername || '' },
    { key: 'tenantId' }, { key: 'branchId' },
  ]);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="customers-${todayISO()}.csv"`);
  res.send(csv);
});

router.post('/customers/import', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const csvText = typeof req.body?.csv === 'string' ? req.body.csv : '';
  if (!csvText.trim()) return res.status(400).json({ error: 'Provide the CSV content in the "csv" field.' });
  const rows = parseCSV(csvText);
  if (!rows.length) return res.status(400).json({ error: 'CSV has no data rows.' });
  if (rows.length > 1000) return res.status(413).json({ error: 'Import is limited to 1000 rows per request.' });

  const db = readDB();
  const planIds = new Set(db.plans.map((p) => p.id));
  const tenantId = tenantOf(req);
  const branchId = req.user.branchId || DEFAULT_BRANCH;
  const skipped = [];
  const accepted = [];
  const seenPhones = new Set(db.customers.map((c) => String(c.phone)));

  rows.forEach((row, idx) => {
    const line = idx + 2; // header is line 1
    const name = String(row.name || '').trim();
    const phone = String(row.phone || '').trim();
    if (name.length < 2 || name.length > 80) return skipped.push({ line, reason: 'name must be 2-80 characters' });
    if (!isPhone(phone)) return skipped.push({ line, reason: 'phone is invalid' });
    if (row.email && !isEmail(row.email)) return skipped.push({ line, reason: 'email is invalid' });
    if (row.planid && !planIds.has(row.planid)) return skipped.push({ line, reason: 'unknown planId' });
    if (seenPhones.has(phone)) return skipped.push({ line, reason: 'phone already exists' });
    seenPhones.add(phone);
    accepted.push({
      name, phone,
      email: String(row.email || '').trim() || `sub-${phone.replace(/\D/g, '')}@import.local`,
      cnic: String(row.cnic || '').slice(0, 40),
      city: String(row.city || 'Karachi').slice(0, 60),
      area: String(row.area || '').slice(0, 80),
      address: String(row.address || '').slice(0, 200),
      planId: row.planid || db.plans[0]?.id || null,
      notes: 'Imported from CSV',
    });
  });

  if (!accepted.length) return res.status(400).json({ imported: 0, skipped, error: 'No valid rows to import.' });

  const created = updateDB((d) => {
    const out = [];
    for (const row of accepted) {
      const customer = {
        id: `cus_${String(d.customers.length + 1).padStart(4, '0')}_${Date.now().toString(36).slice(-4)}`,
        ...row, status: 'pending', joinDate: todayISO(), balance: 0,
        discountPercent: 0, kycStatus: 'unverified', kycDocuments: [],
        tenantId, branchId,
      };
      d.customers.push(customer);
      out.push(customer.id);
    }
    return out;
  });

  res.status(201).json({ imported: created.length, ids: created, skipped, totalRows: rows.length });
});

// -------------------------------------------------------------------- billing
router.post('/invoices/apply-late-fees', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  const billing = db.settings.billing || {};
  const percent = Math.max(0, Number(billing.lateFeePercent) || 0);
  const flat = Math.max(0, Number(billing.lateFeeFlat) || 0);
  const graceDays = Math.max(0, Number(billing.lateFeeGraceDays) || 0);
  if (percent === 0 && flat === 0) return res.status(400).json({ error: 'Late-fee policy is not configured (settings.billing).' });

  const now = new Date();
  let applied = 0, charged = 0, skipped = 0;
  const details = [];
  updateDB((d) => {
    for (const inv of d.invoices) {
      if (!canSee(req, inv)) continue;
      if (inv.lateFeeAppliedAt) { skipped += 1; continue; }
      if (['paid', 'cancelled'].includes(inv.status)) { skipped += 1; continue; }
      const due = Date.parse(inv.dueDate);
      if (Number.isNaN(due)) { skipped += 1; continue; }
      if (now.getTime() - due <= graceDays * 86_400_000) { skipped += 1; continue; }
      const fee = round2(Number(inv.amount) * (percent / 100) + flat);
      if (fee <= 0) { skipped += 1; continue; }
      inv.amount = round2(Number(inv.amount) + fee);
      inv.lateFee = round2(Number(inv.lateFee || 0) + fee);
      inv.lateFeeAppliedAt = now.toISOString();
      inv.status = (inv.paidAmount || 0) >= inv.amount ? 'paid' : 'overdue';
      applied += 1;
      charged = round2(charged + fee);
      details.push({ invoiceId: inv.id, fee });
    }
  });
  res.json({ applied, charged, skipped, details: details.slice(0, 100), policy: { percent, flat, graceDays } });
});

router.get('/cashbook', authRequired, requireRole('admin', 'manager', 'support'), (req, res) => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date || '')) ? req.query.date : todayISO();
  const db = readDB();
  const payments = scopedList(db.payments, req);
  const expenses = scopedList(db.expenses || [], req);
  const collections = payments.filter((p) => p.date === date);
  const dayExpenses = expenses.filter((e) => e.date === date);
  const opening = round2(
    payments.filter((p) => p.date < date).reduce((s, p) => s + Number(p.amount || 0), 0)
    - expenses.filter((e) => e.date < date).reduce((s, e) => s + Number(e.amount || 0), 0),
  );
  const collected = round2(collections.reduce((s, p) => s + Number(p.amount || 0), 0));
  const spent = round2(dayExpenses.reduce((s, e) => s + Number(e.amount || 0), 0));
  const byMethod = {};
  for (const p of collections) byMethod[p.method || 'Cash'] = round2((byMethod[p.method || 'Cash'] || 0) + Number(p.amount || 0));
  res.json({
    date, opening, collections: collected, expenses: spent,
    closing: round2(opening + collected - spent), byMethod,
    payments: collections, expenseEntries: dayExpenses,
  });
});

router.get('/exports/financial.csv', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  const invoices = scopedList(db.invoices, req);
  const expenses = scopedList(db.expenses || [], req);
  const months = [];
  for (let i = 11; i >= 0; i -= 1) {
    const month = monthKey(-i);
    const invs = invoices.filter((x) => x.month === month);
    const billed = round2(invs.reduce((s, x) => s + Number(x.amount || 0), 0));
    const collected = round2(invs.reduce((s, x) => s + Number(x.paidAmount || 0), 0));
    const spend = round2(expenses.filter((e) => String(e.date).startsWith(month)).reduce((s, e) => s + Number(e.amount || 0), 0));
    months.push({ month, billed, collected, outstanding: round2(billed - collected), expenses: spend, net: round2(collected - spend) });
  }
  const csv = toCSV(months, ['month', 'billed', 'collected', 'outstanding', 'expenses', 'net'].map((key) => ({ key })));
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="financial-${todayISO()}.csv"`);
  res.send(csv);
});

router.get('/integrations/gateway', authRequired, requireRole('admin', 'manager'), (req, res) => {
  res.json({
    configured: false,
    live: false,
    providers: ['manual'],
    adapters: { jazzcash: 'not implemented', easypaisa: 'not implemented', stripe: 'not implemented', bank_transfer: 'manual ledger' },
    note: 'Payments are recorded manually or through the customer portal sandbox. A live gateway requires a merchant account; no charges can be initiated from this build.',
  });
});

// ------------------------------------------------------------------------ SLA
router.get('/sla/policy', authRequired, (req, res) => {
  res.json({
    hours: SLA_HOURS,
    escalation: 'admin/manager can escalate; priority is raised one step and the breach is recorded',
    breachRule: 'slaDueAt < now and status not resolved/closed',
  });
});

router.post('/tickets/:id/escalate', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  const ticket = db.tickets.find((t) => t.id === req.params.id);
  if (!canSee(req, ticket)) return res.status(404).json({ error: 'Ticket not found.' });
  const dueAt = ticket.slaDueAt || new Date(Date.parse(ticket.createdAt || todayISO()) + (SLA_HOURS[ticket.priority] || SLA_HOURS.normal) * 3600_000).toISOString();
  const breached = Date.now() > Date.parse(dueAt);
  const updated = updateDB((d) => {
    const t = d.tickets.find((x) => x.id === req.params.id);
    t.priority = PRIORITY_BUMP[t.priority] || t.priority;
    t.slaDueAt = dueAt;
    t.slaBreached = t.slaBreached || breached;
    t.escalatedAt = new Date().toISOString();
    t.escalatedBy = req.user.id;
    t.escalationCount = (t.escalationCount || 0) + 1;
    t.status = t.status === 'open' ? 'in-progress' : t.status;
    d.notifications = d.notifications || [];
    d.notifications.unshift({
      id: uid('ntf'), title: `Ticket escalated: ${t.subject}`,
      message: `Escalated by ${req.user.name}; priority is now ${t.priority}${breached ? ' (SLA breached)' : ''}.`,
      kind: 'ticket', tenantId: t.tenantId || DEFAULT_TENANT,
      createdAt: new Date().toISOString(), read: false,
    });
    return t;
  });
  res.json({ ...updated, breached });
});

// ------------------------------------------------------------------- assistant
function buildInsights(db, req) {
  // The assistant is read-only, but its answers must still be tenant-scoped.
  db = {
    ...db,
    customers: scopedList(db.customers || [], req),
    invoices: scopedList(db.invoices || [], req),
    payments: scopedList(db.payments || [], req),
    tickets: scopedList(db.tickets || [], req),
    nodes: scopedList(db.nodes || [], req),
    inventory: scopedList(db.inventory || [], req),
  };
  const active = db.customers.filter((c) => c.status === 'active');
  const suspended = db.customers.filter((c) => c.status === 'suspended');
  const churned = db.customers.filter((c) => c.status === 'churned');
  const month = monthKey(0);
  const monthInvoices = db.invoices.filter((i) => i.month === month);
  const billed = round2(monthInvoices.reduce((s, i) => s + Number(i.amount || 0), 0));
  const collected = round2(monthInvoices.reduce((s, i) => s + Number(i.paidAmount || 0), 0));
  const outstanding = round2(db.invoices.reduce((s, i) => s + Math.max(0, Number(i.amount || 0) - Number(i.paidAmount || 0)), 0));

  const trend = [];
  for (let i = 5; i >= 0; i -= 1) {
    const key = monthKey(-i);
    const invs = db.invoices.filter((x) => x.month === key);
    trend.push({
      month: key,
      billed: round2(invs.reduce((s, x) => s + Number(x.amount || 0), 0)),
      collected: round2(invs.reduce((s, x) => s + Number(x.paidAmount || 0), 0)),
    });
  }

  const lastPayment = new Map();
  for (const p of db.payments) {
    if (!lastPayment.has(p.customerId) || String(p.date) > String(lastPayment.get(p.customerId))) lastPayment.set(p.customerId, p.date);
  }
  const churnRisks = active.map((c) => {
    const open = db.invoices.filter((i) => i.customerId === c.id && ['pending', 'overdue'].includes(i.status));
    const overdue = open.filter((i) => daysAgo(i.dueDate) > 15);
    const last = lastPayment.get(c.id);
    const silent = last ? daysAgo(last) : 999;
    let score = 0;
    const reasons = [];
    if (overdue.length) { score += 40 + Math.min(30, overdue.length * 10); reasons.push(`${overdue.length} invoice(s) overdue >15 days`); }
    if (silent > 45) { score += 25; reasons.push(`no payment for ${silent} days`); }
    if (c.status === 'suspended') { score += 20; reasons.push('service suspended'); }
    return { customerId: c.id, name: c.name, score: Math.min(100, score), reasons };
  }).filter((r) => r.score >= 40).sort((a, b) => b.score - a.score).slice(0, 10);

  const anomalies = [];
  const byKey = new Map();
  for (const p of db.payments) {
    const key = `${p.invoiceId}|${p.amount}`;
    byKey.set(key, [...(byKey.get(key) || []), p]);
  }
  for (const [key, list] of byKey) {
    if (list.length > 1) {
      const times = list.map((p) => Date.parse(p.date)).sort();
      if (times.length >= 2 && Math.abs(times[1] - times[0]) <= 10 * 60_000) {
        anomalies.push({ type: 'duplicate_payment', invoiceId: list[0].invoiceId, amount: list[0].amount, count: list.length, detail: key });
      }
    }
  }
  for (const i of db.invoices) {
    if (Number(i.paidAmount || 0) - Number(i.amount || 0) > 0.009) {
      anomalies.push({ type: 'overpaid_invoice', invoiceId: i.id, amount: round2(i.paidAmount - i.amount) });
    }
  }
  const invoiceIds = new Set(db.invoices.map((i) => i.id));
  for (const p of db.payments) if (!invoiceIds.has(p.invoiceId)) anomalies.push({ type: 'orphan_payment', paymentId: p.id, invoiceId: p.invoiceId });

  const openTickets = db.tickets.filter((t) => !['resolved', 'closed'].includes(t.status));
  const breached = openTickets.filter((t) => t.slaDueAt && Date.now() > Date.parse(t.slaDueAt));
  const byCategory = {};
  for (const t of db.tickets) byCategory[t.category || 'General'] = (byCategory[t.category || 'General'] || 0) + 1;

  const nodes = db.nodes || [];
  const down = nodes.filter((n) => n.status && n.status !== 'online');

  return {
    generatedAt: new Date().toISOString(),
    readOnly: true,
    revenue: { month, billed, collected, outstanding, trend, collectionRate: billed ? round2((collected / billed) * 100) : 0 },
    customers: {
      active: active.length, suspended: suspended.length, churned: churned.length,
      newThisMonth: db.customers.filter((c) => String(c.joinDate || c.createdAt || '').startsWith(month)).length,
    },
    churnRisks,
    billingAnomalies: anomalies.slice(0, 20),
    tickets: {
      open: openTickets.length, breached: breached.length,
      byPriority: openTickets.reduce((acc, t) => { acc[t.priority] = (acc[t.priority] || 0) + 1; return acc; }, {}),
      byCategory,
      classificationHint: 'Categories are keyword-classified from the subject: Speed/Billing/Outage/Installation/Other.',
    },
    network: { nodes: nodes.length, down: down.length, suspendedCustomers: suspended.length },
    inventory: {
      belowReorder: (db.inventory || []).filter((i) => Number(i.inStock || 0) <= Number(i.reorderLevel || 0)).map((i) => ({ id: i.id, name: i.name, inStock: i.inStock, reorderLevel: i.reorderLevel })),
    },
  };
}

function classifyQuestion(question) {
  const q = question.toLowerCase();
  if (/(revenue|income|mrr|collection|cash)/.test(q)) return 'revenue';
  if (/(churn|risk|lose|cancel|retention)/.test(q)) return 'churn';
  if (/(overdue|outstanding|unpaid|due|billing)/.test(q)) return 'billing';
  if (/(ticket|complaint|sla|support)/.test(q)) return 'tickets';
  if (/(network|router|node|outage|down)/.test(q)) return 'network';
  if (/(inventory|stock|warehouse)/.test(q)) return 'inventory';
  return 'overview';
}

router.get('/assistant/insights', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  res.json({ ...buildInsights(db, req), assistant: 'rules-v1', disclaimer: 'Read-only analysis. Nothing here changes billing, permissions or network configuration.' });
});

router.post('/assistant/ask', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const question = String(req.body?.question || '').trim();
  if (question.length < 3 || question.length > 300) return res.status(400).json({ error: 'question must be 3-300 characters.' });
  const insights = buildInsights(readDB(), req);
  const topic = classifyQuestion(question);
  const replies = {
    revenue: `This month (${insights.revenue.month}) billed ${insights.revenue.billed}, collected ${insights.revenue.collected} (${insights.revenue.collectionRate}% collection rate), with ${insights.revenue.outstanding} outstanding overall.`,
    churn: `${insights.churnRisks.length} active subscriber(s) are at churn risk. Top risk: ${insights.churnRisks[0] ? `${insights.churnRisks[0].name} (score ${insights.churnRisks[0].score}: ${insights.churnRisks[0].reasons.join(', ')})` : 'none'}.`,
    billing: `${insights.billingAnomalies.length} billing anomaly(ies) need review. Outstanding across all invoices is ${insights.revenue.outstanding}.`,
    tickets: `${insights.tickets.open} open ticket(s), ${insights.tickets.breached} past SLA. Priority split: ${JSON.stringify(insights.tickets.byPriority)}.`,
    network: `${insights.network.nodes} node(s) monitored, ${insights.network.down} not online; ${insights.network.suspendedCustomers} customer(s) suspended.`,
    inventory: `${insights.inventory.belowReorder.length} item(s) at or below reorder level.`,
    overview: `Active ${insights.customers.active}, suspended ${insights.customers.suspended}, churned ${insights.customers.churned}. Billed this month ${insights.revenue.billed}, collected ${insights.revenue.collected}, outstanding ${insights.revenue.outstanding}.`,
  };
  res.json({
    question, topic, answer: replies[topic], data: insights, readOnly: true,
    assistant: 'rules-v1',
    disclaimer: 'Deterministic, read-only analysis over your own tenant data. No external AI provider, and no automatic changes.',
  });
});

// ---------------------------------------------------------------- analytics
router.get('/analytics/enterprise', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  const plans = new Map(db.plans.map((p) => [p.id, p]));
  const customers = scopedList(db.customers, req);
  const invoices = scopedList(db.invoices, req);
  const payments = scopedList(db.payments, req);
  const tickets = scopedList(db.tickets, req);
  const month = monthKey(0);

  const active = customers.filter((c) => c.status === 'active');
  const mrr = round2(active.reduce((s, c) => {
    const price = Number(plans.get(c.planId)?.price || 0);
    const discount = Math.min(100, Math.max(0, Number(c.discountPercent) || 0));
    return s + price * (1 - discount / 100);
  }, 0));
  const monthInvoices = invoices.filter((i) => i.month === month);
  const billed = round2(monthInvoices.reduce((s, i) => s + Number(i.amount || 0), 0));
  const collected = round2(monthInvoices.reduce((s, i) => s + Number(i.paidAmount || 0), 0));
  const outstanding = round2(invoices.reduce((s, i) => s + Math.max(0, Number(i.amount || 0) - Number(i.paidAmount || 0)), 0));

  const branches = (db.branches || []).filter((b) => canSee(req, b)).map((b) => {
    const bc = customers.filter((c) => c.branchId === b.id);
    const bActive = bc.filter((c) => c.status === 'active');
    return {
      id: b.id, name: b.name, city: b.city,
      customers: bc.length,
      active: bActive.length,
      mrr: round2(bActive.reduce((s, c) => {
        const price = Number(plans.get(c.planId)?.price || 0);
        return s + price * (1 - Math.min(100, Math.max(0, Number(c.discountPercent) || 0)) / 100);
      }, 0)),
      outstanding: round2(invoices.filter((i) => bc.some((c) => c.id === i.customerId))
        .reduce((s, i) => s + Math.max(0, Number(i.amount || 0) - Number(i.paidAmount || 0)), 0)),
      openTickets: tickets.filter((t) => bc.some((c) => c.id === t.customerId) && !['resolved', 'closed'].includes(t.status)).length,
      slaBreaches: tickets.filter((t) => bc.some((c) => c.id === t.customerId) && t.slaDueAt && Date.now() > Date.parse(t.slaDueAt) && !['resolved', 'closed'].includes(t.status)).length,
    };
  });

  const openTickets = tickets.filter((t) => !['resolved', 'closed'].includes(t.status));
  res.json({
    generatedAt: new Date().toISOString(),
    revenue: { mrr, arpu: active.length ? round2(mrr / active.length) : 0, billed, collected, outstanding, collectionRate: billed ? round2((collected / billed) * 100) : 0 },
    subscribers: {
      total: customers.length,
      active: active.length,
      suspended: customers.filter((c) => c.status === 'suspended').length,
      churned: customers.filter((c) => c.status === 'churned').length,
      newThisMonth: customers.filter((c) => String(c.joinDate || c.createdAt || '').startsWith(month)).length,
      disconnectionsThisMonth: (db.suspensionLog || []).filter((s) => String(s.at || s.date || '').startsWith(month) && canSee(req, s)).length,
      bandwidthMbps: active.reduce((s, c) => s + Number(plans.get(c.planId)?.speed || 0), 0),
    },
    plans: db.plans.map((p) => ({
      id: p.id, name: p.name, price: p.price,
      subscribers: active.filter((c) => c.planId === p.id).length,
      mrr: round2(active.filter((c) => c.planId === p.id).length * Number(p.price || 0)),
    })).sort((a, b) => b.mrr - a.mrr),
    branches,
    tickets: {
      open: openTickets.length,
      breached: openTickets.filter((t) => t.slaDueAt && Date.now() > Date.parse(t.slaDueAt)).length,
      byPriority: openTickets.reduce((acc, t) => { acc[t.priority] = (acc[t.priority] || 0) + 1; return acc; }, {}),
    },
    payments: { count: payments.length, last30d: round2(payments.filter((p) => daysAgo(p.date) !== null && daysAgo(p.date) <= 30).reduce((s, p) => s + Number(p.amount || 0), 0)) },
  });
});

router.get('/exports/branches.csv', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const db = readDB();
  const plans = new Map(db.plans.map((p) => [p.id, p]));
  const customers = scopedList(db.customers, req);
  const invoices = scopedList(db.invoices, req);
  const rows = (db.branches || []).filter((b) => canSee(req, b)).map((b) => {
    const bc = customers.filter((c) => c.branchId === b.id);
    const active = bc.filter((c) => c.status === 'active');
    const mrr = round2(active.reduce((s, c) => s + Number(plans.get(c.planId)?.price || 0) * (1 - Math.min(100, Math.max(0, Number(c.discountPercent) || 0)) / 100), 0));
    const outstanding = round2(invoices.filter((i) => bc.some((c) => c.id === i.customerId)).reduce((s, i) => s + Math.max(0, Number(i.amount || 0) - Number(i.paidAmount || 0)), 0));
    return { id: b.id, name: b.name, city: b.city, customers: bc.length, active: active.length, mrr, outstanding };
  });
  const csv = toCSV(rows, ['id', 'name', 'city', 'customers', 'active', 'mrr', 'outstanding'].map((key) => ({ key })));
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="branches-${todayISO()}.csv"`);
  res.send(csv);
});

// ------------------------------------------------------- staff: attendance/HR
router.get('/staff/attendance', authRequired, (req, res) => {
  if (req.user.role === 'customer') return res.status(403).json({ error: 'Staff only.' });
  const month = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? req.query.month : monthKey(0);
  const db = readDB();
  let rows = (db.attendance || []).filter((a) => String(a.date).startsWith(month) && canSee(req, a));
  if (!MANAGEMENT.includes(req.user.role) && req.user.role !== 'super_admin') rows = rows.filter((a) => a.userId === req.user.id);
  res.json({ month, rows, summary: { records: rows.length, present: rows.filter((r) => r.status === 'present').length } });
});

router.post('/staff/attendance', authRequired, (req, res) => {
  if (req.user.role === 'customer') return res.status(403).json({ error: 'Staff only.' });
  const { date, checkIn, checkOut, status, notes, userId } = req.body || {};
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) ? date : todayISO();
  const isManager = MANAGEMENT.includes(req.user.role) || req.user.role === 'super_admin';
  const target = isManager && userId ? userId : req.user.id;
  if (target !== req.user.id) {
    const db0 = readDB();
    const u = db0.users.find((x) => x.id === target);
    if (!u || !canSee(req, u)) return res.status(404).json({ error: 'Staff member not found.' });
  }
  const clean = (v) => /^\d{2}:\d{2}$/.test(String(v || '')) ? v : null;
  const state = ['present', 'half_day', 'leave', 'absent'].includes(status) ? status : 'present';
  const record = updateDB((db) => {
    db.attendance = db.attendance || [];
    let row = db.attendance.find((a) => a.userId === target && a.date === day);
    if (!row) {
      row = { id: uid('att'), userId: target, tenantId: tenantOf(req), date: day, createdAt: new Date().toISOString() };
      db.attendance.push(row);
    }
    row.checkIn = clean(checkIn) ?? row.checkIn ?? null;
    row.checkOut = clean(checkOut) ?? row.checkOut ?? null;
    row.status = state;
    row.notes = String(notes || '').slice(0, 300);
    row.updatedAt = new Date().toISOString();
    return row;
  });
  res.status(201).json(record);
});

router.get('/leaves', authRequired, (req, res) => {
  if (req.user.role === 'customer') return res.status(403).json({ error: 'Staff only.' });
  const db = readDB();
  let rows = (db.leaves || []).filter((l) => canSee(req, l));
  if (!MANAGEMENT.includes(req.user.role) && req.user.role !== 'super_admin') rows = rows.filter((l) => l.userId === req.user.id);
  if (req.query.status) rows = rows.filter((l) => l.status === req.query.status);
  res.json(rows.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))));
});

router.post('/leaves', authRequired, (req, res) => {
  if (req.user.role === 'customer') return res.status(403).json({ error: 'Staff only.' });
  const { from, to, type, reason } = req.body || {};
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(from || '')) || !/^\d{4}-\d{2}-\d{2}$/.test(String(to || ''))) {
    return res.status(400).json({ error: 'from and to must be YYYY-MM-DD.' });
  }
  if (from > to) return res.status(400).json({ error: 'from must be on or before to.' });
  const days = Math.floor((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  if (days > 60) return res.status(400).json({ error: 'Leave requests are limited to 60 days.' });
  const kind = ['annual', 'sick', 'unpaid', 'other'].includes(type) ? type : 'other';
  const entry = updateDB((db) => {
    db.leaves = db.leaves || [];
    const leave = {
      id: uid('lv'), userId: req.user.id, tenantId: tenantOf(req), from, to, days, type: kind,
      reason: String(reason || '').slice(0, 500), status: 'pending', createdAt: new Date().toISOString(),
    };
    db.leaves.push(leave);
    return leave;
  });
  res.status(201).json(entry);
});

router.put('/leaves/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const { status, note } = req.body || {};
  if (!['approved', 'rejected'].includes(status)) return res.status(400).json({ error: 'status must be approved or rejected.' });
  const updated = updateDB((db) => {
    const leave = (db.leaves || []).find((l) => l.id === req.params.id);
    if (!leave || !canSee(req, leave)) return null;
    leave.status = status;
    leave.decidedBy = req.user.id;
    leave.decidedAt = new Date().toISOString();
    leave.decisionNote = String(note || '').slice(0, 300);
    db.notifications = db.notifications || [];
    db.notifications.unshift({
      id: uid('ntf'), title: `Leave ${status}`, message: `${req.user.name} ${status} a leave request (${leave.from} → ${leave.to}).`,
      kind: 'staff', tenantId: leave.tenantId, createdAt: new Date().toISOString(), read: false,
    });
    return leave;
  });
  if (!updated) return res.status(404).json({ error: 'Leave request not found.' });
  res.json(updated);
});

router.get('/staff/payroll/preview', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const month = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? req.query.month : monthKey(0);
  const db = readDB();
  const staff = scopedList(db.users, req).filter((u) => u.role !== 'customer' && u.active !== false);
  const rows = staff.map((u) => {
    const records = (db.attendance || []).filter((a) => a.userId === u.id && String(a.date).startsWith(month));
    const leaves = (db.leaves || []).filter((l) => l.userId === u.id && l.status === 'approved' && (String(l.from).startsWith(month) || String(l.to).startsWith(month)));
    const leaveDays = leaves.reduce((s, l) => s + Number(l.days || 0), 0);
    const present = records.filter((r) => r.status === 'present').length;
    const base = Number(u.salary || 0);
    return {
      userId: u.id, name: u.name, role: u.role, baseSalary: base,
      presentDays: present, approvedLeaveDays: leaveDays,
      payable: base > 0 ? round2((base / 30) * Math.min(30, present + leaveDays)) : 0,
      status: base > 0 ? 'estimate' : 'missing_salary',
    };
  });
  res.json({
    month, rows,
    note: 'Preview only — payroll is not implemented. Add a monthly salary per staff member to see estimates; no disbursement happens here.',
    configured: rows.some((r) => r.baseSalary > 0),
  });
});

// ------------------------------------------------------------ OLT/ONU metadata
router.get('/olts', authRequired, requireRole('admin', 'manager', 'technician'), (req, res) => {
  const db = readDB();
  res.json(scopedList(db.olts || [], req));
});

router.post('/olts', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const { name, vendor, host, ponPorts, location } = req.body || {};
  if (!name || String(name).length > 80) return res.status(400).json({ error: 'name is required (max 80 chars).' });
  const known = olt.VENDORS.map((v) => v.id);
  if (![...known, 'other'].includes(vendor)) return res.status(400).json({ error: `vendor must be one of: ${known.join(', ')}, other.` });
  const oltEntry = updateDB((db) => {
    db.olts = db.olts || [];
    const entry = {
      id: uid('olt'), name: String(name).slice(0, 80), vendor, host: host ? String(host).slice(0, 120) : null,
      ponPorts: Number.isFinite(Number(ponPorts)) ? Math.max(0, Number(ponPorts)) : 0,
      location: String(location || '').slice(0, 120),
      live: false, tenantId: tenantOf(req), branchId: req.user.branchId || DEFAULT_BRANCH,
      createdAt: new Date().toISOString(),
    };
    db.olts.push(entry);
    return entry;
  });
  res.status(201).json({ ...oltEntry, note: 'Inventory metadata only — live polling requires vendor access and credentials.' });
});

router.put('/olts/:id', authRequired, requireRole('admin', 'manager'), (req, res) => {
  const updated = updateDB((db) => {
    const entry = (db.olts || []).find((o) => o.id === req.params.id);
    if (!entry || !canSee(req, entry)) return null;
    for (const key of ['name', 'host', 'location']) if (req.body?.[key] !== undefined) entry[key] = String(req.body[key]).slice(0, 120);
    if (req.body?.ponPorts !== undefined) entry.ponPorts = Math.max(0, Number(req.body.ponPorts) || 0);
    entry.updatedAt = new Date().toISOString();
    return entry;
  });
  if (!updated) return res.status(404).json({ error: 'OLT not found.' });
  res.json(updated);
});

router.get('/onus', authRequired, requireRole('admin', 'manager', 'technician'), (req, res) => {
  const db = readDB();
  let rows = scopedList(db.onus || [], req);
  if (req.query.oltId) rows = rows.filter((o) => o.oltId === req.query.oltId);
  if (req.query.status) rows = rows.filter((o) => o.status === req.query.status);
  res.json(rows);
});

router.post('/onus', authRequired, requireRole('admin', 'manager', 'technician'), (req, res) => {
  const { oltId, serial, ponPort, customerId, status, notes } = req.body || {};
  if (!/^[A-Za-z0-9-]{4,64}$/.test(String(serial || ''))) return res.status(400).json({ error: 'serial must be 4-64 characters (letters, digits, hyphen).' });
  const db0 = readDB();
  const parent = (db0.olts || []).find((o) => o.id === oltId);
  if (!parent || !canSee(req, parent)) return res.status(404).json({ error: 'OLT not found.' });
  if (customerId) {
    const customer = db0.customers.find((c) => c.id === customerId);
    if (!canSee(req, customer)) return res.status(404).json({ error: 'Customer not found.' });
  }
  const state = ONU_STATUSES.includes(status) ? status : 'registered';
  const entry = updateDB((db) => {
    db.onus = db.onus || [];
    if (db.onus.some((o) => o.serial === serial)) return { duplicate: true };
    const onu = {
      id: uid('onu'), oltId, serial, ponPort: String(ponPort || '').slice(0, 20),
      customerId: customerId || null, status: state, notes: String(notes || '').slice(0, 300),
      optical: null, live: false,
      tenantId: tenantOf(req), branchId: req.user.branchId || DEFAULT_BRANCH,
      createdAt: new Date().toISOString(),
    };
    db.onus.push(onu);
    return onu;
  });
  if (entry?.duplicate) return res.status(409).json({ error: 'An ONU with that serial already exists.' });
  res.status(201).json({ ...entry, note: 'Registration metadata only — optical levels require live OLT access.' });
});

router.put('/onus/:id', authRequired, requireRole('admin', 'manager', 'technician'), (req, res) => {
  const updated = updateDB((db) => {
    const onu = (db.onus || []).find((o) => o.id === req.params.id);
    if (!onu || !canSee(req, onu)) return null;
    if (req.body?.status !== undefined) {
      if (!ONU_STATUSES.includes(req.body.status)) return { invalid: true };
      onu.status = req.body.status;
    }
    if (req.body?.notes !== undefined) onu.notes = String(req.body.notes).slice(0, 300);
    onu.updatedAt = new Date().toISOString();
    return onu;
  });
  if (!updated) return res.status(404).json({ error: 'ONU not found.' });
  if (updated.invalid) return res.status(400).json({ error: `status must be one of: ${ONU_STATUSES.join(', ')}.` });
  res.json(updated);
});

router.get('/integrations/olt', authRequired, requireRole('admin', 'manager'), (req, res) => {
  res.json(olt.capabilities());
});

module.exports = router;
