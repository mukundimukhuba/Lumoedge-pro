const {
  normalizeEmail,
  isSuperAdminEmail,
} = require('./superAdmin');
const { sbFetch } = require('./supabaseAdmin');

/**
 * Shared auth helpers for signal_events publish / update / delete.
 * Approved mentors (assistants) and super admin may manage directions.
 */

async function loadMentor(email) {
  const sel = await sbFetch(
    `/rest/v1/mentor_profiles?email=eq.${encodeURIComponent(email)}&select=email,status,portal_role&limit=1`,
  );
  if (!sel.ok || !Array.isArray(sel.json) || !sel.json[0]) return null;
  return sel.json[0];
}

/**
 * @returns {{ ok: true } | { ok: false, status: number, error: string }}
 */
async function assertCanManageSignals(actorEmail) {
  if (isSuperAdminEmail(actorEmail)) return { ok: true };

  const mentor = await loadMentor(actorEmail);
  if (!mentor) {
    return { ok: false, status: 403, error: 'Mentor profile not found' };
  }

  const status = String(mentor.status || '')
    .trim()
    .toLowerCase();
  if (status !== 'approved' && status !== 'demo') {
    return {
      ok: false,
      status: 403,
      error: 'Only approved mentors can publish or edit directions',
    };
  }

  const role = String(mentor.portal_role || 'mentor')
    .trim()
    .toLowerCase();
  // regular_admin is portal staff without mentor tools — block them.
  if (role === 'regular_admin' || role === 'admin') {
    return {
      ok: false,
      status: 403,
      error: 'Regular admins cannot publish directions — use a mentor account',
    };
  }

  return { ok: true };
}

async function loadOwnedEa(eaId, actorEmail) {
  const sel = await sbFetch(
    `/rest/v1/managed_eas?id=eq.${encodeURIComponent(eaId)}&select=id,name,owner_email&limit=1`,
  );
  if (!sel.ok || !Array.isArray(sel.json) || !sel.json[0]) return null;
  const row = sel.json[0];
  const owner = normalizeEmail(row.owner_email);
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

async function loadSignalEvent(id) {
  const sel = await sbFetch(
    `/rest/v1/signal_events?id=eq.${encodeURIComponent(id)}&select=*&limit=1`,
  );
  if (!sel.ok || !Array.isArray(sel.json) || !sel.json[0]) return null;
  return sel.json[0];
}

/**
 * Publisher of the row, or super admin, may edit/delete.
 */
function canEditSignalRow(row, actorEmail) {
  if (isSuperAdminEmail(actorEmail)) return true;
  const publisher = normalizeEmail(
    row.published_by_email || row.publishedByEmail,
  );
  return Boolean(publisher && publisher === actorEmail);
}

/** Upcoming orb default: start of current UTC day (not now-1h). */
function upcomingSinceIsoDefault() {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

function mapSignalEvent(row) {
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

/**
 * Normalize eaIds from body/query (array, CSV, or single id).
 * @returns {string[]}
 */
function parseEaIds(raw) {
  if (raw == null) return [];
  const parts = Array.isArray(raw)
    ? raw
    : String(raw)
        .split(/[,|\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
  const out = [];
  const seen = new Set();
  for (const p of parts) {
    const id = String(p || '').trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * Resolve EA ids the viewer is allowed to see directions for:
 * - managed_eas they own (mentors)
 * - license_keys assigned to their email (clients)
 * - plus any explicitly passed eaIds (active session)
 */
async function resolveViewerEaIds({ viewerEmail, eaIds }) {
  const allowed = new Set(parseEaIds(eaIds));
  const email = normalizeEmail(viewerEmail);
  if (!email) {
    return [...allowed];
  }

  try {
    const owned = await sbFetch(
      `/rest/v1/managed_eas?owner_email=eq.${encodeURIComponent(email)}&select=id`,
    );
    if (owned.ok && Array.isArray(owned.json)) {
      for (const row of owned.json) {
        const id = String(row.id || '').trim();
        if (id) allowed.add(id);
      }
    }
  } catch {
    /* best-effort */
  }

  try {
    const keys = await sbFetch(
      `/rest/v1/license_keys?assignee_email=eq.${encodeURIComponent(email)}&select=ea_id`,
    );
    if (keys.ok && Array.isArray(keys.json)) {
      for (const row of keys.json) {
        const id = String(row.ea_id || row.eaId || '').trim();
        if (id) allowed.add(id);
      }
    }
  } catch {
    /* best-effort */
  }

  return [...allowed];
}

/**
 * EA-scoped directions: rows with ea_id only visible to viewers who have
 * that EA. Rows with no ea_id stay broadcast (assistant / unscoped).
 *
 * @param {Array<Record<string, unknown>>} rows raw or mapped rows
 * @param {{ eaIds?: string[], includeAll?: boolean }} opts
 */
function filterSignalEventsByEaAccess(rows, opts = {}) {
  if (!Array.isArray(rows)) return [];
  if (opts.includeAll) return rows;
  const allowed = new Set(parseEaIds(opts.eaIds));
  return rows.filter((row) => {
    const eaId = String(
      row.ea_id != null
        ? row.ea_id
        : row.eaId != null
          ? row.eaId
          : '',
    ).trim();
    if (!eaId) return true; // unscoped broadcast
    return allowed.has(eaId);
  });
}

module.exports = {
  loadMentor,
  assertCanManageSignals,
  loadOwnedEa,
  loadSignalEvent,
  canEditSignalRow,
  upcomingSinceIsoDefault,
  mapSignalEvent,
  parseEaIds,
  resolveViewerEaIds,
  filterSignalEventsByEaAccess,
};
