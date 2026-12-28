# OLT / ONU / GPON Integration — Status

> **Honest status: not implemented.** No OLT vendor API is reachable from this deployment,
> so no adapter, mock or "successful" call has been fabricated. This document defines the
> contract so the work can be completed the moment hardware/credentials exist.

## Why it is not implemented

| Requirement | Blocker |
|---|---|
| GPON OLT API access | No OLT hardware or vendor account |
| ONU provisioning (authorize/deregister) | Requires OLT management IP + SNMP/SSH/Netconf credentials |
| GPON signal metrics (Rx power, distance) | Requires live optical hardware |
| Vendor-specific APIs (Huawei/ZTE/Nokia/VSOL) | Each needs its own SDK/credentials |

The UI shows OLT/GPON as **not configured** in Integrations rather than pretending it works.

## Planned adapter contract

`server/integrations/olt.js` (to be added):

```js
class OltClient {
  constructor({ host, port = 22, vendor, username, password, protocol = 'ssh', timeout = 8000 }) {}
  async connect()
  async listOnus({ ponPort } = {})        // → [{ sn, onuId, status, rxPower, distanceM, profile }]
  async authorizeOnu({ sn, ponPort, profile, vlan })
  async deauthorizeOnu({ sn, ponPort })
  async setOnuProfile({ sn, profile, vlan })
  async ponStatus({ ponPort })            // → { up, totalOnus, onlineOnus, rxPowerRange }
  close()
}
```

Rules the implementation must follow (same as MikroTik/RADIUS):

1. Real protocol calls only — never return synthetic success.
2. Timeout-bounded; categorize errors as `network | timeout | auth | api | notfound`.
3. `GET /api/integrations` reports `olt.configured` from stored config, never a fake `connected`.
4. Credentials stored server-side and masked in every response.
5. All mutations audited (the audit middleware handles this automatically).
6. Unit tests for frame/command encoding; integration tests are skipped unless
   `OLT_TEST_HOST` is set (no silent skips in CI otherwise).

## Data model (planned)

```
olt_devices(id, tenant_id, name, vendor, host, port, protocol, pon_ports, status, last_seen)
onu_devices(id, olt_id, pon_port, onu_id, serial, customer_id, profile, vlan,
            status, rx_power_dbm, distance_m, last_seen)
onu_events(id, onu_id, type, detail, at)     -- register / deregister / los / recovery
```

Migration would be `server/db/migrations/0002_olt.sql`.

## Work plan once hardware is available

1. Add migration `0002_olt.sql`.
2. Implement `OltClient` for the first vendor (Huawei MA5600T via SSH/OLT CLI is the most common
   in Pakistan; ZTE C320 via SNMP is the alternative).
3. Add integration config UI + "Test connection".
4. Wire ONU authorize → creates/links the customer's subscription and a RADIUS user.
5. Poller (60s) writing `onu_events` + `rx_power_dbm`, surfaced as alerts on the Network page.
6. Tests: codec/parsing unit tests with captured CLI output fixtures; live tests gated by env.

## What exists today instead

- **Network** page: POP/core/backbone inventory with capacity, uptime and manual status
- **Inventory**: OLT chassis and ONT SKU tracking, assignment to customers
- **IPAM**: address pools per branch/VLAN
- **RADIUS**: PPPoE credential provisioning (works with GPON-backed PPPoE today)

Together these cover record-keeping and authentication; only the vendor control plane is missing.
