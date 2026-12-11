'use strict';
// The one rewrite of a request the explicit dispatch facets (engine/gates/dispatch-facets.js) make on the publication
// barrier's word: the trim of a PublishXml that the barrier's ordinary screen makes (host/publication-barrier.js
// `screenPublish`) when something in the run withholds some of the tables or dashboards it publishes. The barrier answers
// a decision, read here as one: `trimCut` reads, from the request the barrier answered, WHICH names it cut, and accepts it
// only when it is exactly this module's own trim of the request the barrier was shown; the facets then build what leaves
// themselves (`applyTrim`) from their own copy of the admitted request. No byte the barrier made, and no object it holds,
// is ever handed to the socket. Anything else the barrier answers in place of the request — another body, another table,
// an added field, another header — is not a trim, and the facets refuse it.
//
// The transformation, exactly as screenPublish makes it (the same expressions, in the same order):
//   1. the payload is the body (text, or bytes read as UTF-8) parsed as JSON, an object whose `ParameterXml` is text;
//   2. every `<entity>name</entity>` whose name is cut, and every `<dashboard>id</dashboard>` whose id is cut, is removed
//      from the ParameterXml (whitespace inside the element is part of it; around it is kept);
//   3. a `<entities>` or `<dashboards>` list left with nothing but whitespace in it is removed;
//   4. what is left must still publish something (screenPublish answers a trim of everything as withheld, not a request);
//   5. the body leaves as `JSON.stringify({ ...payload, ParameterXml })` — the payload's own keys in their order — and a
//      Content-Length the request carried is the new body's UTF-8 byte length; method, URL, every other header and every
//      other property of the request are the admitted ones.
// What was cut is read back from the answer, not taken from the barrier's word: the names the shown ParameterXml lists
// that the trimmed one does not. A trim that cuts nothing, or whose ParameterXml lists a name the shown one does not, is
// not a trim. Names are compared as text lowercased, as the barrier compares them; a barrier that matched more loosely
// (one name in two spellings) and cut only one of them makes an answer this rebuild does not reproduce, so it is refused
// — the fail-closed direction. Only a request the facets read as a POST to PublishXml (engine/gates/publish-request.js
// classify) is ever trimmed: they refuse a trim decision on any other request before asking this module.
//
// Example (a run withholding `contact`):
//   admitted ParameterXml  <importexportxml><entities><entity>account</entity><entity>contact</entity></entities></importexportxml>
//   permitted trim         <importexportxml><entities><entity>account</entity></entities></importexportxml>

const { utf8ByteLength } = require('../support/utf8.js');
const { readOnce, sameHeaderValue } = require('./request-snapshot.js');
const { textOf, withinBudget, PUBLISH_TEXT_BUDGET } = require('./publish-request.js');
const { withoutEmptyElements } = require('./publication-answers.js');

// The same patterns as host/publication-barrier.js (its ENTITY_ELEMENT and DASHBOARD_ELEMENT, the two list expressions of
// screenPublish, and its emptiness reading, publication-answers.js withoutEmptyElements); scripts/tests/gate-pairs-dispatch.test.js
// checks that the barrier's real trims are accepted and that its source still spells them so. A name is taken with the
// white space around it, which nameKey cuts: \s* on both sides of a lazy [^<]*? matched the same names, but in work cubic
// in a run of white space inside an element left open.
const ENTITY_ELEMENT = /<entity>([^<]*)<\/entity>/gi;
const DASHBOARD_ELEMENT = /<dashboard>([^<]*)<\/dashboard>/gi;
const EMPTY_ENTITIES = /<entities>\s*<\/entities>/gi;
const EMPTY_DASHBOARDS = /<dashboards>\s*<\/dashboards>/gi;

const nameKey = (text) => String(text).trim().toLowerCase();
const listed = (xml, re) => new Set(Array.from(xml.matchAll(re), (m) => nameKey(m[1])));
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// A trim is read only within the explicit route's publish budget (publish-request.js withinBudget, which documents its
// units and what counts), checked before anything here parses: the shown body, which the facets checked at ingress
// already, the barrier's answer, and the ParameterXml each carries. Past it the trim is refused — nothing sent — rather
// than the barrier's expressions run over input of any size. leave-loop.js closedRequest reads the answer within it too.
const TRIM_BODY_LIMIT = PUBLISH_TEXT_BUDGET;

/**
 * `req` read once into a plain object: each own enumerable property read exactly once, its headers (readOnce) too — so a
 * getter or a Proxy answers one value, the one that is checked and the one that leaves. Null for a non-object.
 */
function readRequest(req) {
  if (req === null || typeof req !== 'object') return null;
  const out = {};
  for (const k of Object.keys(req)) out[k] = k === 'headers' ? readOnce(req[k]) : req[k];
  if (!own(out, 'headers')) out.headers = {};
  return out;
}

// The payload of a PublishXml body (text, or bytes read as UTF-8), or null.
function payloadOf(body) {
  const text = textOf(body);
  if (typeof text !== 'string') return null;
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    return null;
  }
  return payload && typeof payload === 'object' && !Array.isArray(payload) && typeof payload.ParameterXml === 'string' ? payload : null;
}

// Whether `rest` (a trimmed ParameterXml) still publishes something: screenPublish's emptiness test.
function publishesSomething(xml) {
  return withoutEmptyElements(xml).trim() !== '';
}

/**
 * `master` (a request the facets keep: frozen, its headers frozen) trimmed of `cut` ({ tables, dashboards }: Sets of
 * lowercased names), as screenPublish trims it (see the head of this module): a new plain object with every property of
 * `master`, a fresh frozen copy of its headers with any Content-Length the new body's UTF-8 byte length, and the new body
 * text. Null when its body is not a PublishXml payload, or when nothing would be left to publish.
 */
function applyTrim(master, cut) {
  const payload = payloadOf(master.body);
  if (!payload) return null;
  const xml = payload.ParameterXml
    .replace(ENTITY_ELEMENT, (whole, name) => (cut.tables.has(nameKey(name)) ? '' : whole))
    .replace(DASHBOARD_ELEMENT, (whole, id) => (cut.dashboards.has(nameKey(id)) ? '' : whole))
    .replace(EMPTY_ENTITIES, '')
    .replace(EMPTY_DASHBOARDS, '');
  if (!publishesSomething(xml)) return null;
  const body = JSON.stringify({ ...payload, ParameterXml: xml });
  const length = String(utf8ByteLength(body));
  const headers = {};
  for (const k of Object.keys(master.headers)) headers[k] = k.toLowerCase() === 'content-length' ? length : master.headers[k];
  return { ...master, headers: Object.freeze(headers), body };
}

/**
 * What `now` (the barrier's answer, read once by readRequest) cut from `shown` (the frozen request the barrier was shown),
 * as { tables, dashboards } — when `now` is exactly applyTrim(shown, that cut) and the cut is not empty; otherwise null.
 * See the head of this module for the rule.
 */
function trimCut(shown, now) {
  if (!now || now === shown) return null;
  const keys = Object.keys(now).sort();
  const was = Object.keys(shown).sort();
  if (keys.length !== was.length || keys.some((k, i) => k !== was[i])) return null;
  for (const k of keys) if (k !== 'headers' && k !== 'body' && now[k] !== shown[k]) return null;
  const shownText = textOf(shown.body);
  if (!withinBudget(shownText) || !withinBudget(now.body)) return null;
  const payload = payloadOf(shownText);
  const trimmed = payloadOf(now.body);
  if (!payload || !trimmed || !withinBudget(payload.ParameterXml) || !withinBudget(trimmed.ParameterXml)) return null;
  const lost = (re) => {
    const before = listed(payload.ParameterXml, re);
    const after = listed(trimmed.ParameterXml, re);
    for (const n of after) if (!before.has(n)) return null;
    return new Set([...before].filter((n) => !after.has(n)));
  };
  const cut = { tables: lost(ENTITY_ELEMENT), dashboards: lost(DASHBOARD_ELEMENT) };
  if (!cut.tables || !cut.dashboards || (!cut.tables.size && !cut.dashboards.size)) return null;
  let built;
  try {
    built = applyTrim(shown, cut);
  } catch {
    return null;
  }
  if (!built || now.body !== built.body) return null;
  const names = Object.keys(now.headers).sort();
  const shownNames = Object.keys(built.headers).sort();
  if (names.length !== shownNames.length || names.some((k, i) => k !== shownNames[i])) return null;
  for (const k of names) if (!sameHeaderValue(now.headers[k], built.headers[k])) return null;
  return cut;
}

module.exports = { readRequest, applyTrim, trimCut, TRIM_BODY_LIMIT };
