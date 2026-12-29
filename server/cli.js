#!/usr/bin/env node
/**
 * ISP Arena operator CLI.
 *   node server/cli.js status
 *   node server/cli.js migrate
 *   node server/cli.js backup [note]
 *   node server/cli.js backups
 *   node server/cli.js verify <backup-id>
 *   node server/cli.js restore <backup-id>
 *   node server/cli.js integrity
 *   node server/cli.js preflight
 *   node server/cli.js openapi
 *   node server/cli.js deploy-check --url http://127.0.0.1:4000 --email owner@example.com --password '…'
 */
const sqlite = require('./db/sqlite');
const backup = require('./backup');
const { bootstrap } = require('./bootstrap');
const { preflight } = require('./preflight');

const [cmd, arg] = process.argv.slice(2);

function print(obj) { console.log(JSON.stringify(obj, null, 2)); }

switch (cmd) {
  case 'migrate':
    print({ applied: sqlite.migrate() });
    break;
  case 'openapi': {
    const { createApp } = require('./app');
    const { buildSpec } = require('./openapi');
    const pkg = require('../package.json');
    // App boot logs to stdout; keep the JSON document machine-readable.
    const originalLog = console.log;
    console.log = () => {};
    let spec;
    try { spec = buildSpec(createApp(), { version: pkg.version }); } finally { console.log = originalLog; }
    print(spec);
    break;
  }
  case 'status':
    bootstrap();
    print(sqlite.schemaStatus());
    break;
  case 'backup': {
    bootstrap();
    print(backup.createBackup({ createdBy: 'cli', note: arg || '' }));
    break;
  }
  case 'backups':
    print(backup.listBackups());
    break;
  case 'verify':
    if (!arg) { console.error('usage: cli.js verify <backup-id>'); process.exit(1); }
    print(backup.verifyBackup({ id: arg }));
    break;
  case 'restore':
    if (!arg) { console.error('usage: cli.js restore <backup-id>'); process.exit(1); }
    print(backup.restoreBackup({ id: arg }, { restoredBy: 'cli' }));
    break;
  case 'integrity':
    print(backup.integrityCheck());
    break;
  case 'deploy-check': {
    // Post-deploy verification against a *running* instance. Arguments:
    //   --url <baseUrl> --email <owner> --password <pw> [--allow-demo] [--expect-env production]
    const args = process.argv.slice(3);
    const flag = (name, fallback = null) => {
      const i = args.indexOf(`--${name}`);
      return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
    };
    const baseUrl = flag('url', process.env.DEPLOY_URL || 'http://127.0.0.1:4000');
    const { runDeployCheck, formatReport } = require('./services/deploy-check');
    runDeployCheck({
      baseUrl,
      email: flag('email', process.env.DEPLOY_EMAIL || null),
      password: flag('password', process.env.DEPLOY_PASSWORD || null),
      allowDemo: args.includes('--allow-demo'),
      expectEnv: flag('expect-env', 'production'),
    }).then((report) => {
      console.log(formatReport(report));
      if (!report.ok) process.exitCode = 1;
    }).catch((err) => {
      console.error(`deploy-check could not run: ${err.message}`);
      process.exitCode = 1;
    });
    break;
  }
  case 'preflight': {
    bootstrap();
    const report = preflight();
    print(report);
    if (!report.ok) process.exitCode = 1;
    break;
  }
  default:
    console.log(`ISP Arena CLI

  status              show schema + row counts
  migrate             apply pending SQLite migrations
  backup [note]       create a full backup (JSON + SQLite)
  backups             list backups
  verify <id>         verify checksum and contents
  restore <id>        restore (takes a safety snapshot first)
  integrity           referential integrity check
  preflight           production readiness check (secrets, build, demo accounts, backups)
  deploy-check        verify a RUNNING instance over HTTP (health, auth, demo accounts,
                      governance surfaces); --url --email --password [--allow-demo]
`);
}
