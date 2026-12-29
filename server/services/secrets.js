/**
 * At-rest encryption for ISP credentials that must be replayed later (PPPoE
 * secrets). AES-256-GCM with a key derived from PPPOE_SECRET (or JWT_SECRET as a
 * fallback). Ciphertext format: v1:<iv>:<tag>:<data>, all base64url.
 */
const crypto = require('crypto');

function keyMaterial() {
  const source = process.env.PPPOE_SECRET || process.env.JWT_SECRET || 'isp-arena-development-only-secret';
  return crypto.createHash('sha256').update(`pppoe:${source}`).digest();
}

function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyMaterial(), iv);
  const data = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), data.toString('base64url')].join(':');
}

function decryptSecret(payload) {
  if (typeof payload !== 'string' || !payload.startsWith('v1:')) throw new Error('Unsupported secret format.');
  const [, iv, tag, data] = payload.split(':');
  const decipher = crypto.createDecipheriv('aes-256-gcm', keyMaterial(), Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}

function maskSecret(value) {
  if (!value) return null;
  const raw = String(value);
  return raw.length <= 4 ? '****' : `****${raw.slice(-4)}`;
}

module.exports = { encryptSecret, decryptSecret, maskSecret };
