#!/usr/bin/env node
'use strict';
/**
 * CLI runner for the offline AI-agent evaluation harness.
 *
 * Default mode: boots the real Express app against a throwaway seeded database,
 * runs the labelled cases and exits non-zero on any failed check.
 *
 * Remote mode: `EVAL_BASE_URL=https://host EVAL_TOKEN=<token> npm run eval:agents`
 * targets an already-running instance (read-mostly: it creates one customer,
 * one invoice, one OLT and one ONU fixture, and several AI runs).
 *
 * No external model is called and no metric is invented: the score is simply
 * passed checks / total checks over live API responses.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const verbose = process.argv.includes('--verbose') || process.argv.includes('-v');

function printReport(report, label) {
  console.log(`\nai-agent-eval — ${label}`);
  for (const row of report.results) {
    if (!row.ok || verbose) {
      const mark = row.ok ? 'ok  ' : 'FAIL';
      console.log(`  ${mark} ${row.case} :: ${row.check}${row.detail ? ` — ${row.detail}` : ''}`);
    }
  }
  const pct = (report.score * 100).toFixed(1);
  console.log(`\n  checks ${report.total} · passed ${report.passed} · failed ${report.failed} · score ${pct}%\n`);
}

async function login(base, email, password) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
  });
  if (res.status !== 200) throw new Error(`login failed for ${email}: ${res.status}`);
  return (await res.json()).token;
}

async function main() {
  const { runAgentEval, createFixtures } = require('./agent-eval');
  let server = null;
  let tmpDir = null;
  let base = process.env.EVAL_BASE_URL;
  let label;

  if (base) {
    label = `remote ${base}`;
  } else {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-eval-'));
    process.env.NODE_ENV = 'test';
    process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
    process.env.ISP_DATA_DIR = tmpDir;
    process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');
    const { buildSeed } = require('../seed');
    const { writeDB } = require('../db');
    const { createApp } = require('../app');
    writeDB(buildSeed());
    const app = createApp();
    await new Promise((resolve) => { server = app.listen(0, '0.0.0.0', resolve); });
    base = `http://127.0.0.1:${server.address().port}`;
    label = 'in-process seeded database';
  }

  try {
    const token = process.env.EVAL_TOKEN || await login(base, process.env.EVAL_EMAIL || 'admin@isparena.com', process.env.EVAL_PASSWORD || 'admin123');
    let supportToken = null;
    try { supportToken = await login(base, 'support@isparena.com', 'support123'); } catch { supportToken = null; }

    await createFixtures(base, token);
    const report = await runAgentEval({ base, token, supportToken });
    printReport(report, label);
    if (report.failed > 0) process.exitCode = 1;
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`ai-agent-eval failed to run: ${err.message}`);
  process.exitCode = 1;
});
