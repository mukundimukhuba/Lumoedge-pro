const { applyCors, json, readJsonBody } = require('../_lib/cors');
const { safeFailPayload } = require('../_lib/safeErrors');
const { getSupabaseAdmin } = require('../_lib/supabaseAdmin');
const { clearDeviceBindForAdmin } = require('../_lib/licenseExclusivity');

/**
 * POST /api/licenses/clear-device
 * Body: { keyId?, assigneeEmail?, actorEmail }
 * Super-admin reclaim: clears device_id so the client can activate on a new
 * phone. Pass assigneeEmail to clear every live bind for that client (preferred
 * when the install reminted device_id). Does not revoke or expire the sub.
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
      ...safeFailPayload(503, 'supabase admin not configured', {
        code: 'config',
      }),
      configured: false,
    });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    return json(res, 400, { ok: false, error: 'Invalid JSON body' });
  }

  const result = await clearDeviceBindForAdmin({
    keyId: body.keyId || body.id || body.key_id || '',
    assigneeEmail:
      body.assigneeEmail ||
      body.assignee_email ||
      body.clientEmail ||
      body.client_email ||
      body.email ||
      '',
    actorEmail: body.actorEmail || body.actor_email || '',
  });

  if (!result.ok) {
    return json(res, result.status || 400, {
      ok: false,
      error: result.error,
      code: result.code,
      userMessage: result.error,
      configured: true,
    });
  }

  return json(res, 200, {
    ok: true,
    cleared: true,
    clearedCount: result.clearedCount ?? (result.keyId ? 1 : 0),
    keyId: result.keyId,
    keyIds: result.keyIds || (result.keyId ? [result.keyId] : []),
    assigneeEmail: result.assigneeEmail,
    configured: true,
  });
};
