'use strict';
// Pure compiler: App Spec -> SDK canonical desired-state "intent" JSON for the NEW
// form topology (tabs[] -> columns[] -> sections[] -> rows[] -> cells[]).
//
// This module is PURE: no I/O, no Date.now, no randomness, no global state. It
// imports NO SDK/vendor bundle - the engine (sdk-build.js) owns SDK calls.
//
// Why a separate module? The new SDK version removed its per-artifact mutators and
// changed the form topology (a 'column' container layer was inserted between tab and
// section). This compiler isolates the intent translation so the build engine calls
// the SDK's generic mutation surface without hardcoding form-model logic everywhere.

const { entityByLogical } = require('../../contract/_graph.js');
const { lookupColumnsFor, generatedTabName, generatedSectionName, formColumnsOf, authoredSectionNames, authoredTabNames, FIELD_OPTION_KEYS } = require('../../contract/app-spec.js');
const { SDK_COLUMN_TYPE } = require('../../contract/column-types.js');
const { timelineCellIntent, timelineRowsIntent, wantsTimeline } = require('../../contract/form-timeline.js');

// Arrange field cells into `columns` cells-per-row.
// Mirrors rowsFromCells in sdk-build.js but lives here so this module is
// self-contained - the build engine should call compileFormIntent, not rowsFromCells.

// The width a cell occupies in a section of `columns` columns, clamped exactly as rowsFromCells
// clamps it. Shared so the RECONCILE path (which appends a cell to an already-deployed section) packs
// by the same rule the CREATE path uses. They used to disagree: `placeFieldInSection` appended every
// added field as its own single-cell row and moved every relocated field onto the last row
// regardless of width, so the same spec produced a different shape depending only on whether the
// form already existed.
function clampedCellSpan(cell, columns) {
  const cols = Math.max(1, Math.min(4, columns || 1));
  return Math.min(cols, Math.max(1, Number(cell && cell.colspan) || 1));
}

// True when `cell` still fits on the END of `row`. This is the exact complement of the
// "start a new row" test in rowsFromCells (`used + span > cols && current.length`): an EMPTY row
// always accepts the cell, because a span wider than the section is clamped to it rather than
// overflowing into a row of its own. `reserved` lets the reconcile path apply the SAME packing rule
// to rows under a row-spanning cell: those carried columns count as used capacity, so a visually empty
// row fully reserved by a span above must not accept another cell.
function cellFitsInRow(row, cell, columns, reserved = 0) {
  const cols = Math.max(1, Math.min(4, columns || 1));
  const own = ((row && row.cells) || []).reduce((n, c) => n + clampedCellSpan(c, cols), 0);
  const used = own + Math.max(0, Number(reserved) || 0);
  return used === 0 || used + clampedCellSpan(cell, cols) <= cols;
}
const { rowsFromCells, equalColumnWidths, fieldCellIntent, NON_FORM_RENDERABLE_TYPES, normalizeFieldEntry, fieldOptionsMap, mergeFieldOptions, notesSectionIntent, sectionGridWidth, compileFormIntent, isNonFieldControl, formFieldLogicals } = require('../../contract/artifact-intent.js');

// Cell for the Notes/activity-timeline control.
//
// The classId IS the intent for non-field controls (it identifies which PCF/built-in
// control to embed). It is passed in as an SDK constant - never hardcoded here, because
// the GUID lives in the SDK bundle's constants, not in the plugin. Hardcoding it would
// break when the bundle is re-vendored with a changed GUID.
// Shape proven by the SDK's form.workflow.test.ts.
//
// The cell is the platform's timeline cell - the fixed control id `notescontrol` in a tall cell with
// `auto="false"` - not just a control in a one-row cell, which Dynamics publishes and never renders (#680).
// The shape lives in form-timeline.js, shared with the build's repair of an older host and with verify.
function notesCellIntent(notesClassId) {
  return timelineCellIntent(notesClassId);
}

// A full-width (1-column) SectionIntent that hosts ONLY a sub-grid control.
// Each authored/auto sub-grid gets its own section so it SPANS the form, instead of being spliced as
// a single cell into an existing 2-column field section (which rendered the grid half-width with an
// empty column beside it). `label` is the grid's title - the engine passes the child's plural/display
// name, so the section header reads "Tickets", not the raw logical name "new_ticket". showLabel:true
// surfaces that title. sectionName defaults to a stable, relationship-derived name so a rebuild's
// idempotency scan (by RelationshipName) never double-adds it.
function subgridSectionIntent({ subgridClassId, targetEntity, relationshipName, viewId, label, sectionName }) {
  return {
    name: sectionName || ('section_grid_' + String(relationshipName || targetEntity || 'related').toLowerCase().replace(/[^a-z0-9_]/g, '_')),
    label: label,
    visible: true,
    showLabel: true,
    columns: 1,
    rows: [{ cells: [subgridCellIntent({ subgridClassId, targetEntity, relationshipName, viewId, label })] }]
  };
}

// Cell for a sub-grid (related-records list) control.
//
// subgridClassId is an SDK constant (identifies the sub-grid PCF); it is passed in -
// never hardcoded here. Shape (parameter names, casing, string-typed flags) proven by
// the SDK's form.workflow.test.ts.
function subgridCellIntent({ subgridClassId, targetEntity, relationshipName, viewId, label }) {
  return {
    control: {
      classId: String(subgridClassId),
      label,
      parameters: {
        TargetEntityType: targetEntity,
        ViewId: viewId,
        IsUserView: 'false',
        RelationshipName: relationshipName,
        ChartGridMode: 'Grid',
        RecordsPerPage: '10'
      }
    }
  };
}

// Cell for a quick-view (read-only card) control that shows related record fields.
//
// quickViewClassId is an SDK constant (identifies the quick-view PCF); it is passed in.
// The QuickForms XML includes entityname exactly as the SDK's form.workflow.test.ts
// specifies - the SDK serializer consumes this raw XML fragment unchanged.
// Shape proven by the SDK's form.workflow.test.ts.
function quickViewCellIntent({ quickViewClassId, lookupFieldName, targetEntity, quickViewFormId, label }) {
  return {
    control: {
      classId: String(quickViewClassId),
      fieldName: String(lookupFieldName).toLowerCase(),
      label,
      parameters: {
        // entityname attribute must be lowercase logical name - that is what the SDK
        // serializer writes, and what form.workflow.test.ts verifies.
        QuickForms: '<QuickFormIds><QuickFormId entityname="' + targetEntity + '">' + quickViewFormId + '</QuickFormId></QuickFormIds>',
        ControlMode: 'Edit'
      }
    }
  };
}

// Root-bag `<events>` region node for the form's /bag/c pointer.
//
// events: [{ event: 'onload'|'onsave'|'onchange', library, function, attribute? }]
// Returns the region node. The engine supplies the `i` index when it calls
// addElement('/bag/c', node) - do NOT wrap in { node }. handlerUniqueId is intentionally
// omitted: the SDK adapter mints it at serialize time so GUIDs don't collide on re-push.
// Shape (attribute inclusion, parameter order, enabled/passExecutionContext values) proven
// by the SDK's form.workflow.test.ts.
function formEventsRegionIntent(events) {
  return {
    n: 'events',
    a: [],
    c: (events || []).map(function (ev) {
      const attrs = [
        ['name', ev.event],
        ['application', 'false'],
        ['active', 'false']
      ];
      // 'attribute' is only present on onchange events; including it on onload/onsave would
      // produce invalid form XML (Dataverse only sets it when a field triggers the handler).
      if (ev.attribute) attrs.push(['attribute', ev.attribute]);
      // FormXML attribute values are strings, so the booleans are rendered rather than passed
      // through. `enabled` and `passExecutionContext` default to true because that is what an author
      // wiring a handler almost always wants - and it is what the App Spec contract documents; these
      // three were previously HARDCODED here and the authored values silently discarded, so
      // `"enabled": false` produced a handler that ran anyway.
      const flag = (v) => (v === false ? 'false' : 'true');
      return {
        n: 'event',
        a: attrs,
        c: [{
          n: 'Handlers',
          a: [],
          c: [{
            n: 'Handler',
            a: [
              ['functionName', ev.function],
              ['libraryName', ev.library],
              ['enabled', flag(ev.enabled)],
              // Dataverse expects a comma-separated argument list; an absent value is the empty
              // string, NOT a missing attribute (the platform writes `parameters=""` itself).
              ['parameters', ev.parameters === undefined || ev.parameters === null ? '' : String(ev.parameters)],
              ['passExecutionContext', flag(ev.passExecutionContext)]
            ],
            c: []
          }]
        }]
      };
    })
  };
}

// What a handler is known by: its event, its function and its library, and for an onchange the column it runs for too (the `attribute` of its <event>
// node), so the same function on two columns is two handlers. onload and onsave carry no column. The names of columns and libraries have no case, as the App
// Spec's validation compares them; a function name has. A library is the web resource's name, also where it is written as a reference to it ("$webresource:new_/app.js").
const handlerKeyOf = (event, attribute, fn, library) => `${event}|${event === 'onchange' ? String(attribute ?? '').toLowerCase() : ''}|${fn}|${String(library ?? '').replace(/^\$webresource:/i, '').toLowerCase()}`;
const eventHandlerKey = (ev) => handlerKeyOf(ev.event, ev.attribute, ev.function, ev.library);
// Every handler on a form, as { key, node }. They live in the root bag's <events> region: an <event name=".."> for each event (and column), in it
// <Handlers> with as many <Handler functionName=".." libraryName=".."> as a maker put there, e.g. (as the SDK holds it)
//   { n: 'events', c: [ { n: 'event', a: [['name','onload'], ...], c: [ { n: 'Handlers', c: [
//     { n: 'Handler', a: [['functionName','app.onLoad'], ['libraryName','new_/app.js'], ...] }, { n: 'Handler', ... } ] } ] } ] }
function eventHandlersOf(form) {
  const out = [];
  const attrOf = (node, name) => (((node && node.a) || []).find((a) => a[0] === name) || [])[1];
  for (const entry of ((form && form.bag && form.bag.c) || [])) {
    if (!entry || !entry.node || entry.node.n !== 'events') continue;
    for (const evNode of entry.node.c || []) for (const handlers of (evNode && evNode.c) || []) for (const node of (handlers && handlers.c) || []) {
      out.push({ key: handlerKeyOf(attrOf(evNode, 'name'), attrOf(evNode, 'attribute'), attrOf(node, 'functionName'), attrOf(node, 'libraryName')), node });
    }
  }
  return out;
}

// Normalize App Spec view columns to the format expected by updateElement('view', id, '/columns', ...).
// Pure normalization - no merge; the engine unions with existing saved-query columns.
function viewColumnsIntent(cols) {
  return (cols || []).map(function (c, i) {
    return {
      name: String(c.name).toLowerCase(),
      width: c.width || 100,
      order: i
    };
  });
}

// JsonPointer to the first existing section's `rows` array in the NEW topology.
// Scans tabs -> columns until a column with >=1 section is found. Returns '' if none.
// Mirrors the SDK workflow test's firstSectionRowsPointer helper - the engine passes this
// pointer to addElement when appending a field to the form's first section.
function firstSectionRowsPointer(formJson) {
  const tabs = formJson.tabs || [];
  for (let ti = 0; ti < tabs.length; ti++) {
    const cols = tabs[ti].columns || [];
    for (let ci = 0; ci < cols.length; ci++) {
      if ((cols[ci].sections || []).length > 0) {
        return '/tabs/' + ti + '/columns/' + ci + '/sections/0/rows';
      }
    }
  }
  return '';
}

// JsonPointer to the first tab's first FormColumn `sections` ARRAY - the container a whole sub-grid
// section is appended to (#5). Unlike firstSectionRowsPointer this targets a column even when it has
// zero sections yet (we are adding one), so it returns the first column whose `sections` is an array.
// Returns '' only when the form has no tab/column with a sections array at all.
function firstColumnSectionsPointer(formJson) {
  const tabs = formJson.tabs || [];
  for (let ti = 0; ti < tabs.length; ti++) {
    const cols = tabs[ti].columns || [];
    for (let ci = 0; ci < cols.length; ci++) {
      if (Array.isArray(cols[ci].sections)) {
        return '/tabs/' + ti + '/columns/' + ci + '/sections';
      }
    }
  }
  return '';
}

// JsonPointer to the rows array of a specific tab/column/section by zero-based index.
function sectionRowsPointer(ti, ci, si) {
  return '/tabs/' + ti + '/columns/' + ci + '/sections/' + si + '/rows';
}

// Full structural location of the cell hosting the BOUND field `logical`, or null if absent.
//
// findFieldCellPointer answers "where is it" for a remove; a MOVE additionally needs the containing
// arrays and the indices within them, and deriving those by string-splitting the pointer is both
// fragile and unreadable. Same scan and same non-field-control exclusions as findFieldCellPointer -
// that function is kept as the thin wrapper so existing callers are untouched.
function findFieldCellLocation(formJson, logical) {
  return findFieldCellLocations(formJson, logical)[0] || null;
}

// The location (as findFieldCellLocation gives it) of EVERY cell hosting the bound field `logical`, in form
// order: tabs -> columns -> sections -> rows -> cells. A deployed form can hold a field more than once - a maker can
// place it in a second section - and each placement is a cell of its own, with its own label and control.
function findFieldCellLocations(formJson, logical) {
  const lg = String(logical || '').toLowerCase();
  const found = [];
  const tabs = formJson.tabs || [];
  for (let ti = 0; ti < tabs.length; ti++) {
    const cols = tabs[ti].columns || [];
    for (let ci = 0; ci < cols.length; ci++) {
      const sections = cols[ci].sections || [];
      for (let si = 0; si < sections.length; si++) {
        const rows = sections[si].rows || [];
        // Row-major ordinal of each cell WITHIN the section. A section renders as a grid, so the
        // reading order that matters is flat - in a 2-column section `[a|b] [c|d]` reads a, b, c, d,
        // and "c immediately after b" is true even though they are in different rows. Row-local
        // adjacency is therefore the wrong test for "already in place": it reports a correctly
        // positioned field as misplaced and moves it on every rebuild.
        let flat = 0;
        for (let ri = 0; ri < rows.length; ri++) {
          const cells = rows[ri].cells || [];
          for (let celli = 0; celli < cells.length; celli++, flat++) {
            const fn = cells[celli].control && cells[celli].control.fieldName;
            if (!fn || String(fn).toLowerCase() !== lg || isNonFieldControl(cells[celli].control)) continue;
            const sectionPointer = '/tabs/' + ti + '/columns/' + ci + '/sections/' + si;
            const rowsPointer = sectionPointer + '/rows';
            const rowPointer = rowsPointer + '/' + ri;
            found.push({
              sectionPointer,
              rowsPointer,
              rowPointer,
              cellsPointer: rowPointer + '/cells',
              cellPointer: rowPointer + '/cells/' + celli,
              rowIndex: ri,
              cellIndex: celli,
              flatIndex: flat,
              rowCellCount: cells.length,
            });
          }
        }
      }
    }
  }
  return found;
}

// The cells of the form's HEADER and FOOTER, and of each tab's own `tabheader` and `tabfooter`, that host the bound field `logical` -
// the form's two parts first, header before footer, then the tabs' in tab order, each in document order. They are the placements
// findFieldCellLocations does not see, which a field the spec makes read-only or hidden is as much in as a section's.
//
// The SDK does not model those parts: it keeps their XML in the bag of the form (header, footer) or of the tab (tabheader, tabfooter), as
// raw nodes, and writes it back as it read it. A node
// is `{ n: 'cell', a: [['visible', 'true'], ...], c: [child nodes] }` - `a` the attribute pairs in document order, `c` the children -
// and the markup is a section's own rows:
//   <header id="..." columns="1"><rows><row><cell id="..." visible="true"><labels>...</labels>
//     <control id="header_new_code" classid="{4273EDBD-...}" datafieldname="new_code" disabled="false" /></cell></row></rows></header>
// A tab's own parts are the same markup under `<tab>`, before its `<columns>`: <tab ...><labels>...</labels><tabheader ...>...</tabheader>
// <tabfooter ...>...</tabfooter><columns>...</columns></tab>.
// See: https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/form-xml-schema
// A location gives the JSON pointer of the cell and of its control, and the nodes (for the attributes a caller reads). The SDK takes an
// `updateElement` at `<pointer>/a/<n>` with a new `[name, value]` pair, and an `addElement` at `<pointer>/a` with one to append, and
// validates nothing else there - so a caller must edit exactly the attribute it means to and leave every other of the node as it is.
// Same exclusions as the body scan: a control that is not the field itself (a quick view bound to the lookup) is skipped.
function findFieldOuterCells(formJson, logical) {
  const lg = String(logical || '').toLowerCase();
  const found = [];
  const named = (node, name) => (node && Array.isArray(node.c)
    ? node.c.map((child, index) => ({ child, index })).filter(({ child }) => child && child.n === name) : []);
  const attr = (node, name) => {
    const pair = ((node && node.a) || []).find((p) => Array.isArray(p) && String(p[0]).toLowerCase() === name);
    return pair ? pair[1] : undefined;
  };
  // The cells of one part. `base` is the JSON pointer of the part's node, `tab` the name of the tab that holds it when it is a tab's own.
  const collect = (part, base, tab) => {
    for (const rows of named(part, 'rows')) {
      for (const row of named(rows.child, 'row')) {
        for (const cell of named(row.child, 'cell')) {
          for (const control of named(cell.child, 'control')) {
            const fieldName = attr(control.child, 'datafieldname');
            if (!fieldName || String(fieldName).toLowerCase() !== lg || isNonFieldControl({ classId: attr(control.child, 'classid') })) continue;
            const cellPointer = base + '/c/' + rows.index + '/c/' + row.index + '/c/' + cell.index;
            found.push({ part: part.n, ...(tab === undefined ? {} : { tab }), cellPointer, controlPointer: cellPointer + '/c/' + control.index, cell: cell.child, control: control.child });
          }
        }
      }
    }
  };
  (((formJson && formJson.bag) || {}).c || []).forEach((entry, i) => {
    const part = entry && entry.node;
    if (part && (part.n === 'header' || part.n === 'footer')) collect(part, '/bag/c/' + i + '/node');
  });
  ((formJson && formJson.tabs) || []).forEach((tab, t) => {
    (((tab && tab.bag) || {}).c || []).forEach((entry, i) => {
      const part = entry && entry.node;
      if (part && (part.n === 'tabheader' || part.n === 'tabfooter')) collect(part, '/tabs/' + t + '/bag/c/' + i + '/node', tab.name);
    });
  });
  return found;
}

// A deployed section, located by NAME (case-insensitive) across the WHOLE form, or null.
//
// The search is form-wide rather than scoped to the expected tab on purpose: section names are
// unique per form in Dataverse, and a section a maker dragged to another tab is still THAT section.
// Scoping the lookup to the tab the spec now names would miss it and create a duplicate beside it.
// `accept`, when given, filters the candidates: an authored section must never resolve to an
// engine-owned host that happens to share its name (sdk-build.js, the form topology pass).
function findSectionLocation(formJson, sectionName, accept) {
  const want = String(sectionName || '').toLowerCase();
  if (!want) return null;
  return findSectionWhere(formJson, (section) => String(section.name || '').toLowerCase() === want && (!accept || accept(section)));
}

// A deployed section, located by its `id` across the WHOLE form, or null.
//
// The id is the one identity of a section that survives everything the build does to the sections around it. A
// section's INDEX shifts whenever one is added ahead of it in its column or taken out of it, and its NAME is not
// reliable: a real section and the emptied copy an older build left share one, and a section a maker made may have
// none. So a caller that holds a section across such a change - the build keeps a field it is adding until every
// positioning step is done, and the sub-grids are placed in between - finds it again by this. The SDK mints a GUID
// for every section it adds and keeps the one a fetched form carries; compared as text, case-insensitively.
function findSectionById(formJson, id) {
  const want = String(id == null ? '' : id).toLowerCase();
  if (!want) return null;
  return findSectionWhere(formJson, (section) => String(section.id == null ? '' : section.id).toLowerCase() === want);
}

// The first section, in document order, that `matches`, with where it is: { pointer, rowsPointer, tabIndex,
// columnIndex, sectionIndex, section } - or null. The one walk behind the by-name and by-id lookups.
function findSectionWhere(formJson, matches) {
  const tabs = formJson.tabs || [];
  for (let ti = 0; ti < tabs.length; ti++) {
    const cols = tabs[ti].columns || [];
    for (let ci = 0; ci < cols.length; ci++) {
      const sections = cols[ci].sections || [];
      for (let si = 0; si < sections.length; si++) {
        if (!matches(sections[si])) continue;
        const pointer = '/tabs/' + ti + '/columns/' + ci + '/sections/' + si;
        return { pointer, rowsPointer: pointer + '/rows', tabIndex: ti, columnIndex: ci, sectionIndex: si, section: sections[si] };
      }
    }
  }
  return null;
}

// Where the COMPILED layout says each bound field belongs: logical name -> section name.
//
// Derived from the compiled intent rather than the raw spec so it cannot disagree with the tree the
// create path builds (the compiler is what resolves generated section names, shorthand columns and
// field-entry objects). The first placement wins - and that is safe only because the spec gate
// rejects a field placed twice on one form (`checkUniqueField` in validateFormLayoutKeys). Without
// that gate this would silently diverge from the create path, which emits one cell per entry: a
// duplicated field would deploy two cells on a fresh build and one on a rebuild.
function declaredSectionByField(intentTabs) {
  const out = {};
  for (const t of intentTabs || []) {
    for (const col of t.columns || []) {
      for (const s of col.sections || []) {
        for (const r of s.rows || []) {
          for (const c of r.cells || []) {
            const fn = c.control && c.control.fieldName;
            if (!fn || isNonFieldControl(c.control)) continue;
            const logical = String(fn).toLowerCase();
            if (out[logical] === undefined) out[logical] = s.name;
          }
        }
      }
    }
  }
  return out;
}

// JsonPointer to the cell hosting the BOUND field `logical`, or null if not present.
// Used by the engine's field-removal reconcile (removeElement(pointer) on the SDK). Non-field
// controls are skipped even if their fieldName matches, so a prune never targets a quick-view whose
// host lookup collides with a bound field name. Scans in declaration order - the first match wins.
function findFieldCellPointer(formJson, logical) {
  const loc = findFieldCellLocation(formJson, logical);
  return loc ? loc.cellPointer : null;
}

module.exports = {
  compileFormIntent,
  sectionGridWidth,
  mergeFieldOptions,
  clampedCellSpan,
  cellFitsInRow,
  // Shared with projection.js, whose changed-only verifier must skip exactly the controls this
  // compiler skips; a second copy of the class-id set had to be kept in sync by hand.
  isNonFieldControl,
  // Exported for the build's in-place repack: a span widened on a DEPLOYED form can overflow its
  // row, and the reconcile must re-pack it with the SAME rule the create path uses, not a second
  // implementation that can drift.
  rowsFromCells,
  fieldCellIntent,
  notesCellIntent,
  notesSectionIntent,
  subgridCellIntent,
  subgridSectionIntent,
  quickViewCellIntent,
  formEventsRegionIntent,
  eventHandlerKey,
  eventHandlersOf,
  viewColumnsIntent,
  formFieldLogicals,
  firstSectionRowsPointer,
  firstColumnSectionsPointer,
  sectionRowsPointer,
  findFieldCellPointer,
  findFieldCellLocation,
  findFieldCellLocations,
  findFieldOuterCells,
  findSectionLocation,
  findSectionById,
  declaredSectionByField,
  equalColumnWidths,
  normalizeFieldEntry,
  fieldOptionsMap,
  NON_FORM_RENDERABLE_TYPES
};
