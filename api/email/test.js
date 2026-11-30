const { applyCors, json, readJsonBody } = require('../_lib/cors');
const { safeFailPayload } = require('../_lib/safeErrors');
const { isSuperAdminEmail, normalizeEmail } = require('../_lib/superAdmin');
const {
  isConfigured,
  sendEmail,
  getFromAddress,
  usingTestFrom,
} = require('../_lib/resend');
const { helloWorldEmail } = require('../_lib/emailTemplates');

/** Default smoke recipient for admin / script tests. */
const DEFAULT_TEST_TO = 'mukundimukhuba8@icloud.com';

/**
 * POST /api/email/test
 * Super-admin gated Hello World / dry-run probe.
 *
 * Body: {
 *   actorEmail,          // required — super admin
 *   to?,                 // default mukundimukhuba8@icloud.com
 *   dryRun?: boolean     // default false; when true, no send
 * }
 *
 * GET /api/email/test — config status only (no send; no secrets leaked).
 */
module.exports = async function handler(req, res) {
  applyCors(res);
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }

  if (req.method === 'GET') {
    return json(res, 200, {
      ok: true,
      configured: isConfigured(),
      from: getFromAddress(),
      usingTestFrom: usingTestFrom(),
      defaultTestTo: DEFAULT_TEST_TO,
      hint: usingTestFrom()
        ? 'RESEND_FROM unset — using onboarding@resend.dev (Resend test mode). Production needs a verified domain + RESEND_FROM.'
        : undefined,
    });
  }

  if (req.method !== 'POST') {
    return json(res, 405, { error: 'Method not allowed' });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    return json(res, 400, { ok: false, error: 'Invalid JSON body' });
  }

  const actorEmail = normalizeEmail(body.actorEmail || body.actor_email);
  if (!isSuperAdminEmail(actorEmail)) {
    return json(res, 403, {
      ok: false,
      error: 'Only the super admin can run the email test endpoint.',
      code: 'forbidden',
    });
  }

  const to =
    normalizeEmail(body.to || body.email) || DEFAULT_TEST_TO;
  const dryRun = Boolean(body.dryRun || body.dry_run);
  const from = getFromAddress();
  const configured = isConfigured();
  const built = helloWorldEmail({ name: 'Mukundi' });

  if (dryRun) {
    return json(res, 200, {
      ok: true,
      dryRun: true,
      configured,
      from,
      usingTestFrom: usingTestFrom(),
      to,
      subject: built.subject,
      template: built.template,
      hint: !configured
        ? 'RESEND_API_KEY not set in this environment — live send would skip. Set it on Vercel, then redeploy.'
        : usingTestFrom()
          ? 'RESEND_FROM unset — using onboarding@resend.dev (Resend test mode). Production needs a verified domain + RESEND_FROM.'
          : undefined,
    });
  }

  if (!configured) {
    return json(res, 503, {
      ok: false,
      skipped: true,
      configured: false,
      error:
        'Email not configured (RESEND_API_KEY missing). Set it in Vercel Environment Variables, then redeploy.',
      code: 'not_configured',
      from,
      to,
      usingTestFrom: usingTestFrom(),
    });
  }

  try {
    const result = await sendEmail({
      to,
      subject: built.subject,
      html: built.html,
      text: built.text,
      tags: [{ name: 'template', value: 'hello_world' }],
    });
    if (!result.ok) {
      return json(res, result.skipped ? 503 : 502, {
        ok: false,
        skipped: Boolean(result.skipped),
        error: result.error,
        code: result.code || 'send_failed',
        configured: true,
        from: result.from || from,
        to: result.to || [to],
      });
    }
    return json(res, 200, {
      ok: true,
      id: result.id,
      template: built.template,
      from: result.from,
      to: result.to,
      usingTestFrom: usingTestFrom(),
    });
  } catch (err) {
    return json(res, 502, safeFailPayload(502, err, { code: 'email_test' }));
  }
};
