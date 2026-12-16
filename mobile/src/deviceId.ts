import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

const DEVICE_ID_KEY = 'edges-device-id-v1';

let cached: string | null = null;
/** Single-flight so concurrent activate/validate/register never mint two ids. */
let inFlight: Promise<string> | null = null;

function randomId() {
  const hex = () =>
    Math.floor(Math.random() * 0xffffffff)
      .toString(16)
      .padStart(8, '0');
  return `dev_${Date.now().toString(36)}_${hex()}${hex().slice(0, 4)}`;
}

function isValidDeviceId(value: string | null | undefined): value is string {
  return Boolean(value && String(value).trim().length >= 8);
}

function webGet(): string | null {
  if (Platform.OS !== 'web' || typeof localStorage === 'undefined') return null;
  try {
    return localStorage.getItem(DEVICE_ID_KEY);
  } catch {
    return null;
  }
}

function webSet(value: string): void {
  if (Platform.OS !== 'web' || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(DEVICE_ID_KEY, value);
  } catch {
    /* ignore */
  }
}

async function readStoredIds(): Promise<{ web: string | null; store: string | null }> {
  let web: string | null = null;
  let store: string | null = null;
  try {
    web = webGet();
  } catch {
    web = null;
  }
  try {
    store = await AsyncStorage.getItem(DEVICE_ID_KEY);
  } catch {
    store = null;
  }
  return { web, store };
}

async function persistId(value: string): Promise<void> {
  webSet(value);
  try {
    await AsyncStorage.setItem(DEVICE_ID_KEY, value);
  } catch {
    /* memory still holds it for this session */
  }
}

/**
 * Prefer an already-persisted id. When web localStorage and AsyncStorage
 * disagree (race / partial clear), keep one winner and re-sync both — never
 * mint a third id that would look like "another device" to exclusivity.
 */
function pickExistingId(web: string | null, store: string | null): string | null {
  const webOk = isValidDeviceId(web) ? web.trim() : null;
  const storeOk = isValidDeviceId(store) ? store.trim() : null;
  if (webOk && storeOk) {
    // AsyncStorage is the durable source on native; on web both usually alias
    // the same backing store. Prefer store when they diverge so a stale
    // localStorage mint cannot orphan a previously bound device.
    return storeOk;
  }
  return storeOk || webOk;
}

/**
 * Force the install id back to a known bound value (e.g. from ActiveEaSession).
 * Prevents a regenerated/minted id from falsely tripping active_other_device.
 */
export async function ensureDeviceId(preferred: string): Promise<string> {
  const next = String(preferred || '').trim();
  if (!isValidDeviceId(next)) {
    return getOrCreateDeviceId();
  }
  cached = next;
  await persistId(next);
  return next;
}

/** Stable per-install device id for license exclusivity binding. */
export async function getOrCreateDeviceId(): Promise<string> {
  if (cached && isValidDeviceId(cached)) return cached;
  if (inFlight) return inFlight;

  inFlight = (async () => {
    // Retry reads once — a single AsyncStorage blip must not mint a new id
    // while the license row is still bound to the previous one.
    let { web, store } = await readStoredIds();
    let existing = pickExistingId(web, store);
    if (!existing) {
      await new Promise((r) => setTimeout(r, 40));
      ({ web, store } = await readStoredIds());
      existing = pickExistingId(web, store);
    }
    if (existing) {
      cached = existing;
      // Reconcile both storages when they drifted.
      if (web !== existing || store !== existing) {
        await persistId(existing);
      }
      return existing;
    }

    const next = randomId();
    cached = next;
    await persistId(next);
    return next;
  })();

  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}
