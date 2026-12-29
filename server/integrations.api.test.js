const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.NODE_ENV = 'test';
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'isp-integrations-'));
process.env.ISP_DB_FILE = path.join(tmpDir, 'db.json');
process.env.ISP_BACKUP_DIR = path.join(tmpDir, 'backups');

const { buildSeed } = require('./seed');
const { writeDB } = require('./db');
const { createApp } = require('./app');

writeDB(buildSeed());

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
  body: body === undefined ? undefined : JSON.stringify(body),
});

test('SMS/WhatsApp configuration is permission-gated', async () => {
  const support = await token('support@isparena.com', 'support123');
  assert.equal((await call('PUT', '/integrations/sms', support, { provider: 'twilio' })).status, 403);
  assert.equal((await call('PUT', '/integrations/whatsapp', support, { phoneId: '1' })).status, 403);
  assert.equal((await call('POST', '/integrations/sms/test', support, { to: '+92300' })).status, 403);
});

test('SMS configuration validates provider and sender, masks the token', async () => {
  const tok = await token('admin@isparena.com', 'admin123');
  assert.equal((await call('PUT', '/integrations/sms', tok, { provider: 'twilio' })).status, 400);
  assert.equal((await call('PUT', '/integrations/sms', tok, { provider: 'nexmo', senderId: '+1' })).status, 400);

  const saved = await call('PUT', '/integrations/sms', tok, {
    provider: 'twilio', accountSid: 'AC123', apiKey: 'super-secret-token', senderId: '+15550001111',
  });
  assert.equal(saved.status, 200);
  const body = await saved.json();
  assert.notEqual(body.apiKey, 'super-secret-token');
  assert.doesNotMatch(JSON.stringify(body), /super-secret-token/);

  const integrations = await (await call('GET', '/integrations', tok)).json();
  assert.equal(integrations.sms.configured, true);
  assert.equal(integrations.sms.senderId, '+15550001111');
  assert.doesNotMatch(JSON.stringify(integrations), /super-secret-token/);
});

test('WhatsApp configuration requires a phone id and masks the token', async () => {
  const tok = await token('admin@isparena.com', 'admin123');
  assert.equal((await call('PUT', '/integrations/whatsapp', tok, {})).status, 400);
  const saved = await call('PUT', '/integrations/whatsapp', tok, { phoneId: '123456', token: 'EAAG-secret' });
  assert.equal(saved.status, 200);
  assert.doesNotMatch(JSON.stringify(await saved.json()), /EAAG-secret/);

  const integrations = await (await call('GET', '/integrations', tok)).json();
  assert.equal(integrations.whatsapp.configured, true);
});

test('test sends fail honestly when credentials cannot reach the provider', async () => {
  const tok = await token('admin@isparena.com', 'admin123');
  const smsRes = await call('POST', '/integrations/sms/test', tok, { to: '+923001234567' });
  assert.equal(smsRes.status, 502);
  const smsBody = await smsRes.json();
  assert.equal(smsBody.ok, false);
  assert.ok(['connect', 'http', 'config'].includes(smsBody.stage));

  const waRes = await call('POST', '/integrations/whatsapp/test', tok, { to: '+923001234567' });
  assert.equal(waRes.status, 502);
  assert.equal((await waRes.json()).ok, false);
});

test('test endpoints validate the recipient before any network call', async () => {
  const tok = await token('admin@isparena.com', 'admin123');
  const smsRes = await call('POST', '/integrations/sms/test', tok, {});
  assert.equal(smsRes.status, 502);
  assert.equal((await smsRes.json()).stage, 'validation');
});
