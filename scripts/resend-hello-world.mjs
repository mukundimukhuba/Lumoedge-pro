/**
 * One-shot Resend smoke: Hello World → mukundimukhuba8@icloud.com
 *
 * Usage: npm run email:hello
 *
 * Requires RESEND_API_KEY in the environment (Vercel / local export).
 * Optional RESEND_FROM (else onboarding@resend.dev — Resend test mode).
 * Skips live send when the key is unset — never prints secret values.
 */
import { createRequire } from 'module';
import path from 'path';
import { fileURLToPath } from 'url';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const {
  isConfigured,
  sendEmail,
  getFromAddress,
  usingTestFrom,
} = require(path.join(__dirname, '..', 'api', '_lib', 'resend.js'));
const { helloWorldEmail } = require(path.join(
  __dirname,
  '..',
  'api',
  '_lib',
  'emailTemplates.js',
));

const TO = 'mukundimukhuba8@icloud.com';

async function main() {
  const from = getFromAddress();
  const configured = isConfigured();

  console.log(
    JSON.stringify({
      step: 'preflight',
      configured,
      from,
      usingTestFrom: usingTestFrom(),
      to: TO,
      resendApiKey: configured ? 'set' : 'missing',
    }),
  );

  if (!configured) {
    console.log(
      JSON.stringify({
        ok: false,
        skipped: true,
        reason:
          'RESEND_API_KEY not present in this environment. Set it in Vercel project env (Production + Preview), redeploy, or export locally — then re-run npm run email:hello.',
      }),
    );
    process.exitCode = 0;
    return;
  }

  const built = helloWorldEmail({ name: 'Mukundi' });
  const result = await sendEmail({
    to: TO,
    subject: built.subject,
    html: built.html,
    text: built.text,
    tags: [{ name: 'template', value: 'hello_world' }],
  });

  console.log(
    JSON.stringify({
      ok: result.ok,
      id: result.id || null,
      skipped: Boolean(result.skipped),
      error: result.ok ? null : result.error || null,
      code: result.code || null,
      from: result.from || from,
      to: result.to || [TO],
      usingTestFrom: usingTestFrom(),
    }),
  );

  process.exitCode = result.ok ? 0 : 1;
}

main().catch((err) => {
  console.error(
    JSON.stringify({
      ok: false,
      error: String(err?.message || err).slice(0, 240),
    }),
  );
  process.exitCode = 1;
});
