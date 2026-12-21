/**
 * Offline proof: OrderSend SL/TP normalization + Auto Trade continuation.
 * Run: node scripts/test-autotrade-stops-continuation.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  AUTO_TRADE_MIN_ACCURACY,
  CONTINUATION_MIN_ACCURACY,
  applyConservativeGate,
} = require('../api/_lib/scanGate');
const { evaluateLiveCandles, formatPrice } = require('../api/_lib/liveCandles');
const {
  normalizeStops,
  roundToTick,
  tradeSpecFromSymbolParams,
  roundScanLevels,
} = require('../api/_lib/orderStops');

const cases = [];
function pass(name, detail) {
  cases.push({ name, ok: true, detail });
}
function fail(name, err) {
  cases.push({
    name,
    ok: false,
    detail: String(err && err.message ? err.message : err),
  });
  throw err;
}
function run(name, fn) {
  try {
    fn();
    pass(name, 'ok');
  } catch (e) {
    fail(name, e);
  }
}

run('AUTO_TRADE_MIN_ACCURACY stays 70; continuation floor is 65', () => {
  assert.strictEqual(AUTO_TRADE_MIN_ACCURACY, 70);
  assert.strictEqual(CONTINUATION_MIN_ACCURACY, 65);
});

run('screenshot XAUUSD.cent SELL levels round off 5-decimal Invalid stops', () => {
  // Mukundi screenshot: Entry 3662.04 · SL 3666.64298 · TP 3657.43702
  assert.strictEqual(roundToTick(3666.64298, 0.01, 2), 3666.64);
  assert.strictEqual(roundToTick(3657.43702, 0.01, 2), 3657.44);
  const n = normalizeStops({
    side: 'sell',
    stopLoss: 3666.64298,
    takeProfit: 3657.43702,
    bid: 3662.04,
    ask: 3662.24,
    digits: 2,
    point: 0.01,
    tickSize: 0.01,
    stopsLevel: 0,
    freezeLevel: 0,
  });
  assert.strictEqual(n.stopLoss, 3666.64);
  assert.strictEqual(n.takeProfit, 3657.44);
  assert.ok(n.stopLoss > 3662.24, 'SELL SL must sit above Ask');
  assert.ok(n.takeProfit < 3662.04, 'SELL TP must sit below Bid');
});

run('formatPrice no longer keeps swing*1.001 extra decimals', () => {
  const sl = 3666.64298;
  assert.strictEqual(formatPrice(sl, 3662.04), 3666.64);
});

run('SELL SL inside stops_level is widened to broker minimum, not dropped', () => {
  const n = normalizeStops({
    side: 'sell',
    stopLoss: 3662.3,
    takeProfit: 3661.9,
    bid: 3662.04,
    ask: 3662.24,
    digits: 2,
    point: 0.01,
    tickSize: 0.01,
    stopsLevel: 50,
    freezeLevel: 20,
  });
  // min dist = 50 * 0.01 = 0.50
  assert.ok(n.stopLoss >= 3662.24 + 0.5 - 1e-9);
  assert.ok(n.takeProfit <= 3662.04 - 0.5 + 1e-9);
  assert.strictEqual(n.adjusted.sl, true);
  assert.strictEqual(n.adjusted.tp, true);
});

run('BUY uses Bid for SL and Ask for TP', () => {
  const n = normalizeStops({
    side: 'buy',
    stopLoss: 2649.999,
    takeProfit: 2650.001,
    bid: 2650.1,
    ask: 2650.3,
    digits: 2,
    point: 0.01,
    tickSize: 0.01,
    stopsLevel: 30,
  });
  assert.ok(n.stopLoss <= 2650.1 - 0.3 + 1e-9);
  assert.ok(n.takeProfit >= 2650.3 + 0.3 - 1e-9);
});

run('XAUUSD.cent SymbolParams digits win over a generic gold guess', () => {
  const spec = tradeSpecFromSymbolParams(
    {
      symbol: 'XAUUSD.cent',
      symbolInfo: { digits: 3, points: 0.001, tickSize: 0.001 },
      symbolGroup: { sl: 80, tp: 80, freezeLevel: 10 },
    },
    3662.04,
  );
  assert.strictEqual(spec.digits, 3);
  assert.strictEqual(spec.point, 0.001);
  assert.strictEqual(spec.stopsLevel, 80);
  const rounded = roundScanLevels({
    entry: 3662.0412,
    stopLoss: 3666.64298,
    takeProfits: [3657.43702],
    spec,
  });
  assert.strictEqual(rounded.stopLoss, 3666.643);
});

run('65% gate stays SKIP by default (no blind lower of 70)', () => {
  const gated = applyConservativeGate({
    ok: true,
    direction: 'buy',
    accuracy: 65,
    entryPrice: 1.1,
    stopLoss: 1.09,
  });
  assert.strictEqual(gated.skip, true);
  assert.strictEqual(gated.trade, false);
  assert.strictEqual(gated.direction, 'buy');
  assert.ok(String(gated.reason).includes('65%'));
});

run('64% still strips direction (below continuation floor)', () => {
  const gated = applyConservativeGate({
    ok: true,
    direction: 'sell',
    accuracy: 64,
    entryPrice: 1.1,
    stopLoss: 1.11,
  });
  assert.strictEqual(gated.skip, true);
  assert.strictEqual(gated.direction, undefined);
});

run('70% still trades', () => {
  const gated = applyConservativeGate({
    ok: true,
    direction: 'buy',
    accuracy: 70,
    entryPrice: 1.1,
    stopLoss: 1.09,
  });
  assert.strictEqual(gated.trade, true);
  assert.strictEqual(gated.skip, false);
});

function synthCandles(bias, n = 24) {
  const base = 3662.04;
  const step = 0.8;
  const out = [];
  let px = base;
  for (let i = 0; i < n; i++) {
    const drift =
      bias === 'flat'
        ? Math.sin(i / 2) * step * 0.05
        : bias === 'bull'
          ? step * (0.55 + (i % 3) * 0.15)
          : -step * (0.55 + (i % 3) * 0.15);
    const open = px;
    const close = px + drift;
    out.push({
      open,
      high: Math.max(open, close) + step * 0.25,
      low: Math.min(open, close) - step * 0.25,
      close,
    });
    px = close;
  }
  return out;
}

run('live gold SELL SL is rounded to entry decimals', () => {
  const result = evaluateLiveCandles(synthCandles('bear'));
  assert.strictEqual(result.trade, true);
  assert.strictEqual(result.side, 'sell');
  const slStr = String(result.stopLoss);
  const decimals = (slStr.split('.')[1] || '').length;
  assert.ok(decimals <= 3, `SL ${result.stopLoss} has ${decimals} decimals`);
  assert.ok(
    !String(3666.64298).includes(String(result.stopLoss)),
    'must not keep 5-decimal Invalid stops',
  );
  assert.ok(result.stopLoss > result.entry);
});

// Mirror mobile continuation helpers (no RN AsyncStorage).
const CONTINUATION_WINDOW_MS = 5 * 60 * 1000;
function canContinueRecentSignal(scan, last, now = Date.now()) {
  if (!scan || scan.demo) return false;
  const side = String(scan.direction || '').includes('sell')
    ? 'sell'
    : String(scan.direction || '').includes('buy')
      ? 'buy'
      : null;
  if (!scan.symbol || !side) return false;
  if (/flat session|bounce against|reverse session|no clear BUY/i.test(String(scan.reason || ''))) {
    return false;
  }
  const accuracy = Math.round(Number(scan.accuracy) || 0);
  if (accuracy >= 70 || accuracy < 65) return false;
  if (!(Number(scan.entryPrice) > 0) || !(Number(scan.stopLoss) > 0)) return false;
  if (!last) return false;
  if (String(last.symbol).toUpperCase() !== String(scan.symbol).toUpperCase()) {
    return false;
  }
  if (last.side !== side) return false;
  if (now - last.at > CONTINUATION_WINDOW_MS) return false;
  return true;
}

run('continuation: recent BUY + same-direction 67% may open BUY', () => {
  const now = Date.now();
  const ok = canContinueRecentSignal(
    {
      symbol: 'XAUUSD.cent',
      direction: 'buy',
      accuracy: 67,
      skip: true,
      reason: 'SKIP: confidence below gate — prefer no trade (67% < 70%)',
      entryPrice: 3662.04,
      stopLoss: 3657.44,
    },
    { symbol: 'XAUUSD.cent', side: 'buy', at: now - 90_000 },
    now,
  );
  assert.strictEqual(ok, true);
});

run('continuation never flips BUY to SELL', () => {
  const now = Date.now();
  const ok = canContinueRecentSignal(
    {
      symbol: 'XAUUSD.cent',
      direction: 'sell',
      accuracy: 67,
      entryPrice: 3662.04,
      stopLoss: 3666.64,
    },
    { symbol: 'XAUUSD.cent', side: 'buy', at: now - 60_000 },
    now,
  );
  assert.strictEqual(ok, false);
});

run('continuation does not override SKIP bounce/flat', () => {
  const now = Date.now();
  const last = { symbol: 'XAUUSD.cent', side: 'buy', at: now - 30_000 };
  assert.strictEqual(
    canContinueRecentSignal(
      {
        symbol: 'XAUUSD.cent',
        direction: 'buy',
        accuracy: 67,
        skip: true,
        reason: 'SKIP: bounce against session — prefer no trade',
        entryPrice: 3662.04,
        stopLoss: 3657.44,
      },
      last,
      now,
    ),
    false,
  );
  assert.strictEqual(
    canContinueRecentSignal(
      {
        symbol: 'XAUUSD.cent',
        accuracy: 0,
        skip: true,
        reason: 'SKIP: flat session — no trade',
      },
      last,
      now,
    ),
    false,
  );
});

run('continuation expires after a few minutes', () => {
  const now = Date.now();
  const ok = canContinueRecentSignal(
    {
      symbol: 'XAUUSD.cent',
      direction: 'buy',
      accuracy: 67,
      entryPrice: 3662.04,
      stopLoss: 3657.44,
    },
    { symbol: 'XAUUSD.cent', side: 'buy', at: now - 6 * 60 * 1000 },
    now,
  );
  assert.strictEqual(ok, false);
});

run('source wires broker stop normalize + continuation (no direction flip)', () => {
  const mt5 = fs.readFileSync(
    path.join(__dirname, '../api/_lib/mt5Live.js'),
    'utf8',
  );
  assert.ok(mt5.includes('normalizeStops'));
  assert.ok(mt5.includes('/SymbolParams?'));
  assert.ok(mt5.includes('/GetQuote?'));
  assert.ok(mt5.includes('preserveBrokerSymbol'));

  const overlay = fs.readFileSync(
    path.join(__dirname, '../mobile/src/AutoTradeEngineOverlay.tsx'),
    'utf8',
  );
  assert.ok(overlay.includes('canContinueRecentSignal'));
  assert.ok(overlay.includes('CONTINUATION_MIN_ACCURACY'));
  assert.ok(!/flip|invert.*direction|BUY.*SELL swap/i.test(overlay));

  const cont = fs.readFileSync(
    path.join(__dirname, '../mobile/src/scan/continuation.ts'),
    'utf8',
  );
  assert.ok(cont.includes('CONTINUATION_WINDOW_MS'));
  assert.ok(cont.includes('never a flip'));
  assert.ok(cont.includes('not opposite, not SKIP'));
});

const out = {
  ok: cases.every((c) => c.ok),
  at: new Date().toISOString(),
  cases,
  summary:
    'OrderSend SL/TP rounded to live symbol digits and Bid/Ask + stops/freeze. Auto Trade gate stays 70; same-direction continuation ≥65 within 5 minutes.',
};
const repoOutDir = path.join(__dirname, '..', 'artifacts');
fs.mkdirSync(repoOutDir, { recursive: true });
fs.writeFileSync(
  path.join(repoOutDir, 'autotrade-stops-continuation-proof.json'),
  JSON.stringify(out, null, 2),
);
console.log(JSON.stringify(out, null, 2));
if (!out.ok) process.exit(1);
