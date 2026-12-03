const { applyCors, json, readJsonBody } = require('../_lib/cors');
const { getSupabaseAdmin, sbFetch } = require('../_lib/supabaseAdmin');
const { normalizeEmail } = require('../_lib/superAdmin');
const {
  assertCanManageSignals,
  loadOwnedEa,
  loadSignalEvent,
  canEditSignalRow,
  mapSignalEvent,
} = require('../_lib/signalAccess');

/**
 * POST /api/signals/update
 * Mentors Portal: edit a published direction / calendar signal.
 *
 * Body: {
 *   actorEmail, id,
 *   title?, direction?, symbol?, startsAt?, note?,
 *   eaId?, eaName?, clearEa?
 * }
 *
 * Actor must be the publisher or super admin.
 */

const DIRS = new Set(['buy', 'sell', 'watch', 'news']);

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

  const id = String(body.id || '').trim();
  if (!id) {
    return json(res, 400, { ok: false, error: 'id is required' });
  }

  try {
    const access = await assertCanManageSignals(actorEmail);
    if (!access.ok) {
      return json(res, access.status, { ok: false, error: access.error });
    }

    const existing = await loadSignalEvent(id);
    if (!existing) {
      return json(res, 404, { ok: false, error: 'Signal not found' });
    }
    if (!canEditSignalRow(existing, actorEmail)) {
      return json(res, 403, {
        ok: false,
        error: 'Only the publisher (or Super Admin) can edit this direction',
      });
    }

    const patch = {};

    if (body.title != null) {
      const title = String(body.title || '').trim();
      if (!title) {
        return json(res, 400, { ok: false, error: 'title cannot be empty' });
      }
      patch.title = title;
    }

    if (body.direction != null) {
      const direction = String(body.direction || '')
        .trim()
        .toLowerCase();
      if (!DIRS.has(direction)) {
        return json(res, 400, {
          ok: false,
          error: 'direction must be buy, sell, watch, or news',
        });
      }
      patch.direction = direction;
    }

    if (body.symbol !== undefined) {
      const symbolRaw = String(body.symbol || '')
        .trim()
        .toUpperCase();
      patch.symbol = symbolRaw || null;
    }

    if (body.note !== undefined) {
      const note = String(body.note || '').trim();
      patch.note = note || null;
    }

    if (body.startsAt != null || body.starts_at != null) {
      const startsAtRaw = String(body.startsAt || body.starts_at || '').trim();
      const startsAt = new Date(startsAtRaw).toISOString();
      if (Number.isNaN(Date.parse(startsAt))) {
        return json(res, 400, { ok: false, error: 'Invalid startsAt' });
      }
      patch.starts_at = startsAt;
    }

    const clearEa = Boolean(body.clearEa);
    const eaId = String(body.eaId || body.ea_id || '').trim();
    if (clearEa) {
      patch.ea_id = null;
      patch.ea_name = null;
    } else if (eaId) {
      const existingEaId = String(existing.ea_id || existing.eaId || '').trim();
      if (eaId === existingEaId) {
        // Keep the same EA attachment (e.g. SA editing another mentor's signal).
        if (body.eaName !== undefined || body.ea_name !== undefined) {
          const eaName = String(body.eaName || body.ea_name || '').trim();
          patch.ea_name =
            eaName ||
            (existing.ea_name != null ? String(existing.ea_name) : null);
        }
      } else {
        const ea = await loadOwnedEa(eaId, actorEmail);
        if (!ea) {
          return json(res, 404, {
            ok: false,
            error: 'EA not found. Create it under Manage EAs first.',
          });
        }
        if (ea.forbidden) {
          return json(res, 403, {
            ok: false,
            error: 'Not allowed to attach another mentor’s EA',
          });
        }
        patch.ea_id = ea.id;
        patch.ea_name =
          String(body.eaName || body.ea_name || '').trim() || ea.name || null;
      }
    } else if (body.eaName !== undefined || body.ea_name !== undefined) {
      const eaName = String(body.eaName || body.ea_name || '').trim();
      patch.ea_name = eaName || null;
    }

    if (Object.keys(patch).length === 0) {
      return json(res, 400, { ok: false, error: 'No fields to update' });
    }

    let upd = await sbFetch(
      `/rest/v1/signal_events?id=eq.${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: patch,
        prefer: 'return=representation',
      },
    );

    if (
      !upd.ok &&
      /ea_id|ea_name|PGRST204|column/i.test(
        String(upd.json?.message || upd.text || ''),
      )
    ) {
      const { ea_id: _a, ea_name: _b, ...legacy } = patch;
      if (Object.keys(legacy).length === 0) {
        return json(res, 502, {
          ok: false,
          error: 'EA columns missing — apply migration 011_signal_events_ea',
        });
      }
      upd = await sbFetch(
        `/rest/v1/signal_events?id=eq.${encodeURIComponent(id)}`,
        {
          method: 'PATCH',
          body: legacy,
          prefer: 'return=representation',
        },
      );
    }

    if (!upd.ok) {
      return json(res, 502, {
        ok: false,
        error:
          upd.json?.message ||
          upd.text?.slice(0, 200) ||
          'Could not update signal_events',
      });
    }

    const saved =
      Array.isArray(upd.json) && upd.json[0]
        ? mapSignalEvent(upd.json[0])
        : mapSignalEvent({ ...existing, ...patch });

    return json(res, 200, { ok: true, event: saved });
  } catch (err) {
    return json(res, 500, {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
