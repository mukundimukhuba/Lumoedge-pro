const { applyCors, json, readJsonBody } = require('../_lib/cors');
const { getSupabaseAdmin, sbFetch } = require('../_lib/supabaseAdmin');
const { normalizeEmail } = require('../_lib/superAdmin');
const {
  assertCanManageSignals,
  loadSignalEvent,
  canEditSignalRow,
} = require('../_lib/signalAccess');

/**
 * POST /api/signals/delete
 * Mentors Portal: delete a published direction / calendar signal.
 *
 * Body: { actorEmail, id }
 * Actor must be the publisher or super admin.
 */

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
        error: 'Only the publisher (or Super Admin) can delete this direction',
      });
    }

    const del = await sbFetch(
      `/rest/v1/signal_events?id=eq.${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
        prefer: 'return=minimal',
      },
    );

    if (!del.ok) {
      return json(res, 502, {
        ok: false,
        error:
          del.json?.message ||
          del.text?.slice(0, 200) ||
          'Could not delete signal_events',
      });
    }

    return json(res, 200, { ok: true, id });
  } catch (err) {
    return json(res, 500, {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
