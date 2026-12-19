'use strict';
// app.theme (Preview): the rules of the strict theme read policy, as pure decisions over an answer and the state of one
// theme operation. Two routes use them and must agree:
//   - the client guard (scripts/host/app-theme-reads.js), a Proxy over the SDK's HTTP client scoped by the theme read view
//     each request carries, which the build's and verify's theme operations use;
//   - the explicit `themeRead` facet of the gate run (engine/gates/gate-run.js), which judges the answer inside the HTTP
//     client, for the scope the request's ticket was admitted in, and so needs no AsyncLocalStorage - what a host with
//     none (a bare JavaScript engine) needs to capture a theme. The download's capture uses it (engine/gates/session-root.js).
// What is judged and why is said once, in the client guard's head comment: every row a judged read answers is placed
// against what it asked for, every page is read (to MAX_PAGES), or the read fails with APP_THEME_READ_INCOMPLETE; the
// first such failure is latched on the operation's state, and the writes sent while it runs are counted.
// Nothing here holds state: the state of an operation is the object `createThemeReadState` makes, owned by its caller.
//
// Collection answers: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query-data-web-api
// Paging: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query/page-results

const { UTF8_MODES, decodeUtf8, encodeUtf8 } = require('../support/utf8.js');
const { sameCollection } = require('../support/continuation-link.js');

const READ_INCOMPLETE = 'APP_THEME_READ_INCOMPLETE';
const MAX_PAGES = 40;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const THEME_SETTING = 'CustomThemeDefinition';
const HEADER_SETTING = 'OverrideAppHeaderColor';
const MORE_RECORDS = '@Microsoft.Dynamics.CRM.morerecords';
const NEXT_LINK = '@odata.nextLink';
// The mark on a failure this policy raised. Symbol.for, so either route's failure is recognized by the other's reader.
const INCOMPLETE = Symbol.for('model-apps.app-theme-read-incomplete');
// A Web API path: its API root (`/api/data/v9.2`) and the part after it.
const API_PATH = /^(\/api\/data\/v\d+(?:\.\d+)?)(\/.*)$/i;

const isGuid = (value) => typeof value === 'string' && GUID.test(value);
const lower = (value) => String(value).toLowerCase();
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const succeeded = (response) => !!response && response.status >= 200 && response.status < 300;

/** The state of one theme operation: the one app its reads may name, what its reads placed, and what it counted. */
function createThemeReadState(descriptor) {
  const appId = descriptor && isGuid(descriptor.appId) ? lower(descriptor.appId) : null;
  return { appId, definitions: new Map(), plain: new Map(), writes: 0, reads: 0, incomplete: null, failedRead: null, failedReads: 0 };
}

// The read shapes the SDK's theme code sends (AppThemeApi in the vendored bundle), as the transport sees them: the full
// URL, its query percent-encoded once. `path` is the part after the API root (`/api/data/v9.2`), compared ignoring case;
// `select` is the exact `$select`. Examples (decoded):
//   app          /appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,uniquename,name&$filter=appmoduleid eq <app>
//   definitions  /settingdefinitions?$select=settingdefinitionid,uniquename,displayname&$filter=uniquename eq 'CustomThemeDefinition' or uniquename eq 'OverrideAppHeaderColor'
//   plain        /appsettings?$select=appsettingid,value,_settingdefinitionid_value&$filter=_parentappmoduleid_value eq <app> and (_settingdefinitionid_value eq <def> or ...)
//   unpublished  /appsettings/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appsettingid,value,componentstate,_settingdefinitionid_value&$filter=<as plain>
//   resource     /webresourceset?$select=webresourceid,name,webresourcetype[,content]&$filter=name eq '<name, a quote doubled>'
//   publisher    /publishers?$select=publisherid&$filter=customizationprefix eq '<prefix>'
//   setting      /RetrieveSetting(SettingName='CustomThemeDefinition'[,AppUniqueName='<app unique name>'])
//   type         /solutioncomponentdefinitions?$select=solutioncomponenttype,primaryentityname&$filter=primaryentityname eq 'appsetting'
//   solution     /solutions?$select=solutionid,uniquename,friendlyname,version,ismanaged&$expand=publisherid(...)&$filter=uniquename eq '<name>'
//                (the SDK's getSolution; it takes the first row of the first page, so the policy places every row of every page)
//   members      /solutioncomponents?$select=objectid,componenttype&$filter=_solutionid_value eq <solution> and (objectid eq <id> or ...)
const UNPUBLISHED = '/microsoft.dynamics.crm.retrieveunpublishedmultiple()';
// The entity sets of those shapes: a continuation's first segment is compared in any case for these only (pageAfter).
const SHAPE_SETS = new Set(['appmodules', 'settingdefinitions', 'appsettings', 'webresourceset', 'publishers', 'solutioncomponentdefinitions', 'solutioncomponents', 'solutions']);
const isShapeSet = (name) => SHAPE_SETS.has(name);
function shapeOf(path, select) {
  const p = lower(path);
  if (p === `/appmodules${UNPUBLISHED}` && select === 'appmoduleid,uniquename,name') return 'app';
  if (p === '/settingdefinitions' && /^settingdefinitionid,uniquename(,displayname)?$/.test(select || '')) return 'definitions';
  if (p === '/appsettings' && select === 'appsettingid,value,_settingdefinitionid_value') return 'plain';
  if (p === `/appsettings${UNPUBLISHED}` && select === 'appsettingid,value,componentstate,_settingdefinitionid_value') return 'unpublished';
  if (p === '/webresourceset' && /^webresourceid,name,webresourcetype(,content)?$/.test(select || '')) return 'resource';
  if (p === '/publishers' && select === 'publisherid') return 'publisher';
  if (/^\/retrievesetting\(/.test(p)) return 'setting';
  if (p === '/solutioncomponentdefinitions' && select === 'solutioncomponenttype,primaryentityname') return 'type';
  if (p === '/solutioncomponents' && select === 'objectid,componenttype') return 'members';
  if (p === '/solutions' && select === 'solutionid,uniquename,friendlyname,version,ismanaged') return 'solution';
  return null;
}

const OPERATION = {
  app: 'app lookup', definitions: 'theme setting definition', plain: 'published theme setting', unpublished: 'unpublished theme setting',
  resource: 'web resource lookup', publisher: 'publisher lookup', setting: 'resolved setting', type: 'setting component type', members: 'solution membership',
  solution: 'solution lookup',
};

// Which judged reads an operation's answer stands on (the explicit route; the verdict is taken on the sealed scope,
// engine/gates/gate-run.js, and the ambient route keeps no record):
//   required  every judged shape but `resource`. The SDK's theme code propagates their failure to its caller. Each is judged
//             per LOGICAL read: one call of the client's `get`, with the re-sends the client makes inside it (a reset or a
//             5xx it sends again, engine/transport/http-client.js) - a failure it recovers inside that call is no failure.
//             A call that settles FAILED - answered a status that is not 2xx, rejected (a transport failure such as a reset,
//             after the client's re-sends; a refusal of the gate or of its scope; a cancellation), or could not be read to
//             its end (a malformed answer, a later page that failed) - is latched as the scope's failed read for the whole
//             capture: a capture that would conclude (captured, omitted) refuses APP_THEME_READ_INCOMPLETE instead, whatever
//             is read after it; a refusal, an error that propagated out of the capture included, keeps its own code (the
//             latch never changes the code of a refusal, and no error is compared with a failed read). Nothing recovers it - not
//             another page of the same query, not the same query read again, not an earlier request of it answering later:
//             a capture never recovers a failed required read; its caller re-runs the capture, in a fresh scope.
//   optional  `resource`, the web resource lookups. The SDK reports their failure IN its answer - the header logo check as a
//             warning, the theme version's content as an `unreadable` diagnostic with no theme - and the operation judges
//             that answer: a version with no theme is not captured (captureAppTheme), and the logo is read again strictly
//             (downloadAppTheme), that read's own failure refusing. Latched here they would refuse a capture the ambient
//             route makes from that fresh lookup.
// A read that is not a judged shape is not a theme read; its failure is the SDK's, as it always was.
const OPTIONAL_SHAPES = new Set(['resource']);

/** What is known of a read of `url` (`partsOf` as judgeThemeAnswer's): `{ operation, required }`, or null. */
function themeReadOf(url, partsOf) {
  const parts = partsOf(url);
  const shape = parts ? shapeOf(parts.path, parts.select) : null;
  return shape ? { operation: OPERATION[shape], required: !OPTIONAL_SHAPES.has(shape) } : null;
}

/**
 * Note on `state` a logical read (`themeReadOf`) that settled failed: `{ status }` when it answered that HTTP status, `{}`
 * when it got no answer (a rejection, a refusal before or at its admission, a cancellation). The first one is latched,
 * never cleared; every one is counted. The latch is a fact about the reads, not a verdict on any error: no error is kept.
 */
function noteFailedRead(state, read, handed = {}) {
  if (!read || !read.required) return;
  state.failedReads += 1;
  if (state.failedRead) return;
  const failure = 'status' in handed ? `answered HTTP ${handed.status}` : 'got no complete answer';
  state.failedRead = Object.freeze({ operation: read.operation, failure });
}

/**
 * The failed read of `state` - `{ operation, failure, count }`, plain data, or null. Only a required read that settled failed
 * latches: a scope closed before its verdict (the run cancelled it, or its attempt is over) is not one by itself. A read it
 * refused at the view once closed settled failed there and was noted (refusedAtView); one it never made is no read at all.
 */
function failedReadOf(state) {
  const count = state.failedReads;
  return state.failedRead ? Object.freeze({ operation: state.failedRead.operation, failure: state.failedRead.failure, count }) : null;
}
/**
 * The failure of a read of `shape` that could not be placed (`reason`), made by `makeError(code, message)` and marked; the
 * first one is latched on `state` (when given), so an operation whose SDK turned it into a warning still knows.
 */
function incompleteRead(state, shape, reason, makeError) {
  if (state && !state.incomplete) state.incomplete = { operation: OPERATION[shape] || shape };
  // The words name the read and what was wrong with its ANSWER, never the URL, a row's values or the body: a value can
  // be anything a maker stored, and an answer is not for a message.
  const error = makeError(READ_INCOMPLETE, `app.theme: the ${OPERATION[shape] || 'theme'} read ${reason}; nothing is concluded from it, so the app theme's state is unknown.`);
  Object.defineProperty(error, INCOMPLETE, { value: true });
  return error;
}

/**
 * A URL's parts the policy reads - `{ origin, root, path, select, filter }`, or null for a URL that is not under a Web API
 * root - from its origin, its path (percent-decoded here) and its `$select` and `$filter` (decoded by the caller's
 * parser). Each route parses with its host's URL parser (the ambient one with Node's URL; the explicit one through the
 * client's url port), and both end here.
 */
function apiParts(origin, pathname, select, filter) {
  const match = API_PATH.exec(pathname);
  if (!match) return null;
  let path;
  try { path = decodeURIComponent(match[2]); } catch { return null; }
  return { origin, root: lower(match[1]), path, select, filter: filter || '' };
}

const HEX = /^[0-9a-f]{2}$/i;
// The bytes of `text` with each `%` and two hex digits taken as the byte they name, and a `+` as a space - the
// application/x-www-form-urlencoded parser's percent-decode; a `%` without two hex digits is kept as it is.
// https://url.spec.whatwg.org/#percent-decode
function formDecode(text) {
  const bytes = encodeUtf8(text.replace(/\+/g, ' '));
  const out = [];
  for (let i = 0; i < bytes.length; i += 1) {
    const hex = bytes[i] === 0x25 && i + 2 < bytes.length ? String.fromCharCode(bytes[i + 1], bytes[i + 2]) : '';
    if (HEX.test(hex)) { out.push(parseInt(hex, 16)); i += 2; } else out.push(bytes[i]);
  }
  return decodeUtf8(Uint8Array.from(out), UTF8_MODES.REPLACE);
}

/**
 * The value of the first `name` parameter of `search` (a URL's query, `?` and all, or ''), or null - what
 * `new URL(url).searchParams.get(name)` answers, without the host's URL: the query split on `&`, an empty piece skipped,
 * each split at its first `=`, both sides decoded (formDecode) and UTF-8 read with each ill-formed sequence replaced.
 * https://url.spec.whatwg.org/#concept-urlencoded-parser
 */
function formParam(search, name) {
  const query = String(search || '').replace(/^\?/, '');
  for (const piece of query.split('&')) {
    if (!piece) continue;
    const eq = piece.indexOf('=');
    const key = formDecode(eq < 0 ? piece : piece.slice(0, eq));
    if (key === name) return formDecode(eq < 0 ? '' : piece.slice(eq + 1));
  }
  return null;
}

/** `apiParts` of URL facts (engine/support/url-facts.js: the client's url port answered them), or null. */
const partsOfFacts = (facts) => (facts ? apiParts(facts.origin, facts.pathname, formParam(facts.search, '$select'), formParam(facts.search, '$filter')) : null);

const quoted = (re, text) => [...String(text).matchAll(re)].map((m) => m[1].replace(/''/g, "'"));
const guids = (re, text) => [...String(text).matchAll(re)].map((m) => lower(m[1]));

// One page of a judged collection, in the order its checks are made: first its rows (pageRowsReason: a page must carry a
// list of rows), then what follows it (pageAfter): `{ next: null }` at the end, `{ next: link }` for the page to read next,
// or `{ reason }` when the page cannot be placed. `page` counts the pages read, this one included; `seen` holds every URL
// read (the first one included); `start` is the first URL's parts and `partsOf` the route's URL splitter. `samePath`: the
// link must also name the collection the first page was read from (the explicit route's rule; the ambient guard's has no such check).
const pageRowsReason = (body) => (!isObject(body) || !Array.isArray(body.value) ? 'answered a page with no list of rows' : null);
function pageAfter(body, page, seen, start, partsOf, { samePath = false } = {}) {
  const link = body[NEXT_LINK];
  if (link === undefined || link === null) {
    const more = body[MORE_RECORDS];
    if (more === undefined || more === null || more === false) return { next: null };
    return { reason: 'said more rows exist but gave no link to them' };
  }
  if (typeof link !== 'string' || !link) return { reason: 'answered a malformed continuation link' };
  const next = partsOf(link);
  // The link is response-controlled and the client signs every request it sends, so it must stay on this instance and
  // under the same API root (getAbsolute in the SDK asserts the origin; the API root is checked here as well).
  if (!next || next.origin !== start.origin || next.root !== start.root) return { reason: 'answered a continuation link off this environment\'s API' };
  // The service builds a continuation on the request it continues: the same collection, the same options and a $skiptoken. A link
  // naming another collection (or a Function) would have the next request read - and the policy judge - what was never asked for
  // as if it were these rows, so it must name the first request's collection: compared on the text before anything is decoded, a
  // shape's entity set in any case and nothing else (support/continuation-link.js, the rule the read session's chains apply).
  // `start.url` is the first request's URL as it was sent.
  if (samePath && !sameCollection(start.url, link, start.origin, isShapeSet)) return { reason: 'answered a continuation link to another collection than the one it pages' };
  if (seen.has(link)) return { reason: 'answered a continuation link it had already given (a cycle)' };
  if (page >= MAX_PAGES) return { reason: `needed more than ${MAX_PAGES} pages` };
  return { next: link };
}
const LATER_PAGE_FAILED = 'failed on a later page';

// The judgement of each shape's rows: a reason string when a row cannot be placed, null when every row is placed.
function judgeRows(shape, rows, parts, scope) {
  const { filter } = parts;
  if (rows.some((row) => !isObject(row))) return 'answered a row that is not an object';
  if (shape === 'app') {
    const wanted = guids(/appmoduleid eq \{?([0-9a-f-]{36})\}?/gi, filter);
    if (wanted.length !== 1) return 'asked for no single app';
    if (scope.appId && wanted[0] !== scope.appId) return 'asked for another app than this operation\'s';
    if (rows.length > 1) return 'answered more than one app';
    if (rows.some((row) => !isGuid(row.appmoduleid) || lower(row.appmoduleid) !== wanted[0] || typeof row.uniquename !== 'string' || !row.uniquename)) return 'answered an app row that is not the app it asked for';
    return null;
  }
  if (shape === 'definitions') {
    const wanted = new Set(quoted(/uniquename eq '((?:[^']|'')*)'/g, filter));
    const names = new Set();
    const ids = new Set();
    for (const row of rows) {
      if (!isGuid(row.settingdefinitionid)) return 'answered a definition with no id';
      if (typeof row.uniquename !== 'string' || !wanted.has(row.uniquename)) return 'answered a definition it did not ask for';
      if (names.has(row.uniquename) || ids.has(lower(row.settingdefinitionid))) return 'answered one definition twice';
      names.add(row.uniquename);
      ids.add(lower(row.settingdefinitionid));
    }
    for (const row of rows) scope.definitions.set(row.uniquename, lower(row.settingdefinitionid));
    return null;
  }
  if (shape === 'plain' || shape === 'unpublished') {
    const app = guids(/_parentappmoduleid_value eq \{?([0-9a-f-]{36})\}?/gi, filter);
    const defs = new Set(guids(/_settingdefinitionid_value eq \{?([0-9a-f-]{36})\}?/gi, filter));
    if (app.length !== 1 || !defs.size) return 'asked for no single app and setting';
    if (scope.appId && app[0] !== scope.appId) return 'asked for another app than this operation\'s';
    const known = new Set(scope.definitions.values());
    const byDef = new Map();
    for (const row of rows) {
      if (!isGuid(row.appsettingid)) return 'answered a setting row with no id';
      const def = isGuid(row._settingdefinitionid_value) ? lower(row._settingdefinitionid_value) : null;
      if (!def || !defs.has(def) || (known.size && !known.has(def))) return 'answered a setting row of a definition it did not ask for';
      if (row._parentappmoduleid_value !== undefined && (!isGuid(row._parentappmoduleid_value) || lower(row._parentappmoduleid_value) !== app[0])) return 'answered a setting row of another app';
      if (typeof row.value !== 'string') return 'answered a setting value that is not text';
      if (shape === 'unpublished' && row.componentstate !== 0 && row.componentstate !== 1) return 'answered a setting row in a state it cannot place';
      if (byDef.has(def)) return 'answered two rows for one setting';
      byDef.set(def, { id: lower(row.appsettingid), value: row.value, componentstate: row.componentstate });
    }
    // The two projections are read one after the other (plain, then unpublished) for one filter; the pair is judged
    // when the second arrives. Supported pairs per setting, as Dataverse keeps one row per app and setting:
    //   plain only                 a published row whose removal is pending its app publish
    //   unpublished (state 1) only a draft row never published
    //   both, one id, state 0      a published row, with the SAME value in both
    //   both, one id, state 1      a published row with a draft over it
    // Anything else (an unpublished row in state 0 with no published layer, two ids, a state-0 pair of two values) is a
    // shape this build cannot place, so it is unknown, never read as one of the above.
    // (The one-row-per-layer rule is the appsetting alternate key checked by assertThemeIdentityConstraint, over
    // componentstate + overwritetime + parentappmoduleid + settingdefinitionid, read from the table's key metadata;
    // https://learn.microsoft.com/power-apps/developer/data-platform/define-alternate-keys-entity)
    const pairKey = `${app[0]}|${[...defs].sort().join(',')}`;
    if (shape === 'plain') { scope.plain.set(pairKey, byDef); return null; }
    const plain = scope.plain.get(pairKey);
    if (!plain) return null;
    scope.plain.delete(pairKey);
    for (const def of defs) {
      const p = plain.get(def);
      const u = byDef.get(def);
      if (!u) continue;
      if (!p) { if (u.componentstate !== 1) return 'answered an unpublished row with no published layer in a state it cannot place'; continue; }
      if (p.id !== u.id) return 'answered the two layers of one setting with different row ids';
      if (u.componentstate === 0 && p.value !== u.value) return 'answered a published row whose two projections differ';
    }
    return null;
  }
  if (shape === 'resource') {
    const names = quoted(/name eq '((?:[^']|'')*)'/g, filter);
    if (names.length !== 1) return 'asked for no single name';
    const withContent = /,content$/.test(parts.select);
    for (const row of rows) {
      if (typeof row.name !== 'string' || lower(row.name) !== lower(names[0])) return 'answered a resource of another name';
      if (!isGuid(row.webresourceid)) return 'answered a resource with no id';
      if (typeof row.webresourcetype !== 'number' || !Number.isInteger(row.webresourcetype)) return 'answered a resource with no type';
      if (withContent && typeof row.content !== 'string') return 'answered a resource with no content';
    }
    // A web resource name is unique ignoring case, so more than one row cannot be placed (it is not "the first one").
    if (rows.length > 1) return 'answered more than one resource of one name';
    return null;
  }
  if (shape === 'publisher') {
    if (rows.some((row) => !isGuid(row.publisherid))) return 'answered a publisher with no id';
    return null;
  }
  if (shape === 'type') {
    if (rows.length !== 1) return 'answered no single component type';
    const type = rows[0].solutioncomponenttype;
    if (!Number.isInteger(type) || type <= 0 || rows[0].primaryentityname !== 'appsetting') return 'answered a component type it cannot place';
    return null;
  }
  if (shape === 'solution') {
    // Asked by unique name (compared ignoring case, as Dataverse compares it) or by id; either way one solution at most,
    // and every row must be that one: an id-less row, or one of another name, is never "the first row".
    const names = quoted(/uniquename eq '((?:[^']|'')*)'/g, filter);
    const ids = guids(/solutionid eq \{?([0-9a-f-]{36})\}?/gi, filter);
    if (names.length + ids.length !== 1) return 'asked for no single solution';
    for (const row of rows) {
      if (!isGuid(row.solutionid)) return 'answered a solution with no id';
      if (names.length && (typeof row.uniquename !== 'string' || lower(row.uniquename) !== lower(names[0]))) return 'answered a solution it did not ask for';
      if (ids.length && lower(row.solutionid) !== ids[0]) return 'answered a solution it did not ask for';
    }
    if (rows.length > 1) return 'answered more than one solution';
    return null;
  }
  if (shape === 'members') {
    const wanted = new Set(guids(/objectid eq \{?([0-9a-f-]{36})\}?/gi, filter));
    if (!wanted.size || guids(/_solutionid_value eq \{?([0-9a-f-]{36})\}?/gi, filter).length !== 1) return 'asked for no single solution and members';
    for (const row of rows) {
      if (!isGuid(row.objectid) || !wanted.has(lower(row.objectid))) return 'answered a member it did not ask for';
      if (!Number.isInteger(row.componenttype)) return 'answered a member with no component type';
    }
    return null;
  }
  return null;
}

// RetrieveSetting answers one object, not a collection, for the setting named in its path:
//   GET /RetrieveSetting(SettingName='CustomThemeDefinition',AppUniqueName='contoso_app')
//   { "SettingDetail": { "Name": "CustomThemeDefinition", "Value": "\"\"", "DataType": 1 } }
// SettingDetail is { DataType: Edm.Int32, Name: Edm.String, Value: Edm.String }. The setting data types are Number 0,
// String 1 and Boolean 2 (the SDK itself reads 2 as Boolean); both theme settings hold text, so for them only String is
// placed. A detail of ANOTHER setting proves nothing about the one asked for; a Name left out is accepted (the value is
// still the answer to this path), a different one is not. The SDK reads only Value, so this is judged here.
// https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrievesetting
// https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/settingdetail
const SETTING_TYPES = new Set([0, 1, 2]);
const TEXT_SETTINGS = new Set([THEME_SETTING, HEADER_SETTING]);
function judgeSetting(body, path) {
  if (!isObject(body) || !isObject(body.SettingDetail)) return 'answered no setting detail';
  const detail = body.SettingDetail;
  const asked = quoted(/settingname='((?:[^']|'')*)'/gi, path);
  if (asked.length !== 1) return 'asked for no single setting';
  if (detail.Name !== undefined && (typeof detail.Name !== 'string' || lower(detail.Name) !== lower(asked[0]))) return 'answered another setting than the one it asked for';
  if (typeof detail.Value !== 'string') return 'answered a setting value that is not text';
  if (!Number.isInteger(detail.DataType) || !SETTING_TYPES.has(detail.DataType)) return 'answered a setting with no valid data type';
  if (TEXT_SETTINGS.has(asked[0]) && detail.DataType !== 1) return 'answered a theme setting that does not hold text';
  return null;
}

/**
 * The answer the SDK is handed for a GET of `url` that `response` answered, judged for the operation `state`: a read the
 * policy does not judge (not one of its shapes, or not a 2xx answer - a status the SDK reports stays the SDK's) is
 * `response` itself; a judged collection is read to its end through `nextPage(link)` and answered as ONE page with every
 * row and no continuation; a read that cannot be placed throws `incompleteRead`. `partsOf(url)` splits a URL (apiParts).
 * The steps, and the order of the checks, are the ambient guard's `get` (scripts/host/app-theme-reads.js), with one
 * addition: a continuation link must name the collection it pages (pageAfter `samePath`).
 */
async function judgeThemeAnswer(state, url, response, { partsOf, nextPage, makeError }) {
  const parts = partsOf(url);
  const shape = parts ? shapeOf(parts.path, parts.select) : null;
  if (!shape || !succeeded(response)) return response;
  state.reads += 1;
  const fail = (reason) => incompleteRead(state, shape, reason, makeError);
  if (shape === 'setting') {
    const reason = judgeSetting(response.body, parts.path);
    if (reason) throw fail(reason);
    return response;
  }
  const seen = new Set([url]);
  const start = { ...parts, url };
  const rows = [];
  let at = response;
  for (let page = 1; ; page += 1) {
    const body = at && at.body;
    const noRows = pageRowsReason(body);
    if (noRows) throw fail(noRows);
    rows.push(...body.value);
    const after = pageAfter(body, page, seen, start, partsOf, { samePath: true });
    if (after.reason) throw fail(after.reason);
    if (after.next === null) break;
    seen.add(after.next);
    // A later page that ANSWERS a status that is not 2xx latches the scope's incomplete read (LATER_PAGE_FAILED, below), on
    // both routes. Only one whose request REJECTS (it never answers: a dropped connection, a refusal by its scope) is the
    // caller's to handle, with its cause intact, and is NOT latched as incomplete - as the ambient guard does; the explicit
    // route latches the whole logical read as failed instead (noteFailedRead), which nothing read after it recovers. The SDK
    // then answers no rows of this read at all, never a partial set: a read it reports only as a warning (the theme's header
    // logo) leaves the operation to read it again strictly, as downloadAppTheme does; a read it needs fails the operation.
    at = await nextPage(after.next);
    if (!succeeded(at)) throw fail(LATER_PAGE_FAILED);
  }
  const reason = judgeRows(shape, rows, parts, state);
  if (reason) throw fail(reason);
  const body = { ...response.body, value: rows };
  delete body[NEXT_LINK];
  delete body[MORE_RECORDS];
  return { ...response, body };
}

/**
 * judgeThemeAnswer, with a logical read that settled failed noted on `state` (noteFailedRead) before its caller is given the
 * answer or the error: one note per call, whatever its later pages did.
 */
async function judgeNotedThemeAnswer(state, url, response, port) {
  const read = themeReadOf(url, port.partsOf);
  let answer;
  try {
    answer = await judgeThemeAnswer(state, url, response, port);
  } catch (error) {
    noteFailedRead(state, read);
    throw error;
  }
  if (!succeeded(answer)) noteFailedRead(state, read, { status: answer ? answer.status : 0 });
  return answer;
}

module.exports = {
  READ_INCOMPLETE, MAX_PAGES, GUID, THEME_SETTING, HEADER_SETTING, MORE_RECORDS, NEXT_LINK, INCOMPLETE, LATER_PAGE_FAILED,
  isGuid, lower, isObject, createThemeReadState, shapeOf, OPERATION, incompleteRead, apiParts, formParam, partsOfFacts,
  quoted, guids, pageRowsReason, pageAfter, judgeRows, judgeSetting, judgeThemeAnswer, themeReadOf, noteFailedRead, failedReadOf,
  judgeNotedThemeAnswer,
};
