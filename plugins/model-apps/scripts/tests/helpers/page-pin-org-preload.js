'use strict';
// A `node --require` preload with a SCRIPTED Dataverse for the request pins of add-page-to-solution.js and dataverse-request.js
// (page-write-scripts-pinned.test.js): the goldens' generic fake (fake-power-platform-preload.js) answers no metadata read and no
// AddSolutionComponent, so a successful packaging run, a refused write and a request with no answer are run over this one.
//
// PAGE_PIN_ORG is a JSON object:
//   answers: [{ method, pathIncludes, status, body, headers } | { method, pathIncludes, error, incompleteResponse?, statusCode? }]
//            the first rule a request matches answers it (`error` is no complete answer: the transport's `{ error }`, with
//            `incompleteResponse` and the status when the answer was cut off after its status arrived); a request no
//            rule matches is answered 404 with a Dataverse error body, which the pin records like any other answer
//   noToken  `az` gives no token
// Only the layers the two scripts reach are replaced, as the generic fake does: `auth.dataverseRequest` runs as it is with a fixed
// token (its own token read would start the real `az`), and the Node socket hands each request to `auth.makeRequest` at request
// time, which answers from the rules — so dataverse-auth's own origin check, path check, retries and redaction all stay real.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const path = require('node:path');

const auth = require(path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'dataverse-auth.js'));
const nodeSocket = require(path.resolve(PLUGIN_ROOT, 'scripts', 'host', 'node-transport.js'));

const config = JSON.parse(process.env.PAGE_PIN_ORG || '{}');
const TOKEN = 'page-pin-token';

auth.makeRequest = async (req) => {
  const pathname = new URL(req.url).pathname + new URL(req.url).search;
  const rule = (config.answers || []).find((r) => (!r.method || r.method === String(req.method).toUpperCase()) && (!r.pathIncludes || decodeURIComponent(pathname).includes(r.pathIncludes)));
  if (rule && rule.error !== undefined) return { error: rule.error, ...(rule.incompleteResponse ? { incompleteResponse: true, statusCode: rule.statusCode } : {}) };
  const status = rule ? rule.status : 404;
  const body = rule ? rule.body : { error: { code: '0x80060888', message: 'Resource not found for the segment.' } };
  const headers = { 'content-type': 'application/json', ...((rule && rule.headers) || {}) };
  return { statusCode: status, headers, body: body === undefined || body === null ? '' : JSON.stringify(body) };
};
nodeSocket.nodeTransport = () => ({ request: (opts) => auth.makeRequest(opts) });
const realDataverseRequest = auth.dataverseRequest;
auth.dataverseRequest = (envUrl, method, apiPath, body, opts = {}) => realDataverseRequest(envUrl, method, apiPath, body, { getToken: () => (config.noToken ? null : TOKEN), ...opts });
