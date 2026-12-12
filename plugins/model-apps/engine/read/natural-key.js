'use strict';
// THE READERS BY NATURAL KEY: one reader for each thing the engine finds by the name a maker gives it - a table, a column, a relationship,
// a record (an app, a sitemap, a solution) by its unique name - and the paged readers of the rows a name or an id answers to: views,
// roles and dashboards by name, the apps that use a role, an app's roles and the dependents that block a delete. Each reader sends ONE
// read (a paged one follows every page) and judges the WHOLE answer before it hands it back:
//   - a row that is not there as an object, or carries no id, is refused (READ_ID_MISSING);
//   - an id that is not a bare GUID is refused, padded and braced spellings included (READ_ID_MALFORMED);
//   - the same id answered twice, in any case, on one page or on two, is refused (READ_ID_REPEATED): a caller proves things from the
//     rows, and a row read twice is neither two rows nor one it can trust;
//   - a top-one read that answered more than one row (READ_ANSWER_OVERSIZED), and an answer that says rows were left behind
//     (READ_ANSWER_INCOMPLETE) - an empty top-one answer that says so is NOT proof that nothing answers to the key;
//   - an answer that is not a list, a metadata answer that is not an object, an answer with no own integer HTTP status from 100 to
//     599, a page with no own list or a continuation that is present but is no link, and a field that cannot be read
//     (READ_ANSWER_MALFORMED).
// A caller's name, projection, id or number that the request cannot carry as given is refused before anything is sent
// (READ_REQUEST_INVALID), and a port that is not there before anything is called (PORT_MISSING, support/required-ports.js).
//
// How the answer is read. A port supplies capabilities and an answer supplies data. The SDK's queryRecords is taken only as an own
// callable of its records family; a request client's methods may be inherited or supplied by a getter, and each is looked up once per
// read, only when the read needs it, and called on the client it was found on - a lookup or a call that fails fails the read as that
// very error. Everything an answer holds - its envelope, HTTP status, body, page list, length, rows, continuation, each row's id and
// the SDK's `hasMore` report - is read as OWN DATA (Reflect.getOwnPropertyDescriptor), once, when it is needed: a getter is never run
// and an iterator is never called, so an answer cannot report one thing to the judgement and another to the caller, and a field that
// cannot be read is never taken for "nothing there". The answer is judged as the port returned it - never a copy with the repeats
// taken out - in one indexed pass, and the reader hands back the same array (or row, or body) it judged: not copied, not frozen,
// nothing added. The request is made before the reader first awaits, so a call made at the same moment on another port is its own
// request: there is no cache and no shared work in flight.
//
// The codes are this module's own. A refusal here is `refusal(message)` (support/refusal.js: not transient, no `code`), and its code is
// a private class field only this module reads, by `naturalKeyCodeOf` - no property is written on the error. So the codes reach no
// listed failure code, no hosted envelope (its cause included) and no generated failure-code list, and a port's error that carries a
// look-alike `code` is not taken for one of them: it propagates as the same object. Errors of a port or of the transport are never
// caught here.
//
// No command reaches these readers yet; a caller that adopts one states what it newly refuses.

const { memberAt } = require('../support/sdk-families.js');
const { parseUrl } = require('../support/url-parse.js');
const { portMissing, callable } = require('../support/required-ports.js');
const { refusal } = require('../support/refusal.js');
const { odataLit, canonicalODataString } = require('../contract/odata.js');
const { FORM_GUID_RE } = require('../contract/app-spec-data.js');
const { TABLE_NAME } = require('../contract/table-types.js');
const { diagnosticText } = require('../contract/token-shapes.js');
const { serviceFailure, withCause } = require('../transport/retry-policy.js');
const { collectionRows } = require('../managed/app-components.js');

const READ_ID_MISSING = 'READ_ID_MISSING';
const READ_ID_MALFORMED = 'READ_ID_MALFORMED';
const READ_ID_REPEATED = 'READ_ID_REPEATED';
const READ_ANSWER_MALFORMED = 'READ_ANSWER_MALFORMED';
const READ_ANSWER_OVERSIZED = 'READ_ANSWER_OVERSIZED';
const READ_ANSWER_INCOMPLETE = 'READ_ANSWER_INCOMPLETE';
const READ_REQUEST_INVALID = 'READ_REQUEST_INVALID';
const NATURAL_KEY_CODES = Object.freeze([
  READ_ID_MISSING, READ_ID_MALFORMED, READ_ID_REPEATED, READ_ANSWER_MALFORMED, READ_ANSWER_OVERSIZED, READ_ANSWER_INCOMPLETE, READ_REQUEST_INVALID,
]);

// The discriminator of this module's refusals: a PRIVATE class field (#code) stamped on the error `refusal` made. A private field is
// not a property - Reflect.ownKeys, JSON and a host that walks the error (its cause included) do not see it - so the error
// keeps refusal's exact shape (Error.prototype; own keys message, stack, transient) and carries none of these codes, and an error a
// port throws cannot forge one: only a class declared here can write or read #code. It lives on the error, not in a table at module
// top level (architecture rule module-state: no collection filled later, shared by every caller of one engine).
// The stamp is the base-class "return override": a base constructor that returns an object makes `this` of the derived constructor
// that object, so the derived class's field is added to the existing error rather than to a new one.
// See https://tc39.es/ecma262/#sec-ecmascript-function-objects-construct-argumentslist-newtarget (a base constructor's returned object
// is the result) and https://tc39.es/ecma262/#sec-privatefieldadd (a field is added to that object); `#code in value` is the brand
// check (https://tc39.es/ecma262/#sec-relational-operators), which throws for a value that is not an object - hence the guard.
class Returns { constructor(value) { return value; } }
class ReadCode extends Returns {
  #code;
  constructor(error, code) {
    super(error);
    this.#code = code;
  }
  static of(value) {
    return value !== null && (typeof value === 'object' || typeof value === 'function') && #code in value ? value.#code : undefined;
  }
}

function readRefusal(code, message) {
  const error = refusal(message);
  new ReadCode(error, code); // stamps #code on `error` (see above); the object it returns IS `error`
  return error;
}

/** The code of a refusal this module made, else undefined (any other error, whatever it carries). */
function naturalKeyCodeOf(error) {
  return ReadCode.of(error);
}

// --- What the caller asks for, checked before anything is sent ---

// A Web API property name as the request carries it bare: a field in $select or $filter, a relationship's schema name.
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const invalid = (what) => readRefusal(READ_REQUEST_INVALID, `the read was not sent: ${what}`);

function tableName(value, label) {
  if (typeof value !== 'string' || !TABLE_NAME.test(value)) throw invalid(`${label} is not a table's logical name`);
  return value;
}
function fieldName(value, label) {
  if (typeof value !== 'string' || !FIELD_NAME.test(value)) throw invalid(`${label} is not a field name`);
  return value;
}
function bareGuid(value, label) {
  if (typeof value !== 'string' || !FORM_GUID_RE.test(value)) throw invalid(`${label} is not a bare GUID`);
  return value;
}
// A number the request carries bare, as an Edm.Int32 (componenttype, querytype): 0 to 2147483647. A larger whole number is no value
// of the parameter, and the service's answer to it is no answer about the thing asked for.
const INT32_MAX = 2147483647;
function wholeNumber(value, label) {
  if (!Number.isInteger(value) || value < 0 || value > INT32_MAX) throw invalid(`${label} is not a whole number an Edm.Int32 holds`);
  return value;
}
// The key as it is sent and compared: its canonical form (contract/odata.js canonicalODataString), with its quotes doubled inside the
// OData literal. The literal is NOT percent-encoded here: queryRecords encodes the whole filter itself, once, so `A & B` must reach it
// as `name eq 'A & B'` - an encoded literal (odataFilterLiteral) would be encoded again and match a name nobody gave.
function keyLiteral(value, label) {
  const canonical = typeof value === 'string' ? canonicalODataString(value) : '';
  if (!canonical) throw invalid(`${label} is not a name`);
  return `'${odataLit(canonical)}'`;
}
// The projection: field names, none twice, the id among them. Read once, by index, into a list of this module's own, which is what is
// sent - a caller's list that changes after the call cannot change the request.
function projection(select, idField) {
  if (select === undefined) return [idField];
  if (!Array.isArray(select)) throw invalid('the projection is not a list of field names');
  const out = [];
  const length = select.length;
  for (let i = 0; i < length; i += 1) {
    const field = fieldName(select[i], `projection entry ${i + 1}`);
    if (out.includes(field)) throw invalid(`the projection names ${field} twice`);
    out.push(field);
  }
  if (!out.includes(idField)) throw invalid(`the projection does not include ${idField}`);
  return out;
}

// --- Reading what a port answers, as own data ---

// What an answer holds at `key`, read ONCE from its own property descriptor (Reflect.getOwnPropertyDescriptor), so a getter is never
// run and an iterator never called: `{ kind: 'data', value }` for an own data property, else ABSENT (no own property - an inherited one
// is not the answer's), ACCESSOR (a getter: not run, so no value) or UNINSPECTABLE (the holder throws when asked - a revoked Proxy, a
// trap that throws). A caller decides what each means for the field it reads; an unreadable required field is never taken for
// "nothing there".
const ABSENT = Object.freeze({ kind: 'absent' });
const ACCESSOR = Object.freeze({ kind: 'accessor' });
const UNINSPECTABLE = Object.freeze({ kind: 'uninspectable' });
function inspect(holder, key) {
  let own;
  try {
    own = Reflect.getOwnPropertyDescriptor(holder, key);
  } catch {
    return UNINSPECTABLE;
  }
  if (own === undefined) return ABSENT;
  // The descriptor Reflect returns is a plain object it made (FromPropertyDescriptor), even for a Proxy: `in` reads nothing of the answer.
  return 'value' in own ? { kind: 'data', value: own.value } : ACCESSOR;
}
function isHolder(value) {
  return value !== null && (typeof value === 'object' || typeof value === 'function');
}
function isList(value) {
  try {
    return Array.isArray(value);
  } catch {
    return false;
  }
}
// A record an answer can be: an object that is not a list (a function, a string or a number is no envelope and no body).
function isRecord(value) {
  return value !== null && typeof value === 'object' && !isList(value);
}
const malformed = (message) => readRefusal(READ_ANSWER_MALFORMED, message);

// --- The ports ---

// The SDK's queryRecords where its records family holds it (support/sdk-families.js memberAt): one read of an own data property,
// `[function, owner]`, with no getter asked - a member that is a getter, inherited or not callable is not there. A lookup that throws
// (a revoked Proxy) counts as absent.
function queryPort(sdk) {
  let found;
  try {
    found = memberAt(sdk, 'queryRecords');
  } catch {
    found = undefined;
  }
  if (found === undefined || !callable(found[0])) throw portMissing('the read has no queryRecords to read with', ['sdk.queryRecords'], { port: 'sdk', member: 'queryRecords' });
  const [query, owner] = found;
  return (entity, options) => Reflect.apply(query, owner, [entity, options]);
}
const noClient = () => portMissing('the read has no Dataverse client to read with', ['client.get'], { port: 'client', member: 'get' });
// The methods of a Dataverse request client (transport/dataverse-requests.js requestClientOf), for ONE read. A client supplies
// capabilities, and a method may be inherited (a class) or supplied by a getter (a facade), so each is looked up with an ordinary
// property read - but once per read, only when the read first needs it, and then always called on the client it was found on. A
// lookup that throws fails the read as that very error: a client whose member cannot be read is not quietly read through another one.
// `methods(name)` is the bound method, or undefined when the client has none that can be called.
function rawMethods(holder) {
  const found = new Map();
  return (name) => {
    if (!found.has(name)) {
      const member = holder[name];
      found.set(name, callable(member) ? member : undefined);
    }
    const member = found.get(name);
    return member === undefined ? undefined : (...args) => Reflect.apply(member, holder, args);
  };
}
// The client of a metadata read: its `get`.
function getPort(client) {
  const get = isHolder(client) ? rawMethods(client)('get') : undefined;
  if (get === undefined) throw noClient();
  return get;
}
// A native promise a port answered, as a promise of this module's own that fulfils with `{ value }` (the value is never looked at for
// a `then`) or rejects with the very reason; undefined for anything else, which the caller takes as it is. `instanceof Promise`
// misses a promise of another realm (a host's context), and engine/** may not ask Node's util.types (the engine file rule). So, as
// gates/cleanup.js observeRejection does, Promise.prototype.then is applied by reference: its brand check (an internal slot, of any
// realm) refuses a thenable, a Proxy or a client before it reads a property, so `then` is never looked up. Past it, the one member it
// reads is `constructor` (SpeciesConstructor), checked first to be ordinary - no own one, a data one on the prototype - so no getter
// of the value runs; a promise whose `constructor` is not ordinary is not waited on. https://tc39.es/ecma262/#sec-promise.prototype.then
const promiseThen = Promise.prototype.then;
function waitable(value) {
  if (value === null || typeof value !== 'object' || inspect(value, 'constructor') !== ABSENT) return undefined;
  let proto;
  try {
    proto = Reflect.getPrototypeOf(value);
  } catch {
    return undefined;
  }
  if (proto === null || inspect(proto, 'constructor').kind !== 'data') return undefined;
  let settle;
  const waited = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  try {
    Reflect.apply(promiseThen, value, [(fulfilled) => settle.resolve({ value: fulfilled }), (reason) => settle.reject(reason)]);
  } catch {
    return undefined;
  }
  return waited;
}
// The client collectionRows reads a collection through (managed/app-components.js). Its `chain` is looked up once and, when there is
// one, called once, as collectionRows would (one reader for the collection's pages: transport/read-only-session.js), and every page is
// read through the client it returns; `get` is looked up once. `getAbsolute` and `apiUrl` are looked up only WHEN a page needs them -
// `getAbsolute` for the first absolute continuation, `apiUrl` for the message of a refused relative page - and then once; a client
// that has none is read as collectionRows reads it (the link through `get`, the path as it is). collectionRows is handed a frozen
// object of calls, so it keeps routing an absolute continuation through `getAbsolute` and reads nothing of the client again, and each
// response it is handed is one pageOf made: never the port's own object.
// A chain that hands its reader back as a promise is answered `{ later }`: its rejection is the read's failure as that very error,
// and a reader handed back later is no reader to page through (the caller awaits it, so neither is left unhandled).
// collectionRows quotes a refused relative page through `apiUrl` synchronously, and would quote a promise as "[object Promise]"
// and lose its rejection. So the refused page's url is taken here, BEFORE the page is handed back - awaited when it is a promise,
// so a rejection fails the read as itself and nothing is sent in its place - and `apiUrl` hands collectionRows that url.
// "A promise" is a native promise of ANY realm (waitable, below): a host's context has a Promise of its own.
function pagedPort(client, what) {
  if (!isHolder(client)) throw noClient();
  const methods = rawMethods(client);
  const chain = methods('chain');
  const from = chain === undefined ? client : chain();
  const later = waitable(from);
  if (later !== undefined) return { later };
  if (!isHolder(from)) throw noClient();
  const fromMethods = chain === undefined ? methods : rawMethods(from);
  const get = fromMethods('get');
  if (get === undefined) throw noClient();
  let absolute;
  let quote;
  let refused;
  let failed;
  const quoteOf = (path) => {
    if (quote === undefined) quote = fromMethods('apiUrl') || ((p) => p);
    return quote(path);
  };
  // The OData error of the page collectionRows is about to refuse, kept for readCollection: recorded only once the page is ready to be
  // handed back, so an error of the port's own (a rejected apiUrl) is never taken for the page's refusal.
  const failing = (page) => {
    if (page.status < 200 || page.status >= 300) failed = { status: page.status, answered: page.body === null ? undefined : page.body.error };
    return page;
  };
  const port = Object.freeze({
    get: async (path) => {
      const page = pageOf(await get(path), what);
      if (page.status < 200 || page.status >= 300) {
        const url = quoteOf(path);
        const waited = waitable(url);
        refused = { path, url: waited === undefined ? url : (await waited).value };
      }
      return failing(page);
    },
    getAbsolute: async (url) => {
      if (absolute === undefined) absolute = fromMethods('getAbsolute') || get;
      return failing(pageOf(await absolute(url), what));
    },
    apiUrl: (path) => (refused !== undefined && refused.path === path ? refused.url : quoteOf(path)),
  });
  return { port, failed: () => failed };
}
// Every page of a collection, read through a client by collectionRows.
// collectionRows refuses a failed page as an error of its own - its code APP_COMPONENTS_UNVERIFIED, the status as `statusCode`, the
// platform's words in its message - and drops the OData code, by which alone the retry rule can tell a run again may help: a 400
// carrying 0x80044151 (SQL timeout) is transient, one carrying 0x80040217 (no such record) is final, and both are typed refusals
// without it (transport/retry-policy.js judgeFailure). So that very error is rethrown carrying the answer as its non-enumerable
// `cause` (serviceFailure's `answered`, the record the rule reads): its identity, code, message and own keys stay as collectionRows
// made them, and the existing pager's callers are not touched. Only an error that is the refusal of the page just failed - its code
// and its status - is given a cause; any other error passes as it is.
async function readCollection(client, path, what) {
  const { port, later, failed } = pagedPort(client, what);
  if (later !== undefined) {
    await later;
    throw noClient();
  }
  try {
    return await collectionRows(port, path, what);
  } catch (error) {
    const page = failed();
    if (page !== undefined && error instanceof Error && error.code === 'APP_COMPONENTS_UNVERIFIED' && error.statusCode === page.status) {
      withCause(error, serviceFailure(`${what}: HTTP ${page.status}`, { status: page.status, answered: page.answered }));
    }
    throw error;
  }
}

// The answer of a read through a request client (transport/dataverse-requests.js), e.g.
//   { status: 200, headers: {...}, body: { "value": [ ... ], "@odata.nextLink": "https://..." } }
//   { status: 503, headers: {...}, body: { "error": { "code": "0x80044151", "message": "SQL timeout expired." } } }
// Its status is read first: an answer that is no record, or carries no own integer HTTP status from 100 to 599 (a string "200", a
// fraction, a getter, an inherited one), is malformed before its body, its continuation or its rows are touched.
function statusOf(answer, what) {
  if (!isRecord(answer)) throw malformed(`${what}: the service gave no answer`);
  const status = inspect(answer, 'status');
  if (status.kind !== 'data' || !Number.isInteger(status.value) || status.value < 100 || status.value > 599) throw malformed(`${what}: the answer carries no HTTP status`);
  return status.value;
}
// The body of a 2xx answer: an own data record.
function bodyOf(answer, what) {
  const body = inspect(answer, 'body');
  if (body.kind !== 'data' || !isRecord(body.value)) throw malformed(`${what}: the answer carries no body`);
  return body.value;
}
// The platform's OData error of a failed answer, as the retry rule reads it (transport/retry-policy.js serviceFailure `answered`): a
// record of this module's own holding its `code` and `message` where each is an own data string, else undefined. Nothing else of the
// answer is read, and no getter is run: a failure keeps its status whatever its body holds.
function failureOf(answer) {
  const body = inspect(answer, 'body');
  if (body.kind !== 'data' || !isRecord(body.value)) return undefined;
  const error = inspect(body.value, 'error');
  if (error.kind !== 'data' || !isRecord(error.value)) return undefined;
  const answered = {};
  for (const key of ['code', 'message']) {
    const field = inspect(error.value, key);
    if (field.kind === 'data' && typeof field.value === 'string') answered[key] = field.value;
  }
  return answered;
}
// One page of a collection, as collectionRows is handed it: a response of this module's own, never the port's.
//   a failure  { status, body: { error: { code?, message? } } }  (or body null) - collectionRows refuses it with the status;
//   a success  { status, body: { value: [ ... ], '@odata.nextLink'?: '...' } } - `value` a plain array holding the page's rows read
//              BY INDEX as own data (collectionRows spreads a page, and a spread would call an iterator the page carries); a hole, an
//              inherited row or a getter is held as null, no row, which the judgement refuses once every page is in (a bad row on
//              page one does not hide what page two answers).
// A 2xx page with no own list, a length or a row that cannot be read, or a continuation that is present but is no link (an empty
// string, null, a getter) is refused here: a page that cannot be read is neither an empty page nor the last one.
// A link the service writes is an absolute URL with its query escaped, e.g.
//   https://contoso.crm.dynamics.com/api/data/v9.2/appmodules(<guid>)/appmoduleroles_association?$select=roleid&$skiptoken=%3Ccookie%20pagenumber=%222%22%20/%3E
// collectionRows sends whatever string it is handed (one matching /^https?:/i through getAbsolute, any other through get, behind the
// API root), so a link naming no page of the service - blank, padded, relative, with no host ('https://'), no scheme or another one -
// would ask for something that can answer an empty last page: a shorter success. isLink is the ONE test before collectionRows sees a
// continuation, and changes nothing: a valid link is followed byte for byte, never as parsed. A link is
//   - free of white space and control characters (LINK; `\s` covers the Unicode spaces): the parser would strip them, and a padded
//     link is not trimmed into one;
//   - an absolute http or https URL with a host, as support/url-parse.js parseUrl reads it (the URL Standard's basic parser; what it
//     does not carry - ftp:, javascript:, an IPv6 host - it refuses, and that is no link here);
//   - spelling that host as its authority: after the scheme and '//' the text begins with the parsed hostname (any case: the parser
//     lowers it), then the port as written (the parser read it: ':08443', ':443', ':'), a path, query, fragment or nothing. The
//     parser also finds a host in 'https:///host', 'https:host', 'https:\\host' and 'https://user@host'; none is followed (a user
//     name is in no link the service writes, and would be sent as a credential).
// https://url.spec.whatwg.org/#concept-basic-url-parser
const LINK = /^[^\s\u0000-\u001f\u007f-\u009f]+$/;
const AFTER_HOST = /^(?::[0-9]*)?(?:[/?#]|$)/;
function isLink(text) {
  if (typeof text !== 'string' || !LINK.test(text)) return false;
  let facts;
  try {
    facts = parseUrl(text);
  } catch {
    return false;
  }
  if (facts === null || (facts.protocol !== 'http:' && facts.protocol !== 'https:') || facts.hostname === '') return false;
  const scheme = `${facts.protocol}//`;
  const hostEnd = scheme.length + facts.hostname.length;
  return text.slice(0, scheme.length).toLowerCase() === scheme && text.slice(scheme.length, hostEnd).toLowerCase() === facts.hostname && AFTER_HOST.test(text.slice(hostEnd));
}
function pageOf(answer, what) {
  const status = statusOf(answer, what);
  if (status < 200 || status >= 300) {
    const answered = failureOf(answer);
    return { status, body: answered === undefined ? null : { error: answered } };
  }
  const body = bodyOf(answer, what);
  const value = inspect(body, 'value');
  if (value.kind !== 'data' || !isList(value.value)) throw malformed(`${what}: the page holds no list of rows`);
  const count = lengthOf(value.value);
  if (count === undefined) throw malformed(`${what}: the page's length cannot be read`);
  const rows = [];
  for (let i = 0; i < count; i += 1) {
    const slot = inspect(value.value, String(i));
    if (slot === UNINSPECTABLE) throw malformed(`${what}: row ${i + 1} of the page cannot be read`);
    rows.push(slot.kind === 'data' ? slot.value : null);
  }
  const link = inspect(body, '@odata.nextLink');
  if (link === ABSENT) return { status, body: { value: rows } };
  if (link.kind !== 'data' || !isLink(link.value)) throw malformed(`${what}: the page's continuation is not a link`);
  return { status, body: { value: rows, '@odata.nextLink': link.value } };
}

// --- The judgement of an answer ---

// The SDK reports on the array it returned whether rows were left behind: a non-enumerable own `hasMore` (support/query-completeness.js).
//   rows = [ { roleid: '...' } ]; rows.hasMore === true   - a $top or a page limit cut the answer short
// Only an own data boolean is a report: `true` says the answer is incomplete, `false` that it is not. No own flag (a hand-made port, a
// raw collection read) and a getter or an inherited flag - never run - are no report. A flag that cannot be read, or one that is not a
// boolean, is no proof that the answer is complete: refused, never taken for `false`.
function leftRowsBehind(rows, what) {
  const flag = inspect(rows, 'hasMore');
  if (flag === UNINSPECTABLE) throw malformed(`${what}: the answer's completeness report cannot be read`);
  if (flag.kind !== 'data') return false;
  if (typeof flag.value !== 'boolean') throw malformed(`${what}: the answer's completeness report is not true or false`);
  return flag.value;
}

// The length of a list, read ONCE as own data: a whole number, else undefined (a Proxy whose descriptor trap throws or lies). A length
// that cannot be read is no count of rows - never taken for zero.
function lengthOf(rows) {
  const length = inspect(rows, 'length');
  return length.kind === 'data' && Number.isSafeInteger(length.value) && length.value >= 0 ? length.value : undefined;
}
function countOf(rows, what) {
  const count = lengthOf(rows);
  if (count === undefined) throw readRefusal(READ_ANSWER_MALFORMED, `${what}: the answer's length cannot be read`);
  return count;
}

// One pass over the answer as it came: every row an object with an own data id that is a bare GUID, and no id twice (in any case).
// `count` is the length the caller read; each row is read once, and the first row as judged is handed back - an answer that would
// say another thing when asked again is never asked again.
function judgeRows(rows, count, idField, what) {
  const seen = new Map();
  let first;
  for (let i = 0; i < count; i += 1) {
    const row = inspect(rows, String(i));
    if (row === UNINSPECTABLE) throw malformed(`${what}: row ${i + 1} of the answer cannot be read`);
    if (row.kind !== 'data' || row.value === null || typeof row.value !== 'object') throw readRefusal(READ_ID_MISSING, `${what}: row ${i + 1} of the answer is not a row`);
    const id = inspect(row.value, idField);
    if (id === UNINSPECTABLE) throw malformed(`${what}: row ${i + 1} of the answer cannot be read`);
    if (id.kind !== 'data' || typeof id.value !== 'string') throw readRefusal(READ_ID_MISSING, `${what}: row ${i + 1} of the answer carries no ${idField}`);
    if (!FORM_GUID_RE.test(id.value)) throw readRefusal(READ_ID_MALFORMED, `${what}: row ${i + 1} of the answer has a ${idField} that is not a GUID`);
    const key = id.value.toLowerCase();
    if (seen.has(key)) throw readRefusal(READ_ID_REPEATED, `${what}: the answer names ${idField} ${key} twice (rows ${seen.get(key) + 1} and ${i + 1})`);
    seen.set(key, i);
    if (i === 0) first = row.value;
  }
  return first;
}

function judgePaged(rows, idField, what) {
  if (!isList(rows)) throw readRefusal(READ_ANSWER_MALFORMED, `${what}: the answer is not a list of rows`);
  if (leftRowsBehind(rows, what)) throw readRefusal(READ_ANSWER_INCOMPLETE, `${what}: the answer says rows were left unread`);
  judgeRows(rows, countOf(rows, what), idField, what);
  return rows;
}

function judgeTopOne(rows, idField, what) {
  if (!isList(rows)) throw readRefusal(READ_ANSWER_MALFORMED, `${what}: the answer is not a list of rows`);
  const count = countOf(rows, what);
  if (count > 1) throw readRefusal(READ_ANSWER_OVERSIZED, `${what}: the answer holds ${count} rows where one was asked for`);
  // Zero rows that say more were left behind prove nothing about the key: refused, never read as "absent".
  if (leftRowsBehind(rows, what)) throw readRefusal(READ_ANSWER_INCOMPLETE, `${what}: the answer says rows were left unread`);
  const first = judgeRows(rows, count, idField, what);
  return count === 0 ? null : first;
}

// --- Metadata by logical or schema name (one GET; 404 is "no such thing") ---

// The answer of a metadata read: `{ status, body }`, the body on success the definition itself, e.g.
//   { "@odata.context": "...", "MetadataId": "70816501-edb9-4740-a16c-6a5efbc05d84", "LogicalName": "account" }
// and on a failure the platform's OData error: { "error": { "code": "0x80060888", "message": "..." } }.
// A status that is neither success nor 404 keeps the HTTP status and the platform's words as the retry rule reads them
// (transport/retry-policy.js serviceFailure), as the table identity read does (features/tables/entity-provision.js statusError).
async function readMetadata(client, path, what) {
  const get = getPort(client);
  const answer = await get(path);
  const status = statusOf(answer, what);
  if (status >= 200 && status < 300) {
    const body = bodyOf(answer, what);
    const id = inspect(body, 'MetadataId');
    if (id === UNINSPECTABLE) throw malformed(`${what}: the answer's MetadataId cannot be read`);
    if (id.kind !== 'data' || typeof id.value !== 'string') throw readRefusal(READ_ID_MISSING, `${what}: the answer carries no MetadataId`);
    if (!FORM_GUID_RE.test(id.value)) throw readRefusal(READ_ID_MALFORMED, `${what}: the answer has a MetadataId that is not a GUID`);
    return body;
  }
  // No such thing: answered from the status alone, its body (the platform's "does not exist" error) never read.
  if (status === 404) return null;
  const answered = failureOf(answer);
  const platform = answered !== undefined && answered.message !== undefined ? diagnosticText(answered.message) : '';
  throw serviceFailure(`could not read ${what} (HTTP ${status}${platform ? `: ${platform}` : ''})`, { status, words: platform || `HTTP ${status}`, answered });
}

// Each reader is async, so a request the checks refuse is a rejected promise like every other failure, never a throw out of the call;
// when the checks pass, the request is still made in the same turn as the call.
async function readTable(client, { table, select } = {}) {
  const logical = tableName(table, 'the table');
  const fields = projection(select, 'MetadataId');
  return readMetadata(client, `/EntityDefinitions(LogicalName='${logical}')?$select=${fields.join(',')}`, `the table ${logical}`);
}
async function readColumn(client, { table, column, select } = {}) {
  const logical = tableName(table, 'the table');
  const attribute = tableName(column, 'the column');
  const fields = projection(select, 'MetadataId');
  return readMetadata(client, `/EntityDefinitions(LogicalName='${logical}')/Attributes(LogicalName='${attribute}')?$select=${fields.join(',')}`, `the column ${logical}.${attribute}`);
}
async function readRelationship(client, { schemaName, select } = {}) {
  const schema = fieldName(schemaName, 'the relationship');
  const fields = projection(select, 'MetadataId');
  return readMetadata(client, `/RelationshipDefinitions(SchemaName='${schema}')?$select=${fields.join(',')}`, `the relationship ${schema}`);
}

// --- Records by key (top one) and by name (every page) ---

async function readRecordByKey(sdk, { entity, idField, keyField, key, select } = {}) {
  const set = tableName(entity, 'the table');
  const id = fieldName(idField, 'the id field');
  const by = fieldName(keyField, 'the key field');
  const filter = `${by} eq ${keyLiteral(key, 'the key')}`;
  const fields = projection(select, id);
  const query = queryPort(sdk);
  const rows = await query(set, { select: fields, filter, top: 1 });
  return judgeTopOne(rows, id, `the ${set} by ${by}`);
}

const readApp = (sdk, uniqueName, { select } = {}) => readRecordByKey(sdk, { entity: 'appmodule', idField: 'appmoduleid', keyField: 'uniquename', key: uniqueName, select });
const readSitemap = (sdk, uniqueName, { select } = {}) => readRecordByKey(sdk, { entity: 'sitemap', idField: 'sitemapid', keyField: 'sitemapnameunique', key: uniqueName, select });
const readSolution = (sdk, uniqueName, { select } = {}) => readRecordByKey(sdk, { entity: 'solution', idField: 'solutionid', keyField: 'uniquename', key: uniqueName, select });

// Every page of `entity` that `filter` answers (queryRecords' `paginate`), judged whole.
async function readEveryPage(sdk, entity, idField, filter, select, what) {
  const query = queryPort(sdk);
  const rows = await query(entity, { select, filter, paginate: true });
  return judgePaged(rows, idField, what);
}

async function readViews(sdk, { table, name, queryType, select } = {}) {
  const logical = tableName(table, 'the table');
  let filter = `returnedtypecode eq '${logical}' and name eq ${keyLiteral(name, 'the view name')}`;
  if (queryType !== undefined) filter += ` and querytype eq ${wholeNumber(queryType, 'the query type')}`;
  return readEveryPage(sdk, 'savedquery', 'savedqueryid', filter, projection(select, 'savedqueryid'), `the views of ${logical} by name`);
}

async function readRolesByName(sdk, { name, businessUnitId, select } = {}) {
  let filter = `name eq ${keyLiteral(name, 'the role name')}`;
  if (businessUnitId !== undefined) filter += ` and _businessunitid_value eq ${bareGuid(businessUnitId, 'the business unit')}`;
  return readEveryPage(sdk, 'role', 'roleid', filter, projection(select, 'roleid'), 'the roles by name');
}

async function readDashboardsByName(sdk, { name, select } = {}) {
  const filter = `type eq 0 and name eq ${keyLiteral(name, 'the dashboard name')}`;
  return readEveryPage(sdk, 'systemform', 'formid', filter, projection(select, 'formid'), 'the dashboards by name');
}

// Every app that uses a role - the complete answer, every page, not the top-one probe a caller uses to ask whether ANY app does. The
// role id is sent as the caller gave it.
async function readAppsUsingRole(sdk, { roleId } = {}) {
  const role = bareGuid(roleId, 'the role');
  return readEveryPage(sdk, 'appmodule', 'appmoduleid', `appmoduleroles_association/any(x:x/roleid eq ${role})`, ['appmoduleid'], 'the apps that use the role');
}

// --- Collections read through a Dataverse request client, every page (managed/app-components.js collectionRows) ---

async function readAppRoles(client, { appId } = {}) {
  const app = bareGuid(appId, 'the app');
  const rows = await readCollection(client, `/appmodules(${app})/appmoduleroles_association?$select=roleid`, 'the roles of the app');
  return judgePaged(rows, 'roleid', 'the roles of the app');
}

async function readDependentsForDelete(client, { objectId, componentType } = {}) {
  const object = bareGuid(objectId, 'the component');
  const type = wholeNumber(componentType, 'the component type');
  const rows = await readCollection(client, `/RetrieveDependenciesForDelete(ObjectId=${object},ComponentType=${type})`, 'the dependents of the component');
  return judgePaged(rows, 'dependencyid', 'the dependents of the component');
}

module.exports = {
  readTable, readColumn, readRelationship,
  readRecordByKey, readApp, readSitemap, readSolution,
  readViews, readRolesByName, readDashboardsByName, readAppsUsingRole,
  readAppRoles, readDependentsForDelete,
  naturalKeyCodeOf, NATURAL_KEY_CODES,
};
