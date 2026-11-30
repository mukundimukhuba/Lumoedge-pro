/**
 * Transactional email templates for Lumo Edge Pro / Mentors Portal.
 * Pure builders — no network I/O.
 */

function escapeHtml(raw) {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Welcome / signup confirmation (mentor portal registration).
 * @param {{ name?: string, mentorName?: string, email?: string }} opts
 */
function welcomeSignupEmail(opts = {}) {
  const name = String(opts.name || opts.mentorName || 'there').trim() || 'there';
  const mentorName = String(opts.mentorName || '').trim();
  const email = String(opts.email || '').trim().toLowerCase();
  const display = escapeHtml(name);
  const mentorLine = mentorName
    ? `<p style="margin:0 0 16px;color:#444;font-size:15px;line-height:1.5;">Mentor display name: <strong>${escapeHtml(mentorName)}</strong></p>`
    : '';
  const emailLine = email
    ? `<p style="margin:0 0 16px;color:#444;font-size:15px;line-height:1.5;">Signed up as: <strong>${escapeHtml(email)}</strong></p>`
    : '';

  const subject = 'Welcome to Lumo Edge Pro Mentors Portal';
  const text = [
    `Hi ${name},`,
    '',
    'Thanks for signing up for the Lumo Edge Pro Mentors Portal.',
    'Your account is pending Super Admin approval. You will be able to manage EAs and license keys once approved.',
    mentorName ? `Mentor display name: ${mentorName}` : '',
    email ? `Signed up as: ${email}` : '',
    '',
    '— Edges / Lumo Edge Pro',
  ]
    .filter(Boolean)
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:Segoe UI,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f4f5;padding:32px 16px;">
    <tr><td align="center">
      <table role="presentation" width="100%" style="max-width:560px;background:#ffffff;border-radius:8px;padding:32px 28px;">
        <tr><td>
          <p style="margin:0 0 8px;color:#111;font-size:22px;font-weight:700;">Welcome to Lumo Edge Pro</p>
          <p style="margin:0 0 16px;color:#444;font-size:15px;line-height:1.5;">Hi ${display},</p>
          <p style="margin:0 0 16px;color:#444;font-size:15px;line-height:1.5;">Thanks for signing up for the Mentors Portal. Your account is <strong>pending Super Admin approval</strong>. Once approved, you can manage EAs and license keys.</p>
          ${mentorLine}
          ${emailLine}
          <p style="margin:24px 0 0;color:#888;font-size:13px;">— Edges / Lumo Edge Pro</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  return { subject, html, text, template: 'welcome_signup' };
}

/**
 * License key delivery to the client assignee.
 * @param {{
 *   assigneeName?: string,
 *   assigneeEmail?: string,
 *   licenseKey: string,
 *   eaName?: string,
 *   licenseDuration?: string,
 *   issuedByEmail?: string,
 * }} opts
 */
function licenseKeyDeliveryEmail(opts = {}) {
  const name =
    String(opts.assigneeName || '').trim() ||
    String(opts.assigneeEmail || '').trim() ||
    'there';
  const key = String(opts.licenseKey || opts.key || '').trim();
  const eaName = String(opts.eaName || 'your EA').trim() || 'your EA';
  const duration = String(opts.licenseDuration || '').trim();
  const issuedBy = String(opts.issuedByEmail || '').trim().toLowerCase();

  const subject = `Your Lumo Edge Pro license key — ${eaName}`;
  const durationLine = duration
    ? `License duration: ${duration}`
    : '';
  const issuedLine = issuedBy ? `Issued by: ${issuedBy}` : '';

  const text = [
    `Hi ${name},`,
    '',
    `Your license key for ${eaName} is ready.`,
    '',
    `License key: ${key}`,
    durationLine,
    issuedLine,
    '',
    'Open Lumo Edge Pro, go to Activate, and enter this key with the email it was issued to.',
    '',
    'Keep this key private. Do not share it.',
    '',
    '— Edges / Lumo Edge Pro',
  ]
    .filter(Boolean)
    .join('\n');

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/></head>
<body style="margin:0;padding:0;background:#f4f4f5;font-family:Segoe UI,Helvetica,Arial,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f4f5;padding:32px 16px;">
    <tr><td align="center">
      <table role="presentation" width="100%" style="max-width:560px;background:#ffffff;border-radius:8px;padding:32px 28px;">
        <tr><td>
          <p style="margin:0 0 8px;color:#111;font-size:22px;font-weight:700;">Your license key</p>
          <p style="margin:0 0 16px;color:#444;font-size:15px;line-height:1.5;">Hi ${escapeHtml(name)},</p>
          <p style="margin:0 0 16px;color:#444;font-size:15px;line-height:1.5;">Your license key for <strong>${escapeHtml(eaName)}</strong> is ready.</p>
          <p style="margin:0 0 8px;color:#111;font-size:13px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;">License key</p>
          <p style="margin:0 0 20px;padding:14px 16px;background:#f4f4f5;border-radius:6px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:15px;color:#111;word-break:break-all;">${escapeHtml(key)}</p>
          ${duration ? `<p style="margin:0 0 8px;color:#444;font-size:14px;">Duration: <strong>${escapeHtml(duration)}</strong></p>` : ''}
          ${issuedBy ? `<p style="margin:0 0 16px;color:#444;font-size:14px;">Issued by: <strong>${escapeHtml(issuedBy)}</strong></p>` : ''}
          <p style="margin:0 0 16px;color:#444;font-size:15px;line-height:1.5;">Open Lumo Edge Pro → Activate, and enter this key with the email it was issued to.</p>
          <p style="margin:0;color:#888;font-size:13px;">Keep this key private. Do not share it.</p>
          <p style="margin:24px 0 0;color:#888;font-size:13px;">— Edges / Lumo Edge Pro</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  return { subject, html, text, template: 'license_key' };
}

/**
 * Simple Hello World / smoke template.
 * @param {{ name?: string }} [opts]
 */
function helloWorldEmail(opts = {}) {
  const name = String(opts.name || 'there').trim() || 'there';
  const subject = 'Lumo Edge Pro — Hello from Resend';
  const text = `Hi ${name},\n\nHello World from Lumo Edge Pro Resend integration.\n\n— Edges / Lumo Edge Pro`;
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"/></head>
<body style="font-family:Segoe UI,Helvetica,Arial,sans-serif;padding:24px;color:#111;">
  <p>Hi ${escapeHtml(name)},</p>
  <p>Hello World from Lumo Edge Pro Resend integration.</p>
  <p style="color:#888;font-size:13px;">— Edges / Lumo Edge Pro</p>
</body></html>`;
  return { subject, html, text, template: 'hello_world' };
}

/**
 * Build a known template by name.
 * @param {string} template
 * @param {Record<string, unknown>} vars
 */
function buildTemplate(template, vars = {}) {
  const t = String(template || '')
    .trim()
    .toLowerCase()
    .replace(/-/g, '_');
  if (t === 'welcome' || t === 'welcome_signup' || t === 'signup') {
    return welcomeSignupEmail(vars);
  }
  if (t === 'license' || t === 'license_key' || t === 'license_delivery') {
    return licenseKeyDeliveryEmail(vars);
  }
  if (t === 'hello' || t === 'hello_world') {
    return helloWorldEmail(vars);
  }
  return null;
}

module.exports = {
  escapeHtml,
  welcomeSignupEmail,
  licenseKeyDeliveryEmail,
  helloWorldEmail,
  buildTemplate,
};
