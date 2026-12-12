'use strict';
// The pure App Spec contract half of engine/features/tables/filter-labels.js, which re-exports these names.
const { choiceValueMap, labelText, lookupColumnsFor } = require('./app-spec.js');
const { isChoiceOptionObject } = require('./schema-feature-contract.js');
const { isDeclaredView } = require('./view-reconcile.js');

// A value that is already an option VALUE (or any other number) is not a label, so an integer string - or a
// comma-separated list of them, the form a multi-select's value takes - is never resolved and never read for.
// A numeric option label the SPEC declares ("2024") still resolves as a label, as it always did: that is the
// spec-only rule `viewDef` applies after this, and it asks for nothing from here.
const INTEGER = /^-?\d+(?:\s*,\s*-?\d+)*$/;

// An id or a date is never an option label, so on an attribute the spec does not declare - where it could be
// anything - it is not worth a read of the table's option sets to find that out. (On a declared Choice column
// it is still a label that names no option, and is reported as one.)
const GUID = /^\{?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\}?$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ].*)?$/;

// The operators whose value is compared with an option. `lt`/`ge`... on a choice compare option numbers, which
// no one writes as labels, and `like`/`on`/`this-week`... belong to other column types - so they are left to
// the spec-only rule `viewDef` has always applied to a declared Choice column.
const OPTION_OPS = new Set(['eq', 'ne', 'neq', 'in', 'not-in', 'contain-values', 'not-contain-values']);

// How many valid labels an error lists before it says how many it left out - an option set such as
// industrycode has dozens, and a message that long hides the one line that matters.
const LABELS_SHOWN = 25;

const lc = (s) => String(s == null ? '' : s).toLowerCase();

// The spec's table by logical name. Not `_graph.entityByLogical`: lint runs this on a half-typed spec, where
// an entry with no schemaName is a finding for validation to report, and that helper would throw on it.
const entityOf = (spec, logical) => ((spec && spec.entities) || []).find((e) => e && lc(e.schemaName) === logical);

// The labels the spec itself gives a Choice column's options - inline, or those of a global choice it
// declares - in the authoring language. Empty for a column bound to a global choice the spec does not declare
// (a lint error, so not a case a build meets).
function declaredLabels(spec, column) {
  const inline = column && Array.isArray(column.options) && column.options.length ? column.options : null;
  const shared = !inline && column && column.globalChoice
    ? (((spec.globalChoices || []).find((g) => g && lc(g.name) === lc(column.globalChoice)) || {}).options || [])
    : [];
  return (inline || shared).map((o) => labelText(isChoiceOptionObject(o) ? o.label : o, spec && spec.languageCode)).filter(Boolean);
}

// What the spec says about an attribute of the view's table: a declared column (its App Spec type), the
// primary name column, or a relationship's lookup - or nothing, which is every system column (statuscode,
// createdon...) and every column of an existing table the spec does not list.
function declaredAttribute(spec, entity, attr) {
  if (!entity) return null;
  const column = (entity.columns || []).find((c) => c && typeof c.schemaName === 'string' && lc(c.schemaName) === attr);
  if (column) return { type: column.type || 'Text', column };
  if (entity.primaryAttribute && lc(entity.primaryAttribute.schemaName) === attr) return { type: 'Text' };
  if (lookupColumnsFor(spec, lc(entity.schemaName)).some((l) => l.logical === attr)) return { type: 'Lookup' };
  return null;
}

// Every place a view filter writes a LABEL: [{ view, viewName, entity, attr, label }].
//
// A label is a string that is not an integer, in the value of an option-comparing operator, on an
// attribute that is not a declared non-choice column. An undeclared attribute is included because the spec
// cannot say it is not a choice - resolving it is what tells (a text column's string is then used as written)
// - unless the value is an id or a date, which no option is labelled with.
function labelUses(spec, view) {
  const out = [];
  const entityLogical = lc(view && view.entity);
  const entity = entityOf(spec, entityLogical);
  for (const f of (view && Array.isArray(view.filters) ? view.filters : [])) {
    if (!f || typeof f.attr !== 'string') continue;
    const op = f.op || 'eq';
    if (!OPTION_OPS.has(op)) continue;
    const attr = lc(f.attr);
    const declared = declaredAttribute(spec || {}, entity, attr);
    if (declared && declared.type !== 'Choice' && declared.type !== 'MultiChoice') continue;
    // in / not-in read values[] and everything else reads value - exactly what viewDef sends.
    const tokens = op === 'in' || op === 'not-in' ? (Array.isArray(f.values) ? f.values : []) : (f.value === undefined ? [] : [f.value]);
    for (const token of tokens) {
      if (typeof token !== 'string' || INTEGER.test(token)) continue;
      if (!declared && (GUID.test(token) || ISO_DATE.test(token))) continue;
      out.push({ view, viewName: view.name, entity: entityLogical, attr, label: token });
    }
  }
  return out;
}

// The labels an error offers, in the authoring language, cut off at LABELS_SHOWN.
function showLabels(shownLabels) {
  const head = shownLabels.slice(0, LABELS_SHOWN).join(', ');
  return shownLabels.length > LABELS_SHOWN ? `${head} \u2026 and ${shownLabels.length - LABELS_SHOWN} more` : head;
}

// What offline lint can say about the labels one view filters on. It can only check what the spec declares,
// so it says nothing for a label the spec's own options prove, and says so - "checked against the environment
// at build time" - for the two it cannot prove:
//   - a label not among the options the spec declares: the environment may hold more (a maker adds options,
//     or a declared global choice already existed with others);
//   - a column the spec does not declare: only the environment can say whether it is a Choice at all.
// (A column bound to a global choice the spec does not declare is already a lint ERROR - reported once, by the
// column check - so it gets no second word here.)
// The build halts on a label the environment cannot resolve - before it writes anything where the environment
// already shows it, otherwise before any view is written - which is what each message tells the author.
function labelLintWarnings(spec, view) {
  const entity = entityOf(spec, lc(view && view.entity));
  if (!entity) return []; // an unknown table is validation's finding, not another warning here
  const out = [];
  const seen = new Set();
  for (const use of labelUses(spec, view)) {
    const key = `${use.attr}|${use.label}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const declared = declaredAttribute(spec, entity, use.attr);
    const head = `View '${view.name}' filters ${use.entity}.${use.attr} on the label "${use.label}"`;
    if (declared) {
      const map = choiceValueMap(entity, spec)[use.attr];
      if (map && map[use.label] === undefined) {
        out.push(`${head}, which is not among the options this spec declares for it (${showLabels(declaredLabels(spec, declared.column))}). Offline lint cannot see options added in the environment, so the label is checked against the environment at build time, and the build halts, before any view is written, if there is no such option.`);
      }
      continue; // a label the spec's own options prove needs no word, and an undeclared global choice is the column check's
    }
    out.push(`${head}, but this spec does not declare ${use.attr}. If it is a Choice column the label is checked against the environment at build time, and the build halts, before any view is written, when it names no option; otherwise the value is used as written.`);
  }
  return out;
}

// The views whose filter labels the build resolves, and lint checks. A declared view (engine/managed/view-reconcile.js) can also filter on a table it
// joins - a join's own `filters`, or a filter whose `relatedEntity` names a join - and such a label is an option of the
// JOINED table, so each of those groups is read as a view of that table; the view's other filters stay on its own table.
// Any other view is handed on as it is, so a spec without a declared join reads exactly what it read before.
function viewsForLabels(spec) {
  const out = [];
  for (const v of spec.views || []) {
    const joins = v && isDeclaredView(v) && Array.isArray(v.linkEntities) ? v.linkEntities.filter((l) => l && typeof l.name === 'string') : [];
    if (!joins.length) { out.push(v); continue; }
    const tableOf = new Map(joins.map((l) => [String(l.alias || l.name).toLowerCase(), l.name.toLowerCase()]));
    const related = new Map();
    const own = [];
    for (const f of Array.isArray(v.filters) ? v.filters : []) {
      const table = f && f.relatedEntity !== undefined ? tableOf.get(String(f.relatedEntity).toLowerCase()) : undefined;
      if (f && f.relatedEntity !== undefined) {
        // A relatedEntity that names no join is the view's validation error (compileViewIntent), not a label to read.
        if (table) related.set(table, [...(related.get(table) || []), f]);
      } else own.push(f);
    }
    out.push(own.length === (v.filters || []).length ? v : { ...v, filters: own });
    for (const l of joins) if (Array.isArray(l.filters) && l.filters.length) out.push({ name: v.name, entity: l.name.toLowerCase(), filters: l.filters });
    for (const [table, filters] of related) out.push({ name: v.name, entity: table, filters });
  }
  return out;
}

module.exports = {
  OPTION_OPS,
  lc,
  entityOf,
  declaredLabels,
  declaredAttribute,
  labelUses,
  showLabels,
  labelLintWarnings,
  viewsForLabels,
};
