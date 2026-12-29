/**
 * WhatsApp Cloud API adapter (Meta Graph API).
 *
 * Sends real text messages through https://graph.facebook.com/<version>/<phoneId>/messages
 * and reports the exact failure stage. Unconfigured means no send.
 */
class WhatsAppError extends Error {
  constructor(message, { stage = 'unknown', status = null, code = null } = {}) {
    super(message);
    this.name = 'WhatsAppError';
    this.stage = stage;
    this.status = status;
    this.code = code;
  }
}

function configOf(cfg) {
  return {
    phoneId: cfg?.phoneId || null,
    token: cfg?.token || cfg?.accessToken || null,
    apiVersion: cfg?.apiVersion || 'v22.0',
    baseUrl: (cfg?.baseUrl || 'https://graph.facebook.com').replace(/\/$/, ''),
    timeout: Number(cfg?.timeout || 10_000),
  };
}

function isConfigured(cfg) {
  const c = configOf(cfg);
  return Boolean(c.phoneId && c.token);
}

async function send(cfg, { to, text }, { fetchImpl = globalThis.fetch } = {}) {
  const c = configOf(cfg);
  if (!c.phoneId || !c.token) throw new WhatsAppError('WhatsApp phoneId/token are not configured.', { stage: 'config' });
  if (!to) throw new WhatsAppError('Recipient phone number is required.', { stage: 'validation' });
  if (!text) throw new WhatsAppError('Message text is required.', { stage: 'validation' });

  const url = `${c.baseUrl}/${c.apiVersion}/${encodeURIComponent(c.phoneId)}/messages`;
  let res;
  try {
    res = await fetchImpl(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${c.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: text } }),
      signal: AbortSignal.timeout(c.timeout),
    });
  } catch (err) {
    throw new WhatsAppError(`Cannot reach WhatsApp Cloud API — ${err.message}`, { stage: 'connect' });
  }

  const raw = await res.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = { raw }; }

  if (!res.ok) {
    const detail = data?.error?.message || raw.slice(0, 200) || `HTTP ${res.status}`;
    throw new WhatsAppError(`WhatsApp rejected the message: ${detail}`, {
      stage: 'http', status: res.status, code: data?.error?.code || null,
    });
  }
  const id = data?.messages?.[0]?.id;
  if (!id) throw new WhatsAppError('WhatsApp returned success without a message id.', { stage: 'response', status: res.status });
  return { ok: true, id, to, provider: 'whatsapp' };
}

module.exports = { send, isConfigured, configOf, WhatsAppError };
