/**
 * Shared API origin for Expo web + Android/iOS.
 * Production website + serverless APIs: https://lumoedgepro.vercel.app
 * Never embeds secrets — only the public origin.
 */
import { Platform } from 'react-native';
import Constants from 'expo-constants';

/** Live Vercel deployment (website + `/api/*`). */
export const PRODUCTION_API_ROOT = 'https://lumoedgepro.vercel.app';

/**
 * Optional external vision host. Empty by default — lumoedge.com /api/scan* is 404.
 * Set EXPO_PUBLIC_VISION_HOST only when a real vision upstream is available.
 * Chart/Auto Scan use same-origin Vercel `/api/scan*` (live MT5 candles).
 */
export const LUMOEDGE_VISION_HOST = String(
  (typeof process !== 'undefined' &&
    (process.env.EXPO_PUBLIC_VISION_HOST ||
      process.env.EXPO_PUBLIC_LUMOEDGE_VISION_HOST)) ||
    '',
).trim().replace(/\/+$/, '');

type Extra = { apiRoot?: string };

function readExtraApiRoot(): string {
  const extra =
    (Constants.expoConfig?.extra as Extra | undefined) ||
    ((Constants as { manifest?: { extra?: Extra } }).manifest?.extra as
      | Extra
      | undefined) ||
    {};
  return String(extra?.apiRoot || '').trim();
}

function normalizeRoot(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/\/+$/, '');
}

/**
 * Resolve API root used by brokers, scan, licenses, mentors, subscriptions.
 *
 * Priority:
 * 1. `EXPO_PUBLIC_API_ROOT` / `API_ROOT` / `extra.apiRoot` (local Android → host machine)
 * 2. Web same-origin (Vercel) or Expo web → local brokers-dev `:8787`
 * 3. Native (Android/iOS) → production Vercel
 */
export function getApiRoot(): string {
  const fromEnv =
    (typeof process !== 'undefined' &&
      (process.env.EXPO_PUBLIC_API_ROOT || process.env.API_ROOT)) ||
    '';
  const override = normalizeRoot(fromEnv || readExtraApiRoot());
  if (override) return override;

  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const { hostname, port, origin } = window.location;
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '[::1]'
    ) {
      if (port === '8081' || port === '19006' || port === '8082') {
        return 'http://127.0.0.1:8787';
      }
    }
    return origin || PRODUCTION_API_ROOT;
  }

  // Android / iOS — hit the same production APIs as the website.
  return PRODUCTION_API_ROOT;
}

/** Absolute URL helper (safe when root is empty). */
export function apiUrl(path: string): string {
  const root = getApiRoot();
  const p = path.startsWith('/') ? path : `/${path}`;
  if (!root) return p;
  return `${root}${p}`;
}
