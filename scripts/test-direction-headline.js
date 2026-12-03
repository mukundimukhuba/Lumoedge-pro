/**
 * Smoke: parseDirectionHeadline mirrors portal helper.
 * Run: node scripts/test-direction-headline.js
 */
function parseDirectionHeadline(raw) {
  const parts = String(raw || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  let direction;
  let symbol;
  for (const p of parts) {
    const low = p.toLowerCase();
    if (!direction && (low === 'buy' || low === 'long')) direction = 'buy';
    else if (!direction && (low === 'sell' || low === 'short'))
      direction = 'sell';
    else if (!direction && (low === 'watch' || low === 'news')) direction = low;
    else if (
      !symbol &&
      /^[A-Za-z]{3,}[A-Za-z0-9]*$/.test(p) &&
      !/^(nfp|cpi|fomc|ecb|fed|usd|bias|long|short)$/i.test(p)
    ) {
      if (p.length >= 6 || /usd|xau|xag|btc|eth/i.test(p)) {
        symbol = p.toUpperCase();
      }
    }
  }
  if (!symbol && parts.length >= 2) {
    const last = parts[parts.length - 1];
    if (
      /^[A-Za-z]{3,}$/.test(last) &&
      !/^(buy|sell|watch|news|long|short|nfp|cpi|fomc|ecb|fed|bias)$/i.test(
        last,
      )
    ) {
      symbol = last.toUpperCase();
    }
  }
  return { direction, symbol };
}

const cases = [
  ['nfp buy xauusd', { direction: 'buy', symbol: 'XAUUSD' }],
  ['sell eurusd', { direction: 'sell', symbol: 'EURUSD' }],
  ['cpi watch', { direction: 'watch', symbol: undefined }],
  ['news bias', { direction: 'news', symbol: undefined }],
];

let failed = 0;
for (const [input, expect] of cases) {
  const got = parseDirectionHeadline(input);
  const ok =
    got.direction === expect.direction && got.symbol === expect.symbol;
  if (!ok) {
    failed += 1;
    console.error('FAIL', input, 'got', got, 'want', expect);
  } else {
    console.log('OK', input, got);
  }
}
if (failed) process.exit(1);
console.log('direction headline parser ok');
