'use strict';
// THE ENGINE'S DATAVERSE REQUESTS, AS THE SDK'S OWN REQUEST CALL.
//
// `requestClientOf(sdk)` answers the client the engine sends a plain Dataverse request through: the members the SDK's raw client had
// (get, getAbsolute, post, patch, put, delete, withoutSolution, apiUrl, instanceUrl, solutionUniqueName, readConcurrency, httpClient),
// each request made with the SDK's request call - `sendRequest(view, { method, path, body, headers })` on the SDK's request
// connection, the solution view of it for a client with a solution, the plain one after `withoutSolution()`. The request connection is
// the facade's own (engine/transport/sdk-session.js createRequestPort): over the same transport the raw client sent through, so what
// leaves is the same request - the same URL (`<instance>/api/data/v9.0<path>`), the caller's headers in their order, `Consistency:
// Strong` on a metadata read that names none, the solution header last on every write of a solution view, the same body handed to
// the same transport in the same turn, and the same errors. engine/tests/dataverse-request-wire.test.js holds the two to one trail.
//
// What the SDK's request call does not carry is carried here:
//   - a request scope (engine/context/request-scope.js) rides on the caller's options object, which the SDK copies: a request whose
//     options carry one, carry an option other than `headers`, or carry no `headers` (`{}`: the raw client handed the transport that
//     object where the request call hands it none), is sent through a transport view (the port's `carry`) that hands the transport the
//     caller's options with the SDK's headers over them, in the caller's scope - what the raw client handed it;
//   - a path written without its leading '/' is given one, as the raw client's URL builder gave it;
//   - a request the request call refuses before sending it (its own rules for a path, a header or a body are stricter than the
//     raw client's: a '#' or a line break in a path, '//', a '.' segment, a header it sets itself, a body that is not one JSON
//     value, a client without `put`) is sent by the raw client, with the caller's own arguments, as it was sent before (the
//     port's `send`, which tells such a refusal from a failure by whether the request reached the transport). The seam never
//     refuses or changes a request the raw client would have sent.
// The calls the SDK's request call does not make as the raw client made them stay on the raw client (the port's `keptCalls`): a
// next-page link (getAbsolute: the raw client's own same-origin check and words, and the link sent as written), a $batch change
// set (postBatch: the SDK writes its own boundary and parts) and a binary PATCH (patchRaw: the request call takes a JSON body
// only). The workflow
// state PATCH is sent on the client's `httpClient` (the transport) to an absolute `/api/data/v9.2/` URL, which the request call never writes to and whose
// version it does not build (build/apply-lease-ports.js createLeaseWorkflow, features/process-flows/workflow-drive.js).
//
// A holder made without a request port - a test double, or a narrowed client a composition built - answers its own `dataverse`.
const { scopeOf } = require('../context/request-scope.js');

const REQUEST_PORT = Symbol.for('power-platform-skills.model-apps.dataverse-request-port');

/** The request client of `holder` (an SDK facade or view), its raw client when it has no request port, or undefined. */
function requestClientOf(holder) {
  if (holder === null || (typeof holder !== 'object' && typeof holder !== 'function')) return undefined;
  const port = holder[REQUEST_PORT];
  // One client per facade, as the raw client was one object per facade: a reader keyed on the client's identity (a theme run's
  // proof, app-theme-reads.js) finds what it proved through it again.
  return port === undefined ? holder.dataverse : port.remember(() => clientOver(port, true));
}

/**
 * The request client of `holder` when it holds its OWN request port as a data property (every facade and view the compat factory
 * makes), else undefined. For a reader that takes what it is handed as own data only - a read-only session's facade, a port set
 * read once (read/lookup-metadata.js) - and falls back to the holder's own raw client itself: no getter and no inherited value is
 * read here. A read-only session binds its reader's `get`, `getAbsolute` and `apiUrl` from it: `get` sends a GET whichever way it
 * goes (the request call, or the raw client's `get` for a request that call refuses), `getAbsolute` is the raw client's own.
 */
function ownRequestClientOf(holder) {
  if (holder === null || (typeof holder !== 'object' && typeof holder !== 'function')) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(holder, REQUEST_PORT);
  const port = descriptor && 'value' in descriptor ? descriptor.value : undefined;
  return port === null || typeof port !== 'object' ? undefined : port.remember(() => clientOver(port, true));
}

const ownsOptions = (options) => options !== null && typeof options === 'object'
  && (scopeOf(options) !== null || options.headers === undefined || Object.keys(options).some((key) => key !== 'headers'));

function clientOver(port, withSolution) {
  const solutionUniqueName = withSolution ? port.solutionUniqueName : undefined;
  // `verb` and `args` are the raw client's member and the caller's arguments, for the port to send the request on the raw client
  // if the request call refuses it before sending.
  const send = (verb, args, method, path, body, options) => {
    const headers = options !== null && typeof options === 'object' ? options.headers : undefined;
    const request = { method, path };
    if (body !== undefined) request.body = body;
    if (headers !== undefined) request.headers = headers;
    const view = port.view(withSolution);
    const answer = port.send(ownsOptions(options) ? port.withTransport(view, (transport) => port.carry(transport, options)) : view, request, withSolution, verb, args);
    // The raw client answered a promise of the engine's own realm (its members were async functions here). The request call answers
    // the SDK's promise, which is a promise of another realm when the SDK's core is loaded in its own (a strict host): adopted into
    // one of this realm, as the raw client's `await` did, so a reader that waits only on its own realm's promises (a read-only
    // session, transport/read-only-session.js) still waits on it. A promise of this realm is answered as it is (`Promise.resolve`
    // hands it back unchanged), so a host with one realm sees the same promise, in the same turns.
    return answer !== null && typeof answer === 'object' && typeof answer.then === 'function' ? Promise.resolve(answer) : answer;
  };
  // (Not a template literal: a static reader of request paths (read-policy-inventory.test.js) would take it for a request path.)
  // A path that is not a string is handed on as it is: the request call refuses it before sending, and the raw client sends it.
  const relative = (path) => (typeof path !== 'string' || path.startsWith('/') ? path : '/'.concat(path));
  const { getAbsolute, postBatch, patchRaw } = port.keptCalls(withSolution);
  let plain;
  const client = {
    instanceUrl: port.instanceUrl,
    solutionUniqueName,
    httpClient: port.httpClient,
    readConcurrency: port.readConcurrency,
    apiUrl: port.apiUrl,
    get solutionName() { return solutionUniqueName; },
    get supportsAtomicBatch() { return typeof port.httpClient.postRaw === 'function'; },
    get supportsPut() { return typeof port.httpClient.put === 'function'; },
    get supportsBinaryPatch() { return typeof port.httpClient.patchRaw === 'function'; },
    // As the raw client: any configured name but `undefined` (an empty one included) answers a client whose name is `undefined`.
    withoutSolution: () => (withSolution && port.solutionUniqueName !== undefined ? (plain === undefined ? (plain = clientOver(port, false)) : plain) : client),
    get: (...args) => send('get', args, 'GET', relative(args[0]), undefined, args[1]),
    getAbsolute,
    post: (...args) => send('post', args, 'POST', relative(args[0]), args[1], args[2]),
    patch: (...args) => send('patch', args, 'PATCH', relative(args[0]), args[1], args[2]),
    put: (...args) => send('put', args, 'PUT', relative(args[0]), args[1], args[2]),
    delete: (...args) => send('delete', args, 'DELETE', relative(args[0]), undefined, args[1]),
    postBatch,
    patchRaw,
  };
  return Object.freeze(client);
}

// ---- Reading what a request client answers, as own data -----------------------------------------------------------------------------------------
//
// The one strict reading of an answer `{ status, body }` that a reader of identities shares (read/natural-key.js; the read-back of an uncertain
// metadata create, features/tables/lost-table-read-back.js): everything is read ONCE from its own property descriptor, so a getter is never run,
// an iterator never called and an inherited value never taken for the answer's; a field that cannot be read is never taken for "nothing there".
// Each helper answers a fact or a fault; the caller words the fault. Kept here, beside the client whose answers it reads: both readers load it.
// What an answer holds at `key`: `{ kind: 'data', value }` for an own data property, else ABSENT (no own property), ACCESSOR (a getter: not
// run) or UNINSPECTABLE (the holder throws when asked - a revoked Proxy, a trap that throws).
const ABSENT = Object.freeze({ kind: 'absent' });
const ACCESSOR = Object.freeze({ kind: 'accessor' });
const UNINSPECTABLE = Object.freeze({ kind: 'uninspectable' });
function inspect(holder, key) {
  let own;
  try { own = Reflect.getOwnPropertyDescriptor(holder, key); } catch { return UNINSPECTABLE; }
  if (own === undefined) return ABSENT;
  // The descriptor Reflect returns is a plain object it made (FromPropertyDescriptor), even for a Proxy: `in` reads nothing of the answer.
  return 'value' in own ? { kind: 'data', value: own.value } : ACCESSOR;
}
const isList = (value) => { try { return Array.isArray(value); } catch { return false; } };
// A record an answer can be: an object that is not a list (a function, a string or a number is no envelope and no body).
const isRecord = (value) => value !== null && typeof value === 'object' && !isList(value);
// An own data string at `key`, else undefined.
function ownString(holder, key) {
  const field = isRecord(holder) ? inspect(holder, key) : ABSENT;
  return field.kind === 'data' && typeof field.value === 'string' ? field.value : undefined;
}
// The answer's own integer HTTP status from 100 to 599 (not "200", not a fraction, not a getter), else undefined.
function answerStatus(answer) {
  const status = isRecord(answer) ? inspect(answer, 'status') : ABSENT;
  return status.kind === 'data' && Number.isInteger(status.value) && status.value >= 100 && status.value <= 599 ? status.value : undefined;
}
// The answer's own data record body, else undefined.
function answerBody(answer) {
  const body = isRecord(answer) ? inspect(answer, 'body') : ABSENT;
  return body.kind === 'data' && isRecord(body.value) ? body.value : undefined;
}
// The platform's OData error of a failed answer, `{ "error": { "code": "0x80060888", "message": "..." } }`, as a record of the reader's own
// holding `code` and `message` where each is an own data string, else undefined.
function answerFailure(answer) {
  const body = answerBody(answer);
  const error = body === undefined ? ABSENT : inspect(body, 'error');
  if (error.kind !== 'data' || !isRecord(error.value)) return undefined;
  const answered = {};
  for (const key of ['code', 'message']) {
    const field = ownString(error.value, key);
    if (field !== undefined) answered[key] = field;
  }
  return answered;
}
// A bare GUID, as the platform writes an id: no braces, no padding (the same rule as contract/app-spec-data.js FORM_GUID_RE, stated here so
// this module keeps its one import).
const BARE_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The id a record states at `field`: `{ id }`, or `{ fault }` - 'unreadable', 'missing' (no own data string) or 'malformed' (not a bare GUID).
function idIn(record, field) {
  const id = inspect(record, field);
  if (id === UNINSPECTABLE) return { fault: 'unreadable' };
  if (id.kind !== 'data' || typeof id.value !== 'string') return { fault: 'missing' };
  return BARE_GUID.test(id.value) ? { id: id.value } : { fault: 'malformed' };
}
// One pass over `count` rows as they came: each an object with an id at `idField`, and no id twice (in any case). `{ first }`, the first row
// as judged, or `{ fault, row, earlier? }` with the 1-based row it stopped at - 'unreadable', 'not-row', 'missing', 'malformed', or 'repeated'
// (`earlier` the row that named the id first).
function judgeIds(rows, count, idField) {
  const seen = new Map();
  let first;
  for (let i = 0; i < count; i += 1) {
    const row = inspect(rows, String(i));
    if (row === UNINSPECTABLE) return { fault: 'unreadable', row: i + 1 };
    if (row.kind !== 'data' || row.value === null || typeof row.value !== 'object') return { fault: 'not-row', row: i + 1 };
    const id = idIn(row.value, idField);
    if (id.fault) return { fault: id.fault, row: i + 1 };
    const key = id.id.toLowerCase();
    if (seen.has(key)) return { fault: 'repeated', row: i + 1, earlier: seen.get(key) + 1, id: key };
    seen.set(key, i);
    if (i === 0) first = row.value;
  }
  return { first };
}

// ---- Allow-lists: what an identity is stated as ----------------------------------------------------------------------------------------------------
//
// Each reader below states the complete form it accepts and answers "not stated" for everything else; nothing is rejected by listing what is wrong.
const NIL_GUID = '00000000-0000-0000-0000-000000000000';
// The MetadataId a record states as its own: a bare GUID, and not the nil one; else null.
const idOf = (record) => { const id = idIn(record, 'MetadataId'); return id.id && id.id !== NIL_GUID ? id.id : null; };
const plain = (value) => typeof value === 'string' && value !== '' && value.trim() === value;
const ownValue = (holder, key) => { const field = isRecord(holder) ? inspect(holder, key) : ABSENT; return field.kind === 'data' ? field.value : undefined; };
// A usable name - a logical, schema or entity set name, an intersect table's or link column's name - is a letter or '_', then letters, digits or
// '_', 128 characters at most - the form those names take on the platform - so a name with a space, a dash, padding or a path is no name.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/entity-metadata
const USABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
// The name `holder` states at `key`: undefined when it has no OWN property there (an inherited one is not its own), the name when that property
// is own data and a usable name, else null (a getter, which is never run; text that is no name; anything not text).
function nameIn(holder, key) {
  const field = isRecord(holder) ? inspect(holder, key) : ABSENT;
  if (field === ABSENT) return undefined;
  return field.kind === 'data' && typeof field.value === 'string' && USABLE_NAME.test(field.value) ? field.value : null;
}
// A list of rows, each named by the first of `keys` it states (nameIn): `[{ name, row }]` with the name in lower case, or null unless the list is
// own data to its last index, every row an own record that states at least one usable name, the names it states agree (in any case), and no name
// is stated by two rows. A hole, a row behind a getter or on the prototype, or a row with no name, is not a row.
function nameRows(list, keys) {
  const count = isList(list) ? inspect(list, 'length') : ABSENT;
  if (count.kind !== 'data' || !Number.isInteger(count.value)) return null;
  const rows = [];
  const seen = new Set();
  for (let i = 0; i < count.value; i += 1) {
    const row = inspect(list, String(i));
    const names = row.kind === 'data' && isRecord(row.value) ? keys.map((key) => nameIn(row.value, key)).filter((n) => n !== undefined) : [null];
    const name = names.length && !names.includes(null) ? names[0].toLowerCase() : null;
    if (!name || names.some((n) => n.toLowerCase() !== name) || seen.has(name)) return null;
    seen.add(name);
    rows.push({ name, row: row.value });
  }
  return rows;
}
// The platform's OData error `{ "error": { "code": "0x80040203", "message": "Invalid argument." } }` as own data: a non-blank message, and a
// code absent or plain text. Answers `{ code, message }` (the code in lower case, or null), else null.
function errorRecord(body) {
  const error = ownValue(body, 'error');
  const message = ownString(error, 'message');
  const code = isRecord(error) ? inspect(error, 'code') : ABSENT;
  if (!message || !message.trim() || !(code === ABSENT || (code.kind === 'data' && plain(code.value)))) return null;
  return { code: code === ABSENT ? null : code.value.toLowerCase(), message };
}
const jsonOf = (text) => { try { return JSON.parse(text); } catch { return null; } };
// A change set's answer, read ONCE by a grammar of a COMPLETE, consistently framed answer - the one reading of it (WriteEvidence's issuer below
// calls it, and nothing else does). The outer headers `{ 'content-type': 'multipart/mixed; boundary=batchresponse_1' }` and the body (\r\n shown):
//   --batchresponse_1\r\nContent-Type: multipart/mixed; boundary=changesetresponse_1\r\n\r\n--changesetresponse_1\r\nContent-Type: application/http\r\n
//   Content-Transfer-Encoding: binary\r\nContent-ID: 1\r\n\r\nHTTP/1.1 400 Bad Request\r\nContent-Type: application/json\r\n\r\n{"error":{...}}\r\n
//   --changesetresponse_1--\r\n--batchresponse_1--\r\n
// The body: that boundary's opening delimiter, ONE part whose headers, unfolded (RFC 5322 section 2.2.3), state ONE Content-Type, `multipart/mixed`
// with ONE boundary (RFC 9110 section 8.3.1; token or quoted); one part or more, each stating ONE Content-Type, `application/http`, and ONE
// Content-ID, a whole number from 1 (no id twice), then a blank line, one `HTTP/1.1 <3 digits>` status line, its headers, a blank line and a body;
// the change set's closing delimiter, then the batch's. Every MIME part (RFC 2046 section 5.1) states no Content-Length, no transfer or content
// coding and at most one Content-Transfer-Encoding, `binary`, `7bit` or `8bit` (RFC 2045 section 6.1); every operation no transfer or content
// coding and at most one Content-Length, the UTF-8 bytes of its body. Any other line that opens like a delimiter, a second status line, or a header
// line that is no header, is not accepted. Answers `{ framed, parts }` (`parts` a list of `{ id, status, error }`, errorRecord of each body), else
// null. `framed` only when the outer framing holds (framingOf), names the boundary of the body's first delimiter, the body opens with it and ends
// with the batch's closing delimiter and at most one line break, and no delimiter is padded. Only a framed reading proves anything (WriteEvidence's
// `parts`); an unframed one may only keep a success's quiet wording (`succeeded`), after its read.
const HEADER_LINE = /^[!-9;-~]+:/;
function headersOf(lines) {
  const heads = [];
  for (const line of lines) {
    if (/^[ \t]/.test(line) && heads.length) heads[heads.length - 1] += ` ${line.trim()}`;
    else if (HEADER_LINE.test(line)) heads.push(line);
    else return null;
  }
  return heads;
}
const headerValues = (heads, name) => heads.filter((h) => h.slice(0, h.indexOf(':')).toLowerCase() === name).map((h) => h.slice(h.indexOf(':') + 1).trim());
const TOKEN = "[!#$%&'*+.^_`|~0-9A-Za-z-]+";
const MEDIA = new RegExp(`^(${TOKEN}/${TOKEN})((?:[ \\t]*;[ \\t]*${TOKEN}=(?:${TOKEN}|"(?:[^"\\\\\\r\\n]|\\\\.)*"))*)[ \\t]*$`);
const PARAM = new RegExp(`;[ \\t]*(${TOKEN})=(${TOKEN}|"(?:[^"\\\\\\r\\n]|\\\\.)*")`, 'g');
// The boundary of ONE media type value of `type` that names exactly one (bcharsnospace, RFC 2046 section 5.1.1), else null.
function boundaryIn(values, type) {
  const media = values.length === 1 ? MEDIA.exec(values[0]) : null;
  if (!media || media[1].toLowerCase() !== type) return null;
  const said = [...media[2].matchAll(PARAM)].filter((p) => p[1].toLowerCase() === 'boundary').map((p) => p[2].replace(/^"(.*)"$/, '$1').replace(/\\(.)/g, '$1'));
  return said.length === 1 && /^[0-9A-Za-z'()+_,./:=?-]{1,70}$/.test(said[0]) ? said[0] : null;
}
const identityOnly = (values) => values.every((v) => v.split(',').every((t) => t.trim().toLowerCase() === 'identity'));
const plainPart = (heads) => !headerValues(heads, 'content-length').length && !headerValues(heads, 'transfer-encoding').length && identityOnly(headerValues(heads, 'content-encoding'))
  && headerValues(heads, 'content-transfer-encoding').length <= 1 && headerValues(heads, 'content-transfer-encoding').every((v) => /^(binary|7bit|8bit)$/i.test(v));
// The values of the four outer framing fields read, by lower-cased name, each an own data string or a list of them (no getter run); null for any
// other, and for headers that name a field that is no token (RFC 9110 section 5.1).
function outerFields(headers) {
  const out = Object.fromEntries(['content-type', 'content-encoding', 'transfer-encoding', 'content-length'].map((name) => [name, []]));
  try {
    for (const key of Reflect.ownKeys(headers)) {
      if (typeof key === 'string' && !new RegExp(`^${TOKEN}$`).test(key)) return null;
      const name = typeof key === 'string' ? key.toLowerCase() : null;
      if (name === null || !Object.hasOwn(out, name)) continue;
      const d = Reflect.getOwnPropertyDescriptor(headers, key);
      const size = d && 'value' in d && Array.isArray(d.value) ? Reflect.getOwnPropertyDescriptor(d.value, 'length').value : null;
      const list = size === null ? [d] : Array.from({ length: size }, (_, i) => Reflect.getOwnPropertyDescriptor(d.value, i));
      if (!list.every((x) => x && 'value' in x && typeof x.value === 'string')) return null;
      out[name].push(...list.map((x) => x.value));
    }
  } catch { return null; }
  return out;
}
const utf8Bytes = (text) => { let n = 0; for (const ch of text) { const c = ch.codePointAt(0); n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4; } return n; };
function counted(heads, body) {
  const lengths = headerValues(heads, 'content-length');
  if (headerValues(heads, 'transfer-encoding').length || !identityOnly(headerValues(heads, 'content-encoding')) || lengths.length > 1) return false;
  if (!lengths.length) return true;
  if (!/^\d{1,9}$/.test(lengths[0])) return false;
  let [n, i] = [0, 0];
  for (const ch of body) { if (n >= Number(lengths[0])) break; n += utf8Bytes(ch); i += ch.length; }
  return n === Number(lengths[0]) && /^[\r\n]*$/.test(body.slice(i));
}
// The outer framing of an answer, held to its own bytes: null unless its headers are readable (outerFields), name at most one Content-Type, one
// Content-Encoding at most, `identity`, at most one Transfer-Encoding, `chunked` once (undone by the HTTP layer), and at most one Content-Length,
// digits only, with no Transfer-Encoding beside it, equal to the bytes of the body (`length` when the transport counted them, else the UTF-8 bytes
// of `text`); else `{ type, values }` - the media type, lower-cased (null when none is declared), and the Content-Type values.
function framingOf(headers, text, length) {
  const f = headers !== null && typeof headers === 'object' ? outerFields(headers) : null;
  const once = (values, token) => values.length === 0 || (values.length === 1 && values[0].trim().toLowerCase() === token);
  if (!f || f['content-type'].length > 1 || !once(f['transfer-encoding'], 'chunked') || !once(f['content-encoding'], 'identity')) return null;
  const size = Number.isInteger(length) ? length : typeof text === 'string' ? utf8Bytes(text) : -1;
  const cl = f['content-length'];
  if (cl.length > 1 || (cl.length === 1 && (f['transfer-encoding'].length || !/^\d{1,15}$/.test(cl[0]) || Number(cl[0]) !== size))) return null;
  const media = f['content-type'].length ? MEDIA.exec(f['content-type'][0]) : [null, null];
  return media ? { type: media[1] && media[1].toLowerCase(), values: f['content-type'] } : null;
}
function changeSetOf(text, frame) {
  const named = frame && frame.type === 'multipart/mixed' ? boundaryIn(frame.values, 'multipart/mixed') : null;
  if (typeof text !== 'string') return null;
  const raw = text.split(/(?<=\n)/);
  const lines = raw.map((line) => line.replace(/\r?\n$/, '').replace(/\r$/, ''));
  let at = 0;
  const blank = () => { while (at < lines.length && lines[at].trim() === '') at += 1; };
  const until = (stop) => { const from = at; while (at < lines.length && !stop(lines[at])) at += 1; return at < lines.length ? lines.slice(from, at) : null; };
  blank();
  const outer = /^--([0-9A-Za-z'()+_,./:=?-]{1,70})$/.exec((lines[at] || '').trimEnd());
  if (!outer || outer[1].endsWith('--')) return null;
  const close = `\r\n--${outer[1]}--`;
  const framed = outer[1] === named && text.startsWith(`--${named}\r\n`) && (text.endsWith(close) || text.endsWith(`${close}\r\n`));
  at += 1;
  const top = headersOf(until((line) => line.trim() === '') || [null]);
  const inner = top && plainPart(top) ? boundaryIn(headerValues(top, 'content-type'), 'multipart/mixed') : null;
  if (!inner || inner === outer[1]) return null;
  const [B, C] = [`--${outer[1]}`, `--${inner}`];
  const delimiter = (line) => line.startsWith(B) || line.startsWith(C);
  blank();
  if ((lines[at] || '').trimEnd() !== C) return null;
  const parts = [];
  const ids = new Set();
  for (;;) {
    const from = (at += 1);
    const body = until(delimiter);
    if (!body) return null;
    const close = lines[at].trimEnd();
    if (close !== C && close !== `${C}--`) return null;
    const end = body.findIndex((line) => line.trim() === '');
    const heads = end < 0 ? null : headersOf(body.slice(0, end));
    const [type, id] = heads ? [headerValues(heads, 'content-type'), headerValues(heads, 'content-id')] : [[], []];
    const media = type.length === 1 ? MEDIA.exec(type[0]) : null;
    if (!media || media[1].toLowerCase() !== 'application/http' || !plainPart(heads) || id.length !== 1 || !/^[1-9]\d{0,5}$/.test(id[0]) || ids.has(Number(id[0]))) return null;
    ids.add(Number(id[0]));
    const status = /^HTTP\/1\.1 (\d{3})(?: [^\r\n]*)?$/.exec(body[end + 1] || '');
    const rest = body.slice(end + 2);
    const gap = rest.findIndex((line) => line.trim() === '');
    const own = headersOf(gap < 0 ? rest : rest.slice(0, gap));
    const bytes = gap < 0 ? '' : raw.slice(from + end + 3 + gap, at).join('').replace(/\r?\n$/, '');
    if (!status || !own || (gap < 0 ? [] : rest.slice(gap + 1)).some((line) => /^HTTP\/\d/.test(line)) || !counted(own, bytes)) return null;
    parts.push({ id: Number(id[0]), status: Number(status[1]), error: gap < 0 ? null : errorRecord(jsonOf(rest.slice(gap + 1).join('\n').trim())) });
    if (close !== C) break;
  }
  at += 1;
  blank();
  if ((lines[at] || '').trimEnd() !== `${B}--`) return null;
  at += 1;
  blank();
  return at === lines.length && parts.length ? { framed: framed && lines.every((line) => !delimiter(line) || line === line.trimEnd()), parts } : null;
}
// The HTTP client's account of the sends of the request an answer came from (http-client.js HTTP_SEND_HISTORY, `{ sends, earlierAmbiguous }`
// on the answer, or on a failure's body; accountOf reads one as the client told it to a receipt): 'clean' (sends a whole number from 1, no
// earlier send of it left in doubt), 'doubt', 'absent' (no account at all), or 'malformed' (anything else, a getter's included - never run).
const SEND_HISTORY = Symbol.for('power-platform-skills.http-send-history');
function accountOf(value) {
  const [sends, doubt] = [ownValue(value, 'sends'), ownValue(value, 'earlierAmbiguous')];
  if (!Number.isInteger(sends) || sends < 1 || typeof doubt !== 'boolean') return 'malformed';
  return doubt ? 'doubt' : 'clean';
}
function historyOf(holder) {
  const field = holder !== null && typeof holder === 'object' ? inspect(holder, SEND_HISTORY) : ABSENT;
  return field === ABSENT ? 'absent' : accountOf(field.kind === 'data' ? field.value : undefined);
}
// An answer's identity fields, each inspected ONCE into a frozen copy of its own (no prototype): an own data value as it is, an absent one left
// out, and a getter (never run) or a field that cannot be inspected as UNREAD, a private symbol no reader takes for a name, an id, a text or a
// record. Every later reading - nameIn, idOf, ownValue - reads the copy, so the answer is asked for each field one time and nothing a later
// read sees can differ from the first.
const UNREAD = Symbol('unread');
function snapshotOwn(holder, fields) {
  const copy = Object.create(null);
  for (const key of isRecord(holder) ? fields : []) {
    const field = inspect(holder, key);
    if (field !== ABSENT) copy[key] = field.kind === 'data' ? field.value : UNREAD;
  }
  return Object.freeze(copy);
}
// A failure and the errors under it, each link a copy of its own data taken once (snapshotOwn) - `{ code, message, statusCode, url, cause }` -
// with the error itself as `err`, so no getter is run and no inherited field is read as the error's. It follows each own `cause` that is a
// record, as write-outcome.js causeChain does, and stops at an SDK ConnectionError with a status (its `cause` is its answer's body): at most
// 8 links, none twice.
function failureChain(err) {
  const chain = [];
  for (let e = err; isRecord(e) && chain.length < 8 && !chain.some((link) => link.err === e);) {
    const link = { ...snapshotOwn(e, ['code', 'message', 'statusCode', 'url', 'cause']), err: e };
    chain.push(link);
    e = link.code === 'CONNECTION_ERROR' && Number.isInteger(link.statusCode) && link.statusCode > 0 ? null : link.cause;
  }
  return chain;
}
// A failure said in a settlement's own diagnostic, by a closed set of forms - none of its words, its request's address, or its answer's body:
// `HTTP <status>` (the status of the SDK's or the HTTP client's ConnectionError in its chain, own data `cause` links), with ` (0x<8 hex>)` when that
// error's answer states the platform's code (errorRecord); else the first code in the chain that is a code (`ABORT_ERR`); else `no HTTP status`.
// The failure itself stays the stop's cause, so a caller that needs it has it whole.
function summaryOf(err) {
  const chain = failureChain(err);
  const sent = chain.find((l) => l.code === 'CONNECTION_ERROR' && answerStatus({ status: l.statusCode }) !== undefined);
  if (sent) {
    const said = errorRecord(typeof sent.cause === 'string' ? jsonOf(sent.cause) : sent.cause);
    return `HTTP ${sent.statusCode}${said && /^0x[0-9a-f]{8}$/.test(said.code || '') ? ` (${said.code})` : ''}`;
  }
  const code = chain.map((l) => l.code).find((c) => typeof c === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(c) && c !== 'CONNECTION_ERROR');
  return code || 'no HTTP status';
}
// A table's columns for the writer (lost-table-read-back.js readColumnInventory and discoveryRows): each row of nameRows projected ONCE into a
// fresh `{ logicalName, <level key>? }`, its level read from its own `RequiredLevel` / `requiredLevel` - text, or a record whose own `Value`
// or `value` (or both, when they agree) is text - and one of the platform's levels, kept in the spelling the row used (the key, and text or a
// fresh one-field record) so a reader of levels sees what it saw before. A level absent or own `undefined` is none. A level on the
// prototype, behind a getter (never run), of another shape, not one of the levels, or stated two ways that disagree, makes the list unusable:
// null, as for an unusable name.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/attributerequiredlevel
const REQUIRED_LEVELS = new Set(['None', 'SystemRequired', 'ApplicationRequired', 'Recommended']);
function inherits(holder, key) {
  try { return Reflect.has(holder, key); } catch { return true; }
}
function stated(holder, keys, read, once, spelt) {
  const said = [];
  for (const key of keys) {
    const field = inspect(holder, key);
    if (field === ABSENT ? inherits(holder, key) : field.kind !== 'data') return null;
    if (field === ABSENT || field.value === undefined) continue;
    const value = read(field.value);
    if (value === null || (said.length && (once || flatLevel(value) !== flatLevel(said[0])))) return null;
    if (spelt && !said.length) spelt.key = key;
    said.push(value);
  }
  return said.length ? said[0] : undefined;
}
// Two spellings of one level agree when they state the same text: a fresh record is compared by the one field it holds.
const flatLevel = (v) => (isRecord(v) ? Object.values(v)[0] : v);
const levelOf = (v) => (typeof v === 'string' && REQUIRED_LEVELS.has(v) ? v : null);
function levelText(value) {
  if (!isRecord(value)) return levelOf(value);
  const spelt = {};
  const level = stated(value, ['Value', 'value'], levelOf, false, spelt) || null;
  return level && Object.freeze({ [spelt.key]: level });
}
function inventoryRows(list, keys) {
  const named = nameRows(list, keys);
  const rows = [];
  // Each distinct level record is inspected once, however many spellings or rows name it: a second spelling of one record agrees with the first.
  const seen = new Map();
  const once = (value) => { if (!isRecord(value)) return levelText(value); if (!seen.has(value)) seen.set(value, levelText(value)); return seen.get(value); };
  for (const { name, row } of named || []) {
    const spelt = {};
    const level = stated(row, ['RequiredLevel', 'requiredLevel'], once, false, spelt);
    if (level === null) return null;
    rows.push(level === undefined ? { logicalName: name } : { logicalName: name, [spelt.key]: level });
  }
  return named && rows;
}
// The writer's one reading of a table's column list (lost-table-read-back.js readColumnInventory and discoveryRows, entity-provision.js
// readAttributeRequiredLevels), every input of a create or a level update taken from it: the answer's status and body read ONCE as own data
// (snapshotOwn) - a getter is never run - into `{ status, failure, isObject, rows }`: `status` the own integer status or undefined, `failure` the
// platform's error of an answer that is not a success (answerFailure), `isObject` whether the body is a record, and `rows` inventoryRows of its own
// `value` for a success, else null.
function inventoryAnswer(res, keys) {
  const copy = snapshotOwn(res, ['status', 'body', 'headers']);
  const status = answerStatus(copy);
  const ok = status >= 200 && status < 300;
  const isObject = isRecord(copy.body);
  return Object.freeze({ status, failure: ok ? undefined : answerFailure(copy), isObject, rows: ok && isObject ? inventoryRows(ownValue(copy.body, 'value'), keys) : null });
}
// A failed read said by its error's own code only - its words can hold a local path, a token or a raw body.
function readFailed(e) {
  const said = inspect(e, 'code'); // own data only: a code behind a getter is not asked for
  return `the read failed${said.kind === 'data' && typeof said.value === 'string' && /^[A-Z][A-Z0-9_]+$/.test(said.value) ? ` (${said.value})` : ''}`;
}

// One keyed GET for a read-back (features/tables/lost-table-read-back.js): `{ state: 'found', get, body }`, 'absent' (a 404), 'unproved' or
// 'failed', each with `get` (the path, no query) and, but for found and absent, `why`. The request client answers `{ status, body }` for any
// status and throws only when the transport failed. A thrown read is said by its error code only, a refused one by its status and the
// platform's code: their words can hold a local path, a token or a raw body.
async function keyedRead(raw, url) {
  const get = url.split('?')[0];
  if (!raw) return { state: 'failed', get, why: 'no request client to read with' };
  let res;
  try { res = await raw.get(url); } catch (e) {
    return { state: 'failed', get, why: readFailed(e), error: e };
  }
  const status = answerStatus(res);
  if (status === undefined) return { state: 'unproved', get, why: 'the answer states no status' };
  if (status === 404) return { state: 'absent', get };
  if (status < 200 || status >= 300) {
    const failure = answerFailure(res);
    return { state: 'failed', get, why: `HTTP ${status}${failure && /^0x[0-9a-f]{8}$/i.test(failure.code || '') ? ` (${failure.code})` : ''}` };
  }
  const body = answerBody(res);
  return body === undefined ? { state: 'unproved', get, why: 'the answer is not an object' } : { state: 'found', get, body };
}

// ---- A change set's own dispatch, recorded ---------------------------------------------------------------------------------------------------------
// The SDK keeps only the text of a failed request's body, and a value it throws can be any caller's, so what a change set's failure proves is read
// from what its OWN dispatch recorded, and from nothing else. openRecorder is opened by the caller before the call and handed to it twice: `hand`
// wraps the options list (answered unchanged; it records that they were handed over), and `tap` - a frozen holder of a registered symbol - goes as
// a third argument the session's createColumns takes off before the SDK sees the call (transport/sdk-session.js hearing). The session binds it
// ONCE (`bound`), with its write permission, and makes that one call through a transport of its own, which reserves a slot for each write when
// it is dispatched and completes it, once, with its own response or rejection and what the plugin's HTTP client told that dispatch's receipt
// (toldOf) - nothing is matched by what it sends. `seal`, once, after the call settled, issues the call's WriteEvidence `{ handed, bound, refused,
// granted, writes }`, each write `{ exact, thrown, ... }` (`exact` for a `$batch` `postRaw`), or `{ pending: true }`: own data copied when it completed.
// `refused`: a call never bound whose value thrown at `seal(thrown)` bears the caller's `unsent` mark - a lease that refused it before the transport.
// `granted`: the write permission the session bound with, or the refusing lease marked, is a stock apply composition's (write-outcome.js).
// Deeply frozen, holding no response, body or thrown value; the private field brands it (WriteEvidence.is), and only the recorder issues it.
const WRITE_TAP = Symbol.for('power-platform-skills.model-apps.write-recorder');
const ISSUE = Symbol('issue');
const deepFreeze = (value) => (value !== null && typeof value === 'object' ? (Reflect.ownKeys(value).forEach((key) => deepFreeze(value[key])), Object.freeze(value)) : value);
class WriteEvidence {
  #issued = true;
  constructor(issue, fields) {
    if (issue !== ISSUE) throw new TypeError('write evidence is issued by its recorder only');
    Object.assign(this, fields);
    deepFreeze(this);
  }
  static is(value) { return value !== null && typeof value === 'object' && #issued in value; }
}
// What the plugin's HTTP client told this dispatch's receipt (send-hooks.js told; sdk-session.js ownTransport): null for nothing told (a session
// without a write permission hands no receipt); for ONE answer that is the value the call answered, the client's account and the port's answer
// it was made of - its headers as received, before any merge (answer-evidence.js RAW_ANSWER, required when a receipt was told: by then the
// client that told it has loaded it), and its bytes; anything else `{ history: 'doubt' }`.
const heardOf = (heard) => (isRecord(heard) && Number.isInteger(heard.count) ? heard : { count: 0, last: null });
function toldOf(res, heard) {
  if (!heard.count) return null;
  const said = heard.count === 1 ? snapshotOwn(heard.last, ['kind', 'answer', 'res', 'history']) : null;
  if (!said || said.kind !== 'answer' || said.answer !== res || !isRecord(said.res)) return { history: 'doubt' };
  const { RAW_ANSWER } = require('./answer-evidence.js');
  const port = snapshotOwn(said.res, ['headers', 'body', RAW_ANSWER]);
  const raw = isRecord(port[RAW_ANSWER]) ? snapshotOwn(port[RAW_ANSWER], ['headers', 'bytes']) : null;
  const length = raw && raw.bytes instanceof Uint8Array ? raw.bytes.byteLength : raw ? -1 : undefined;
  return { history: accountOf(said.history), headers: raw ? raw.headers : port.headers, text: port.body, length };
}
function answered(res, exact, heard) {
  const copy = snapshotOwn(res, ['status', 'body', 'headers']);
  const told = exact ? toldOf(res, heard) : null;
  const [headers, body] = told ? [told.headers, told.text] : [copy.headers, copy.body];
  const frame = framingOf(headers, body, told ? told.length : undefined);
  const multipart = (typeof body === 'string' && /^\s*--/.test(body)) || (!!frame && frame.type === 'multipart/mixed');
  const status = answerStatus(copy);
  const read = exact && multipart ? changeSetOf(body, frame) : null;
  return {
    exact, thrown: false, status: status === undefined ? null : status, history: told ? told.history : 'absent', multipart,
    parts: read && read.framed ? read.parts : null, succeeded: !!read && read.parts.every((p) => p.status >= 200 && p.status < 300),
    error: multipart || !frame || (frame.type !== null && frame.type !== 'application/json') ? null : errorRecord(typeof body === 'string' ? jsonOf(body) : body),
  };
}
// A rejection: `ended` and a code as the caller's `rejection` reads them (the veto and the words), and `unsent` or `unauthorized` ONLY from what
// the plugin's HTTP client told this dispatch's receipt, alone, with a clean account - a send proved never dispatched, or a 401 refused before
// it ran whose fresh credential could not be had. The value thrown, and any mark on it, is not read for either.
function rejected(e, exact, rejection, heard) {
  let said;
  try { said = snapshotOwn(rejection(e), ['ended', 'code']); } catch { said = {}; }
  const told = heard.count === 1 ? snapshotOwn(heard.last, ['kind', 'history']) : {};
  const clean = accountOf(told.history) === 'clean';
  return { exact, thrown: true, unsent: clean && told.kind === 'unsent', unauthorized: clean && told.kind === 'unauthorized', ended: said.ended === true, code: typeof said.code === 'string' ? said.code : null };
}
function openRecorder({ rejection, unsent = () => false }) {
  let [handed, bound, sealed, held] = [false, false, null, null];
  const writes = [];
  const dispatch = (exact) => {
    const at = writes.push(null) - 1;
    let open = true;
    return (kind, value, heard) => {
      if (!open || sealed) return;
      open = false;
      const told = heardOf(heard);
      writes[at] = kind === 'res' ? answered(value, exact === true, told) : rejected(value, exact === true, rejection, told);
    };
  };
  const bind = (authority) => (bound || sealed ? null : ((bound = true), (held = authority), dispatch));
  // The caller's `unsent` answers true or `{ authority }` (answer-evidence.js takeRefusedUnsent) for a refusal; asked of a call never bound only.
  const evidence = (refusal) => ({ handed, bound, refused: refusal === true || isRecord(refusal), granted: require('./write-outcome.js').writeAuthorized(bound ? held : isRecord(refusal) ? refusal.authority : null) });
  return Object.freeze({
    hand: (options) => { handed = true; return options; },
    tap: Object.freeze({ [WRITE_TAP]: bind }),
    seal: (thrown) => sealed || (sealed = new WriteEvidence(ISSUE, { ...evidence(handed && !bound && unsent(thrown)), writes: writes.map((w) => w || { pending: true }) })),
  });
}

module.exports = {
  requestClientOf, ownRequestClientOf,
  ABSENT, ACCESSOR, UNINSPECTABLE, inspect, isList, isRecord, ownString, answerStatus, answerBody, answerFailure, BARE_GUID, idIn, judgeIds,
  idOf, plain, ownValue, USABLE_NAME, nameIn, nameRows, errorRecord, jsonOf, changeSetOf, historyOf, snapshotOwn, failureChain, summaryOf, inventoryAnswer,
  keyedRead, readFailed, WRITE_TAP, WriteEvidence, openRecorder,
};
