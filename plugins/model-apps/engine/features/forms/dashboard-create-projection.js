'use strict';

// dashboard-create-projection.js - the digest a plain dashboard create is remembered by, and the same digest of the saved row
// read later, so that a build can tell whether the saved dashboard still holds exactly what its own create sent
// (scripts/host/dashboard-plain-publication.js). It is the second condition of that build's publish, never its licence: the
// licence is the receipt written before the create was sent.
//
// The create the build sends (the bundled SDK's push of a new dashboard), as the transport carries it:
//   POST /systemforms?$select=formid
//   { "name": "Ops", "description": "", "formxml": "<form><tabs><tab ...>...</tab></tabs></form>", "istabletenabled": false, "type": "0", "formid": "<id>" }
// The saved row, read with RetrieveUnpublished and the root fields (systemform-published.js, `{ rootFields: true, tablet: true }`):
//   { "formid": "<id>", "name": "Ops", "description": "", "formxml": "<form>...", "type": 0, "objecttypecode": "none", "istabletenabled": false }
//
// What the projection holds, and how each field is normalised (the same on both sides):
//   name, formxml       exact text;
//   description         missing, null and '' are one value, '' (the service may answer null for an empty one);
//   type                0 or "0" is 0; any other value gives no projection (null): only a standard dashboard is settled;
//   istabletenabled     projected only when the create sent it, and then only a boolean; the saved value must be the same boolean.
// A create that sends any other key gives no projection. Fields the create does not send, and fields neither read returns, are
// NOT covered: a change to one of them is not seen here. A saved read that lacks a field the projection needs - `istabletenabled`
// when the create sent it, or `objecttypecode` - proves nothing either way (missingSavedField): no recording shows the service
// answering a global dashboard's `objecttypecode` as anything but "none", so a missing or null one is not taken for it.
// The one change of the platform's own that is set aside: in the SAVED text, a `<labels>` that is the FIRST child of a `<tab>` or a
// `<section>` and holds exactly one empty caption in the one language every caption with text is in - the service inserts one into
// a tab or section created without a caption (live-verified on 9.2.26115.1), e.g.
//   sent   <tab id="{...}" name="General" showlabel="true"><columns>...
//   saved  <tab id="{...}" name="General" showlabel="true"><labels><label description="" languagecode="1033" /></labels><columns>...
// The bundled SDK sends its form XML with no whitespace between tags and no caption on a tab or section it creates bare, so a sent
// body that already holds such an empty caption, or captions with text in more than one language, gives no projection: it is not
// the create this rule was measured on. Every caption with text, every translation and every other node counts byte for byte; an
// empty caption in another language than the inserted one is not set aside. A saved read that carries a second-language caption the
// create did not send (an organization with that language provisioned) differs, so such a dashboard is never settled.

const { intentSha256 } = require('../../contract/declared-reconcile.js');
const { readXmlElements } = require('../../codec/strict-xml.js');

const SENT_KEYS = new Set(['formid', 'name', 'description', 'formxml', 'istabletenabled', 'type']);
const EMPTY_CAPTION = /^<label description="" languagecode="(\d+)" ?\/>$/;
const attribute = (tag, name) => (new RegExp(`\\s${name}="([^"]*)"`).exec(tag) || [])[1];
// The languages of the captions with text, e.g. `<label description="Status" languagecode="1033" />` gives "1033".
const captionLanguages = (xml) => new Set([...xml.matchAll(/<label\b[^>]*>/g)].filter((m) => attribute(m[0], 'description')).map((m) => attribute(m[0], 'languagecode')));

// The end of an element's start tag: the first '>' outside a quoted attribute value.
function startTagEnd(xml, at) {
  let quote = null;
  for (let i = at; i < xml.length; i += 1) {
    const c = xml[i];
    if (quote) { if (c === quote) quote = null; } else if (c === '"' || c === "'") quote = c; else if (c === '>') return i + 1;
  }
  return -1;
}

// The empty first-child container captions of the form XML, as [{ start, end, lcid }], or null when it is not XML the strict reader accepts.
function containerCaptions(xml) {
  const read = readXmlElements(xml, (n) => n === 'tab' || n === 'section' || n === 'labels', { spans: true });
  if (!read.ok) return null;
  const containers = new Map(read.elements.filter((e) => e.name !== 'labels').map((e) => [startTagEnd(xml, e.start), e]));
  const cut = read.elements.filter((e) => {
    if (e.name !== 'labels' || !/(?:^|\/)(?:tab|section)$/.test(e.path)) return false;
    const owner = containers.get(e.start);
    if (!owner || `${owner.path}/${owner.name}` !== e.path) return false;
    const inner = xml.slice(e.start, e.end).replace(/^<labels>/, '').replace(/<\/labels>$/, '');
    return inner !== xml.slice(e.start, e.end) && EMPTY_CAPTION.test(inner);
  });
  return cut.map((e) => ({ start: e.start, end: e.end, lcid: EMPTY_CAPTION.exec(xml.slice(e.start, e.end).replace(/^<labels>/, '').replace(/<\/labels>$/, ''))[1] }));
}

// The form XML without the empty first-child container captions in language `lcid`, or null when it is not XML the strict reader accepts.
function withoutInsertedContainerCaptions(xml, lcid) {
  const cut = containerCaptions(xml);
  if (cut === null) return null;
  let out = xml;
  for (const e of cut.filter((c) => c.lcid === String(lcid)).sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + out.slice(e.end);
  return out;
}

function projection({ name, description, formxml, type, tablet }, side) {
  if (typeof name !== 'string' || typeof formxml !== 'string') return null;
  if (description !== undefined && description !== null && typeof description !== 'string') return null;
  if (type !== 0 && type !== '0') return null;
  const languages = captionLanguages(formxml);
  if (side === 'sent' && (languages.size !== 1 || (containerCaptions(formxml) || [1]).length)) return null;
  const xml = side === 'sent' || languages.size !== 1 ? formxml : withoutInsertedContainerCaptions(formxml, [...languages][0]);
  if (xml === null) return null;
  return { name, description: description || '', formxml: xml, type: 0, ...(tablet === undefined ? {} : { istabletenabled: tablet }) };
}

/**
 * The digest of a create body as sent: { sha256, tablet } (`tablet` whether `istabletenabled` was sent, which the saved digest
 * must be taken with), or null when the body gives no projection (another key, another type, a field of the wrong kind).
 */
function sentDashboardDigest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((k) => !SENT_KEYS.has(k))) return null;
  if (body.istabletenabled !== undefined && typeof body.istabletenabled !== 'boolean') return null;
  const p = projection({ ...body, tablet: body.istabletenabled }, 'sent');
  return p ? { sha256: intentSha256(p), tablet: body.istabletenabled !== undefined } : null;
}

/**
 * The same digest of a saved row (read with the root fields and `istabletenabled`), or null when the row is not a global standard
 * dashboard (`type` 0, `objecttypecode` "none") or lacks a field the projection needs (missingSavedField).
 */
function savedDashboardDigest(saved, { tablet }) {
  if (!saved || typeof saved !== 'object' || missingSavedField(saved, { tablet }) || saved.objecttypecode !== 'none') return null;
  const p = projection({ ...saved, tablet: tablet ? saved.istabletenabled : undefined }, 'saved');
  return p ? intentSha256(p) : null;
}

// The field a saved read lacks that the projection needs, or null: such a read is unreadable, neither drift nor equal.
function missingSavedField(saved, { tablet }) {
  if (tablet && typeof saved.istabletenabled !== 'boolean') return 'istabletenabled';
  return saved.objecttypecode === null || saved.objecttypecode === undefined ? 'objecttypecode' : null;
}

module.exports = { sentDashboardDigest, savedDashboardDigest, missingSavedField, withoutInsertedContainerCaptions };
