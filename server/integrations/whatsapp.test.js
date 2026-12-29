const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const whatsapp = require('./whatsapp');

function mockServer(handler) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ url: req.url, headers: req.headers, json: body ? JSON.parse(body) : null });
      handler(req, res);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, calls, port: server.address().port })));
}

const config = (port, extra = {}) => ({
  phoneId: '1234567890', token: 'EAAG-token', baseUrl: `http://127.0.0.1:${port}`, ...extra,
});

test('unconfigured WhatsApp is detected, not faked', () => {
  assert.equal(whatsapp.isConfigured({}), false);
  assert.equal(whatsapp.isConfigured({ phoneId: '1' }), false);
  assert.equal(whatsapp.isConfigured({ phoneId: '1', token: 't' }), true);
  return assert.rejects(() => whatsapp.send({}, { to: '+92300', text: 'x' }), (e) => e.stage === 'config');
});

test('posts the Cloud API payload with a bearer token', async () => {
  const { server, calls, port } = await mockServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ messaging_product: 'whatsapp', messages: [{ id: 'wamid.XYZ' }] }));
  });
  try {
    const result = await whatsapp.send(config(port), { to: '+923001234567', text: 'Payment received' });
    assert.equal(result.ok, true);
    assert.equal(result.id, 'wamid.XYZ');
    assert.equal(calls[0].url, '/v22.0/1234567890/messages');
    assert.equal(calls[0].headers.authorization, 'Bearer EAAG-token');
    assert.deepEqual(calls[0].json, {
      messaging_product: 'whatsapp', to: '+923001234567', type: 'text', text: { body: 'Payment received' },
    });
  } finally {
    server.close();
  }
});

test('surfaces Graph API errors with code and stage', async () => {
  const { server, port } = await mockServer((req, res) => {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Invalid parameter', code: 100 } }));
  });
  try {
    await assert.rejects(
      () => whatsapp.send(config(port), { to: '+92300', text: 'x' }),
      (err) => {
        assert.equal(err.stage, 'http');
        assert.equal(err.status, 400);
        assert.equal(err.code, 100);
        assert.match(err.message, /Invalid parameter/);
        return true;
      },
    );
  } finally {
    server.close();
  }
});

test('success without a message id is a failure', async () => {
  const { server, port } = await mockServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ messages: [] }));
  });
  try {
    await assert.rejects(() => whatsapp.send(config(port), { to: '+92300', text: 'x' }), (e) => e.stage === 'response');
  } finally {
    server.close();
  }
});
