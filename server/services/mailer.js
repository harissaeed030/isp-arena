/**
 * Minimal, dependency-free SMTP client.
 *
 * Implements the real protocol (EHLO → STARTTLS → AUTH LOGIN → MAIL → RCPT → DATA → QUIT)
 * and reports genuine errors with the failing stage. When SMTP is not configured it fails
 * closed instead of pretending a message was sent.
 *
 * Delivery safety:
 *  - port 465 (`secure: true`) uses implicit TLS;
 *  - port 587 upgrades with STARTTLS when the server advertises it;
 *  - credentials are never sent in plaintext unless `allowInsecureAuth` is explicitly set;
 *  - certificates are verified unless `allowSelfSigned` is explicitly set.
 */
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');

class SmtpError extends Error {
  constructor(message, { stage = 'unknown', code = null } = {}) {
    super(message);
    this.name = 'SmtpError';
    this.stage = stage;
    this.code = code;
  }
}

/**
 * Buffered line reader for an SMTP conversation. One reader per socket; survives the
 * STARTTLS upgrade by being re-created against the TLS socket.
 */
function createReader(socket) {
  let buffer = '';
  let pending = null;
  let closed = null;

  const settle = (ok, value) => {
    if (!pending) return;
    const { resolve, reject, timer } = pending;
    pending = null;
    clearTimeout(timer);
    ok ? resolve(value) : reject(value);
  };

  const onData = (chunk) => {
    buffer += chunk.toString('utf8');
    const lines = buffer.split('\r\n');
    buffer = lines.pop();
    const last = lines[lines.length - 1] || '';
    if (/^\d{3} /.test(last)) settle(true, { code: Number(last.slice(0, 3)), text: lines.join('\r\n').trim() });
  };
  const onError = (err) => { closed = closed || new SmtpError(err.message, { stage: 'read' }); settle(false, closed); };
  const onClose = () => { closed = closed || new SmtpError('SMTP connection closed unexpectedly.', { stage: 'read' }); settle(false, closed); };
  socket.on('data', onData);
  socket.on('error', onError);
  socket.on('close', onClose);

  return {
    read(timeout = 10_000, stage = 'read') {
      if (closed) return Promise.reject(closed);
      // complete response already buffered?
      const buffered = buffer.split('\r\n');
      const bufferedLast = buffered[buffered.length - 1] || '';
      if (/^\d{3} /.test(bufferedLast) && buffered.length > 1) {
        buffer = '';
        return Promise.resolve({ code: Number(bufferedLast.slice(0, 3)), text: buffered.join('\r\n').trim() });
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => settle(false, new SmtpError(`SMTP timeout waiting for response (${stage}).`, { stage: 'read' })), timeout);
        pending = { resolve, reject, timer };
      });
    },
    detach() {
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
      closed = closed || new SmtpError('SMTP reader detached.', { stage: 'read' });
      settle(false, closed);
    },
  };
}

async function command(socket, reader, line, timeout, stage) {
  socket.write(`${line}\r\n`);
  const res = await reader.read(timeout, stage);
  if (res.code >= 400) throw new SmtpError(`SMTP ${res.code} at ${stage}: ${res.text}`, { stage, code: res.code });
  return res;
}

function encodeHeader(value) {
  const str = String(value ?? '');
  // RFC 2047 for non-ASCII subjects
  // eslint-disable-next-line no-control-regex
  if (/^[\x20-\x7e]*$/.test(str)) return str;
  return `=?UTF-8?B?${Buffer.from(str, 'utf8').toString('base64')}?=`;
}

/** Dot-stuffing per RFC 5321 §4.5.2. */
function dotStuff(body) {
  return body.replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..');
}

function buildMessage({ from, to, subject, text, html, replyTo }) {
  const boundary = `isparena_${crypto.randomBytes(8).toString('hex')}`;
  const headers = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomUUID()}@isp-arena>`,
    replyTo ? `Reply-To: ${replyTo}` : null,
    'MIME-Version: 1.0',
  ].filter(Boolean);

  if (html) {
    headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    const body = [
      '',
      `--${boundary}`,
      'Content-Type: text/plain; charset=utf-8',
      '',
      text || '',
      `--${boundary}`,
      'Content-Type: text/html; charset=utf-8',
      '',
      html,
      `--${boundary}--`,
      '',
    ].join('\r\n');
    return `${headers.join('\r\n')}\r\n${dotStuff(body)}`;
  }
  headers.push('Content-Type: text/plain; charset=utf-8');
  return `${headers.join('\r\n')}\r\n\r\n${dotStuff(text || '')}`;
}

function connect(config, timeout) {
  return new Promise((resolve, reject) => {
    const opts = { host: config.host, port: Number(config.port || 587) };
    const rejectUnauthorized = config.allowSelfSigned ? false : true;
    const socket = config.secure
      ? tls.connect({ ...opts, rejectUnauthorized, servername: config.host })
      : net.connect(opts);
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off('error', onError);
      fn(value);
    };
    const onError = (err) => {
      socket.destroy();
      finish(reject, new SmtpError(`Cannot reach SMTP ${config.host}:${opts.port} — ${err.message}`, { stage: 'connect' }));
    };
    const timer = setTimeout(() => {
      socket.destroy();
      finish(reject, new SmtpError(`SMTP connect timeout to ${config.host}:${opts.port}`, { stage: 'connect' }));
    }, timeout);

    socket.once('error', onError);
    socket.once(config.secure ? 'secureConnect' : 'connect', () => finish(resolve, socket));
  });
}

function upgradeToTls(socket, reader, config, timeout) {
  return new Promise((resolve, reject) => {
    reader.detach();
    const tlsSocket = tls.connect({
      socket,
      servername: config.host,
      rejectUnauthorized: config.allowSelfSigned ? false : true,
    });
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      tlsSocket.off('error', onError);
      fn(value);
    };
    const onError = (err) => {
      tlsSocket.destroy();
      finish(reject, new SmtpError(`STARTTLS handshake failed — ${err.message}`, { stage: 'starttls' }));
    };
    const timer = setTimeout(() => {
      tlsSocket.destroy();
      finish(reject, new SmtpError('STARTTLS handshake timed out.', { stage: 'starttls' }));
    }, timeout);
    tlsSocket.once('error', onError);
    tlsSocket.once('secureConnect', () => finish(resolve, tlsSocket));
  });
}

async function send(config, { to, subject, text, html, replyTo }) {
  if (!config?.host) throw new SmtpError('SMTP is not configured. Set host/port/from in Integrations.', { stage: 'config' });
  if (!to || !subject) throw new SmtpError('to and subject are required.', { stage: 'validation' });
  const from = config.from || config.user;
  if (!from) throw new SmtpError('SMTP "from" address is not configured.', { stage: 'config' });

  const timeout = Number(config.timeout || 10000);
  const started = Date.now();
  let socket;
  let reader;

  try {
    socket = await connect(config, timeout);
    reader = createReader(socket);

    let res = await reader.read(timeout, 'greeting');
    if (res.code !== 220) throw new SmtpError(`Unexpected greeting: ${res.text}`, { stage: 'greeting', code: res.code });

    res = await command(socket, reader, 'EHLO isp-arena.local', timeout, 'ehlo');
    let supportsAuth = /AUTH/i.test(res.text);
    const offersStartTls = /STARTTLS/i.test(res.text);

    if (!config.secure && offersStartTls) {
      await command(socket, reader, 'STARTTLS', timeout, 'starttls');
      socket = await upgradeToTls(socket, reader, config, timeout);
      reader = createReader(socket);
      res = await command(socket, reader, 'EHLO isp-arena.local', timeout, 'ehlo');
      supportsAuth = /AUTH/i.test(res.text);
    }

    if (config.user && config.pass) {
      if (!config.secure && !offersStartTls && !config.allowInsecureAuth) {
        throw new SmtpError(
          'Server does not offer STARTTLS; refusing to send credentials in plaintext. Use port 465 or set allowInsecureAuth only on a trusted network.',
          { stage: 'tls' },
        );
      }
      if (!supportsAuth) throw new SmtpError('Server does not advertise AUTH but credentials were supplied.', { stage: 'ehlo' });
      await command(socket, reader, 'AUTH LOGIN', timeout, 'auth');
      await command(socket, reader, Buffer.from(config.user).toString('base64'), timeout, 'auth-user');
      await command(socket, reader, Buffer.from(config.pass).toString('base64'), timeout, 'auth-pass');
    }

    await command(socket, reader, `MAIL FROM:<${from}>`, timeout, 'mail-from');
    await command(socket, reader, `RCPT TO:<${to}>`, timeout, 'rcpt-to');
    await command(socket, reader, 'DATA', timeout, 'data');
    socket.write(`${buildMessage({ from, to, subject, text, html, replyTo })}\r\n.\r\n`);
    const done = await reader.read(timeout, 'data');
    if (done.code !== 250) throw new SmtpError(`Message rejected: ${done.text}`, { stage: 'data', code: done.code });

    socket.write('QUIT\r\n');
    socket.end();
    reader.detach();
    return { ok: true, to, subject, encrypted: Boolean(config.secure || offersStartTls), latencyMs: Date.now() - started };
  } catch (err) {
    if (socket) socket.destroy();
    if (err instanceof SmtpError) throw err;
    throw new SmtpError(err.message, { stage: 'unknown' });
  }
}

/** Verify configuration with a real connection; returns an honest result. */
async function verify(config, timeout = 5000) {
  if (!config?.host) return { ok: false, stage: 'config', error: 'SMTP is not configured.' };
  let socket;
  let reader;
  try {
    socket = await connect(config, timeout);
    reader = createReader(socket);
    const greet = await reader.read(timeout, 'greeting');
    if (greet.code !== 220) return { ok: false, stage: 'greeting', error: `Unexpected greeting: ${greet.text}` };
    let ehlo = await command(socket, reader, 'EHLO isp-arena.local', timeout, 'ehlo');
    let starttls = /STARTTLS/i.test(ehlo.text);
    if (!config.secure && starttls) {
      await command(socket, reader, 'STARTTLS', timeout, 'starttls');
      socket = await upgradeToTls(socket, reader, config, timeout);
      reader = createReader(socket);
      ehlo = await command(socket, reader, 'EHLO isp-arena.local', timeout, 'ehlo');
    }
    socket.write('QUIT\r\n');
    socket.end();
    reader.detach();
    return {
      ok: true,
      greeting: greet.text.split('\r\n')[0],
      auth: /AUTH/i.test(ehlo.text),
      starttls,
      encrypted: Boolean(config.secure || starttls),
    };
  } catch (err) {
    if (socket) socket.destroy();
    return { ok: false, stage: err.stage || 'connect', error: err.message };
  }
}

module.exports = { send, verify, buildMessage, dotStuff, SmtpError };
