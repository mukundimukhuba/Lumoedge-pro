/**
 * Conservative scan / auto-trade gates (server mirror of mobile/src/scan/strategy).
 * Prefer SKIP over a bad trade. Never invent prices.
 */

const AUTO_TRADE_MIN_ACCURACY = 70;
const SCAN_SIGNAL_MIN_ACCURACY = 70;
/** Continuation floor — only Auto Trade may open this with a recent same-direction signal. */
const CONTINUATION_MIN_ACCURACY = 65;
const MAX_STOP_PCT = 0.08;
const MIN_STOP_PCT = 0.00015;

const SKIP_REASON = {
  NO_DIRECTION: 'SKIP: no clear BUY/SELL — prefer no trade',
  LOW_ACCURACY: 'SKIP: confidence below gate — prefer no trade',
  NO_PRICES: 'SKIP: no live entry/SL prices — will not invent levels',
  INVALID_PRICES: 'SKIP: entry/SL invalid for side',
  STOP_TOO_WIDE: 'SKIP: stop distance too wide',
  STOP_TOO_TIGHT: 'SKIP: stop distance too tight / noise',
  DEMO_SIGNAL: 'SKIP: demo / synthetic signal — live MT5 required',
  MT5_REQUIRED: 'SKIP: MetaTrader not connected — live data required',
  BOUNCE_AGAINST: 'SKIP: bounce against session — prefer no trade',
  FLAT_SESSION: 'SKIP: flat session — no trade',
  REVERSE_SESSION: 'SKIP: last bars reverse session — no trade',
  WEAK_MOVE: 'SKIP: session move too weak — prefer no trade',
  API_UNCLEAR: 'SKIP: scanner unclear / low conviction',
};

/** Legacy host — marketing site now; /api/scan* returns 404 HTML. */
const LEGACY_VISION_HOST = 'https://lumoedge.com';

function normalizeVisionRoot(raw) {
  return String(raw || '')
    .trim()
    .replace(/\/+$/, '');
}

/**
 * Optional external vision hosts from env only.
 * Do NOT fall back to lumoedge.com — it 404s and caused perpetual Auto Scan unavailable.
 */
function visionRoots() {
  const roots = [];
  const seen = new Set();
  const push = (v) => {
    const root = normalizeVisionRoot(v);
    if (!root || seen.has(root)) return;
    // Skip known-dead host unless explicitly forced via VISION_ALLOW_LEGACY=1
    if (
      /lumoedge\.com$/i.test(root.replace(/^https?:\/\//, '').split('/')[0]) &&
      String(process.env.VISION_ALLOW_LEGACY || '').trim() !== '1'
    ) {
      return;
    }
    seen.add(root);
    roots.push(root);
  };
  push(process.env.VISION_API_URL);
  push(process.env.LUMOEDGE_VISION_URL);
  if (String(process.env.VISION_ALLOW_LEGACY || '').trim() === '1') {
    push(LEGACY_VISION_HOST);
  }
  return roots;
}

/** @deprecated Prefer visionRoots() + local liveScan. Kept for callers. */
const VISION_ROOT =
  visionRoots()[0] ||
  (String(process.env.VISION_ALLOW_LEGACY || '').trim() === '1'
    ? LEGACY_VISION_HOST
    : '');

function parseSide(raw) {
  const s = String(raw || '').toLowerCase();
  if (s.includes('sell')) return 'sell';
  if (s.includes('buy')) return 'buy';
  return null;
}

function explainPrices(side, entry, stopLoss) {
  if (
    entry == null ||
    stopLoss == null ||
    !Number.isFinite(entry) ||
    !Number.isFinite(stopLoss) ||
    entry <= 0 ||
    stopLoss <= 0 ||
    entry === stopLoss
  ) {
    return { ok: false, reason: SKIP_REASON.NO_PRICES };
  }
  const pct = Math.abs(entry - stopLoss) / entry;
  if (pct >= MAX_STOP_PCT) return { ok: false, reason: SKIP_REASON.STOP_TOO_WIDE };
  if (pct < MIN_STOP_PCT) return { ok: false, reason: SKIP_REASON.STOP_TOO_TIGHT };
  if (side === 'buy' && !(stopLoss < entry)) {
    return { ok: false, reason: SKIP_REASON.INVALID_PRICES };
  }
  if (side === 'sell' && !(stopLoss > entry)) {
    return { ok: false, reason: SKIP_REASON.INVALID_PRICES };
  }
  return { ok: true };
}

/**
 * Tighten a vision / auto-scan JSON body before returning to the client.
 */
function applyConservativeGate(data) {
  if (!data || typeof data !== 'object') {
    return {
      ok: false,
      skip: true,
      trade: false,
      accuracy: 0,
      reason: SKIP_REASON.API_UNCLEAR,
      error: 'Empty scan response',
    };
  }

  const out = { ...data };
  const accuracy = Math.round(Number(out.accuracy ?? out.accuracy_percent) || 0);
  out.accuracy = accuracy;
  const side = parseSide(out.direction || out.side);
  const entry = Number(out.entryPrice ?? out.entry_price);
  const stop = Number(out.stopLoss ?? out.stop_loss);
  const entryPrice = Number.isFinite(entry) && entry > 0 ? entry : null;
  const stopLoss = Number.isFinite(stop) && stop > 0 ? stop : null;
  out.entryPrice = entryPrice;
  out.stopLoss = stopLoss;

  if (out.demo) {
    out.ok = true;
    out.skip = true;
    out.trade = false;
    out.direction = undefined;
    out.reason = SKIP_REASON.DEMO_SIGNAL;
    return out;
  }

  if (out.skip || out.noTrade || out.trade === false) {
    out.skip = true;
    out.trade = false;
    out.reason = out.reason || SKIP_REASON.API_UNCLEAR;
    return out;
  }

  if (!side) {
    out.skip = true;
    out.trade = false;
    out.reason = SKIP_REASON.NO_DIRECTION;
    return out;
  }

  if (accuracy > 0 && accuracy < SCAN_SIGNAL_MIN_ACCURACY) {
    out.skip = true;
    out.trade = false;
    out.reason = `${SKIP_REASON.LOW_ACCURACY} (${accuracy}% < ${SCAN_SIGNAL_MIN_ACCURACY}%)`;
    // Keep same-direction + live prices in the continuation band so Auto Trade
    // can ride a recent BUY/SELL. Default gate still SKIP. Never flip side.
    if (accuracy >= CONTINUATION_MIN_ACCURACY && side) {
      out.direction = side;
    } else {
      out.direction = undefined;
    }
    return out;
  }

  if (accuracy < AUTO_TRADE_MIN_ACCURACY) {
    out.skip = true;
    out.trade = false;
    out.reason = `${SKIP_REASON.LOW_ACCURACY} (${accuracy}% < ${AUTO_TRADE_MIN_ACCURACY}%)`;
    return out;
  }

  const prices = explainPrices(side, entryPrice, stopLoss);
  if (!prices.ok) {
    out.skip = true;
    out.trade = false;
    out.reason = prices.reason;
    return out;
  }

  out.direction = side;
  out.trade = true;
  out.skip = false;
  out.ok = out.ok !== false;
  return out;
}

/**
 * Android / some pickers emit `image/jpg` or omit a real image/* type.
 * Heal the data-URL header so upstream vision accepts common screenshots.
 */
function normalizeScanImageDataUrl(raw) {
  let image = String(raw || '').split('#')[0];
  if (!image.startsWith('data:')) return image;
  image = image.replace(/^data:image\/(?:jpg|pjpeg)(;)/i, 'data:image/jpeg$1');
  image = image.replace(/^data:image\/x-png(;)/i, 'data:image/png$1');
  return image;
}

function buildConservativeScanBody(body) {
  const image = normalizeScanImageDataUrl(String(body.image || '').split('#')[0]);
  const id = String(body.id || body.token || body.mt5Id || '').trim();
  const payload = {
    image,
    strategy: 'right-edge-conservative',
    candles: 8,
    preferSkip: true,
    noGuess: true,
    minAccuracy: AUTO_TRADE_MIN_ACCURACY,
    instructions:
      'Right-edge only (last 5–8 candles). If unclear, return skip/no direction — never invent prices or bias. Prefer SKIP over a weak trade. Use live MT5 quotes when id is present.',
  };
  if (id) {
    payload.id = id;
    payload.liveMt5 = true;
  }
  return payload;
}

/**
 * Auto Scan symbol candidates for brokers that use legacy / alias tickers
 * (e.g. GER30.cent → GER40 / DE40). Keep broker spelling first for OrderSend.
 */
function autoScanSymbolCandidates(symbol) {
  const raw = String(symbol || '')
    .trim()
    .replace(/\s+/g, '');
  if (!raw) return [];
  const out = [];
  const seen = new Set();
  const push = (s) => {
    const v = String(s || '').trim();
    if (!v) return;
    const key = v.toUpperCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(v);
  };

  push(raw);
  const m = raw.match(/^(.*?)((?:\.[A-Za-z0-9_]+)?)$/);
  const root = m ? m[1] : raw;
  const suffix = m ? m[2] : '';
  if (suffix) push(root);

  const rootUpper = root.toUpperCase();
  const aliases = {
    GER30: ['GER40', 'DE40'],
    GER40: ['DE40', 'GER30'],
    DE40: ['GER40', 'GER30'],
  };
  for (const alt of aliases[rootUpper] || []) {
    push(alt + suffix);
    push(alt);
  }
  return out;
}

module.exports = {
  AUTO_TRADE_MIN_ACCURACY,
  SCAN_SIGNAL_MIN_ACCURACY,
  CONTINUATION_MIN_ACCURACY,
  SKIP_REASON,
  VISION_ROOT,
  LEGACY_VISION_HOST,
  visionRoots,
  applyConservativeGate,
  buildConservativeScanBody,
  normalizeScanImageDataUrl,
  autoScanSymbolCandidates,
  parseSide,
  explainPrices,
};
