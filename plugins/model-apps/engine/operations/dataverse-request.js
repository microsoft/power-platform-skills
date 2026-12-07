'use strict';
// dataverse.request — one Dataverse Web API request, of any method, to a path under the Web API root: the general request tool an
// agent drives with free text when no narrower operation covers what it needs. The command line is scripts/dataverse-request.js.
//
// Every guard is this operation's and holds against its typed input, whoever hosts it: the command line's own early checks of its
// arguments are not relied on. In this order, each before the port is called and before any token is read, each refusal
// INVALID_INPUT naming its input field:
//   env      a Dataverse environment origin (contract/dataverse-origin.js) with no space around it, and the very environment the port
//            is bound to: the token is requested for that origin and sent nowhere else.
//   method   one HTTP method, read in upper case BEFORE any rule below (so `delete` is a DELETE): no space around it and no control
//            character (a line break would start a header line of the caller's); under safe diagnostics (a hosted run) only GET, POST,
//            PATCH, PUT or DELETE. The command line still hands any other method to its socket, which sends an HTTP token (M-SEARCH)
//            and refuses anything else in Node's own words, as it always did. A DELETE is sent only with `confirm: true`; the command
//            line passes it for a DELETE it was given, as typing DELETE there is the confirmation.
//   path     the target. The operation builds the FINAL URL itself — the bound origin, the Web API root, the path as text — and the
//            port is handed exactly that URL, never a path it resolves on its own (webApiTarget below). The path is refused when it
//            has a space or a control character around or in it that the URL parser would drop or read, a backslash, a scheme, a
//            leading `//`, a `#`, or more than MAX_PATH_LENGTH characters; the URL is then parsed with the host's URL parser and
//            must have the bound origin, no credentials, no fragment, and a path under the Web API root however it is read.
//   body     under safe diagnostics: a JSON object, array or null, at most MAX_BODY_BYTES bytes as UTF-8 JSON, and none on a GET or
//            DELETE. The command line's body is whatever JSON it was given, as before.
//   timeout  when given, a finite number of milliseconds above 0 and at most MAX_TIMEOUT_MS.
//   headers  none of the caller's: the input shape has no such field, so the port sets every header itself.// What the port keeps (it is the host's transport, and these are properties of how it sends): the token, the retries (a POST whose
// answer was cut off is never sent again: it may have been applied), and taking every token it sent out of an answer that is not a
// success. On the command line that is host/dataverse-auth.js dataverseRequest; the in-memory port (engine/tests/helpers/
// memory-environment.js) is held to the same conformance cases.
//
// What the run hands back carries no token, under either profile: the run's token goes to the port through the engine's token source
// (`tokens: 'environment'`), so the engine takes every token the run obtained out of the answer and the error (engine/redaction.js);
// and this operation takes JWT-shaped text and every token the run obtained out of whatever the port answers or throws — a plain
// string, an object, an Error with its own properties and its chain of causes — so a token the port or the environment repeats,
// one the engine never saw or one in a place the engine does not read, does not reach the caller either. A hosted answer is the data itself (the
// `requested` text class, contract/result-schema.js): the reason a caller runs the tool.
//
// The URL is read with the host's URL parser (the `url` engine service): the engine has none of its own and hand-rolls none.
const { R } = require('../contract/result-schema.js');
const { dataverseOrigin, requireDataverseOrigin } = require('../contract/dataverse-origin.js');
// Required at the first scrub, not when the engine is created: only a run scrubs.
const tokenScrub = () => require('../support/token-scrub.js');

// Every path must stay under this root (it is the version the command line has always sent).
const WEB_API_ROOT = '/api/data/v9.2/';
// No Web API path or query comes near this (a URL of more than 32 KB is refused by the service's front end anyway).
const MAX_PATH_LENGTH = 32768;
// How many times a percent-encoding is undone when looking for a traversal hidden under it (%2f, %252f, %25252f). A path that still
// decodes to something else after that many is refused: no Web API path is encoded four times over.
const MAX_DECODINGS = 3;
// A hosted body: a batch of records, not a file upload (no Web API write a caller drives through this tool needs more). Counted in
// UTF-8 bytes, as it is sent: a text of 3-byte characters is three times its length on the wire.
const MAX_BODY_BYTES = 1024 * 1024;
// An hour: longer than any single Web API call runs, so a larger timeout is a mistake, never a need.
const MAX_TIMEOUT_MS = 60 * 60 * 1000;
const HOSTED_METHODS = ['GET', 'POST', 'PATCH', 'PUT', 'DELETE'];
// The ASCII control characters, DEL, and the Latin-1 control block U+0080–U+009F (its NEL is a line break to some parsers).
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
// A JWT: three base64url parts, the first two encoded JSON objects (so each starts `eyJ`) — https://www.rfc-editor.org/rfc/rfc7519#section-3.
const JWT_SHAPE = /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g;
const HAS_JWT = new RegExp(JWT_SHAPE.source);
// The same bound as engine/support/token-scrub.js scrubAnswer: an answer nested deeper than this is no Web API answer.
const MAX_SCRUB_DEPTH = 100;
// How deep a thrown value is searched for a token (an Error's causes and properties). One deeper is treated as holding one.
const MAX_THROWN_DEPTH = 16;

// Why the raw path text cannot be part of a URL this operation builds, or null. Read BEFORE the URL parser sees it: the parser drops
// leading and trailing spaces and tabs, reads `\` as `/`, `//host` and `scheme:` as another address, and keeps a fragment it never
// sends — so each of those is refused as written, whatever the parser would have made of it. JavaScript's trim() takes every Unicode
// space (NBSP, em space, the byte-order mark) and line terminator, not only ASCII ones.
function pathShapeProblem(apiPath) {
  if (apiPath.length > MAX_PATH_LENGTH) return `is longer than ${MAX_PATH_LENGTH} characters`;
  if (apiPath.trim() !== apiPath) return 'starts or ends with a space';
  if (CONTROL.test(apiPath)) return 'holds a control character (a tab, a line break or another)';
  if (apiPath.includes('\\')) return 'holds a backslash: a URL parser reads it as a slash';
  if (apiPath.includes('#')) return "holds a '#': a fragment is never sent to the environment";
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(apiPath)) return 'starts with a scheme or credentials: it names another address, not a path';
  if (apiPath.startsWith('//')) return 'starts with two slashes: it names another host, not a path';
  if (/^\/?api\//i.test(apiPath)) return `starts with api/: it is relative to ${WEB_API_ROOT} already, and no other version is sent`;
  return null;
}

// A path with its dot segments resolved (RFC 3986 §5.2.4), where a segment is `.` or `..` also when a `;` parameter follows it:
// some servers and proxies read `..;x` as `..` (a matrix parameter on a dot segment).
function withoutDotSegments(path) {
  const segments = path.split('/');
  const out = [];
  segments.forEach((segment, i) => {
    const bare = segment.split(';')[0];
    const last = i === segments.length - 1;
    if (bare === '..') {
      if (out.length > 1) out.pop();
      if (last) out.push('');
    } else if (bare === '.') {
      if (last) out.push('');
    } else {
      out.push(segment);
    }
  });
  return out.join('/');
}

// One level of percent-encoding undone, byte by byte (a byte above 0x7f becomes the character of that code: only `.`, `/`, `\`, `;`
// and `%` matter to the reading), with `\` read as `/`, as a server that decodes once more reads it.
const decodedOnce = (path) => path.replace(/%([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/\\/g, '/');

// The ONE URL this request may be sent to, or why there is none. The URL is built from validated parts — the bound origin (already
// canonical: contract/dataverse-origin.js), the root, the path as text, exactly as host/dataverse-auth.js dataverseRequest joins them
// — and then the RESULT is parsed with the host's URL parser and checked positively: origin equal to the bound one (scheme, host,
// port), no credentials, no fragment, and a path under the root as the client sends it (the parser has resolved `.` and `..`, their
// percent-encoded spellings and, for https, `\`: https://url.spec.whatwg.org/#double-dot-path-segment), with `..;` segments resolved
// too, and again after each level of percent-decoding a server or proxy may apply (measured on a live environment: Dataverse
// decodes `%2F` and `%5C` into separators once, then resolves dot segments again — "..%2Fv9.0%2FWhoAmI" is served as
// /api/data/v9.0/WhoAmI). A query is not decoded: no endpoint resolves dot segments inside one, so a second URL there stays a query.
// `parseUrl` is the url service's contract parser (ports/url.js contractParse): it throws where the text is no URL.
function webApiTarget(origin, apiPath, parseUrl) {
  const shape = pathShapeProblem(apiPath);
  if (shape !== null) return { problem: `The path ${shape}. Pass a path relative to the Dataverse Web API root ${WEB_API_ROOT}.` };
  const url = `${origin}${WEB_API_ROOT}${apiPath}`;
  let facts;
  try {
    facts = parseUrl(url);
  } catch {
    return { problem: 'The path does not make a URL under the Dataverse Web API root. Pass a path relative to that root.' };
  }
  if (facts.origin !== origin || facts.protocol !== 'https:' || facts.port !== '' || facts.username !== '' || facts.password !== '' || facts.hash !== '') {
    return { problem: `The path names another address than the environment ${origin}. Pass a path relative to the Dataverse Web API root ${WEB_API_ROOT}.` };
  }
  // The words are the ones the command line has always printed for a traversal it reads at the first two levels (as sent, and
  // with its encoded slashes read), so its released output stays as it was.
  const escapes = (reading) => `The path '${apiPath}' leaves the Dataverse Web API root ${WEB_API_ROOT} (it resolves to '${reading}'). `
    + 'Pass a path relative to that root, for example "EntityDefinitions(LogicalName=\'account\')". '
    + "A '..' segment cannot step out of it, whether written plainly, percent-encoded (%2e%2e) or joined by an encoded slash (%2F, %5C).";
  let reading = withoutDotSegments(facts.pathname);
  for (let level = 0; ; level += 1) {
    if (!reading.startsWith(WEB_API_ROOT)) {
      return { problem: level <= 1 ? escapes(reading) : `The path leaves the Dataverse Web API root ${WEB_API_ROOT} once its percent-encoding is undone again (%25 is '%'). Pass a path relative to that root.` };
    }
    if (/^\/*api\//i.test(reading.slice(WEB_API_ROOT.length))) {
      return { problem: `The path names another Web API version under ${WEB_API_ROOT} once its percent-encoding is undone. Pass a path relative to that root.` };
    }
    const next = withoutDotSegments(decodedOnce(reading));
    if (next === reading) break;
    if (level === MAX_DECODINGS) return { problem: `The path is percent-encoded more than ${MAX_DECODINGS} times over. Pass a path relative to the Dataverse Web API root ${WEB_API_ROOT}.` };
    reading = next;
  }  return { url };
}

// The UTF-8 length of a text, without TextEncoder (no global of a host's may be assumed): a lone surrogate counts 3, as it is sent
// as U+FFFD.
function utf8Length(text) {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

// A text with every JWT-shaped part and every token the run obtained taken out.
const scrubText = (text, secrets) => secrets.reduce((out, secret) => tokenScrub().scrub(out, secret), text.replace(JWT_SHAPE, tokenScrub().TOKEN_MARKER));

// Every JWT-shaped text and obtained token in a value taken out, keys included; everything else as it is. A value nested deeper
// than an answer is, is replaced rather than walked.
function withoutSecrets(value, secrets, depth = 0) {
  if (typeof value === 'string') return scrubText(value, secrets);
  if (value === null || typeof value !== 'object') return value;
  if (depth >= MAX_SCRUB_DEPTH) return '<too deeply nested to scrub>';
  if (Array.isArray(value)) return value.map((item) => withoutSecrets(item, secrets, depth + 1));
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    Object.defineProperty(out, withoutSecrets(key, secrets), { value: withoutSecrets(item, secrets, depth + 1), enumerable: true, writable: true, configurable: true });
  }
  return out;
}

// Whether a thrown value holds a token anywhere: a string; or an object's own properties of any kind, keys included — an Error's
// message, stack and cause are not enumerable — down its chain of causes. Read by descriptor, so no getter of the thrower's runs;
// a value that cannot be read, or is nested deeper than MAX_THROWN_DEPTH, is treated as holding one (fail closed).
function holdsSecret(value, secrets, depth = 0, seen = []) {
  if (typeof value === 'string') return HAS_JWT.test(value) || secrets.some((secret) => tokenScrub().scrub(value, secret) !== value);
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return false;
  if (seen.includes(value)) return false;
  if (depth >= MAX_THROWN_DEPTH) return true;
  seen.push(value);
  try {
    for (const name of Object.getOwnPropertyNames(value)) {
      const described = Object.getOwnPropertyDescriptor(value, name);
      if (holdsSecret(name, secrets) || (described && 'value' in described && holdsSecret(described.value, secrets, depth + 1, seen))) return true;
    }
    return false;
  } catch {
    return true;
  }
}

// The words of a thrown value, read without running any of the thrower's code: the text itself, or an own `message` that is text.
function thrownWords(value) {
  if (typeof value === 'string') return value;
  try {
    const described = value !== null && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, 'message') : undefined;
    if (described && typeof described.value === 'string') return described.value;
  } catch {
    // A value whose properties cannot be read has no words this operation can hand on.
  }
  return 'The request failed.';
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
      method: { type: 'string', description: 'the HTTP method (GET, POST, PATCH, PUT, DELETE), read in upper case' },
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
      // The text is held as given: an origin with a space around it is refused, not trimmed into one.
      if (typeof input.env !== 'string' || input.env.trim() !== input.env) throw new Error(`'${input.env}' starts or ends with a space. Pass the environment's https origin only, for example https://contoso.crm.dynamics.com.`);
      origin = requireDataverseOrigin(input.env);
    } catch (error) {
      return refuse(error.message, 'env');
    }
    // The port's environment is the one its token is for; a run naming another would send that token's request where the caller
    // chose, or answer for an environment the caller did not name.
    if (dataverseOrigin(ports.environment.origin()) !== origin) {
      return refuse(`'${input.env}' is not the environment this host is bound to. Pass that environment's origin.`, 'env');
    }
    const { path, body = null, includeHeaders = false, timeout } = input;
    // The method is read once, as the one upper-case method every rule below judges and the port is handed: a DELETE written
    // `delete` is confirmed like DELETE. Its text is held as given — a space around it is refused, not trimmed away.
    if (input.method.trim() !== input.method) return refuse('The method starts or ends with a space: pass one HTTP method, for example GET.', 'method');
    if (CONTROL.test(input.method)) return refuse('The method holds a control character: pass one HTTP method, for example GET.', 'method');
    const method = input.method.toUpperCase();
    if (safe && !HOSTED_METHODS.includes(method)) return refuse(`The method is not one this tool sends: ${HOSTED_METHODS.join(', ')}.`, 'method');
    if (method === 'DELETE' && input.confirm !== true) return refuse('A DELETE is sent only when it is confirmed (confirm: true).', 'confirm');
    const target = webApiTarget(origin, path, facts.parseUrl);
    if (target.problem) return refuse(target.problem, 'path');
    if (safe) {
      if (body !== null && (method === 'GET' || method === 'DELETE')) return refuse(`A ${method} carries no body.`, 'body');
      if (body !== null && typeof body !== 'object') return refuse('The body is a JSON object or array, or null for none.', 'body');
      if (body !== null && utf8Length(JSON.stringify(body)) > MAX_BODY_BYTES) return refuse(`The body is larger than ${MAX_BODY_BYTES} bytes as UTF-8 JSON.`, 'body');
    }
    if (timeout !== undefined && !(Number.isFinite(timeout) && timeout > 0 && timeout <= MAX_TIMEOUT_MS)) {
      return refuse(`The timeout is a number of milliseconds above 0 and at most ${MAX_TIMEOUT_MS}.`, 'timeout');
    }
    // Every token the port is given for this run, so it can be taken out of whatever the port answers or throws — also where the
    // engine's own scrubbing does not read (a thrown string, an Error's causes). A token shorter than MIN_SCRUBBED_TOKEN_LENGTH is
    // no access token, and taking it out would blank every place its few letters appear.
    const secrets = [];
    const noted = (token) => {
      if (typeof token === 'string' && token.length >= tokenScrub().MIN_SCRUBBED_TOKEN_LENGTH && !secrets.includes(token)) secrets.push(token);
      return token;
    };
    const runTokens = tokens ? Object.freeze({
      get: (resource, options) => noted(tokens.get(resource, options)),
      failure: (resource) => tokens.failure(resource),
      identityChanged: () => tokens.identityChanged(),
    }) : null;
    let answer;
    try {
      // The port is handed the URL that was checked, and sends exactly it. The run's tokens go along only when the host gave the
      // engine a token source; a command line's port reads its own.
      answer = await ports.environment.request({ method, url: target.url, body, includeHeaders, timeout }, runTokens ? { tokens: runTokens } : {});
    } catch (error) {
      // A failure can repeat what the port sent, anywhere in what was thrown. Only when it holds a token is it made anew, from its
      // words alone: otherwise it is the port's own, handed on whole (the command line prints its message, as it always did).
      if (!holdsSecret(error, secrets)) throw error;
      throw new Error(scrubText(thrownWords(error), secrets));
    }
    return withoutSecrets(answer, secrets);
  },  // The status is the environment's number; the data and headers are what it answered: what the caller asked for, handed back.
  result: R.object({
    status: R.count,
    data: R.requested,
    headers: R.requested,
  }),
};