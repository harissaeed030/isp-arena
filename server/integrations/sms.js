/**
 * SMS delivery adapter (Twilio-compatible REST API).
 *
 * Real HTTP only: no credentials means no send, and every failure is surfaced
 * with the stage that broke (config / connect / http). Nothing is simulated.
 */
class SmsError extends Error {
  constructor(message, { stage = 'unknown', status = null, code = null } = {}) {
    super(message);
    this.name = 'SmsError';
    this.stage = stage;
    this.status = status;
    this.code = code;
  }
}

const PROVIDERS = ['twilio'];

function configOf(cfg) {
  return {
    provider: String(cfg?.provider || '').toLowerCase(),
    accountSid: cfg?.accountSid || cfg?.sid || null,
    apiKey: cfg?.apiKey || cfg?.token || null,
    senderId: cfg?.senderId || cfg?.from || null,
    baseUrl: (cfg?.baseUrl || 'https://api.twilio.com').replace(/\/$/, ''),
    timeout: Number(cfg?.timeout || 10_000),
  };
}

function isConfigured(cfg) {
  const c = configOf(cfg);
  if (!c.provider || !PROVIDERS.includes(c.provider)) return false;
  if (c.provider === 'twilio') return Boolean(c.accountSid && c.apiKey && c.senderId);
  return false;
}

function validate(cfg, { to, text }) {
  const c = configOf(cfg);
  if (!c.provider) throw new SmsError('SMS provider is not configured.', { stage: 'config' });
  if (!PROVIDERS.includes(c.provider)) throw new SmsError(`Unsupported SMS provider "${c.provider}".`, { stage: 'config' });
  if (!c.accountSid || !c.apiKey || !c.senderId) {
    throw new SmsError('SMS is missing accountSid, apiKey or senderId.', { stage: 'config' });
  }
  if (!to) throw new SmsError('Recipient phone number is required.', { stage: 'validation' });
  if (!text) throw new SmsError('Message text is required.', { stage: 'validation' });
  return c;
}

async function send(cfg, { to, text }, { fetchImpl = globalThis.fetch } = {}) {
  const c = validate(cfg, { to, text });
  // Twilio Messages API: form-encoded body + HTTP Basic auth.
  const url = `${c.baseUrl}/2010-04-01/Accounts/${encodeURIComponent(c.accountSid)}/Messages.json`;
  const body = new URLSearchParams({ To: to, From: c.senderId, Body: text });
  const auth = Buffer.from(`${c.accountSid}:${c.apiKey}`).toString('base64');

  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(c.timeout),
    });
  } catch (err) {
    throw new SmsError(`Cannot reach the SMS provider — ${err.message}`, { stage: 'connect' });
  }

  const raw = await res.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = { raw }; }

  if (!res.ok) {
    const detail = data?.message || data?.error || raw.slice(0, 200) || `HTTP ${res.status}`;
    throw new SmsError(`SMS provider rejected the message: ${detail}`, { stage: 'http', status: res.status, code: data?.code || null });
  }
  if (!data?.sid) {
    throw new SmsError('SMS provider returned success without a message id.', { stage: 'response', status: res.status });
  }
  return { ok: true, id: data.sid, to, status: data.status || 'queued', provider: c.provider };
}

module.exports = { send, isConfigured, configOf, SmsError, PROVIDERS };
