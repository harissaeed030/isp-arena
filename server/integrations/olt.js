/**
 * OLT / GPON adapter registry.
 *
 * These vendors need a reachable device, credentials and vendor-specific
 * protocol work (SSH/Telnet/SNMP/OMCI). None of that can be verified here, so
 * every adapter reports its real state instead of pretending to be live.
 */
const VENDORS = [
  { id: 'huawei', name: 'Huawei (MA5600/MA5800)', protocol: 'SSH/SNMP' },
  { id: 'zte', name: 'ZTE (C320/C300)', protocol: 'SSH/SNMP' },
  { id: 'nokia', name: 'Nokia (7360 ISAM)', protocol: 'SSH/SNMP' },
  { id: 'vsol', name: 'VSOL (V1600)', protocol: 'Telnet/SNMP' },
];

function isConfigured(cfg) {
  return Boolean(cfg && cfg.vendor && cfg.host && (cfg.username || cfg.token));
}

async function test(cfg) {
  if (!isConfigured(cfg)) {
    const err = new Error('OLT integration is not configured: vendor, host and credentials are required.');
    err.stage = 'config';
    throw err;
  }
  const err = new Error('Live OLT polling is not implemented; vendor protocol work and physical hardware access are required.');
  err.stage = 'blocked';
  throw err;
}

function capabilities() {
  return {
    configured: false,
    live: false,
    vendors: VENDORS.map((v) => v.id),
    adapters: Object.fromEntries(VENDORS.map((v) => [v.id, { implemented: false, requiresHardware: true }])),
    note: 'ONU optical levels, PON utilisation and provisioning cannot be reported without a reachable OLT. Inventory metadata is supported.',
  };
}

module.exports = { VENDORS, isConfigured, test, capabilities };
