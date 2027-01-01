'use strict';
// The parts of a form that a maker sees and a build can lose: its fields, sub-grids, quick views and event handlers. What each is known by, which
// of them an App Spec asks for, which a form holds, and what a build sent for a form. The build (build/writer) notes what it sent; verify
// (verify/form-content-checks.js) asks for the same parts by the same keys, so the two cannot mean different things by one part. Pure.

const { compileFormIntent, formFieldLogicals, isNonFieldControl, eventHandlerKey, eventHandlersOf } = require('./artifact-intent.js');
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

// The keys of a form as the SDK holds it (the workspace copy a push sends).
function partsOfForm(form) {
  const keys = new Set(eventHandlersOf(form).map(({ key }) => KEY.handler(key)));
  for (const tab of (form && form.tabs) || []) for (const column of tab.columns || []) for (const section of column.sections || []) for (const row of section.rows || []) for (const { control } of row.cells || []) {
    const key = control && controlKey({ ...control, relationshipName: control.parameters && control.parameters.RelationshipName });
    if (key) keys.add(key);
  }
  return keys;
}

// The keys of a form this run makes, as it is pushed for the first time: what its definition places, without the sub-grids `writes` says were left out.
function partsOfNewForm(def, writes) {
  const keys = partsOfForm(def);
  for (const { relationshipName } of def.__subgrids || []) if (!writes.isLeftOut(def, KEY.grid(relationshipName))) keys.add(KEY.grid(relationshipName));
  return keys;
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
    out.push({ key: KEY.handler(eventHandlerKey(ev)), what: `the ${ev.event} handler ${ev.function} (${ev.library})${ev.event === 'onchange' ? ` for ${lc(ev.attribute)}` : ''}`, named: true });
  }
  if (!(form.tabs || []).length) for (const column of automaticFields(spec, form)) out.push({ key: KEY.field(column), what: `the field ${column}`, named: false, field: column });
  const seen = new Set();
  return out.filter(({ key }) => !seen.has(key) && seen.add(key));
}

/**
 * What ONE run of the build sent for each form the spec lists, for the verify that run ends with. Only a push of the form's XML counts that the service
 * answered as saved: making a form the default, adding it to a solution or publishing it says nothing of what is on it.
 *   sent(id, keys)              the last such push carried these parts
 *   rewritten(id)               the form's XML was written again by a call that took the form as it found it (its roles, its order)
 *   leftOut(def, key, why, said)  the build could not put a part on; `said`: it told the maker so
 *   bind(index, def, id)        the form at `spec.forms[index]` is the row `id`
 *   of(index)                   { id, keys, rewritten, leftOut: Map(key -> { why, said }) }, or undefined where nothing was sent for it
 */
function createFormWrites() {
  const sent = new Map();
  const left = new Map();
  const bound = new Map();
  const idOf = (id) => lc(id).replace(/[{}]/g, '');
  return Object.freeze({
    sent: (id, keys) => { sent.set(idOf(id), { keys, rewritten: false }); },
    rewritten: (id) => { const entry = sent.get(idOf(id)); if (entry) entry.rewritten = true; },
    leftOut: (def, key, why, said) => { if (!left.has(def)) left.set(def, new Map()); left.get(def).set(key, { why, said }); },
    isLeftOut: (def, key) => Boolean(left.get(def) && left.get(def).has(key)),
    bind: (index, def, id) => { bound.set(index, { def, id: idOf(id) }); },
    of: (index) => {
      const form = bound.get(index);
      const entry = form && sent.get(form.id);
      return entry ? { id: form.id, ...entry, leftOut: left.get(form.def) || new Map() } : undefined;
    },
  });
}

// The member a build's result carries it under: a symbol that is not enumerable, so that no output, journal or copy of a result holds it.
const FORM_WRITES = Symbol.for('power-platform-skills.model-apps.form-writes');

module.exports = { KEY, controlKey, partsOfForm, partsOfNewForm, partsOfSpec, createFormWrites, FORM_WRITES };
