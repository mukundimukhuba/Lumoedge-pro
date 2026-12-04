import AsyncStorage from '@react-native-async-storage/async-storage';
import { getApiRoot } from '../../apiRoot';
import { getSupabase } from '../../supabase/client';
import { safeMessageFromApiBody } from '../safeErrors';

const LOCAL_EVENTS_KEY = 'edges-signal-events-v1';
const LOCAL_MIRROR_KEY = 'edges-mirror-signals-v1';
const SEEN_MIRROR_KEY = 'edges-mirror-seen-v1';

export type SignalEvent = {
  id: string;
  title: string;
  direction: 'buy' | 'sell' | 'watch' | 'news';
  symbol?: string | null;
  startsAt: string;
  note?: string | null;
  publishedByEmail?: string | null;
  eaId?: string | null;
  eaName?: string | null;
  createdAt: string;
};

export type MirrorSignal = {
  id: string;
  eaId: string;
  eaName?: string | null;
  symbol: string;
  direction: 'buy' | 'sell';
  mentorEmail?: string | null;
  lotSize?: number | null;
  note?: string | null;
  createdAt: string;
};

function apiBase() {
  return getApiRoot();
}

function uid(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

function eventFromRow(r: Record<string, unknown>): SignalEvent {
  const dir = String(r.direction || 'watch');
  return {
    id: String(r.id),
    title: String(r.title || ''),
    direction:
      dir === 'buy' || dir === 'sell' || dir === 'news' ? dir : 'watch',
    symbol: (r.symbol as string | null) ?? null,
    startsAt: String(r.starts_at ?? r.startsAt ?? new Date().toISOString()),
    note: (r.note as string | null) ?? null,
    publishedByEmail:
      (r.published_by_email as string | null) ??
      (r.publishedByEmail as string | null) ??
      null,
    eaId: (r.ea_id as string | null) ?? (r.eaId as string | null) ?? null,
    eaName:
      (r.ea_name as string | null) ?? (r.eaName as string | null) ?? null,
    createdAt: String(r.created_at ?? r.createdAt ?? new Date().toISOString()),
  };
}

function mirrorFromRow(r: Record<string, unknown>): MirrorSignal {
  return {
    id: String(r.id),
    eaId: String(r.ea_id ?? r.eaId ?? ''),
    eaName: (r.ea_name as string | null) ?? (r.eaName as string | null) ?? null,
    symbol: String(r.symbol || ''),
    direction: String(r.direction) === 'sell' ? 'sell' : 'buy',
    mentorEmail:
      (r.mentor_email as string | null) ??
      (r.mentorEmail as string | null) ??
      null,
    lotSize:
      r.lot_size != null
        ? Number(r.lot_size)
        : r.lotSize != null
          ? Number(r.lotSize)
          : null,
    note: (r.note as string | null) ?? null,
    createdAt: String(r.created_at ?? r.createdAt ?? new Date().toISOString()),
  };
}

async function loadLocalEvents(): Promise<SignalEvent[]> {
  try {
    const raw = await AsyncStorage.getItem(LOCAL_EVENTS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as SignalEvent[];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

async function saveLocalEvents(events: SignalEvent[]) {
  await AsyncStorage.setItem(LOCAL_EVENTS_KEY, JSON.stringify(events));
}

function mergeEvents(
  local: SignalEvent[],
  remote: SignalEvent[],
): SignalEvent[] {
  const byId = new Map<string, SignalEvent>();
  for (const e of local) byId.set(e.id, e);
  for (const e of remote) byId.set(e.id, e);
  return [...byId.values()].sort((a, b) =>
    a.startsAt.localeCompare(b.startsAt),
  );
}

export type ListSignalEventsOpts = {
  /** EAs the signed-in user owns / activated — required to see EA-tagged directions. */
  eaIds?: string[] | null;
  /** Client or mentor email — server also resolves assigned licenses + owned EAs. */
  viewerEmail?: string | null;
  /** Super Admin portal only — unscoped feed for oversight. */
  includeAll?: boolean;
};

/** Keep unscoped broadcasts; EA-tagged rows only when viewer has that EA. */
export function filterSignalEventsByEaAccess(
  events: SignalEvent[],
  opts: ListSignalEventsOpts = {},
): SignalEvent[] {
  if (opts.includeAll) return events;
  const allowed = new Set(
    (opts.eaIds || []).map((id) => String(id || '').trim()).filter(Boolean),
  );
  return events.filter((e) => {
    const eaId = String(e.eaId || '').trim();
    if (!eaId) return true;
    return allowed.has(eaId);
  });
}

async function listSignalEventsSince(
  sinceIso: string,
  limit = 80,
  opts: ListSignalEventsOpts = {},
): Promise<SignalEvent[]> {
  const sinceMs = Date.parse(sinceIso) || Date.now() - 60 * 60 * 1000;
  const eaIds = (opts.eaIds || [])
    .map((id) => String(id || '').trim())
    .filter(Boolean);
  const viewerEmail = String(opts.viewerEmail || '')
    .trim()
    .toLowerCase();
  const includeAll = Boolean(opts.includeAll);
  const localRaw = (await loadLocalEvents()).filter(
    (e) => new Date(e.startsAt).getTime() >= sinceMs,
  );
  const local = filterSignalEventsByEaAccess(localRaw, {
    eaIds,
    includeAll,
  });

  // Shared DB via service-role API first (works across devices / browsers).
  try {
    const res = await fetch(`${apiBase()}/api/signals/list`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        sinceIso,
        limit,
        eaIds,
        viewerEmail: viewerEmail || undefined,
        includeAll: includeAll || undefined,
      }),
    });
    const data = (await res.json()) as Record<string, unknown>;
    if (res.ok && data.ok && Array.isArray(data.events)) {
      const remote = (data.events as Record<string, unknown>[]).map(
        eventFromRow,
      );
      // API already scopes; re-filter so stale clients / local merge stay safe.
      return mergeEvents(
        local,
        filterSignalEventsByEaAccess(remote, { eaIds, includeAll }),
      );
    }
  } catch {
    /* fall through */
  }

  const sb = getSupabase();
  if (!sb) {
    return local.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  }

  try {
    const { data, error } = await sb
      .from('signal_events')
      .select('*')
      .gte('starts_at', sinceIso)
      .order('starts_at', { ascending: true })
      .limit(Math.min(200, limit * 4));
    if (error || !data) {
      return local.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
    }
    const remote = filterSignalEventsByEaAccess(
      data.map((r) => eventFromRow(r as Record<string, unknown>)),
      { eaIds, includeAll },
    ).slice(0, limit);
    return mergeEvents(local, remote);
  } catch {
    return local.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  }
}

/** Start of current UTC day — keeps today's directions in the orb popup. */
export function upcomingSinceIsoDefault(): string {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

/** Upcoming directions for the floating events orb (today + future). */
export async function listUpcomingSignalEvents(
  opts: ListSignalEventsOpts = {},
): Promise<SignalEvent[]> {
  return listSignalEventsSince(upcomingSinceIsoDefault(), 50, opts);
}

/** Month calendar feed — from the 1st of `month` (local) onward. */
export async function listCalendarSignalEvents(
  month: Date = new Date(),
  opts: ListSignalEventsOpts = {},
): Promise<SignalEvent[]> {
  const start = new Date(month.getFullYear(), month.getMonth(), 1, 0, 0, 0, 0);
  return listSignalEventsSince(start.toISOString(), 100, opts);
}

export async function publishSignalEvent(input: {
  title: string;
  direction: SignalEvent['direction'];
  symbol?: string;
  startsAt: string;
  note?: string;
  publishedByEmail?: string;
  /** Optional — assistants may publish without owning an EA. */
  eaId?: string;
  eaName?: string;
}): Promise<{ ok: boolean; event?: SignalEvent; error?: string }> {
  const event: SignalEvent = {
    id: uid('evt'),
    title: input.title.trim(),
    direction: input.direction,
    symbol: input.symbol?.trim().toUpperCase() || null,
    startsAt: input.startsAt,
    note: input.note?.trim() || null,
    publishedByEmail: input.publishedByEmail || null,
    eaId: input.eaId || null,
    eaName: input.eaName || null,
    createdAt: new Date().toISOString(),
  };

  // Prefer shared service-role API so calendar clients see the signal.
  try {
    const res = await fetch(`${apiBase()}/api/signals/publish`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        id: event.id,
        actorEmail: input.publishedByEmail,
        title: event.title,
        direction: event.direction,
        symbol: event.symbol || undefined,
        startsAt: event.startsAt,
        note: event.note || undefined,
        eaId: input.eaId || undefined,
        eaName: input.eaName,
      }),
    });
    const data = (await res.json()) as Record<string, unknown>;
    if (res.ok && data.ok && data.event) {
      const saved = eventFromRow(data.event as Record<string, unknown>);
      const local = await loadLocalEvents();
      await saveLocalEvents([saved, ...local].slice(0, 100));
      return { ok: true, event: saved };
    }
    if (res.status !== 404) {
      return {
        ok: false,
        event,
        error:
          safeMessageFromApiBody(data, 'portal') ||
          'Could not publish direction to calendar',
      };
    }
  } catch {
    /* fall through to client supabase */
  }

  const local = await loadLocalEvents();
  await saveLocalEvents([event, ...local].slice(0, 100));

  const sb = getSupabase();
  if (!sb) {
    return {
      ok: false,
      event,
      error:
        'Could not reach signal publish service. Direction stayed on this device only.',
    };
  }

  try {
    const payload: Record<string, unknown> = {
      id: event.id,
      title: event.title,
      direction: event.direction,
      symbol: event.symbol,
      starts_at: event.startsAt,
      note: event.note,
      published_by_email: event.publishedByEmail,
      created_at: event.createdAt,
      ea_id: event.eaId,
      ea_name: event.eaName,
    };
    let { error } = await sb.from('signal_events').upsert(payload);
    if (error && /ea_id|ea_name/i.test(error.message || '')) {
      delete payload.ea_id;
      delete payload.ea_name;
      ({ error } = await sb.from('signal_events').upsert(payload));
    }
    if (error) return { ok: false, event, error: error.message };
    return { ok: true, event };
  } catch (err) {
    return {
      ok: false,
      event,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function updateSignalEvent(input: {
  id: string;
  title: string;
  direction: SignalEvent['direction'];
  symbol?: string;
  startsAt: string;
  note?: string;
  publishedByEmail?: string;
  eaId?: string;
  eaName?: string;
  clearEa?: boolean;
}): Promise<{ ok: boolean; event?: SignalEvent; error?: string }> {
  const id = String(input.id || '').trim();
  if (!id) return { ok: false, error: 'Missing signal id' };

  try {
    const res = await fetch(`${apiBase()}/api/signals/update`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        id,
        actorEmail: input.publishedByEmail,
        title: input.title.trim(),
        direction: input.direction,
        symbol: input.symbol?.trim().toUpperCase() || undefined,
        startsAt: input.startsAt,
        note: input.note?.trim() || undefined,
        eaId: input.clearEa ? undefined : input.eaId || undefined,
        eaName: input.clearEa ? undefined : input.eaName,
        clearEa: Boolean(input.clearEa),
      }),
    });
    const data = (await res.json()) as Record<string, unknown>;
    if (res.ok && data.ok && data.event) {
      const saved = eventFromRow(data.event as Record<string, unknown>);
      const local = await loadLocalEvents();
      await saveLocalEvents(
        [saved, ...local.filter((e) => e.id !== id)].slice(0, 100),
      );
      return { ok: true, event: saved };
    }
    return {
      ok: false,
      error:
        safeMessageFromApiBody(data, 'portal') ||
        'Could not update direction',
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function deleteSignalEvent(input: {
  id: string;
  publishedByEmail?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const id = String(input.id || '').trim();
  if (!id) return { ok: false, error: 'Missing signal id' };

  try {
    const res = await fetch(`${apiBase()}/api/signals/delete`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        id,
        actorEmail: input.publishedByEmail,
      }),
    });
    const data = (await res.json()) as Record<string, unknown>;
    if (res.ok && data.ok) {
      const local = await loadLocalEvents();
      await saveLocalEvents(local.filter((e) => e.id !== id));
      return { ok: true };
    }
    return {
      ok: false,
      error:
        safeMessageFromApiBody(data, 'portal') ||
        'Could not delete direction',
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function loadLocalMirrors(): Promise<MirrorSignal[]> {
  try {
    const raw = await AsyncStorage.getItem(LOCAL_MIRROR_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw) as MirrorSignal[];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

async function saveLocalMirrors(rows: MirrorSignal[]) {
  await AsyncStorage.setItem(LOCAL_MIRROR_KEY, JSON.stringify(rows));
}

export async function publishMirrorSignal(input: {
  eaId: string;
  eaName?: string;
  symbol: string;
  direction: 'buy' | 'sell';
  mentorEmail?: string;
  lotSize?: number;
  note?: string;
}): Promise<{ ok: boolean; signal?: MirrorSignal; error?: string }> {
  const signal: MirrorSignal = {
    id: uid('mir'),
    eaId: input.eaId,
    eaName: input.eaName || null,
    symbol: input.symbol.trim().toUpperCase(),
    direction: input.direction,
    mentorEmail: input.mentorEmail || null,
    lotSize: input.lotSize ?? null,
    note: input.note?.trim() || null,
    createdAt: new Date().toISOString(),
  };

  const local = await loadLocalMirrors();
  await saveLocalMirrors([signal, ...local].slice(0, 50));

  const sb = getSupabase();
  if (!sb) return { ok: true, signal };

  try {
    const { error } = await sb.from('mirror_signals').upsert({
      id: signal.id,
      ea_id: signal.eaId,
      ea_name: signal.eaName,
      symbol: signal.symbol,
      direction: signal.direction,
      mentor_email: signal.mentorEmail,
      lot_size: signal.lotSize,
      note: signal.note,
      created_at: signal.createdAt,
    });
    if (error) return { ok: false, signal, error: error.message };
    return { ok: true, signal };
  } catch (err) {
    return {
      ok: false,
      signal,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function fetchRecentMirrorForEa(
  eaId: string,
  sinceMs = 10 * 60 * 1000,
): Promise<MirrorSignal[]> {
  if (!eaId) return [];
  const sinceIso = new Date(Date.now() - sinceMs).toISOString();
  const local = (await loadLocalMirrors()).filter(
    (m) => m.eaId === eaId && m.createdAt >= sinceIso,
  );

  const sb = getSupabase();
  if (!sb) return local;

  try {
    const { data, error } = await sb
      .from('mirror_signals')
      .select('*')
      .eq('ea_id', eaId)
      .gte('created_at', sinceIso)
      .order('created_at', { ascending: false })
      .limit(10);
    if (error || !data) return local;
    const remote = data.map((r) => mirrorFromRow(r as Record<string, unknown>));
    const byId = new Map<string, MirrorSignal>();
    for (const m of local) byId.set(m.id, m);
    for (const m of remote) byId.set(m.id, m);
    return [...byId.values()].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
  } catch {
    return local;
  }
}

export async function markMirrorSeen(id: string): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(SEEN_MIRROR_KEY);
    const set = new Set<string>(raw ? (JSON.parse(raw) as string[]) : []);
    set.add(id);
    await AsyncStorage.setItem(
      SEEN_MIRROR_KEY,
      JSON.stringify([...set].slice(-200)),
    );
  } catch {
    /* ignore */
  }
}

export async function isMirrorSeen(id: string): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(SEEN_MIRROR_KEY);
    if (!raw) return false;
    const arr = JSON.parse(raw) as string[];
    return Array.isArray(arr) && arr.includes(id);
  } catch {
    return false;
  }
}

/** Best-effort parse of headlines like `nfp buy xauusd`. */
export function parseDirectionHeadline(raw: string): {
  direction?: SignalEvent['direction'];
  symbol?: string;
} {
  const parts = String(raw || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  let direction: SignalEvent['direction'] | undefined;
  let symbol: string | undefined;
  for (const p of parts) {
    const low = p.toLowerCase();
    if (!direction && (low === 'buy' || low === 'long')) direction = 'buy';
    else if (!direction && (low === 'sell' || low === 'short'))
      direction = 'sell';
    else if (!direction && (low === 'watch' || low === 'news'))
      direction = low as SignalEvent['direction'];
    else if (
      !symbol &&
      /^[A-Za-z]{3,}[A-Za-z0-9]*$/.test(p) &&
      !/^(nfp|cpi|fomc|ecb|fed|usd|bias|long|short)$/i.test(p)
    ) {
      // Prefer classic FX/metal tickers (6–8 letters) when present.
      if (p.length >= 6 || /usd|xau|xag|btc|eth/i.test(p)) {
        symbol = p.toUpperCase();
      }
    }
  }
  // Last token often is the symbol in `nfp buy xauusd`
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
