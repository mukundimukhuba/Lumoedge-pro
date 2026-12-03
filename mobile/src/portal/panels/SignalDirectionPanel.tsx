import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useAppState } from '../../AppState';
import {
  listUpcomingSignalEvents,
  parseDirectionHeadline,
  publishSignalEvent,
  type SignalEvent,
} from '../data/signalsApi';
import { scopeCatalogForMentor } from '../mentorScope';

const ACCENT = '#7C5CFF';

const DIRS: SignalEvent['direction'][] = ['buy', 'sell', 'watch', 'news'];

function defaultStartsAt() {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  return d.toISOString().slice(0, 16);
}

export function SignalDirectionPanel() {
  const { mentor, eas } = useAppState();
  const myEas = useMemo(
    () => scopeCatalogForMentor(eas, [], mentor?.email).eas,
    [eas, mentor?.email],
  );
  const [title, setTitle] = useState('');
  const [direction, setDirection] = useState<SignalEvent['direction']>('buy');
  const [symbol, setSymbol] = useState('');
  const [eaId, setEaId] = useState(myEas[0]?.id || '');
  const [startsAt, setStartsAt] = useState(defaultStartsAt());
  const [note, setNote] = useState('');
  const [events, setEvents] = useState<SignalEvent[]>([]);
  const [flash, setFlash] = useState('');
  const [flashErr, setFlashErr] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setEvents(await listUpcomingSignalEvents());
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!myEas.some((e) => e.id === eaId)) {
      setEaId(myEas[0]?.id || '');
    }
  }, [myEas, eaId]);

  const activeEa = myEas.find((e) => e.id === eaId) || myEas[0];

  const onTitleChange = (text: string) => {
    setTitle(text);
    const parsed = parseDirectionHeadline(text);
    if (parsed.direction) setDirection(parsed.direction);
    if (parsed.symbol) setSymbol(parsed.symbol);
  };

  const onPublish = async () => {
    setFlash('');
    setFlashErr(false);
    if (!title.trim()) {
      setFlashErr(true);
      setFlash('Write a direction message, e.g. nfp buy xauusd');
      return;
    }
    if (!activeEa) {
      setFlashErr(true);
      setFlash('Choose which EA this direction goes to (create one under Manage EAs).');
      return;
    }
    const iso = new Date(startsAt).toISOString();
    if (Number.isNaN(Date.parse(iso))) {
      setFlashErr(true);
      setFlash('Enter a valid start time (YYYY-MM-DDTHH:mm)');
      return;
    }
    if (!mentor?.email) {
      setFlashErr(true);
      setFlash('Sign in again to publish directions.');
      return;
    }

    setBusy(true);
    try {
      const res = await publishSignalEvent({
        title: title.trim(),
        direction,
        symbol: symbol.trim() || undefined,
        startsAt: iso,
        note: note.trim() || undefined,
        publishedByEmail: mentor.email,
        eaId: activeEa.id,
        eaName: activeEa.name,
      });
      if (!res.ok) {
        setFlashErr(true);
        setFlash(res.error || 'Publish failed');
      } else {
        setFlashErr(false);
        setFlash(
          `Published to calendar · ${activeEa.name}${
            symbol.trim() ? ` · ${symbol.trim().toUpperCase()}` : ''
          }. Students see it on Events Calendar / the floating events orb.`,
        );
        setTitle('');
        setNote('');
        await load();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={styles.wrap}>
      <Text style={styles.hint}>
        Write a direction (e.g. nfp buy xauusd), add details, choose which of
        your EAs it goes to, then publish — it appears on the shared events
        calendar for everyone.
      </Text>

      <View style={styles.card}>
        <Text style={styles.h2}>New direction</Text>
        <Text style={styles.label}>MESSAGE</Text>
        <TextInput
          style={styles.input}
          value={title}
          onChangeText={onTitleChange}
          placeholder="e.g. nfp buy xauusd"
          placeholderTextColor="#6B7280"
        />
        <Text style={styles.label}>DETAILS / EXPLANATION</Text>
        <TextInput
          style={[styles.input, styles.multiline]}
          value={note}
          onChangeText={setNote}
          placeholder="Why this bias, levels, timing…"
          placeholderTextColor="#6B7280"
          multiline
          textAlignVertical="top"
        />
        <Text style={styles.label}>DIRECTION</Text>
        <View style={styles.chips}>
          {DIRS.map((d) => {
            const on = direction === d;
            return (
              <Pressable
                key={d}
                onPress={() => setDirection(d)}
                style={[styles.chip, on && styles.chipOn]}
              >
                <Text style={[styles.chipText, on && styles.chipTextOn]}>
                  {d.toUpperCase()}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <Text style={styles.label}>SYMBOL</Text>
        <TextInput
          style={styles.input}
          value={symbol}
          onChangeText={setSymbol}
          autoCapitalize="characters"
          placeholder="XAUUSD"
          placeholderTextColor="#6B7280"
        />
        <Text style={styles.label}>EA (YOUR CREATED ROBOTS)</Text>
        {myEas.length === 0 ? (
          <Text style={styles.warn}>
            Create a robot under Manage EAs first, then pick it here.
          </Text>
        ) : (
          <View style={styles.chips}>
            {myEas.map((ea) => {
              const on = ea.id === (activeEa?.id || '');
              return (
                <Pressable
                  key={ea.id}
                  onPress={() => setEaId(ea.id)}
                  style={[styles.chip, on && styles.chipOn]}
                >
                  <Text style={[styles.chipText, on && styles.chipTextOn]}>
                    {ea.name}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        )}
        <Text style={styles.label}>STARTS AT (local ISO)</Text>
        <TextInput
          style={styles.input}
          value={startsAt}
          onChangeText={setStartsAt}
          placeholder="2026-11-22T15:00"
          placeholderTextColor="#6B7280"
          autoCapitalize="none"
        />
        <Pressable
          style={[styles.publish, busy && { opacity: 0.6 }]}
          onPress={() => void onPublish()}
          disabled={busy}
        >
          <Text style={styles.publishText}>
            {busy ? 'PUBLISHING…' : 'PUBLISH TO CALENDAR'}
          </Text>
        </Pressable>
        {flash ? (
          <Text style={flashErr ? styles.err : styles.ok}>{flash}</Text>
        ) : null}
      </View>

      <View style={styles.card}>
        <Text style={styles.h2}>Upcoming calendar signals</Text>
        {events.length === 0 ? (
          <Text style={styles.meta}>No upcoming events yet.</Text>
        ) : (
          events.map((e) => (
            <View key={e.id} style={styles.eventRow}>
              <Text style={styles.eventTitle}>{e.title}</Text>
              <Text style={styles.meta}>
                {e.direction.toUpperCase()}
                {e.symbol ? ` · ${e.symbol}` : ''}
                {e.eaName ? ` · ${e.eaName}` : ''} ·{' '}
                {new Date(e.startsAt).toLocaleString()}
              </Text>
              {e.note ? <Text style={styles.meta}>{e.note}</Text> : null}
            </View>
          ))
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 12, marginTop: 8 },
  hint: { color: '#9CA3AF', fontSize: 12, lineHeight: 17 },
  card: {
    backgroundColor: 'rgba(12, 16, 28, 0.78)',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(94, 200, 255, 0.28)',
    padding: 12,
    gap: 8,
  },
  h2: { color: '#fff', fontWeight: '800', fontSize: 16 },
  label: {
    color: '#9CA3AF',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.7,
  },
  input: {
    borderWidth: 1,
    borderColor: '#374151',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: '#fff',
    backgroundColor: '#0B0E14',
    fontSize: 16, // iOS Safari zooms inputs under 16px
  },
  multiline: { minHeight: 72 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    borderWidth: 1,
    borderColor: '#374151',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  chipOn: {
    borderColor: ACCENT,
    backgroundColor: 'rgba(124,92,255,0.25)',
  },
  chipText: { color: '#E5E7EB', fontWeight: '600', fontSize: 12 },
  chipTextOn: { color: '#fff' },
  publish: {
    borderRadius: 12,
    backgroundColor: ACCENT,
    paddingVertical: 14,
    alignItems: 'center',
  },
  publishText: {
    color: '#fff',
    fontWeight: '900',
    fontSize: 13,
    letterSpacing: 0.4,
  },
  ok: { color: '#86EFAC', fontSize: 13 },
  err: { color: '#FCA5A5', fontSize: 13 },
  warn: { color: '#FCA5A5', fontSize: 13, lineHeight: 18 },
  meta: { color: '#9CA3AF', fontSize: 12 },
  eventRow: {
    gap: 2,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#1F2937',
  },
  eventTitle: { color: '#fff', fontWeight: '700', fontSize: 14 },
});
