'use strict';
// FROZEN ORACLE — do not edit. engine/gates/publish-trim.js from its patterns on, byte for byte as it was before its
// ENTITY_ELEMENT and DASHBOARD_ELEMENT stopped matching the white space around a name with \s* on both sides of a lazy
// [^<]*?, which is cubic in a run of white space inside an element left open. scripts/tests/publish-readers-linear.test.js
// pins its SHA-256 and reads the live trim against it: the same answer for every request, in less work. Kept as a file (not
// read from Git at test time) because CI clones are shallow. Remove it with that test once the old reading is no longer
// worth comparing with.

const { utf8ByteLength } = require('../../../engine/support/utf8.js');
const { readOnce, sameHeaderValue } = require('../../../engine/gates/request-snapshot.js');
const { textOf, withinBudget, PUBLISH_TEXT_BUDGET } = require('../../../engine/gates/publish-request.js');

const ENTITY_ELEMENT = /<entity>\s*([^<]*?)\s*<\/entity>/gi;
const DASHBOARD_ELEMENT = /<dashboard>\s*([^<]*?)\s*<\/dashboard>/gi;
const EMPTY_ELEMENT = /<([A-Za-z_][\w.-]*)(\s[^<>]*)?>\s*<\/\1>|<[A-Za-z_][\w.-]*(\s[^<>]*)?\/>/g;
const EMPTY_ENTITIES = /<entities>\s*<\/entities>/gi;
const EMPTY_DASHBOARDS = /<dashboards>\s*<\/dashboards>/gi;

const nameKey = (text) => String(text).toLowerCase();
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
  let rest = xml;
  for (let before = null; before !== rest;) {
    before = rest;
    rest = rest.replace(EMPTY_ELEMENT, '');
  }
  return rest.trim() !== '';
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

module.exports = { ENTITY_ELEMENT, DASHBOARD_ELEMENT, readRequest, applyTrim, trimCut };
