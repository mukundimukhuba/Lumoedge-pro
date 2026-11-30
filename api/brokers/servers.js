const { applyCors, json } = require('../_lib/cors');
const { searchMt5Directory } = require('../_lib/mt5Live');

/**
 * GET /api/brokers/servers?company=Exness
 * Proxies mt5rest /Search?company= → MetaQuotes company entities + servers.
 *
 * Response mirrors MetaQuotes two-step UX:
 *   companies: [{ name, servers }]  — pick a company first
 *   servers: string[]               — that company's servers when exactly one
 *                                     company matches; otherwise flat union
 *
 * Never invents names. Client may keep local catalog as offline fallback.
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
      companies: [],
      servers: [],
    });
  }

  const result = await searchMt5Directory(company, { timeoutMs: 12000 });
  if (!result.ok) {
    return json(res, result.status || 502, {
      ok: false,
      error: result.error || 'MT server Search failed',
      companies: [],
      servers: [],
      company: String(company).trim(),
    });
  }

  const companies = Array.isArray(result.companies) ? result.companies : [];
  const servers =
    companies.length === 1
      ? companies[0].servers
      : Array.isArray(result.servers)
        ? result.servers
        : [];

  return json(res, 200, {
    ok: true,
    company: result.company,
    companies,
    servers,
    totalCompanies: companies.length,
    total: servers.length,
    source: result.source || 'mt5-search',
  });
}

module.exports = handler;
module.exports.config = { maxDuration: 15 };
