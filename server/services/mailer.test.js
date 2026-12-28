const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const mailer = require('./mailer');

function startSink({ rejectAuth = false, advertiseStartTls = false } = {}) {
  const received = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    let inData = false;
    let data = '';
    socket.write('220 sink ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let idx;
      while ((idx = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            received.push(data);
            data = '';
            socket.write('250 queued\r\n');
          } else {
            data += `${line}\n`;
          }
          continue;
        }
        const cmd = line.split(' ')[0].toUpperCase();
        if (cmd === 'EHLO' || cmd === 'HELO') {
          socket.write(advertiseStartTls
            ? '250-sink\r\n250-STARTTLS\r\n250 AUTH PLAIN LOGIN\r\n'
            : '250-sink\r\n250-AUTH PLAIN LOGIN\r\n250 OK\r\n');
        } else if (cmd === 'STARTTLS') {
          // pretends to accept the upgrade, then speaks garbage so the handshake fails
          socket.write('220 ready to start TLS\r\n');
          setTimeout(() => socket.write('not a tls handshake\r\n'), 10);
        }
        else if (cmd === 'AUTH' && rejectAuth) socket.write('535 5.7.8 auth failed\r\n');
        else if (cmd === 'AUTH') socket.write('235 2.7.0 accepted\r\n');
        else if (cmd === 'MAIL' || cmd === 'RCPT') socket.write('250 OK\r\n');
        else if (cmd === 'DATA') { inData = true; socket.write('354 go ahead\r\n'); }
        else if (cmd === 'QUIT') { socket.write('221 bye\r\n'); socket.end(); }
        else socket.write('250 OK\r\n');
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, received, port: server.address().port }));
  });
}

// allowInsecureAuth is only for this test sink, which speaks plaintext SMTP
const baseConfig = (port, extra = {}) => ({
  host: '127.0.0.1', port, secure: false, user: 'isp', pass: 'secret',
  from: 'billing@isparena.com', allowInsecureAuth: true, ...extra,
});

test('buildMessage emits RFC headers, MIME parts and dot-stuffs the body', () => {
  const raw = mailer.buildMessage({
    from: 'ISP Arena <billing@isparena.com>',
    to: 'ahmed@example.com',
    subject: 'Invoice reminder — cus_0001',
    text: 'Line one\n.hidden dot line\nlast',
    html: '<p>Line one</p>',
    replyTo: 'support@isparena.com',
  });
  assert.match(raw, /^From: ISP Arena <billing@isparena\.com>\r\n/);
  assert.match(raw, /\r\nTo: ahmed@example\.com\r\n/);
  // Non-ASCII subject must be RFC 2047 encoded, not sent raw
  assert.match(raw, /\r\nSubject: =\?UTF-8\?B\?/);
  assert.match(raw, /\r\nReply-To: support@isparena\.com\r\n/);
  assert.match(raw, /Content-Type: multipart\/alternative; boundary="/);
  // Text part dot-stuffed so SMTP cannot terminate DATA early
  assert.match(raw, /\r\n\.\.hidden dot line/);
  assert.match(raw, /\r\n--[-\w]+--\r\n$/);
});

test('buildMessage sends plain text when no HTML is supplied', () => {
  const raw = mailer.buildMessage({ from: 'a@b.c', to: 'd@e.f', subject: 'plain', text: 'hello' });
  assert.match(raw, /Content-Type: text\/plain; charset=utf-8/);
  assert.doesNotMatch(raw, /multipart/);
});

test('dotStuff normalises newlines and escapes leading dots only', () => {
  assert.equal(mailer.dotStuff('.start\nmiddle\n.\nend'), '..start\r\nmiddle\r\n..\r\nend');
  assert.equal(mailer.dotStuff('trailing dot.'), 'trailing dot.');
});

test('send delivers a message through a live SMTP conversation', async () => {
  const { server, received, port } = await startSink();
  try {
    const result = await mailer.send(baseConfig(port), {
      to: 'fatima@example.com',
      subject: 'Payment received',
      text: 'Thank you. Balance cleared.',
    });
    assert.equal(result.ok, true);
    assert.equal(result.to, 'fatima@example.com');
    assert.equal(result.encrypted, false);
    assert.ok(result.latencyMs >= 0);
    assert.equal(received.length, 1);
    assert.match(received[0], /Subject: Payment received/);
    assert.match(received[0], /Balance cleared/);
  } finally {
    server.close();
  }
});

test('send surfaces an auth failure with an honest stage', async () => {
  const { server, port } = await startSink({ rejectAuth: true });
  try {
    await assert.rejects(
      () => mailer.send(baseConfig(port), { to: 'x@example.com', subject: 's', text: 't' }),
      (err) => {
        assert.equal(err.name, 'SmtpError');
        assert.equal(err.stage, 'auth');
        return true;
      },
    );
  } finally {
    server.close();
  }
});

test('send refuses to pretend when SMTP is unconfigured', async () => {
  await assert.rejects(
    () => mailer.send({ host: null }, { to: 'x@example.com', subject: 's', text: 't' }),
    (err) => {
      assert.equal(err.stage, 'config');
      assert.match(err.message, /not configured/i);
      return true;
    },
  );
  await assert.rejects(
    () => mailer.send({ host: '127.0.0.1', port: 1, from: null }, { to: 'x@example.com', subject: 's', text: 't' }),
    (err) => err.stage === 'config',
  );
});

test('send refuses plaintext credentials when the server offers no STARTTLS', async () => {
  const { server, port } = await startSink();
  try {
    await assert.rejects(
      () => mailer.send({ ...baseConfig(port), allowInsecureAuth: false }, { to: 'x@example.com', subject: 's', text: 't' }),
      (err) => {
        assert.equal(err.stage, 'tls');
        assert.match(err.message, /STARTTLS/);
        return true;
      },
    );
  } finally {
    server.close();
  }
});

test('a broken STARTTLS upgrade fails at the starttls stage', async () => {
  const { server, port } = await startSink({ advertiseStartTls: true });
  try {
    await assert.rejects(
      () => mailer.send(baseConfig(port), { to: 'x@example.com', subject: 's', text: 't' }),
      (err) => err.stage === 'starttls',
    );
  } finally {
    server.close();
  }
});

test('verify fails honestly when STARTTLS cannot be completed', async () => {
  const { server, port } = await startSink({ advertiseStartTls: true });
  try {
    const result = await mailer.verify(baseConfig(port));
    assert.equal(result.ok, false);
    assert.equal(result.stage, 'starttls');
  } finally {
    server.close();
  }
});

test('verify reports an unreachable server as a connection failure', async () => {
  const result = await mailer.verify({ host: '127.0.0.1', port: 1, secure: false });
  assert.equal(result.ok, false);
  assert.equal(result.stage, 'connect');
});

test('verify succeeds against a live server and reports auth state', async () => {
  const { server, port } = await startSink();
  try {
    const result = await mailer.verify(baseConfig(port));
    assert.equal(result.ok, true);
    assert.match(result.greeting, /^220/);
    assert.equal(result.auth, true);
    assert.equal(result.encrypted, false);
  } finally {
    server.close();
  }
});

test('send validates before opening a socket', async () => {
  await assert.rejects(
    () => mailer.send(baseConfig(25), { to: '', subject: 's', text: 't' }),
    (err) => err.stage === 'validation',
  );
  await assert.rejects(
    () => mailer.send({ host: '127.0.0.1', port: 25 }, { to: 'a@b.c', subject: 's', text: 't' }),
    (err) => err.stage === 'config',
  );
});
