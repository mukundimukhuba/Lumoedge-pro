/**
 * Server mirror of mobile/src/scan/autoStrategy.ts.
 * Conservative live-candle rules — prefer SKIP over a weak trade.
 */

const {
  AUTO_TRADE_MIN_ACCURACY,
  SKIP_REASON,
} = require('./scanGate');

const MIN_SESSION_MOVE_PCT = 0.28;

function formatPrice(n, ref) {
  const x = Number(n);
  if (!Number.isFinite(x)) return n;
  // Do not inherit extra decimals from unrounded SL math (e.g. swing*1.001 →
  // 3666.64298). Brokers reject those as Invalid stops on XAUUSD / .cent.
  const abs = Math.abs(x);
  const cap = abs >= 100 ? 3 : abs >= 10 ? 3 : 5;
  const floor = abs >= 100 ? 2 : abs >= 10 ? 3 : 5;
  const refDecimals = Math.min(
    (String(ref ?? n).split('.')[1] || '').length,
    cap,
  );
  const decimals = Math.min(6, Math.max(refDecimals, floor));
  return Number(x.toFixed(decimals));
}

function buildTpLadder(entry, stopLoss, side, count = 3) {
  const risk = Math.abs(entry - stopLoss);
  if (!Number.isFinite(entry) || !Number.isFinite(stopLoss) || risk <= 0) {
    return [];
  }
  const n = Math.max(1, Math.min(3, Math.round(count) || 3));
  return [1, 2, 3].slice(0, n).map((m) => {
    const raw = side === 'sell' ? entry - risk * m : entry + risk * m;
    return formatPrice(raw, entry);
  });
}

function sessionBiasFromCandles(candles, sessionBars = 20) {
  const slice = candles.slice(-sessionBars);
  if (slice.length < 5) return 'flat';
  const first = slice[0].open;
  const last = slice[slice.length - 1].close;
  const range =
    Math.max(...slice.map((c) => c.high)) -
    Math.min(...slice.map((c) => c.low));
  if (range <= 0) return 'flat';
  const move = last - first;
  const pct = Math.abs(move) / range;
  if (pct < MIN_SESSION_MOVE_PCT) return 'flat';
  return move > 0 ? 'bull' : 'bear';
}

function bounceAgainstSession(candles, session, bounceBars = 8) {
  if (session === 'flat') return false;
  const slice = candles.slice(-bounceBars);
  if (slice.length < 3) return false;
  const first = slice[0].open;
  const last = slice[slice.length - 1].close;
  const bounceUp = last > first;
  if (session === 'bull' && !bounceUp) return true;
  if (session === 'bear' && bounceUp) return true;
  return false;
}

function last8ReversesSession(candles, session, bounceBars = 8) {
  if (session === 'flat') return false;
  const slice = candles.slice(-bounceBars);
  if (slice.length < 4) return false;
  const first = slice[0].open;
  const last = slice[slice.length - 1].close;
  const local =
    Math.abs(last - first) / Math.max(Math.abs(first), 1e-9) < 0.0004
      ? 'flat'
      : last > first
        ? 'bull'
        : 'bear';
  if (local === 'flat') return false;
  return local !== session;
}

function sessionStrengthPct(candles, sessionBars = 20) {
  const slice = candles.slice(-sessionBars);
  if (slice.length < 5) return 0;
  const first = slice[0].open;
  const last = slice[slice.length - 1].close;
  const range =
    Math.max(...slice.map((c) => c.high)) -
    Math.min(...slice.map((c) => c.low));
  if (range <= 0) return 0;
  return Math.abs(last - first) / range;
}

function accuracyFromStrength(strength) {
  if (strength < MIN_SESSION_MOVE_PCT) return 0;
  const raw = 70 + strength * 35;
  return Math.max(0, Math.min(96, Math.round(raw)));
}

/**
 * @param {{ open:number, high:number, low:number, close:number }[]} candles
 */
function evaluateLiveCandles(candles, opts = {}) {
  const sessionBars = opts.sessionBars ?? 20;
  const bounceBars = opts.bounceBars ?? 8;
  const session = sessionBiasFromCandles(candles, sessionBars);
  const strength = sessionStrengthPct(candles, sessionBars);

  if (session === 'flat') {
    return {
      trade: false,
      skip: true,
      reason: SKIP_REASON.FLAT_SESSION,
      sessionBias: 'flat',
      bounceAgainstTrend: false,
      accuracy: 0,
    };
  }

  if (last8ReversesSession(candles, session, bounceBars)) {
    return {
      trade: false,
      skip: true,
      reason: SKIP_REASON.REVERSE_SESSION,
      sessionBias: session,
      bounceAgainstTrend: true,
      accuracy: 0,
    };
  }

  const against = bounceAgainstSession(candles, session, bounceBars);
  if (against) {
    return {
      trade: false,
      skip: true,
      reason: SKIP_REASON.BOUNCE_AGAINST,
      sessionBias: session,
      bounceAgainstTrend: true,
      accuracy: 0,
    };
  }

  const accuracy = accuracyFromStrength(strength);
  const side = session === 'bull' ? 'buy' : 'sell';
  const last = candles[candles.length - 1];
  const entry = last.close;
  const swingLow = Math.min(...candles.slice(-bounceBars).map((c) => c.low));
  const swingHigh = Math.max(
    ...candles.slice(-bounceBars).map((c) => c.high),
  );
  const stopLoss =
    side === 'buy'
      ? Math.min(swingLow, entry) * 0.999
      : Math.max(swingHigh, entry) * 1.001;
  const takeProfits = buildTpLadder(entry, stopLoss, side, 3);

  if (accuracy < AUTO_TRADE_MIN_ACCURACY) {
    return {
      trade: false,
      skip: true,
      reason: SKIP_REASON.WEAK_MOVE,
      sessionBias: session,
      bounceAgainstTrend: false,
      accuracy,
      side,
      entry: formatPrice(entry),
      stopLoss: formatPrice(stopLoss, entry),
      takeProfits,
    };
  }

  return {
    trade: true,
    skip: false,
    reason: 'Session + bounce aligned — live levels only',
    side,
    sessionBias: session,
    bounceAgainstTrend: false,
    entry: formatPrice(entry),
    stopLoss: formatPrice(stopLoss, entry),
    takeProfits,
    accuracy,
  };
}

module.exports = {
  MIN_SESSION_MOVE_PCT,
  evaluateLiveCandles,
  sessionBiasFromCandles,
  bounceAgainstSession,
  last8ReversesSession,
  accuracyFromStrength,
  formatPrice,
  buildTpLadder,
};
