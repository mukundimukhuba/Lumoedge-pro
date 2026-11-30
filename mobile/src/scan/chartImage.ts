/**
 * Chart Scanner image ingest — normalize picker / screenshot payloads before
 * OCR and /api/scan. Android gallery / Files often hand back oversized PNGs,
 * `image/jpg` MIME aliases, WEBP, or file:// URIs without base64.
 * Re-encode to a compact upright JPEG data URL when a DOM canvas is available
 * (Expo web / Android Chrome). Native keeps a corrected data URL when possible.
 */

const CHART_MAX_EDGE = 1600;
/** Soft cap for data-URL chars (~1.2MB binary) — stays under typical API body limits. */
const CHART_MAX_DATA_URL_CHARS = 1_600_000;
const FALLBACK_EDGES = [1280, 1024, 768] as const;

export type ChartImageAsset = {
  uri?: string | null;
  base64?: string | null;
  mimeType?: string | null;
  width?: number | null;
  height?: number | null;
  fileName?: string | null;
};

function normalizeMime(raw: string | null | undefined): string {
  const m = String(raw || '')
    .toLowerCase()
    .split(';')[0]
    .trim();
  if (!m) return '';
  if (m === 'image/jpg' || m === 'image/pjpeg' || m === 'image/jpeg') {
    return 'image/jpeg';
  }
  if (m === 'image/x-png' || m === 'image/png') return 'image/png';
  if (m === 'image/webp' || m === 'image/x-webp') return 'image/webp';
  if (m === 'image/gif') return 'image/gif';
  if (m === 'image/heic' || m === 'image/heif') return m;
  if (m.startsWith('image/')) return m;
  return '';
}

function mimeFromFileName(name: string | null | undefined): string {
  const n = String(name || '').toLowerCase();
  if (n.endsWith('.png')) return 'image/png';
  if (n.endsWith('.jpg') || n.endsWith('.jpeg')) return 'image/jpeg';
  if (n.endsWith('.webp')) return 'image/webp';
  if (n.endsWith('.gif')) return 'image/gif';
  if (n.endsWith('.heic') || n.endsWith('.heif')) return 'image/heic';
  return '';
}

/** Sniff PNG / JPEG / WEBP / GIF from base64 payload prefix. */
export function sniffImageMimeFromBase64(b64: string): string | null {
  const clean = String(b64 || '').replace(/\s+/g, '');
  if (!clean) return null;
  try {
    const head = clean.slice(0, 48);
    if (typeof atob !== 'function') return null;
    const bin = atob(head);
    const b = Array.from(bin, (c) => c.charCodeAt(0));
    if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e) {
      return 'image/png';
    }
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
      return 'image/jpeg';
    }
    if (
      b.length >= 12 &&
      b[0] === 0x52 &&
      b[1] === 0x49 &&
      b[2] === 0x46 &&
      b[3] === 0x46 &&
      b[8] === 0x57 &&
      b[9] === 0x45 &&
      b[10] === 0x42 &&
      b[11] === 0x50
    ) {
      return 'image/webp';
    }
    if (
      b.length >= 6 &&
      b[0] === 0x47 &&
      b[1] === 0x49 &&
      b[2] === 0x46 &&
      b[3] === 0x38
    ) {
      return 'image/gif';
    }
  } catch {
    return null;
  }
  return null;
}

function parseDataUrl(uri: string): { mime: string; b64: string } | null {
  const m = /^data:([^;,]+)?(;charset=[^;,]+)?(;base64)?,(.*)$/i.exec(
    String(uri || '').split('#')[0],
  );
  if (!m) return null;
  const mime = normalizeMime(m[1] || '') || 'application/octet-stream';
  const isB64 = Boolean(m[3]);
  const payload = m[4] || '';
  if (!isB64) return null;
  return { mime, b64: payload.replace(/\s+/g, '') };
}

function buildDataUrl(mime: string, b64: string): string {
  const safeMime = normalizeMime(mime) || 'image/jpeg';
  return `data:${safeMime};base64,${b64.replace(/\s+/g, '')}`;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  if (typeof btoa !== 'function') {
    throw new Error('base64 encode unavailable');
  }
  return btoa(binary);
}

async function readUriAsDataUrl(
  uri: string,
  hintMime?: string | null,
): Promise<string | null> {
  const src = String(uri || '').trim();
  if (!src) return null;
  if (src.startsWith('data:image/')) return src.split('#')[0];

  try {
    const res = await fetch(src);
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    if (!bytes.length) return null;
    const b64 = bytesToBase64(bytes);
    const sniffed = sniffImageMimeFromBase64(b64);
    const mime =
      sniffed ||
      normalizeMime(hintMime) ||
      normalizeMime(res.headers.get('content-type')) ||
      'image/jpeg';
    return buildDataUrl(mime, b64);
  } catch {
    return null;
  }
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('chart image load failed'));
    img.src = src;
  });
}

async function canvasReencode(
  dataUrl: string,
): Promise<string | null> {
  if (typeof document === 'undefined') return null;
  try {
    let bitmap: ImageBitmap | null = null;
    const parsed = parseDataUrl(dataUrl);
    if (parsed && typeof createImageBitmap === 'function') {
      try {
        if (typeof atob !== 'function') throw new Error('atob unavailable');
        const bin = atob(parsed.b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const blob = new Blob([bytes], {
          type: normalizeMime(parsed.mime) || 'image/jpeg',
        });
        // Honour EXIF orientation when the browser supports it (Android camera /
        // some gallery exports). Screenshots are usually upright already.
        bitmap = await createImageBitmap(blob, {
          imageOrientation: 'from-image',
        } as ImageBitmapOptions);
      } catch {
        bitmap = null;
      }
    }

    const sourceW = bitmap?.width;
    const sourceH = bitmap?.height;
    let draw: CanvasImageSource | null = bitmap;
    let w = sourceW || 0;
    let h = sourceH || 0;

    if (!draw) {
      const img = await loadHtmlImage(dataUrl);
      w = img.naturalWidth || img.width;
      h = img.naturalHeight || img.height;
      draw = img;
    }
    if (!draw || !w || !h) {
      bitmap?.close?.();
      return null;
    }

    const edges = [CHART_MAX_EDGE, ...FALLBACK_EDGES];
    const qualities = [0.82, 0.72, 0.6];
    let best: string | null = null;

    for (const edge of edges) {
      const scale = Math.min(1, edge / Math.max(w, h));
      const tw = Math.max(1, Math.round(w * scale));
      const th = Math.max(1, Math.round(h * scale));
      const canvas = document.createElement('canvas');
      canvas.width = tw;
      canvas.height = th;
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = '#0a0a0a';
      ctx.fillRect(0, 0, tw, th);
      ctx.drawImage(draw, 0, 0, tw, th);
      for (const q of qualities) {
        const out = canvas.toDataURL('image/jpeg', q);
        if (!out || !out.startsWith('data:image/jpeg')) continue;
        best = out;
        if (out.length <= CHART_MAX_DATA_URL_CHARS) {
          bitmap?.close?.();
          return out;
        }
      }
    }

    bitmap?.close?.();
    return best;
  } catch {
    return null;
  }
}

/**
 * Correct MIME + optionally downscale/re-encode a chart data URL for OCR/API.
 * Preserves `#edgesocr=SYMBOL|TF` proof harness fragments when present.
 */
export async function normalizeChartScanImage(
  input: string | null | undefined,
): Promise<string | null> {
  const raw = String(input || '').trim();
  if (!raw) return null;

  const hashIdx = raw.indexOf('#');
  const fragment = hashIdx >= 0 ? raw.slice(hashIdx) : '';
  const withFrag = (url: string) => (fragment ? `${url}${fragment}` : url);

  // Proof harness without real pixels — keep as-is for ocrChartImage.
  if (/[#&]edgesocr=/i.test(raw) && !raw.startsWith('data:image/')) {
    return raw;
  }

  let dataUrl = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
  if (!dataUrl.startsWith('data:')) {
    const fromUri = await readUriAsDataUrl(dataUrl);
    if (!fromUri) return null;
    dataUrl = fromUri;
  }

  const parsed = parseDataUrl(dataUrl);
  if (!parsed) return null;

  const sniffed = sniffImageMimeFromBase64(parsed.b64);
  const mime = sniffed || normalizeMime(parsed.mime) || 'image/jpeg';
  const fixed = buildDataUrl(mime, parsed.b64);

  // Already compact JPEG within budget — keep (preserves iOS-friendly paths).
  if (
    mime === 'image/jpeg' &&
    fixed.length <= CHART_MAX_DATA_URL_CHARS &&
    typeof document === 'undefined'
  ) {
    return withFrag(fixed);
  }

  if (typeof document !== 'undefined') {
    const reencoded = await canvasReencode(fixed);
    if (reencoded) return withFrag(reencoded);
  }

  return withFrag(fixed);
}

/**
 * Build a normalized chart data URL from an Expo ImagePicker asset (or web file).
 */
export async function assetToChartDataUrl(
  asset: ChartImageAsset | null | undefined,
): Promise<string | null> {
  if (!asset) return null;

  if (asset.base64) {
    const sniffed = sniffImageMimeFromBase64(asset.base64);
    const mime =
      sniffed ||
      normalizeMime(asset.mimeType) ||
      mimeFromFileName(asset.fileName) ||
      'image/jpeg';
    return normalizeChartScanImage(buildDataUrl(mime, asset.base64));
  }

  if (asset.uri) {
    const fromUri = await readUriAsDataUrl(asset.uri, asset.mimeType);
    if (fromUri) return normalizeChartScanImage(fromUri);
  }

  return null;
}
