# MikroTik RouterOS Integration

Implementation: `server/integrations/mikrotik.js` — the **real RouterOS binary API**
(`/api`, port 8728) and API-SSL (8729). Nothing is mocked: without a reachable router the
client returns a genuine network/auth/timeout error.

## Router preparation

```routeros
# dedicated read/write API user, restricted to the app host
/user group add name=isparena policy=api,read,write,test,winbox,ssh
/user add name=isparena group=isparena password="<strong-password>" address=10.0.0.5/32

# enable the API service (localhost + app host only)
/ip service set api address=10.0.0.5/32 disabled=no port=8728
/ip service set api-ssl address=10.0.0.5/32 disabled=no port=8729

# enable API-SSL with a certificate (optional but recommended)
/certificate add name=api-cert common-name=router.local days-valid=3650 key-usage=tls-server
/certificate sign api-cert ca-crl-host=router.local name=api-cert
/ip service set api-ssl certificate=api-cert
```

Firewall the API from everything except the application host:

```routeros
/ip firewall filter add chain=input protocol=tcp dst-port=8728,8729 src-address=!10.0.0.5 action=drop
```

## Application configuration

Admin → **Integrations** → MikroTik RouterOS API:

| Field | Example |
|---|---|
| Host | `10.0.0.1` |
| Port | `8728` (or `8729` with TLS) |
| API user | `isparena` |
| Password | stored server-side, never returned by the API (masked as `••••`) |
| Use api-ssl | off / on |

Stored under `settings.integrations.mikrotik` in the JSON store.
Password is never echoed: `GET /api/integrations` returns a mask.

## Verifying

Click **Test connection**. The server opens a socket, performs `/login`,
then `/system/identity/print` and `/system/resource/print`:

```json
{ "ok": true, "identity": "KHI-CORE-01", "version": "7.14.3", "uptime": "3w4d", "latencyMs": 42 }
```

Failure is reported honestly, e.g.:

```json
{ "ok": false, "category": "timeout", "error": "Connection to 10.0.0.1:8728 timed out after 5000ms." }
```

`category` is one of `network | timeout | auth | api | config | notfound`.

## Operations supported today

| Operation | API call |
|---|---|
| Connectivity test | `/system/identity/print`, `/system/resource/print` |
| List active PPPoE sessions | `/ppp/active/print` |
| Create PPPoE secret | `/ppp/secret/add` |
| Enable/disable secret | `/ppp/secret/print` → `/ppp/secret/set` |
| Remove secret | `/ppp/secret/remove` |

Endpoints: `POST /api/integrations/mikrotik/test`, `GET /api/integrations/mikrotik/sessions`,
`POST /api/integrations/mikrotik/pppoe`.

## Protocol notes (for maintainers)

A RouterOS "sentence" is a list of words, each prefixed by a length:

| Length range | Encoding |
|---|---|
| `< 0x80` | 1 byte |
| `< 0x4000` | `0x80 \| (len >> 8)`, `len & 0xff` |
| `< 0x200000` | `0xC0 \| (len >> 16)`, … |
| `< 0x10000000` | `0xE0 \| (len >> 24)`, … |
| otherwise | `0xF0` + 4-byte big-endian |

A sentence terminates with a zero-length word. Replies are `!re` (row), `!done`,
`!trap`/`!fatal` (error). Requests are tagged (`.tag=`) so concurrent commands can be
multiplexed over one connection. Codec tests live in `server/api.test.js`.

## Not yet implemented (requires hardware)

- Live bandwidth graphs via `/interface/monitor-traffic` streaming
- Queue/speed-profile provisioning beyond RADIUS `Mikrotik-Rate-Limit`
- Automatic suspension on invoice overdue (`/ppp/secret/set disabled=yes` is implemented but
  not wired to a scheduler yet — see TROUBLESHOOTING.md for the manual procedure)

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `ECONNREFUSED` | API service disabled | `/ip service enable api` |
| `timeout` | firewall dropping 8728 | allow your app host only |
| `auth` | wrong user/password or missing `api` policy | check `/user print` policies |
| `socket closed` right after login | old RouterOS expects challenge login | upgrade router or use `api-ssl` |
