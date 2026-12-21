/**
 * Local Auto Scan / Chart Scan engine.
 * Uses live MT5 PriceHistoryEx on BROKER_API_URL (mt5rest) + conservative candle rules.
 * Replaces the dead https://lumoedge.com/api/scan* vision upstream.
 */

const {
  AUTO_TRADE_MIN_ACCURACY,
  CONTINUATION_MIN_ACCURACY,
  SKIP_REASON,
  applyConservativeGate,
  autoScanSymbolCandidates,
  visionRoots,
} = require('./scanGate');
const { evaluateLiveCandles } = require('./liveCandles');
const {
  fetchPriceHistoryEx,
  fetchSymbolTradeSpec,
  probeBridgeHealth,
  preserveBrokerSymbol,
} = require('./mt5Live');
const { roundScanLevels } = require('./orderStops');

/** TF priority matching mobile Auto Trade Engine: M15 → H1 → M5 → M1 */
const AUTO_TIMEFRAMES = [
  { label: 'M15', minutes: 15 },
  { label: 'H1', minutes: 60 },
  { label: 'M5', minutes: 5 },
  { label: 'M1', minutes: 1 },
];

function normalizeTfLabel(raw) {
  const s = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
  if (!s || /NULL|UNKNOWN|N\/A|NONE|—|-/.test(s)) return null;
  const hit = AUTO_TIMEFRAMES.find(
    (t) => t.label === s || String(t.minutes) === s,
  );
  return hit ? hit.label : s;
}

function timeframeOrder(preferred) {
  const pref = normalizeTfLabel(preferred);
  if (!pref) return AUTO_TIMEFRAMES.slice();
  const first = AUTO_TIMEFRAMES.find((t) => t.label === pref);
  if (!first) return AUTO_TIMEFRAMES.slice();
  return [first, ...AUTO_TIMEFRAMES.filter((t) => t.label !== pref)];
}

async function roundSignalToBroker(id, symbol, signal) {
  if (!signal || signal.entryPrice == null || signal.stopLoss == null) {
    return signal;
  }
  try {
    const spec = await fetchSymbolTradeSpec(id, symbol, signal.entryPrice);
    const rounded = roundScanLevels({
      entry: signal.entryPrice,
      stopLoss: signal.stopLoss,
      takeProfits: signal.takeProfits,
      spec,
    });
    return {
      ...signal,
      entryPrice: rounded.entry ?? signal.entryPrice,
      stopLoss: rounded.stopLoss ?? signal.stopLoss,
      takeProfits:
        rounded.takeProfits.length > 0
          ? rounded.takeProfits
          : signal.takeProfits,
    };
  } catch {
    return signal;
  }
}

function strategyToSignal(symbol, timeframe, result) {
  const base = {
    ok: true,
    demo: false,
    symbol,
    timeframe,
    source: 'mt5-live-candles',
    sessionBias: result.sessionBias,
    bounce: result.bounceAgainstTrend,
    summary: result.reason,
    accuracy: result.accuracy || 0,
  };
  if (!result.trade || result.skip) {
    const keepContinuation =
      result.side &&
      Number(result.accuracy) >= CONTINUATION_MIN_ACCURACY &&
      result.entry != null &&
      result.stopLoss != null;
    return applyConservativeGate({
      ...base,
      skip: true,
      trade: false,
      reason: result.reason || SKIP_REASON.API_UNCLEAR,
      direction: keepContinuation ? result.side : undefined,
      entryPrice: keepContinuation ? result.entry : null,
      stopLoss: keepContinuation ? result.stopLoss : null,
      takeProfits: keepContinuation ? result.takeProfits : undefined,
    });
  }
  return applyConservativeGate({
    ...base,
    direction: result.side,
    entryPrice: result.entry,
    stopLoss: result.stopLoss,
    takeProfits: result.takeProfits,
    trade: true,
    skip: false,
  });
}

async function scanSymbolOnTimeframes({
  id,
  symbol,
  preferredTimeframe,
  signal,
} = {}) {
  const token = String(id || '').trim();
  const brokerSymbol = preserveBrokerSymbol(symbol);
  if (!token) {
    return {
      ok: false,
      skip: true,
      trade: false,
      accuracy: 0,
      reason: SKIP_REASON.MT5_REQUIRED,
      error:
        'Connect MetaTrader first. Auto Scan reads the live market on your account.',
    };
  }
  if (!brokerSymbol) {
    return {
      ok: false,
      skip: true,
      trade: false,
      accuracy: 0,
      error: 'Type the symbol from your broker.',
    };
  }

  const candidates = autoScanSymbolCandidates(brokerSymbol);
  const frames = timeframeOrder(preferredTimeframe);
  let lastSkip = null;
  let lastContinuation = null;
  let lastError = null;

  for (const candidate of candidates) {
    if (signal?.aborted) break;
    for (const tf of frames) {
      if (signal?.aborted) break;
      const hist = await fetchPriceHistoryEx({
        id: token,
        symbol: candidate,
        timeFrameMinutes: tf.minutes,
        numBars: 30,
      });
      if (!hist.ok) {
        lastError = {
          ok: false,
          error: hist.error || 'Live candles unavailable',
          status: hist.status,
        };
        // Unknown symbol → try next alias. Auth failures stop immediately.
        if (hist.status === 401 || /invalid.?token|not found.*id/i.test(String(hist.error || ''))) {
          return {
            ok: false,
            skip: true,
            trade: false,
            accuracy: 0,
            reason: SKIP_REASON.MT5_REQUIRED,
            error: 'MetaTrader session expired — reconnect and try again.',
          };
        }
        if (
          hist.status === 404 ||
          hist.status === 400 ||
          hist.status === 422 ||
          /unknown|invalid|not\s*found|unsupported/i.test(
            String(hist.error || ''),
          )
        ) {
          break; // next symbol alias
        }
        continue; // next TF
      }

      const evaluated = evaluateLiveCandles(hist.candles);
      let gated = strategyToSignal(brokerSymbol, tf.label, evaluated);
      gated = await roundSignalToBroker(token, brokerSymbol, gated);
      if (gated.trade && !gated.skip) {
        return gated;
      }
      lastSkip = gated;
      if (
        gated.direction &&
        Number(gated.accuracy) >= CONTINUATION_MIN_ACCURACY &&
        (!lastContinuation ||
          Number(gated.accuracy) > Number(lastContinuation.accuracy))
      ) {
        lastContinuation = gated;
      }
    }
  }

  if (lastContinuation) return lastContinuation;
  if (lastSkip) return lastSkip;
  if (lastError) {
    return {
      ok: false,
      skip: true,
      trade: false,
      accuracy: 0,
      error: lastError.error || 'Auto Scan unavailable. Try again later.',
    };
  }
  return {
    ok: true,
    skip: true,
    trade: false,
    accuracy: 0,
    symbol: brokerSymbol,
    reason: SKIP_REASON.API_UNCLEAR,
    source: 'mt5-live-candles',
  };
}

/**
 * Optional legacy vision upstream (VISION_API_URL / LUMOEDGE_VISION_URL).
 * Skips known-dead https://lumoedge.com unless explicitly configured.
 */
async function tryVisionUpstream(path, { method = 'GET', body, signal } = {}) {
  const roots = visionRoots();
  let lastFail = null;
  for (const root of roots) {
    try {
      const res = await fetch(`${root}${path}`, {
        method,
        headers: {
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal,
        cache: 'no-store',
      });
      const raw = await res.text();
      let data = {};
      try {
        data = JSON.parse(raw);
      } catch {
        lastFail = { status: res.status, error: 'Vision returned non-JSON' };
        continue;
      }
      if (!res.ok) {
        lastFail = {
          status: res.status,
          error: String(data.error || data.message || `Vision ${res.status}`),
          data,
        };
        if (res.status === 404) continue;
        return { ok: false, ...lastFail };
      }
      return { ok: true, data, root };
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      lastFail = {
        status: 502,
        error: err instanceof Error ? err.message : 'Vision unreachable',
      };
    }
  }
  return lastFail ? { ok: false, ...lastFail } : { ok: false, skipped: true };
}

async function scanStatusLocal() {
  const health = await probeBridgeHealth({ timeoutMs: 4000 });
  return {
    configured: true,
    preferSkip: true,
    minAccuracy: AUTO_TRADE_MIN_ACCURACY,
    source: 'mt5-live-candles',
    bridgeOk: Boolean(health.ok),
    upstreamHost: health.upstreamHost || null,
    hint: `Live MT5 candle scan · gate ≥${AUTO_TRADE_MIN_ACCURACY}% — prefer SKIP over bad trades`,
  };
}

module.exports = {
  AUTO_TIMEFRAMES,
  scanSymbolOnTimeframes,
  tryVisionUpstream,
  scanStatusLocal,
  normalizeTfLabel,
  strategyToSignal,
};
