/** RFC 6238 test vectors (SHA-1) and backup-code hygiene. */
const test = require('node:test');
const assert = require('node:assert');
const mfa = require('./mfa');

const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // "12345678901234567890" in base32

test('TOTP matches the RFC 6238 SHA-1 vectors', () => {
  const vectors = [
    [59, '287082'],
    [1_111_111_109, '081804'],
    [1_111_111_111, '050471'],
    [1_234_567_890, '005924'],
    [2_000_000_000, '279037'],
  ];
  for (const [seconds, expected] of vectors) {
    assert.equal(mfa.totp(SECRET, seconds * 1000), expected, `T=${seconds}`);
  }
});

test('verification tolerates one step of clock drift but not two', () => {
  const now = 1_700_000_000_000;
  const previous = mfa.totp(SECRET, now - 30_000);
  const future = mfa.totp(SECRET, now + 30_000);
  const tooOld = mfa.totp(SECRET, now - 90_000);
  assert.equal(mfa.verifyTotp(SECRET, previous, { now }), true);
  assert.equal(mfa.verifyTotp(SECRET, future, { now }), true);
  assert.equal(mfa.verifyTotp(SECRET, tooOld, { now }), false);
  assert.equal(mfa.verifyTotp(SECRET, '000000', { now }), false);
  assert.equal(mfa.verifyTotp(SECRET, 'abc', { now }), false);
});

test('secrets round-trip through base32 and are long enough', () => {
  const secret = mfa.generateSecret();
  assert.ok(secret.length >= 32);
  assert.equal(mfa.base32Decode(mfa.base32Encode(Buffer.from('hello'))).toString(), 'hello');
  assert.equal(mfa.totp(secret).length, 6);
});

test('backup codes are unique, formatted and hash deterministically', () => {
  const codes = mfa.generateBackupCodes(10);
  assert.equal(new Set(codes).size, 10);
  for (const code of codes) assert.match(code, /^[A-Z2-7]{4}-[A-Z2-7]{4}$/);
  assert.equal(mfa.hashBackupCode(codes[0]), mfa.hashBackupCode(codes[0].toLowerCase()));
  assert.notEqual(mfa.hashBackupCode(codes[0]), mfa.hashBackupCode(codes[1]));
});

test('the otpauth URL carries issuer, account and algorithm', () => {
  const url = mfa.otpauthUrl({ account: 'admin@isparena.com', secret: SECRET });
  assert.ok(url.startsWith('otpauth://totp/'));
  assert.ok(url.includes('secret='));
  assert.ok(url.includes('algorithm=SHA1'));
  assert.ok(url.includes('admin%40isparena.com'));
});
