/**
 * Server-only Resend wrapper.
 * Reads RESEND_API_KEY from process.env only — never hardcode keys.
 * Optional RESEND_FROM; falls back to onboarding@resend.dev (Resend test mode).
 * Production should set RESEND_FROM to an address on a verified domain.
 */

const DEFAULT_FROM = 'onboarding@resend.dev';
const TEST_MODE_FROM = DEFAULT_FROM;

let _client = undefined;

function getApiKey() {
  const key = process.env.RESEND_API_KEY;
  if (typeof key !== 'string') return '';
  return key.trim();
}

function isConfigured() {
  return Boolean(getApiKey());
}

/** From address: RESEND_FROM if set, else Resend test-mode default. */
function getFromAddress() {
  const from = String(process.env.RESEND_FROM || '')
    .trim();
  return from || DEFAULT_FROM;
}

function usingTestFrom() {
  return getFromAddress() === TEST_MODE_FROM;
}

/**
 * Lazy Resend client. Returns null when key missing (no throw).
 * @returns {import('resend').Resend | null}
 */
function getResendClient() {
  if (_client !== undefined) return _client;
  const key = getApiKey();
  if (!key) {
    _client = null;
    return null;
  }
  try {
    // eslint-disable-next-line global-require
    const { Resend } = require('resend');
    _client = new Resend(key);
    return _client;
  } catch (err) {
    // Package missing or init failure — treat as unavailable.
    // eslint-disable-next-line no-console
    console.error('[resend] client init failed:', String(err?.message || err).slice(0, 200));
    _client = null;
    return null;
  }
}

/**
 * @typedef {{ ok: true, id?: string, skipped?: boolean, reason?: string, from: string, to: string[] }
 *   | { ok: false, error: string, code?: string, skipped?: boolean, from?: string, to?: string[] }} SendResult
 */

/**
 * Send one transactional email via Resend.
 * No-ops with a clear result when RESEND_API_KEY is missing.
 *
 * @param {{
 *   to: string | string[],
 *   subject: string,
 *   html?: string,
 *   text?: string,
 *   from?: string,
 *   replyTo?: string,
 *   tags?: { name: string, value: string }[],
 * }} opts
 * @returns {Promise<SendResult>}
 */
async function sendEmail(opts) {
  const toList = (Array.isArray(opts.to) ? opts.to : [opts.to])
    .map((e) => String(e || '').trim().toLowerCase())
    .filter((e) => e.includes('@'));
  const from = String(opts.from || getFromAddress()).trim() || DEFAULT_FROM;
  const subject = String(opts.subject || '').trim();

  if (!toList.length) {
    return { ok: false, error: 'Valid recipient email required', code: 'bad_to', from, to: toList };
  }
  if (!subject) {
    return { ok: false, error: 'Subject required', code: 'bad_subject', from, to: toList };
  }
  if (!opts.html && !opts.text) {
    return {
      ok: false,
      error: 'html or text body required',
      code: 'bad_body',
      from,
      to: toList,
    };
  }

  if (!isConfigured()) {
    return {
      ok: false,
      skipped: true,
      error:
        'Email not configured (RESEND_API_KEY missing). Set it in Vercel Environment Variables.',
      code: 'not_configured',
      from,
      to: toList,
    };
  }

  const client = getResendClient();
  if (!client) {
    return {
      ok: false,
      skipped: true,
      error: 'Resend client unavailable',
      code: 'client_unavailable',
      from,
      to: toList,
    };
  }

  try {
    const payload = {
      from,
      to: toList,
      subject,
    };
    if (opts.html) payload.html = opts.html;
    if (opts.text) payload.text = opts.text;
    if (opts.replyTo) payload.replyTo = opts.replyTo;
    if (opts.tags) payload.tags = opts.tags;

    const { data, error } = await client.emails.send(payload);
    if (error) {
      // Never echo API key material; keep message short.
      const msg = String(error.message || error || 'Resend send failed').slice(0, 240);
      // eslint-disable-next-line no-console
      console.error('[resend] send failed:', msg);
      return { ok: false, error: msg, code: 'send_failed', from, to: toList };
    }
    return {
      ok: true,
      id: data?.id ? String(data.id) : undefined,
      from,
      to: toList,
    };
  } catch (err) {
    const msg = String(err?.message || err).slice(0, 240);
    // eslint-disable-next-line no-console
    console.error('[resend] send exception:', msg);
    return { ok: false, error: msg, code: 'send_exception', from, to: toList };
  }
}

/** Reset cached client (tests / env changes). */
function resetResendClient() {
  _client = undefined;
}

module.exports = {
  DEFAULT_FROM,
  getApiKey: () => (isConfigured() ? '[set]' : ''),
  isConfigured,
  getFromAddress,
  usingTestFrom,
  getResendClient,
  sendEmail,
  resetResendClient,
};
