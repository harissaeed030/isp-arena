const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const sms = require('./sms');

function mockServer(handler) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, headers: req.headers, body });
      handler(req, res, body);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, calls, port: server.address().port })));
}

const config = (port, extra = {}) => ({
  provider: 'twilio', accountSid: 'AC123', apiKey: 'token-abc', senderId: '+15550001111',
  baseUrl: `http://127.0.0.1:${port}`, ...extra,
});

test('reports unconfigured SMS honestly', () => {
  assert.equal(sms.isConfigured({}), false);
  assert.equal(sms.isConfigured({ provider: 'twilio', apiKey: 'x', senderId: 'y' }), false);
  assert.equal(sms.isConfigured({ provider: 'twilio', accountSid: 'a', apiKey: 'x', senderId: 'y' }), true);
});

test('refuses to send without a recipient or text', async () => {
  await assert.rejects(() => sms.send(config(1), { to: '', text: 'hi' }), (e) => e.stage === 'validation');
  await assert.rejects(() => sms.send(config(1), { to: '+1555', text: '' }), (e) => e.stage === 'validation');
});

test('sends a real form-encoded request with basic auth', async () => {
  const { server, calls, port } = await mockServer((req, res) => {
    res.writeHead(201, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ sid: 'SM123', status: 'queued' }));
  });
  try {
    const result = await sms.send(config(port), { to: '+923001234567', text: 'Invoice overdue' });
    assert.equal(result.ok, true);
    assert.equal(result.id, 'SM123');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, '/2010-04-01/Accounts/AC123/Messages.json');
    assert.match(calls[0].headers.authorization, /^Basic /);
    const decoded = Buffer.from(calls[0].headers.authorization.split(' ')[1], 'base64').toString();
    assert.equal(decoded, 'AC123:token-abc');
    const body = new URLSearchParams(calls[0].body);
    assert.equal(body.get('To'), '+923001234567');
    assert.equal(body.get('From'), '+15550001111');
    assert.equal(body.get('Body'), 'Invoice overdue');
  } finally {
    server.close();
  }
});

test('surfaces provider rejections with status and detail', async () => {
  const { server, port } = await mockServer((req, res) => {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 20003, message: 'Authentication Error - invalid username' }));
  });
  try {
    await assert.rejects(
      () => sms.send(config(port), { to: '+923001234567', text: 'x' }),
      (err) => {
        assert.equal(err.stage, 'http');
        assert.equal(err.status, 401);
        assert.match(err.message, /Authentication Error/);
        return true;
      },
    );
  } finally {
    server.close();
  }
});

test('treats a success response without an id as a failure', async () => {
  const { server, port } = await mockServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'queued' }));
  });
  try {
    await assert.rejects(
      () => sms.send(config(port), { to: '+923001234567', text: 'x' }),
      (err) => err.stage === 'response',
    );
  } finally {
    server.close();
  }
});

test('reports connection failures distinctly', async () => {
  await assert.rejects(
    () => sms.send(config(1), { to: '+923001234567', text: 'x' }),
    (err) => err.stage === 'connect',
  );
});
