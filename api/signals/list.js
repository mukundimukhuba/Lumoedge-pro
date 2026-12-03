const { applyCors, json, readJsonBody } = require('../_lib/cors');
const { getSupabaseAdmin, sbFetch } = require('../_lib/supabaseAdmin');

/**
 * GET|POST /api/signals/list
 * Upcoming calendar / direction signals (shared DB via service role).
 * Optional body/query: { sinceIso?, limit? }
 */

function mapEvent(row) {
  const dir = String(row.direction || 'watch').toLowerCase();
  return {
    id: String(row.id),
    title: String(row.title || ''),
    direction:
      dir === 'buy' || dir === 'sell' || dir === 'news' ? dir : 'watch',
    symbol: row.symbol != null ? String(row.symbol) : null,
    startsAt: String(row.starts_at || row.startsAt || new Date().toISOString()),
    note: row.note != null ? String(row.note) : null,
    publishedByEmail:
      row.published_by_email != null
        ? String(row.published_by_email)
        : row.publishedByEmail != null
          ? String(row.publishedByEmail)
          : null,
    eaId:
      row.ea_id != null
        ? String(row.ea_id)
        : row.eaId != null
          ? String(row.eaId)
          : null,
    eaName:
      row.ea_name != null
        ? String(row.ea_name)
        : row.eaName != null
          ? String(row.eaName)
          : null,
    createdAt: String(
      row.created_at || row.createdAt || new Date().toISOString(),
    ),
  };
}

module.exports = async function handler(req, res) {
  applyCors(res);
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }
  if (req.method !== 'GET' && req.method !== 'POST') {
    return json(res, 405, { error: 'Method not allowed' });
  }

  const admin = getSupabaseAdmin();
  if (!admin.configured) {
    return json(res, 503, {
      ok: false,
      error: 'Supabase service role not configured.',
      configured: false,
    });
  }

  let body = {};
  if (req.method === 'GET') {
    try {
      const u = new URL(req.url || '', 'http://localhost');
      body = {
        sinceIso: u.searchParams.get('sinceIso') || undefined,
        limit: u.searchParams.get('limit') || undefined,
      };
    } catch {
      body = {};
    }
  } else {
    try {
      body = await readJsonBody(req);
    } catch {
      return json(res, 400, { ok: false, error: 'Invalid JSON body' });
    }
  }

  const sinceIso =
    String(body.sinceIso || '').trim() ||
    new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const limit = Math.min(
    100,
    Math.max(1, Math.floor(Number(body.limit) || 50)),
  );

  try {
    const path =
      `/rest/v1/signal_events?select=*` +
      `&starts_at=gte.${encodeURIComponent(sinceIso)}` +
      `&order=starts_at.asc` +
      `&limit=${limit}`;
    const sel = await sbFetch(path);
    if (sel.ok && Array.isArray(sel.json)) {
      return json(res, 200, {
        ok: true,
        events: sel.json.map(mapEvent),
      });
    }
    return json(res, 502, {
      ok: false,
      error:
        sel.json?.message ||
        sel.text?.slice(0, 200) ||
        'Could not list signal_events',
    });
  } catch (err) {
    return json(res, 500, {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
