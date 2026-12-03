const { applyCors, json, readJsonBody } = require('../_lib/cors');
const { getSupabaseAdmin, sbFetch } = require('../_lib/supabaseAdmin');
const {
  normalizeEmail,
  isSuperAdminEmail,
} = require('../_lib/superAdmin');

/**
 * POST /api/signals/publish
 * Mentors Portal → Add Directions: create a real calendar signal_events row.
 *
 * Body: {
 *   actorEmail, title, direction, symbol?, startsAt, note?,
 *   eaId, eaName?
 * }
 *
 * Requires approved mentor (or super admin). eaId must be owned by actor
 * (managed_eas.owner_email) unless super admin publishing under own catalog.
 */

const DIRS = new Set(['buy', 'sell', 'watch', 'news']);

function uid(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;
}

function mapEvent(row) {
  const dir = String(row.direction || 'watch').toLowerCase();
  return {
    id: String(row.id),
    title: String(row.title || ''),
    direction:
      dir === 'buy' || dir === 'sell' || dir === 'news' ? dir : 'watch',
    symbol: row.symbol != null ? String(row.symbol) : null,
    startsAt: String(row.starts_at || new Date().toISOString()),
    note: row.note != null ? String(row.note) : null,
    publishedByEmail:
      row.published_by_email != null ? String(row.published_by_email) : null,
    eaId: row.ea_id != null ? String(row.ea_id) : null,
    eaName: row.ea_name != null ? String(row.ea_name) : null,
    createdAt: String(row.created_at || new Date().toISOString()),
  };
}

async function loadMentor(email) {
  const sel = await sbFetch(
    `/rest/v1/mentor_profiles?email=eq.${encodeURIComponent(email)}&select=email,status,portal_role&limit=1`,
  );
  if (!sel.ok || !Array.isArray(sel.json) || !sel.json[0]) return null;
  return sel.json[0];
}

async function loadOwnedEa(eaId, actorEmail) {
  const sel = await sbFetch(
    `/rest/v1/managed_eas?id=eq.${encodeURIComponent(eaId)}&select=id,name,owner_email&limit=1`,
  );
  if (!sel.ok || !Array.isArray(sel.json) || !sel.json[0]) return null;
  const row = sel.json[0];
  const owner = normalizeEmail(row.owner_email);
  // Catalog privacy: Directions may only target EAs owned by the actor
  // (including super admin — never other mentors' robots).
  if (owner && owner !== actorEmail) {
    return { forbidden: true };
  }
  if (!owner && !isSuperAdminEmail(actorEmail)) {
    return { forbidden: true };
  }
  return {
    id: String(row.id),
    name: String(row.name || ''),
    ownerEmail: owner || null,
  };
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
  if (!eaId) {
    return json(res, 400, {
      ok: false,
      error: 'Choose which EA this direction goes to (eaId).',
    });
  }

  try {
    if (!isSuperAdminEmail(actorEmail)) {
      const mentor = await loadMentor(actorEmail);
      if (!mentor) {
        return json(res, 403, {
          ok: false,
          error: 'Mentor profile not found',
        });
      }
      const status = String(mentor.status || '')
        .trim()
        .toLowerCase();
      if (status !== 'approved' && status !== 'demo') {
        return json(res, 403, {
          ok: false,
          error: 'Only approved mentors can publish directions',
        });
      }
    }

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
        error: 'Not allowed to publish directions for another mentor’s EA',
      });
    }

    const symbolRaw = String(body.symbol || '').trim().toUpperCase();
    const note = String(body.note || '').trim();
    const eaName =
      String(body.eaName || body.ea_name || '').trim() || ea.name || null;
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
      ea_id: ea.id,
      ea_name: eaName,
      created_at: createdAt,
    };

    // Prefer insert with ea columns; fall back if migration not applied yet.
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
      if (upsert.ok) {
        // Store EA in note prefix so calendar still shows association
        // until migration 011 is applied.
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
        ? mapEvent({ ...row, ...upsert.json[0] })
        : mapEvent(row);

    return json(res, 200, { ok: true, event: saved });
  } catch (err) {
    return json(res, 500, {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
