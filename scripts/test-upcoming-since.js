/**
 * Smoke: upcomingSinceIsoDefault is UTC midnight today.
 * Run: node scripts/test-upcoming-since.js
 */
function upcomingSinceIsoDefault(now = new Date()) {
  const d = new Date(now);
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

const fixed = new Date('2026-12-03T16:50:00.000Z');
const got = upcomingSinceIsoDefault(fixed);
const want = '2026-12-03T00:00:00.000Z';
if (got !== want) {
  console.error('FAIL', got, 'want', want);
  process.exit(1);
}

// Event at midnight today must pass the upcoming filter (old now-1h failed).
const eventMs = Date.parse('2026-12-03T00:00:00+00:00');
const oldSinceMs = fixed.getTime() - 60 * 60 * 1000;
const newSinceMs = Date.parse(upcomingSinceIsoDefault(fixed));
const includedOld = eventMs >= oldSinceMs;
const includedNew = eventMs >= newSinceMs;
if (includedOld) {
  console.error('FAIL expected old window to exclude midnight event');
  process.exit(1);
}
if (!includedNew) {
  console.error('FAIL expected new window to include midnight event', {
    eventMs,
    newSinceMs,
  });
  process.exit(1);
}

console.log('OK upcoming since', got);
console.log('upcoming since filter ok');
