/**
 * Offline checks: license poll / subscription list must not treat soft
 * failures as AccessGate kickouts.
 * Run: node scripts/test-session-kickout-guard.js
 */
const assert = require('assert');

// Mirror the client deny-code set (JS-friendly; TS source is source of truth).
const LICENSE_ACCESS_DENY_CODES = new Set([
  'revoked',
  'email_mismatch',
  'active_other_device',
  'not_found',
]);

const LICENSE_SESSION_WIPE_CODES = new Set([
  'revoked',
  'email_mismatch',
  'not_found',
]);

const LICENSE_OTHER_DEVICE_CODE = 'active_other_device';

function clientKeepsAccess(payload) {
  const code = payload.code ? String(payload.code) : undefined;
  const serverAccess = payload.access;
  const accessFlag =
    typeof serverAccess === 'boolean' ? serverAccess : Boolean(payload.ok);
  const resOk = payload._httpOk !== false;
  if (!resOk || !accessFlag) {
    const definitiveDeny = Boolean(code) && LICENSE_ACCESS_DENY_CODES.has(code);
    return !definitiveDeny;
  }
  return true;
}

/** After a definitive deny, should Access (register gate) be wiped? */
function shouldWipeAccessSession(code) {
  if (code === LICENSE_OTHER_DEVICE_CODE) return false;
  return LICENSE_SESSION_WIPE_CODES.has(String(code || ''));
}

// Soft failures keep access
assert.strictEqual(
  clientKeepsAccess({
    _httpOk: false,
    error: 'gone',
    message: 'Lumo is shut down.',
  }),
  true,
);
assert.strictEqual(
  clientKeepsAccess({
    _httpOk: false,
    ok: false,
    access: false,
    code: 'config',
    configured: false,
  }),
  true,
);
assert.strictEqual(
  clientKeepsAccess({
    _httpOk: false,
    ok: false,
    access: true,
    code: 'lookup_unavailable',
  }),
  true,
);
assert.strictEqual(
  clientKeepsAccess({
    _httpOk: false,
    ok: false,
    access: false,
    code: 'list_unavailable',
  }),
  true,
);

// Definitive denials kick
assert.strictEqual(
  clientKeepsAccess({
    _httpOk: false,
    ok: false,
    access: false,
    code: 'revoked',
  }),
  false,
);
assert.strictEqual(
  clientKeepsAccess({
    _httpOk: false,
    ok: false,
    access: false,
    code: 'active_other_device',
  }),
  false,
);
assert.strictEqual(
  clientKeepsAccess({
    _httpOk: false,
    ok: false,
    access: false,
    code: 'email_mismatch',
  }),
  false,
);
assert.strictEqual(
  clientKeepsAccess({
    _httpOk: false,
    ok: false,
    access: false,
    code: 'not_found',
  }),
  false,
);

// Other-device drops EA but must NOT wipe AccessGate / subscription.
assert.strictEqual(shouldWipeAccessSession('active_other_device'), false);
assert.strictEqual(shouldWipeAccessSession('revoked'), true);
assert.strictEqual(shouldWipeAccessSession('email_mismatch'), true);
assert.strictEqual(shouldWipeAccessSession('not_found'), true);
assert.strictEqual(shouldWipeAccessSession('config'), false);

// Server helper: revoked vs transport miss
const {
  isLiveKey,
  validateKeyOnDevice,
} = require('../api/_lib/licenseExclusivity');

assert.strictEqual(isLiveKey({ status: 'revoked', license_status: 'revoked' }), false);

// validateKeyOnDevice without network still rejects malformed input without
// pretending the key was revoked via a soft code.
(async () => {
  const bad = await validateKeyOnDevice({
    rawKey: 'nope',
    clientEmail: '',
    deviceId: '',
  });
  assert.strictEqual(bad.code, 'invalid_request');
  assert.strictEqual(bad.access, false);

  console.log('OK session kickout guard checks');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
