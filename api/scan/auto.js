const { applyCors, json, readJsonBody } = require('../_lib/cors');
const { SKIP_REASON } = require('../_lib/scanGate');
const {
  scanSymbolOnTimeframes,
  tryVisionUpstream,
} = require('../_lib/liveScan');

/**
 * POST /api/scan/auto — live MT5 auto scan.
 * Primary: BROKER_API_URL PriceHistoryEx + conservative candle engine.
 * Optional: VISION_API_URL / LUMOEDGE_VISION_URL upstream (skipped when unset).
 * Locked body: { symbol, id }. Retries GER30↔GER40/DE40 aliases.
 */
module.exports = async function handler(req, res) {
  applyCors(res);
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }
  if (req.method !== 'POST') {
    return json(res, 405, { error: 'Method not allowed' });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    return json(res, 400, { ok: false, error: 'Invalid JSON body' });
  }

  const symbol = String(body.symbol || '')
    .trim()
    .replace(/\s+/g, '');
  const id = String(body.id || body.token || '').trim();

  if (!symbol) {
    return json(res, 400, { ok: false, error: 'Type the symbol from your broker.' });
  }
  if (!id) {
    return json(res, 400, {
      ok: false,
      skip: true,
      trade: false,
      reason: SKIP_REASON.MT5_REQUIRED,
      error:
        'Connect MetaTrader first. Auto Scan reads the live market on your account.',
    });
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60_000);

  try {
    // Local live-candle engine first (working broker bridge).
    const local = await scanSymbolOnTimeframes({
      id,
      symbol,
      preferredTimeframe: body.timeframe || body.tf,
      signal: ctrl.signal,
    });
    if (local && local.ok !== false && (local.trade || local.skip)) {
      return json(res, 200, local);
    }
    if (local && local.ok === false && local.reason === SKIP_REASON.MT5_REQUIRED) {
      return json(res, 401, local);
    }

    // Optional external vision — only when env points at a live host.
    const vision = await tryVisionUpstream('/api/scan/auto', {
      method: 'POST',
      body: { symbol, id },
      signal: ctrl.signal,
    });
    if (vision.ok && vision.data) {
      const { applyConservativeGate } = require('../_lib/scanGate');
      return json(
        res,
        200,
        applyConservativeGate({ ...vision.data, symbol }),
      );
    }

    if (local && local.error) {
      return json(res, 502, {
        ok: false,
        error: local.error,
        skip: true,
        trade: false,
      });
    }

    return json(res, 502, {
      ok: false,
      error: 'Auto Scan unavailable. Try again later.',
    });
  } catch (err) {
    const aborted = err && err.name === 'AbortError';
    return json(res, 504, {
      ok: false,
      error: aborted
        ? 'Auto Scan timed out.'
        : 'Auto Scan unreachable. Try again later.',
    });
  } finally {
    clearTimeout(timer);
  }
};
