# FreeRADIUS Integration

ISP Arena provisions the **exact tables FreeRADIUS reads**, so pointing `rlm_sql_sqlite`
at the application database gives real PPPoE authentication and accounting.
No authentication is simulated by the application.

Implementation: `server/integrations/radius.js`.

## Tables

| Table | Purpose |
|---|---|
| `radcheck` | per-user check attributes (`Cleartext-Password := <pw>`, `Auth-Type := Reject`) |
| `radreply` | reply attributes (`Mikrotik-Rate-Limit`, `Framed-IP-Address`) |
| `radacct` | accounting session records written by FreeRADIUS |
| `radius_users` | application-side mirror: bcrypt hash, profile, customer link, enabled flag |

Passwords are bcrypt-hashed in `radius_users` for the application and stored as
`Cleartext-Password` in `radcheck` because PAP/PPP requires it — restrict database file
permissions to the `freerad` + application users.

## FreeRADIUS configuration (3.x)

`/etc/freeradius/3.0/mods-available/sql`:

```
sql {
    driver = "rlm_sql_sqlite"
    dialect = "sqlite"
    sqlite {
        filename = "/opt/isp-arena/server/data/isp-arena.sqlite"
    }
    read_clients = no
    accounting { column_list = "" }
}
```

`/etc/freeradius/3.0/sites-available/default`:

```
authorize { sql }
authenticate { Auth-Type PAP { pap } }
accounting { sql }
session    { sql }
post-auth  { sql }
```

Enable and restart:

```bash
ln -s /etc/freeradius/3.0/mods-available/sql /etc/freeradius/3.0/mods-enabled/sql
systemctl restart freeradius
```

Then point your NAS (MikroTik / OLT) at the FreeRADIUS host:

```routeros
/radius add service=ppp address=<radius-host> secret=<shared-secret> timeout=3s
/ppp aaa set use-radius=yes accounting=yes interim-update=5m
```

## Provisioning via the application

**Integrations → FreeRADIUS → Provision user**, or:

```bash
curl -X POST localhost:4000/api/radius/users \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"username":"pppoe.customer1","password":"Secret@123",
       "profile":"Home-20M","rateLimit":"20M/10M","staticIp":"10.20.0.77"}'
```

This writes, atomically:

```sql
INSERT INTO radius_users (...) VALUES (...);            -- bcrypt hash
INSERT INTO radcheck  (username, attribute, op, value) VALUES ('pppoe.customer1','Cleartext-Password',':=','Secret@123');
INSERT INTO radreply  (username, attribute, op, value) VALUES ('pppoe.customer1','Mikrotik-Rate-Limit','=','20M/10M');
INSERT INTO radreply  (username, attribute, op, value) VALUES ('pppoe.customer1','Framed-IP-Address','=','10.20.0.77');
```

Disabling a user writes `Auth-Type := Reject`, so existing logins are refused at the next
authentication rather than merely being flagged in the UI.

## Verification

```bash
radtest pppoe.customer1 'Secret@123' 127.0.0.1 0 testing123
sqlite3 server/data/isp-arena.sqlite "SELECT username, attribute, value FROM radcheck;"
sqlite3 server/data/isp-arena.sqlite "SELECT username, acctstarttime, acctinputoctets FROM radacct LIMIT 5;"
```

The application surfaces accounting in **Integrations → RADIUS accounting** and via
`GET /api/radius/accounting`.

## Operations

| Task | Endpoint |
|---|---|
| List users + stats | `GET /api/radius/users` |
| Create / update user | `POST /api/radius/users` |
| Enable / disable | `POST /api/radius/users/:username/toggle` |
| Delete | `DELETE /api/radius/users/:username` |
| Accounting rows | `GET /api/radius/accounting?username=` |

## Notes and limits

- radcheck/radreply writes are transactional; a partial user can never exist.
- Password minimum: 6 characters (enforced server-side).
- `radius_users.password_hash` is **never** returned by the API.
- Group-based policies (`radusergroup`) are not implemented yet; use per-user replies.
- CoA / disconnect (`radclient -x ... disconnect`) is not wired to the UI — trigger from a
  scheduled job until the suspension scheduler lands (see TROUBLESHOOTING.md).
