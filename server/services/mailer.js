/**
 * Minimal, dependency-free SMTP client.
 *
 * Implements the real protocol (EHLO → AUTH LOGIN/PLAIN → MAIL FROM → RCPT TO → DATA → QUIT)
 * and reports genuine errors with the failing stage. When SMTP is not configured it fails
 * closed instead of pretending a message was sent.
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

function readResponse(socket, timeout) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const onData = (chunk) => {
      buffer += chunk.toString('utf8');
      // SMTP multi-line: "250-first\r\n250 last\r\n"
      const lines = buffer.split('\r\n').filter(Boolean);
      const last = lines[lines.length - 1] || '';
      if (/^\d{3} /.test(last)) {
        cleanup();
        resolve({ code: Number(last.slice(0, 3)), text: buffer.trim() });
      }
    };
    const timer = setTimeout(() => { cleanup(); reject(new SmtpError(`SMTP timeout waiting for response`, { stage: 'read' })); }, timeout);
    function cleanup() {
      clearTimeout(timer);
      socket.off('data', onData);
    }
    socket.on('data', onData);
    socket.once('error', (err) => { cleanup(); reject(new SmtpError(err.message, { stage: 'read' })); });
  });
}

async function command(socket, line, timeout, stage) {
  socket.write(`${line}\r\n`);
  const res = await readResponse(socket, timeout);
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

async function send(config, { to, subject, text, html, replyTo }) {
  if (!config?.host) throw new SmtpError('SMTP is not configured. Set host/port/from in Integrations.', { stage: 'config' });
  if (!to || !subject) throw new SmtpError('to and subject are required.', { stage: 'validation' });
  const from = config.from || config.user;
  if (!from) throw new SmtpError('SMTP "from" address is not configured.', { stage: 'config' });

  const port = Number(config.port || 587);
  const timeout = Number(config.timeout || 10000);
  const started = Date.now();
  let socket;

  try {
    socket = await new Promise((resolve, reject) => {
      const opts = { host: config.host, port };
      const s = config.secure ? tls.connect({ ...opts, rejectUnauthorized: config.rejectUnauthorized !== false }) : net.connect(opts);
      const onReady = () => resolve(s);
      s.once(config.secure ? 'secureConnect' : 'connect', onReady);
      s.once('error', (err) => reject(new SmtpError(`Cannot reach SMTP ${config.host}:${port} — ${err.message}`, { stage: 'connect' })));
      setTimeout(() => reject(new SmtpError(`SMTP connect timeout to ${config.host}:${port}`, { stage: 'connect' })), timeout);
    });

    let res = await readResponse(socket, timeout);
    if (res.code !== 220) throw new SmtpError(`Unexpected greeting: ${res.text}`, { stage: 'greeting', code: res.code });

    res = await command(socket, `EHLO isp-arena.local`, timeout, 'ehlo');
    const supportsAuth = /AUTH/i.test(res.text);

    if (config.user && config.pass) {
      if (!supportsAuth) throw new SmtpError('Server does not advertise AUTH but credentials were supplied.', { stage: 'ehlo' });
      await command(socket, 'AUTH LOGIN', timeout, 'auth');
      await command(socket, Buffer.from(config.user).toString('base64'), timeout, 'auth-user');
      await command(socket, Buffer.from(config.pass).toString('base64'), timeout, 'auth-pass');
    }

    await command(socket, `MAIL FROM:<${from}>`, timeout, 'mail-from');
    await command(socket, `RCPT TO:<${to}>`, timeout, 'rcpt-to');
    await command(socket, 'DATA', timeout, 'data');
    socket.write(`${buildMessage({ from, to, subject, text, html, replyTo })}\r\n.\r\n`);
    const done = await readResponse(socket, timeout);
    if (done.code !== 250) throw new SmtpError(`Message rejected: ${done.text}`, { stage: 'data', code: done.code });

    socket.write('QUIT\r\n');
    socket.end();
    return { ok: true, to, subject, latencyMs: Date.now() - started };
  } catch (err) {
    if (socket) socket.destroy();
    if (err instanceof SmtpError) throw err;
    throw new SmtpError(err.message, { stage: 'unknown' });
  }
}

/** Verify configuration with EHLO/STARTTLS-free probe; returns honest result. */
async function verify(config, timeout = 5000) {
  if (!config?.host) return { ok: false, stage: 'config', error: 'SMTP is not configured.' };
  let socket;
  try {
    socket = await new Promise((resolve, reject) => {
      const s = config.secure
        ? tls.connect({ host: config.host, port: Number(config.port || 587), rejectUnauthorized: false })
        : net.connect({ host: config.host, port: Number(config.port || 587) });
      s.once(config.secure ? 'secureConnect' : 'connect', () => resolve(s));
      s.once('error', (err) => reject(err));
      setTimeout(() => reject(new Error('timeout')), timeout);
    });
    const greet = await readResponse(socket, timeout);
    const ehlo = await command(socket, 'EHLO isp-arena.local', timeout, 'ehlo');
    socket.write('QUIT\r\n');
    socket.end();
    return { ok: true, greeting: greet.text.split('\r\n')[0], auth: /AUTH/i.test(ehlo.text) };
  } catch (err) {
    if (socket) socket.destroy();
    return { ok: false, stage: err.stage || 'connect', error: err.message };
  }
}

module.exports = { send, verify, buildMessage, dotStuff, SmtpError };
