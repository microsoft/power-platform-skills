'use strict';
// What an entry approves, in one place: the digest of its content, the identity of its request on the wire, the
// headers that change what it does, the conflict scopes it holds (derived here from its operation and payload, never
// taken from a caller), and the substitution of slot values a later stage needs.

const { sha256Hex } = require('../support/sha256.js');
const { canonicalJson, normalizeGuid } = require('../contract/canonical.js');

const isBytes = (body) => body instanceof Uint8Array;
const bodyObject = (body) => {
  if (isBytes(body)) return null;
  if (body && typeof body === 'object') return body;
  if (typeof body === 'string' && /^\s*[{[]/.test(body)) { try { return JSON.parse(body); } catch { return null; } }
  return null;
};
/** The digest an entry approves: raw bytes as they are, JSON as canonical JSON, other text as it is. */
const digestOf = (body) => (isBytes(body) ? sha256Hex(body) : sha256Hex(typeof body === 'string' ? body : canonicalJson(body === undefined ? null : body)));
/** The digest of a payload as it goes out: a JSON text is compared by its parsed value (key order is not content).
 * An empty payload is no payload: a `$batch` part without a body (an SDK's DELETE) parses as '' — the bytes still go
 * out as written; only the comparison treats '' as the absent content a DELETE entry approves. */
const payloadDigest = (body) => {
  if (body === undefined || body === '' || (isBytes(body) && body.length === 0)) return null;
  const obj = bodyObject(body);
  return digestOf(obj || body);
};

/**
 * A request's identity after the API root: the path lower-cased with GUIDs normalized, and every query parameter that
 * can name a target, sorted: `/savedqueries`, `/systemforms(<id>)`, `/accounts(<id>)/contact_customer_accounts/$ref?
 * $id=/contacts(<id>)`. Only `$select` and `$expand` are dropped: they shape the answer, not what is written. A `$id`
 * names a row by URL (absolute or relative), so it is normalized like a path; other values are compared exactly.
 */
function pathOf(apiUrl, url) {
  const u = String(url);
  // The service answers every Web API version under one origin (`…/api/data/v9.0/…` and `…/v9.2/…` name the same row),
  // and the SDK addresses v9.0 while the journal may be configured with v9.2, so a same-origin URL of any version is
  // the same path. Another origin keeps its full URL and so never matches an entry.
  const root = apiUrl.replace(/\/v\d+\.\d+\/?$/i, '');
  let rel = u;
  if (u.toLowerCase().startsWith(apiUrl.toLowerCase())) rel = u.slice(apiUrl.length);
  else if (u.toLowerCase().startsWith(`${root.toLowerCase()}/v`)) {
    const v = /^\/v\d+\.\d+(?=[/?]|$)/i.exec(u.slice(root.length));
    if (v) rel = u.slice(root.length + v[0].length);
  }
  const at = rel.indexOf('?');
  const bare = at === -1 ? rel : rel.slice(0, at);
  const norm = (p) => `${p.startsWith('/') || /^https?:/i.test(p) ? '' : '/'}${p}`.toLowerCase().replace(/\{?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}?/g, (m) => normalizeGuid(m));
  if (at === -1) return norm(bare);
  const decode = (s) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; } };
  const params = rel.slice(at + 1).split('&').filter(Boolean).map((kv) => {
    const eq = kv.indexOf('=');
    const k = decode(eq === -1 ? kv : kv.slice(0, eq)).toLowerCase();
    const v = eq === -1 ? '' : decode(kv.slice(eq + 1));
    return [k, k === '$id' ? pathOf(apiUrl, v) : v];
  }).filter(([k]) => k !== '$select' && k !== '$expand').sort((a, b) => (a[0] + a[1] < b[0] + b[1] ? -1 : 1));
  return params.length ? `${norm(bare)}?${params.map(([k, v]) => `${k}=${v}`).join('&')}` : norm(bare);
}
/** The path part of an identity (no query): what a receipt's target and a recovery read address. */
const barePath = (identity) => identity.split('?')[0];

/**
 * The headers that change what a write does, so they are part of what was approved: the target's precondition, the
 * solution a component is created in, label merging, and the switches that skip server logic. Credentials, tracing
 * and answer-shaping headers (`Prefer`, `Accept`) are not: they change nothing the write leaves behind.
 * See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/compose-http-requests-handle-errors#http-headers
 */
const EFFECT_HEADERS = Object.freeze(['if-match', 'if-none-match', 'mscrm.solutionuniquename', 'mscrm.mergelabels', 'mscrm.bypasscustompluginexecution', 'mscrm.bypassbusinesslogicexecution', 'mscrm.suppressduplicatedetection']);
/** The effect-bearing headers of a request, names lower-cased: `{ 'if-match': 'W/"7"', 'mscrm.solutionuniquename': 's1' }`. */
function effectHeadersOf(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) {
    const name = k.toLowerCase();
    if (EFFECT_HEADERS.includes(name) && v !== undefined && v !== null) out[name] = String(v);
  }
  return out;
}
/** The effect-bearing headers an entry approved: its `headers` and, when it names one, its target's `If-Match`. */
function approvedHeadersOf(request) {
  const out = effectHeadersOf(request.headers);
  if (request.ifMatch !== undefined && request.ifMatch !== null) out['if-match'] = String(request.ifMatch);
  return out;
}

/** The request digest: the canonical projection of what goes out (credentials excluded) — recorded with completion. */
const requestDigestOf = (apiUrl, method, url, headers, body) => sha256Hex(canonicalJson([String(method).toUpperCase(), pathOf(apiUrl, url), effectHeadersOf(headers), payloadDigest(body)]));
/** The same projection of an approved entry: equal to the request digest of the request that may send it. */
const approvedRequestDigestOf = (apiUrl, request) => sha256Hex(canonicalJson([String(request.method).toUpperCase(), pathOf(apiUrl, request.path), approvedHeadersOf(request), request.bodyDigest || null]));

// ---- conflict scopes ----
const lc = (s) => String(s).toLowerCase();
const TABLE_FIELDS = ['objecttypecode', 'returnedtypecode', 'primaryentitytypecode'];

/**
 * The table a draft write is on, from what the entry carries: the logical name in its path
 * (`/EntityDefinitions(LogicalName='cr0f_item')/Attributes`), the schema name of a table it creates, the table column
 * of its payload (a form's `objecttypecode`, a view's `returnedtypecode`, a chart's `primaryentitytypecode`), or, for a
 * write whose request names none of these (an update of a form by id), the table the plan says the target is on.
 * Every source present must agree; none at all is refused.
 */
function tablesOf(entry, kind, body) {
  const found = new Set();
  const r = entry.request;
  const byPath = /entitydefinitions\(logicalname='([^']+)'\)/i.exec(String(r.path));
  if (byPath) found.add(lc(byPath[1]));
  if (kind.ends) return [r.table, r.relatedTable].map((x) => (typeof x === 'string' && x ? lc(x) : null));
  if (kind.kind === 'table.create' && r.name) found.add(lc(r.name));
  const obj = bodyObject(body);
  for (const f of [...TABLE_FIELDS, ...(kind.tables || [])]) if (obj && typeof obj[f] === 'string' && obj[f]) found.add(lc(obj[f]));
  if (r.table) found.add(lc(r.table));
  return [...found];
}

// The components a PublishXml can name, by the element that lists them and the scope each holds. A component named
// by id is written `{<guid>}` or `<guid>`; a choice by its unique name.
const PUBLISHABLE = {
  entities: ['entity', 'table'], appmodules: ['appmodule', 'app'], webresources: ['webresource', 'webresource'],
  sitemaps: ['sitemap', 'sitemap'], optionsets: ['optionset', 'choice'], dashboards: ['dashboard', 'dashboard'],
};
/**
 * Every component a publish names in its `ParameterXml`, parsed completely:
 *   <importexportxml><entities><entity>cr0f_item</entity></entities><webresources><webresource>{<guid>}</webresource></webresources></importexportxml>
 * Any element this engine does not know (ribbons, a stray attribute, text between lists) is refused rather than
 * skipped: a publish that holds only the part it recognised could change a component another run holds.
 */
function publishedOf(body) {
  const obj = bodyObject(body);
  const xml = String((obj && obj.ParameterXml) || '').trim();
  const fail = (what) => { throw Object.assign(new Error(`publishes ${what}, which this engine cannot name`), { why: 'publish-unsupported' }); };
  const root = /^<importexportxml>([\s\S]*)<\/importexportxml>$/.exec(xml);
  if (!root) fail('a ParameterXml that is not one <importexportxml> element');
  const out = [];
  let rest = root[1].trim();
  while (rest) {
    const list = /^<([a-z]+)>([\s\S]*?)<\/\1>\s*/.exec(rest);
    if (!list || !PUBLISHABLE[list[1]]) fail(`<${(/^<([^\s>/]+)/.exec(rest) || [])[1] || rest.slice(0, 20)}>`);
    const [item, scope] = PUBLISHABLE[list[1]];
    let inner = list[2].trim();
    while (inner) {
      const m = new RegExp(`^<${item}>\\s*([^<\\s]+)\\s*</${item}>\\s*`).exec(inner);
      if (!m) fail(`<${list[1]}> holding something other than <${item}> elements`);
      out.push(`${scope}:${lc(m[1].replace(/[{}]/g, ''))}`);
      inner = inner.slice(m[0].length);
    }
    rest = rest.slice(list[0].length);
  }
  return out;
}

const ENVIRONMENT_SCOPE = 'environment:publish-all';

/**
 * The component a write to no table names: a choice by its unique name (the service chooses its id), anything else by
 * its id — the client-chosen id of a create, or the key in the path of an update or delete (`/appmodules(<id>)`).
 */
function componentOf(r, kind, body) {
  const byPath = /\(([^)]+)\)/.exec(String(r.path));
  const obj = bodyObject(body);
  const v = kind.componentField ? obj && obj[kind.componentField] : kind.component === 'choice' ? r.name : r.id || (byPath && byPath[1]);
  if (typeof v !== 'string' || !v) throw Object.assign(new Error(`names no ${kind.component} it writes (${kind.component === 'choice' ? 'its unique name' : 'its id'})`), { why: 'no-component' });
  return lc(v.replace(/[{}'"]/g, ''));
}

/**
 * The conflict scopes of an entry, derived: the run's solution (and any solution the request routes into), the table
 * of a draft write, the tables and apps of a publish, the environment for a publish of everything, and the component a
 * write to no table changes (`choice:<name>`, `webresource:<id>`, `app:<id>`, `sitemap:<id>`, `publisher:<id>`): two
 * solutions can share one such component, so the solution scope alone would not exclude them. Throws (with the reason)
 * when the entry does not carry what its kind needs to derive them.
 */
function scopesOf(entry, kind, solution, body) {
  const out = new Set([`solution:${lc(solution)}`]);
  const h = effectHeadersOf(entry.request.headers);
  if (h['mscrm.solutionuniquename']) out.add(`solution:${lc(h['mscrm.solutionuniquename'])}`);
  if (kind.subject === 'table') {
    const t = tablesOf(entry, kind, body);
    // A relationship is on two tables (`kind.tables` names the payload fields): it holds both.
    if (kind.ends) {
      if (t.some((x) => !x)) throw Object.assign(new Error('names the table at each of its ends (request.table and request.relatedTable)'), { why: 'no-table' });
      t.forEach((x) => out.add(`table:${x}`));
    } else if (kind.tables && t.length) t.forEach((x) => out.add(`table:${x}`));
    else if (t.length !== 1) throw Object.assign(new Error(t.length ? `names more than one table (${t.join(', ')})` : 'names no table it is written on'), { why: t.length ? 'tables-disagree' : 'no-table' });
    else out.add(`table:${t[0]}`);
  } else if (kind.subject === 'publish') {
    const p = publishedOf(body);
    if (!p.length) throw Object.assign(new Error('publishes nothing this engine can name (its ParameterXml names no component)'), { why: 'no-publish-scope' });
    p.forEach((s) => out.add(s));
  } else if (kind.subject === 'environment') out.add(ENVIRONMENT_SCOPE);
  else if (kind.subject === 'solution' && kind.solutionField) {
    const obj = bodyObject(body);
    const named = obj && obj[kind.solutionField];
    if (typeof named !== 'string' || !named) throw Object.assign(new Error(`names no solution it changes (${kind.solutionField})`), { why: 'no-solution' });
    out.add(`solution:${lc(named)}`);
  } else if (kind.subject === 'solution' && entry.request.name) out.add(`solution:${lc(entry.request.name)}`);
  if (kind.component) out.add(`${kind.component}:${componentOf(entry.request, kind, body)}`);
  return [...out].sort();
}

// ---- slots ----
const SLOT_TEXT = /\{\{slot:([a-z0-9_.-]+)\}\}/gi;
/** The names of the slots a value refers to: `{{slot:name}}` inside a text, or `{ "$slot": "name" }` as a value. */
function slotsIn(value, out = new Set()) {
  if (typeof value === 'string') for (const m of value.matchAll(SLOT_TEXT)) out.add(m[1]);
  else if (Array.isArray(value)) value.forEach((v) => slotsIn(v, out));
  else if (value && typeof value === 'object') {
    if (typeof value.$slot === 'string' && Object.keys(value).length === 1) out.add(value.$slot);
    else Object.values(value).forEach((v) => slotsIn(v, out));
  }
  return out;
}
/** `value` with every slot reference replaced by its resolved value (`values[name]`); a missing value throws. */
function fillSlots(value, values) {
  const get = (name) => {
    if (!Object.prototype.hasOwnProperty.call(values, name)) throw Object.assign(new Error(`slot ${name} has no value yet`), { slot: name });
    return values[name];
  };
  if (typeof value === 'string') return value.replace(SLOT_TEXT, (m, name) => String(get(name)));
  if (Array.isArray(value)) return value.map((v) => fillSlots(v, values));
  if (value && typeof value === 'object') {
    if (typeof value.$slot === 'string' && Object.keys(value).length === 1) return get(value.$slot);
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fillSlots(v, values)]));
  }
  return value;
}

/** A plain deep copy, frozen: what was admitted cannot be changed through a reference a caller still holds. */
function frozenCopy(value) {
  if (value === undefined) return undefined;
  const freeze = (o) => {
    if (o && typeof o === 'object' && !Object.isFrozen(o)) {
      Object.freeze(o);
      Object.values(o).forEach(freeze);
    }
    return o;
  };
  return freeze(JSON.parse(JSON.stringify(value)));
}
/** A snapshot of a payload before any wait: bytes copied, an object deep-copied, text kept (it cannot change). */
// An owned copy of request bytes, whatever subclass was passed: a Node Buffer is a Uint8Array whose slice() SHARES its
// storage, so a caller changing its buffer after the approval was matched would change what is sent. The typed-array
// constructor always copies.
const snapshotBody = (body) => (isBytes(body) ? new Uint8Array(body) : body && typeof body === 'object' ? JSON.parse(JSON.stringify(body)) : body);

module.exports = {
  isBytes, bodyObject, digestOf, payloadDigest, pathOf, barePath,
  EFFECT_HEADERS, effectHeadersOf, approvedHeadersOf, requestDigestOf, approvedRequestDigestOf,
  scopesOf, publishedOf, ENVIRONMENT_SCOPE, slotsIn, fillSlots, frozenCopy, snapshotBody,
};
