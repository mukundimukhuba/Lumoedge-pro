const { applyCors, json, readJsonBody } = require('../_lib/cors');
const { buildCalendarPayload } = require('../_lib/economicCalendar');

/**
 * GET|POST /api/calendar/events
 * Dynamic economic calendar + Lumoedge Pro XAUUSD pre-event bias cards.
 *
 * Optional body/query: { month?: ISO date in month, includeNextMonth?: bool, force?: bool }
 */

module.exports = async function handler(req, res) {
  applyCors(res);
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }
  if (req.method !== 'GET' && req.method !== 'POST') {
    return json(res, 405, { ok: false, error: 'Method not allowed' });
  }

  let body = {};
  if (req.method === 'GET') {
    try {
      const u = new URL(req.url || '', 'http://localhost');
      body = {
        month: u.searchParams.get('month') || undefined,
        includeNextMonth: u.searchParams.get('includeNextMonth') === '1',
        force: u.searchParams.get('force') === '1',
      };
    } catch {
      body = {};
    }
  } else {
    try {
      body = await readJsonBody(req);
    } catch {
      return json(res, 400, { ok: false, error: 'Invalid JSON body' });
    }
  }

  try {
    const payload = await buildCalendarPayload({
      month: body.month,
      includeNextMonth: Boolean(body.includeNextMonth),
      force: Boolean(body.force),
    });
    if (!payload.events.length && payload.upstreamError) {
      return json(res, 503, {
        ...payload,
        ok: false,
        error:
          payload.upstreamError === 'rate_limited'
            ? 'Economic calendar temporarily rate-limited. Retry shortly.'
            : 'Economic calendar upstream unavailable.',
      });
    }
    return json(res, 200, payload);
  } catch (err) {
    return json(res, 500, {
      ok: false,
      error: err instanceof Error ? err.message : 'Calendar failed',
    });
  }
};
