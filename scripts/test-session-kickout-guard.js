/**
 * Offline checks: license poll / subscription list must not treat soft
 * failures as AccessGate kickouts. Consecutive definitive denies required.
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
  if (!code) return false;
  if (code === LICENSE_OTHER_DEVICE_CODE) return false;
  return LICENSE_SESSION_WIPE_CODES.has(String(code));
}

function isDefinitiveDenyCode(code) {
  const c = String(code || '');
  return (
    Boolean(c) &&
    (LICENSE_SESSION_WIPE_CODES.has(c) || c === LICENSE_OTHER_DEVICE_CODE)
  );
}

/**
 * Mirror AppState consecutive-deny gate: first strike arms, second matching
 * strike applies. Soft / unknown / access:true clears the arm.
 */
function consecutiveDenyDecision(prevPending, res) {
  if (res.access) return { apply: false, pending: null };
  const code = res.code ? String(res.code) : '';
  if (!isDefinitiveDenyCode(code)) return { apply: false, pending: null };
  if (prevPending !== code) return { apply: false, pending: code };
  return { apply: true, pending: null, code };
}

function pickExistingDeviceId(web, store) {
  const webOk = web && String(web).trim().length >= 8 ? String(web).trim() : null;
  const storeOk =
    store && String(store).trim().length >= 8 ? String(store).trim() : null;
  if (webOk && storeOk) return storeOk;
  return storeOk || webOk;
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
assert.strictEqual(
  clientKeepsAccess({
    _httpOk: false,
    ok: false,
    access: true,
    code: 'invalid_request',
  }),
  true,
);

// Definitive denials kick (access flag)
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
assert.strictEqual(shouldWipeAccessSession(''), false);
assert.strictEqual(shouldWipeAccessSession(undefined), false);

// Single definitive deny must NOT apply — needs confirmation.
{
  const first = consecutiveDenyDecision(null, {
    access: false,
    code: 'active_other_device',
  });
  assert.strictEqual(first.apply, false);
  assert.strictEqual(first.pending, 'active_other_device');
  const second = consecutiveDenyDecision(first.pending, {
    access: false,
    code: 'active_other_device',
  });
  assert.strictEqual(second.apply, true);
  assert.strictEqual(second.code, 'active_other_device');
}
{
  const first = consecutiveDenyDecision(null, {
    access: false,
    code: 'revoked',
  });
  assert.strictEqual(first.apply, false);
  // Soft success clears the arm so a lone revoke blip does not stick.
  const cleared = consecutiveDenyDecision(first.pending, { access: true });
  assert.strictEqual(cleared.apply, false);
  assert.strictEqual(cleared.pending, null);
  const again = consecutiveDenyDecision(cleared.pending, {
    access: false,
    code: 'revoked',
  });
  assert.strictEqual(again.apply, false);
}
{
  // Unknown / missing code never arms a kick.
  const soft = consecutiveDenyDecision(null, {
    access: false,
    code: 'config',
  });
  assert.strictEqual(soft.apply, false);
  assert.strictEqual(soft.pending, null);
  const empty = consecutiveDenyDecision(null, { access: false });
  assert.strictEqual(empty.apply, false);
  assert.strictEqual(empty.pending, null);
}

// Divergent web vs AsyncStorage device ids must not mint a third id.
assert.strictEqual(
  pickExistingDeviceId('dev_web_aaaaaaaa', 'dev_store_bbbbbbbb'),
  'dev_store_bbbbbbbb',
);
assert.strictEqual(
  pickExistingDeviceId('dev_web_aaaaaaaa', null),
  'dev_web_aaaaaaaa',
);
assert.strictEqual(pickExistingDeviceId(null, 'dev_store_bbbbbbbb'), 'dev_store_bbbbbbbb');
assert.strictEqual(pickExistingDeviceId(null, null), null);
assert.strictEqual(pickExistingDeviceId('short', 'also'), null);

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
