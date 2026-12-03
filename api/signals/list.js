const { applyCors, json, readJsonBody } = require('../_lib/cors');
const { getSupabaseAdmin, sbFetch } = require('../_lib/supabaseAdmin');
const {
  mapSignalEvent,
  upcomingSinceIsoDefault,
} = require('../_lib/signalAccess');

/**
 * GET|POST /api/signals/list
 * Upcoming calendar / direction signals (shared DB via service role).
 * Optional body/query: { sinceIso?, limit? }
 *
 * Default sinceIso = start of current UTC day so today's published
 * directions appear in the floating Upcoming events orb (not only
 * the last hour / full calendar month).
 */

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
    String(body.sinceIso || '').trim() || upcomingSinceIsoDefault();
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
        events: sel.json.map(mapSignalEvent),
        sinceIso,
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
