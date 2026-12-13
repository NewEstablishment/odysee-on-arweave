const http = require('http');
const https = require('https');

// What a page sends to its node: device paths, and committed writes (`//id`).
const NODE_PATH = /^\/[~/]/;

// A page's node is the origin that served it. A development server is not a
// node, so it forwards those requests, unchanged, to the node named in its
// own environment. The page is never given that address.
function forwardToNode(nodeUrl, req, res) {
  if (!nodeUrl || !NODE_PATH.test(req.url)) return false;

  const node = new URL(nodeUrl);
  const request = (node.protocol === 'https:' ? https : http).request(
    {
      protocol: node.protocol,
      hostname: node.hostname,
      port: node.port,
      method: req.method,
      path: req.url,
      headers: { ...req.headers, host: node.host },
      insecureHTTPParser: true,
    },
    (response) => {
      res.writeHead(response.statusCode || 502, response.headers);
      response.pipe(res);
    }
  );
  request.on('error', (error) => {
    if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(error.message);
  });
  req.pipe(request);
  return true;
}

module.exports = { forwardToNode };
