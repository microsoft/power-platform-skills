'use strict';
// dataverse.request — one Dataverse Web API request, of any method, to a path under the Web API root: the general request tool an
// agent drives with free text when no narrower operation covers what it needs. The command line is scripts/dataverse-request.js.
//
// Its guards are this operation's, so every host that runs it keeps them, in this order and before the port is called:
//   1. The environment must be a Dataverse environment origin (contract/dataverse-origin.js): the token is requested for that origin
//      and sent nowhere else. Refused INVALID_INPUT otherwise.
//   2. The path must stay under the Web API root, as the client sends it AND as the server then reads it (see webApiEscape below).
//      Refused INVALID_INPUT otherwise — before any token is read.
// What the port keeps (it is the host's transport, and these are properties of how it sends): the token, the retries (a POST whose
// answer was cut off is never sent again: it may have been applied), and taking every token it sent out of an answer that is not a
// success. On the command line that is lib/dataverse-auth.js dataverseRequest, which also checks 1 and 2 again on its own; a host's
// port must do the same. On a host with a token source the engine also scrubs every token the run obtained out of what the run
// hands back (`tokens: 'environment'`, engine/redaction.js).
//
// The URL is read with the host's URL parser (the `url` engine service): the engine has none of its own and hand-rolls none.
const { R } = require('../contract/result-schema.js');
const { requireDataverseOrigin } = require('../contract/dataverse-origin.js');

// Every path must stay under this root (it is the version the command line has always sent).
const WEB_API_ROOT = '/api/data/v9.2/';

// The path a request would reach outside the Web API root, or null when it stays under it. The path can move in two places:
//   1. The client. The URL parser resolves `.` and `..` segments, their percent-encoded spellings (`%2e%2e`, `.%2E`) and, for https,
//      `\` as `/` (https://url.spec.whatwg.org/#double-dot-path-segment).
//   2. The server. Measured on a live environment, Dataverse decodes `%2F` and `%5C` (either case) into separators once, then
//      resolves dot segments again: "..%2Fv9.0%2FWhoAmI" is served as /api/data/v9.0/WhoAmI.
// So both readings are checked. A query is not: no endpoint resolves dot segments inside one. A leading slash stays allowed
// (Dataverse answers /api/data/v9.2//WhoAmI like /api/data/v9.2/WhoAmI). The origin cannot move: it is a validated origin followed
// by `/api/…`, so all the caller adds is path, query or fragment.
// `parseUrl` is the url service's contract parser (ports/url.js contractParse): it throws where the text is no URL, as `new URL`
// does — which a validated origin followed by a path never is.
function webApiEscape(origin, apiPath, parseUrl) {
  const sent = parseUrl(`${origin}${WEB_API_ROOT}${apiPath}`).pathname;
  const served = parseUrl(origin + sent.replace(/%2f|%5c/gi, '/')).pathname;
  return !sent.startsWith(WEB_API_ROOT) ? sent : !served.startsWith(WEB_API_ROOT) ? served : null;
}

module.exports = {
  id: 'dataverse.request',
  summary: 'Send one Dataverse Web API request to a path under the Web API root, and answer its status and data.',
  mutates: true,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: { environment: ['request'] },
  services: ['url'],
  conditionalServices: [],
  uses: ['failure'],
  tokens: 'environment',
  features: 'none',
  input: {
    type: 'object',
    required: ['env', 'method', 'path'],
    properties: {
      env: { type: 'string', description: 'the Dataverse environment origin (https://<org>.crm.dynamics.com)' },
      method: { type: 'string', description: 'the HTTP method, upper case (GET, POST, PATCH, DELETE)' },
      path: { type: 'string', description: 'the path under /api/data/v9.2/, with its query' },
      body: { type: 'any', description: 'the JSON body, or null for none' },
      includeHeaders: { type: 'boolean', description: 'answer the response headers too' },
      timeout: { type: 'number', description: 'the request timeout in milliseconds (the port\'s default when absent)' },
    },
  },
  async run({ input, ports, failure, CODES, facts }) {
    // Each refusal names its input field as a finding: what the safe envelope keeps of an INVALID_INPUT, whose text it drops (the
    // text can quote the caller's URL or path back). The path's type needs no check of its own: the input shape refuses a non-text one.
    const refuse = (message, field) => failure(CODES.INVALID_INPUT, message, { details: { field }, safe: { findings: [{ code: 'invalid', path: [field] }] } });
    let origin;
    try {
      origin = requireDataverseOrigin(input.env);
    } catch (error) {
      return refuse(error.message, 'env');
    }
    const escaped = webApiEscape(origin, input.path, facts.parseUrl);
    if (escaped !== null) {
      return refuse(
        `The path '${input.path}' leaves the Dataverse Web API root ${WEB_API_ROOT} (it resolves to '${escaped}'). `
          + 'Pass a path relative to that root, for example "EntityDefinitions(LogicalName=\'account\')". '
          + "A '..' segment cannot step out of it, whether written plainly, percent-encoded (%2e%2e) or "
          + 'joined by an encoded slash (%2F, %5C).',
        'path');
    }
    const { method, path, body = null, includeHeaders = false, timeout } = input;
    return ports.environment.request({ method, path, body, includeHeaders, timeout });
  },
  // The status is the environment's number; the data and headers are what it answered, whatever they hold.
  result: R.object({
    status: R.count,
    data: R.presence,
    headers: R.presence,
  }),
};
