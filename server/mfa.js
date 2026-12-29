/**
 * RFC 6238 TOTP + backup codes, implemented on Node crypto (no dependencies).
 * SHA-1 / 6 digits / 30 s step / ±1 step drift, which every authenticator app supports.
 */
const crypto = require('crypto');

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buffer, padding = false) {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += ALPHABET[(value << (5 - bits)) & 31];
  if (padding) while (output.length % 8 !== 0) output += '=';
  return output;
}

function base32Decode(input) {
  const clean = String(input).toUpperCase().replace(/=+$/g, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const char of clean) {
    const idx = ALPHABET.indexOf(char);
    if (idx === -1) throw new Error('Invalid base32 secret.');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function hotp(secret, counter, digits = 6) {
  const key = base32Decode(secret);
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac('sha1', key).update(message).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff);
  return String(binary % (10 ** digits)).padStart(digits, '0');
}

function totp(secret, now = Date.now(), { step = 30, digits = 6 } = {}) {
  return hotp(secret, Math.floor(now / 1000 / step), digits);
}

function constantTimeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function normalizeCode(code) { return String(code ?? '').replace(/\D/g, ''); }

function verifyTotp(secret, code, { now = Date.now(), window = 1, step = 30 } = {}) {
  const candidate = normalizeCode(code);
  if (candidate.length !== 6) return false;
  for (let drift = -window; drift <= window; drift += 1) {
    if (constantTimeEqual(candidate, totp(secret, now + drift * step * 1000))) return true;
  }
  return false;
}

function generateSecret(bytes = 20) { return base32Encode(crypto.randomBytes(bytes)); }

function otpauthUrl({ issuer = 'ISP Arena', account, secret, digits = 6, period = 30 }) {
  const label = encodeURIComponent(`${issuer}:${account || 'account'}`);
  const params = new URLSearchParams({ secret, issuer, algorithm: 'SHA1', digits: String(digits), period: String(period) });
  return `otpauth://totp/${label}?${params.toString()}`;
}

function generateBackupCodes(count = 10) {
  const codes = [];
  while (codes.length < count) {
    const raw = base32Encode(crypto.randomBytes(5)).slice(0, 8);
    const code = `${raw.slice(0, 4)}-${raw.slice(4)}`;
    if (!codes.includes(code)) codes.push(code);
  }
  return codes;
}

function hashBackupCode(code) {
  const normalized = String(code).toUpperCase().replace(/[^A-Z0-9]/g, '');
  return crypto.createHash('sha256').update(`mfa-backup:${normalized}`).digest('hex');
}

module.exports = {
  base32Encode, base32Decode, hotp, totp, verifyTotp, generateSecret,
  otpauthUrl, generateBackupCodes, hashBackupCode,
};
