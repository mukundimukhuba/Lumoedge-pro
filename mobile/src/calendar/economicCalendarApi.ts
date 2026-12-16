import { apiUrl } from '../apiRoot';

export type EconomicImpact = 'High' | 'Medium' | 'Low' | 'Holiday';

export type EventStatus =
  | 'UPCOMING'
  | 'PRE-EVENT SIGNAL'
  | 'RELEASED'
  | 'UPDATED SIGNAL';

export type EconomicSignal = {
  brand: string;
  pair: string;
  direction: 'buy' | 'sell';
  eventName: string;
  expectedScenario: string;
  reason: string;
  riskWarning: string;
  biasLabel: string;
  confidence: string;
  signalType: string;
  signalTypeLabel: string;
};

export type EconomicEvent = {
  id: string;
  title: string;
  currency: string;
  country: string;
  flag: string;
  impact: EconomicImpact;
  startsAt: string;
  startsAtMs: number;
  dateLabel: string;
  timeSast: string;
  dayKey: string;
  forecast: string | null;
  previous: string | null;
  actual: string | null;
  status: EventStatus;
  signal: EconomicSignal | null;
};

export type EconomicCalendarPayload = {
  ok: boolean;
  events: EconomicEvent[];
  brand?: string;
  timezone?: string;
  source?: string | null;
  cached?: boolean;
  upstreamError?: string | null;
  generatedAt?: string;
  includedNextMonth?: boolean;
  upcomingCount?: number;
  highImpactCount?: number;
  signalCount?: number;
  error?: string;
};

export async function fetchEconomicCalendar(opts?: {
  month?: Date;
  includeNextMonth?: boolean;
}): Promise<EconomicCalendarPayload> {
  const month = opts?.month ?? new Date();
  const body = {
    month: new Date(
      Date.UTC(month.getFullYear(), month.getMonth(), 1),
    ).toISOString(),
    includeNextMonth: Boolean(opts?.includeNextMonth),
  };

  try {
    const res = await fetch(apiUrl('/api/calendar/events'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = (await res.json()) as EconomicCalendarPayload;
    if (!data || !Array.isArray(data.events)) {
      return {
        ok: false,
        events: [],
        error: data?.error || 'Invalid calendar response',
      };
    }
    return data;
  } catch (err) {
    return {
      ok: false,
      events: [],
      error: err instanceof Error ? err.message : 'Calendar fetch failed',
    };
  }
}
