/**
 * Normalize OrderSend SL/TP to the live broker symbol.
 * Rounds to digits/tick, respects stops/freeze levels, and uses Bid/Ask
 * (SELL fills at Bid and covers at Ask; BUY fills at Ask and covers at Bid).
 * Never invents a fill — only adjusts protective levels so the broker can accept them.
 */

function finitePositive(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function inferDigitsFromPrice(price) {
  const x = Math.abs(Number(price) || 0);
  if (x >= 100) return 2;
  if (x >= 10) return 3;
  return 5;
}

function pointFromDigits(digits) {
  const d = Math.max(0, Math.min(8, Math.round(Number(digits) || 0)));
  return 10 ** -d;
}

function pickNum(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  for (const k of keys) {
    if (obj[k] == null || obj[k] === '') continue;
    const n = Number(obj[k]);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function roundToTick(price, tick, digits) {
  const p = finitePositive(price);
  if (p == null) return null;
  const t = finitePositive(tick) || pointFromDigits(digits);
  const steps = Math.round(p / t);
  const rounded = steps * t;
  const d = Number.isFinite(Number(digits))
    ? Math.max(0, Math.min(8, Math.round(Number(digits))))
    : inferDigitsFromPrice(p);
  return Number(rounded.toFixed(d));
}

/**
 * Pull digits / point / tick / stops / freeze from mt5rest SymbolParams.
 * XAUUSD.cent and other suffix symbols use the live row — never a generic XAUUSD guess
 * when the broker returned params.
 */
function tradeSpecFromSymbolParams(raw, fallbackPrice) {
  const info =
    (raw && (raw.symbolInfo || raw.SymbolInfo || raw.info || raw.Info)) ||
    raw ||
    {};
  const group =
    (raw && (raw.symbolGroup || raw.SymbolGroup || raw.group || raw.Group)) ||
    {};
  const digitsRaw = pickNum(info, ['digits', 'Digits', 'precision', 'Precision']);
  const digits =
    digitsRaw != null && digitsRaw >= 0
      ? Math.round(digitsRaw)
      : inferDigitsFromPrice(fallbackPrice);
  const fromBroker = digitsRaw != null && digitsRaw >= 0;
  const point =
    finitePositive(pickNum(info, ['points', 'Points', 'point', 'Point'])) ||
    pointFromDigits(digits);
  const tickSize =
    finitePositive(pickNum(info, ['tickSize', 'TickSize', 'tick_size'])) || point;
  const stopsLevel =
    pickNum(info, [
      'stopsLevel',
      'StopsLevel',
      'stopLevel',
      'StopLevel',
      'tradeStopsLevel',
      'TradeStopsLevel',
    ]) ??
    pickNum(group, ['stopsLevel', 'StopsLevel', 'sl', 'Sl', 'SL']) ??
    0;
  const freezeLevel =
    pickNum(info, [
      'freezeLevel',
      'FreezeLevel',
      'tradeFreezeLevel',
      'TradeFreezeLevel',
    ]) ??
    pickNum(group, ['freezeLevel', 'FreezeLevel', 'freeze', 'Freeze']) ??
    0;
  const tpLevel =
    pickNum(group, ['tp', 'Tp', 'TP']) ??
    pickNum(info, ['tpLevel', 'TpLevel']) ??
    0;
  const symbol = String(
    (raw && (raw.symbol || raw.Symbol)) ||
      info.name ||
      info.Name ||
      info.symbol ||
      '',
  ).trim();
  return {
    symbol: symbol || undefined,
    digits,
    point,
    tickSize,
    stopsLevel: Number(stopsLevel) || 0,
    freezeLevel: Number(freezeLevel) || 0,
    slLevel: Number(stopsLevel) || 0,
    tpLevel: Number(tpLevel) || 0,
    fromBroker,
  };
}

function quoteBidAsk(raw) {
  if (!raw || typeof raw !== 'object') return { bid: null, ask: null };
  const bid = finitePositive(pickNum(raw, ['bid', 'Bid']));
  const ask = finitePositive(pickNum(raw, ['ask', 'Ask']));
  return { bid, ask };
}

function minStopDistance(spec) {
  const point = finitePositive(spec.point) || pointFromDigits(spec.digits);
  const tick = finitePositive(spec.tickSize) || point;
  const levels = [
    spec.stopsLevel,
    spec.freezeLevel,
    spec.slLevel,
    spec.tpLevel,
  ]
    .map((n) => Number(n))
    .filter((n) => Number.isFinite(n) && n > 0);
  const maxLevel = levels.length ? Math.max(...levels) : 0;
  const fromLevel = maxLevel * point;
  // Always at least one tick so SL/TP cannot sit on the quote.
  return Math.max(fromLevel, tick, point);
}

function parseSide(side) {
  if (side === 1 || side === '1') return 'sell';
  if (side === 0 || side === '0') return 'buy';
  const s = String(side || '').toLowerCase();
  if (s.includes('sell')) return 'sell';
  return 'buy';
}

/**
 * @returns {{ stopLoss: number|null, takeProfit: number|null, digits: number, minDist: number, adjusted: { sl: boolean, tp: boolean } }}
 */
function normalizeStops(input = {}) {
  const side = parseSide(input.side ?? input.operation);
  const digits =
    input.digits != null && Number.isFinite(Number(input.digits))
      ? Math.round(Number(input.digits))
      : inferDigitsFromPrice(
          input.bid || input.ask || input.stopLoss || input.takeProfit,
        );
  const point = finitePositive(input.point) || pointFromDigits(digits);
  const tickSize = finitePositive(input.tickSize) || point;
  const spec = {
    digits,
    point,
    tickSize,
    stopsLevel: Number(input.stopsLevel) || 0,
    freezeLevel: Number(input.freezeLevel) || 0,
    slLevel: Number(input.slLevel) || 0,
    tpLevel: Number(input.tpLevel) || 0,
  };
  const minDist = minStopDistance(spec);
  const bid = finitePositive(input.bid);
  const ask = finitePositive(input.ask);
  const hasQuote = bid != null && ask != null;

  let sl = finitePositive(input.stopLoss);
  let tp = finitePositive(input.takeProfit);
  sl = sl != null ? roundToTick(sl, tickSize, digits) : null;
  tp = tp != null ? roundToTick(tp, tickSize, digits) : null;

  const adjusted = { sl: false, tp: false };

  if (hasQuote) {
    if (side === 'buy') {
      // BUY covers at Bid: SL must sit below Bid; TP above Ask.
      const maxSl = roundToTick(bid - minDist, tickSize, digits);
      const minTp = roundToTick(ask + minDist, tickSize, digits);
      if (sl != null && maxSl != null && !(sl <= maxSl && sl < bid)) {
        sl = maxSl;
        adjusted.sl = true;
      }
      if (tp != null && minTp != null && !(tp >= minTp && tp > ask)) {
        tp = minTp;
        adjusted.tp = true;
      }
    } else {
      // SELL covers at Ask: SL must sit above Ask; TP below Bid.
      const minSl = roundToTick(ask + minDist, tickSize, digits);
      const maxTp = roundToTick(bid - minDist, tickSize, digits);
      if (sl != null && minSl != null && !(sl >= minSl && sl > ask)) {
        sl = minSl;
        adjusted.sl = true;
      }
      if (tp != null && maxTp != null && !(tp <= maxTp && tp < bid)) {
        tp = maxTp;
        adjusted.tp = true;
      }
    }
  }

  return {
    stopLoss: sl,
    takeProfit: tp,
    digits,
    point,
    tickSize,
    minDist,
    adjusted,
    side,
  };
}

function roundScanLevels({ entry, stopLoss, takeProfits, spec }) {
  const digits = spec?.digits;
  const tick = spec?.tickSize || spec?.point;
  const e = roundToTick(entry, tick, digits);
  const sl = roundToTick(stopLoss, tick, digits);
  const tps = Array.isArray(takeProfits)
    ? takeProfits
        .map((t) => roundToTick(t, tick, digits))
        .filter((t) => t != null)
    : [];
  return { entry: e, stopLoss: sl, takeProfits: tps };
}

module.exports = {
  inferDigitsFromPrice,
  pointFromDigits,
  roundToTick,
  tradeSpecFromSymbolParams,
  quoteBidAsk,
  minStopDistance,
  normalizeStops,
  roundScanLevels,
};
