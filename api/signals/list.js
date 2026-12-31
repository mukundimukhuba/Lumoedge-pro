const { applyCors, json, readJsonBody } = require('../_lib/cors');
const { getSupabaseAdmin, sbFetch } = require('../_lib/supabaseAdmin');
const { isSuperAdminEmail, normalizeEmail } = require('../_lib/superAdmin');
const {
  mapSignalEvent,
  upcomingSinceIsoDefault,
  resolveViewerEaIds,
  filterSignalEventsByEaAccess,
} = require('../_lib/signalAccess');

/**
 * GET|POST /api/signals/list
 * Upcoming calendar / direction signals (shared DB via service role).
 *
 * Optional body/query:
 *   { sinceIso?, limit?, eaIds?, viewerEmail?, includeAll? }
 *
 * EA scoping (default on):
 *   - Rows with ea_id only return when the viewer has that EA
 *     (passed eaIds ∪ licenses assigned to viewerEmail ∪ owned managed_eas).
 *   - Rows with no ea_id remain broadcast (assistant / unscoped).
 *   - includeAll=true only for super admin (mentor portal oversight).
 *
 * Default sinceIso = start of current UTC day so today's published
 * directions appear in the floating Upcoming events orb.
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
        eaIds: u.searchParams.get('eaIds') || undefined,
        viewerEmail:
          u.searchParams.get('viewerEmail') ||
          u.searchParams.get('email') ||
          undefined,
        includeAll: u.searchParams.get('includeAll') || undefined,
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
  const viewerEmail = normalizeEmail(
    body.viewerEmail || body.viewer_email || body.email || body.actorEmail,
  );
  const wantAll =
    body.includeAll === true ||
    body.includeAll === 'true' ||
    body.includeAll === 1 ||
    body.includeAll === '1';
  const includeAll = wantAll && isSuperAdminEmail(viewerEmail);

  try {
    const path =
      `/rest/v1/signal_events?select=*` +
      `&starts_at=gte.${encodeURIComponent(sinceIso)}` +
      `&order=starts_at.asc` +
      `&limit=${Math.min(200, limit * 4)}`;
    const sel = await sbFetch(path);
    if (sel.ok && Array.isArray(sel.json)) {
      const eaIds = includeAll
        ? []
        : await resolveViewerEaIds({
            viewerEmail,
            eaIds: body.eaIds || body.ea_ids || body.eaId,
          });
      const filtered = filterSignalEventsByEaAccess(sel.json, {
        eaIds,
        includeAll,
      }).slice(0, limit);
      return json(res, 200, {
        ok: true,
        events: filtered.map(mapSignalEvent),
        sinceIso,
        scoped: !includeAll,
        eaIds: includeAll ? undefined : eaIds,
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
