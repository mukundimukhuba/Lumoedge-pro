const { applyCors, json, readJsonBody } = require('../_lib/cors');
const { getSupabaseAdmin, sbFetch } = require('../_lib/supabaseAdmin');
const { normalizeEmail } = require('../_lib/superAdmin');
const {
  assertCanManageSignals,
  loadOwnedEa,
  mapSignalEvent,
} = require('../_lib/signalAccess');

/**
 * POST /api/signals/publish
 * Mentors Portal → Add Directions: create a real calendar signal_events row.
 *
 * Body: {
 *   actorEmail, title, direction, symbol?, startsAt, note?,
 *   eaId?, eaName?
 * }
 *
 * Requires approved mentor / demo / super admin (not regular_admin).
 * eaId is optional — assistants can publish without owning an EA.
 * When eaId is set, it must be owned by the actor.
 */

const DIRS = new Set(['buy', 'sell', 'watch', 'news']);

function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

module.exports = async function handler(req, res) {
  applyCors(res);
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }
  if (req.method !== 'POST') {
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

  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    return json(res, 400, { ok: false, error: 'Invalid JSON body' });
  }

  const actorEmail = normalizeEmail(
    body.actorEmail || body.actor_email || body.publishedByEmail,
  );
  if (!actorEmail) {
    return json(res, 401, { ok: false, error: 'actorEmail is required' });
  }

  const title = String(body.title || '').trim();
  if (!title) {
    return json(res, 400, { ok: false, error: 'title is required' });
  }

  const direction = String(body.direction || 'watch')
    .trim()
    .toLowerCase();
  if (!DIRS.has(direction)) {
    return json(res, 400, {
      ok: false,
      error: 'direction must be buy, sell, watch, or news',
    });
  }

  const startsAtRaw = String(body.startsAt || body.starts_at || '').trim();
  const startsAt = startsAtRaw
    ? new Date(startsAtRaw).toISOString()
    : new Date().toISOString();
  if (Number.isNaN(Date.parse(startsAt))) {
    return json(res, 400, { ok: false, error: 'Invalid startsAt' });
  }

  const eaId = String(body.eaId || body.ea_id || '').trim();

  try {
    const access = await assertCanManageSignals(actorEmail);
    if (!access.ok) {
      return json(res, access.status, { ok: false, error: access.error });
    }

    let ea = null;
    if (eaId) {
      ea = await loadOwnedEa(eaId, actorEmail);
      if (!ea) {
        return json(res, 404, {
          ok: false,
          error: 'EA not found. Create it under Manage EAs first.',
        });
      }
      if (ea.forbidden) {
        return json(res, 403, {
          ok: false,
          error: 'Not allowed to publish directions for another mentor’s EA',
        });
      }
    }

    const symbolRaw = String(body.symbol || '').trim().toUpperCase();
    const note = String(body.note || '').trim();
    const eaName = ea
      ? String(body.eaName || body.ea_name || '').trim() || ea.name || null
      : String(body.eaName || body.ea_name || '').trim() || null;
    const id = String(body.id || '').trim() || uid('evt');
    const createdAt = new Date().toISOString();

    const row = {
      id,
      title,
      direction,
      symbol: symbolRaw || null,
      starts_at: startsAt,
      note: note || null,
      published_by_email: actorEmail,
      ea_id: ea ? ea.id : null,
      ea_name: eaName,
      created_at: createdAt,
    };

    let upsert = await sbFetch('/rest/v1/signal_events', {
      method: 'POST',
      body: row,
      prefer: 'resolution=merge-duplicates,return=representation',
    });

    if (
      !upsert.ok &&
      /ea_id|ea_name|PGRST204|column/i.test(
        String(upsert.json?.message || upsert.text || ''),
      )
    ) {
      const { ea_id: _a, ea_name: _b, ...legacy } = row;
      upsert = await sbFetch('/rest/v1/signal_events', {
        method: 'POST',
        body: legacy,
        prefer: 'resolution=merge-duplicates,return=representation',
      });
      if (upsert.ok && ea) {
        const taggedNote = [
          eaName ? `[EA: ${eaName}]` : `[EA: ${ea.id}]`,
          note || '',
        ]
          .filter(Boolean)
          .join(' ')
          .trim();
        await sbFetch(
          `/rest/v1/signal_events?id=eq.${encodeURIComponent(id)}`,
          {
            method: 'PATCH',
            body: { note: taggedNote || null },
            prefer: 'return=minimal',
          },
        );
        row.note = taggedNote || null;
      }
    }

    if (!upsert.ok) {
      return json(res, 502, {
        ok: false,
        error:
          upsert.json?.message ||
          upsert.text?.slice(0, 200) ||
          'Could not publish signal_events',
      });
    }

    const saved =
      Array.isArray(upsert.json) && upsert.json[0]
        ? mapSignalEvent({ ...row, ...upsert.json[0] })
        : mapSignalEvent(row);

    return json(res, 200, { ok: true, event: saved });
  } catch (err) {
    return json(res, 500, {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
