/**
 * Economic calendar feed + Lumoedge Pro XAUUSD pre-event bias engine.
 *
 * Source: Fair Economy / Forex Factory weekly JSON export (cached server-side).
 * Never invents forecast or actual figures — only uses values present in feed.
 */

const FF_THIS_WEEK =
  'https://nfs.faireconomy.media/ff_calendar_thisweek.json';
const FF_NEXT_WEEK =
  'https://nfs.faireconomy.media/ff_calendar_nextweek.json';

const SAST = 'Africa/Johannesburg';
const PAIR = 'XAUUSD';
const BRAND = 'LUMOEDGE PRO SIGNAL';
const RISK_WARNING =
  'High-impact releases can spike spreads and reverse quickly. This is a preliminary bias, not a trade instruction. Manage risk.';

/** In-memory cache shared across warm Vercel invocations. */
let cache = {
  at: 0,
  raw: [],
  source: null,
  error: null,
};

const CACHE_MS = 55 * 60 * 1000; // FF updates hourly; stay under rate limits

const CURRENCY_META = {
  USD: { country: 'United States', flag: '🇺🇸' },
  EUR: { country: 'Eurozone', flag: '🇪🇺' },
  GBP: { country: 'United Kingdom', flag: '🇬🇧' },
  JPY: { country: 'Japan', flag: '🇯🇵' },
  CAD: { country: 'Canada', flag: '🇨🇦' },
  AUD: { country: 'Australia', flag: '🇦🇺' },
  NZD: { country: 'New Zealand', flag: '🇳🇿' },
  CHF: { country: 'Switzerland', flag: '🇨🇭' },
  CNY: { country: 'China', flag: '🇨🇳' },
  All: { country: 'Global', flag: '🌐' },
};

/** High-impact types that get an XAUUSD pre-event signal (user list). */
const SIGNAL_TYPES = [
  {
    id: 'nfp',
    label: 'NFP / employment',
    re: /\b(non[- ]?farm|nfp|employment change|unemployment rate|average hourly earnings)\b/i,
  },
  {
    id: 'cpi',
    label: 'CPI',
    re: /\bcpi\b/i,
  },
  {
    id: 'ppi',
    label: 'PPI',
    re: /\bppi\b/i,
  },
  {
    id: 'fomc',
    label: 'FOMC',
    re: /\b(fomc|federal funds|fed (chair|press)|fomc (statement|minutes|press))\b/i,
  },
  {
    id: 'rate',
    label: 'Interest rate decision',
    re: /\b(interest rate|official bank rate|cash rate|policy rate|refinancing rate|deposit facility|bank rate|rate decision|monetary policy (statement|summary|decision)|press conference|mpc |ecb |boj |boe )\b/i,
  },
];

function blank(v) {
  const s = String(v == null ? '' : v).trim();
  return s === '' || s === '-' ? null : s;
}

function parseNum(raw) {
  const s = blank(raw);
  if (!s) return null;
  // Keep leading sign; strip %, K/M/B suffixes for rough compare.
  const m = s.replace(/,/g, '').match(/^([<>~]*)([+-]?\d+(?:\.\d+)?)\s*([KMB%]?)/i);
  if (!m) return null;
  let n = Number(m[2]);
  if (!Number.isFinite(n)) return null;
  const suf = (m[3] || '').toUpperCase();
  if (suf === 'K') n *= 1e3;
  else if (suf === 'M') n *= 1e6;
  else if (suf === 'B') n *= 1e9;
  return n;
}

function classifyImpact(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'high') return 'High';
  if (s === 'medium' || s === 'med') return 'Medium';
  if (s === 'holiday') return 'Holiday';
  return 'Low';
}

function matchSignalType(title) {
  const t = String(title || '');
  for (const row of SIGNAL_TYPES) {
    if (row.re.test(t)) return row;
  }
  return null;
}

function formatSast(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return { dateLabel: '', timeLabel: '', dayKey: '' };
  }
  const dateLabel = new Intl.DateTimeFormat('en-ZA', {
    timeZone: SAST,
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(d);
  const timeLabel = new Intl.DateTimeFormat('en-ZA', {
    timeZone: SAST,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
  const dayKey = new Intl.DateTimeFormat('en-CA', {
    timeZone: SAST,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
  return { dateLabel, timeLabel: `${timeLabel} SAST`, dayKey };
}

/**
 * XAUUSD bias from event context — deterministic, not random.
 * Gold typically rises when USD softens / policy leans dovish / labor weakens.
 */
function buildXauBias({ typeId, title, currency, forecast, previous, actual }) {
  const f = parseNum(forecast);
  const p = parseNum(previous);
  const a = parseNum(actual);
  const released = a != null;
  const compare = released ? a : f;
  const baseline = released ? (f != null ? f : p) : p;

  let direction = null; // buy | sell
  let scenario = '';
  let reason = '';
  let confidence = 'low';

  const usd = String(currency || '').toUpperCase() === 'USD';
  const majorCb = /USD|EUR|GBP|JPY|AUD|CAD|NZD|CHF/i.test(currency || '');

  const hotter =
    compare != null && baseline != null ? compare > baseline : null;
  const softer =
    compare != null && baseline != null ? compare < baseline : null;
  const inline =
    compare != null && baseline != null ? compare === baseline : null;

  if (typeId === 'cpi' || typeId === 'ppi') {
    if (hotter) {
      // Hotter inflation print → USD often firmer / real yields up → gold soft.
      direction = 'sell';
      scenario = released
        ? 'Print hotter than reference — USD-leaning / yield support.'
        : 'Consensus hotter than prior — markets may price firmer USD.';
      reason = released
        ? `${title}: actual vs reference leans hawkish for USD → XAUUSD soft bias.`
        : `${title}: forecast above previous → pre-event USD strength bias → XAUUSD SELL lean.`;
      confidence = usd ? 'medium' : 'low';
    } else if (softer) {
      direction = 'buy';
      scenario = released
        ? 'Print cooler than reference — softer USD / lower real-yield lean.'
        : 'Consensus cooler than prior — markets may price softer USD.';
      reason = released
        ? `${title}: cooler print supports gold as USD pressure eases.`
        : `${title}: forecast below previous → pre-event softer-USD lean → XAUUSD BUY.`;
      confidence = usd ? 'medium' : 'low';
    } else if (inline) {
      direction = usd ? 'sell' : 'buy';
      scenario = 'Inline reading — typically a muted, USD-drift reaction.';
      reason = `${title}: forecast/actual in line with prior; prefer fade-the-spike caution. Default ${direction.toUpperCase()} lean on XAUUSD for positioning bias only.`;
      confidence = 'low';
    } else {
      direction = 'buy';
      scenario = 'Limited numeric context — gold often bid into USD inflation risk.';
      reason = `${title}: no comparable forecast/previous pair; using risk-into-event gold bid as PRE-EVENT BIAS only.`;
      confidence = 'low';
    }
  } else if (typeId === 'nfp') {
    const isUnemp = /unemployment/i.test(title);
    if (isUnemp) {
      // Higher unemployment = weaker labor = dovish = gold buy
      if (hotter) {
        direction = 'buy';
        scenario = 'Higher unemployment lean — softer labor / dovish USD.';
        reason = `${title}: higher jobless reading vs reference → USD soft → XAUUSD BUY lean.`;
      } else if (softer) {
        direction = 'sell';
        scenario = 'Lower unemployment lean — firmer labor / hawkish USD.';
        reason = `${title}: lower jobless reading vs reference → USD firm → XAUUSD SELL lean.`;
      }
    } else if (hotter) {
      direction = 'sell';
      scenario = 'Stronger labor lean — firmer USD / less Fed-cut pricing.';
      reason = `${title}: stronger employment vs reference → USD firm → XAUUSD SELL lean.`;
    } else if (softer) {
      direction = 'buy';
      scenario = 'Weaker labor lean — softer USD / cut-pricing support for gold.';
      reason = `${title}: weaker employment vs reference → USD soft → XAUUSD BUY lean.`;
    }
    if (!direction) {
      direction = 'sell';
      scenario = 'NFP week — gold often fades into a firm US labor baseline.';
      reason = `${title}: incomplete numbers; default PRE-EVENT BIAS fades gold into US labor risk.`;
      confidence = 'low';
    } else {
      confidence = usd ? 'medium' : 'low';
    }
  } else if (typeId === 'fomc' || typeId === 'rate') {
    // Rate hike / higher rate vs prior → hawkish → sell gold; cut → buy
    if (hotter) {
      direction = 'sell';
      scenario = 'Higher policy-rate lean — hawkish for USD / tighter for gold.';
      reason = `${title}: higher rate vs reference → hawkish lean → XAUUSD SELL.`;
      confidence = majorCb ? 'medium' : 'low';
    } else if (softer) {
      direction = 'buy';
      scenario = 'Lower policy-rate lean — dovish / gold-supportive.';
      reason = `${title}: lower rate vs reference → dovish lean → XAUUSD BUY.`;
      confidence = majorCb ? 'medium' : 'low';
    } else {
      // Statements / pressers without numbers: mild gold buy into event risk
      direction = 'buy';
      scenario =
        'Policy communication event — gold often bids event risk until tone clears.';
      reason = `${title}: no rate delta in feed; PRE-EVENT BIAS favors gold as event-risk hedge.`;
      confidence = 'low';
    }
  }

  if (!direction) return null;

  return {
    pair: PAIR,
    direction, // buy | sell
    scenario,
    reason,
    confidence,
    label: released ? 'UPDATED BIAS' : 'PRE-EVENT BIAS',
  };
}

function eventStatus(startsAtMs, nowMs, hasSignal, hasActual, priorBias) {
  if (startsAtMs > nowMs) {
    return hasSignal ? 'PRE-EVENT SIGNAL' : 'UPCOMING';
  }
  if (hasActual && priorBias) return 'UPDATED SIGNAL';
  return 'RELEASED';
}

function normalizeRow(row, nowMs = Date.now()) {
  const title = String(row.title || '').trim();
  const currency = String(row.country || row.currency || '').trim() || 'All';
  const impact = classifyImpact(row.impact);
  const startsAt = new Date(row.date || row.startsAt || row.datetime).toISOString();
  const startsAtMs = Date.parse(startsAt);
  const forecast = blank(row.forecast);
  const previous = blank(row.previous);
  const actual = blank(row.actual); // FF weekly export usually omits — never invent
  const meta = CURRENCY_META[currency] || {
    country: currency,
    flag: '🏳️',
  };
  const sast = formatSast(startsAt);
  const signalType = impact === 'High' ? matchSignalType(title) : null;
  const bias =
    signalType != null
      ? buildXauBias({
          typeId: signalType.id,
          title,
          currency,
          forecast,
          previous,
          actual,
        })
      : null;

  const status = eventStatus(
    startsAtMs,
    nowMs,
    Boolean(bias),
    Boolean(actual),
    Boolean(bias),
  );

  const id = [
    currency,
    title,
    startsAt,
  ]
    .join('|')
    .toLowerCase()
    .replace(/[^a-z0-9|]+/g, '-');

  const signal =
    bias == null
      ? null
      : {
          brand: BRAND,
          pair: bias.pair,
          direction: bias.direction,
          eventName: title,
          expectedScenario: bias.scenario,
          reason: bias.reason,
          riskWarning: RISK_WARNING,
          biasLabel: bias.label,
          confidence: bias.confidence,
          signalType: signalType.id,
          signalTypeLabel: signalType.label,
        };

  return {
    id,
    title,
    currency,
    country: meta.country,
    flag: meta.flag,
    impact,
    startsAt,
    startsAtMs,
    dateLabel: sast.dateLabel,
    timeSast: sast.timeLabel,
    dayKey: sast.dayKey,
    forecast,
    previous,
    actual,
    status,
    signal,
  };
}

async function fetchFfJson(url) {
  const res = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'LumoedgeProCalendar/1.0 (+https://lumoedgepro.vercel.app)',
    },
  });
  if (res.status === 404) return { ok: false, missing: true, rows: [] };
  const text = await res.text();
  if (!res.ok) {
    return {
      ok: false,
      missing: false,
      error: `upstream ${res.status}`,
      rows: [],
    };
  }
  if (/request denied|exceeded the limit/i.test(text) || text.trim().startsWith('<!')) {
    return { ok: false, missing: false, error: 'rate_limited', rows: [] };
  }
  try {
    const rows = JSON.parse(text);
    if (!Array.isArray(rows)) {
      return { ok: false, missing: false, error: 'bad_shape', rows: [] };
    }
    return { ok: true, rows };
  } catch {
    return { ok: false, missing: false, error: 'bad_json', rows: [] };
  }
}

function dedupeMerge(a, b) {
  const map = new Map();
  for (const row of [...a, ...b]) {
    const key = `${row.title}|${row.country || row.currency}|${row.date || row.startsAt}`;
    map.set(key, row);
  }
  return [...map.values()];
}

/**
 * Load raw FF rows with hour-scale cache. Auto-tries next week so late-month
 * viewers still see forward events when the file exists.
 */
async function loadRawCalendar({ force = false } = {}) {
  const now = Date.now();
  if (!force && cache.raw.length && now - cache.at < CACHE_MS) {
    return {
      rows: cache.raw,
      cached: true,
      source: cache.source,
      error: cache.error,
    };
  }

  const thisWeek = await fetchFfJson(FF_THIS_WEEK);
  let nextWeek = { ok: false, missing: true, rows: [] };
  // Only hit next-week when this week succeeded — protect the 2/5min budget.
  if (thisWeek.ok) {
    nextWeek = await fetchFfJson(FF_NEXT_WEEK);
  }

  let rows = [];
  let source = null;
  let error = null;

  if (thisWeek.ok) {
    rows = dedupeMerge(thisWeek.rows, nextWeek.ok ? nextWeek.rows : []);
    source = nextWeek.ok ? 'ff_thisweek+nextweek' : 'ff_thisweek';
  } else if (cache.raw.length) {
    rows = cache.raw;
    source = `${cache.source || 'cache'}_stale`;
    error = thisWeek.error || 'upstream_failed';
  } else {
    error = thisWeek.error || 'upstream_failed';
  }

  if (rows.length) {
    cache = { at: now, raw: rows, source, error };
  } else if (!cache.raw.length) {
    cache = { at: now, raw: [], source, error };
  }

  return { rows, cached: false, source, error };
}

function monthBounds(monthIso) {
  const base = monthIso ? new Date(monthIso) : new Date();
  const y = base.getUTCFullYear();
  const m = base.getUTCMonth();
  const start = new Date(Date.UTC(y, m, 1, 0, 0, 0));
  const end = new Date(Date.UTC(y, m + 1, 1, 0, 0, 0));
  const nextEnd = new Date(Date.UTC(y, m + 2, 1, 0, 0, 0));
  return { start, end, nextEnd, year: y, month: m };
}

/**
 * Build enriched events for UI.
 * @param {{ month?: string, includeNextMonth?: boolean, nowMs?: number }} opts
 */
async function buildCalendarPayload(opts = {}) {
  const nowMs = opts.nowMs != null ? opts.nowMs : Date.now();
  const { start, end, nextEnd } = monthBounds(opts.month);
  const loaded = await loadRawCalendar({ force: Boolean(opts.force) });
  const normalized = loaded.rows
    .map((r) => normalizeRow(r, nowMs))
    .filter((e) => Number.isFinite(e.startsAtMs))
    .sort((a, b) => a.startsAtMs - b.startsAtMs);

  // Prefer current month; if few future events remain, also pull next month.
  const inCurrentMonth = normalized.filter(
    (e) => e.startsAtMs >= start.getTime() && e.startsAtMs < end.getTime(),
  );
  const futureInMonth = inCurrentMonth.filter((e) => e.startsAtMs >= nowMs);
  const needsNextMonth =
    opts.includeNextMonth === true || futureInMonth.length < 3;
  const inNextMonth = needsNextMonth
    ? normalized.filter(
        (e) => e.startsAtMs >= end.getTime() && e.startsAtMs < nextEnd.getTime(),
      )
    : [];
  const events = [...inCurrentMonth, ...inNextMonth].sort(
    (a, b) => a.startsAtMs - b.startsAtMs,
  );

  return {
    ok: true,
    pair: PAIR,
    brand: 'Lumoedge Pro',
    timezone: SAST,
    source: loaded.source,
    cached: loaded.cached,
    upstreamError: loaded.error || null,
    generatedAt: new Date(nowMs).toISOString(),
    monthStart: start.toISOString(),
    monthEnd: end.toISOString(),
    includedNextMonth: needsNextMonth || Boolean(opts.includeNextMonth),
    events,
    upcomingCount: events.filter((e) => e.startsAtMs >= nowMs).length,
    highImpactCount: events.filter((e) => e.impact === 'High').length,
    signalCount: events.filter((e) => e.signal).length,
  };
}

module.exports = {
  buildCalendarPayload,
  normalizeRow,
  buildXauBias,
  matchSignalType,
  parseNum,
  formatSast,
  loadRawCalendar,
  SIGNAL_TYPES,
  BRAND,
  PAIR,
  RISK_WARNING,
};
