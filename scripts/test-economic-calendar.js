/**
 * Unit checks for economic calendar normalize + XAUUSD bias engine.
 * Uses fixture JSON — no live upstream required.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  normalizeRow,
  buildXauBias,
  matchSignalType,
  parseNum,
} = require('../api/_lib/economicCalendar');

const fixturePath = path.join(
  __dirname,
  'fixtures',
  'ff-calendar-sample.json',
);
const rows = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

assert.ok(Array.isArray(rows) && rows.length > 0, 'fixture loaded');

// parseNum
assert.strictEqual(parseNum('0.2%'), 0.2);
assert.strictEqual(parseNum('-43.5K'), -43500);
assert.strictEqual(parseNum(''), null);
assert.strictEqual(parseNum(undefined), null);

// type matching
assert.strictEqual(matchSignalType('CPI y/y')?.id, 'cpi');
assert.strictEqual(matchSignalType('Non-Farm Employment Change')?.id, 'nfp');
assert.strictEqual(matchSignalType('PPI m/m')?.id, 'ppi');
assert.strictEqual(matchSignalType('Official Bank Rate')?.id, 'rate');
assert.strictEqual(matchSignalType('FOMC Statement')?.id, 'fomc');
assert.strictEqual(matchSignalType('Retail Sales m/m'), null);

// hotter CPI forecast → sell gold (USD)
{
  const bias = buildXauBias({
    typeId: 'cpi',
    title: 'CPI y/y',
    currency: 'USD',
    forecast: '3.2%',
    previous: '3.0%',
    actual: null,
  });
  assert.strictEqual(bias.direction, 'sell');
  assert.strictEqual(bias.label, 'PRE-EVENT BIAS');
}

// cooler CPI → buy
{
  const bias = buildXauBias({
    typeId: 'cpi',
    title: 'CPI y/y',
    currency: 'USD',
    forecast: '2.8%',
    previous: '3.0%',
    actual: null,
  });
  assert.strictEqual(bias.direction, 'buy');
}

// after actual (hotter) → UPDATED BIAS sell
{
  const bias = buildXauBias({
    typeId: 'cpi',
    title: 'CPI y/y',
    currency: 'USD',
    forecast: '3.0%',
    previous: '2.9%',
    actual: '3.4%',
  });
  assert.strictEqual(bias.direction, 'sell');
  assert.strictEqual(bias.label, 'UPDATED BIAS');
}

// never invent figures — blank forecast/previous still returns a bias without fake numbers
{
  const bias = buildXauBias({
    typeId: 'fomc',
    title: 'FOMC Statement',
    currency: 'USD',
    forecast: null,
    previous: null,
    actual: null,
  });
  assert.ok(bias);
  assert.ok(!/3\.\d%/.test(bias.reason));
}

const now = Date.parse('2026-12-16T12:00:00Z');
const normalized = rows.map((r) => normalizeRow(r, now));
assert.ok(normalized.every((e) => e.flag && e.timeSast.includes('SAST')));

const highWithSignal = normalized.filter(
  (e) => e.impact === 'High' && matchSignalType(e.title),
);
assert.ok(highWithSignal.length > 0, 'expected high signalable events');
assert.ok(
  highWithSignal.every((e) => e.signal && e.signal.brand === 'LUMOEDGE PRO SIGNAL'),
  'high signalable events get Lumoedge Pro cards',
);
assert.ok(
  highWithSignal.every((e) => !/apexea/i.test(JSON.stringify(e.signal))),
  'no ApexEA branding',
);

// statuses for future high
const future = normalized.find(
  (e) => e.startsAtMs > now && e.signal && e.impact === 'High',
);
if (future) {
  assert.strictEqual(future.status, 'PRE-EVENT SIGNAL');
}

const past = normalized.find((e) => e.startsAtMs < now && !e.actual);
if (past) {
  assert.strictEqual(past.status, 'RELEASED');
}

console.log(
  JSON.stringify(
    {
      ok: true,
      fixture: rows.length,
      normalized: normalized.length,
      highSignals: highWithSignal.length,
      sample: highWithSignal.slice(0, 3).map((e) => ({
        title: e.title,
        status: e.status,
        dir: e.signal?.direction,
        timeSast: e.timeSast,
      })),
    },
    null,
    2,
  ),
);
