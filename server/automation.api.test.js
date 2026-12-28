const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-automation-api-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');

const net = require('node:net');
const { buildSeed } = require('./seed');
const { writeDB } = require('./db');
const { createApp } = require('./app');

const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

const seed = buildSeed();
const target = seed.customers[0];
seed.customers = seed.customers.map((c) => ({ ...c, status: 'active' }));
seed.invoices = [{
  id: 'inv_auto_1', customerId: target.id, month: '2026-11', amount: 2199, paidAmount: 0,
  status: 'overdue', issueDate: daysAgo(40), dueDate: daysAgo(30), method: 'cash',
}];
seed.suspensionLog = [];
seed.settings.automation = { enabled: false, graceDays: 3, disableRadius: false, disableMikrotik: false, notifyCustomer: true };
writeDB(seed);

let server;
let base;

test.before(async () => {
  const app = createApp();
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

async function token(email, password) {
  const res = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(res.status, 200);
  return (await res.json()).token;
}

const call = (method, url, tok, body) => fetch(`${base}/api${url}`, {
  method,
  headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
  body: body ? JSON.stringify(body) : undefined,
});

test('automation endpoints require authentication', async () => {
  assert.equal((await call('GET', '/automation/status')).status, 401);
  assert.equal((await call('POST', '/automation/run', null, { dryRun: true })).status, 401);
  assert.equal((await call('GET', '/automation/history')).status, 401);
});

test('status exposes candidates and automation settings', async () => {
  const tok = await token('admin@isparena.com', 'admin123');
  const res = await call('GET', '/automation/status', tok);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.settings.enabled, false);
  assert.equal(body.candidates, 1);
  assert.equal(body.outstanding, 2199);
  assert.equal(body.smtpConfigured, false);
  assert.equal(body.lastRun, null);
});

test('support can view but not change automation settings', async () => {
  const tok = await token('support@isparena.com', 'support123');
  assert.equal((await call('GET', '/automation/status', tok)).status, 200);
  assert.equal((await call('PUT', '/automation/settings', tok, { enabled: true })).status, 403);
});

test('technician cannot run the suspension cycle', async () => {
  const tok = await token('tech@isparena.com', 'tech123');
  assert.equal((await call('POST', '/automation/run', tok, { dryRun: true })).status, 403);
});

test('admin can update and read back automation settings', async () => {
  const tok = await token('admin@isparena.com', 'admin123');
  const res = await call('PUT', '/automation/settings', tok, { enabled: true, graceDays: 0, disableRadius: false, notifyCustomer: true });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.enabled, true);
  assert.equal(body.graceDays, 0);
  assert.equal(body.notifyCustomer, true);

  const negative = await call('PUT', '/automation/settings', tok, { graceDays: -5 });
  assert.equal((await negative.json()).graceDays, 0);
});

test('dry run does not change customer state, real run suspends and logs it', async () => {
  const tok = await token('admin@isparena.com', 'admin123');
  const dry = await call('POST', '/automation/run', tok, { dryRun: true });
  assert.equal(dry.status, 200);
  const dryBody = await dry.json();
  assert.equal(dryBody.dryRun, true);
  assert.equal(dryBody.suspended.length, 1);
  assert.equal(dryBody.suspended[0].customerId, target.id);

  let customers = await (await call('GET', '/customers?limit=100', tok)).json();
  assert.equal(customers.items.find((c) => c.id === target.id).status, 'active');

  const real = await call('POST', '/automation/run', tok, {});
  assert.equal(real.status, 200);
  assert.equal((await real.json()).suspended.length, 1);

  customers = await (await call('GET', '/customers?limit=100', tok)).json();
  assert.equal(customers.items.find((c) => c.id === target.id).status, 'suspended');

  const history = await (await call('GET', '/automation/history?limit=10', tok)).json();
  assert.equal(history.length, 1);
  assert.equal(history[0].action, 'suspend');
  assert.equal(history[0].customerId, target.id);
  assert.equal(history[0].actor, 'admin@isparena.com');
});

test('SMTP endpoints report an honest unconfigured failure', async () => {
  const tok = await token('admin@isparena.com', 'admin123');
  const support = await token('support@isparena.com', 'support123');
  assert.equal((await call('POST', '/integrations/smtp/test', support)).status, 403);

  const res = await call('POST', '/integrations/smtp/test', tok);
  assert.equal(res.status, 502);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.stage, 'config');

  const send = await call('POST', '/integrations/smtp/send', tok, { to: 'x@example.com', subject: 's', text: 't' });
  assert.equal(send.status, 502);
  assert.equal((await send.json()).stage, 'config');
});

test('SMTP configuration validates required fields and masks the password', async () => {
  const tok = await token('admin@isparena.com', 'admin123');
  assert.equal((await call('PUT', '/integrations/smtp', tok, { host: 'smtp.example.com' })).status, 400);

  const res = await call('PUT', '/integrations/smtp', tok, {
    host: 'smtp.example.com', port: 587, user: 'billing@isparena.com', pass: 'super-secret', from: 'billing@isparena.com',
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.host, 'smtp.example.com');
  assert.notEqual(body.pass, 'super-secret');
  assert.doesNotMatch(JSON.stringify(body), /super-secret/);
});

function startSmtpSink() {
  const messages = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    let inData = false;
    let data = '';
    socket.write('220 sink ready\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let idx;
      while ((idx = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (inData) {
          if (line === '.') { inData = false; messages.push(data); data = ''; socket.write('250 queued\r\n'); }
          else data += `${line}\n`;
          continue;
        }
        const cmd = line.split(' ')[0].toUpperCase();
        if (cmd === 'EHLO' || cmd === 'HELO') socket.write('250-sink\r\n250 AUTH LOGIN PLAIN\r\n');
        else if (cmd === 'AUTH' || cmd === 'MAIL' || cmd === 'RCPT') socket.write('250 OK\r\n');
        else if (cmd === 'DATA') { inData = true; socket.write('354 send\r\n'); }
        else if (cmd === 'QUIT') { socket.write('221 bye\r\n'); socket.end(); }
        else socket.write('250 OK\r\n');
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, messages, port: server.address().port }));
  });
}

test('forgot-password sends a real reset email and withholds the token', async () => {
  const sink = await startSmtpSink();
  const admin = await token('admin@isparena.com', 'admin123');
  try {
    const cfg = await call('PUT', '/integrations/smtp', admin, {
      host: '127.0.0.1', port: sink.port, user: 'isp', pass: 'secret', from: 'billing@isparena.com', allowInsecureAuth: true,
    });
    assert.equal(cfg.status, 200);

    const res = await call('POST', '/auth/forgot-password', null, { email: 'admin@isparena.com' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.devToken, undefined, 'token must never be returned once email is delivered');
    assert.equal(body.email.delivered, true);
    assert.equal(sink.messages.length, 1);
    assert.match(sink.messages[0], /Reset your ISP Arena password/);
    assert.match(sink.messages[0], /reset-password\?token=[a-f0-9]{64}/);
  } finally {
    sink.server.close();
  }
});

test('forgot-password still hides whether an account exists', async () => {
  const res = await call('POST', '/auth/forgot-password', null, { email: 'nobody@example.com' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.devToken, undefined);
});

test('reminders attempt real delivery and report transport failures honestly', async () => {
  const tok = await token('admin@isparena.com', 'admin123');
  // point SMTP at a closed port so the transport failure path is exercised
  await call('PUT', '/integrations/smtp', tok, { host: '127.0.0.1', port: 1, from: 'billing@isparena.com' });
  const res = await call('POST', '/invoices/remind', tok, { ids: ['inv_auto_1'], channel: 'sms' });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.sent, 1);
  // SMTP was configured above against an unreachable host: one attempt, zero deliveries, real error captured
  assert.equal(body.email.attempted, 1);
  assert.equal(body.email.delivered, 0);
  assert.equal(body.email.failed.length, 1);
  assert.equal(body.email.failed[0].invoiceId, 'inv_auto_1');
  assert.ok(['connect', 'config', 'read'].includes(body.email.failed[0].stage));
});

test('paying the overdue invoice auto-reconnects the suspended customer', async () => {
  const tok = await token('admin@isparena.com', 'admin123');
  const pay = await call('PUT', '/invoices/inv_auto_1/pay', tok, { amount: 2199 });
  assert.equal(pay.status, 200);
  assert.equal((await pay.json()).autoReactivated, true);
  const customers = await (await call('GET', '/customers?limit=100', tok)).json();
  assert.equal(customers.items.find((c) => c.id === target.id).status, 'active');
});
