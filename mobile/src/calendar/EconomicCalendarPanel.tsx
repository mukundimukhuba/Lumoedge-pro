import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  fetchEconomicCalendar,
  type EconomicEvent,
  type EventStatus,
} from './economicCalendarApi';
import type { SignalEvent } from '../portal/data/signalsApi';

type ViewMode = 'dates' | 'days';
type FilterMode = 'all' | 'high' | 'upcoming';

const BASE = {
  white: '#FFFFFF',
  muted: '#9A9A9A',
  green: '#00FF00',
  red: '#FF3B3B',
  amber: '#F5A623',
};

function hexToRgba(hex: string, alpha: number) {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(full, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}

function impactColor(impact: string) {
  if (impact === 'High') return BASE.red;
  if (impact === 'Medium') return BASE.amber;
  return BASE.muted;
}

function statusColor(status: EventStatus, accent: string) {
  if (status === 'PRE-EVENT SIGNAL') return accent;
  if (status === 'UPDATED SIGNAL') return BASE.green;
  if (status === 'RELEASED') return BASE.muted;
  return BASE.white;
}

function formatEventTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function calendarDayOf(iso: string, month: Date): number | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  if (
    d.getFullYear() !== month.getFullYear() ||
    d.getMonth() !== month.getMonth()
  ) {
    return null;
  }
  return d.getDate();
}

function Chip({
  label,
  active,
  accent,
  onPress,
}: {
  label: string;
  active: boolean;
  accent: string;
  onPress: () => void;
}) {
  return (
    <Pressable
      onPress={onPress}
      style={[
        styles.chip,
        {
          borderColor: active ? accent : 'rgba(255,255,255,0.18)',
          backgroundColor: active
            ? hexToRgba(accent, 0.22)
            : 'rgba(0,0,0,0.35)',
        },
      ]}
    >
      <Text
        style={[
          styles.chipText,
          { color: active ? BASE.white : BASE.muted },
        ]}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function SignalCard({
  event,
  accent,
}: {
  event: EconomicEvent;
  accent: string;
}) {
  const signal = event.signal;
  const buy = signal?.direction === 'buy';
  const pulse = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!signal) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 900,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, {
          toValue: 0,
          duration: 900,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, signal]);

  const barOpacity = pulse.interpolate({
    inputRange: [0, 1],
    outputRange: [0.35, 1],
  });

  if (!signal) return null;

  return (
    <View
      style={[
        styles.signalCard,
        {
          borderColor: buy ? BASE.green : BASE.red,
        },
      ]}
    >
      <Animated.View
        style={[
          styles.signalPulseBar,
          {
            backgroundColor: buy ? BASE.green : BASE.red,
            opacity: barOpacity,
          },
        ]}
      />
      <Text style={[styles.signalBrand, { color: accent }]}>
        {signal.brand}
      </Text>
      <View style={styles.signalHead}>
        <Text style={styles.signalPair}>{signal.pair}</Text>
        <Text
          style={[
            styles.signalDir,
            { color: buy ? BASE.green : BASE.red },
          ]}
        >
          {signal.direction.toUpperCase()}
        </Text>
      </View>
      <Text style={styles.signalMeta}>{signal.biasLabel}</Text>
      <Text style={styles.eventTitle}>{signal.eventName}</Text>
      <Text style={styles.signalScenario}>{signal.expectedScenario}</Text>
      <Text style={styles.settingsHint}>{signal.reason}</Text>
      {(event.forecast || event.previous || event.actual) && (
        <Text style={styles.figures}>
          {event.previous ? `Prev ${event.previous}` : null}
          {event.previous && event.forecast ? ' · ' : null}
          {event.forecast ? `Fcst ${event.forecast}` : null}
          {(event.previous || event.forecast) && event.actual ? ' · ' : null}
          {event.actual ? `Act ${event.actual}` : null}
        </Text>
      )}
      <Text style={styles.risk}>{signal.riskWarning}</Text>
    </View>
  );
}

function EventCard({
  event,
  accent,
  showSignal,
}: {
  event: EconomicEvent;
  accent: string;
  showSignal: boolean;
}) {
  return (
    <View style={[styles.eventRow, { borderColor: accent }]}>
      <View style={styles.eventTop}>
        <Text style={styles.flag}>{event.flag}</Text>
        <View style={{ flex: 1 }}>
          <Text style={styles.eventTitle}>{event.title}</Text>
          <Text style={styles.eventTime}>
            {event.currency} · {event.dateLabel} · {event.timeSast}
          </Text>
        </View>
        <View style={styles.badges}>
          <Text
            style={[
              styles.impactBadge,
              { color: impactColor(event.impact) },
            ]}
          >
            {event.impact.toUpperCase()}
          </Text>
          <Text
            style={[
              styles.statusBadge,
              { color: statusColor(event.status, accent) },
            ]}
          >
            {event.status}
          </Text>
        </View>
      </View>
      {(event.forecast || event.previous) && !event.signal ? (
        <Text style={styles.figures}>
          {event.previous ? `Prev ${event.previous}` : ''}
          {event.previous && event.forecast ? ' · ' : ''}
          {event.forecast ? `Fcst ${event.forecast}` : ''}
          {event.actual ? ` · Act ${event.actual}` : ''}
        </Text>
      ) : null}
      {showSignal && event.signal ? (
        <View style={{ marginTop: 10 }}>
          <SignalCard event={event} accent={accent} />
        </View>
      ) : null}
    </View>
  );
}

export function EconomicCalendarPanel({
  accent,
  calMonth,
  pickedDay,
  setPickedDay,
  mentorEvents,
}: {
  accent: string;
  calMonth: Date;
  pickedDay: number | null;
  setPickedDay: (day: number | null) => void;
  mentorEvents: SignalEvent[];
}) {
  const [view, setView] = useState<ViewMode>('days');
  const [filter, setFilter] = useState<FilterMode>('upcoming');
  const [events, setEvents] = useState<EconomicEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [meta, setMeta] = useState<string>('');
  const fade = useRef(new Animated.Value(0)).current;

  const load = useCallback(async () => {
    try {
      const payload = await fetchEconomicCalendar({ month: calMonth });
      if (!payload.ok && !payload.events.length) {
        setError(payload.error || 'Could not load calendar');
      } else {
        setError(null);
      }
      setEvents(payload.events || []);
      const bits = [
        payload.source ? `feed ${payload.source}` : null,
        payload.includedNextMonth ? 'incl. next month' : null,
        typeof payload.signalCount === 'number'
          ? `${payload.signalCount} signals`
          : null,
      ].filter(Boolean);
      setMeta(bits.join(' · '));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Calendar failed');
    } finally {
      setLoading(false);
    }
  }, [calMonth]);

  useEffect(() => {
    void load();
    const iv = setInterval(() => void load(), 60_000);
    return () => clearInterval(iv);
  }, [load]);

  useEffect(() => {
    fade.setValue(0);
    Animated.timing(fade, {
      toValue: 1,
      duration: 420,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [view, filter, fade]);

  const nowMs = Date.now();

  const filtered = useMemo(() => {
    let rows = [...events];
    if (filter === 'high') {
      rows = rows.filter((e) => e.impact === 'High');
    } else if (filter === 'upcoming') {
      // Keep pre-event signal cards visible until release time.
      rows = rows.filter(
        (e) =>
          e.startsAtMs >= nowMs ||
          e.status === 'PRE-EVENT SIGNAL' ||
          e.status === 'UPDATED SIGNAL',
      );
    }
    return rows.sort((a, b) => a.startsAtMs - b.startsAtMs);
  }, [events, filter, nowMs]);

  const monthLabel = calMonth.toLocaleString('en', {
    month: 'long',
    year: 'numeric',
  });
  const daysInMonth = new Date(
    calMonth.getFullYear(),
    calMonth.getMonth() + 1,
    0,
  ).getDate();
  const startPad = new Date(
    calMonth.getFullYear(),
    calMonth.getMonth(),
    1,
  ).getDay();

  const monthEventDays = useMemo(() => {
    const days = new Set<number>();
    for (const e of events) {
      const day = calendarDayOf(e.startsAt, calMonth);
      if (day != null) days.add(day);
    }
    for (const e of mentorEvents) {
      const day = calendarDayOf(e.startsAt, calMonth);
      if (day != null) days.add(day);
    }
    return days;
  }, [events, mentorEvents, calMonth]);

  const dayEconomic = useMemo(() => {
    if (pickedDay == null) return [] as EconomicEvent[];
    return filtered.filter(
      (e) => calendarDayOf(e.startsAt, calMonth) === pickedDay,
    );
  }, [filtered, calMonth, pickedDay]);

  const dayMentors = useMemo(() => {
    if (pickedDay == null) return [] as SignalEvent[];
    return mentorEvents.filter(
      (e) => calendarDayOf(e.startsAt, calMonth) === pickedDay,
    );
  }, [mentorEvents, calMonth, pickedDay]);

  const signalEvents = useMemo(
    () =>
      filtered.filter(
        (e) =>
          e.signal &&
          (e.status === 'PRE-EVENT SIGNAL' ||
            e.status === 'UPDATED SIGNAL' ||
            (e.status === 'UPCOMING' && e.signal)),
      ),
    [filtered],
  );

  return (
    <Animated.View style={{ gap: 12, opacity: fade }}>
      <Text style={styles.monthLabel}>{monthLabel}</Text>
      <Text style={styles.settingsHint}>
        Live economic releases (SAST) + Lumoedge Pro XAUUSD pre-event bias.
        {meta ? ` · ${meta}` : ''}
      </Text>

      <View style={styles.chipRow}>
        <Chip
          label="dates"
          active={view === 'dates'}
          accent={accent}
          onPress={() => setView('dates')}
        />
        <Chip
          label="days"
          active={view === 'days'}
          accent={accent}
          onPress={() => setView('days')}
        />
      </View>

      <View style={styles.chipRow}>
        <Chip
          label="all"
          active={filter === 'all'}
          accent={accent}
          onPress={() => setFilter('all')}
        />
        <Chip
          label="high impact"
          active={filter === 'high'}
          accent={accent}
          onPress={() => setFilter('high')}
        />
        <Chip
          label="upcoming"
          active={filter === 'upcoming'}
          accent={accent}
          onPress={() => setFilter('upcoming')}
        />
      </View>

      {loading ? (
        <Text style={styles.settingsHint}>loading calendar…</Text>
      ) : null}
      {error ? <Text style={styles.errorText}>{error}</Text> : null}

      {view === 'dates' ? (
        <>
          <View style={styles.weekHeader}>
            {['s', 'm', 't', 'w', 't', 'f', 's'].map((d, i) => (
              <Text key={`${d}-${i}`} style={styles.weekDay}>
                {d}
              </Text>
            ))}
          </View>
          <View style={styles.calGrid}>
            {Array.from({ length: startPad }).map((_, i) => (
              <View key={`pad-${i}`} style={styles.calCell} />
            ))}
            {Array.from({ length: daysInMonth }, (_, i) => i + 1).map((day) => {
              const has = monthEventDays.has(day);
              const on = pickedDay === day;
              return (
                <Pressable
                  key={day}
                  onPress={() => setPickedDay(day)}
                  style={[
                    styles.calCell,
                    styles.calDay,
                    on && {
                      borderColor: accent,
                      backgroundColor: hexToRgba(accent, 0.25),
                    },
                  ]}
                >
                  <Text
                    style={[
                      styles.calDayText,
                      on && { color: BASE.white, fontWeight: '700' },
                    ]}
                  >
                    {day}
                  </Text>
                  {has ? (
                    <View
                      style={[styles.calDot, { backgroundColor: accent }]}
                    />
                  ) : null}
                </Pressable>
              );
            })}
          </View>

          <Text style={styles.sectionLabel}>
            {pickedDay ? `day ${pickedDay}` : 'pick a day'}
          </Text>

          {dayEconomic.length ? (
            dayEconomic.map((e) => (
              <EventCard
                key={e.id}
                event={e}
                accent={accent}
                showSignal
              />
            ))
          ) : (
            <Text style={styles.settingsHint}>
              no economic releases this day
            </Text>
          )}

          {dayMentors.length ? (
            <>
              <Text style={[styles.sectionLabel, { marginTop: 4 }]}>
                mentor directions
              </Text>
              {dayMentors.map((e) => (
                <View
                  key={e.id}
                  style={[styles.eventRow, { borderColor: accent }]}
                >
                  <Text style={styles.eventTitle}>{e.title}</Text>
                  <Text style={styles.eventTime}>
                    {e.direction.toUpperCase()}
                    {e.symbol ? ` · ${e.symbol}` : ''}
                    {e.eaName ? ` · ${e.eaName}` : ''} ·{' '}
                    {formatEventTime(e.startsAt)}
                  </Text>
                  {e.note ? (
                    <Text style={styles.settingsHint}>{e.note}</Text>
                  ) : null}
                </View>
              ))}
            </>
          ) : null}
        </>
      ) : (
        <>
          {signalEvents.length ? (
            <>
              <Text style={styles.sectionLabel}>lumoedge pro signals</Text>
              {signalEvents.map((e) => (
                <SignalCard key={`sig-${e.id}`} event={e} accent={accent} />
              ))}
            </>
          ) : null}

          <Text style={styles.sectionLabel}>
            {filter === 'upcoming'
              ? 'upcoming releases'
              : filter === 'high'
                ? 'high impact'
                : 'all releases'}
          </Text>

          {filtered.length ? (
            filtered.map((e) => (
              <EventCard
                key={e.id}
                event={e}
                accent={accent}
                showSignal={false}
              />
            ))
          ) : (
            <Text style={styles.settingsHint}>
              no matching events in this window
            </Text>
          )}
        </>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  monthLabel: {
    color: BASE.white,
    fontSize: 16,
    fontWeight: '700',
    textTransform: 'lowercase',
  },
  settingsHint: { color: BASE.muted, fontSize: 12, lineHeight: 16 },
  sectionLabel: {
    color: BASE.white,
    fontSize: 13,
    fontWeight: '700',
    textTransform: 'lowercase',
    letterSpacing: 0.4,
  },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  chipText: { color: BASE.white, fontSize: 12, fontWeight: '600' },
  weekHeader: { flexDirection: 'row' },
  weekDay: {
    width: '14.2857%',
    textAlign: 'center',
    color: BASE.muted,
    fontSize: 11,
    textTransform: 'lowercase',
  },
  calGrid: { flexDirection: 'row', flexWrap: 'wrap' },
  calCell: {
    width: '14.2857%',
    aspectRatio: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  calDay: {
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  calDayText: { color: BASE.muted, fontSize: 13 },
  calDot: {
    width: 4,
    height: 4,
    borderRadius: 2,
    marginTop: 2,
  },
  eventRow: {
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    backgroundColor: 'rgba(0,0,0,0.35)',
    gap: 4,
  },
  eventTop: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  flag: { fontSize: 22, marginTop: 2 },
  eventTitle: { color: BASE.white, fontWeight: '700', fontSize: 14 },
  eventTime: { color: BASE.muted, marginTop: 4, fontSize: 12 },
  badges: { alignItems: 'flex-end', gap: 4 },
  impactBadge: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  statusBadge: {
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.3,
    textAlign: 'right',
    maxWidth: 92,
  },
  figures: { color: BASE.muted, fontSize: 11, marginTop: 4 },
  signalCard: {
    borderWidth: 1.5,
    borderRadius: 12,
    padding: 12,
    backgroundColor: 'rgba(0,0,0,0.45)',
    gap: 4,
    overflow: 'hidden',
  },
  signalPulseBar: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    width: 3,
  },
  signalBrand: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.2,
  },
  signalHead: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  signalPair: {
    color: BASE.white,
    fontSize: 18,
    fontWeight: '800',
  },
  signalDir: {
    fontSize: 16,
    fontWeight: '900',
    letterSpacing: 1,
  },
  signalMeta: {
    color: BASE.muted,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  signalScenario: {
    color: BASE.white,
    fontSize: 13,
    marginTop: 2,
  },
  risk: {
    color: BASE.amber,
    fontSize: 11,
    marginTop: 6,
    lineHeight: 15,
  },
  errorText: { color: BASE.red, fontSize: 12 },
});
