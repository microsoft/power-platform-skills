'use strict';
// dataverse.request — one Dataverse Web API request, of any method, to a path under the Web API root: the general request tool an
// agent drives with free text when no narrower operation covers what it needs. The command line is scripts/dataverse-request.js.
//
// Every guard is this operation's and holds against its typed input, whoever hosts it: the command line's own early checks of its
// arguments are not relied on. In this order, each before the port is called and before any token is read, each refusal
// INVALID_INPUT naming its input field:
//   env      a Dataverse environment origin (contract/dataverse-origin.js), and the very environment the port is bound to: the token is
//            requested for that origin and sent nowhere else.
//   method   no control character (a line break would start a header line of the caller's); under safe diagnostics (a hosted run)
//            only GET, POST, PATCH, PUT or DELETE. The command line still hands any other method to its socket, which sends an HTTP
//            token (M-SEARCH) and refuses anything else in Node's own words, as it always did. A DELETE is sent only with
//            `confirm: true`; the command line passes it for a DELETE it was given, as typing DELETE there is the confirmation.
//   path     relative to the Web API root and staying under it, as the client sends it and as the server then reads it: no scheme, no
//            leading `//` or backslash (another host), no `api/…` (another version), no control character (a header line), no `#`
//            (a fragment the server never sees), no `..` that leaves the root — plain, percent-encoded, joined by an encoded slash, or
//            encoded again (%252f), up to MAX_DECODINGS times — and at most MAX_PATH_LENGTH characters.
//   body     under safe diagnostics: a JSON object, array or null, at most MAX_BODY_LENGTH characters as JSON, and none on a GET or
//            DELETE. The command line's body is whatever JSON it was given, as before.
//   timeout  when given, a finite number of milliseconds above 0 and at most MAX_TIMEOUT_MS.
//   headers  none of the caller's: the input shape has no such field, so the port sets every header itself.
// What the port keeps (it is the host's transport, and these are properties of how it sends): the token, the retries (a POST whose
// answer was cut off is never sent again: it may have been applied), and taking every token it sent out of an answer that is not a
// success. On the command line that is lib/dataverse-auth.js dataverseRequest; the in-memory port (engine/tests/helpers/
// memory-environment.js) is held to the same conformance cases.
//
// What the run hands back carries no token, under either profile: the run's token goes to the port through the engine's token source
// (`tokens: 'environment'`), so the engine takes every token the run obtained out of the answer and the error (engine/redaction.js);
// and this operation takes JWT-shaped text out of the data, the headers and a failure's words, so a token the port or the
// environment repeats — one the engine never saw — does not reach the caller either. A hosted answer is the data itself (the
// `requested` text class, contract/result-schema.js): the reason a caller runs the tool.
//
// The URL is read with the host's URL parser (the `url` engine service): the engine has none of its own and hand-rolls none.
const { R } = require('../contract/result-schema.js');
const { dataverseOrigin, requireDataverseOrigin } = require('../contract/dataverse-origin.js');
const { TOKEN_MARKER } = require('../support/token-scrub.js');

// Every path must stay under this root (it is the version the command line has always sent).
const WEB_API_ROOT = '/api/data/v9.2/';
// No Web API path or query comes near this (a URL of more than 32 KB is refused by the service's front end anyway).
const MAX_PATH_LENGTH = 32768;
// How many times a percent-encoding is undone when looking for a traversal hidden under it (%2f, %252f, %25252f).
const MAX_DECODINGS = 3;
// A hosted body: a batch of records, not a file upload (no Web API write a caller drives through this tool needs more).
const MAX_BODY_LENGTH = 1024 * 1024;
// An hour: longer than any single Web API call runs, so a larger timeout is a mistake, never a need.
const MAX_TIMEOUT_MS = 60 * 60 * 1000;
const HOSTED_METHODS = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'];
// A JWT: three base64url parts, the first two encoded JSON objects (so each starts `eyJ`) — https://www.rfc-editor.org/rfc/rfc7519#section-3.
const JWT_SHAPE = /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g;
// The same bound as lib/token-scrub.js scrubAnswer: an answer nested deeper than this is no Web API answer.
const MAX_SCRUB_DEPTH = 100;

// The path a request would reach outside the Web API root, or null when it stays under it. The path can move in two places:
//   1. The client. The URL parser resolves `.` and `..` segments, their percent-encoded spellings (`%2e%2e`, `.%2E`) and, for https,
//      `\` as `/` (https://url.spec.whatwg.org/#double-dot-path-segment).
//   2. The server. Measured on a live environment, Dataverse decodes `%2F` and `%5C` (either case) into separators once, then
//      resolves dot segments again: "..%2Fv9.0%2FWhoAmI" is served as /api/data/v9.0/WhoAmI.
// So both readings are checked. A query is not: no endpoint resolves dot segments inside one. A leading slash stays allowed
// (Dataverse answers /api/data/v9.2//WhoAmI like /api/data/v9.2/WhoAmI). The origin cannot move: it is a validated origin followed
// by `/api/…`, and the path is refused before this when it could name another host.
// `parseUrl` is the url service's contract parser (ports/url.js contractParse): it throws where the text is no URL, as `new URL`
// does — which a validated origin followed by a path never is.
function webApiEscape(origin, apiPath, parseUrl) {
  const sent = parseUrl(`${origin}${WEB_API_ROOT}${apiPath}`).pathname;
  const served = parseUrl(origin + sent.replace(/%2f|%5c/gi, '/')).pathname;
  return !sent.startsWith(WEB_API_ROOT) ? sent : !served.startsWith(WEB_API_ROOT) ? served : null;
}

// Why a path is no path under the Web API root, read from the raw text before the URL parser sees it: the parser silently drops a
// tab or a line break, reads `//host` and `scheme:` as another host, and keeps a fragment it never sends. Null when none applies.
function pathShapeProblem(apiPath) {
  if (apiPath.length > MAX_PATH_LENGTH) return `is longer than ${MAX_PATH_LENGTH} characters`;
  if (/[\u0000-\u001f\u007f]/.test(apiPath)) return 'holds a control character (a tab, a line break or another)';
  if (apiPath.includes('#')) return "holds a '#': a fragment is never sent to the environment";
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(apiPath)) return 'starts with a scheme or credentials: it names another address, not a path';
  if (/^[/\\]{2}/.test(apiPath)) return 'starts with two slashes: it names another host, not a path';
  if (/^[/\\]?api[/\\]/i.test(apiPath)) return `starts with api/: it is relative to ${WEB_API_ROOT} already, and no other version is sent`;
  return null;
}

// The path with one level of percent-encoding of '%' itself undone (%25 → %): what a server or a proxy that decodes once more reads.
const decodedOnce = (apiPath) => apiPath.replace(/%25/gi, '%');

// Every JWT-shaped text in a value taken out, keys included; everything else as it is. A value nested deeper than an answer is, is
// replaced rather than walked.
function withoutJwts(value, depth = 0) {
  if (typeof value === 'string') return value.replace(JWT_SHAPE, TOKEN_MARKER);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_SCRUB_DEPTH) return '<too deeply nested to scrub>';
  if (Array.isArray(value)) return value.map((item) => withoutJwts(item, depth + 1));
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    Object.defineProperty(out, withoutJwts(key), { value: withoutJwts(item, depth + 1), enumerable: true, writable: true, configurable: true });
  }
  return out;
}
module.exports = {
  id: 'dataverse.request',
  summary: 'Send one Dataverse Web API request to a path under the Web API root, and answer its status and data.',
  mutates: true,
  capabilities: ['environment'],
  conditionalCapabilities: [],
  calls: { environment: ['origin', 'request'] },
  services: ['url'],
  conditionalServices: [],
  uses: ['failure', 'safe'],
  tokens: 'environment',
  features: 'none',
  input: {
    type: 'object',
    required: ['env', 'method', 'path'],
    properties: {
      env: { type: 'string', description: 'the Dataverse environment origin (https://<org>.crm.dynamics.com): the one the host is bound to' },
      method: { type: 'string', description: 'the HTTP method, upper case (GET, POST, PATCH, PUT, DELETE)' },
      path: { type: 'string', description: 'the path under /api/data/v9.2/, with its query' },
      body: { type: 'any', description: 'the JSON body, or null for none' },
      includeHeaders: { type: 'boolean', description: 'answer the response headers too' },
      timeout: { type: 'number', description: 'the request timeout in milliseconds (the port\'s default when absent)' },
      confirm: { type: 'boolean', description: 'true to send a DELETE: one is refused without it' },
    },
  },
  async run({ input, ports, failure, CODES, facts, tokens, safe = false }) {
    // Each refusal names its input field as a finding: what the safe envelope keeps of an INVALID_INPUT, whose text it drops (the
    // text can quote the caller's URL or path back). The path's type needs no check of its own: the input shape refuses a non-text one.
    const refuse = (message, field) => failure(CODES.INVALID_INPUT, message, { details: { field }, safe: { findings: [{ code: 'invalid', path: [field] }] } });
    let origin;
    try {
      origin = requireDataverseOrigin(input.env);
    } catch (error) {
      return refuse(error.message, 'env');
    }
    // The port's environment is the one its token is for; a run naming another would send that token's request where the caller
    // chose, or answer for an environment the caller did not name.
    if (dataverseOrigin(ports.environment.origin()) !== origin) {
      return refuse(`'${input.env}' is not the environment this host is bound to. Pass that environment's origin.`, 'env');
    }
    const { method, path, body = null, includeHeaders = false, timeout } = input;
    if (/[\u0000-\u001f\u007f]/.test(method)) return refuse('The method holds a control character: pass one HTTP method, for example GET.', 'method');
    if (safe && !HOSTED_METHODS.includes(method)) return refuse(`The method is not one this tool sends: ${HOSTED_METHODS.join(', ')}.`, 'method');
    if (method === 'DELETE' && input.confirm !== true) return refuse('A DELETE is sent only when it is confirmed (confirm: true).', 'confirm');
    const shape = pathShapeProblem(path);
    if (shape !== null) return refuse(`The path ${shape}. Pass a path relative to the Dataverse Web API root ${WEB_API_ROOT}.`, 'path');
    const escaped = webApiEscape(origin, path, facts.parseUrl);
    if (escaped !== null) {
      return refuse(
        `The path '${path}' leaves the Dataverse Web API root ${WEB_API_ROOT} (it resolves to '${escaped}'). `
          + 'Pass a path relative to that root, for example "EntityDefinitions(LogicalName=\'account\')". '
          + "A '..' segment cannot step out of it, whether written plainly, percent-encoded (%2e%2e) or "
          + 'joined by an encoded slash (%2F, %5C).',
        'path');
    }
    // A traversal encoded once more (..%252f) reads as a plain path to the client, and as one that leaves the root to a server or a
    // proxy that decodes it again.
    for (let level = 1, decoded = decodedOnce(path); level <= MAX_DECODINGS && decoded !== path; level += 1) {
      if (webApiEscape(origin, decoded, facts.parseUrl) !== null) {
        return refuse(`The path leaves the Dataverse Web API root ${WEB_API_ROOT} once its percent-encoding is undone again (%25 is '%'). Pass a path relative to that root.`, 'path');
      }
      const next = decodedOnce(decoded);
      if (next === decoded) break;
      decoded = next;
    }
    if (safe) {
      if (body !== null && (method === 'GET' || method === 'DELETE')) return refuse(`A ${method} carries no body.`, 'body');
      if (body !== null && typeof body !== 'object') return refuse('The body is a JSON object or array, or null for none.', 'body');
      if (body !== null && JSON.stringify(body).length > MAX_BODY_LENGTH) return refuse(`The body is larger than ${MAX_BODY_LENGTH} characters as JSON.`, 'body');
    }
    if (timeout !== undefined && !(Number.isFinite(timeout) && timeout > 0 && timeout <= MAX_TIMEOUT_MS)) {
      return refuse(`The timeout is a number of milliseconds above 0 and at most ${MAX_TIMEOUT_MS}.`, 'timeout');
    }
    let answer;
    try {
      // The run's tokens go along only when the host gave the engine a token source; a command line's port reads its own.
      answer = await ports.environment.request({ method, path, body, includeHeaders, timeout }, tokens ? { tokens } : {});
    } catch (error) {
      // A failure's words can repeat what the port sent. Only when they hold a JWT is the error made anew: otherwise it is the port's
      // own, handed on whole (the command line prints its message, as it always did).
      const message = error && typeof error.message === 'string' ? error.message : '';
      if (!message.match(JWT_SHAPE)) throw error;
      throw new Error(withoutJwts(message));
    }
    return withoutJwts(answer);
  },
  // The status is the environment's number; the data and headers are what it answered: what the caller asked for, handed back.
  result: R.object({
    status: R.count,
    data: R.requested,
    headers: R.requested,
  }),
};