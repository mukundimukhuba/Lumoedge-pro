/**
 * Offline proof: Auto Trade max trades = 15 + Android scan image MIME heal.
 * Run: node scripts/test-autotrade-limit-android-scan.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  buildConservativeScanBody,
  normalizeScanImageDataUrl,
} = require('../api/_lib/scanGate');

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

const strategySrc = fs.readFileSync(
  path.join(__dirname, '../mobile/src/scan/strategy.ts'),
  'utf8',
);
const appStateSrc = fs.readFileSync(
  path.join(__dirname, '../mobile/src/AppState.tsx'),
  'utf8',
);
const scannerSrc = fs.readFileSync(
  path.join(__dirname, '../mobile/src/ChartScannerScreen.tsx'),
  'utf8',
);
const chartImageSrc = fs.readFileSync(
  path.join(__dirname, '../mobile/src/scan/chartImage.ts'),
  'utf8',
);

run('MAX_AUTO_TRADES is 15 in strategy.ts', () => {
  assert.ok(/export const MAX_AUTO_TRADES = 15/.test(strategySrc));
  assert.ok(!/export const MAX_AUTO_TRADES = 3\b/.test(strategySrc));
});

run('Quotes normalizeQuoteSetup uses MAX_AUTO_TRADES', () => {
  assert.ok(appStateSrc.includes('MAX_AUTO_TRADES'));
  assert.ok(appStateSrc.includes('Math.min(MAX_AUTO_TRADES'));
});

run('Chart Scanner clamps trades with MAX_AUTO_TRADES', () => {
  assert.ok(scannerSrc.includes('MAX_AUTO_TRADES'));
  assert.ok(scannerSrc.includes('parsePositive(executeTradesRaw, 1, MAX_AUTO_TRADES)'));
  assert.ok(scannerSrc.includes('parsePositive(tradesRaw, quote?.trades ?? 1, MAX_AUTO_TRADES)'));
});

run('chartImage helper present for Android ingest', () => {
  assert.ok(chartImageSrc.includes('normalizeChartScanImage'));
  assert.ok(chartImageSrc.includes('sniffImageMimeFromBase64'));
  assert.ok(chartImageSrc.includes('imageOrientation'));
  assert.ok(scannerSrc.includes('normalizeChartScanImage'));
  assert.ok(scannerSrc.includes('assetToChartDataUrl'));
});

run('normalizeScanImageDataUrl heals image/jpg', () => {
  const healed = normalizeScanImageDataUrl(
    'data:image/jpg;base64,AAA',
  );
  assert.strictEqual(healed, 'data:image/jpeg;base64,AAA');
});

run('normalizeScanImageDataUrl heals image/x-png', () => {
  const healed = normalizeScanImageDataUrl(
    'data:image/x-png;base64,BBB',
  );
  assert.strictEqual(healed, 'data:image/png;base64,BBB');
});

run('buildConservativeScanBody uses healed MIME', () => {
  const body = buildConservativeScanBody({
    image: 'data:image/jpg;base64,CCC',
    id: 'tok',
  });
  assert.strictEqual(body.image, 'data:image/jpeg;base64,CCC');
  assert.strictEqual(body.id, 'tok');
});

// Tiny PNG magic sniff (mirrors chartImage.ts logic for Node).
function sniff(b64) {
  const bin = Buffer.from(b64, 'base64');
  if (bin[0] === 0x89 && bin[1] === 0x50 && bin[2] === 0x4e) return 'image/png';
  if (bin[0] === 0xff && bin[1] === 0xd8 && bin[2] === 0xff) return 'image/jpeg';
  return null;
}

run('PNG magic sniff', () => {
  // 1x1 PNG
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  assert.strictEqual(sniff(png), 'image/png');
});

run('JPEG magic sniff', () => {
  // Minimal JPEG SOI + APP0 stub is enough for sniff of first 3 bytes
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).toString(
    'base64',
  );
  assert.strictEqual(sniff(jpeg), 'image/jpeg');
});

const failed = cases.filter((c) => !c.ok);
for (const c of cases) {
  console.log(`${c.ok ? 'PASS' : 'FAIL'}  ${c.name}${c.detail && c.detail !== 'ok' ? ` — ${c.detail}` : ''}`);
}
if (failed.length) {
  console.error(`\n${failed.length} failed`);
  process.exit(1);
}
console.log(`\n${cases.length} passed`);
