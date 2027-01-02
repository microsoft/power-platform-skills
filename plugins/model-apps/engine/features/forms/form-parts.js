'use strict';
// The parts of a form that a maker sees and a build can lose: its fields, sub-grids, quick views and event handlers. What each is known by, which
// of them an App Spec asks for and which a form's XML holds. Verify (verify/form-content-checks.js) reads the form, and what a build sent for it (form-writes.js), with the one
// reader here, so the two cannot mean different things by one part. Pure.

const { compileFormIntent, formFieldLogicals, isNonFieldControl, eventHandlerKey } = require('./artifact-intent.js');
const { readXmlElements } = require('../../codec/strict-xml.js');
const { childRelationshipsFor, subgridRelationshipName } = require('../../contract/app-spec.js');

const QUICK_VIEW_CLASS_ID = '5C5600E0-1D6E-4205-A272-BE80DA87FD42'; // the SDK's ControlClassIds, as build/writer/common.js pins them
const SUBGRID_CLASS_ID = 'E7A81278-8635-4D9E-8D4D-59480B391C5B';
const EVENTS = new Set(['onload', 'onsave', 'onchange']);

const lc = (value) => String(value === undefined || value === null ? '' : value).toLowerCase();
const classIdOf = (control) => String((control && control.classId) || '').replace(/[{}]/g, '').trim().toUpperCase();

// What a part is known by: a field by its column, a sub-grid by its relationship (a form has one for each), a quick view by the lookup it shows, a
// handler as artifact-intent.js eventHandlerKey says.
const KEY = Object.freeze({
  field: (column) => `field:${lc(column)}`,
  grid: (relationshipName) => `grid:${lc(relationshipName)}`,
  quickView: (lookup) => `quickview:${lc(lookup)}`,
  handler: (key) => `handler:${key}`,
});

// The key of one control as { classId, fieldName, relationshipName }, or null for one that is none of these parts (the timeline, a web resource). A
// quick view carries its lookup as the field's name and is not that field.
function controlKey({ classId, fieldName, relationshipName }) {
  const kind = classIdOf({ classId });
  if (kind === SUBGRID_CLASS_ID) return relationshipName ? KEY.grid(relationshipName) : null;
  if (kind === QUICK_VIEW_CLASS_ID) return fieldName ? KEY.quickView(fieldName) : null;
  return fieldName && !isNonFieldControl({ classId }) ? KEY.field(fieldName) : null;
}

const READ = new Set(['form', 'control', 'relationshipname', 'quickforms', 'quickformid', 'event', 'handler']);
const GUID = /^\{?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\}?$/i;
const TEXT_OF = new Set(['relationshipname', 'quickforms', 'quickformid']);

// The parts a FormXML document holds: { ok: true, keys, quickViews: Map(lookup -> Set(form ids)), off }, or { ok: false, why }. `off`: the keys of the
// handlers that are on it only switched off, `<Handler ... enabled="false" />` (an XML boolean, so "0" too). Read with the one strict
// reader, so that what stands in a comment or a quoted value is never an element. The body, the header and the footer all count. E.g.
//   <form>...<cell id="{..}"><control id="new_cost" classid="{..}" datafieldname="new_cost" /></cell>...
//     <control id="Tasks" classid="{E7A81278-...}"><parameters><RelationshipName>new_ticket_new_task</RelationshipName>...</parameters></control>
//     <control id="card" classid="{5C5600E0-...}" datafieldname="new_taskid"><parameters><QuickForms>&lt;QuickFormIds&gt;&lt;QuickFormId
//       entityname="new_task"&gt;1111...&lt;/QuickFormId&gt;&lt;/QuickFormIds&gt;</QuickForms></parameters></control>
//   <events><event name="onchange" attribute="new_cost"><Handlers><Handler functionName="App.sum" libraryName="new_app.js" .../></Handlers></event></events>
// A <QuickForms> holds its list as text, which is a document of its own; one that holds it as elements is read too. The name of a relationship and the ids are
// the text an XML parser answers, so a character reference, a CDATA section or a comment in one changes nothing.
// Two sibling events have the same path, so a handler belongs to the event whose span it is in, and a parameter to the control it is in.
function readFormParts(xml) {
  const read = readXmlElements(xml, (name) => READ.has(name.toLowerCase()), { spans: true, text: (name) => TEXT_OF.has(name.toLowerCase()) });
  if (!read.ok) return { ok: false, why: 'its form XML could not be read as one document' };
  const [root] = read.elements;
  if (!root || root.name.toLowerCase() !== 'form' || root.path !== '') return { ok: false, why: 'the answer holds no form' };
  const found = [];
  const quickViews = new Map();
  const running = new Set();
  const off = new Set();
  const attr = (element, name) => element.attrs[Object.keys(element.attrs).find((key) => key.toLowerCase() === name)];
  let control = null;
  let event = null;
  const shows = (id) => {
    const lookup = control.fieldName.toLowerCase();
    if (!quickViews.has(lookup)) quickViews.set(lookup, new Set());
    if (GUID.test(id.trim())) quickViews.get(lookup).add(lc(id).trim().replace(/[{}]/g, ''));
  };
  const close = () => {
    const key = control && controlKey(control);
    if (key) found.push(key);
    control = null;
  };
  for (const element of read.elements) {
    if (control && element.start >= control.end) close();
    if (event && element.start >= event.end) event = null;
    const name = element.name.toLowerCase();
    if (name === 'control' && /(?:^|\/)cell$/i.test(element.path)) {
      close();
      // The fields the process bar repeats in the header (`header_process_<column>`) come and go with the flow: they are not the form's.
      const own = !/^header_process_/i.test(attr(element, 'id') || '');
      control = { end: element.end, classId: attr(element, 'classid'), fieldName: own ? attr(element, 'datafieldname') : undefined };
    } else if (name === 'relationshipname' && control) control.relationshipName = element.text.trim();
    else if (name === 'quickforms' && control && control.fieldName) {
      const list = /^\s*</.test(element.text) ? readXmlElements(element.text.trim(), (inner) => inner.toLowerCase() === 'quickformid', { text: () => true }) : { ok: true, elements: [] };
      for (const { text } of list.ok ? list.elements : []) shows(text);
    } else if (name === 'quickformid' && control && control.fieldName) shows(element.text);
    else if (name === 'event') event = { end: element.end, name: attr(element, 'name'), attribute: attr(element, 'attribute') };
    else if (name === 'handler' && event) {
      const key = KEY.handler(eventHandlerKey({ event: event.name, attribute: event.attribute, function: attr(element, 'functionname'), library: attr(element, 'libraryname') }));
      found.push(key);
      (/^\s*(?:false|0)\s*$/i.test(attr(element, 'enabled') || '') ? off : running).add(key);
    }
  }
  close();
  for (const key of running) off.delete(key); // one that stands there twice runs if either does
  return { ok: true, keys: new Set(found), quickViews, off };
}

// The fields the build places on a form with an automatic layout: the compiler's own list, so what it leaves out on purpose is not asked for. None for a
// layout it cannot read, which only a spec that was never validated has.
function automaticFields(spec, form) {
  try { return formFieldLogicals(compileFormIntent(spec, form)); } catch { return []; }
}

/**
 * What the spec asks for on one form, each as { key, what, named, ... }. `named`: the spec names the part itself. Not named are a sub-grid only
 * `autoSubgrids` adds, and the fields of an automatic layout, which the build chooses. The fields of a layout with `tabs` are not listed: their own
 * check (form-topology) holds them to their sections.
 */
function partsOfSpec(spec, form) {
  const out = [];
  const grid = (sg, named) => {
    const relationshipName = sg && sg.childEntity && subgridRelationshipName(spec, form.entity, sg.childEntity);
    if (relationshipName) out.push({ key: KEY.grid(relationshipName), what: `the sub-grid of ${lc(sg.childEntity)}`, named, subgrid: sg });
  };
  const stated = form.subgrids || [];
  for (const sg of stated) grid(sg, true);
  if (form.autoSubgrids) for (const sg of childRelationshipsFor(spec, form.entity)) if (!stated.some((own) => own && lc(own.childEntity) === lc(sg.childEntity))) grid(sg, false);
  for (const qv of form.quickViews || []) if (qv && qv.lookup && qv.targetEntity && qv.form) out.push({ key: KEY.quickView(qv.lookup), what: `the quick view on ${lc(qv.lookup)}`, named: true, quickView: qv });
  for (const ev of form.events || []) {
    if (!ev || !EVENTS.has(ev.event) || !ev.library || !ev.function) continue;
    out.push({ key: KEY.handler(eventHandlerKey(ev)), what: `the ${ev.event} handler ${ev.function} (${ev.library})${ev.event === 'onchange' ? ` for ${lc(ev.attribute)}` : ''}`, named: true, handler: ev });
  }
  if (!(form.tabs || []).length) for (const column of automaticFields(spec, form)) out.push({ key: KEY.field(column), what: `the field ${column}`, named: false, field: column });
  const seen = new Set();
  return out.filter(({ key }) => !seen.has(key) && seen.add(key));
}

module.exports = { KEY, partsOfSpec, readFormParts };
