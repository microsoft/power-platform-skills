'use strict';
// One Dataverse Web API request, held to every rule of the general request tool: the rules of dataverse.request (engine/operations/
// dataverse-request.js, whose header states each of them) and of dataverse.read, its GET-only half, which sends through them. The
// operations keep their own port calls - an operation reaches the environment only through its own `ports.environment` calls
// (the engine-crossings rule) - and hand them here as two functions: `boundOrigin` reads the origin the port is bound to, `send` is
// the port's request. Everything else is the operation's run context, passed through as it was given.
const { dataverseOrigin, requireDataverseOrigin } = require('../contract/dataverse-origin.js');
// Required at the first scrub, not when the module loads.
const tokenScrub = () => require('../support/token-scrub.js');
// Required at the first read-only request, not when the module loads: the general request never reads it.
const readPolicy = () => require('./read-policy.js');
// Required at the first hosted answer, not when the module loads: a local run never reads it (nor the host's clock for it).
const hostedMetadata = () => require('./hosted-response-metadata.js');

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
// The ASCII control characters, DEL, and the Latin-1 control block U+0080-U+009F (its NEL is a line break to some parsers).
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
// A JWT: three base64url parts, the first two encoded JSON objects (so each starts `eyJ`) - https://www.rfc-editor.org/rfc/rfc7519#section-3.
const JWT_SHAPE = /eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g;
const HAS_JWT = new RegExp(JWT_SHAPE.source);
// The same bound as engine/support/token-scrub.js scrubAnswer: an answer nested deeper than this is no Web API answer.
const MAX_SCRUB_DEPTH = 100;
// How deep a thrown value is searched for a token (an Error's causes and properties). One deeper is treated as holding one.
const MAX_THROWN_DEPTH = 16;

// Why the raw path text cannot be part of a URL this operation builds, or null. Read BEFORE the URL parser sees it: the parser drops
// leading and trailing spaces and tabs, reads `\` as `/`, `//host` and `scheme:` as another address, and keeps a fragment it never
// sends - so each of those is refused as written, whatever the parser would have made of it. JavaScript's trim() takes every Unicode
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

// A path with its dot segments resolved (RFC 3986 section 5.2.4), where a segment is `.` or `..` also when a `;` parameter follows it:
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

// The ONE URL this request may be sent to, or why there is none. The URL is built from validated parts - the bound origin (already
// canonical: contract/dataverse-origin.js), the root, the path as text, exactly as host/dataverse-auth.js dataverseRequest joins them
// - and then the RESULT is parsed with the host's URL parser and checked positively: origin equal to the bound one (scheme, host,
// port), no credentials, no fragment, and a path under the root as the client sends it (the parser has resolved `.` and `..`, their
// percent-encoded spellings and, for https, `\`: https://url.spec.whatwg.org/#double-dot-path-segment), with `..;` segments resolved
// too, and again after each level of percent-decoding a server or proxy may apply (measured on a live environment: Dataverse
// decodes `%2F` and `%5C` into separators once, then resolves dot segments again - "..%2Fv9.0%2FWhoAmI" is served as
// /api/data/v9.0/WhoAmI). A query is not decoded: no endpoint resolves dot segments inside one, so a second URL there stays a query.
// `parseUrl` is the url service's contract parser (ports/url.js contractParse): it throws where the text is no URL.
//
// `readOnly` (dataverse.read's) adds, in this order after the checks above: a `$batch` refusal, read on the PATH at every level of
// decoding the loop below reads (a segment is cut at `;`, `?` and `#`, so `$batch;x` and a decoded `$batch%23x` are caught; the query
// is never read, so a `$batch` inside a query value is no batch); then the read policy of the model-app download
// (read-policy.js readShapeRefusal, app.read's targets) on the URL as it is sent. A GET is not a read by being a GET: some Web API
// functions change stored data and are called by GET, and the policy admits a function only by its listed name.
function webApiTarget(origin, apiPath, parseUrl, { readOnly = false } = {}) {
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
    if (readOnly && reading.split('/').some((segment) => segment.split(/[;?#]/)[0].toLowerCase() === '$batch')) {
      return { problem: 'A $batch request carries other requests, writes among them, so it is never a read. Send each read as its own GET.' };
    }
    const next = withoutDotSegments(decodedOnce(reading));
    if (next === reading) break;
    if (level === MAX_DECODINGS) return { problem: `The path is percent-encoded more than ${MAX_DECODINGS} times over. Pass a path relative to the Dataverse Web API root ${WEB_API_ROOT}.` };
    reading = next;
  }
  if (readOnly) {
    // Judged as the caller's request (`signed: false`): this tool takes no header from the caller, so there is none to judge.
    const why = readPolicy().readShapeRefusal({ method: 'GET', url }, { origin, signed: false, operation: 'app.read' });
    if (why !== null) {
      return { problem: `The path is not a read this tool sends (${why}). It reads only the targets the model-app download reads (engine/transport/read-policy.js).` };
    }
  }
  return { url };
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

// What a hosted run answers of the port's answer (create-with-profile.js derives `hosted` from the profile, never from the caller),
// made in one pass, each step before the next looks at more of it:
//   1. Admitted as a record (hosted-response-metadata.js isRecord: an ordinary object of any realm, or one with no prototype), by its
//      type and prototype alone: a callable, a list, null, a primitive or a class instance is refused, no member of it looked at.
//   2. Its `headers` looked at once, through the descriptor, so a getter in its place is refused without being run. Asked for
//      (`includeHeaders: true`), a map held as data is read and an absent one is none; an own undefined or an accessor, or a map
//      nobody asked for (an empty one too), is refused.
//   3. Its keys read once, then status and data in the order it holds them, each as Object.entries reads a member (its descriptor,
//      then one read when it is listed): a getter of either runs once, as on the command line, and one of a member a hosted answer
//      has no place for (`droppedHeaders`, the port's own `responseMetadata`) never runs.
//   4. Only once both are read, each is copied as withoutSecrets copies a member, one level down, onto a new plain object - so no
//      getter inside the data runs before the status is read - and, asked for, the facts the engine read from the map
//      (hosted-response-metadata.js) are added as `responseMetadata`. The map itself never is.
function hostedAnswer(answer, secrets, { includeHeaders, now }) {
  // Its words name no header and quote nothing the port answered; the operation's answer is the engine's fixed failure in any case.
  const refused = () => new Error('the environment port answered no record, or response headers the request did not ask for, or not as plain text');
  if (!hostedMetadata().isRecord(answer)) throw refused();
  const headers = Object.getOwnPropertyDescriptor(answer, 'headers');
  if (headers && (!Object.hasOwn(headers, 'value') || headers.value === undefined || includeHeaders !== true)) throw refused();
  const members = [];
  for (const key of Reflect.ownKeys(answer)) {
    if (key !== 'status' && key !== 'data') continue;
    const held = Object.getOwnPropertyDescriptor(answer, key);
    if (held && held.enumerable) members.push([key, answer[key]]);
  }
  const out = {};
  for (const [key, value] of members) {
    Object.defineProperty(out, key, { value: withoutSecrets(value, secrets, 1), enumerable: true, writable: true, configurable: true });
  }
  if (includeHeaders === true) {
    let metadata;
    try {
      metadata = hostedMetadata().hostedResponseMetadata(headers ? headers.value : undefined, { now, holdsCredential: (text) => holdsSecret(text, secrets) });
    } catch {
      throw refused();
    }
    Object.defineProperty(out, 'responseMetadata', { value: metadata, enumerable: true, writable: true, configurable: true });
  }
  return out;
}

// Whether a thrown value holds a token anywhere: a string; or an object's own properties of any kind, keys included - an Error's
// message, stack and cause are not enumerable - down its chain of causes. Read by descriptor, so no getter of the thrower's runs;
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

/**
 * Send one request under the general request tool's rules, or refuse it (INVALID_INPUT naming its input field) before the port is
 * called and before any token is read.
 * @param {{ input: object, failure: Function, CODES: object, facts: { parseUrl: Function }, tokens: object | null | undefined, safe?: boolean,
 *   hosted?: false | { now: (() => number) | null }, readOnly?: boolean, boundOrigin: () => string,
 *   send: (request: object, options: object) => Promise<object> }} run - hosted (the engine's, from the profile) answers as
 *   hostedAnswer does, with the host's clock for a Retry-After date; eadOnly holds
 *   the path to a read (webApiTarget).
 */
async function sendWebApiRequest({ input, failure, CODES, facts, tokens, safe = false, hosted = false, readOnly = false, boundOrigin, send }) {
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
  if (dataverseOrigin(boundOrigin()) !== origin) {
    return refuse(`'${input.env}' is not the environment this host is bound to. Pass that environment's origin.`, 'env');
  }
  const { path, body = null, includeHeaders = false, timeout } = input;
  // The method is read once, as the one upper-case method every rule below judges and the port is handed: a DELETE written
  // `delete` is confirmed like DELETE. Its text is held as given - a space around it is refused, not trimmed away.
  if (input.method.trim() !== input.method) return refuse('The method starts or ends with a space: pass one HTTP method, for example GET.', 'method');
  if (CONTROL.test(input.method)) return refuse('The method holds a control character: pass one HTTP method, for example GET.', 'method');
  const method = input.method.toUpperCase();
  if (safe && !HOSTED_METHODS.includes(method)) return refuse(`The method is not one this tool sends: ${HOSTED_METHODS.join(', ')}.`, 'method');
  if (method === 'DELETE' && input.confirm !== true) return refuse('A DELETE is sent only when it is confirmed (confirm: true).', 'confirm');
  const target = webApiTarget(origin, path, facts.parseUrl, { readOnly });
  if (target.problem) return refuse(target.problem, 'path');
  if (safe) {
    if (body !== null && (method === 'GET' || method === 'DELETE')) return refuse(`A ${method} carries no body.`, 'body');
    if (body !== null && typeof body !== 'object') return refuse('The body is a JSON object or array, or null for none.', 'body');
    if (body !== null && utf8Length(JSON.stringify(body)) > MAX_BODY_BYTES) return refuse(`The body is larger than ${MAX_BODY_BYTES} bytes as UTF-8 JSON.`, 'body');
  }
  if (timeout !== undefined && !(Number.isFinite(timeout) && timeout > 0 && timeout <= MAX_TIMEOUT_MS)) {
    return refuse(`The timeout is a number of milliseconds above 0 and at most ${MAX_TIMEOUT_MS}.`, 'timeout');
  }
  // Every token the port is given for this run, so it can be taken out of whatever the port answers or throws - also where the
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
    answer = await send({ method, url: target.url, body, includeHeaders, timeout }, runTokens ? { tokens: runTokens } : {});
  } catch (error) {
    // A failure can repeat what the port sent, anywhere in what was thrown. Only when it holds a token is it made anew, from its
    // words alone: otherwise it is the port's own, handed on whole (the command line prints its message, as it always did).
    if (!holdsSecret(error, secrets)) throw error;
    throw new Error(scrubText(thrownWords(error), secrets));
  }
  if (hosted) return hostedAnswer(answer, secrets, { includeHeaders, now: hosted.now });
  return withoutSecrets(answer, secrets);
}

module.exports = { sendWebApiRequest };
