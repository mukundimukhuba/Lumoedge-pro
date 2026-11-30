const { applyCors, json } = require('../_lib/cors');
const { searchMt5Servers } = require('../_lib/mt5Live');

/**
 * GET /api/brokers/servers?company=Exness
 * Proxies mt5rest /Search?company= → exact MetaQuotes server names.
 * Never invents servers. Client keeps local catalog as fallback + custom entry.
 */
async function handler(req, res) {
  applyCors(res);
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }
  if (req.method !== 'GET') {
    return json(res, 405, { error: 'Method not allowed' });
  }

  const url = new URL(req.url || '/', 'http://localhost');
  const company =
    url.searchParams.get('company') ||
    url.searchParams.get('q') ||
    url.searchParams.get('broker') ||
    '';

  if (!String(company).trim()) {
    return json(res, 400, {
      ok: false,
      error: 'company is required',
      servers: [],
    });
  }

  const result = await searchMt5Servers(company, { timeoutMs: 12000 });
  if (!result.ok) {
    return json(res, result.status || 502, {
      ok: false,
      error: result.error || 'MT server Search failed',
      servers: [],
      company: String(company).trim(),
    });
  }

  return json(res, 200, {
    ok: true,
    company: result.company,
    servers: result.servers,
    total: result.servers.length,
    source: result.source || 'mt5-search',
  });
}

module.exports = handler;
module.exports.config = { maxDuration: 15 };
