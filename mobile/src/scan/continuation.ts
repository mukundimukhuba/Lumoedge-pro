/**
 * Auto Trade continuation — same BUY/SELL as a recent signal, never a flip.
 *
 * Default gate stays ≥70%. If Auto Trade already printed BUY (or SELL) on this
 * symbol in the last few minutes, a follow-up scan may open that same side when:
 *   • the new scan is still that same BUY/SELL (not opposite, not SKIP)
 *   • accuracy is a bit under 70 but still ≥ CONTINUATION_MIN_ACCURACY (65)
 *   • live entry/SL exist
 *
 * SKIP reasons (flat / bounce / reverse / no direction) never continue.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { symbolsMatch } from '../brokers/symbolMeta';
import {
  AUTO_TRADE_MIN_ACCURACY,
  SKIP_REASON,
  type Side,
} from './strategy';

const CONTINUATION_KEY = 'edges-auto-trade-continuation-v1';

/** A bit under the 70% gate — only used with a recent same-direction signal. */
export const CONTINUATION_MIN_ACCURACY = 65;

/** Recent = last few minutes. */
export const CONTINUATION_WINDOW_MS = 5 * 60 * 1000;

const HARD_SKIP_REASONS = [
  SKIP_REASON.NO_DIRECTION,
  SKIP_REASON.NO_PRICES,
  SKIP_REASON.INVALID_PRICES,
  SKIP_REASON.STOP_TOO_WIDE,
  SKIP_REASON.STOP_TOO_TIGHT,
  SKIP_REASON.DEMO_SYMBOL,
  SKIP_REASON.DEMO_SIGNAL,
  SKIP_REASON.MT5_REQUIRED,
  SKIP_REASON.FLAT_SESSION,
  SKIP_REASON.REVERSE_SESSION,
  SKIP_REASON.BOUNCE_AGAINST,
  SKIP_REASON.API_UNCLEAR,
];

export type RecentDirectionSignal = {
  symbol: string;
  side: Side;
  at: number;
  accuracy?: number;
};

export function parseTradeSide(raw: unknown): Side | null {
  const s = String(raw || '').toLowerCase();
  if (s.includes('sell')) return 'sell';
  if (s.includes('buy')) return 'buy';
  return null;
}

export function isHardSkipReason(reason: string | null | undefined): boolean {
  const r = String(reason || '');
  if (!r) return false;
  return HARD_SKIP_REASONS.some((code) => r.includes(code) || r === code);
}

export function isRecentSameDirection(
  last: RecentDirectionSignal | null | undefined,
  symbol: string,
  side: Side,
  now = Date.now(),
): boolean {
  if (!last) return false;
  if (!symbolsMatch(last.symbol, symbol)) return false;
  if (last.side !== side) return false;
  if (!Number.isFinite(last.at) || now - last.at > CONTINUATION_WINDOW_MS) {
    return false;
  }
  if (now < last.at) return false;
  return true;
}

export type ContinuationScan = {
  symbol?: string;
  direction?: string;
  accuracy?: number;
  skip?: boolean;
  trade?: boolean;
  reason?: string;
  entryPrice?: number | null;
  stopLoss?: number | null;
  demo?: boolean;
};

/**
 * True when this scan may ride a recent same-direction signal under the 70% gate.
 * Does not change BUY vs SELL. Opposite or SKIP → false.
 */
export function canContinueRecentSignal(
  scan: ContinuationScan,
  last: RecentDirectionSignal | null | undefined,
  now = Date.now(),
): boolean {
  if (!scan || scan.demo) return false;
  const symbol = String(scan.symbol || '').trim();
  const side = parseTradeSide(scan.direction);
  if (!symbol || !side) return false;
  if (isHardSkipReason(scan.reason)) return false;
  if (
    scan.skip &&
    scan.reason &&
    !/confidence below gate|session move too weak|low conviction/i.test(
      String(scan.reason),
    )
  ) {
    // Any other explicit SKIP stays SKIP.
    if (/^SKIP:/i.test(String(scan.reason))) return false;
  }
  const accuracy = Math.round(Number(scan.accuracy) || 0);
  if (accuracy >= AUTO_TRADE_MIN_ACCURACY) return false;
  if (accuracy < CONTINUATION_MIN_ACCURACY) return false;
  const entry = Number(scan.entryPrice);
  const sl = Number(scan.stopLoss);
  if (!Number.isFinite(entry) || entry <= 0) return false;
  if (!Number.isFinite(sl) || sl <= 0) return false;
  return isRecentSameDirection(last, symbol, side, now);
}

export async function loadRecentDirectionSignals(): Promise<
  RecentDirectionSignal[]
> {
  try {
    const raw = await AsyncStorage.getItem(CONTINUATION_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as RecentDirectionSignal[];
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    return parsed.filter(
      (r) =>
        r &&
        typeof r.symbol === 'string' &&
        (r.side === 'buy' || r.side === 'sell') &&
        Number.isFinite(r.at) &&
        now - r.at <= CONTINUATION_WINDOW_MS,
    );
  } catch {
    return [];
  }
}

export async function rememberDirectionSignal(
  signal: RecentDirectionSignal,
): Promise<void> {
  const row: RecentDirectionSignal = {
    symbol: String(signal.symbol || '')
      .trim()
      .replace(/\s+/g, ''),
    side: signal.side,
    at: signal.at || Date.now(),
    accuracy: signal.accuracy,
  };
  if (!row.symbol || (row.side !== 'buy' && row.side !== 'sell')) return;
  const prev = await loadRecentDirectionSignals();
  const next = [
    row,
    ...prev.filter((r) => !symbolsMatch(r.symbol, row.symbol)),
  ].slice(0, 20);
  try {
    await AsyncStorage.setItem(CONTINUATION_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
}

export function findRecentSignal(
  rows: RecentDirectionSignal[],
  symbol: string,
  now = Date.now(),
): RecentDirectionSignal | null {
  return (
    rows.find(
      (r) =>
        symbolsMatch(r.symbol, symbol) &&
        now - r.at <= CONTINUATION_WINDOW_MS,
    ) || null
  );
}
