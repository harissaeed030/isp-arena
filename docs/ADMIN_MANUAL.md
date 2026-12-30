# Administrator Manual

## Getting around

The sidebar is permission-driven: you only see modules your role (plus any per-user overrides)
allows. Press **⌘K / Ctrl+K** anywhere for global search across customers, tickets, invoices and
leads. The **sun/moon** button switches light/dark and is remembered per browser.

## Roles

| Role | Typical user | Can do |
|---|---|---|
| `super_admin` | platform owner | everything, plus create/delete tenants |
| `admin` | ISP owner / CTO | all modules within the tenant, staff, settings, backups, restores |
| `manager` | operations manager | customers, billing, finance, network, IPAM, inventory, leads, reports, audit |
| `support` | call centre | customers, tickets, billing, leads, field jobs (read) |
| `technician` | field engineer | jobs, tickets, network, inventory, IPAM (read only) |
| `customer` | subscriber | own portal only |

Super admins can scope any view to one tenant with the `?tenantId=` query parameter.

## Daily workflows

### Onboard a subscriber
1. **Customers → New customer** (or convert a lead from **Sales Pipeline**).
2. Choose a plan; a subscription, IP and usage record are created automatically.
3. **IP Addresses → Manage IPs → Allocate** if they need a static address.
4. **Integrations → FreeRADIUS → Provision user** for PPPoE credentials.
5. Assign hardware from **Inventory** (stock decrements automatically).

### Monthly billing
1. **Billing → Generate invoices** → pick the month. Idempotent: existing invoices are skipped.
2. Customers pay via the portal; or **Record payment** for cash/bank.
3. **Remind overdue** sends reminders for every overdue invoice and logs them.
4. Review **Reports** for collections, ARPU, churn.

### Suspend a defaulter
1. **Customers** → set status to `suspended` (this also suspends the subscription).
2. Revoke network access: **Integrations → FreeRADIUS** disable the user (writes
   `Auth-Type := Reject`), and optionally disable the MikroTik secret.
3. Reactivate the same way once paid. Partial payments are allowed; status returns to `paid`
   only when the balance is cleared.

### Field work
**Field Jobs → Schedule job** → assign technician, type, priority, date. Technicians advance
`in_progress → completed` from their dashboard.

### Support
Tickets move `open → in_progress → resolved → closed`. Assign to staff, reply in the thread;
customers see replies in the portal.

## Tenancy and branches

- **Tenants & Branches** (super admin) creates isolated organisations.
- Every customer, user, invoice, ticket and job carries `tenantId`/`branchId`.
- Non-super users are hard-scoped server-side; a tenant manager querying `/api/customers`
  receives only their own rows (covered by an automated isolation test).
- A tenant cannot be deleted while it still owns customers or users.

## Staff management

**Staff & Roles** (admin): create users, switch roles, enable/disable. Passwords are bcrypt
hashed; changing a role takes effect on the next login. Use **revoke all sessions** after
removing someone's access.

## Security operations

**Security & Backups** shows the live posture, recent sessions, backups and integrity status.

- **Change password** — self-service, requires the current password.
- **Trigger reset email** — returns a single-use token valid 30 minutes; the response never
  reveals whether an account exists. With SMTP unconfigured (and not production) a dev token
  is returned for testing.
- **Revoke all sessions** — bumps the token version; every issued JWT becomes invalid immediately.
- **Backups** — create, verify, restore (restore always takes a safety snapshot first).

## Automation and suspensions

Automation → **Automation** in the sidebar (`billing.view`; only `settings.manage` can change the policy, `billing.update` can run it).

1. Set a **grace period** (days after the due date). Customers whose unpaid balance is past that window are candidates.
2. Choose whether to disable **RADIUS/PPPoE** credentials, the **MikroTik PPPoE secret**, and whether to raise a **customer notification**.
3. Use **Dry run** first — it lists who would be suspended and changes nothing.
4. **Run now** suspends candidates, writes an audit entry per subscriber (`suspend`), and records errors per stage (e.g. `mikrotik-disable` when no router is configured).
5. When an invoice is paid and the balance reaches zero, the customer is **reconnected automatically** (status, subscription and RADIUS credentials restored) and a `reactivate` entry is logged.

The background scheduler runs every `AUTOMATION_INTERVAL_MINUTES` (default 60) and only acts when `enabled` is true. Set it to `0` if you prefer to run cycles manually or from an external cron job. Reconnection of a paid account never depends on the scheduler.

Email delivery (password resets, reminders, notices) uses the SMTP server configured under **Integrations → Email (SMTP)**. Use **Test connection** and **Send test email** to prove the credentials work before enabling customer-facing mail. When SMTP is not configured, the app never reports a message as sent.

## Scheduled workflow evaluation

**AI Insights → Workflow rules** shows the proposal-only scheduler status and recent runs.
The background loop is disabled by default. To opt in, set
`WORKFLOW_SCHEDULER_INTERVAL_SECONDS` to a positive number of seconds (for example `300`);
set it to `0` to disable the loop. An admin can always use **Run scheduler now** for a manual
evaluation, even when the loop is off. A tenant admin runs only their own tenant;
a super admin can run the platform-wide evaluation.

Scheduled runs use the same tenant-scoped rules and event windows as manual runs. They can
create pending proposals only—never approve them, execute billing/network changes, or contact
customers. Failures are persisted with exponential backoff; after the retry budget the
background scheduler pauses and a super admin can recover it with **Run scheduler now**.
Tenant-admin manual runs use separate tenant retry state and do not reset that platform-wide
budget. Run history and audit entries identify the scheduler as the system actor.

## SMS and WhatsApp

**Integrations → SMS gateway / WhatsApp Cloud API** accept real provider credentials (Twilio account SID + auth token + sender ID; Meta phone number ID + access token). Both have a *send test* action with a recipient field: the API is called for real, and a failure reports the stage (`config`, `connect`, `http`, `response`, `validation`) instead of pretending.

Invoice reminders honour the channel you select: `email` uses SMTP, `sms` and `whatsapp` use these adapters, and every reminder row records its actual delivery state (`logged` when no delivered transport was configured). Deliveries are bounded to 25 recipients per request with a concurrency of 3.

## Reports

**Reports** covers MRR, ARPU, churn, revenue by month/plan/city, payment methods, ticket load,
P&L (revenue vs expenses vs profit), sales pipeline and inventory value. **Export CSV** downloads
the same dataset for spreadsheets.

## Audit trail

Every state-changing request is recorded with user, role, action, endpoint, status and IP.
Filter by role or search by user/action under **Audit Trail**. Retained up to 1000 entries.

## Housekeeping

| Task | Frequency |
|---|---|
| Verify latest backup | weekly |
| Restore drill on staging | quarterly |
| Rotate demo passwords / remove demo users | before go-live |
| Review audit trail for anomalies | monthly |
| Check low-stock alerts | weekly |
| Reconcile overdue invoices | monthly |
