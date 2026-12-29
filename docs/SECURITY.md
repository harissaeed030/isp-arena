# Security Model

## Authentication

- **JWT** (HS256) signed with `JWT_SECRET`; the server refuses to start in production without
  a secret of 16+ characters. There is **no hardcoded production fallback**.
- Token payload: `{ id, email, role, tenantId, branchId, tv }`, 7-day expiry (configurable).
- **Session revocation** via `tokenVersion` (`tv`): every request compares the token's `tv` to
  the user's current version. `POST /auth/logout-all`, password change and password reset all
  bump it, immediately invalidating outstanding tokens.
- Passwords: **bcrypt**, 10 rounds. Never logged, never returned.
- Login attempts: **8 per 10 minutes per IP+email**, then `429` with `Retry-After`.
- Password reset: 32-byte random token, stored only as a SHA-256 hash, single use, 30-minute TTL,
  no user enumeration (identical response for unknown addresses).
- New passwords: minimum 8 characters on reset, 6 on change.

## Authorization

- Every route is authenticated (`authRequired`), then guarded by:
  - `requireRole(...)` for legacy role allowlists, and
  - `requirePermission('group.action')` for enterprise modules.
- `super_admin` has `*`; per-user `permissions` / `deniedPermissions` refine any role.
- The UI hides nav items by permission, but **the server is the enforcement point** — every
  guarded endpoint is exercised by a negative test (403 assertions).

## Tenant isolation

- Non-super users are hard-scoped to `tenantId` in the auth middleware; list endpoints filter
  through `scopeFor()`/`inScope()`.
- Super admins may scope with `?tenantId=`; they never bypass their own authentication.
- Isolation is covered by an automated test: a second tenant's manager receives `total: 0`
  customers and invoices.

## Input handling

- All handlers validate required fields and types before touching storage; unknown values are
  rejected with descriptive `400`s (e.g. CIDR parsing, IP range checks, quantity bounds).
- SQLite access is exclusively through **prepared statements** with bound parameters — no string
  interpolation of user input, so SQL injection has no surface in the relational layer.
- React escapes rendered values, so XSS from stored fields is neutralised; no `dangerouslySetInnerHTML`
  anywhere in the codebase.
- Request bodies are capped at 1 MB.

## Transport and headers

- `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `x-powered-by` disabled.
- No `X-Frame-Options`/`frame-ancestors` on purpose, so the app can be embedded in the preview
  iframe; when self-hosting, add `X-Frame-Options: DENY` at the reverse proxy.
- TLS is terminated by the reverse proxy (see PRODUCTION.md); set HSTS there.
- `TRUST_PROXY` is a **hop count**, not `true`: the app trusts exactly one proxy by default in
  production so clients cannot spoof `X-Forwarded-For` to dodge the IP limiter. Directly exposed
  deployments must set `TRUST_PROXY=false` (the proxy-append variants are covered by tests).
- `CORS_ORIGINS` is empty by default in production: the SPA is same-origin, so no cross-origin
  browser can call the API unless an operator allowlists it explicitly.
- Malformed JSON returns `400`, oversized bodies `413`, unknown API paths a JSON `404` — errors
  never leak stack traces.
- SMTP refuses to send credentials over an unencrypted channel unless `allowInsecureAuth` is set
  on purpose, upgrades with STARTTLS when advertised, and verifies certificates unless the
  operator opts into `allowSelfSigned`.

## Login abuse controls

- Two independent limiters: per source IP + account (8 attempts / 10 min) and per account across
  **all** IPs (20 attempts / 10 min), so rotating proxies cannot brute-force a single user.
- Unknown emails still run a bcrypt comparison against a decoy hash, so response timing does not
  reveal whether an account exists.

## Sessions and CSRF

Browser sessions use an `HttpOnly`, `Secure`-in-production, `SameSite=Lax` cookie; the SPA never persists a bearer token. Cookie-authenticated mutations require a double-submit `X-CSRF-Token` and a same-origin `Origin`. In production (`CSRF_REQUIRE_ORIGIN` defaults to true) a **missing** `Origin` is rejected for cookie requests, `Sec-Fetch-Site` values other than `same-origin`/`none` are rejected, and the origin host must match `Host`, `CORS_ORIGINS` or `PUBLIC_ORIGIN`. Bearer clients are exempt (browsers never attach them automatically) and keep working unchanged. Every JWT has a random `jti`, `tokenVersion` revokes all devices, and logout clears cookies. Full details: [AUTHENTICATION.md](AUTHENTICATION.md).

## Content Security Policy

`default-src 'self'`; `script-src 'self'` (no inline scripts, no eval); `object-src 'none'`; `base-uri 'self'`; `form-action 'self'`; `frame-ancestors` is `'none'` in production unless `FRAME_ANCESTORS` is set. Inline **styles** are allowed because React style attributes (progress bars, Recharts) require them; Google Fonts is the only allowed third-party style/font origin. HSTS is added in production. Verified by `server/session.test.js` and the client XSS test.

## Rate limiting

Counters live behind a store abstraction: in-process memory (single instance) or SQLite (`RATE_LIMIT_STORE=sqlite`) with an atomic UPSERT so multiple processes sharing the database enforce one limit. If SQLite is requested but unavailable, **production refuses to start** (no silent downgrade to per-process limits); development keeps the warned memory fallback. Login, account-wide login, password reset, payments, reminders and integration tests are limited; IP keys trust the proxy only up to `TRUST_PROXY` hops.

## Staff directory and audit isolation

`GET /users` is tenant-scoped and `PUT /users/:id` uses an allow-list with tenant ownership checks; tenant admins cannot create/promote `super_admin`, move staff between tenants, or write `tokenVersion`/password hashes. Audit rows carry the actor's tenant (including logins) and are filtered for everyone except the platform owner.

## Record-level authorization

Every ID-based endpoint resolves the stored record before acting: customers, invoices, tickets, jobs and reminders all verify tenant (and, for portal users, ownership) and return **404** for out-of-scope IDs so resources cannot be enumerated. List endpoints filter portal customers to their own record.

Update endpoints use explicit allow-lists (`CUSTOMER_EDITABLE`, `INVOICE_EDITABLE`, `TICKET_EDITABLE`, `JOB_EDITABLE`); `tenantId`, `branchId`, `id`, `balance` and `suspensionSource` cannot be written from a request body. New records are stamped with the caller's tenant, so a tenant admin's data never lands in the default tenant.

Payments are validated (positive, rounded, never above the outstanding balance, 409 once settled). Deleting a subscriber with invoices or payments is refused (409) and bulk delete reports skipped rows, so financial history cannot be destroyed through the UI or API.

JWT verification pins `HS256`; `alg=none` and foreign algorithm families are rejected before any database lookup. A 23-test regression suite (`server/security.test.js`) covers each of these behaviours.

## Suspension safety

Automated suspension marks `customer.suspensionSource = "automation"`. Only those customers are
reconnected automatically (by payments or the cycle); a manual suspension for fraud or a legal
hold is never lifted by an incoming payment.

## Secrets

- Stored in environment variables only; `.env` is git-ignored and `.env.example` contains no values.
- Integration passwords live server-side in `settings.integrations` and are **masked** in every
  API response (`••••`). MikroTik credentials are never returned to the browser.
- RADIUS `radius_users.password_hash` is excluded from all list responses.

## Auditability

Every state-changing request (POST/PUT/PATCH/DELETE) is recorded with user, role, action label,
endpoint, status, IP and timestamp; retained up to 1000 entries; surfaced in **Audit Trail**.
Restores additionally create a notification so destructive operations leave a trace.

## Data protection

- Backups are checksummed; restores verify the checksum and take a safety snapshot first.
- Referential integrity is checkable on demand (`/api/backups/integrity`, CLI `integrity`).
- Recommended file permissions: `server/data/` owned by the app user, `660` for the SQLite file
  (shared read with `freerad` only if FreeRADIUS runs as a different user).

## Known limitations (tracked, not hidden)

1. **No refresh tokens / device binding** — revocation is all-or-nothing per user.
2. **No 2FA yet** — planned for admin/super-admin roles.
3. **In-memory rate limiter** — resets on restart and is per-process; move to Redis before
   running multiple instances.
4. **JSON store has no row-level authorization** — isolation is enforced at the query layer, not
   by the database (SQLite tables do carry FK/tenant columns).
5. **No CSP header** — add a strict `Content-Security-Policy` at the proxy once asset origins
   are final.
6. **Demo credentials ship with the seed** — mandatory rotation before any exposure.

## Reporting

Security issues: open a private advisory on the repository or email the maintainer. Do not file
public issues containing exploit details.
