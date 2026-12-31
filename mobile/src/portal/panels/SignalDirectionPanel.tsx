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
  deleteSignalEvent,
  listUpcomingSignalEvents,
  parseDirectionHeadline,
  publishSignalEvent,
  updateSignalEvent,
  type SignalEvent,
} from '../data/signalsApi';
import { isSuperAdminEmail, scopeCatalogForMentor } from '../mentorScope';

const ACCENT = '#7C5CFF';

const DIRS: SignalEvent['direction'][] = ['buy', 'sell', 'watch', 'news'];

function pad2(n: number) {
  return String(n).padStart(2, '0');
}

/** Local wall-clock ISO without timezone (YYYY-MM-DDTHH:mm). */
function toLocalIsoMinute(d: Date) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function defaultStartsAt() {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  return toLocalIsoMinute(d);
}

function startsAtToLocalInput(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return defaultStartsAt();
  return toLocalIsoMinute(d);
}

export function SignalDirectionPanel() {
  const { mentor, eas } = useAppState();
  const myEas = useMemo(
    () => scopeCatalogForMentor(eas, [], mentor?.email).eas,
    [eas, mentor?.email],
  );
  const isSa = isSuperAdminEmail(mentor?.email);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [direction, setDirection] = useState<SignalEvent['direction']>('buy');
  const [symbol, setSymbol] = useState('');
  const [eaId, setEaId] = useState('');
  /** Keep EA attached when editing a signal whose EA isn’t in this mentor’s catalog. */
  const [foreignEa, setForeignEa] = useState<{
    id: string;
    name?: string | null;
  } | null>(null);
  const [startsAt, setStartsAt] = useState(defaultStartsAt());
  const [note, setNote] = useState('');
  const [events, setEvents] = useState<SignalEvent[]>([]);
  const [flash, setFlash] = useState('');
  const [flashErr, setFlashErr] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setEvents(
      await listUpcomingSignalEvents({
        eaIds: myEas.map((e) => e.id),
        viewerEmail: mentor?.email || undefined,
        includeAll: isSa,
      }),
    );
  }, [myEas, mentor?.email, isSa]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (eaId && !myEas.some((e) => e.id === eaId)) {
      setEaId('');
    }
  }, [myEas, eaId]);

  const activeEa = myEas.find((e) => e.id === eaId);

  const resetForm = () => {
    setEditingId(null);
    setTitle('');
    setDirection('buy');
    setSymbol('');
    setEaId('');
    setForeignEa(null);
    setStartsAt(defaultStartsAt());
    setNote('');
  };

  const onTitleChange = (text: string) => {
    setTitle(text);
    const parsed = parseDirectionHeadline(text);
    if (parsed.direction) setDirection(parsed.direction);
    if (parsed.symbol) setSymbol(parsed.symbol);
  };

  const beginEdit = (e: SignalEvent) => {
    setEditingId(e.id);
    setTitle(e.title);
    setDirection(e.direction);
    setSymbol(e.symbol || '');
    if (e.eaId && myEas.some((x) => x.id === e.eaId)) {
      setEaId(e.eaId);
      setForeignEa(null);
    } else if (e.eaId) {
      setEaId('');
      setForeignEa({ id: e.eaId, name: e.eaName });
    } else {
      setEaId('');
      setForeignEa(null);
    }
    setStartsAt(startsAtToLocalInput(e.startsAt));
    setNote(e.note || '');
    setFlash('');
    setFlashErr(false);
  };

  const onSave = async () => {
    setFlash('');
    setFlashErr(false);
    if (!title.trim()) {
      setFlashErr(true);
      setFlash('Write a direction message, e.g. nfp buy xauusd');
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
      const resolvedEaId = activeEa?.id || foreignEa?.id;
      const resolvedEaName = activeEa?.name || foreignEa?.name || undefined;
      const payload = {
        title: title.trim(),
        direction,
        symbol: symbol.trim() || undefined,
        startsAt: iso,
        note: note.trim() || undefined,
        publishedByEmail: mentor.email,
        eaId: resolvedEaId,
        eaName: resolvedEaName,
      };

      const res = editingId
        ? await updateSignalEvent({
            id: editingId,
            ...payload,
            clearEa: !resolvedEaId,
          })
        : await publishSignalEvent(payload);

      if (!res.ok) {
        setFlashErr(true);
        setFlash(res.error || (editingId ? 'Update failed' : 'Publish failed'));
      } else {
        setFlashErr(false);
        setFlash(
          editingId
            ? `Updated · linked students see it on the Upcoming events orb.`
            : `Published · ${
                resolvedEaName ? resolvedEaName + ' · ' : ''
              }${
                resolvedEaId
                  ? 'students with that EA see it on Upcoming events.'
                  : 'broadcast to Upcoming events (no EA filter).'
              }`,
        );
        resetForm();
        await load();
      }
    } finally {
      setBusy(false);
    }
  };

  const onDelete = async (e: SignalEvent) => {
    if (!mentor?.email) {
      setFlashErr(true);
      setFlash('Sign in again to delete directions.');
      return;
    }
    setBusy(true);
    setFlash('');
    setFlashErr(false);
    try {
      const res = await deleteSignalEvent({
        id: e.id,
        publishedByEmail: mentor.email,
      });
      if (!res.ok) {
        setFlashErr(true);
        setFlash(res.error || 'Delete failed');
      } else {
        setFlashErr(false);
        setFlash(`Deleted “${e.title}”.`);
        if (editingId === e.id) resetForm();
        await load();
      }
    } finally {
      setBusy(false);
    }
  };

  const canManage = (e: SignalEvent) => {
    if (!mentor?.email) return false;
    if (isSuperAdminEmail(mentor.email)) return true;
    return Boolean(
      e.publishedByEmail &&
        e.publishedByEmail.trim().toLowerCase() ===
          mentor.email.trim().toLowerCase(),
    );
  };

  return (
    <View style={styles.wrap}>
      <Text style={styles.hint}>
        Write a direction (e.g. nfp buy xauusd), add details, optionally pick
        one of your EAs, then publish — EA-tagged directions only appear in
        Upcoming events for students who have that EA. Leave EA empty to
        broadcast. Approved mentors can publish; edit or delete your own
        signals below.
      </Text>

      <View style={styles.card}>
        <Text style={styles.h2}>
          {editingId ? 'Edit direction' : 'New direction'}
        </Text>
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
        <Text style={styles.label}>EA (OPTIONAL — YOUR ROBOTS)</Text>
        {myEas.length === 0 ? (
          <Text style={styles.meta}>
            No owned EAs yet — you can still publish. Create robots under Manage
            EAs to attach one.
          </Text>
        ) : (
          <View style={styles.chips}>
            <Pressable
              onPress={() => {
                setEaId('');
                setForeignEa(null);
              }}
              style={[
                styles.chip,
                !activeEa && !foreignEa && styles.chipOn,
              ]}
            >
              <Text
                style={[
                  styles.chipText,
                  !activeEa && !foreignEa && styles.chipTextOn,
                ]}
              >
                NONE
              </Text>
            </Pressable>
            {foreignEa ? (
              <Pressable
                onPress={() => setEaId('')}
                style={[styles.chip, !activeEa && styles.chipOn]}
              >
                <Text
                  style={[styles.chipText, !activeEa && styles.chipTextOn]}
                >
                  {foreignEa.name || foreignEa.id}
                </Text>
              </Pressable>
            ) : null}
            {myEas.map((ea) => {
              const on = ea.id === (activeEa?.id || '');
              return (
                <Pressable
                  key={ea.id}
                  onPress={() => {
                    setEaId(ea.id);
                    setForeignEa(null);
                  }}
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
        <Text style={styles.label}>STARTS AT (local YYYY-MM-DDTHH:mm)</Text>
        <TextInput
          style={styles.input}
          value={startsAt}
          onChangeText={setStartsAt}
          placeholder="2026-12-03T15:00"
          placeholderTextColor="#6B7280"
          autoCapitalize="none"
        />
        <View style={styles.rowActions}>
          {editingId ? (
            <Pressable
              style={[styles.secondaryBtn, busy && { opacity: 0.6 }]}
              onPress={resetForm}
              disabled={busy}
            >
              <Text style={styles.secondaryText}>CANCEL</Text>
            </Pressable>
          ) : null}
          <Pressable
            style={[
              styles.publish,
              busy && { opacity: 0.6 },
              editingId ? styles.publishFlex : null,
            ]}
            onPress={() => void onSave()}
            disabled={busy}
          >
            <Text style={styles.publishText}>
              {busy
                ? editingId
                  ? 'SAVING…'
                  : 'PUBLISHING…'
                : editingId
                  ? 'SAVE CHANGES'
                  : 'PUBLISH TO CALENDAR'}
            </Text>
          </Pressable>
        </View>
        {flash ? (
          <Text style={flashErr ? styles.err : styles.ok}>{flash}</Text>
        ) : null}
      </View>

      <View style={styles.card}>
        <Text style={styles.h2}>Upcoming calendar signals</Text>
        <Text style={styles.meta}>
          Your EAs’ directions (scoped like the student Upcoming events popup).
        </Text>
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
              {e.publishedByEmail ? (
                <Text style={styles.meta}>by {e.publishedByEmail}</Text>
              ) : null}
              {canManage(e) ? (
                <View style={styles.eventActions}>
                  <Pressable
                    style={styles.miniBtn}
                    onPress={() => beginEdit(e)}
                    disabled={busy}
                  >
                    <Text style={styles.miniBtnText}>EDIT</Text>
                  </Pressable>
                  <Pressable
                    style={[styles.miniBtn, styles.miniDanger]}
                    onPress={() => void onDelete(e)}
                    disabled={busy}
                  >
                    <Text style={[styles.miniBtnText, styles.miniDangerText]}>
                      DELETE
                    </Text>
                  </Pressable>
                </View>
              ) : null}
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
  rowActions: { flexDirection: 'row', gap: 8, alignItems: 'stretch' },
  publish: {
    borderRadius: 12,
    backgroundColor: ACCENT,
    paddingVertical: 14,
    alignItems: 'center',
    flexGrow: 1,
  },
  publishFlex: { flex: 1 },
  publishText: {
    color: '#fff',
    fontWeight: '900',
    fontSize: 13,
    letterSpacing: 0.4,
  },
  secondaryBtn: {
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#4B5563',
    paddingVertical: 14,
    paddingHorizontal: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryText: {
    color: '#E5E7EB',
    fontWeight: '800',
    fontSize: 12,
    letterSpacing: 0.4,
  },
  ok: { color: '#86EFAC', fontSize: 13 },
  err: { color: '#FCA5A5', fontSize: 13 },
  meta: { color: '#9CA3AF', fontSize: 12 },
  eventRow: {
    gap: 2,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#1F2937',
  },
  eventTitle: { color: '#fff', fontWeight: '700', fontSize: 14 },
  eventActions: { flexDirection: 'row', gap: 8, marginTop: 8 },
  miniBtn: {
    borderWidth: 1,
    borderColor: '#4B5563',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  miniDanger: { borderColor: '#7F1D1D' },
  miniBtnText: {
    color: '#E5E7EB',
    fontWeight: '800',
    fontSize: 11,
    letterSpacing: 0.4,
  },
  miniDangerText: { color: '#FCA5A5' },
});
