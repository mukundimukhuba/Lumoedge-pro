const { applyCors, json } = require('../_lib/cors');
const { AUTO_TRADE_MIN_ACCURACY, visionRoots } = require('../_lib/scanGate');
const { scanStatusLocal, tryVisionUpstream } = require('../_lib/liveScan');

/**
 * GET /api/scan/status — advertise local live-candle engine + optional vision.
 * Never report healthy vision when upstream is the dead lumoedge.com 404 host.
 */
module.exports = async function handler(req, res) {
  applyCors(res);
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }
  if (req.method !== 'GET') {
    return json(res, 405, { error: 'Method not allowed' });
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  try {
    const local = await scanStatusLocal();
    const roots = visionRoots();
    let vision = null;
    if (roots.length) {
      const upstream = await tryVisionUpstream('/api/scan/status', {
        method: 'GET',
        signal: ctrl.signal,
      });
      if (upstream.ok) {
        vision = {
          configured: true,
          root: upstream.root,
          ...(upstream.data || {}),
        };
      } else if (!upstream.skipped) {
        vision = {
          configured: false,
          error: upstream.error || 'Vision upstream unreachable',
        };
      }
    }

    return json(res, 200, {
      ...local,
      configured: true,
      preferSkip: true,
      minAccuracy: AUTO_TRADE_MIN_ACCURACY,
      vision,
      hint:
        local.hint ||
        `Conservative gate ≥${AUTO_TRADE_MIN_ACCURACY}% — prefer SKIP over bad trades`,
    });
  } catch {
    return json(res, 200, {
      configured: true,
      preferSkip: true,
      minAccuracy: AUTO_TRADE_MIN_ACCURACY,
      source: 'mt5-live-candles-offline',
      hint: `Scan engine warming up; client still prefers SKIP (gate ≥${AUTO_TRADE_MIN_ACCURACY}%)`,
    });
  } finally {
    clearTimeout(timer);
  }
};
