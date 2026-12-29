const { updateDB } = require('../db');

const SKIP_PREFIXES = ['/api/audit'];
const LABELS = [
  [/^POST \/api\/auth\/login$/, 'Signed in'],
  [/^POST \/api\/auth\/change-password$/, 'Changed password'],
  [/^POST \/api\/auth\/mfa\/setup$/, 'Started MFA enrollment'],
  [/^POST \/api\/auth\/mfa\/enable$/, 'Enabled MFA'],
  [/^POST \/api\/auth\/mfa\/verify$/, 'Verified MFA code'],
  [/^POST \/api\/auth\/mfa\/disable$/, 'Disabled MFA'],
  [/^PUT \/api\/auth\/profile$/, 'Updated profile'],
  [/^POST \/api\/customers$/, 'Created customer'],
  [/^PUT \/api\/customers\/[^/]+$/, 'Updated customer'],
  [/^DELETE \/api\/customers\/[^/]+$/, 'Deleted customer'],
  [/^POST \/api\/customers\/bulk$/, 'Bulk customer action'],
  [/^POST \/api\/plans$/, 'Created plan'],
  [/^PUT \/api\/plans\/[^/]+$/, 'Updated plan'],
  [/^DELETE \/api\/plans\/[^/]+$/, 'Deleted plan'],
  [/^POST \/api\/invoices\/generate$/, 'Generated invoices'],
  [/^PUT \/api\/invoices\/[^/]+\/pay$/, 'Recorded invoice payment'],
  [/^POST \/api\/payments$/, 'Recorded payment'],
  [/^POST \/api\/invoices\/remind$/, 'Sent payment reminders'],
  [/^POST \/api\/tickets$/, 'Created ticket'],
  [/^PUT \/api\/tickets\/[^/]+$/, 'Updated ticket'],
  [/^POST \/api\/tickets\/[^/]+\/message$/, 'Replied to ticket'],
  [/^POST \/api\/network\/nodes$/, 'Added network node'],
  [/^PUT \/api\/network\/nodes\/[^/]+$/, 'Updated network node'],
  [/^DELETE \/api\/network\/nodes\/[^/]+$/, 'Deleted network node'],
  [/^POST \/api\/jobs$/, 'Scheduled field job'],
  [/^PUT \/api\/jobs\/[^/]+$/, 'Updated field job'],
  [/^POST \/api\/inventory$/, 'Added inventory item'],
  [/^PUT \/api\/inventory\/[^/]+$/, 'Updated inventory item'],
  [/^POST \/api\/inventory\/[^/]+\/assign$/, 'Assigned equipment'],
  [/^POST \/api\/leads$/, 'Created lead'],
  [/^PUT \/api\/leads\/[^/]+$/, 'Updated lead'],
  [/^POST \/api\/leads\/[^/]+\/convert$/, 'Converted lead to customer'],
  [/^POST \/api\/expenses$/, 'Recorded expense'],
  [/^DELETE \/api\/expenses\/[^/]+$/, 'Deleted expense'],
  [/^POST \/api\/users$/, 'Created staff user'],
  [/^PUT \/api\/users\/[^/]+$/, 'Updated staff user'],
  [/^PUT \/api\/settings$/, 'Updated settings'],
  [/^POST \/api\/portal\/pay$/, 'Portal payment'],
  [/^POST \/api\/portal\/tickets$/, 'Portal ticket created'],
  [/^POST \/api\/ai\/agents\/[^/]+\/run$/, 'Ran AI agent'],
  [/^POST \/api\/ai\/proposals\/[^/]+\/approve$/, 'Approved AI action proposal'],
  [/^POST \/api\/ai\/proposals\/[^/]+\/reject$/, 'Rejected AI action proposal'],
  [/^POST \/api\/workflows\/run$/, 'Evaluated workflow rules'],
  [/^POST \/api\/workflows\/rules$/, 'Created workflow rule'],
  [/^PUT \/api\/workflows\/rules\/[^/]+$/, 'Updated workflow rule'],
  [/^DELETE \/api\/workflows\/rules\/[^/]+$/, 'Deleted workflow rule'],
  [/^PUT \/api\/workflows\/scheduler$/, 'Updated workflow scheduler'],
  [/^POST \/api\/workflows\/scheduler\/tick$/, 'Forced workflow scheduler tick'],
  [/^POST \/api\/auth\/step-up$/, 'Step-up re-authentication'],
  [/^DELETE \/api\/security\/sessions\/[^/]+$/, 'Revoked a session'],
  [/^PUT \/api\/security\/session-policy$/, 'Updated session policy'],
];

function describe(method, path) {
  const key = `${method} ${path}`;
  for (const [re, label] of LABELS) if (re.test(key)) return label;
  return `${method} ${path}`;
}

function auditLog(req, res, next) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  if (SKIP_PREFIXES.some((p) => req.path.startsWith(p))) return next();

  res.on('finish', () => {
    if (res.statusCode >= 400) return;
    try {
      updateDB((db) => {
        db.auditLog = db.auditLog || [];
        db.auditLog.unshift({
          id: `aud_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
          at: new Date().toISOString(),
          userId: req.user?.id || (req.path === '/auth/login' ? 'anonymous' : null),
          userName: req.user?.name || (req.path === '/auth/login' ? String(req.body?.email || 'unknown') : 'System'),
          role: req.user?.role || 'guest',
          tenantId: req.user?.tenantId || req.auditTenantId || null,
          action: describe(req.method, `/api${req.path}`),
          method: req.method,
          path: req.path,
          status: res.statusCode,
          ip: req.ip,
          detail: res.locals?.auditDetail || undefined,
        });
        if (db.auditLog.length > 1000) db.auditLog.length = 1000;
      });
    } catch (e) {
      console.error('audit log failed:', e.message);
    }
  });

  next();
}

module.exports = { auditLog, describe };
