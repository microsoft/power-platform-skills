'use strict';
// A strict fake of the Dataverse Web API for engine tests: every request must match an expectation the test declared, or it
// is "unexpected I/O" and the test fails. It is NOT a Dataverse simulator — it holds no tables and invents no answers; each
// answer is the one the test wrote down.
//
//   const api = createStrictWebApi({ origin: 'https://contoso.crm.dynamics.com' });
//   api.expect({ method: 'GET', path: '/api/data/v9.2/accounts(…)?$select=name', reply: { status: 200, body: { name: 'A' } } });
//   …hand api.httpClient (the SDK's transport) or api.send (a byte-level transport, below) to the code under test…
//   api.assertDone();           // throws on an expectation never met, an answer not yet delivered, or any unexpected attempt
//
// EXPECTATIONS are queued PER RESOURCE (origin + path, without the query) and consumed in the order declared: requests to two
// resources may interleave in any order, but the second request to one resource must match the second expectation declared
// for it. An expectation is
//   { origin?, method, path, query? | anyQuery? | queryInAnyOrder?, headers?, body? | anyBody?, <one answer> }
// `path` is a path on the fake's origin ('/api/…', optionally with its query) — or, with `origin`, on that one, which must be
// an origin the fake serves (its own, and in port mode every origin its allow-list names); a network-path form ('//host…',
// '/\host…'), userinfo, an origin not served or a fragment is refused when declared. A request matches the head of its resource's queue only
// when ALL of these hold:
//   method  the same, compared upper-cased;
//   query   by default exactly the declared query — the one in `path`, or `query: 'a=1&b=2'` (with or without the '?'; not
//           both) — and none when none is declared. Compared as the URL standard's serialized `search`, so the text is
//           LITERAL: '%2f' is not '%2F', 'a=1&b=2' is not 'b=2&a=1'; an empty query is no query ('/r?' is '/r').
//           `queryInAnyOrder: true` compares the '&'-separated parameters as a multiset (order free; each parameter, its
//           encoding and its count still exact). `anyQuery: true` accepts any query. The three are exclusive;
//   headers each declared header is sent with exactly the declared value(s), compared by lower-cased name (`If-Match`,
//           `MSCRM.SolutionUniqueName`, …); `null` declares it absent; headers not declared are not judged. Declarations are
//           normalized as requests are: names that differ only in case are one header, their values in the order given
//           ({ 'if-match': 'A', 'IF-MATCH': 'B' } is { 'If-Match': ['A', 'B'] }); declaring a name both absent and present
//           is refused. A value is text (a string, number or boolean) or an array of text; anything else is refused;
//   body    presence first, then bytes: `body` omitted or `null` → the request has no body; a string (UTF-8), bytes, or
//           an object (its JSON text) → a body of exactly those bytes (`''` is an empty body, which is not no body);
//           `anyBody: true` → any body or none. A view's bytes are the ones it shows (its offset and length).
// A request URL with userinfo or a fragment never matches. A request that matches nothing — another origin, a resource with
// nothing queued, a mismatch, a malformed call — is recorded, refused, and consumes nothing.
//
// ANSWERS (exactly one per expectation):
//   reply: { status, headers?, body? }  a complete answer (body: an object is sent as JSON, a string as text);
//   torn: { status, headers? }          status and headers arrived, the connection broke during the body;
//   noAnswer: true                      dispatched, nothing came back (the host's deadline expired);
//   notSent: { cause }                  the transport refused before sending (cause: a short word, e.g. 'offline'; in port
//                                       mode one of the http port's closed causes);
//   lost: { cause, phase, status?, headers? }
//                                       the request may have been dispatched and no complete answer came back, exactly as
//                                       declared: `cause` one of the http port's causes that can follow a dispatch, `phase`
//                                       'before-headers' (no status or headers) or 'during-body' (a status, headers optional);
//   permission: true                    403 with Dataverse's missing-privilege error;
//   answerAt: () => answer              the answer is decided when the request ARRIVES, not when it is declared: the function
//                                       is called once, at the moment the fake has the request (after it matched), and answers
//                                       one of `{ reply }`, `{ torn }`, `{ noAnswer: true }`, `{ notSent }`, `{ lost }`. It
//                                       is how a stateful double (helpers/write-verbs.js) changes what the server holds when
//                                       the request is sent, so a read sent before it does not see it. A function that throws
//                                       or answers something else is recorded as a problem and the call rejects;
//   delayMs: n                          (with reply/permission) the answer comes after n ms on the injected timer; until it
//                                       is delivered it is in flight, and assertDone fails. Each dispatch is its own
//                                       flight: two identical requests in flight are two undelivered answers.
// Response headers are given as { name: value | value[] }; names that differ only in case are ONE header, its values kept
// in the order given.
// DECLARING validates the whole expectation and reads it once: an unknown key (a misspelt outcome or mode), a mode flag or
// flag-like outcome that is not a boolean (`anyQuery: 'false'`), a missing or null answer, a status that is not an
// integer 100–599, a header value that is not text, or a body with no JSON form is refused at `expect`. The answer is kept
// as a copy taken then, so editing the reply object later changes nothing; a failure while building or scheduling an
// answer when it is due is recorded as a problem (assertDone fails) and rejects — it never counts as a completed reply.
//
// TWO FACES over the same queue:
//   httpClient — the SDK's transport, { get(url, opts), post(url, body, opts), patch, put, delete }, opts { headers? },
//                resolving { status, headers, body } (headers as declared; the body parsed when it is JSON). A torn reply,
//                no answer or not sent REJECTS, as a Node transport does, with an Error whose `code` is ECONNRESET,
//                ETIMEDOUT or NOT_SENT; an unexpected or malformed attempt rejects with code UNEXPECTED_IO.
//   send       — a byte-level transport: send({ method, url, headers?: { name: string | string[] }, body?: Uint8Array })
//                (bytes from any realm — judged by the typed-array brand, not `instanceof` or a tag a plain object can
//                carry) resolving one of
//                  { kind: 'reply', status, headers: { lower-cased name: string[] }, body: Uint8Array }
//                  { kind: 'no-answer', cause: 'reset' | 'timeout', phase: 'during-body' | 'before-headers', status?, headers? }
//                  { kind: 'not-sent', cause }          (an unexpected attempt answers cause 'refused-url')
//                and rejecting with a TypeError for a malformed call.
// PORT MODE. With `port: { now, allow, credentials?, parse?, idleTimeout? }` the byte face is the engine's `http` port (ports/http.js), and
//   holds what a host must hold inside its one attempt. In order, before anything is consumed:
//     a call that breaks the contract (takeSendCall: a missing field, text for bytes, a credential, impersonation or
//       framing header, two header names differing only in case) → { kind: 'not-sent', cause: 'other' }, and a problem;
//       the call is taken once, by that check, and only the snapshot is read afterwards;
//     a cancel handle already cancelled                     → { kind: 'not-sent', cause: 'cancelled' };
//     now() at or past deadlineMs                           → { kind: 'not-sent', cause: 'timeout' };
//     an origin not in allow[audience] (allowedTarget, parsed with `parse`, by default Node's WHATWG URL)
//                                                           → { kind: 'not-sent', cause: 'refused-url' }, and a problem.
//   Then the expectation is matched as above. A reply whose body is over maxResponseBytes is
//   { kind: 'no-answer', cause: 'too-large', phase: 'during-body', status, headers }; a delayed answer races the deadline
//   (no-answer 'timeout' before the headers) and the cancellation (no-answer 'cancelled'), and the loser's timer is cleared
//   with the injected `clearTimeout`. `allow` is { audience: [origin, …] }; `credentials` is 'host' (the default) or 'engine'.
//   `idleTimeout: true` honours a call's advisory idleMs: a delayed answer that keeps the connection silent for idleMs is
//   { kind: 'no-answer', cause: 'timeout', phase: 'before-headers' }; false (the default) ignores idleMs.
//   Without `port` the byte face behaves as before and judges none of this.
// Neither face ever throws synchronously.
// RECORD. Every attempt is recorded BEFORE anything about it is read or converted, so an attempt whose arguments throw (a
//   getter, a cyclic body, an object only tagged as bytes) still leaves its record, marked `malformed`, and fails
//   assertDone even when the caller catches the rejection. `api.sent` is a deep copy of every attempt, in order —
//   { face: 'httpClient' | 'send', method, url, headers: { lower-cased name: string[] } (null prototype, so a header named
//     'constructor' or '__proto__' is an ordinary header), body: Buffer | null, malformed? }
//   with the EXACT body bytes (null: no body); a method or url that is not text is recorded as '(<its type>)'.
//   `api.problems()` is a copy of what assertDone would report. Neither can be edited from outside: the state they are
//   copied from is this closure's.

const { takeSendCall, allowedTarget, HTTP_CAUSES, NOT_SENT_ONLY_CAUSES, HTTP_PHASES } = require('../../../../../../plugins/model-apps/engine/ports/http.js');
const { CREDENTIAL_SHAPES } = require('../../../../../../plugins/model-apps/engine/ports/credentials.js');
const { nodeUrlFacts } = require('./node-url-facts.js');

const ORIGIN_DEFAULT = 'https://contoso.crm.dynamics.com';

const PERMISSION_BODY = Object.freeze({
  error: { code: '0x80040220', message: 'Principal user (Id=00000000-0000-0000-0000-000000000001, type=8) is missing prvCreateAccount privilege.' },
});

// The %TypedArray% intrinsics, read once from this realm. Their getters check the internal slots a typed array of ANY
// realm has, and invoke no user code: `Object.prototype.toString` would read a plain object's own `Symbol.toStringTag`
// (a lie, or a throwing getter), and `.slice()` would consult `constructor[Symbol.species]`.
const TypedArrayProto = Object.getPrototypeOf(Uint8Array.prototype);
const intrinsic = (key) => Object.getOwnPropertyDescriptor(TypedArrayProto, key).get;
const tagOf = intrinsic(Symbol.toStringTag);
const bufferOf = intrinsic('buffer');
const offsetOf = intrinsic('byteOffset');
const lengthOf = intrinsic('byteLength');
const isBytes = (value) => Reflect.apply(tagOf, value, []) === 'Uint8Array';
// The visible bytes of the view, copied: a view over part of a buffer is the bytes it shows.
const copyBytes = (bytes) => Buffer.from(new Uint8Array(Reflect.apply(bufferOf, bytes, []), Reflect.apply(offsetOf, bytes, []), Reflect.apply(lengthOf, bytes, [])));

function bytesOf(body) {
  if (body === undefined || body === null) return null;
  if (isBytes(body)) return copyBytes(body);
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  const json = JSON.stringify(body);
  if (typeof json !== 'string') throw new TypeError('the body has no JSON form');
  return Buffer.from(json, 'utf8');
}

const isText = (v) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';
const conflict = (key) => new TypeError(`the header ${key} is declared both absent and present (conflicting)`);

// { Name: 'a', NAME: ['b', 'c'] } → Map { 'name' → ['a', 'b', 'c'] }; with `allowAbsent` (expectations only) a null value
// declares the header absent. Values are read one by one, so a throwing getter throws here — callers record first. A Map,
// not an object, so 'constructor' and '__proto__' are ordinary names.
function headerMap(headers, { allowAbsent = false } = {}) {
  const out = new Map();
  if (headers === undefined || headers === null) return out;
  if (typeof headers !== 'object' || Array.isArray(headers)) throw new TypeError('the headers are not an object');
  for (const name of Object.keys(headers)) {
    const value = headers[name];
    const key = name.toLowerCase();
    if (value === null && allowAbsent) {
      if (out.has(key) && out.get(key) !== null) throw conflict(key);
      out.set(key, null);
      continue;
    }
    const values = Array.isArray(value) ? [...value] : [value];
    if (!values.every(isText)) throw new TypeError(`the header ${key} has a value that is not text`);
    if (out.get(key) === null) throw conflict(key);
    out.set(key, [...(out.get(key) || []), ...values.map(String)]);
  }
  return out;
}
// Answer headers go to the code under test as a plain object (Object.fromEntries defines '__proto__' as data, never as
// the prototype); the record keeps a null-prototype object.
const plainHeaders = (map) => Object.fromEntries([...map].map(([k, v]) => [k, [...v]]));
function recordHeaders(entries) {
  const out = Object.create(null);
  for (const [k, v] of entries) out[k] = [...v];
  return out;
}

// What an error says, read without trusting it: a thrown value may be anything, its `message` a throwing getter.
function messageOf(error) {
  try {
    const message = error !== null && typeof error === 'object' ? error.message : undefined;
    return typeof message === 'string' ? message : 'it could not be read';
  } catch {
    return 'it could not be read';
  }
}

const EXPECTATION_KEYS = new Set(['origin', 'method', 'path', 'query', 'anyQuery', 'queryInAnyOrder', 'headers', 'body', 'anyBody', 'reply', 'torn', 'noAnswer', 'notSent', 'lost', 'permission', 'delayMs', 'answerAt']);
// What an `answerAt` function may answer: one of the answers that need no timer of their own.
const ANSWER_AT_KEYS = ['reply', 'torn', 'noAnswer', 'notSent', 'lost'];
const LOST_CAUSES = HTTP_CAUSES.filter((cause) => !NOT_SENT_ONLY_CAUSES.includes(cause));
const isStatus = (value) => Number.isInteger(value) && value >= 100 && value <= 599;

// `lost` is read once, like every answer: the cause and phase from the http port's closed lists, and nothing of the answer
// before the headers arrived.
function prepareLost(lost) {
  if (lost === null || typeof lost !== 'object' || Array.isArray(lost)) throw new TypeError('lost is { cause, phase, status?, headers? }');
  const extra = Object.keys(lost).filter((key) => !['cause', 'phase', 'status', 'headers'].includes(key));
  if (extra.length) throw new TypeError(`lost has unknown key(s) ${extra.join(', ')}`);
  const { cause, phase, status, headers } = lost;
  if (!LOST_CAUSES.includes(cause)) throw new TypeError(`lost: cause is one of ${LOST_CAUSES.join(', ')}`);
  if (!HTTP_PHASES.includes(phase)) throw new TypeError(`lost: phase is one of ${HTTP_PHASES.join(', ')}`);
  if (phase === 'before-headers' && (status !== undefined || headers !== undefined)) throw new TypeError('lost: before the headers nothing of the answer was read (no status, no headers)');
  if (phase === 'during-body' && !isStatus(status)) throw new TypeError('lost: during the body the status arrived (100–599)');
  return { kind: 'lost', cause, phase, status, headers: [...headerMap(headers)] };
}

// The answer is read ONCE, when it is declared, and kept as plain data: what is delivered later is built from that copy, so
// a reply edited after `expect`, or a getter that answers differently (or throws) on a second read, changes nothing, and
// a reply that cannot be built (no status, a body with no JSON form, a header value that is not text) is refused at
// `expect` instead of failing when it is due.
function prepare({ reply, torn, noAnswer, notSent, lost, permission }) {
  if (noAnswer) return { kind: 'noAnswer' };
  if (lost !== undefined) return prepareLost(lost);
  if (notSent !== undefined) return { kind: 'notSent', cause: notSent.cause };
  const given = permission ? { status: 403, headers: { 'Content-Type': 'application/json' }, body: PERMISSION_BODY } : reply !== undefined ? reply : torn;
  const kind = permission || reply !== undefined ? 'reply' : 'torn';
  if (given === null || typeof given !== 'object' || Array.isArray(given)) throw new TypeError(`${kind} is { status, headers?${kind === 'reply' ? ', body?' : ''} }`);
  const allowed = kind === 'reply' ? ['status', 'headers', 'body'] : ['status', 'headers'];
  const extra = Object.keys(given).filter((key) => !allowed.includes(key));
  if (extra.length) throw new TypeError(`${kind} has unknown key(s) ${extra.join(', ')}`);
  const { status, headers, body } = given;
  if (!Number.isInteger(status) || status < 100 || status > 599) throw new TypeError(`${kind}: status is an HTTP status code (100–599)`);
  // Headers are read once into entries; the httpClient face answers them as declared (each name as given), the send face
  // by lower-cased name.
  const entries = headers === undefined || headers === null ? [] : Object.keys(headers).map((name) => [name, headers[name]]);
  const byName = headerMap(Object.fromEntries(entries));
  const declaredHeaders = entries.map(([name, value]) => [name, Array.isArray(value) ? [...value] : value]);
  const json = body === undefined ? undefined : JSON.stringify(body);
  if (body !== undefined && typeof json !== 'string') throw new TypeError(`${kind}: the body has no JSON form`);
  // The bytes come from the same single read: the JSON text already taken, unless the body is text or bytes itself.
  const bytes = permission ? Buffer.from(JSON.stringify(PERMISSION_BODY), 'utf8')
    : kind !== 'reply' || body === undefined || body === null ? null
      : isBytes(body) ? copyBytes(body) : typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(json, 'utf8');
  return {
    kind: permission ? 'permission' : kind,
    status,
    clientHeaders: permission ? [] : declaredHeaders,
    headers: [...byName],
    json: permission ? JSON.stringify(PERMISSION_BODY) : json,
    bytes,
  };
}

const params = (search) => (search ? search.slice(1).split('&').sort() : []);

// The port-mode options, checked once when the fake is made: a fake with no clock or no allow-list would judge nothing.
function portMode({ now, allow, credentials = 'host', parse = nodeUrlFacts, idleTimeout = false } = {}) {
  if (typeof now !== 'function') throw new TypeError('createStrictWebApi: port: now is the clock port\'s now()');
  if (allow === null || typeof allow !== 'object' || Array.isArray(allow) || !Object.values(allow).every(Array.isArray)) throw new TypeError('createStrictWebApi: port: allow is { audience: [origin, …] }');
  if (!CREDENTIAL_SHAPES.includes(credentials)) throw new TypeError(`createStrictWebApi: port: credentials is one of ${CREDENTIAL_SHAPES.join(', ')}`);
  if (typeof parse !== 'function') throw new TypeError('createStrictWebApi: port: parse is the url port\'s parse(text, base?)');
  if (typeof idleTimeout !== 'boolean') throw new TypeError('createStrictWebApi: port: idleTimeout is a boolean');
  return Object.freeze({ now, credentials, parse, idleTimeout, allow: Object.fromEntries(Object.entries(allow).map(([audience, origins]) => [audience, Object.freeze([...origins])])) });
}

/**
 * @param {{ origin?: string, setTimeout?: (fn: () => void, ms: number) => unknown, clearTimeout?: (id: unknown) => void,
 *   port?: { now: () => number, allow: Record<string, string[]>, credentials?: 'host' | 'engine', parse?: (text: string, base?: string) => object | null,
 *     idleTimeout?: boolean } }} [options]
 *   `setTimeout` / `clearTimeout`: the timer a delayed answer (and, in port mode, a deadline) waits on (default Node's);
 *   inject them to step time by hand. `port`: see PORT MODE above.
 */
function createStrictWebApi({ origin = ORIGIN_DEFAULT, setTimeout: schedule = setTimeout, clearTimeout: unschedule = clearTimeout, port: portOptions } = {}) {
  const home = new URL(origin).origin;
  const port = portOptions === undefined ? null : portMode(portOptions);
  // The origins this fake answers on: its own, and in port mode every origin the allow-list names for any audience, so a test
  // of a second audience declares its expectations on that audience's origin. Serving an origin is not allowing it: a send is
  // still refused unless its URL is allow-listed for the send's own audience.
  const served = new Set([home]);
  if (port) for (const origins of Object.values(port.allow)) for (const text of origins) { try { served.add(new URL(text).origin); } catch { /* not an origin: nothing to serve */ } }
  const queues = new Map(); // resource → expectations, in declared order
  const sent = [];
  const problems = [];
  const declared = [];
  const inFlight = new Set(); // one token per dispatched delayed answer not yet delivered

  function expect(expectation) {
    if (expectation === null || typeof expectation !== 'object') throw new TypeError('expect: an expectation is an object');
    // An unknown key is refused, not ignored: a misspelt outcome or mode ('timeout', 'noReply', 'anyquery') would otherwise
    // leave a different expectation than the one the test meant, silently.
    const unknown = Object.keys(expectation).filter((key) => !EXPECTATION_KEYS.has(key));
    if (unknown.length) throw new TypeError(`expect: unknown key(s) ${unknown.join(', ')}`);
    const { method, path, query, headers, body, reply, torn, notSent, lost, delayMs, answerAt } = expectation;
    let base = home;
    if (expectation.origin !== undefined) {
      let parsed = null;
      try { parsed = typeof expectation.origin === 'string' ? new URL(expectation.origin) : null; } catch { parsed = null; }
      if (!parsed || parsed.origin !== expectation.origin.replace(/\/$/, '')) throw new TypeError('expect: origin is an origin, not a URL (scheme://host[:port])');
      if (!served.has(parsed.origin)) throw new TypeError(`expect: ${parsed.origin} is not an origin this fake serves`);
      base = parsed.origin;
    }
    // The mode flags and the flag-like outcomes are booleans: 'false' is a string that is truthy, so it is refused rather
    // than read as either value.
    const [anyBody, anyQuery, queryInAnyOrder, noAnswer, permission] = ['anyBody', 'anyQuery', 'queryInAnyOrder', 'noAnswer', 'permission'].map((name) => {
      const value = expectation[name];
      if (value !== undefined && typeof value !== 'boolean') throw new TypeError(`expect: ${name} is true or false`);
      return value === true;
    });
    const answers = [reply !== undefined, torn !== undefined, noAnswer, notSent !== undefined, lost !== undefined, permission, answerAt !== undefined].filter(Boolean).length;
    if (typeof method !== 'string' || typeof path !== 'string' || !path.startsWith('/')) throw new TypeError('expect: method and an absolute path are required');
    if (answers !== 1) throw new TypeError('expect: give exactly one of reply, torn, noAnswer, notSent, lost, permission, answerAt');
    if (answerAt !== undefined && typeof answerAt !== 'function') throw new TypeError('expect: answerAt is a function');
    if (delayMs !== undefined && !(reply !== undefined || permission)) throw new TypeError('expect: delayMs applies to a reply or a permission error');
    if (delayMs !== undefined && !(typeof delayMs === 'number' && Number.isFinite(delayMs) && delayMs >= 0)) throw new TypeError('expect: delayMs is a number of milliseconds, 0 or more');
    // '//host/…' and (for https) '/\host/…' are network-path references: they name a host instead of a path on this one.
    if (/^[/\\]{2}/.test(path)) throw new TypeError(`expect: '${path}' names a host; give a path on the fake's origin ('/…')`);
    if (path.includes('#')) throw new TypeError('expect: a path cannot have a fragment');
    if (anyBody && body !== undefined) throw new TypeError('expect: give body or anyBody, not both');
    if (notSent !== undefined && (notSent === null || typeof notSent !== 'object' || typeof notSent.cause !== 'string')) throw new TypeError('expect: notSent is { cause }');
    if (port && notSent !== undefined && !HTTP_CAUSES.includes(notSent.cause)) throw new TypeError(`expect: notSent: in port mode the cause is one of ${HTTP_CAUSES.join(', ')}`);
    if ([query !== undefined, anyQuery, queryInAnyOrder].filter(Boolean).length > 1) throw new TypeError('expect: give at most one of query, anyQuery, queryInAnyOrder');
    if (query !== undefined && typeof query !== 'string') throw new TypeError('expect: query is text');
    const url = new URL(path, base);
    if (url.username || url.password) throw new TypeError('expect: a path cannot carry userinfo');
    if (url.origin !== base) throw new TypeError(`expect: '${path}' resolves to another origin (${url.origin})`);
    if (query !== undefined) {
      if (url.search || path.includes('?')) throw new TypeError('expect: give the query in the path or as query, not both');
      url.search = query;
    }
    let headerList;
    let expectedBody;
    let answer;
    try {
      headerList = [...headerMap(headers, { allowAbsent: true })];
      expectedBody = anyBody ? undefined : bytesOf(body);
      answer = answerAt !== undefined ? { kind: 'deferred' } : prepare({ reply, torn, noAnswer, notSent, lost, permission });
    } catch (error) {
      throw new TypeError(`expect: ${messageOf(error)}`);
    }
    const entry = {
      method: method.toUpperCase(),
      resource: url.origin + url.pathname,
      query: anyQuery ? { mode: 'any', search: '' } : { mode: queryInAnyOrder ? 'unordered' : 'exact', search: url.search },
      headers: headerList,
      body: expectedBody,
      answer: { ...answer, delayMs: delayMs || 0 },
      answerAt,
      met: false,
    };
    if (!queues.has(entry.resource)) queues.set(entry.resource, []);
    queues.get(entry.resource).push(entry);
    declared.push(entry);
    return api;
  }

  // Why `request` does not meet `head`, or null when it does.
  function mismatch(head, request, url) {
    if (head.method !== request.method) return `expected ${head.method} next`;
    const { mode, search } = head.query;
    if (mode === 'exact' && search !== url.search) return search ? `expected the query ${search}` : 'expected no query';
    if (mode === 'unordered' && JSON.stringify(params(search)) !== JSON.stringify(params(url.search))) return `expected the query parameters of ${search || '(none)'} in any order`;
    for (const [name, values] of head.headers) {
      const got = request.headers[name];
      if (values === null ? got !== undefined : JSON.stringify(got) !== JSON.stringify(values)) return `expected the header ${name}: ${values === null ? '(absent)' : values.join(', ')}`;
    }
    if (head.body !== undefined) {
      if (head.body === null && request.body !== null) return 'a body where none was expected';
      if (head.body !== null && request.body === null) return 'no body where one was expected';
      if (head.body !== null && head.body.compare(request.body) !== 0) return 'a different body';
    }
    return null;
  }

  // Take the expectation this request meets, or record why not and return null.
  function take(request) {
    if (request.malformed) { problems.push(`unexpected I/O: malformed: ${request.malformed}`); return null; }
    let url;
    try { url = new URL(request.url); } catch { url = null; }
    const queue = url && queues.get(url.origin + url.pathname);
    const head = queue && queue[0];
    const why = !url ? 'not an absolute URL'
      : url.username || url.password ? 'a URL with userinfo'
        : url.hash || request.url.includes('#') ? 'a URL with a fragment'
          : !served.has(url.origin) ? `another origin (${url.origin})`
            : !head ? 'nothing (more) expected for this resource'
              : mismatch(head, request, url);
    if (why) {
      problems.push(`unexpected I/O: ${request.method} ${request.url}: ${why}`);
      return null;
    }
    queue.shift();
    head.met = true;
    if (head.answerAt !== undefined) head.answer = { ...arrived(head, request), delayMs: 0 };
    return head;
  }

  // An `answerAt` answer, decided now that the request has arrived. It is read once, as a declared answer is; anything that
  // fails is a problem and the 'failed' answer, which every face rejects.
  function arrived(head, request) {
    try {
      const given = head.answerAt();
      if (given === null || typeof given !== 'object' || Array.isArray(given)) throw new TypeError('it answered no object');
      const keys = Object.keys(given);
      if (keys.length !== 1 || !ANSWER_AT_KEYS.includes(keys[0])) throw new TypeError(`it answers exactly one of ${ANSWER_AT_KEYS.join(', ')}`);
      const { notSent } = given;
      if (notSent !== undefined && (notSent === null || typeof notSent !== 'object' || typeof notSent.cause !== 'string' || (port && !HTTP_CAUSES.includes(notSent.cause)))) throw new TypeError('notSent is { cause }');
      if (given.noAnswer !== undefined && given.noAnswer !== true) throw new TypeError('noAnswer is true');
      return prepare(given);
    } catch (error) {
      problems.push(`an answer could not be built: ${request.method} ${request.url}: answerAt: ${messageOf(error)}`);
      return { kind: 'failed' };
    }
  }

  // Reserve the record FIRST — before a single argument is read — then fill it in. `read` returns the call's raw fields;
  // reading them may run the caller's getters, and converting them may throw (a cyclic body, a header value that is not
  // text). Any failure marks the record malformed instead of escaping before the record exists.
  function record(face, read) {
    const request = { face, method: '(unread)', url: '(unread)', headers: Object.create(null), body: null };
    sent.push(request);
    let stage = 'the call';
    try {
      const { method, url, headers, body } = read();
      request.method = typeof method === 'string' ? method.toUpperCase() : `(${typeof method})`;
      request.url = typeof url === 'string' ? url : `(${typeof url})`;
      if (typeof method !== 'string') throw new TypeError('the method is not a string');
      if (typeof url !== 'string') throw new TypeError('the url is not a string');
      stage = 'the headers';
      request.headers = recordHeaders(headerMap(headers));
      stage = 'the body';
      if (face === 'send' && body !== undefined && !isBytes(body)) throw new TypeError('send: body must be bytes (a Uint8Array)');
      request.body = bytesOf(body);
    } catch (error) {
      request.malformed = `${face} ${request.method} ${request.url}: ${stage} cannot be read: ${messageOf(error)}`;
    }
    return request;
  }

  // A delayed answer is in flight from dispatch until the injected timer delivers it. If the timer cannot be armed, the
  // token is withdrawn and the failure propagates to `answer`, which records it: it is never a delivered reply.
  function later(request, delayMs, value) {
    if (!delayMs) return Promise.resolve(value);
    const token = { flight: `${request.method} ${request.url}` };
    let deliver;
    const delivered = new Promise((resolve) => { deliver = resolve; });
    inFlight.add(token);
    try {
      schedule(() => { inFlight.delete(token); deliver(value); }, delayMs);
    } catch (error) {
      inFlight.delete(token);
      throw error;
    }
    return delivered;
  }
  const failure = (code, message, extra = {}) => Object.assign(new Error(message), { code }, extra);
  // Build and dispatch an answer for a matched request. Anything that fails here — building the value from the declared
  // copy, arming the timer — is recorded as a problem, so assertDone fails, and the call rejects; it never counts as a
  // completed reply and never throws synchronously.
  function answer(request, build) {
    try {
      return build();
    } catch (error) {
      problems.push(`an answer could not be built: ${request.method} ${request.url}: ${messageOf(error)}`);
      return Promise.reject(failure('ANSWER_FAILED', `strict web api: an answer could not be built for ${request.method} ${request.url}`));
    }
  }
  // The outermost guard of each face: whatever escapes (a defect of this helper) is recorded and rejected, so the header's
  // "never throws synchronously" holds by construction.
  function guarded(face, run) {
    try {
      return run();
    } catch (error) {
      problems.push(`the ${face} face failed: ${messageOf(error)}`);
      return Promise.reject(failure('UNEXPECTED_IO', `strict web api: the ${face} face failed`));
    }
  }
  const fromEntries = (entries) => Object.fromEntries(entries.map(([k, v]) => [k, Array.isArray(v) ? [...v] : v]));

  function viaClient(method, url, body, options) {
    const request = record('httpClient', () => ({ method, url, headers: options === undefined || options === null ? undefined : options.headers, body }));
    const hit = take(request);
    if (!hit) return Promise.reject(failure('UNEXPECTED_IO', `strict web api: unexpected I/O: ${request.malformed || `${request.method} ${request.url}`}`));
    const prepared = hit.answer;
    if (prepared.kind === 'failed') return Promise.reject(failure('ANSWER_FAILED', `strict web api: an answer could not be built for ${request.method} ${request.url}`));
    if (prepared.kind === 'torn') return Promise.reject(failure('ECONNRESET', 'strict web api: torn reply (the connection broke during the body)'));
    if (prepared.kind === 'noAnswer') return Promise.reject(failure('ETIMEDOUT', 'strict web api: no answer'));
    if (prepared.kind === 'notSent') return Promise.reject(failure('NOT_SENT', `strict web api: not sent (${prepared.cause})`, { cause: prepared.cause }));
    if (prepared.kind === 'lost') {
      const code = prepared.cause === 'reset' ? 'ECONNRESET' : prepared.cause === 'timeout' ? 'ETIMEDOUT' : 'NO_ANSWER';
      return Promise.reject(failure(code, `strict web api: no answer (${prepared.cause}, ${prepared.phase})`, { cause: prepared.cause }));
    }
    return answer(request, () => later(request, prepared.delayMs, {
      status: prepared.status,
      headers: fromEntries(prepared.clientHeaders),
      body: prepared.json === undefined ? undefined : JSON.parse(prepared.json),
    }));
  }

  const httpClient = {
    get: (url, options) => guarded('httpClient', () => viaClient('GET', url, undefined, options)),
    post: (url, body, options) => guarded('httpClient', () => viaClient('POST', url, body, options)),
    patch: (url, body, options) => guarded('httpClient', () => viaClient('PATCH', url, body, options)),
    put: (url, body, options) => guarded('httpClient', () => viaClient('PUT', url, body, options)),
    delete: (url, options) => guarded('httpClient', () => viaClient('DELETE', url, undefined, options)),
  };

  // A declared `lost`: no-answer as declared. During the body the status and headers arrived (headers {} when none were
  // declared); before the headers there is neither.
  const lostOutcome = (prepared) => (prepared.phase === 'before-headers'
    ? { kind: 'no-answer', cause: prepared.cause, phase: prepared.phase }
    : { kind: 'no-answer', cause: prepared.cause, phase: prepared.phase, status: prepared.status, headers: plainHeaders(prepared.headers) });
  const replyOf = (prepared) => ({ kind: 'reply', status: prepared.status, headers: plainHeaders(prepared.headers), body: new Uint8Array(prepared.bytes || 0) });

  function viaSend(call) {
    if (port) return viaPort(call);
    const request = record('send', () => {
      if (call === null || typeof call !== 'object') throw new TypeError('send: the call is not an object');
      return { method: call.method, url: call.url, headers: call.headers, body: call.body };
    });
    const hit = take(request);
    if (request.malformed) return Promise.reject(new TypeError(`strict web api: ${request.malformed}`));
    if (!hit) return Promise.resolve({ kind: 'not-sent', cause: 'refused-url' });
    const prepared = hit.answer;
    if (prepared.kind === 'failed') return Promise.reject(failure('ANSWER_FAILED', `strict web api: an answer could not be built for ${request.method} ${request.url}`));
    if (prepared.kind === 'torn') return answer(request, () => Promise.resolve({ kind: 'no-answer', cause: 'reset', phase: 'during-body', status: prepared.status, headers: plainHeaders(prepared.headers) }));
    if (prepared.kind === 'noAnswer') return Promise.resolve({ kind: 'no-answer', cause: 'timeout', phase: 'before-headers' });
    if (prepared.kind === 'notSent') return Promise.resolve({ kind: 'not-sent', cause: prepared.cause });
    if (prepared.kind === 'lost') return Promise.resolve(lostOutcome(prepared));
    return answer(request, () => later(request, prepared.delayMs, replyOf(prepared)));
  }

  // Port mode (see PORT MODE above). The record is reserved first, as on every face; the contract check is its read, so a
  // call that breaks the contract is recorded, refused as not-sent 'other' and reported, and consumes nothing. The check TAKES
  // the call (takeSendCall): everything below reads that owned snapshot, never the caller's object again, so what was checked
  // is what is matched and answered.
  function viaPort(call) {
    let taken = null;
    const request = record('send', () => {
      const result = takeSendCall(call, { credentials: port.credentials });
      if (!result.ok) throw new TypeError(`the call breaks the http contract (${result.problems.map((p) => `${p.code} at ${p.at}`).join(', ')})`);
      taken = result.call;
      return { method: taken.method, url: taken.url, headers: Object.fromEntries(taken.headers.map(([name, values]) => [name, [...values]])), body: taken.body };
    });
    if (request.malformed) {
      problems.push(`refused: the call breaks the http contract: ${request.malformed}`);
      return Promise.resolve({ kind: 'not-sent', cause: 'other' });
    }
    const { cancel, deadlineMs, idleMs, audience, url, maxResponseBytes } = taken;
    request.audience = audience;
    // Neither the cancellation nor the deadline is a defect of the caller: they are the race every send runs, so they are
    // answered without a problem — and before the expectation is looked at, because nothing was dispatched.
    if (cancel.isCancelled()) return Promise.resolve({ kind: 'not-sent', cause: 'cancelled' });
    if (port.now() >= deadlineMs) return Promise.resolve({ kind: 'not-sent', cause: 'timeout' });
    if (!allowedTarget({ parse: port.parse, url, audience, allow: port.allow }).ok) {
      problems.push(`refused: the url is not allowed for the audience ${audience}: ${request.method} ${request.url}`);
      return Promise.resolve({ kind: 'not-sent', cause: 'refused-url' });
    }
    const hit = take(request);
    if (!hit) return Promise.resolve({ kind: 'not-sent', cause: 'refused-url' });
    const prepared = hit.answer;
    if (prepared.kind === 'failed') return Promise.reject(failure('ANSWER_FAILED', `strict web api: an answer could not be built for ${request.method} ${request.url}`));
    // The moment the fake server has the request — logged by a host as the handoff, apart from whatever the outcome then is. An
    // expectation that answers notSent says the transport refused it first, so nothing was handed off.
    request.handedOff = prepared.kind !== 'notSent';
    if (prepared.kind === 'torn') return Promise.resolve({ kind: 'no-answer', cause: 'reset', phase: 'during-body', status: prepared.status, headers: plainHeaders(prepared.headers) });
    if (prepared.kind === 'noAnswer') return Promise.resolve({ kind: 'no-answer', cause: 'timeout', phase: 'before-headers' });
    if (prepared.kind === 'notSent') return Promise.resolve({ kind: 'not-sent', cause: prepared.cause });
    if (prepared.kind === 'lost') return Promise.resolve(lostOutcome(prepared));
    // The byte limit holds while the body is read: an answer over it is never handed back, not even in part.
    const bytes = prepared.bytes ? prepared.bytes.length : 0;
    const value = bytes > maxResponseBytes
      ? { kind: 'no-answer', cause: 'too-large', phase: 'during-body', status: prepared.status, headers: plainHeaders(prepared.headers) }
      : replyOf(prepared);
    return answer(request, () => raced(request, prepared.delayMs, value, { cancel, deadlineMs, idleMs: port.idleTimeout ? idleMs : undefined }));
  }

  // A delayed answer in port mode: in flight until the first of the answer, the deadline and the cancellation. Whichever
  // wins clears the others — the timers through the injected clearTimeout, the subscription through its unsubscribe — so
  // a lost race leaves nothing armed. If a timer cannot be armed, what was armed is withdrawn and the failure propagates to
  // `answer`, which records it. With `idleMs` (only when the port declares idleTimeout) a delayed answer is silence on the
  // connection: when nothing arrives for idleMs it ends as no-answer timeout before the headers, as an idle socket would; it
  // never extends the deadline, which stays armed beside it.
  function raced(request, delayMs, value, { cancel, deadlineMs, idleMs }) {
    if (!delayMs) return Promise.resolve(value);
    const token = { flight: `${request.method} ${request.url}` };
    const armed = { reply: undefined, deadline: undefined, idle: undefined, unsubscribe: undefined, done: false };
    let resolve;
    const settled = new Promise((r) => { resolve = r; });
    const finish = (outcome) => {
      if (armed.done) return;
      armed.done = true;
      inFlight.delete(token);
      unschedule(armed.reply);
      unschedule(armed.deadline);
      if (armed.idle !== undefined) unschedule(armed.idle);
      if (armed.unsubscribe) armed.unsubscribe();
      resolve(outcome);
    };
    inFlight.add(token);
    try {
      armed.reply = schedule(() => finish(value), delayMs);
      armed.deadline = schedule(() => finish({ kind: 'no-answer', cause: 'timeout', phase: 'before-headers' }), Math.max(0, deadlineMs - port.now()));
      if (idleMs !== undefined) armed.idle = schedule(() => finish({ kind: 'no-answer', cause: 'timeout', phase: 'before-headers' }), idleMs);
      armed.unsubscribe = cancel.subscribe(() => finish({ kind: 'no-answer', cause: 'cancelled', phase: 'before-headers' }));
      if (armed.done && armed.unsubscribe) armed.unsubscribe();
    } catch (error) {
      armed.done = true;
      inFlight.delete(token);
      unschedule(armed.reply);
      unschedule(armed.deadline);
      if (armed.idle !== undefined) unschedule(armed.idle);
      throw error;
    }
    return settled;
  }
  const send = (call) => guarded('send', () => viaSend(call));

  function report() {
    return [
      ...problems,
      ...declared.filter((e) => !e.met).map((e) => `expected but never sent: ${e.method} ${e.resource}${e.query.search}`),
      ...[...inFlight].map((token) => `an answer not yet delivered: ${token.flight}`),
    ];
  }

  function assertDone() {
    const all = report();
    if (all.length) throw new Error(`strict web api:\n  ${all.join('\n  ')}`);
  }

  const api = {
    expect,
    httpClient,
    send,
    get sent() { return sent.map((r) => ({ ...r, headers: recordHeaders(Object.entries(r.headers)), body: r.body && Buffer.from(r.body) })); },
    problems: () => [...problems],
    assertDone,
  };
  return api;
}

module.exports = { createStrictWebApi, PERMISSION_BODY };
