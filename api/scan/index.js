const { applyCors, json, readJsonBody } = require('../_lib/cors');
const {
  applyConservativeGate,
  buildConservativeScanBody,
  SKIP_REASON,
} = require('../_lib/scanGate');
const {
  scanSymbolOnTimeframes,
  tryVisionUpstream,
  normalizeTfLabel,
} = require('../_lib/liveScan');

/**
 * Extract OCR hint the client may append as `#edgesocr=SYMBOL|TF`.
 */
function parseEdgesOcr(rawImage) {
  const full = String(rawImage || '');
  const hash = full.includes('#') ? full.slice(full.indexOf('#') + 1) : '';
  const m = /(?:^|&)edgesocr=([^&]+)/i.exec(hash);
  if (!m) return { symbol: null, timeframe: null };
  const parts = decodeURIComponent(m[1])
    .split('|')
    .map((p) => String(p || '').trim());
  const symbol = parts[0] ? parts[0].replace(/\s+/g, '') : null;
  const timeframe = normalizeTfLabel(parts[1]);
  return { symbol, timeframe };
}

/**
 * POST /api/scan — Chart Scanner.
 * Primary path: OCR/client symbol + live MT5 candles (same engine as Auto Scan).
 * Optional VISION_API_URL upstream for image vision when configured.
 * Never invents prices; prefers SKIP.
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
    return json(res, 400, { ok: false, accuracy: 0, error: 'Invalid JSON body' });
  }

  const rawImage = String(body.image || '');
  const image = rawImage.split('#')[0];
  if (!/^data:image\//i.test(image)) {
    return json(res, 400, {
      ok: false,
      accuracy: 0,
      error: 'image data URL required',
    });
  }

  const ocr = parseEdgesOcr(rawImage);
  const symbol = String(body.symbol || body.ticker || ocr.symbol || '')
    .trim()
    .replace(/\s+/g, '');
  const timeframe = normalizeTfLabel(
    body.timeframe || body.tf || ocr.timeframe,
  );
  const id = String(body.id || body.token || body.mt5Id || '').trim();

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 55_000);

  try {
    // Prefer optional vision when configured (true image analysis).
    const visionBody = buildConservativeScanBody(body);
    if (symbol) visionBody.symbol = symbol;
    if (timeframe) visionBody.timeframe = timeframe;
    const vision = await tryVisionUpstream('/api/scan', {
      method: 'POST',
      body: visionBody,
      signal: ctrl.signal,
    });
    if (vision.ok && vision.data) {
      const gated = applyConservativeGate({
        ...vision.data,
        symbol: vision.data.symbol || symbol,
        timeframe: vision.data.timeframe || timeframe,
      });
      return json(res, 200, gated);
    }

    // Local live-candle fallback — works with broker bridge (no vision host).
    // Readiness failures are ok:false so the client never paints a fake
    // "SIGNAL DETECTED / Signal ready" + History "Skip 0%" for a no-op scan.
    if (!id) {
      return json(res, 200, {
        ok: false,
        skip: true,
        trade: false,
        accuracy: 0,
        symbol: symbol || undefined,
        timeframe: timeframe || undefined,
        reason: SKIP_REASON.MT5_REQUIRED,
        error:
          'Connect MetaTrader first. Chart Scanner needs live prices — will not invent levels.',
        source: 'mt5-live-candles',
      });
    }
    if (!symbol) {
      return json(res, 200, {
        ok: false,
        skip: true,
        trade: false,
        accuracy: 0,
        reason: SKIP_REASON.API_UNCLEAR,
        error:
          'Could not read symbol from the chart. Retake a clearer MT5 screenshot with the symbol visible.',
        source: 'mt5-live-candles',
      });
    }

    const local = await scanSymbolOnTimeframes({
      id,
      symbol,
      preferredTimeframe: timeframe,
      signal: ctrl.signal,
    });
    return json(res, 200, {
      ...local,
      symbol: local.symbol || symbol,
      timeframe: local.timeframe || timeframe || undefined,
      source: local.source || 'mt5-live-candles',
    });
  } catch (err) {
    const aborted = err && err.name === 'AbortError';
    return json(res, 504, {
      ok: false,
      accuracy: 0,
      error: aborted
        ? 'Scan timed out — try a clearer chart screenshot.'
        : 'Scanner unavailable. Please try again later.',
    });
  } finally {
    clearTimeout(timer);
  }
};
