# Authentication & session guide

## Two supported credentials

| Client | Mechanism | When to use |
|---|---|---|
| Browser SPA | `isp_session` **HttpOnly** cookie + `isp_csrf` double-submit token | Default in the UI since this release |
| Scripts / integrations | `Authorization: Bearer <jwt>` | CI, API tests, automation |

`POST /api/auth/login` returns the JWT in the body **for backward compatibility** and also sets both cookies, so old clients keep working. The SPA no longer stores the token; it authenticates with the cookie and sends `X-CSRF-Token` on mutations.

## Cookie attributes

| Attribute | Value | Override |
|---|---|---|
| `HttpOnly` | always on the session cookie (CSRF cookie must be JS-readable) | — |
| `Secure` | on when `NODE_ENV=production` | `COOKIE_SECURE=true|false` |
| `SameSite` | `Lax` | `COOKIE_SAMESITE=Strict\|Lax\|None` |
| `Max-Age` | derived from `JWT_EXPIRES_IN` (default 7d) | `JWT_EXPIRES_IN=12h` |
| `Path` | `/` | — |

`SameSite=None` requires `COOKIE_SECURE=true`. Cross-site SPAs should instead use the bearer flow.

## CSRF

Cookie-authenticated **mutations** (POST/PUT/PATCH/DELETE) must send `X-CSRF-Token` equal to the `isp_csrf` cookie. With `CSRF_REQUIRE_ORIGIN=true` (the default in production) the request must also carry an `Origin` matching the host, and `Sec-Fetch-Site` must be `same-origin` or `none`; scripts should use a bearer token instead of cookies. The comparison is constant-time, and an `Origin` header that does not match the request host (or `CORS_ORIGINS`) is rejected even with a valid token. `GET /api/auth/csrf` rotates the token for an authenticated session. Bearer requests are exempt: browsers never attach that header cross-site.

## Revocation & fixation

- Every JWT carries a random `jti`; logins always mint a new token, so a pre-set cookie cannot be reused (no fixation).
- `POST /api/auth/logout` clears the cookies. `POST /api/auth/logout-all` (or `{"all":true}` on logout) increments `tokenVersion`, invalidating every device immediately.
- Password reset increments `tokenVersion` as well.
- Deactivating a user (`active:false`) blocks existing tokens on their next request.

## Password reset

`POST /api/auth/forgot-password` always returns the same generic message (no account enumeration), stores only a SHA-256 hash of a 32-byte token with a 30-minute expiry, and is rate-limited per IP+account. `POST /api/auth/reset-password` consumes the token once, re-hashes with bcrypt (cost 10) and revokes sessions.

## Roles

`super_admin`, `admin`, `tenant_admin`(admin in a tenant), `manager`, `support`, `technician`, `customer`. Tenant admins only see staff/audit rows in their tenant and cannot create or promote `super_admin`.

## Required environment variables

| Variable | Required in production | Notes |
|---|---|---|
| `JWT_SECRET` | **yes** (≥16 chars) | Startup fails without it |
| `JWT_EXPIRES_IN` | no | default `7d` |
| `COOKIE_SECURE`, `COOKIE_SAMESITE` | no | default secure + Lax in production |
| `CORS_ORIGINS` | if the SPA is on another origin | comma-separated allowlist; credentials enabled only for these |
| `FRAME_ANCESTORS` | if embedding | default `'none'` in production, `*` elsewhere |
