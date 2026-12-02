const body = JSON.stringify({
  error: 'gone',
  message: 'Lumo is shut down.',
});

function respond(res) {
  res.statusCode = 410;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.end(body);
}

module.exports = (req, res) => {
  if (req.method === 'OPTIONS') {
    respond(res);
    return;
  }
  respond(res);
};