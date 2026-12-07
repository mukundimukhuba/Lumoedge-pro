import { LinearGradient } from 'expo-linear-gradient';
import * as ImagePicker from 'expo-image-picker';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppState } from './AppState';
import { EaBlurWallpaper } from './EaBlurWallpaper';
import { EdgesBottomDock } from './EdgesBottomDock';
import { popToHome } from './navPush';
import { loadMt5Token } from './brokers/mt5Token';
import { preserveBrokerSymbol } from './brokers/symbolMeta';
import {
  isScanReadinessFailure,
  normalizeScanResult,
  postChartScan,
} from './scan/api';
import {
  executeChartTrades,
  hintSymbolsFromQuotes,
  resolveOrderSymbol,
} from './scan/executeChartTrades';
import {
  DEFAULT_SCANS_PER_DAY,
  MAX_SCAN_HISTORY,
  emptyScannerState,
  johannesburgDayKey,
  loadScannerState,
  msUntilJohannesburgMidnight,
  saveScannerState,
  type PersistedHistoryEntry,
} from './scan/scannerPersist';
import {
  EXECUTE_MIN_ACCURACY,
  MAX_AUTO_TRADES,
  SKIP_REASON,
  buildTpLadder,
  clampLot,
  clampTrades,
  evaluateAutoTradeGate,
  formatPrice,
  formatSkipReasons,
  strategyBlurb,
  type Side,
} from './scan/strategy';
import {
  assetToChartDataUrl,
  normalizeChartScanImage,
} from './scan/chartImage';

const BASE = {
  black: '#000000',
  white: '#FFFFFF',
  muted: '#8B8B8B',
  dim: '#5C5C5C',
  panel: 'rgba(10, 10, 10, 0.94)',
  green: '#00C853',
};

/** Match OCR text only — never used as UI defaults. */
const TF_PATTERN = /\b(M1|M5|M15|M30|H1|H4|D1|W1|MN1)\b/i;
const SYM_PATTERN =
  /\b(XAUUSD|XAGUSD|BTCUSD|ETHUSD|NAS100|US30|US500|USTEC|GER30|GER40|DE40|UK100|EURUSD|GBPUSD|USDJPY|AUDUSD|USDCAD|USDCHF|NZDUSD|EURGBP|EURJPY|GBPJPY)(?:[\.\+][A-Za-z0-9]+)?\b/gi;

type EngineStageId = 1 | 2 | 3 | 4 | 5 | 6;
type StageState = 'idle' | 'active' | 'done' | 'error' | 'blocked';

type RadarStatus =
  | 'INITIALISING'
  | 'ANALYSING'
  | 'DETECTING'
  | 'SIGNAL DETECTED'
  | 'NO SIGNAL';

type HistoryEntry = PersistedHistoryEntry;

type OcrResult = {
  symbol: string | null;
  timeframe: string | null;
  raw: string;
};

type ScanOutcome = {
  bias: string;
  confidence: number;
  explanation: string;
  timeframe: string;
  tp: string;
  sl: string;
  entry?: string;
  tps?: string[];
  side?: Side | null;
  entryNum?: number | null;
  stopNum?: number | null;
  tpNums?: number[];
  autoTradeAllowed?: boolean;
  autoTradeReasons?: string[];
  skipReason?: string | null;
  demo?: boolean;
  source?: 'api' | 'local';
  mt5Live?: boolean;
  executeNote?: string | null;
};

const ENGINE_STAGES: {
  id: EngineStageId;
  label: string;
  activeLabel: string;
  hint: string;
}[] = [
  { id: 1, label: 'Capture', activeLabel: 'Capturing', hint: 'Chart in radar' },
  { id: 2, label: 'Reading', activeLabel: 'Reading', hint: 'OCR from image' },
  {
    id: 3,
    label: 'Analyzing',
    activeLabel: 'Analyzing',
    hint: 'Local chart pulse',
  },
  { id: 4, label: 'Match', activeLabel: 'Matching', hint: 'Bias + levels' },
  {
    id: 5,
    label: 'Execute',
    activeLabel: 'Executing',
    hint: 'Needs live engine',
  },
  {
    id: 6,
    label: 'Confirm',
    activeLabel: 'Confirming',
    hint: 'Needs live engine',
  },
];

type EnginePhase =
  | 'idle'
  | 'reading'
  | 'analyzing'
  | 'matching'
  | 'signal'
  | 'blocked'
  | 'error';

function deriveEnginePhase(
  stages: Record<EngineStageId, StageState>,
): { phase: EnginePhase; title: string; detail: string } {
  if (stages[2] === 'error' || stages[3] === 'error' || stages[4] === 'error') {
    return {
      phase: 'error',
      title: 'Pipeline error',
      detail: 'Fix the chart or try again',
    };
  }
  if (stages[2] === 'active') {
    return {
      phase: 'reading',
      title: 'Reading',
      detail: 'Extracting symbol from chart',
    };
  }
  if (stages[3] === 'active') {
    return {
      phase: 'analyzing',
      title: 'Analyzing',
      detail: 'Running sequential chart analysis',
    };
  }
  if (stages[4] === 'active') {
    return {
      phase: 'matching',
      title: 'Matching',
      detail: 'Locking bias and advisory levels',
    };
  }
  if (stages[4] === 'done') {
    if (stages[5] === 'blocked') {
      return {
        phase: 'blocked',
        title: 'No trade',
        detail: 'Scanner preferred SKIP — Auto Open idle',
      };
    }
    if (stages[5] === 'done' || stages[6] === 'done') {
      return {
        phase: 'signal',
        title: 'Trades opened',
        detail: 'OrderSend complete',
      };
    }
    return {
      phase: 'signal',
      title: 'Signal ready',
      detail: 'Buy/Sell ≥70% — Auto Open or confirm execute',
    };
  }
  if (stages[1] === 'done' && stages[2] === 'done') {
    return {
      phase: 'idle',
      title: 'Ready to detect',
      detail: 'Symbol locked — open Scan now to analyze',
    };
  }
  if (stages[1] === 'done') {
    return {
      phase: 'idle',
      title: 'Chart captured',
      detail: 'Waiting for symbol read',
    };
  }
  return {
    phase: 'idle',
    title: 'Idle',
    detail: 'Upload an MT5 chart to start',
  };
}

function hexToRgba(hex: string, alpha: number) {
  const h = hex.replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const n = parseInt(full, 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return `rgba(${r},${g},${b},${alpha})`;
}

export function parseMt5Labels(raw: string): OcrResult {
  // Keep original ticker casing (e.g. XAUUSD.cent); only normalize TF to upper.
  const text = (raw || '').replace(/[|,]/g, ' ');
  const upper = text.toUpperCase();
  const tfMatch = upper.match(TF_PATTERN);
  SYM_PATTERN.lastIndex = 0;
  const symMatch = SYM_PATTERN.exec(text);
  return {
    symbol: symMatch ? preserveBrokerSymbol(symMatch[0]) : null,
    timeframe: tfMatch ? tfMatch[1].toUpperCase() : null,
    raw: raw || '',
  };
}

async function ocrChartImage(uri: string): Promise<OcrResult> {
  const harness = uri.match(/[#&]edgesocr=([A-Za-z0-9.+_]+)\|([A-Za-z0-9]+)/i);
  if (harness) {
    return {
      symbol: preserveBrokerSymbol(harness[1]),
      timeframe: harness[2].toUpperCase(),
      raw: `${harness[1]} ${harness[2]}`,
    };
  }
  // Local OCR needs a DOM-capable runtime (Expo web / Android Chrome).
  // Native APK skips this and relies on vision /api/scan for the symbol.
  const canLocalOcr =
    Platform.OS === 'web' ||
    (typeof document !== 'undefined' && typeof window !== 'undefined');
  if (!canLocalOcr || !String(uri || '').startsWith('data:image/')) {
    return { symbol: null, timeframe: null, raw: '' };
  }
  try {
    const Tesseract = await import('tesseract.js');
    const result = await Tesseract.recognize(uri, 'eng', {
      logger: () => undefined,
    });
    return parseMt5Labels(result.data.text || '');
  } catch {
    return { symbol: null, timeframe: null, raw: '' };
  }
}

function buildExplanation(
  symbol: string,
  timeframe: string,
  bias: string,
  confidence: number,
  lotSize: number,
  trades: number,
  summary?: string,
): string {
  const sizeNote = `${lotSize} lot × ${trades} trade${trades === 1 ? '' : 's'}`;
  const tf = timeframe || 'chart';
  const side = bias.toLowerCase() === 'sell' ? 'sell' : 'buy';
  const base =
    summary ||
    `${symbol} ${tf}: right-edge favors ${bias} (${sizeNote}, ${confidence}%).`;
  return `${base} ${strategyBlurb(side as Side)}`;
}

/**
 * Web file / camera picker. Must:
 * - append the input to the document (Safari ignores detached .click())
 * - resolve on cancel (otherwise `picking` stays true forever → Upload dead)
 * - call .click() synchronously inside the user gesture (no prior await)
 */
function pickWebFile(accept: string, capture?: string): Promise<string | null> {
  if (typeof document === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.display = 'none';
    if (capture) input.setAttribute('capture', capture);

    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      if (input.parentNode) input.parentNode.removeChild(input);
      resolve(value);
    };

    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) {
        finish(null);
        return;
      }
      const reader = new FileReader();
      reader.onloadend = () =>
        finish(String(reader.result || '') || null);
      reader.onerror = () => finish(null);
      reader.readAsDataURL(file);
    };
    input.oncancel = () => finish(null);
    // Some browsers omit `cancel`; unlock via beginPick's timeout instead of
    // a focus race that can resolve(null) while the dialog is still open.
    document.body.appendChild(input);
    input.click();
  });
}

function parsePositive(raw: string, fallback: number, max: number) {
  const n = Number(String(raw).replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(max, Math.round(n * 100) / 100);
}

/** Internal proof chart for ?proof=1 QA — not a product demo mode. */
async function buildProofChartUri(
  symbol: string,
  timeframe: string,
): Promise<string> {
  if (Platform.OS !== 'web' || typeof document === 'undefined') {
    return `data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6aAAAAAElFTkSuQmCC#edgesocr=${symbol}|${timeframe}`;
  }
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 360;
  const ctx = canvas.getContext('2d');
  if (!ctx) return `#edgesocr=${symbol}|${timeframe}`;
  ctx.fillStyle = '#0b0f14';
  ctx.fillRect(0, 0, 640, 360);
  ctx.strokeStyle = '#1f2a36';
  for (let x = 40; x < 640; x += 40) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 360);
    ctx.stroke();
  }
  ctx.strokeStyle = '#c62828';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(40, 260);
  ctx.lineTo(140, 220);
  ctx.lineTo(220, 240);
  ctx.lineTo(320, 160);
  ctx.lineTo(420, 190);
  ctx.lineTo(520, 110);
  ctx.lineTo(600, 140);
  ctx.stroke();
  ctx.fillStyle = '#e8eef5';
  ctx.font = 'bold 28px sans-serif';
  ctx.fillText(`${symbol}, ${timeframe}`, 16, 36);
  ctx.fillStyle = '#8aa0b5';
  ctx.font = '14px sans-serif';
  ctx.fillText('MetaTrader 5', 16, 58);
  return `${canvas.toDataURL('image/png')}#edgesocr=${symbol}|${timeframe}`;
}

/** Live trade engine: only when MT5 is connected (never invent fills). */
function useLiveTradeEngineAvailable(mt5Token: string | null) {
  return Boolean(String(mt5Token || '').trim());
}

/** Stamp OCR symbol/TF onto the image URI so /api/scan always sees them. */
export function stampEdgesOcr(
  uri: string,
  symbol: string | null | undefined,
  timeframe?: string | null,
): string {
  const base = String(uri || '').split('#')[0];
  const sym = String(symbol || '')
    .trim()
    .replace(/\s+/g, '');
  if (!base || !sym) return base || String(uri || '');
  const tf = String(timeframe || 'H1')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  return `${base}#edgesocr=${encodeURIComponent(sym)}|${encodeURIComponent(tf || 'H1')}`;
}

function EdgesRadar({
  accent,
  status,
  size,
  chartUri,
}: {
  accent: string;
  status: RadarStatus;
  size: number;
  chartUri: string | null;
}) {
  const spin = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(0)).current;
  const lock = useRef(new Animated.Value(0.4)).current;
  const busy = status === 'ANALYSING' || status === 'DETECTING';
  const locked = status === 'SIGNAL DETECTED';

  // Web: native driver can stall / flash; use JS driver there.
  const nativeAnim = Platform.OS !== 'web';

  useEffect(() => {
    let cancelled = false;
    let loop: Animated.CompositeAnimation | null = null;
    const start = () => {
      if (cancelled) return;
      loop = Animated.loop(
        Animated.timing(spin, {
          toValue: 1,
          duration:
            status === 'DETECTING'
              ? 900
              : status === 'ANALYSING'
                ? 1400
                : 4200,
          easing: Easing.linear,
          useNativeDriver: nativeAnim,
        }),
      );
      loop.start();
    };
    // Defer first paint so open doesn't freeze on animation setup
    const t = setTimeout(start, 0);
    return () => {
      cancelled = true;
      clearTimeout(t);
      loop?.stop();
    };
  }, [status, spin, nativeAnim]);

  useEffect(() => {
    if (!busy) {
      pulse.setValue(0);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 900,
          easing: Easing.out(Easing.quad),
          useNativeDriver: nativeAnim,
        }),
        Animated.timing(pulse, {
          toValue: 0,
          duration: 100,
          useNativeDriver: nativeAnim,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [busy, pulse, nativeAnim]);

  useEffect(() => {
    if (!locked) {
      lock.setValue(0.35);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(lock, {
          toValue: 1,
          duration: 650,
          useNativeDriver: nativeAnim,
        }),
        Animated.timing(lock, {
          toValue: 0.4,
          duration: 650,
          useNativeDriver: nativeAnim,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [locked, lock, nativeAnim]);

  const rotate = spin.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg'],
  });
  const pulseScale = pulse.interpolate({
    inputRange: [0, 1],
    outputRange: [0.55, 1.05],
  });
  const pulseOpacity = pulse.interpolate({
    inputRange: [0, 1],
    outputRange: [0.55, 0],
  });

  const inner = size * 0.62;
  const rings = [0.94, 0.74, 0.54];

  return (
    <View
      // Animation must never steal taps from Upload / Camera below.
      pointerEvents="box-none"
      style={[
        styles.radarOuter,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          borderColor: hexToRgba(accent, locked ? 0.9 : 0.55),
        },
        Platform.OS === 'web'
          ? ({
              boxShadow: `0 0 40px ${hexToRgba(accent, locked ? 0.5 : 0.28)}`,
            } as object)
          : null,
      ]}
    >
      {/* Chart INSIDE radar — circular crop */}
      {chartUri ? (
        <Image
          pointerEvents="none"
          source={{ uri: chartUri }}
          style={[
            styles.radarChart,
            {
              width: inner,
              height: inner,
              borderRadius: inner / 2,
            },
          ]}
          resizeMode="cover"
          accessibilityLabel="Chart inside radar"
        />
      ) : (
        <LinearGradient
          pointerEvents="none"
          colors={[
            'rgba(0,0,0,0.2)',
            hexToRgba(accent, 0.1),
            'rgba(0,0,0,0.92)',
          ]}
          style={StyleSheet.absoluteFill}
        />
      )}

      {/* Dark veil so rings/beam stay readable over chart */}
      {chartUri ? (
        <View
          pointerEvents="none"
          style={[
            styles.radarVeil,
            {
              width: inner,
              height: inner,
              borderRadius: inner / 2,
              backgroundColor: 'rgba(0,0,0,0.35)',
            },
          ]}
        />
      ) : null}

      {rings.map((f) => (
        <View
          key={f}
          pointerEvents="none"
          style={[
            styles.radarRing,
            {
              width: size * f,
              height: size * f,
              borderRadius: (size * f) / 2,
              borderColor: hexToRgba(accent, 0.2 + (1 - f) * 0.45),
            },
          ]}
        />
      ))}

      {/* Pulse rings */}
      {busy ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.pulseRing,
            {
              width: size * 0.7,
              height: size * 0.7,
              borderRadius: (size * 0.7) / 2,
              borderColor: accent,
              opacity: pulseOpacity,
              transform: [{ scale: pulseScale }],
            },
          ]}
        />
      ) : null}

      <View
        pointerEvents="none"
        style={[styles.radarCrossH, { backgroundColor: hexToRgba(accent, 0.35) }]}
      />
      <View
        pointerEvents="none"
        style={[styles.radarCrossV, { backgroundColor: hexToRgba(accent, 0.35) }]}
      />

      {/* Rotating sweep + laser tip */}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.radarSweepPivot,
          { width: size * 0.48, transform: [{ rotate }] },
        ]}
      >
        <LinearGradient
          colors={[hexToRgba(accent, 0.02), hexToRgba(accent, 0.95)]}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={styles.radarSweepArm}
        />
        <View
          style={[
            styles.laserTip,
            {
              backgroundColor: accent,
              shadowColor: accent,
            },
            Platform.OS === 'web'
              ? ({ boxShadow: `0 0 12px ${accent}` } as object)
              : null,
          ]}
        />
      </Animated.View>

      {/* Target lock brackets */}
      {locked ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.lockFrame,
            {
              width: inner * 0.72,
              height: inner * 0.72,
              opacity: lock,
              borderColor: BASE.green,
            },
          ]}
        >
          <View style={[styles.lockCorner, styles.lockTL, { borderColor: BASE.green }]} />
          <View style={[styles.lockCorner, styles.lockTR, { borderColor: BASE.green }]} />
          <View style={[styles.lockCorner, styles.lockBL, { borderColor: BASE.green }]} />
          <View style={[styles.lockCorner, styles.lockBR, { borderColor: BASE.green }]} />
        </Animated.View>
      ) : null}

      <View
        pointerEvents="none"
        style={[
          styles.radarCore,
          {
            borderColor: locked ? BASE.green : accent,
            backgroundColor: hexToRgba(
              locked ? BASE.green : accent,
              locked ? 0.25 : busy ? 0.4 : 0.18,
            ),
          },
        ]}
      >
        <MaterialCommunityIcons
          name={locked ? 'crosshairs-gps' : 'radar'}
          size={22}
          color={locked ? BASE.green : busy ? BASE.white : accent}
        />
      </View>
    </View>
  );
}

function EnginePhasePulse({ color }: { color: string }) {
  const pulse = useRef(new Animated.Value(0.35)).current;
  const nativeAnim = Platform.OS !== 'web';
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 700,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: nativeAnim,
        }),
        Animated.timing(pulse, {
          toValue: 0.35,
          duration: 700,
          easing: Easing.inOut(Easing.quad),
          useNativeDriver: nativeAnim,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse, nativeAnim]);
  return (
    <Animated.View
      style={[
        styles.engineLiveDot,
        { backgroundColor: color, opacity: pulse },
      ]}
    />
  );
}

function TradeEnginePanel({
  accent,
  stages,
}: {
  accent: string;
  stages: Record<EngineStageId, StageState>;
  liveEngine: boolean;
}) {
  const { phase, title, detail } = deriveEnginePhase(stages);
  const focus =
    ENGINE_STAGES.find((s) => stages[s.id] === 'active') ||
    ENGINE_STAGES.find((s) => stages[s.id] === 'error') ||
    [...ENGINE_STAGES].reverse().find((s) => stages[s.id] === 'done') ||
    ENGINE_STAGES.find((s) => stages[s.id] !== 'blocked') ||
    ENGINE_STAGES[0];
  const focusState = stages[focus.id];
  const isLive =
    phase === 'reading' || phase === 'analyzing' || phase === 'matching';
  const phaseColor =
    phase === 'error'
      ? accent
      : phase === 'signal'
        ? BASE.green
        : isLive
          ? accent
          : BASE.muted;

  return (
    <View
      style={styles.engineCompact}
      accessibilityLabel={`Trade Engine ${title}`}
    >
      <View style={styles.engineCompactHead}>
        <Text style={styles.engineEyebrow}>Trade Engine</Text>
        <Text style={[styles.engineStepIdx, { color: phaseColor }]}>
          {focus.id}/{ENGINE_STAGES.length}
        </Text>
      </View>

      <View style={styles.engineFocusRow}>
        <View
          style={[
            styles.engineFocusNode,
            {
              borderColor: phaseColor,
              backgroundColor: hexToRgba(phaseColor, 0.16),
            },
          ]}
        >
          {focusState === 'done' ? (
            <Ionicons name="checkmark" size={14} color={BASE.green} />
          ) : focusState === 'error' ? (
            <Ionicons name="close" size={14} color={accent} />
          ) : focusState === 'blocked' ? (
            <Ionicons name="lock-closed" size={12} color={BASE.dim} />
          ) : isLive ? (
            <EnginePhasePulse color={accent} />
          ) : (
            <View
              style={[styles.engineLiveDot, { backgroundColor: phaseColor }]}
            />
          )}
        </View>
        <View style={styles.engineFocusCopy}>
          <Text style={[styles.engineFocusTitle, { color: BASE.white }]}>
            {focusState === 'active' ? focus.activeLabel : title}
          </Text>
          <Text style={styles.engineFocusDetail} numberOfLines={2}>
            {focusState === 'active' && focus.id === 3
              ? 'Scanning chart — analyzing structure…'
              : focusState === 'active' && focus.id === 2
                ? 'Reading symbol & timeframe from the image…'
                : detail}
          </Text>
        </View>
      </View>

      <View style={styles.engineDots}>
        {ENGINE_STAGES.map((s) => {
          const state = stages[s.id];
          const on = s.id === focus.id;
          const done = state === 'done';
          const blocked = state === 'blocked';
          const color = done
            ? BASE.green
            : state === 'active' || on
              ? accent
              : blocked
                ? BASE.dim
                : hexToRgba(BASE.muted, 0.55);
          return (
            <View
              key={s.id}
              style={[
                styles.engineDot,
                {
                  backgroundColor: color,
                  opacity: on || done || state === 'active' ? 1 : 0.45,
                  transform: [{ scale: on ? 1.25 : 1 }],
                },
              ]}
            />
          );
        })}
      </View>
    </View>
  );
}

function LotTradesFields({
  accent,
  lotRaw,
  setLotRaw,
  tradesRaw,
  setTradesRaw,
}: {
  accent: string;
  lotRaw: string;
  setLotRaw: (v: string) => void;
  tradesRaw: string;
  setTradesRaw: (v: string) => void;
}) {
  return (
    <View style={styles.paramsRow}>
      <View style={styles.paramField}>
        <Text style={styles.paramLabel}>Lot size</Text>
        <View
          style={[
            styles.paramInputWrap,
            { borderColor: hexToRgba(accent, 0.5) },
          ]}
        >
          <TextInput
            value={lotRaw}
            onChangeText={setLotRaw}
            keyboardType="decimal-pad"
            placeholder="0.10"
            placeholderTextColor={BASE.dim}
            style={styles.paramInput}
            accessibilityLabel="Lot size"
          />
        </View>
      </View>
      <View style={styles.paramField}>
        <Text style={styles.paramLabel}>Trades</Text>
        <View
          style={[
            styles.paramInputWrap,
            { borderColor: hexToRgba(accent, 0.5) },
          ]}
        >
          <TextInput
            value={tradesRaw}
            onChangeText={setTradesRaw}
            keyboardType="number-pad"
            placeholder="1"
            placeholderTextColor={BASE.dim}
            style={styles.paramInput}
            accessibilityLabel="How many trades"
          />
        </View>
      </View>
    </View>
  );
}

export function ChartScannerScreen() {
  const params = useLocalSearchParams<{
    proof?: string;
    demo?: string;
    execPopup?: string;
    /** Proof: 78% Buy with Auto Open — must be execute-ready (not 85% SKIP). */
    execSignal?: string;
  }>();
  const insets = useSafeAreaInsets();
  const { height: winH, width: winW } = useWindowDimensions();
  const { accent, selected, quoteSetups, activeEa, getQuoteSetup } =
    useAppState();
  const picking = useRef(false);
  const proofStarted = useRef(false);
  const ocrGen = useRef(0);
  const scanTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const persistReady = useRef(false);
  const dayKeyRef = useRef(johannesburgDayKey());

  const [mt5Token, setMt5Token] = useState<string | null>(null);
  const liveEngine = useLiveTradeEngineAvailable(mt5Token);
  const [symbol, setSymbol] = useState<string | null>(null);
  const [timeframe, setTimeframe] = useState<string | null>(null);
  const [lotRaw, setLotRaw] = useState('0.01');
  const [tradesRaw, setTradesRaw] = useState('1');
  const [scansLeft, setScansLeft] = useState(DEFAULT_SCANS_PER_DAY);
  const [autoOpenTrades, setAutoOpenTrades] = useState(false);
  const [chartUri, setChartUri] = useState<string | null>(null);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [scanPromptOpen, setScanPromptOpen] = useState(false);
  const [executePromptOpen, setExecutePromptOpen] = useState(false);
  const [executeTradesRaw, setExecuteTradesRaw] = useState('1');
  const [executeBusy, setExecuteBusy] = useState(false);
  const scanAbort = useRef<AbortController | null>(null);
  const [radarStatus, setRadarStatus] =
    useState<RadarStatus>('INITIALISING');
  const [outcome, setOutcome] = useState<ScanOutcome | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [detail, setDetail] = useState<HistoryEntry | null>(null);

  const brokerHints = useMemo(
    () => hintSymbolsFromQuotes(selected, quoteSetups),
    [selected, quoteSetups],
  );

  const resolveSymbol = (raw: string | null | undefined) =>
    resolveOrderSymbol(String(raw || ''), brokerHints);

  useEffect(() => {
    let cancelled = false;
    void loadMt5Token().then((t) => {
      if (!cancelled) setMt5Token(t);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    void loadScannerState().then((st) => {
      if (cancelled) return;
      dayKeyRef.current = st.dayKey;
      setAutoOpenTrades(st.autoOpenTrades);
      setScansLeft(st.scansLeft);
      setHistory(st.history);
      persistReady.current = true;
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Persist toggle / history / quota whenever they change after hydrate.
  useEffect(() => {
    if (!persistReady.current) return;
    void saveScannerState({
      dayKey: dayKeyRef.current || johannesburgDayKey(),
      autoOpenTrades,
      scansLeft,
      history,
    });
  }, [autoOpenTrades, scansLeft, history]);

  const [stage2, setStage2] = useState<StageState>('idle');
  const [stage3, setStage3] = useState<StageState>('idle');
  const [stage4, setStage4] = useState<StageState>('idle');
  // EXECUTE/CONFIRM stay blocked until a real live trade engine is wired.
  const [stage5, setStage5] = useState<StageState>('blocked');
  const [stage6, setStage6] = useState<StageState>('blocked');

  const radarSize = Math.min(
    240,
    Math.round(Math.min(winH * 0.28, winW * 0.62)),
  );
  const dockPad = Math.max(insets.bottom, 10);

  const stages: Record<EngineStageId, StageState> = useMemo(
    () => ({
      1: chartUri ? 'done' : 'idle',
      2: stage2,
      3: stage3,
      4: stage4,
      5: stage5,
      6: stage6,
    }),
    [chartUri, stage2, stage3, stage4, stage5, stage6],
  );

  useEffect(() => {
    if (!chartUri && radarStatus === 'INITIALISING') {
      const t = setTimeout(() => {
        // Stay INITIALISING until user uploads — soft idle after a beat is still INITIALISING
      }, 400);
      return () => clearTimeout(t);
    }
  }, [chartUri, radarStatus]);

  const clearScanTimers = () => {
    scanTimers.current.forEach(clearTimeout);
    scanTimers.current = [];
  };

  const resetSoft = () => {
    clearScanTimers();
    setSymbol(null);
    setTimeframe(null);
    setDetectError(null);
    setOutcome(null);
    setExecutePromptOpen(false);
    setStage2('idle');
    setStage3('idle');
    setStage4('idle');
    setStage5(liveEngine ? 'idle' : 'blocked');
    setStage6(liveEngine ? 'idle' : 'blocked');
    setScanPromptOpen(false);
  };

  const runDailyReset = () => {
    const today = johannesburgDayKey();
    if (dayKeyRef.current === today) return;
    dayKeyRef.current = today;
    setHistory([]);
    setScansLeft(DEFAULT_SCANS_PER_DAY);
    setDetail(null);
    ocrGen.current += 1;
    setChartUri(null);
    resetSoft();
    setRadarStatus('INITIALISING');
    void saveScannerState({
      ...emptyScannerState(today),
      autoOpenTrades,
    });
  };

  // Midnight Africa/Johannesburg — reset scanner + clear history.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const arm = () => {
      const ms = msUntilJohannesburgMidnight();
      timer = setTimeout(() => {
        runDailyReset();
        arm();
      }, ms);
    };
    arm();
    const onFocus = () => {
      if (dayKeyRef.current !== johannesburgDayKey()) runDailyReset();
    };
    if (
      Platform.OS === 'web' &&
      typeof window !== 'undefined' &&
      typeof window.addEventListener === 'function'
    ) {
      window.addEventListener('focus', onFocus);
    }
    return () => {
      if (timer) clearTimeout(timer);
      if (
        Platform.OS === 'web' &&
        typeof window !== 'undefined' &&
        typeof window.removeEventListener === 'function'
      ) {
        window.removeEventListener('focus', onFocus);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpenTrades, liveEngine]);

  const applyChart = async (uri: string | null) => {
    if (!uri) return;
    const gen = ++ocrGen.current;
    resetSoft();
    setRadarStatus('ANALYSING');
    setStage2('active');

    try {
      const started = Date.now();
      // Normalize MIME / size / orientation (Android screenshots) before OCR.
      const normalized = await normalizeChartScanImage(uri);
      if (gen !== ocrGen.current) return;
      if (!normalized || !normalized.startsWith('data:image/')) {
        setDetectError(
          'Could not open this image. Try a PNG or JPEG MT5 screenshot.',
        );
        setStage2('error');
        setRadarStatus('INITIALISING');
        return;
      }

      // Brief analysing beat, then detecting
      await new Promise((r) => setTimeout(r, 500));
      if (gen !== ocrGen.current) return;
      setRadarStatus('DETECTING');

      const detected = await ocrChartImage(normalized);
      const wait = Math.max(0, 700 - (Date.now() - started));
      if (wait) await new Promise((r) => setTimeout(r, wait));
      if (gen !== ocrGen.current) return;

      // OCR first; Quotes selection as fallback when Tesseract / native OCR misses.
      // Vision upstream is dead — never rely on it for the ticker.
      const fallbackRaw =
        !detected.symbol && selected?.length
          ? String(selected[0] || '').trim()
          : '';
      const resolved = detected.symbol
        ? resolveSymbol(detected.symbol)
        : fallbackRaw
          ? resolveSymbol(fallbackRaw)
          : null;
      const tf = detected.timeframe || null;

      if (resolved) {
        setSymbol(resolved);
        setTimeframe(tf);
        setDetectError(null);
        setChartUri(stampEdgesOcr(normalized, resolved, tf));
      } else {
        setSymbol(null);
        setTimeframe(null);
        setChartUri(normalized);
        setDetectError(
          'Could not read a symbol from this chart. Upload a clear MT5 screenshot with the pair visible, or select the symbol under Quotes first.',
        );
      }

      setStage2('done');
      setRadarStatus('ANALYSING');
      if (resolved) setScanPromptOpen(true);
    } catch {
      if (gen !== ocrGen.current) return;
      setDetectError('Chart read failed. Try another screenshot.');
      setStage2('error');
      setRadarStatus('INITIALISING');
    }
  };

  useEffect(() => {
    if (proofStarted.current) return;
    // Accept legacy ?demo=1 as an alias for internal proof charts only.
    if (params.proof !== '1' && params.demo !== '1') return;
    proofStarted.current = true;
    // ?execPopup=1 — UI harness for Execute trades now? (gate-passed mock).
    if (params.execPopup === '1') {
      const t = setTimeout(() => {
        const sym = resolveSymbol('XAUUSD.cent');
        setSymbol(sym);
        setTimeframe('H1');
        setLotRaw('0.01');
        setTradesRaw('1');
        setExecuteTradesRaw('2');
        setChartUri(null);
        setRadarStatus('SIGNAL DETECTED');
        setStage2('done');
        setStage3('done');
        setStage4('done');
        setStage5('done');
        setStage6('idle');
        setAutoOpenTrades(false);
        setOutcome({
          bias: 'Buy',
          confidence: 90,
          timeframe: 'H1',
          tp: '—',
          sl: '—',
          entry: '2650.00',
          side: 'buy',
          entryNum: 2650,
          stopNum: 2640,
          tpNums: [2660, 2670, 2680],
          explanation:
            'Proof harness: gate-passed Buy for Execute trades now? UI.',
          autoTradeAllowed: true,
          autoTradeReasons: [],
          skipReason: null,
          demo: false,
          source: 'local',
          mt5Live: true,
        });
        setHistory([
          {
            id: 'proof_hist_1',
            symbol: sym,
            timeframe: 'H1',
            bias: 'Buy',
            confidence: 90,
            message: 'Proof history row',
            lotSize: 0.01,
            trades: 1,
            tp: '2660 / 2670 / 2680',
            sl: '2640',
            chartUri: null,
            at: new Date().toISOString(),
          },
        ]);
        setExecutePromptOpen(true);
      }, 250);
      return () => clearTimeout(t);
    }
    // ?execSignal=1 — 78% Buy Auto Open ready (regression for 85% SKIP bug).
    if (params.execSignal === '1') {
      const t = setTimeout(() => {
        const sym = resolveSymbol('US30.CENT');
        setSymbol(sym);
        setTimeframe('H4');
        setLotRaw('0.02');
        setTradesRaw('3');
        setExecuteTradesRaw('3');
        setChartUri(null);
        setRadarStatus('SIGNAL DETECTED');
        setStage2('done');
        setStage3('done');
        setStage4('done');
        setStage5('done');
        setStage6('idle');
        setAutoOpenTrades(true);
        setOutcome({
          bias: 'Buy',
          confidence: 78,
          timeframe: 'H4',
          tp: '50464.61 / 50575.39 / 50686.17',
          sl: '50243.05',
          entry: '50353.83',
          tps: ['50464.61', '50575.39', '50686.17'],
          side: 'buy',
          entryNum: 50353.83,
          stopNum: 50243.05,
          tpNums: [50464.61, 50575.39, 50686.17],
          explanation:
            'Proof: 78% Buy must execute (signal floor) — not SKIP at 85%.',
          autoTradeAllowed: true,
          autoTradeReasons: [],
          skipReason: null,
          demo: false,
          source: 'local',
          mt5Live: true,
        });
        setHistory([
          {
            id: 'proof_us30_78',
            symbol: sym,
            timeframe: 'H4',
            bias: 'Buy',
            confidence: 78,
            message: 'Proof 78% Buy Auto Open',
            lotSize: 0.02,
            trades: 3,
            tp: '50464.61 / 50575.39 / 50686.17',
            sl: '50243.05',
            chartUri: null,
            at: new Date().toISOString(),
          },
        ]);
      }, 250);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => {
      void (async () => {
        const uri = await buildProofChartUri('XAUUSD', 'H1');
        await applyChart(uri);
      })();
    }, 200);
    return () => clearTimeout(t);
  }, [params.proof, params.demo, params.execPopup, params.execSignal]);

  const beginPick = async (mode: 'library' | 'camera') => {
    // Never block on radar INITIALISING / sweep — picker is always available.
    if (picking.current) return;
    picking.current = true;
    // Safety: if a prior web cancel never resolved, unlock after 60s.
    const unlock = setTimeout(() => {
      picking.current = false;
    }, 60_000);
    try {
      setDetectError(null);
      if (Platform.OS === 'web') {
        // Sync gesture path — do not await permissions before input.click().
        // Accept common Android screenshot types (PNG/JPEG/WEBP).
        const data = await pickWebFile(
          'image/*,image/png,image/jpeg,image/jpg,image/webp',
          mode === 'camera' ? 'environment' : undefined,
        );
        if (data) await applyChart(data);
        return;
      }
      if (mode === 'library') {
        const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!perm.granted) {
          setDetectError('Photo library permission required.');
          return;
        }
        const res = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          quality: 0.85,
          base64: true,
          exif: false,
        });
        if (res.canceled || !res.assets?.[0]) return;
        const dataUrl = await assetToChartDataUrl(res.assets[0]);
        if (!dataUrl) {
          setDetectError(
            'Could not read that screenshot. Try a PNG or JPEG export.',
          );
          return;
        }
        await applyChart(dataUrl);
        return;
      }
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) {
        setDetectError('Camera permission required.');
        return;
      }
      const res = await ImagePicker.launchCameraAsync({
        quality: 0.85,
        base64: true,
        exif: false,
      });
      if (res.canceled || !res.assets?.[0]) return;
      const dataUrl = await assetToChartDataUrl(res.assets[0]);
      if (!dataUrl) {
        setDetectError(
          'Could not read that photo. Try a PNG or JPEG screenshot.',
        );
        return;
      }
      await applyChart(dataUrl);
    } catch (err) {
      setDetectError(
        err instanceof Error
          ? `Could not open picker: ${err.message}`
          : 'Could not open image picker.',
      );
    } finally {
      clearTimeout(unlock);
      picking.current = false;
    }
  };

  const pickLibrary = () => {
    void beginPick('library');
  };

  const pickCamera = () => {
    void beginPick('camera');
  };

  const clearChart = () => {
    ocrGen.current += 1;
    clearScanTimers();
    setChartUri(null);
    resetSoft();
    setRadarStatus('INITIALISING');
  };

  const pushHistory = (row: HistoryEntry) => {
    setHistory((prev) => [row, ...prev].slice(0, MAX_SCAN_HISTORY));
  };

  const sendTradesForOutcome = async (
    next: ScanOutcome,
    sym: string,
    lotSize: number,
    tradeCount: number,
    token: string,
  ) => {
    if (!next.side || !next.autoTradeAllowed) {
      return {
        ok: false,
        note: next.skipReason || SKIP_REASON.LOW_ACCURACY,
      };
    }
    setExecuteBusy(true);
    setStage5('active');
    setStage6('idle');
    try {
      const result = await executeChartTrades({
        mt5Id: token,
        symbol: sym,
        side: next.side,
        accuracy: next.confidence,
        entryPrice: next.entryNum,
        stopLoss: next.stopNum,
        takeProfits: next.tpNums,
        lotSize,
        trades: tradeCount,
        demo: next.demo,
        botName: activeEa?.name,
        brokerHints,
      });
      if (result.status === 'skipped') {
        setStage5('blocked');
        setStage6('blocked');
        setOutcome({ ...next, executeNote: result.note || null });
        return { ok: false, note: result.note };
      }
      if (!result.ok) {
        setStage5('error');
        setStage6('error');
        setOutcome({
          ...next,
          executeNote: result.note || 'OrderSend failed',
        });
        setDetectError(result.note || 'OrderSend failed');
        return { ok: false, note: result.note };
      }
      setStage5('done');
      setStage6('done');
      const note =
        result.status === 'partial'
          ? `Opened ${result.opened}/${result.requested} · ${result.symbol}`
          : `Opened ${result.opened} trade${result.opened === 1 ? '' : 's'} · ${result.symbol}`;
      setOutcome({ ...next, executeNote: note });
      setDetectError(null);
      return { ok: true, note };
    } finally {
      setExecuteBusy(false);
    }
  };

  const confirmExecuteTrades = () => {
    if (!outcome?.autoTradeAllowed || !outcome.side || !symbol) {
      setExecutePromptOpen(false);
      return;
    }
    const tradeCount = clampTrades(
      parsePositive(executeTradesRaw, 1, MAX_AUTO_TRADES),
    );
    setExecuteTradesRaw(String(tradeCount));
    setExecutePromptOpen(false);
    const lotSize = clampLot(parsePositive(lotRaw, 0.01, 1));
    void (async () => {
      const token = String(mt5Token || '').trim() || (await loadMt5Token());
      await sendTradesForOutcome(
        outcome,
        symbol,
        lotSize,
        tradeCount,
        String(token || ''),
      );
    })();
  };

  const runScan = () => {
    if (stage3 === 'active' || stage4 === 'active') return;
    if (!chartUri || stage2 !== 'done') {
      setDetectError('Upload an MT5 chart first so the symbol can be read.');
      return;
    }
    setScanPromptOpen(false);
    setExecutePromptOpen(false);
    const quote = symbol ? getQuoteSetup(symbol) : undefined;
    const lotSize = clampLot(
      parsePositive(lotRaw, quote?.lotSize ?? 0.01, 1),
    );
    const trades = clampTrades(
      parsePositive(tradesRaw, quote?.trades ?? 1, MAX_AUTO_TRADES),
    );
    setLotRaw(String(lotSize));
    setTradesRaw(String(trades));
    setExecuteTradesRaw(String(trades));

    if (scansLeft <= 0) {
      setStage3('error');
      setDetectError(
        'No scans left today. Resets at 00:00 Africa/Johannesburg.',
      );
      return;
    }

    const ocrSym = String(symbol || '')
      .trim()
      .replace(/\s+/g, '');
    const ocrTf = timeframe || '—';
    if (!ocrSym) {
      setStage3('error');
      setDetectError(
        'Could not read a symbol from this chart. Retake a clearer MT5 screenshot, or pick the symbol under Quotes first.',
      );
      setRadarStatus('INITIALISING');
      return;
    }

    clearScanTimers();
    scanAbort.current?.abort();
    const ac = new AbortController();
    scanAbort.current = ac;

    setOutcome(null);
    setDetectError(null);
    setStage3('active');
    setStage4('idle');
    setRadarStatus('ANALYSING');
    setScansLeft((n) => Math.max(0, n - 1));

    const uriSnap = stampEdgesOcr(chartUri, ocrSym, ocrTf);
    const autoOpenSnap = autoOpenTrades;

    const t1 = setTimeout(() => {
      setStage3('done');
      setStage4('active');
      setRadarStatus('DETECTING');
    }, 2200);

    void (async () => {
      const started = Date.now();
      const token = String(mt5Token || '').trim() || (await loadMt5Token());
      if (!String(token || '').trim()) {
        setStage3('error');
        setStage4('error');
        setStage5('blocked');
        setStage6('blocked');
        setRadarStatus('INITIALISING');
        setDetectError(
          'Connect MetaTrader first. Chart Scanner needs live prices — will not invent levels.',
        );
        setScansLeft((n) => Math.min(DEFAULT_SCANS_PER_DAY, n + 1));
        return;
      }
      const apiRes = await postChartScan(uriSnap, {
        signal: ac.signal,
        mt5Id: token,
        symbol: ocrSym,
        timeframe: ocrTf && ocrTf !== '—' ? ocrTf : null,
      });
      const wait = Math.max(0, 4800 - (Date.now() - started));
      if (wait) await new Promise((r) => setTimeout(r, wait));
      if (ac.signal.aborted) return;

      const norm = normalizeScanResult(apiRes);
      if (
        isScanReadinessFailure({
          reason: norm.skipReason || apiRes.reason,
          error: norm.error || apiRes.error,
        })
      ) {
        setStage3('error');
        setStage4('error');
        setStage5('blocked');
        setStage6('blocked');
        setRadarStatus('INITIALISING');
        setDetectError(
          norm.error ||
            apiRes.error ||
            norm.skipReason ||
            'Scan failed — reconnect MetaTrader or retake the chart.',
        );
        return;
      }

      if (!apiRes.ok || !norm.ok) {
        setStage3('error');
        setStage4('error');
        setRadarStatus('INITIALISING');
        setDetectError(norm.error || apiRes.error || 'Scan failed.');
        return;
      }

      const mt5Live = Boolean(String(token || '').trim());

      if (norm.skip && !norm.direction) {
        // Real strategy SKIP (flat / bounce / weak) — never fake SIGNAL DETECTED.
        setStage3('done');
        setStage4('done');
        setStage5('blocked');
        setStage6('blocked');
        setRadarStatus('NO SIGNAL');
        const skipLine = norm.skipReason || SKIP_REASON.API_UNCLEAR;
        const sym = resolveSymbol(norm.symbol || ocrSym || '—');
        setSymbol(sym);
        const tf = norm.timeframe || ocrTf || '—';
        const explanation =
          norm.summary ||
          skipLine ||
          'Scanner preferred SKIP — no clear trade.';
        setOutcome({
          bias: 'Skip',
          confidence: norm.accuracy || 0,
          timeframe: tf,
          tp: '—',
          sl: '—',
          side: null,
          explanation,
          autoTradeAllowed: false,
          autoTradeReasons: [skipLine],
          skipReason: skipLine,
          demo: norm.demo,
          source: 'api',
          mt5Live,
        });
        pushHistory({
          id: `scan_${Date.now()}`,
          symbol: sym,
          timeframe: tf,
          bias: 'Skip',
          confidence: norm.accuracy || 0,
          message: explanation,
          lotSize,
          trades,
          tp: '—',
          sl: '—',
          chartUri: uriSnap,
          at: new Date().toISOString(),
        });
        setDetectError(null);
        return;
      }

      if (!norm.direction || !norm.symbol) {
        setStage3('error');
        setStage4('error');
        setRadarStatus('INITIALISING');
        setDetectError(
          norm.skipReason ||
            norm.error ||
            'Could not determine BUY/SELL from this chart. Prefer SKIP — try another screenshot.',
        );
        return;
      }

      const side = norm.direction;
      const bias = side === 'sell' ? 'Sell' : 'Buy';
      const confidence = norm.accuracy || 0;
      const sym = resolveSymbol(norm.symbol || ocrSym || '—');
      const tf = norm.timeframe || ocrTf;
      setSymbol(sym);
      if (norm.timeframe) setTimeframe(norm.timeframe);

      // Never invent prices — missing scale → SKIP (prefer no trade).
      const entry = norm.entryPrice;
      const stop = norm.stopLoss;
      let tps: number[] = [];
      const hasLiveLevels = entry != null && stop != null;
      if (hasLiveLevels) {
        tps = buildTpLadder(entry!, stop!, side, 3).tps;
      }

      const gate = evaluateAutoTradeGate({
        accuracy: confidence,
        side,
        symbol: sym,
        demo: norm.demo,
        entryPrice: entry,
        stopLoss: stop,
        lotSize,
        trades,
        requireMt5: true,
        mt5Connected: mt5Live,
        // Buy/Sell signal is enough for Chart Scanner OrderSend (not 85%).
        minAccuracy: EXECUTE_MIN_ACCURACY,
      });

      const explanation = buildExplanation(
        sym,
        tf || '—',
        bias,
        confidence,
        lotSize,
        trades,
        norm.summary ||
          (!hasLiveLevels ? SKIP_REASON.NO_PRICES : undefined),
      );

      const tpStr = hasLiveLevels
        ? tps.map((t) => formatPrice(t, entry!)).join(' / ')
        : '—';
      const slStr = hasLiveLevels ? formatPrice(stop!, entry!) : '—';
      const entryStr = hasLiveLevels ? formatPrice(entry!) : '—';

      const nextOutcome: ScanOutcome = {
        bias,
        confidence,
        timeframe: tf || '—',
        tp: tpStr,
        sl: slStr,
        entry: entryStr,
        tps: hasLiveLevels
          ? tps.map((t) => formatPrice(t, entry!))
          : undefined,
        side,
        entryNum: entry,
        stopNum: stop,
        tpNums: hasLiveLevels ? tps : undefined,
        explanation,
        autoTradeAllowed: gate.allowed,
        autoTradeReasons: gate.reasons,
        skipReason: gate.skipReason,
        demo: norm.demo,
        source: 'api',
        mt5Live,
      };

      setOutcome(nextOutcome);
      setStage4('done');
      // Only a gate-passed Buy/Sell is "SIGNAL DETECTED". Blocked setups are NO SIGNAL.
      setRadarStatus(gate.allowed ? 'SIGNAL DETECTED' : 'NO SIGNAL');
      pushHistory({
        id: `scan_${Date.now()}`,
        symbol: sym,
        timeframe: tf || '—',
        bias: gate.allowed ? bias : `Skip/${bias}`,
        confidence,
        message: explanation,
        lotSize,
        trades,
        tp: tpStr,
        sl: slStr,
        chartUri: uriSnap,
        at: new Date().toISOString(),
      });

      if (gate.allowed) {
        setStage5('done');
        setStage6('idle');
        // Auto Open Trades ON → OrderSend when confidence ≥ EXECUTE_MIN_ACCURACY (70%).
        if (autoOpenSnap) {
          await sendTradesForOutcome(
            nextOutcome,
            sym,
            lotSize,
            trades,
            String(token || ''),
          );
        } else {
          setExecuteTradesRaw(String(trades));
          setExecutePromptOpen(true);
        }
      } else {
        setStage5('blocked');
        setStage6('blocked');
      }
    })();

    scanTimers.current = [t1];
  };

  const goHome = () => {
    popToHome();
  };

  const formatWhen = (iso: string) => {
    try {
      const d = new Date(iso);
      return d.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return iso;
    }
  };

  const statusColor =
    radarStatus === 'SIGNAL DETECTED'
      ? BASE.green
      : radarStatus === 'NO SIGNAL'
        ? BASE.muted
        : radarStatus === 'INITIALISING'
          ? BASE.muted
          : accent;

  const outcomeIsSkip =
    Boolean(outcome) &&
    (!outcome?.side || /^skip/i.test(String(outcome?.bias || '')));

  return (
    <View style={styles.root}>
      <EaBlurWallpaper darken={0.12} />

      <View style={{ paddingTop: Math.max(insets.top, 10), zIndex: 1 }}>
        <View style={styles.header}>
          <Pressable
            accessibilityLabel="back"
            accessibilityRole="button"
            onPress={goHome}
            hitSlop={12}
            style={[
              styles.headerIconBtn,
              { borderColor: hexToRgba(accent, 0.4) },
            ]}
          >
            <Ionicons name="chevron-back" size={22} color={BASE.white} />
          </Pressable>
          <View style={styles.headerTitles}>
            <Text style={styles.eyebrow}>edges</Text>
            <Text style={styles.title}>Chart Scanner</Text>
          </View>
          <View
            style={[
              styles.scansPill,
              {
                borderColor: hexToRgba(accent, 0.7),
                backgroundColor: hexToRgba(accent, 0.12),
              },
            ]}
          >
            <Ionicons name="flash" size={13} color={accent} />
            <Text style={[styles.scansPillText, { color: accent }]}>
              {scansLeft}
            </Text>
          </View>
        </View>
      </View>

      <ScrollView
        style={[styles.scroll, { zIndex: 1, backgroundColor: 'transparent' }]}
        contentContainerStyle={[
          styles.scrollBody,
          { paddingBottom: 88 + dockPad },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.radarBlock}>
          <EdgesRadar
            accent={accent}
            status={radarStatus}
            size={radarSize}
            chartUri={chartUri}
          />
          <Text style={[styles.radarStatus, { color: statusColor }]}>
            {radarStatus}
          </Text>
          <Text style={styles.statusSub}>
            {detectError
              ? detectError
              : symbol
                ? `${symbol}${timeframe ? ` · ${timeframe}` : ''} · from image`
                : chartUri
                  ? 'Chart loaded in radar — detecting…'
                  : 'Upload an MT5 chart — it appears inside the radar'}
          </Text>
          {chartUri ? (
            <View style={styles.previewActions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Remove chart"
                onPress={clearChart}
                style={[
                  styles.previewBtn,
                  { borderColor: hexToRgba(accent, 0.55) },
                ]}
              >
                <Ionicons name="trash-outline" size={15} color={accent} />
                <Text style={[styles.previewBtnText, { color: accent }]}>
                  Remove
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Replace chart"
                onPress={pickLibrary}
                style={[
                  styles.previewBtn,
                  { borderColor: hexToRgba(accent, 0.55) },
                ]}
              >
                <Ionicons name="swap-horizontal" size={15} color={accent} />
                <Text style={[styles.previewBtnText, { color: accent }]}>
                  Replace
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>

        <View style={styles.captureRow} pointerEvents="box-none">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Upload chart"
            testID="scanner-upload"
            // @ts-expect-error web-only proof marker
            dataSet={{ scannerUpload: '1' }}
            onPress={pickLibrary}
            style={({ pressed }) => [
              styles.captureTile,
              {
                borderColor: hexToRgba(accent, 0.55),
                opacity: pressed ? 0.85 : 1,
                zIndex: 2,
              },
            ]}
          >
            <Ionicons name="cloud-upload-outline" size={20} color={accent} />
            <Text style={styles.captureTitle}>Upload</Text>
            <Text style={styles.captureSub}>MT5 screenshot</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Take photo"
            testID="scanner-camera"
            // @ts-expect-error web-only proof marker
            dataSet={{ scannerCamera: '1' }}
            onPress={pickCamera}
            style={({ pressed }) => [
              styles.captureTile,
              {
                borderColor: hexToRgba(accent, 0.55),
                opacity: pressed ? 0.85 : 1,
                zIndex: 2,
              },
            ]}
          >
            <Ionicons name="camera-outline" size={20} color={accent} />
            <Text style={styles.captureTitle}>Camera</Text>
            <Text style={styles.captureSub}>Snap the screen</Text>
          </Pressable>
        </View>

        <View
          style={[
            styles.autoOpenRow,
            { borderColor: hexToRgba(accent, 0.4) },
          ]}
          accessibilityLabel="Auto Open Trades"
        >
          <View style={styles.autoOpenCopy}>
            <Text style={styles.autoOpenTitle}>Auto Open Trades</Text>
            <Text style={styles.autoOpenSub}>
              {autoOpenTrades
                ? 'ON — opens on Buy/Sell signal (OrderSend)'
                : 'OFF — ask after scan when Buy/Sell is ready'}
            </Text>
          </View>
          <Switch
            value={autoOpenTrades}
            onValueChange={setAutoOpenTrades}
            trackColor={{
              false: 'rgba(255,255,255,0.18)',
              true: hexToRgba(accent, 0.65),
            }}
            thumbColor={autoOpenTrades ? accent : '#f4f4f4'}
            accessibilityLabel="Toggle Auto Open Trades"
            testID="scanner-auto-open"
          />
        </View>

        {outcome && symbol ? (
          <View
            style={[
              styles.resultCard,
              {
                borderColor: hexToRgba(
                  outcomeIsSkip ? BASE.muted : BASE.green,
                  outcomeIsSkip ? 0.45 : 0.55,
                ),
                backgroundColor: hexToRgba(
                  outcomeIsSkip ? BASE.muted : BASE.green,
                  outcomeIsSkip ? 0.06 : 0.08,
                ),
              },
            ]}
          >
            <View style={styles.resultTop}>
              <View>
                <Text style={styles.resultEyebrow}>
                  {outcomeIsSkip ? 'No trade' : 'Signal detected'}
                </Text>
                <Text style={styles.resultSym}>
                  {symbol}
                  {outcome.timeframe && outcome.timeframe !== '—'
                    ? ` · ${outcome.timeframe}`
                    : ''}
                </Text>
              </View>
              <Text
                style={[
                  styles.resultBias,
                  { color: outcomeIsSkip ? BASE.muted : BASE.green },
                ]}
              >
                {outcome.bias}
              </Text>
            </View>
            <View style={styles.confRow}>
              <Text style={styles.resultMetaKey}>Confidence</Text>
              <Text style={styles.resultMetaVal}>{outcome.confidence}%</Text>
            </View>
            <View
              style={[
                styles.confTrack,
                {
                  backgroundColor: hexToRgba(
                    outcomeIsSkip ? BASE.muted : BASE.green,
                    0.18,
                  ),
                },
              ]}
            >
              <View
                style={[
                  styles.confFill,
                  {
                    width: `${Math.max(0, Math.min(100, outcome.confidence))}%`,
                    backgroundColor: outcomeIsSkip ? BASE.muted : BASE.green,
                  },
                ]}
              />
            </View>
            {outcome.entry ? (
              <View style={styles.levelRow}>
                <View style={styles.levelCell}>
                  <Text style={styles.levelKey}>Entry</Text>
                  <Text style={styles.levelVal}>{outcome.entry}</Text>
                </View>
                <View style={styles.levelCell}>
                  <Text style={styles.levelKey}>SL</Text>
                  <Text style={styles.levelVal}>{outcome.sl}</Text>
                </View>
              </View>
            ) : (
              <View style={styles.levelRow}>
                <View style={styles.levelCell}>
                  <Text style={styles.levelKey}>TP</Text>
                  <Text style={styles.levelVal}>{outcome.tp}</Text>
                </View>
                <View style={styles.levelCell}>
                  <Text style={styles.levelKey}>SL</Text>
                  <Text style={styles.levelVal}>{outcome.sl}</Text>
                </View>
              </View>
            )}
            {outcome.tps && outcome.tps.length > 0 ? (
              <View style={styles.tpLadderRow}>
                {outcome.tps.map((tp, i) => (
                  <View key={`tp-${i}`} style={styles.tpChip}>
                    <Text style={styles.tpChipKey}>{i + 1}R</Text>
                    <Text style={styles.tpChipVal}>{tp}</Text>
                  </View>
                ))}
              </View>
            ) : null}
            <Text style={styles.resultNote}>{outcome.explanation}</Text>
            <Text
              style={[
                styles.gateNote,
                {
                  color: outcome.autoTradeAllowed
                    ? BASE.green
                    : BASE.muted,
                },
              ]}
            >
              {outcome.autoTradeAllowed
                ? `Ready to open (≥${EXECUTE_MIN_ACCURACY}% signal, live prices, real symbol${outcome.mt5Live ? ', MT5 live' : ''})`
                : formatSkipReasons(
                    outcome.autoTradeReasons?.length
                      ? outcome.autoTradeReasons
                      : [
                          outcome.skipReason ||
                            SKIP_REASON.API_UNCLEAR,
                        ],
                  )}
            </Text>
            {outcome.executeNote ? (
              <Text style={[styles.gateNote, { color: BASE.green }]}>
                {outcome.executeNote}
              </Text>
            ) : null}
            {!autoOpenTrades &&
            outcome.autoTradeAllowed &&
            !executeBusy &&
            !outcome.executeNote ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Execute trades now"
                onPress={() => {
                  setExecuteTradesRaw(tradesRaw);
                  setExecutePromptOpen(true);
                }}
                style={({ pressed }) => [
                  styles.executeAgainBtn,
                  {
                    borderColor: hexToRgba(BASE.green, 0.55),
                    opacity: pressed ? 0.88 : 1,
                  },
                ]}
              >
                <Text style={styles.executeAgainText}>Execute trades now?</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        <View style={styles.historyBlock}>
          <Text style={styles.sectionLabel}>History</Text>
          {history.length === 0 ? (
            <Text style={styles.historyEmpty}>
              No scans yet today · clears at 00:00 Africa/Johannesburg
            </Text>
          ) : (
            history.map((row) => (
              <Pressable
                key={row.id}
                accessibilityRole="button"
                accessibilityLabel={`History ${row.symbol} ${row.bias}`}
                onPress={() => setDetail(row)}
                style={({ pressed }) => [
                  styles.historyRow,
                  {
                    borderColor: hexToRgba(accent, 0.4),
                    opacity: pressed ? 0.88 : 1,
                  },
                ]}
              >
                {row.chartUri ? (
                  <Image
                    source={{ uri: row.chartUri }}
                    style={styles.historyThumb}
                    resizeMode="cover"
                  />
                ) : (
                  <View
                    style={[
                      styles.historyThumb,
                      styles.historyThumbEmpty,
                      { borderColor: hexToRgba(accent, 0.35) },
                    ]}
                  >
                    <MaterialCommunityIcons
                      name="chart-line"
                      size={16}
                      color={BASE.muted}
                    />
                  </View>
                )}
                <View style={styles.historyMain}>
                  <Text style={styles.historyTitle}>
                    {row.symbol}
                    {row.timeframe && row.timeframe !== '—'
                      ? ` · ${row.timeframe}`
                      : ''}
                  </Text>
                  <Text style={styles.historySub}>
                    {row.lotSize} lot · {row.trades} trade
                    {row.trades === 1 ? '' : 's'} · {formatWhen(row.at)}
                  </Text>
                </View>
                <View style={styles.historyRight}>
                  <Text style={[styles.historyBias, { color: accent }]}>
                    {row.bias}
                  </Text>
                  <Text style={styles.historyConf}>{row.confidence}%</Text>
                </View>
              </Pressable>
            ))
          )}
        </View>

        {/* Trade Engine only when ready for detecting / mid-pipeline — at end */}
        {stage2 === 'done' ||
        stage3 === 'active' ||
        stage3 === 'done' ||
        stage4 === 'active' ||
        stage4 === 'done' ||
        stage3 === 'error' ? (
          <TradeEnginePanel
            accent={accent}
            stages={stages}
            liveEngine={liveEngine}
          />
        ) : null}
      </ScrollView>

      <Modal
        visible={scanPromptOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setScanPromptOpen(false)}
      >
        <View style={styles.centerBackdrop}>
          <View style={[styles.promptCard, { borderColor: accent }]}>
            <Text style={styles.promptEyebrow}>Detected from chart</Text>
            <Text style={styles.promptTitle}>
              {symbol}
              {timeframe ? (
                <Text style={styles.promptTf}> · {timeframe}</Text>
              ) : null}
            </Text>
            <Text style={styles.promptBody}>
              Chart is locked in the radar. Set lot size and trades, then tap
              Scan now for a ~5s analyzing pass. Auto Open sends on a Buy/Sell
              signal (OrderSend); manual asks right after scan.
            </Text>
            <LotTradesFields
              accent={accent}
              lotRaw={lotRaw}
              setLotRaw={setLotRaw}
              tradesRaw={tradesRaw}
              setTradesRaw={setTradesRaw}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Scan now"
              onPress={runScan}
              style={({ pressed }) => [
                styles.promptPrimary,
                { borderColor: accent, opacity: pressed ? 0.88 : 1 },
              ]}
            >
              <LinearGradient
                colors={[
                  hexToRgba(accent, 0.6),
                  hexToRgba(accent, 0.2),
                  '#0A0000',
                ]}
                start={{ x: 0.2, y: 0 }}
                end={{ x: 0.9, y: 1 }}
                style={styles.promptPrimaryGrad}
              >
                <MaterialCommunityIcons
                  name="radar"
                  size={18}
                  color={BASE.white}
                />
                <Text style={styles.promptPrimaryText}>Scan now</Text>
              </LinearGradient>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Not now"
              onPress={() => setScanPromptOpen(false)}
              style={styles.promptSecondary}
            >
              <Text style={styles.promptSecondaryText}>Not now</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      <Modal
        visible={executePromptOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setExecutePromptOpen(false)}
      >
        <View style={styles.centerBackdrop}>
          <View
            style={[styles.promptCard, { borderColor: BASE.green }]}
            testID="scanner-execute-popup"
          >
            <Text style={styles.promptEyebrow}>Signal ready</Text>
            <Text style={styles.promptTitle}>Execute trades now?</Text>
            <Text style={styles.promptBody}>
              {symbol}
              {outcome?.timeframe && outcome.timeframe !== '—'
                ? ` · ${outcome.timeframe}`
                : ''}
              {outcome?.bias ? ` · ${outcome.bias}` : ''} ·{' '}
              {outcome?.confidence ?? '—'}% · lot {lotRaw}. Opens the same
              OrderSend path as Auto Open.
            </Text>
            <View style={styles.paramField}>
              <Text style={styles.paramLabel}>Number of trades</Text>
              <View
                style={[
                  styles.paramInputWrap,
                  { borderColor: hexToRgba(BASE.green, 0.55) },
                ]}
              >
                <TextInput
                  value={executeTradesRaw}
                  onChangeText={setExecuteTradesRaw}
                  keyboardType="number-pad"
                  placeholder="1"
                  placeholderTextColor={BASE.dim}
                  style={styles.paramInput}
                  accessibilityLabel="Number of trades to execute"
                  testID="scanner-execute-trades-input"
                />
              </View>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Confirm execute trades"
              disabled={executeBusy}
              onPress={confirmExecuteTrades}
              style={({ pressed }) => [
                styles.promptPrimary,
                {
                  borderColor: BASE.green,
                  opacity: pressed || executeBusy ? 0.85 : 1,
                },
              ]}
            >
              <LinearGradient
                colors={[
                  hexToRgba(BASE.green, 0.65),
                  hexToRgba(BASE.green, 0.2),
                  '#0A0000',
                ]}
                start={{ x: 0.2, y: 0 }}
                end={{ x: 0.9, y: 1 }}
                style={styles.promptPrimaryGrad}
              >
                <Ionicons name="flash" size={18} color={BASE.white} />
                <Text style={styles.promptPrimaryText}>
                  {executeBusy ? 'Sending…' : 'Execute'}
                </Text>
              </LinearGradient>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Cancel execute"
              onPress={() => setExecutePromptOpen(false)}
              style={styles.promptSecondary}
            >
              <Text style={styles.promptSecondaryText}>Not now</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      <Modal
        visible={Boolean(detail)}
        transparent
        animationType="fade"
        onRequestClose={() => setDetail(null)}
      >
        <View style={styles.centerBackdrop}>
          {detail ? (
            <View
              style={[
                styles.detailCard,
                { borderColor: accent, maxHeight: winH * 0.78 },
              ]}
            >
              <View style={styles.detailHeader}>
                <View>
                  <Text style={styles.promptEyebrow}>Scan detail</Text>
                  <Text style={styles.detailTitle}>
                    {detail.symbol}
                    {detail.timeframe && detail.timeframe !== '—'
                      ? ` · ${detail.timeframe}`
                      : ''}
                  </Text>
                </View>
                <Pressable
                  accessibilityLabel="close detail"
                  onPress={() => setDetail(null)}
                  hitSlop={10}
                >
                  <Ionicons name="close" size={22} color={BASE.white} />
                </Pressable>
              </View>
              <ScrollView
                showsVerticalScrollIndicator={false}
                contentContainerStyle={{ gap: 12, paddingBottom: 8 }}
              >
                {detail.chartUri ? (
                  <Image
                    source={{ uri: detail.chartUri }}
                    style={styles.detailChart}
                    resizeMode="contain"
                  />
                ) : null}
                <View style={styles.resultTop}>
                  <Text style={[styles.resultBias, { color: accent }]}>
                    {detail.bias}
                  </Text>
                  <Text style={styles.resultMetaVal}>
                    {detail.confidence}% confidence
                  </Text>
                </View>
                <View style={styles.levelRow}>
                  <View style={styles.levelCell}>
                    <Text style={styles.levelKey}>TP</Text>
                    <Text style={styles.levelVal}>{detail.tp}</Text>
                  </View>
                  <View style={styles.levelCell}>
                    <Text style={styles.levelKey}>SL</Text>
                    <Text style={styles.levelVal}>{detail.sl}</Text>
                  </View>
                </View>
                <Text style={styles.resultNote}>{detail.message}</Text>
                <Text style={styles.historySub}>{formatWhen(detail.at)}</Text>
              </ScrollView>
            </View>
          ) : null}
        </View>
      </Modal>

      <EdgesBottomDock />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: 'transparent' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingBottom: 6,
    gap: 10,
  },
  headerIconBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  headerTitles: { flex: 1 },
  eyebrow: {
    color: BASE.muted,
    fontSize: 10,
    fontWeight: '600',
    letterSpacing: 1.3,
    textTransform: 'uppercase',
  },
  title: {
    color: BASE.white,
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  scansPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1.5,
    minWidth: 46,
    justifyContent: 'center',
  },
  scansPillText: { fontSize: 13, fontWeight: '800' },
  scroll: { flex: 1 },
  scrollBody: {
    paddingHorizontal: 16,
    paddingTop: 6,
    gap: 12,
  },
  engineCompact: {
    gap: 10,
    paddingTop: 4,
    paddingBottom: 2,
  },
  engineCompactHead: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  engineEyebrow: {
    color: BASE.muted,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 1.1,
    textTransform: 'uppercase',
  },
  engineStepIdx: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  engineFocusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  engineFocusNode: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  engineFocusCopy: { flex: 1, gap: 2 },
  engineFocusTitle: {
    fontSize: 15,
    fontWeight: '800',
    letterSpacing: 0.2,
  },
  engineFocusDetail: {
    color: BASE.muted,
    fontSize: 12,
    lineHeight: 16,
  },
  engineLiveDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  engineDots: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingLeft: 2,
  },
  engineDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  radarBlock: {
    alignItems: 'center',
    gap: 8,
    paddingVertical: 4,
  },
  radarOuter: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    overflow: 'hidden',
    backgroundColor: 'rgba(0,0,0,0.75)',
  },
  radarChart: {
    position: 'absolute',
  },
  radarVeil: {
    position: 'absolute',
  },
  radarRing: { position: 'absolute', borderWidth: 1 },
  pulseRing: {
    position: 'absolute',
    borderWidth: 1.5,
  },
  radarCrossH: {
    position: 'absolute',
    width: '78%',
    height: StyleSheet.hairlineWidth,
  },
  radarCrossV: {
    position: 'absolute',
    height: '78%',
    width: StyleSheet.hairlineWidth,
  },
  radarSweepPivot: {
    position: 'absolute',
    height: 3,
    left: '50%',
    top: '50%',
    marginTop: -1.5,
  },
  radarSweepArm: { width: '100%', height: 2, borderRadius: 1 },
  laserTip: {
    position: 'absolute',
    right: -3,
    top: -3,
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  lockFrame: {
    position: 'absolute',
  },
  lockCorner: {
    position: 'absolute',
    width: 18,
    height: 18,
    borderWidth: 2,
  },
  lockTL: { top: 0, left: 0, borderRightWidth: 0, borderBottomWidth: 0 },
  lockTR: { top: 0, right: 0, borderLeftWidth: 0, borderBottomWidth: 0 },
  lockBL: { bottom: 0, left: 0, borderRightWidth: 0, borderTopWidth: 0 },
  lockBR: { bottom: 0, right: 0, borderLeftWidth: 0, borderTopWidth: 0 },
  radarCore: {
    width: 44,
    height: 44,
    borderRadius: 22,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radarStatus: {
    fontSize: 13,
    fontWeight: '800',
    letterSpacing: 1.2,
  },
  statusSub: {
    color: BASE.muted,
    fontSize: 12,
    textAlign: 'center',
    lineHeight: 17,
    maxWidth: 300,
  },
  previewActions: {
    flexDirection: 'row',
    gap: 8,
    width: '100%',
    maxWidth: 320,
  },
  previewBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderWidth: 1.5,
    borderRadius: 999,
    paddingVertical: 9,
    backgroundColor: BASE.panel,
  },
  previewBtnText: { fontSize: 12, fontWeight: '700' },
  sectionLabel: {
    color: BASE.muted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.1,
    textTransform: 'uppercase',
  },
  captureRow: { flexDirection: 'row', gap: 10 },
  captureTile: {
    flex: 1,
    borderWidth: 1.5,
    borderRadius: 16,
    paddingVertical: 14,
    paddingHorizontal: 12,
    backgroundColor: BASE.panel,
    alignItems: 'flex-start',
    gap: 6,
  },
  captureTitle: {
    color: BASE.white,
    fontSize: 14,
    fontWeight: '700',
  },
  captureSub: { color: BASE.muted, fontSize: 11 },
  paramsRow: { flexDirection: 'row', gap: 10 },
  paramField: { flex: 1, gap: 6 },
  paramLabel: { color: BASE.muted, fontSize: 12, fontWeight: '600' },
  paramInputWrap: {
    borderWidth: 1.5,
    borderRadius: 12,
    backgroundColor: BASE.panel,
    paddingHorizontal: 12,
    paddingVertical: Platform.OS === 'web' ? 10 : 8,
  },
  paramInput: {
    color: BASE.white,
    fontSize: 16,
    fontWeight: '700',
    ...(Platform.OS === 'web'
      ? ({ outlineStyle: 'none', outlineWidth: 0 } as object)
      : null),
  },
  runBtn: {
    borderRadius: 14,
    borderWidth: 1.5,
    overflow: 'hidden',
  },
  runGrad: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
  },
  runText: {
    color: BASE.white,
    fontWeight: '800',
    fontSize: 15,
  },
  resultCard: {
    borderWidth: 1.5,
    borderRadius: 16,
    padding: 14,
    gap: 10,
  },
  resultTop: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
  },
  resultEyebrow: {
    color: BASE.muted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1,
    textTransform: 'uppercase',
  },
  resultSym: {
    color: BASE.white,
    fontSize: 14,
    fontWeight: '600',
    marginTop: 4,
  },
  resultBias: { fontSize: 24, fontWeight: '800' },
  confRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  confTrack: { height: 6, borderRadius: 3, overflow: 'hidden' },
  confFill: { height: '100%', borderRadius: 3 },
  levelRow: { flexDirection: 'row', gap: 8 },
  levelCell: {
    flex: 1,
    borderRadius: 12,
    backgroundColor: 'rgba(0,0,0,0.35)',
    paddingVertical: 10,
    paddingHorizontal: 12,
    gap: 4,
  },
  levelKey: {
    color: BASE.muted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.8,
  },
  levelVal: { color: BASE.white, fontSize: 15, fontWeight: '700' },
  resultMetaKey: { color: BASE.muted, fontSize: 13 },
  resultMetaVal: { color: BASE.white, fontSize: 15, fontWeight: '700' },
  resultNote: { color: BASE.muted, fontSize: 13, lineHeight: 18 },
  gateNote: { fontSize: 11, fontWeight: '700', marginTop: 4 },
  tpLadderRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tpChip: {
    borderWidth: 1,
    borderColor: 'rgba(0,200,83,0.35)',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
    backgroundColor: 'rgba(0,200,83,0.08)',
    gap: 2,
  },
  tpChipKey: {
    color: BASE.muted,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.6,
  },
  tpChipVal: { color: BASE.white, fontSize: 13, fontWeight: '800' },
  autoOpenRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    borderWidth: 1.5,
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 14,
    backgroundColor: BASE.panel,
  },
  autoOpenCopy: { flex: 1, gap: 2 },
  autoOpenTitle: { color: BASE.white, fontSize: 14, fontWeight: '800' },
  autoOpenSub: { color: BASE.muted, fontSize: 11, lineHeight: 15 },
  executeAgainBtn: {
    marginTop: 8,
    borderWidth: 1.5,
    borderRadius: 12,
    paddingVertical: 10,
    alignItems: 'center',
    backgroundColor: 'rgba(0,200,83,0.1)',
  },
  executeAgainText: {
    color: BASE.green,
    fontSize: 13,
    fontWeight: '800',
  },
  historyBlock: { gap: 8 },
  historyEmpty: {
    color: BASE.dim,
    fontSize: 12,
    lineHeight: 17,
    paddingVertical: 4,
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1.5,
    borderRadius: 14,
    padding: 10,
    backgroundColor: BASE.panel,
  },
  historyThumb: {
    width: 42,
    height: 42,
    borderRadius: 10,
    backgroundColor: '#111',
  },
  historyThumbEmpty: {
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  historyMain: { flex: 1, gap: 2 },
  historyTitle: { color: BASE.white, fontSize: 13, fontWeight: '700' },
  historySub: { color: BASE.muted, fontSize: 11 },
  historyRight: { alignItems: 'flex-end', gap: 2 },
  historyBias: { fontSize: 13, fontWeight: '800' },
  historyConf: { color: BASE.muted, fontSize: 12, fontWeight: '600' },
  centerBackdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0.72)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 18,
  },
  promptCard: {
    borderRadius: 20,
    borderWidth: 1.5,
    backgroundColor: '#0A0A0A',
    padding: 20,
    gap: 12,
    width: '100%',
    maxWidth: 340,
    alignSelf: 'center',
  },
  detailCard: {
    borderRadius: 20,
    borderWidth: 1.5,
    backgroundColor: '#0A0A0A',
    padding: 18,
    gap: 12,
    width: '100%',
    maxWidth: 360,
    alignSelf: 'center',
  },
  detailHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  detailTitle: {
    color: BASE.white,
    fontSize: 18,
    fontWeight: '800',
    marginTop: 2,
  },
  detailChart: {
    width: '100%',
    height: 160,
    borderRadius: 12,
    backgroundColor: '#111',
  },
  promptEyebrow: {
    color: BASE.muted,
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 1.1,
    textTransform: 'uppercase',
  },
  promptTitle: {
    color: BASE.white,
    fontSize: 26,
    fontWeight: '800',
    letterSpacing: -0.4,
  },
  promptTf: { color: BASE.muted, fontSize: 18, fontWeight: '600' },
  promptBody: {
    color: BASE.muted,
    fontSize: 13,
    lineHeight: 19,
  },
  promptPrimary: {
    borderRadius: 14,
    borderWidth: 1.5,
    overflow: 'hidden',
  },
  promptPrimaryGrad: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
  },
  promptPrimaryText: {
    color: BASE.white,
    fontSize: 15,
    fontWeight: '800',
  },
  promptSecondary: { alignItems: 'center', paddingVertical: 8 },
  promptSecondaryText: {
    color: BASE.muted,
    fontSize: 14,
    fontWeight: '600',
  },
});
