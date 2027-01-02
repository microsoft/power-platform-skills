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
// The create writes every caption in ONE language, so the saved text is compared in that language, and two additions of the platform's own
// are set aside (live-verified; the second and the language of the first in an organization of more than one language):
//   - a `<labels>` that is the FIRST child of a `<tab>` or a `<section>` and holds empty captions only. The service inserts one into a tab
//     or section created without a caption, in the language of the user who is signed in, which need not be the one sent, e.g.
//       sent   <tab id="{...}" name="General" showlabel="true"><columns>...
//       saved  <tab id="{...}" name="General" showlabel="true"><labels><label description="" languagecode="1033" /></labels><columns>...
//   - a caption of a `<cell>` in another language than the one sent. The service adds one when the tile's table has a name there, e.g.
//       sent   <cell ...><labels><label description="Nach Status" languagecode="1031" /></labels>...
//       saved  <cell ...><labels><label description="Nach Status" languagecode="1031" /><label description="Tickets" languagecode="1033" /></labels>...
//     Its text is the service's own, so it cannot be told from a translation a maker typed onto the new tile: that one is set aside too, and
//     so is published with the dashboard. Nothing a maker typed is written over, and what was sent is still what is proved.
// The bundled SDK sends its form XML with no whitespace between tags and no caption on a tab or section it creates bare, so a sent
// body that already holds such an empty caption, or captions with text in more than one language, gives no projection: it is not
// the create this rule was measured on. Every caption in the language sent, a tab's or section's caption with text in any language, and
// every other node counts byte for byte.

const { intentSha256 } = require('../../contract/declared-reconcile.js');
const { readXmlElements } = require('../../codec/strict-xml.js');

const SENT_KEYS = new Set(['formid', 'name', 'description', 'formxml', 'istabletenabled', 'type']);
const EMPTY_CAPTIONS = /^(?:<label description="" languagecode="\d+" ?\/>)+$/;
// One caption as the service writes it, with its language, e.g. `<label description="Tickets" languagecode="1033" />`.
const CAPTION = /^<label description="[^"<]*" languagecode="(\d+)" ?\/>$/;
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

// The first-child `<labels>` of the form XML's tabs and sections that hold empty captions only, as [{ start, end }], or null when it is not
// XML the strict reader accepts.
function containerCaptions(xml) {
  const read = readXmlElements(xml, (n) => n === 'tab' || n === 'section' || n === 'labels', { spans: true });
  if (!read.ok) return null;
  const containers = new Map(read.elements.filter((e) => e.name !== 'labels').map((e) => [startTagEnd(xml, e.start), e]));
  const cut = read.elements.filter((e) => {
    if (e.name !== 'labels' || !/(?:^|\/)(?:tab|section)$/.test(e.path)) return false;
    const owner = containers.get(e.start);
    if (!owner || `${owner.path}/${owner.name}` !== e.path) return false;
    const inner = xml.slice(e.start, e.end).replace(/^<labels>/, '').replace(/<\/labels>$/, '');
    return inner !== xml.slice(e.start, e.end) && EMPTY_CAPTIONS.test(inner);
  });
  return cut.map((e) => ({ start: e.start, end: e.end }));
}

// The captions of the form XML's cells in another language than `lcid`, as [{ start, end }]. One that is not a caption as the service writes it
// (it has content, or another attribute) is not among them, so it counts.
function addedCellCaptions(xml, lcid) {
  const read = readXmlElements(xml, (n) => n === 'label', { spans: true });
  return read.ok ? read.elements.filter((e) => /(?:^|\/)cell\/labels$/.test(e.path)
    && ![undefined, lcid].includes((CAPTION.exec(xml.slice(e.start, e.end)) || [])[1])) : [];
}

// The form XML without what the service adds to a dashboard created with its captions in language `lcid`, or null when it is not XML the strict reader accepts.
function withoutServiceCaptions(xml, lcid) {
  const containers = containerCaptions(xml);
  if (containers === null) return null;
  let out = xml;
  for (const e of [...containers, ...addedCellCaptions(xml, lcid)].sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + out.slice(e.end);
  return out;
}

/** Whether a saved dashboard whose create sent its captions in `lcid` shows a caption the service added in another language. */
function captionedByService(xml, lcid) {
  const own = `languagecode="${lcid}"`;
  return addedCellCaptions(xml, String(lcid)).length > 0 || (containerCaptions(xml) || []).some((e) => xml.slice(e.start, e.end).split(own).join('').includes('languagecode='));
}

// `lcid`: the language a saved row is read in; undefined for the create as sent.
function projection({ name, description, formxml, type, tablet }, lcid) {
  if (typeof name !== 'string' || typeof formxml !== 'string') return null;
  if (description !== undefined && description !== null && typeof description !== 'string') return null;
  if (type !== 0 && type !== '0') return null;
  if (lcid === undefined && (captionLanguages(formxml).size !== 1 || (containerCaptions(formxml) || [1]).length)) return null;
  const xml = lcid === undefined ? formxml : withoutServiceCaptions(formxml, lcid);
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
  const p = projection({ ...body, tablet: body.istabletenabled });
  return p ? { sha256: intentSha256(p), tablet: body.istabletenabled !== undefined } : null;
}

/**
 * The language (LCID) a create sent its captions in, when `saved` (a row read with the root fields and `istabletenabled`) still is what that
 * create sent; else null. `sha256` and `tablet` are the create's (sentDashboardDigest), which says nothing of the language, so each language
 * a caption with text is in is tried: only the one sent can give that digest back. Null too for a row that is not a global standard dashboard
 * (`type` 0, `objecttypecode` "none") or lacks a field the projection needs (missingSavedField).
 */
function savedDashboardLanguage(saved, { sha256, tablet }) {
  if (!saved || typeof saved !== 'object' || saved.type !== 0 || missingSavedField(saved, { tablet }) || saved.objecttypecode !== 'none' || typeof saved.formxml !== 'string') return null;
  for (const lcid of captionLanguages(saved.formxml)) {
    const p = projection({ ...saved, tablet: tablet ? saved.istabletenabled : undefined }, lcid);
    if (p && intentSha256(p) === sha256) return Number(lcid);
  }
  return null;
}

/**
 * Whether a row is published as its create sent it: `lcid` is savedDashboardLanguage of its saved layer (null: it is not that create's), and the
 * rest what readSystemFormPublication answers. Both layers are equal, or equal in everything but the captions the service adds, which the
 * published read words, or leaves out, for the user who reads.
 */
function isPublishedIn({ state, saved, published }, lcid) {
  if (lcid === null || state !== 'differs') return lcid !== null && state === 'equal';
  return ['name', 'description', 'type', 'objecttypecode'].every((k) => saved[k] === published[k]) && typeof published.formxml === 'string'
    && withoutServiceCaptions(published.formxml, String(lcid)) === withoutServiceCaptions(saved.formxml, String(lcid));
}

// The field a saved read lacks that the projection needs, or null: such a read is unreadable, neither drift nor equal.
function missingSavedField(saved, { tablet }) {
  if (tablet && typeof saved.istabletenabled !== 'boolean') return 'istabletenabled';
  return saved.objecttypecode === null || saved.objecttypecode === undefined ? 'objecttypecode' : null;
}

module.exports = { sentDashboardDigest, savedDashboardLanguage, missingSavedField, isPublishedIn, captionedByService };
