/**
 * Offline proof: local live-candle scan replaces dead lumoedge.com vision.
 * Run: node scripts/test-live-scan-engine.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  VISION_ROOT,
  LEGACY_VISION_HOST,
  visionRoots,
  SKIP_REASON,
  applyConservativeGate,
  AUTO_TRADE_MIN_ACCURACY,
} = require('../api/_lib/scanGate');
const {
  evaluateLiveCandles,
  sessionBiasFromCandles,
} = require('../api/_lib/liveCandles');
const { strategyToSignal, normalizeTfLabel } = require('../api/_lib/liveScan');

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

run('visionRoots skips dead lumoedge.com by default', () => {
  const prevV = process.env.VISION_API_URL;
  const prevL = process.env.LUMOEDGE_VISION_URL;
  const prevA = process.env.VISION_ALLOW_LEGACY;
  delete process.env.VISION_API_URL;
  delete process.env.LUMOEDGE_VISION_URL;
  delete process.env.VISION_ALLOW_LEGACY;
  assert.deepStrictEqual(visionRoots(), []);
  assert.strictEqual(VISION_ROOT === LEGACY_VISION_HOST, false);
  process.env.VISION_API_URL = 'https://lumoedge.com';
  assert.deepStrictEqual(visionRoots(), []);
  process.env.VISION_ALLOW_LEGACY = '1';
  assert.ok(visionRoots().includes('https://lumoedge.com'));
  process.env.VISION_API_URL = 'https://vision.example.test';
  delete process.env.VISION_ALLOW_LEGACY;
  assert.deepStrictEqual(visionRoots(), ['https://vision.example.test']);
  if (prevV == null) delete process.env.VISION_API_URL;
  else process.env.VISION_API_URL = prevV;
  if (prevL == null) delete process.env.LUMOEDGE_VISION_URL;
  else process.env.LUMOEDGE_VISION_URL = prevL;
  if (prevA == null) delete process.env.VISION_ALLOW_LEGACY;
  else process.env.VISION_ALLOW_LEGACY = prevA;
});

function synthCandles(bias, n = 24) {
  const base = 1.08;
  const step = 0.00035;
  const out = [];
  let px = base;
  for (let i = 0; i < n; i++) {
    const drift =
      bias === 'flat'
        ? Math.sin(i / 2) * step * 0.4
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

run('bull session evaluates to tradeable buy ≥70%', () => {
  const candles = synthCandles('bull');
  assert.strictEqual(sessionBiasFromCandles(candles), 'bull');
  const result = evaluateLiveCandles(candles);
  assert.strictEqual(result.trade, true);
  assert.strictEqual(result.skip, false);
  assert.strictEqual(result.side, 'buy');
  assert.ok(result.accuracy >= AUTO_TRADE_MIN_ACCURACY);
  assert.ok(result.entry > 0 && result.stopLoss > 0);
  assert.ok(result.stopLoss < result.entry);
});

run('flat session → SKIP (not unavailable)', () => {
  const flat = [];
  let px = 1.08;
  for (let i = 0; i < 24; i++) {
    const drift = Math.sin(i) * 0.00002;
    const open = px;
    const close = px + drift;
    flat.push({
      open,
      high: Math.max(open, close) + 0.001,
      low: Math.min(open, close) - 0.001,
      close,
    });
    px = close;
  }
  const result = evaluateLiveCandles(flat);
  assert.strictEqual(result.skip, true);
  assert.strictEqual(result.trade, false);
  assert.strictEqual(result.reason, SKIP_REASON.FLAT_SESSION);
});

run('strategyToSignal gates a live buy through applyConservativeGate', () => {
  const result = evaluateLiveCandles(synthCandles('bull'));
  const signal = strategyToSignal('EURUSD', 'M15', result);
  assert.strictEqual(signal.skip, false);
  assert.strictEqual(signal.trade, true);
  assert.strictEqual(signal.direction, 'buy');
  assert.strictEqual(signal.symbol, 'EURUSD');
  assert.strictEqual(signal.timeframe, 'M15');
  assert.strictEqual(signal.source, 'mt5-live-candles');
});

run('normalizeTfLabel maps M15', () => {
  assert.strictEqual(normalizeTfLabel('m15'), 'M15');
  assert.strictEqual(normalizeTfLabel('—'), null);
});

run('WEAK_MOVE reason present in scanGate', () => {
  assert.ok(String(SKIP_REASON.WEAK_MOVE).startsWith('SKIP:'));
});

run('70% gate still allows trade after local engine', () => {
  const gated = applyConservativeGate({
    ok: true,
    direction: 'sell',
    accuracy: 70,
    entryPrice: 1.1,
    stopLoss: 1.11,
    source: 'mt5-live-candles',
  });
  assert.strictEqual(gated.trade, true);
  assert.strictEqual(gated.skip, false);
});

// Source files must not hard-require dead vision as the only path.
run('scan/auto.js uses liveScan engine', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '../api/scan/auto.js'),
    'utf8',
  );
  assert.ok(src.includes('scanSymbolOnTimeframes'));
  assert.ok(src.includes('liveScan'));
  assert.ok(!/fetch\(`\$\{VISION_ROOT\}\/api\/scan\/auto`/.test(src));
});

run('scan/index.js uses live candles + optional vision', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '../api/scan/index.js'),
    'utf8',
  );
  assert.ok(src.includes('scanSymbolOnTimeframes'));
  assert.ok(src.includes('parseEdgesOcr'));
});

run('scan/status.js reports mt5-live-candles', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '../api/scan/status.js'),
    'utf8',
  );
  assert.ok(src.includes('scanStatusLocal'));
  assert.ok(src.includes('mt5-live-candles'));
});

run('mt5Live exports fetchPriceHistoryEx + droplet default', () => {
  const mt5 = require('../api/_lib/mt5Live');
  assert.strictEqual(typeof mt5.fetchPriceHistoryEx, 'function');
  assert.strictEqual(mt5.DEFAULT_MT5_ROOT, 'http://167.99.144.190');
  // Without env, root must be the live droplet — not dead lumoedge.com.
  const prevB = process.env.BROKER_API_URL;
  const prevL = process.env.LUMOEDGE_MT5_URL;
  delete process.env.BROKER_API_URL;
  delete process.env.LUMOEDGE_MT5_URL;
  assert.strictEqual(mt5.mt5Root(), 'http://167.99.144.190');
  if (prevB == null) delete process.env.BROKER_API_URL;
  else process.env.BROKER_API_URL = prevB;
  if (prevL == null) delete process.env.LUMOEDGE_MT5_URL;
  else process.env.LUMOEDGE_MT5_URL = prevL;
});

run('client Chart Scanner posts OCR symbol', () => {
  const scanner = fs.readFileSync(
    path.join(__dirname, '../mobile/src/ChartScannerScreen.tsx'),
    'utf8',
  );
  assert.ok(scanner.includes('symbol: ocrSym'));
  assert.ok(scanner.includes('stampEdgesOcr'));
  assert.ok(scanner.includes("setRadarStatus('NO SIGNAL')"));
  assert.ok(scanner.includes("title: 'No trade'"));
  // Skip path must never paint SIGNAL DETECTED (false Signal ready bug).
  assert.ok(
    /norm\.skip && !norm\.direction[\s\S]*?setRadarStatus\('NO SIGNAL'\)/.test(
      scanner,
    ),
  );
  const api = fs.readFileSync(
    path.join(__dirname, '../mobile/src/scan/api.ts'),
    'utf8',
  );
  assert.ok(api.includes('extra?.symbol'));
  assert.ok(api.includes('isScanReadinessFailure'));
});

run('Chart Scanner readiness failures are ok:false (not Skip 0% success)', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '../api/scan/index.js'),
    'utf8',
  );
  assert.ok(src.includes("ok: false"));
  assert.ok(src.includes('MT5_REQUIRED'));
  assert.ok(src.includes('Could not read symbol from the chart'));
  // Must not advertise missing-MT5 as a successful ok:true skip anymore.
  assert.ok(!/if \(!id\) \{[\s\S]*?ok:\s*true[\s\S]*?MT5_REQUIRED/.test(src));
});

run('PriceHistoryEx sorts candles oldest→newest when Time present', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '../api/_lib/mt5Live.js'),
    'utf8',
  );
  assert.ok(src.includes('candleTimeMs'));
  assert.ok(src.includes('candles.sort'));
});

run('apiRoot no longer hardcodes dead vision host', () => {
  const src = fs.readFileSync(
    path.join(__dirname, '../mobile/src/apiRoot.ts'),
    'utf8',
  );
  assert.ok(!/export const LUMOEDGE_VISION_HOST = 'https:\/\/lumoedge\.com'/.test(src));
});

const out = {
  ok: cases.every((c) => c.ok),
  at: new Date().toISOString(),
  cases,
  summary:
    'Local MT5 candle scan engine replaces 404 lumoedge.com vision; gate ≥70%.',
};

const repoOutDir = path.join(__dirname, '..', 'artifacts');
fs.mkdirSync(repoOutDir, { recursive: true });
const repoOut = path.join(repoOutDir, 'live-scan-engine-proof.json');
fs.writeFileSync(repoOut, JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
console.log(`\nWrote ${repoOut}`);
if (!out.ok) process.exit(1);
