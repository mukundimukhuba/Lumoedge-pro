const { applyCors, json, readJsonBody } = require('../_lib/cors');
const { safeFailPayload } = require('../_lib/safeErrors');
const { isSuperAdminEmail, normalizeEmail } = require('../_lib/superAdmin');
const { isConfigured, sendEmail, getFromAddress, usingTestFrom } = require('../_lib/resend');
const { buildTemplate } = require('../_lib/emailTemplates');

/**
 * POST /api/email/send
 * Server-side transactional send (never expose RESEND_API_KEY to clients).
 *
 * Body: {
 *   actorEmail,           // required — super admin only
 *   template,             // welcome_signup | license_key | hello_world
 *   to?,                  // defaults from template vars
 *   vars?: { ... },       // template variables
 *   dryRun?: boolean      // build + validate only, no send
 * }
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
      error: 'Only the super admin can send transactional email via this route.',
      code: 'forbidden',
    });
  }

  const templateName = String(body.template || body.templateName || '').trim();
  const vars = body.vars && typeof body.vars === 'object' ? body.vars : {};
  const built = buildTemplate(templateName, vars);
  if (!built) {
    return json(res, 400, {
      ok: false,
      error:
        'Unknown template. Use welcome_signup, license_key, or hello_world.',
      code: 'unknown_template',
    });
  }

  const to =
    normalizeEmail(body.to || body.email || vars.assigneeEmail || vars.email) ||
    '';
  if (!to || !to.includes('@')) {
    return json(res, 400, {
      ok: false,
      error: 'Valid to / email required',
      code: 'bad_to',
    });
  }

  const dryRun = Boolean(body.dryRun || body.dry_run);
  const from = getFromAddress();
  const configured = isConfigured();

  if (dryRun) {
    return json(res, 200, {
      ok: true,
      dryRun: true,
      configured,
      from,
      usingTestFrom: usingTestFrom(),
      to,
      template: built.template,
      subject: built.subject,
      hint: usingTestFrom()
        ? 'RESEND_FROM unset — using onboarding@resend.dev (Resend test mode). Production needs a verified domain + RESEND_FROM.'
        : undefined,
    });
  }

  if (!configured) {
    return json(res, 503, {
      ok: false,
      skipped: true,
      error:
        'Email not configured (RESEND_API_KEY missing). Set it in Vercel Environment Variables, then redeploy.',
      code: 'not_configured',
      configured: false,
      from,
      usingTestFrom: usingTestFrom(),
    });
  }

  try {
    const result = await sendEmail({
      to,
      subject: built.subject,
      html: built.html,
      text: built.text,
      tags: [{ name: 'template', value: built.template }],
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
    return json(res, 502, safeFailPayload(502, err, { code: 'email_send' }));
  }
};
