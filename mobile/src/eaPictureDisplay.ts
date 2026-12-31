/**
 * Resolve EA / mentor pictures for display.
 * Remote Storage URLs can fail (quota, expired host, offline). Prefer a
 * still-local vault copy of the original upload over a broken image icon.
 * Never invent a replacement photo.
 */

import { useCallback, useEffect, useState } from 'react';
import { Image, Platform } from 'react-native';
import { eaPictureVaultKey, vaultGetPicture } from './pictureVault';

export function isHttpPictureUri(uri: string | null | undefined): uri is string {
  return !!uri && /^https?:\/\//i.test(uri);
}

async function remoteHttpPictureLoads(uri: string): Promise<boolean> {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    return await new Promise((resolve) => {
      const probe = new window.Image();
      probe.onload = () => resolve(true);
      probe.onerror = () => resolve(false);
      probe.src = uri;
    });
  }
  try {
    await Image.prefetch(uri);
    return true;
  } catch {
    return false;
  }
}

/**
 * Pick a display URI:
 * - data/blob/file URIs pass through
 * - http(s): show vault original immediately when present, then switch to
 *   the remote URL only if it actually loads
 * - if remote fails and vault is empty, return null (caller uses mascot)
 */
export async function resolveEaPictureDisplayUri(
  eaId: string | null | undefined,
  remoteUri: string | null | undefined,
): Promise<string | null> {
  if (!remoteUri) {
    if (!eaId) return null;
    return (await vaultGetPicture(eaPictureVaultKey(eaId))) || null;
  }
  if (!isHttpPictureUri(remoteUri)) return remoteUri;

  const vault = eaId
    ? await vaultGetPicture(eaPictureVaultKey(eaId))
    : null;
  const remoteOk = await remoteHttpPictureLoads(remoteUri);
  if (remoteOk) return remoteUri;
  return vault || null;
}

export function useEaPictureWithVaultFallback(
  eaId: string | null | undefined,
  remoteUri: string | null | undefined,
): { uri: string | null; onError: () => void } {
  const remote = remoteUri || null;
  const [resolved, setResolved] = useState<{
    eaId: string | null | undefined;
    remote: string | null;
    uri: string | null;
  }>({ eaId, remote, uri: remote });

  if (resolved.eaId !== eaId || resolved.remote !== remote) {
    setResolved({ eaId, remote, uri: remote });
  }

  const uri =
    resolved.eaId === eaId && resolved.remote === remote
      ? resolved.uri
      : remote;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!remote) {
        if (eaId) {
          const vault = await vaultGetPicture(eaPictureVaultKey(eaId));
          if (!cancelled && vault) {
            setResolved({ eaId, remote, uri: vault });
          }
        }
        return;
      }
      if (!isHttpPictureUri(remote)) {
        return;
      }
      const vault = eaId
        ? await vaultGetPicture(eaPictureVaultKey(eaId))
        : null;
      if (!cancelled && vault) {
        setResolved({ eaId, remote, uri: vault });
      }
      const remoteOk = await remoteHttpPictureLoads(remote);
      if (cancelled) return;
      setResolved({
        eaId,
        remote,
        uri: remoteOk ? remote : vault || null,
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [eaId, remote]);

  const onError = useCallback(() => {
    void (async () => {
      if (eaId) {
        const vault = await vaultGetPicture(eaPictureVaultKey(eaId));
        if (vault && vault !== uri) {
          setResolved({ eaId, remote, uri: vault });
          return;
        }
      }
      setResolved({ eaId, remote, uri: null });
    })();
  }, [eaId, remote, uri]);

  return { uri, onError };
}
