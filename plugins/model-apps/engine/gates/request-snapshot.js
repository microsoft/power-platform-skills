'use strict';
// What the explicit gate run (engine/gates/gate-run.js) reads of a request: the caller's headers read once into one
// canonical snapshot, the headers a request is admitted and held to, and its body as the client sends it. Kept apart so
// the run and its dispatch facets (engine/gates/dispatch-facets.js) read a request by the same rules; moved here from
// gate-run.js unchanged, but for admittedHeaders, which is now handed the run's refusal instead of reaching for it.

const { requestHeaders, requestTarget } = require('../transport/request-form.js');
const { UTF8_MODES, encodeUtf8 } = require('../support/utf8.js');

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
// The headers that make a request conditional or say what its body is: a request that was admitted without one must not
// leave with one. (Every header it was admitted with must leave as it was screened; see normalizedHeaders.)
const CONDITIONS = ['if-match', 'if-none-match', 'content-type'];

// The Content-Type the client adds to a request whose caller gave none, by the body it sends - mirroring
// engine/transport/http-client.js `call`: a body of bytes (`patchRaw`, a Uint8Array) gets application/octet-stream, any
// other non-empty body application/json; charset=utf-8, and no body none. The client tests the exact key `Content-Type`
// and an empty value as absent, so a caller's empty `Content-Type` is replaced by the default too.
function clientContentType(snap) {
  if (snap.kind === 'bytes') return 'application/octet-stream';
  if (snap.kind === 'text' && snap.text) return 'application/json; charset=utf-8';
  return null;
}

// `o[k] = v` as an own data property whatever `k` is (`__proto__` included): a header map is plain data, never a prototype.
const put = (o, k, v) => Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true });

// `headers` read once: each own enumerable name, its value read exactly once, into a plain object. Every later look at the
// headers reads this copy, so a header that answers differently each time it is read (a getter, a Proxy) is one value.
function readOnce(headers) {
  const out = {};
  if (headers === null || headers === undefined) return out;
  for (const k of Object.keys(headers)) put(out, k, headers[k]);
  return out;
}

// The spelling a header name leaves with: the client's own for the names it writes or reads itself
// (engine/transport/http-client.js `call`: it adds `Content-Type` only when that exact key is missing, and reads `Accept`
// in any spelling), the standard one for the conditions; any other name keeps the first spelling the caller gave.
const SPELLING = new Map(['Authorization', 'Accept', 'OData-MaxVersion', 'OData-Version', 'Content-Type', 'Content-Length',
  'If-Match', 'If-None-Match', 'Prefer'].map((name) => [name.toLowerCase(), name]));

// Whether two values of one header put the same lines on the wire: a list is one line per item and a value one line, so a
// list and a value never agree (['a', 'b'] is two lines, 'a,b' one), whatever their text. Compared exactly, with no
// coercion: a header the gate owns is text (canonicalHeaders), so a number in its place - however its digits read - is not
// the same header.
function sameHeaderValue(a, b) {
  const list = Array.isArray(a);
  if (list !== Array.isArray(b)) return false;
  if (!list) return typeof a === 'string' && a === b;
  return a.length === b.length && a.every((v, i) => typeof v === 'string' && v === b[i]);
}

// Why `v`, a header's value, is not one the gate can own - a line of text, or a list of lines of text - or null. A value of
// any other type (a number, a boolean, an object with a toString) would be turned into text by whoever writes it, so the
// gate could not say which text leaves.
function notText(v) {
  if (typeof v === 'string') return null;
  if (!Array.isArray(v)) return 'is not text';
  return v.every((item) => typeof item === 'string') ? null : 'has an item that is not text';
}

// A caller's header list as ONE list of its own: its length read once, then each index read once, in order, into a fresh plain
// array - dense (a hole is read as the undefined it is), so the copy is what is checked as text and what is kept. Checking the
// caller's list (`every`, which skips holes and may be the list's own) and then copying it (`Array.from`, a second read of each
// item, through the list's iterator) could check one list and keep another. A length that no list can have is no list.
function ownedList(list) {
  const n = list.length;
  if (!Number.isSafeInteger(n) || n < 0) return [undefined];
  const out = [];
  for (let i = 0; i < n; i += 1) out.push(list[i]);
  return out;
}

// `read` (from readOnce) as the headers a request carries: a fresh frozen object with ONE entry per case-insensitive name,
// under its spelling above, the value as read - a line of text, or a list of them copied into a frozen list of its own
// (ownedList), so the snapshot shares nothing with the caller or with any wrapper that holds the list it read (owned: a later
// change to theirs is not this). A value of any other type is refused (`fail(why)`, notText, on the owned copy). A name with no
// value (undefined, null) is not sent, so it is absent. A name given in several spellings is one header when they
// agree (sameHeaderValue); when they do not, the service could read either, so `fail(why)` is thrown, naming them.
function canonicalHeaders(read, fail) {
  const out = {};
  const spellings = new Map();
  for (const [k, given] of Object.entries(read)) {
    if (given === undefined || given === null) continue;
    const v = Array.isArray(given) ? ownedList(given) : given;
    const name = k.toLowerCase();
    const wrong = notText(v);
    if (wrong) throw fail(`its ${name} ${wrong}`);
    if (!spellings.has(name)) spellings.set(name, []);
    spellings.get(name).push(k);
    const key = SPELLING.get(name) || spellings.get(name)[0];
    if (!Object.prototype.hasOwnProperty.call(out, key)) put(out, key, Array.isArray(v) ? Object.freeze(v) : v);
    else if (!sameHeaderValue(out[key], v)) throw fail(`its ${name} is named more than once, with different values (${spellings.get(name).join(', ')})`);
  }
  return Object.freeze(out);
}

// `headers` (canonical) as a fresh map whose lists are fresh too - frozen with it when `frozen`: each copy that leaves
// or is shown is its own, so nothing done to one (a pin's matcher, a socket) reaches another.
function headerCopy(headers, frozen) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    const list = Array.isArray(v) ? Array.from(v) : null;
    put(out, k, list ? (frozen ? Object.freeze(list) : list) : v);
  }
  return frozen ? Object.freeze(out) : out;
}

// One header per name: `read` (from readOnce) as a frozen object keyed by the lowercase name, its value as text. A name
// with no value (undefined, null) is not sent, so it is absent. A name given in several spellings is one header when they
// agree (sameHeaderValue: a list and a value of the same text do not); when they do not, the service could read either, so
// `fail(why)` is thrown.
function normalizedHeaders(read, fail) {
  const out = {};
  const given = new Map();
  const spellings = new Map();
  for (const [k, v] of Object.entries(read)) {
    if (v === undefined || v === null) continue;
    const name = k.toLowerCase();
    const value = String(v);
    if (!spellings.has(name)) spellings.set(name, []);
    spellings.get(name).push(k);
    if (given.has(name) && !sameHeaderValue(given.get(name), v)) {
      throw fail(`its ${name} is named more than once, with different values (${spellings.get(name).join(', ')})`);
    }
    given.set(name, v);
    put(out, name, value);
  }
  return Object.freeze(out);
}

// The headers a request is admitted with - screened with, and held to at its handoff: the caller's snapshot
// (canonicalHeaders), with the Content-Type the client adds the way it adds it (when the snapshot's `Content-Type` is
// missing or empty), keyed by the lowercase name. `fail(why)` makes the refusal of a name spelled twice.
function admittedHeaders(snapshot, snap, fail) {
  const leaving = headerCopy(snapshot, false);
  const added = clientContentType(snap);
  if (added !== null && !leaving['Content-Type']) leaving['Content-Type'] = added;
  return normalizedHeaders(leaving, fail);
}

// The body as the client will send it, kept apart from the caller: text as it is, bytes copied.
function bodySnapshot(body) {
  if (body === null || body === undefined) return { kind: 'none' };
  if (typeof body === 'string') return { kind: 'text', text: body };
  if (ArrayBuffer.isView(body)) return { kind: 'bytes', bytes: new Uint8Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength)) };
  return { kind: 'other', value: body };
}
// The body a request leaves with, made from its admission's snapshot: its text, or its bytes copied again (so nothing but the
// one it is handed holds them); a body the snapshot did not keep as text or bytes is `as`, the body as read.
function ownedBody(snap, as) {
  if (snap.kind === 'text') return snap.text;
  if (snap.kind === 'bytes') return new Uint8Array(snap.bytes);
  return as;
}
function sameBody(snap, body) {
  if (snap.kind === 'none') return body === null || body === undefined;
  if (snap.kind === 'text') return body === snap.text;
  if (snap.kind === 'other') return body === snap.value;
  if (!ArrayBuffer.isView(body) || body.byteLength !== snap.bytes.length) return false;
  const now = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  for (let i = 0; i < now.length; i++) if (now[i] !== snap.bytes[i]) return false;
  return true;
}

// THE CLOSED LIST of the headers the client derives itself, beside the caller's (engine/transport/http-client.js `call`),
// each held, on EVERY request and whether or not the caller also named it, to what the gate itself knows (one line of text,
// never a list):
//   - Authorization - present, and EQUAL to `Bearer <token>` for the token the client was issued for this attempt (the one
//     it told the run's `noteIssued`, with this request's scope, just before it built the attempt's headers; gate-run.js
//     `decisions`), spent by the attempt's hand-off. A caller's own
//     Authorization overrides the client's, so it leaves only when it is that very credential;
//   - Content-Length - present exactly when the client frames a body of bytes (bytes mode, a body of bytes), and equal to
//     the owned body's length; absent otherwise (the host frames a text body itself);
// and its defaults, required unless the caller named the header (then it is an admitted header, held as admitted), each as
// the client writes it for the mode it sends in: Accept (`*/*` in bytes mode, `application/json` otherwise),
// OData-MaxVersion and OData-Version (`4.0`). The client-added Content-Type is admitted (admittedHeaders). Nothing else is
// derived: a header a wrapper above the fence adds is refused, however it is named - a wrapper declares its headers to the
// admission instead.
const DERIVED = Object.freeze(['authorization', 'content-length']);
// The credential of an attempt its host signs: no token, so no text a header could equal (a symbol is never a header's value).
const HOST_SIGNED = Symbol('host-signed');
const DEFAULTS = Object.freeze({ accept: Object.freeze(['application/json', '*/*']), 'odata-maxversion': Object.freeze(['4.0']), 'odata-version': Object.freeze(['4.0']) });

// Why `value` (undefined when absent), leaving under the derived `name`, is not what the client derives for a body `snap`
// sent `binary` with the credential `bearer` it was issued (null when none was), or null. `bearer` HOST_SIGNED is an attempt
// its host signs outside JavaScript (run-transport.js, host signing): its Authorization is then required ABSENT - the host
// adds the one Authorization after the hand-off, so one present here is a credential that reached JavaScript, or a forgery.
function derivedChange(name, value, snap, binary, bearer) {
  if (name === 'content-length' && !(binary && snap.kind === 'bytes')) return value === undefined ? null : `its ${name} frames no body of bytes`;
  if (name === 'authorization' && bearer === HOST_SIGNED) return value === undefined ? null : `its ${name} is present, and its host signs it`;
  if (value === undefined) return `its ${name} is missing`;
  if (typeof value !== 'string') return `its ${name} is not one line of text`;
  if (name === 'authorization') return typeof bearer === 'string' && value === `Bearer ${bearer}` ? null : `its ${name} is not the credential the client was issued for it`;
  return value === String(snap.bytes.length) ? null : `its ${name} is not its body's`;
}
// Why `value` (undefined when absent), leaving under the default `name` the caller did not name, is not the client's
// default for the mode it sends in, or null.
function defaultChange(name, value, binary) {
  if (value === undefined) return `its ${name} is missing`;
  if (typeof value !== 'string') return `its ${name} is not one line of text`;
  if (name === 'accept') return value === (binary ? '*/*' : 'application/json') ? null : `its ${name} changed`;
  return DEFAULTS[name].includes(value) ? null : `its ${name} changed`;
}

// What of the headers a request is about to leave with (`read` read once, canonical; `headers` the same normalized) is not
// what it was admitted with - `admitted` (admittedHeaders) and `caller` (the caller's canonicalHeaders) - for a body `snap`
// (bodySnapshot) sent `binary` (the client's bytes mode, as it was admitted; a body of bytes is sent in no other) with
// the credential `bearer` the client was issued, or null: every admitted header as it was screened (one the client added,
// its Content-Type, as one line of text), every caller's header of the same shape, its name in any case (sameHeaderValue: a
// list stays the same list, a value one value), no condition besides, no other header but the closed list above, and that
// list as the gate derives it - the derived pair always, the defaults the caller did not name present.
function headersChange(admitted, caller, read, headers, snap, binary, bearer) {
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const leaving = new Map(Object.entries(read).map(([k, v]) => [k.toLowerCase(), v]));
  const given = new Set(Object.keys(caller).map((k) => k.toLowerCase()));
  for (const name of Object.keys(admitted)) {
    if (headers[name] !== admitted[name]) return `its ${name} changed`;
    if (!given.has(name) && typeof leaving.get(name) !== 'string') return `its ${name} is not one line of text`;
  }
  for (const [key, value] of Object.entries(caller)) {
    // An empty Content-Type of the caller's is one the client replaces (admittedHeaders holds the request to its own).
    if (key === 'Content-Type' && !value) continue;
    if (!sameHeaderValue(leaving.get(key.toLowerCase()), value)) return `its ${key.toLowerCase()} changed`;
  }
  for (const name of CONDITIONS) if (has(headers, name) && !has(admitted, name)) return `its ${name} changed`;
  for (const name of Object.keys(headers)) {
    if (!has(admitted, name) && !DERIVED.includes(name) && !has(DEFAULTS, name)) return `its ${name} was not admitted`;
  }
  for (const name of DERIVED) {
    const why = derivedChange(name, leaving.get(name), snap, binary, bearer);
    if (why) return why;
  }
  for (const name of Object.keys(DEFAULTS)) {
    if (has(admitted, name)) continue;
    const why = defaultChange(name, leaving.get(name), binary);
    if (why) return why;
  }
  return null;
}

// The members of a prepared port call (engine/transport/legacy-request.js `prepare`'s view): nothing else may ride on it.
const PORT_CALL = Object.freeze(['method', 'url', 'headers', 'body']);
// One header of a port call as Node's form writes it: a line of text, or a list of lines, compared exactly (no coercion).
const sameLines = (a, b) => (Array.isArray(a) ? Array.isArray(b) && a.length === b.length && a.every((v, i) => typeof v === 'string' && v === b[i]) : typeof a === 'string' && a === b);

// The port call the gate expects for `shown` (its own private frozen copy of what may leave), made by the transport's own
// rules when the request is DECIDED - before any callback of the hand-off runs, so the hand-off itself only compares: the
// method upper-cased, the target without its fragment (requestTarget), the headers in Node's form (requestHeaders: one entry
// per name, in order, Content-Length left to the host, which frames the bytes), the body as its UTF-8 bytes (a text, encoded
// as the transport encodes it) or its bytes, null for none (makeRequest writes a body only when it is truthy: '' and null
// are none, legacy-request.js). Frozen, and handed to nobody.
function portCallOf(shown) {
  const body = !shown.body ? null : typeof shown.body === 'string' ? encodeUtf8(shown.body, UTF8_MODES.REPLACE) : shown.body;
  return Object.freeze({ method: String(shown.method || 'GET').toUpperCase(), url: requestTarget(String(shown.url)), headers: Object.freeze(requestHeaders(shown.headers)), body });
}

// What of `prepared` - the port call a transport made of the request the gate decided (legacy-request.js `prepare`'s frozen
// view) - is not `expected` (portCallOf), or null: a comparison of owned data, nothing encoded or normalised here. So a step
// between the decision and the port that changed the call - an encoder, a header rewrite, another target, a member besides -
// is refused before anything is booked or sent.
function portCallChange(expected, prepared) {
  if (prepared === null || typeof prepared !== 'object' || !Object.isFrozen(prepared)) return 'its port call is not a prepared one';
  if (Object.keys(prepared).some((k) => !PORT_CALL.includes(k))) return 'its port call carries more than the request';
  if (prepared.method !== expected.method) return 'its method changed';
  if (prepared.url !== expected.url) return 'its target changed';
  const want = expected.headers;
  const got = prepared.headers;
  if (got === null || typeof got !== 'object') return 'its headers changed';
  const names = Object.keys(want);
  const gotNames = Object.keys(got);
  if (names.length !== gotNames.length || names.some((k, i) => k !== gotNames[i] || !sameLines(want[k], got[k]))) return 'its headers changed';
  const has = Object.prototype.hasOwnProperty.call(prepared, 'body');
  if (expected.body === null) return has ? 'its body changed' : null;
  const bytes = expected.body;
  const sent = prepared.body;
  if (!has || !ArrayBuffer.isView(sent) || !ArrayBuffer.isView(bytes) || sent.byteLength !== bytes.byteLength) return 'its body changed';
  const a = new Uint8Array(sent.buffer, sent.byteOffset, sent.byteLength);
  const b = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return 'its body changed';
  return null;
}

module.exports = {
  portCallOf, portCallChange,
  READS, CONDITIONS, readOnce, canonicalHeaders, normalizedHeaders, admittedHeaders, bodySnapshot, sameBody, sameHeaderValue, ownedBody, headersChange, headerCopy, DERIVED, DEFAULTS, HOST_SIGNED,
};
