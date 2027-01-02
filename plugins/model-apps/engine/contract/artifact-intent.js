'use strict';
// The pure App Spec contract half of engine/features/forms/artifact-intent.js, which re-exports these names.
const { entityByLogical } = require('./_graph.js');
const { lookupColumnsFor, generatedTabName, generatedSectionName, formColumnsOf, authoredSectionNames, authoredTabNames, FIELD_OPTION_KEYS } = require('./app-spec.js');
const { SDK_COLUMN_TYPE } = require('./column-types.js');
const { timelineRowsIntent, wantsTimeline } = require('./form-timeline.js');

function rowsFromCells(cells, columns) {
  const cols = Math.max(1, Math.min(4, columns || 1));
  const rows = [];
  // Pack by the WIDTH each cell occupies, not by cell count: a `colspan: 2` cell fills two of the
  // section's columns, so counting cells would put 2 cells in a 2-column row whose first cell
  // already spans it and push the second into an overflowing row. A span wider than the section is
  // clamped, because Dataverse renders a cell that overruns its section unpredictably and the
  // author's intent ("as wide as possible") is preserved by the clamp.
  let current = [];
  let used = 0;
  for (const cell of cells) {
    const declared = Math.max(1, Number(cell && cell.colspan) || 1);
    const span = Math.min(cols, declared);
    if (used + span > cols && current.length) {
      rows.push({ cells: current });
      current = [];
      used = 0;
    }
    // The clamp has to reach the EMITTED cell, not just the row arithmetic. Packing a `colspan: 4`
    // cell as width 2 while still serializing `colspan="4"` produces exactly the overrunning cell
    // this clamp exists to prevent, and contradicts the documented behaviour.
    //
    // The clamped value is written EVEN WHEN IT IS 1. Dropping the attribute there looked harmless
    // ("1 is the default"), but it recreates the omission-vs-value ambiguity one layer down:
    // reconcile reads a missing span as "no opinion" and LEAVES AN EXISTING WIDE CELL ALONE.
    // Live-reproduced - a deployed colspan-2 cell, re-declared as `colspan: 4` in a ONE-column
    // section, stayed at 2 across two applies instead of shrinking to the clamped 1. The author did
    // declare a span here; 1 is its effective value, not an absence.
    let out = cell;
    if (span !== declared) {
      out = Object.assign({}, cell);
      out.colspan = span;
    }
    current.push(out);
    used += span;
  }
  if (current.length) rows.push({ cells: current });
  return rows;
}

// Widths for a tab's FormColumns when the author did not set them explicitly.
//
// A single column is '100%' EXACTLY - that literal is what every previously generated form carries,
// and changing it would make each rebuild look like a width edit. Remaining columns split evenly with
// the first absorbing the rounding remainder, so three columns are 34/33/33 rather than 99% total.
function equalColumnWidths(n) {
  const count = Math.max(1, n || 1);
  if (count === 1) return ['100%'];
  const base = Math.floor(100 / count);
  return Array.from({ length: count }, (_, i) => (i === 0 ? 100 - base * (count - 1) : base) + '%');
}

// Minimal push-ready bound-field cell.
//
// SDK tenet: mutations express intent; the adapter applies defaults. The SDK
// adapter derives classId from the Dataverse attribute type and label from the
// attribute's display name. Precomputing classId or label here would drift from the
// adapter's metadata-derived values and mis-render on foreign or renamed attributes.
// Therefore classId, type, id, visible, colspan, rowspan, showLabel, and parameters
// are ALL intentionally omitted - only fieldName (canonical identity) and isRequired
// (explicit authored intent) are written. Shape proven by the SDK's form.workflow.test.ts.
//
// opts.label is accepted as an escape hatch for the rare case where a caller needs to
// supply an explicit label override (e.g. a renamed lookup whose display name in
// Dataverse differs from what the App Spec wants to show). Do not pass it for ordinary
// fields - the adapter handles them.
//
// opts.readOnly / opts.hidden are the two per-control attributes the SDK's FormXml serializer
// actually reads (measured against the vendored bundle, not inferred from its types):
//   <cell    id="..." showlabel="..." visible="${cell.visible}" colspan="..." rowspan="...">
//   <control id="..." classid="..." datafieldname="..." disabled="${control.isReadOnly}" isrequired="...">
// So visibility lives on the CELL and read-only lives on the CONTROL - they are not siblings, and
// writing either to the wrong object is silently dropped at serialize time.
function fieldCellIntent(logical, opts) {
  opts = opts || {};
  const control = { fieldName: String(logical).toLowerCase() };
  // isRequired is legitimate authored intent (the primary field and required=true columns
  // are required regardless of the Dataverse attribute's default requirement level).
  if (opts.isRequired) control.isRequired = true;
  // label override: rare; callers should normally let the adapter derive it from metadata.
  if (opts.label) control.label = opts.label;
  // Only the ENABLED state is ever written, never the disabled one. Emitting `isReadOnly: false`
  // for every ordinary field would look harmless but is destructive on a rebuild: it would
  // overwrite a lock a maker applied by hand in the designer, on a form the spec never claimed to
  // own that attribute of. Omitting the key leaves the adapter's default (editable) in place.
  if (opts.readOnly) control.isReadOnly = true;
  const cell = { control };
  // Same asymmetry, same reason: only `visible: false` is written. An explicit `true` would
  // un-hide a control someone deliberately hid outside the spec.
  if (opts.hidden) cell.visible = false;
  // Spans are written when the author EXPRESSED one - including an explicit 1.
  //
  // The asymmetry that matters here is OMISSION vs VALUE, not 1 vs >1. Omitting a span means the
  // spec has no opinion, and emitting the adapter default for every ordinary cell would overwrite a
  // span a maker widened by hand on a form the spec never claimed to own that of - the same reason
  // `isReadOnly: false` is never written. But an author who WRITES `colspan: 1` is claiming it.
  //
  // Collapsing those two cases made a reset unrepresentable: changing an authored span from 2 to 1
  // compiled to "no colspan", reconcile read that as "no desired span", and the deployed cell stayed
  // at 2 - live-reproduced across two applies. `undefined` is still omission; a number is intent.
  // Both serialize to real `colspan`/`rowspan` attributes (verified against the vendored bundle).
  if (typeof opts.colspan === 'number' && opts.colspan >= 1) cell.colspan = opts.colspan;
  if (typeof opts.rowspan === 'number' && opts.rowspan >= 1) cell.rowspan = opts.rowspan;
  return cell;
}

// Column types that have NO Unified Interface form control.
//
// A Big Integer column placed on a form renders the literal text "Error loading control" on every
// record - UCI has no editor registered for the type, so the control host fails at bind time. The
// column itself is perfectly valid and stays readable/writable through the API; it simply cannot be
// shown. Auto layout therefore skips these types rather than producing a visibly broken form out of
// the box (ADO 6651696). An EXPLICIT layout still honours the author - they may be targeting a
// custom control - but validateAppSpec emits a warning so the choice is deliberate rather than accidental.
const NON_FORM_RENDERABLE_TYPES = new Set(['BigInt']);

// Whether Dataverse refuses to save a form of this type that holds a column of that type (the auto layout below; the advice of spec-lint.js).
const refusedOnForm = (formType, columnType) => formType === 'QuickCreate' && columnType === 'File';

// A span is `undefined` only when the author SAID NOTHING. An explicit 1 is preserved as 1: the
// previous rule mapped every value <= 1 to undefined, which made "author asked for the default"
// and "author said nothing" IDENTICAL - the opposite of what its comment claimed. The consequence
// was live-reproduced: changing an authored colspan from 2 to 1 compiled to "no colspan",
// reconcile read that as "no desired span", and the deployed cell stayed at 2 across two applies.
function optSpan(v) {
  if (v === undefined || v === null || v === '') return undefined; // said nothing
  const n = Number(v);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : undefined; // an explicit 1 IS intent
}

// How each per-field option reaches the canonical entry, the same from both routes that declare one
// (an inline `fields[]` entry and a form-level `fieldOptions` entry). The projection walks
// FIELD_OPTION_KEYS (app-spec.js), the list validation accepts, so the two cannot drift apart: a key
// added there without a projector here fails the first compile, and a key that is not there never
// reaches a form, because the spec gate refuses it instead of this projection dropping it in silence.
const FIELD_OPTION_PROJECTORS = {
  readOnly: (v) => v === true,
  hidden: (v) => v === true,
  after: (v) => (v ? String(v).toLowerCase() : undefined),
  colspan: optSpan,
  rowspan: optSpan,
};

function projectFieldOptions(name, source) {
  const entry = { name };
  for (const key of FIELD_OPTION_KEYS) entry[key] = FIELD_OPTION_PROJECTORS[key](source[key]);
  return entry;
}

// Normalize one entry of `tabs[].sections[].fields[]`.
//
// An entry is either a bare logical name (the original and still most common shape) or an object
// carrying per-control options:
//   "co_duedate"
//   { "name": "co_ticketnumber",   "readOnly": true }
//   { "name": "co_storypoints",    "hidden": true }
//   { "name": "co_daysremaining",  "after": "co_duedate" }
//   { "name": "co_description",    "colspan": 2 }
// Returns a canonical { name, readOnly, hidden, after, colspan, rowspan } with `name`/`after`
// lower-cased, because every downstream comparison (form field logicals, cell pointers, Dataverse
// attribute logical names) is lower-case. Spans keep optSpan's omission-vs-value rule.
function normalizeFieldEntry(entry) {
  if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
    return projectFieldOptions(String(entry.name || '').toLowerCase(), entry);
  }
  return projectFieldOptions(String(entry || '').toLowerCase(), {});
}

// Form-level per-field control options, keyed by column logical name:
//   "fieldOptions": { "co_ticketnumber": { "readOnly": true }, "co_daysremaining": { "after": "co_duedate" } }
//
// This is the ONLY way to reach these attributes under an AUTO layout, which has no field list to
// hang an inline object off. Under an EXPLICIT layout both work and the inline entry wins, because
// the more specific declaration should not be silently overridden by a form-wide default.
function fieldOptionsMap(formSpec) {
  const map = {};
  const fo = formSpec && formSpec.fieldOptions;
  if (!fo || typeof fo !== 'object' || Array.isArray(fo)) return map;
  for (const key of Object.keys(fo)) {
    const v = fo[key];
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    map[String(key).toLowerCase()] = projectFieldOptions(String(key).toLowerCase(), v);
  }
  return map;
}

// Merge a form-level `fieldOptions` default with an inline field entry: the inline entry wins
// wherever it says something. Exported so `--verify` expects the span the compiler was ASKED to
// emit, whichever surface declared it - re-deriving the precedence there left `fieldOptions` spans
// unverified entirely, so a span the build had to skip went unreported.
function mergeFieldOptions(base, inline, logical) {
  if (!base) return inline || { name: logical, readOnly: false, hidden: false, after: undefined };
  if (!inline) return base;
  return {
    name: logical,
    readOnly: inline.readOnly || base.readOnly,
    hidden: inline.hidden || base.hidden,
    after: inline.after !== undefined ? inline.after : base.after,
    colspan: inline.colspan !== undefined ? inline.colspan : base.colspan,
    rowspan: inline.rowspan !== undefined ? inline.rowspan : base.rowspan,
  };
}

// The whole Notes SectionIntent - a pre-built section holding the timeline cell and the empty rows that
// cell spans (the timeline does not render without them). Appended to the first tab's single FormColumn
// when the form/entity opts in.
function notesSectionIntent(notesClassId) {
  return {
    name: 'section_notes',
    label: 'Notes',
    visible: true,
    showLabel: true,
    columns: 1,
    rows: timelineRowsIntent(notesClassId)
  };
}

// Reorder a flat auto-layout cell list in place so each anchored field immediately follows its
// anchor. `positions` is { <logical>: <anchorLogical> }.
//
// Runs to a FIXED POINT rather than a single pass. A single pass walks `positions` in key order -
// which is entity-column order, not dependency order - so when a field's anchor is itself relocated
// LATER in the same walk, the earlier placement is silently invalidated. Given `y after a` and
// `x after y`, one pass can emit `[a][y][n][x]`: x is not after y, the create order violates its own
// anchors, and the first rebuild then "fixes" it - precisely the create/rebuild divergence this
// function exists to prevent.
//
// Bounded by the number of anchors: each pass either changes nothing (done) or applies at least one
// move, and a contradictory spec (a cycle, or two fields claiming the same anchor) simply exhausts
// the bound with a deterministic result rather than spinning. Both of those shapes are rejected at
// author time, so the bound is a safety net, not the normal path.
//
// An anchor that is absent (or that resolves to the field itself) is skipped rather than treated as
// an error - the anchor may name a column that is not on this form.
function reorderCellsByAnchors(cells, positions) {
  const keys = Object.keys(positions || {});
  const indexOfField = function (logical) {
    return cells.findIndex(function (c) {
      return c.control && String(c.control.fieldName || '').toLowerCase() === logical;
    });
  };
  for (let pass = 0; pass < keys.length; pass++) {
    let moved = false;
    for (const logical of keys) {
      const anchor = positions[logical];
      const from = indexOfField(logical);
      const at = indexOfField(anchor);
      if (from < 0 || at < 0 || from === at) continue;
      if (from === at + 1) continue; // already immediately after its anchor
      const [el] = cells.splice(from, 1);
      // Recompute the anchor AFTER the removal: splicing out an earlier element shifts the anchor
      // down by one, and inserting at the stale index would land the field one slot too far right.
      cells.splice(indexOfField(anchor) + 1, 0, el);
      moved = true;
    }
    if (!moved) break;
  }
  return cells;
}

// The grid width the compiler EMITS for an authored section. This is the ONE place that rule lives:
// the compiler lays a section out with it, and `--verify` must judge the deployed form against the
// same value. A second derivation in the verifier drifted - it read the raw `columns`, so a section
// that omits it (the compiler's default is 1) or one on a QuickCreate form (capped at 1) was reported
// as wrong even though it deployed exactly as compiled.
//
// This is the AUTHORED effective width, not the live one: the reconcile deliberately clamps against
// the section it is writing into (`convergeCellSpans`), which on an existing form can differ.
//
// Quick Create AND Quick View forms must use single-column sections. Dataverse rejects a
// multi-column section (columns="11"/"111") on either with
//   HTTP 400 ... systemforms: Columns in a section must be set to '1'. Found '11'.
// - measured live on a Quick View whose auto layout had gone to two columns past six fields. The
// cap used to cover Quick Create only, so a field-heavy Quick View failed the build mid-run.
const SINGLE_COLUMN_FORM_TYPES = new Set(['QuickCreate', 'QuickView']);
function maxSectionColumns(formType) {
  return SINGLE_COLUMN_FORM_TYPES.has(formType) ? 1 : 4;
}
function sectionGridWidth(section, formType) {
  return Math.min((section && section.columns) || 1, maxSectionColumns(formType));
}

// Compile an App Spec form entry into the SDK's canonical desired-state intent.
//
// NEW topology: tabs[] -> columns[] -> sections[] -> rows[] -> cells[].
// The OLD topology was tabs[].sections[] (no FormColumn layer). Each tab compiles to
// exactly ONE FormColumn object ({sections:[...]}) that holds all the tab's sections.
//
// Two layout modes (ported faithfully from sdk-build.js formDef):
//   explicit - Array.isArray(formSpec.tabs) || formSpec.layout === 'explicit'
//              Authors tabs/sections/columns verbatim from the spec.
//   auto     - primary attribute + every scalar column (SDK_COLUMN_TYPE truthy) +
//              1:N parent lookups; laid into one "General" section.
//
// @param {object} spec     Full App Spec (entities[], relationships[], ...)
// @param {object} formSpec One entry from spec.forms[] (entity, name, formType, ...)
// @param {object} [opts]   { notesClassId: string } - the SDK constant for the timeline
//                          control. Passed at call time by the engine. If undefined at
//                          compile time, notesCellIntent(undefined) is still emitted so
//                          the notes section is present in the intent tree; the engine
//                          patches the real classId when it drives the SDK's notes factory.
function compileFormIntent(spec, formSpec, opts) {
  opts = opts || {};
  const notesClassId = opts.notesClassId;
  const entityLogical = String(formSpec.entity || '').toLowerCase();
  const entity = entityByLogical(spec, entityLogical);
  const formType = formSpec.formType || 'Main';

  // The single-column cap for Quick Create and Quick View forms - the same rule `sectionGridWidth`
  // applies to explicit sections; the auto layout below picks its own 1-or-2 within it. (Notes are
  // gated separately below: only a Main form hosts the timeline.)
  const maxCols = maxSectionColumns(formType);
  const explicit = Array.isArray(formSpec.tabs) || formSpec.layout === 'explicit';

  // Compute per-field required flag. isRequired is explicit authored intent (the primary
  // field and required===true columns are required regardless of Dataverse defaults).
  // classId and label are NOT computed here - the SDK adapter derives them from Dataverse
  // attribute metadata. Computing them here would drift from adapter-derived values.
  const requiredFor = function (logical) {
    if (entity && logical === entity.primaryAttribute.schemaName.toLowerCase()) return true;
    const c = entity && (entity.columns || []).find(function (x) { return x.schemaName.toLowerCase() === logical; });
    return !!(c && c.required === true);
  };

  // Per-field control options come from two places; the inline entry wins (see fieldOptionsMap).
  const formOptions = fieldOptionsMap(formSpec);
  // Ordering anchors are collected here rather than written onto the cells. A cell object is pushed
  // verbatim to the SDK via addElement, and `after` is NOT part of the SDK's cell model - it would
  // either be rejected by the structural validator or silently serialized into the FormXml. The
  // engine-only `__`-prefixed keys on the returned def are never sent (createFormShell hand-picks
  // the fields it passes to createArtifact), so that is where positioning intent belongs.
  const positions = {};
  // RAW authored spans, by logical name: { <logical>: { colspan?, rowspan? } }.
  //
  // The cells carry the span already CLAMPED to the section the compiler laid out, which is right
  // for the create path. It is wrong for reconcile on an existing form: an AUTO layout compiles a
  // synthetic one-column section, but reconcile deliberately KEEPS the deployed section's geometry -
  // so applying the synthetic clamp narrowed a maker's four-column cell to 1. The raw value has to
  // survive compilation for the reconcile to re-clamp against the section it actually writes into.
  //
  // Kept off the cells, like `positions`, because a cell is pushed verbatim to the SDK and this is
  // not part of its model.
  const rawSpans = {};
  const recordRawSpan = function (opt) {
    if (!opt || !opt.name) return;
    const out = {};
    if (typeof opt.colspan === 'number') out.colspan = opt.colspan;
    if (typeof opt.rowspan === 'number') out.rowspan = opt.rowspan;
    if (Object.keys(out).length) rawSpans[opt.name] = out;
  };
  const recordPosition = function (opt) {
    if (opt && opt.after && opt.name && opt.after !== opt.name) positions[opt.name] = opt.after;
  };
  // Merge a form-level default with an inline override for one field - see mergeFieldOptions.
  const optionsFor = function (logical, inline) {
    return mergeFieldOptions(formOptions[logical], inline, logical);
  };

  let tabs;

  if (explicit && Array.isArray(formSpec.tabs)) {
    // Honor the authored layout verbatim. A tab is one or more FormColumns: `tabs[].sections` is
    // the single-full-width-column shorthand, `tabs[].columns[]` the explicit multi-column shape.
    // Declaring both is rejected at the spec gate, so reading `columns` first cannot mask `sections`.
    tabs = formSpec.tabs.map(function (t, ti) {
      const authoredColumns = formColumnsOf(t);
      const defaultWidths = equalColumnWidths(authoredColumns.length);
      return {
        name: t.name || generatedTabName(ti),
        label: t.label || 'General',
        // Only an explicit `false` collapses/hides a tab; anything else keeps the previous
        // always-visible, always-expanded behavior, so existing specs compile unchanged.
        expanded: t.expanded !== false,
        visible: t.visible !== false,
        columns: authoredColumns.map(function (c, ci) {
          return {
            // width is set explicitly for exact control; the SDK's normalizeColumn also defaults a
            // synthesized column's width to '100%', but keeping it explicit works on every bundle
            // (an undefined width is omitted by columnToRaw and Dataverse would reject it).
            width: c.width || defaultWidths[ci],
            sections: (c.sections || []).map(function (s, si) {
              const cells = (s.fields || []).map(function (fl) {
                const inline = normalizeFieldEntry(fl);
                const opt = optionsFor(inline.name, inline);
                recordPosition(opt);
                recordRawSpan(opt);
                return fieldCellIntent(inline.name, { isRequired: requiredFor(inline.name), readOnly: opt.readOnly, hidden: opt.hidden, colspan: opt.colspan, rowspan: opt.rowspan });
              });
              const secCols = sectionGridWidth(s, formType);
              return {
                // The generated fallback name is the form's identity for this section on a REBUILD
                // (topology reconcile matches deployed sections by name). Shared with the spec gate
                // via `generatedSectionName` so the two cannot disagree about what an unnamed
                // section will be called - see that helper for why the ci segment is conditional.
                name: s.name || generatedSectionName(ti, ci, si),
                label: s.label || 'Details',
                visible: s.visible !== false,
                showLabel: s.showLabel !== false,
                columns: secCols,
                rows: rowsFromCells(cells, secCols)
              };
            })
          };
        })
      };
    });
  } else {
    // Auto layout: primary attribute + every scalar column + 1:N parent lookups.
    // SDK_COLUMN_TYPE is truthy for scalar App Spec types (Text, Choice, Money, ...).
    // Falsy (undefined) means non-scalar (Lookup, Customer, ...) - skip them; they
    // come from relationships[], not columns[], and are added via lookupColumnsFor.
    const cells = [];
    const autoCell = function (logical, extra) {
      const opt = optionsFor(logical, null);
      recordPosition(opt);
      recordRawSpan(opt);
      return fieldCellIntent(logical, Object.assign({ readOnly: opt.readOnly, hidden: opt.hidden, colspan: opt.colspan, rowspan: opt.rowspan }, extra || {}));
    };
    if (entity) {
      cells.push(autoCell(entity.primaryAttribute.schemaName.toLowerCase(), { isRequired: true }));
      for (let i = 0; i < (entity.columns || []).length; i++) {
        const c = entity.columns[i];
        if (!SDK_COLUMN_TYPE[c.type || 'Text']) continue;
        // Skip types UCI cannot render. Auto layout is the DEFAULT, so including one of these
        // would ship a form with a broken control to every author who never asked for the column
        // to be on a form in the first place (ADO 6651696). The column is still created and still
        // reachable through the API - only the form placement is withheld.
        if (NON_FORM_RENDERABLE_TYPES.has(c.type)) continue;
        // Dataverse refuses to save a Quick Create form that holds a File column (400 0x80040203, live), and the build stopped there with a form
        // nobody had laid out. It takes an Image column there (live), so that one is placed; so is a File an explicit layout lists, which the check of the spec warns of.
        if (refusedOnForm(formType, c.type)) continue;
        cells.push(autoCell(c.schemaName.toLowerCase(), { isRequired: c.required === true }));
      }
      // Parent lookups live on relationships[], not columns[]. Surface them so the parent
      // link is visible on the form; otherwise a first build shows no way to set the parent.
      const lookups = lookupColumnsFor(spec, entityLogical);
      for (let i = 0; i < lookups.length; i++) {
        cells.push(autoCell(lookups[i].logical));
      }
    }
    // Apply `after` anchors to the CREATE order as well, not just the reconcile. Auto layout has no
    // authored order, so without this a fresh build would place the field by column order and the
    // first rebuild would immediately move it - the same spec producing two different forms
    // depending on whether the form already existed.
    reorderCellsByAnchors(cells, positions);
    // 2-column when field-heavy (> 6 cells), else 1; always capped by maxCols.
    const columns = Math.min(cells.length > 6 ? 2 : 1, maxCols);
    tabs = [{
      name: 'tab_general',
      label: 'General',
      expanded: true,
      visible: true,
      // width '100%' is set explicitly for exact control; hardening-3's SDK normalizeColumn also
      // defaults a synthesized column's width to '100%' as a safety net, but keeping it explicit works
      // on every bundle (an undefined width is omitted by columnToRaw and Dataverse would reject it).
      columns: [{
        width: '100%',
        sections: [{
          name: 'section_general',
          label: 'General',
          visible: true,
          showLabel: false,
          columns: columns,
          rows: rowsFromCells(cells, columns)
        }]
      }]
    }];
  }

  // Every form-level anchor is recorded, not just those for fields THIS layout places. The reconcile
  // resolves anchors against the DEPLOYED form, and positioning a control an explicit layout does not
  // re-declare is precisely the `prune: false` case the anchor exists to serve - recording only
  // placed fields made that documented (and validation-permitted) combination silently do nothing.
  // Harmless for the compile-time reorder: it already ran above, and an unplaced field is simply not
  // found in the cell list.
  //
  // Existing keys are NOT overwritten: the explicit-layout loop records the MERGED option (an inline
  // entry beats the form-level default), and re-recording the raw form-level value here would invert
  // that documented precedence. Only reachable via a spec validation already rejects, but the
  // precedence rule should hold in the code that implements it, not only in the gate in front of it.
  for (const key of Object.keys(formOptions)) {
    if (!Object.prototype.hasOwnProperty.call(positions, key)) recordPosition(formOptions[key]);
    // Same catch-all for spans: a form-level `fieldOptions` entry whose field was not placed
    // inline still carries authored intent the reconcile may need.
    if (!Object.prototype.hasOwnProperty.call(rawSpans, key)) recordRawSpan(formOptions[key]);
  }

  // Notes section (opt-in: formSpec.notes or entity.hasNotes) - Main forms only.
  // Quick-create / quick-view forms don't host the activity timeline.
  // Appended to the first tab's single FormColumn so it renders below the field sections.
  const wantNotes = wantsTimeline(spec, formSpec);
  if (wantNotes) {
    // notesClassId is an SDK constant supplied by the engine at call time. If not yet
    // provided, notesCellIntent(undefined) is still emitted (the section must exist in the
    // intent tree even before the engine resolves the real classId).
    tabs[0].columns[0].sections.push(notesSectionIntent(notesClassId));
  }

  return {
    entityLogicalName: entityLogical,
    name: formSpec.name || (formSpec.entity + ' form'),
    formType: formType,
    // Optional author-pinned target id: when a table has two forms of the SAME (entity, type, name) - the
    // residual case type-scoped resolution can't disambiguate - the author sets forms[].formId to reconcile
    // that exact form. Carried verbatim (validated as a GUID at resolve time). Undefined for most forms.
    formId: formSpec.formId,
    // The maker-facing "what is this form for". Carried through to createArtifact, and omitted when
    // absent so an edit never blanks a description someone added in the maker.
    description: formSpec.description,
    status: 'Active',
    tabs: tabs,
    // Whether this form asks for the Notes timeline (see wantsTimeline). The engine's reconcile reads it to
    // repair an older host in place and to add one to an auto layout, which has no topology pass to do it.
    __notes: wantNotes,
    // Whether an authored tabs layout was ACTUALLY used, which is NOT the same as `explicit` above.
    // `explicit` is also true for `layout: 'explicit'` with no `tabs`, and in that case the compiler
    // falls through to the AUTO branch - so reporting it as explicit would tell the engine's
    // reconcile to prune fields against a layout nobody authored. The spec gate rejects that
    // combination, but `compileFormIntent` is called directly too, so the flag states what actually
    // happened rather than what was asked for.
    __explicitLayout: Array.isArray(formSpec.tabs),
    // The section names the author declared (see `authoredSectionNames`), so the engine's reconcile
    // skips the same containers verify skips. An array, because the compiled def is plain data.
    __authoredSectionNames: [...authoredSectionNames(formSpec)],
    // ...the tab names, for the same reason (see `authoredTabNames`)...
    __authoredTabNames: [...authoredTabNames(formSpec)],
    // ...and the subset the author NAMED, which the engine's sweep reads to word its report.
    __namedSectionNames: [...authoredSectionNames(formSpec, { named: true })],
    // Ordering anchors: { <logical>: <anchorLogical> }. Consumed by the engine's reconcile, which
    // MOVES an existing control to sit immediately after its anchor. Kept off the cells because a
    // cell is pushed verbatim to the SDK and `after` is not part of its model (see `positions`).
    __fieldPositions: positions,
    // RAW authored spans, for reconcile to re-clamp against the section it actually writes into.
    __fieldSpans: rawSpans,
    // Whether an EXPLICIT layout may prune deployed fields it does not list. Defaults to true (the
    // long-standing behaviour: an explicit layout is the complete desired state). `prune: false`
    // lets an author reorder or restyle a SUBSET of the fields without having to re-declare the
    // whole form just to keep the rest - the destructive coupling reported in ADO 6651439.
    __prune: formSpec.prune !== false,
    __primaryField: entity ? entity.primaryAttribute.schemaName.toLowerCase() : undefined
  };
}

// Dataverse control class ids for NON-field controls that nonetheless occupy a field cell - the
// quick-view control even carries a bound `fieldName` (its host lookup). The field-set walk below must
// NOT count these as bound form fields: otherwise the reconcile prune would resolve a quick-view's
// lookup (absent from the authored field list) to the quick-view CONTROL and delete it on every
// rebuild. These are stable platform ids (SDK ControlClassIds); a fetched BOUND field's classId is
// attribute-derived and never matches this set (Notes/subgrid already have no fieldName, but excluding
// them here too keeps findFieldCellPointer from ever targeting a non-field control).
const NON_FIELD_CONTROL_CLASS_IDS = new Set([
  '5C5600E0-1D6E-4205-A272-BE80DA87FD42', // QuickView
  'E7A81278-8635-4D9E-8D4D-59480B391C5B', // Subgrid / Grid
  '06375649-C143-495E-A496-C962E5B4488E', // Notes / Timeline
]);
function isNonFieldControl(control) {
  return !!(control && control.classId && NON_FIELD_CONTROL_CLASS_IDS.has(String(control.classId).replace(/[{}]/g, '').toUpperCase()));
}

// Ordered, de-duped, lowercased list of bound-field logical names across all
// tabs -> columns -> sections -> rows -> cells in a form intent/artifact with the NEW topology.
// Excludes controls with no fieldName (notes, subgrid) AND non-field controls that DO carry a
// fieldName (a quick-view binds a lookup - see NON_FIELD_CONTROL_CLASS_IDS).
// Ported from sdk-build.js formFieldLogicals but walks the inserted columns layer.
// Used by the engine's field-set reconcile: the add/prune accounting needs the ordered list.
function formFieldLogicals(formJson) {
  const seen = new Set();
  const out = [];
  for (const t of (formJson.tabs || [])) {
    for (const col of (t.columns || [])) {
      for (const s of (col.sections || [])) {
        for (const r of (s.rows || [])) {
          for (const c of (r.cells || [])) {
            const fn = c.control && c.control.fieldName;
            if (!fn) continue;
            // A quick-view control carries the host lookup as fieldName - it is NOT a form field.
            if (isNonFieldControl(c.control)) continue;
            const logical = String(fn).toLowerCase();
            if (seen.has(logical)) continue;
            seen.add(logical);
            out.push(logical);
          }
        }
      }
    }
  }
  return out;
}

module.exports = {
  rowsFromCells,
  equalColumnWidths,
  fieldCellIntent,
  NON_FORM_RENDERABLE_TYPES,
  refusedOnForm,
  normalizeFieldEntry,
  fieldOptionsMap,
  mergeFieldOptions,
  notesSectionIntent,
  sectionGridWidth,
  compileFormIntent,
  isNonFieldControl,
  formFieldLogicals,
};
