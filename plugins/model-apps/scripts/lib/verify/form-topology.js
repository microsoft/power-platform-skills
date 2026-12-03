'use strict';
// Readers of a deployed form's FormXML: its tabs, sections and fields, the engine-owned host sections, and the identity of a form's layout.

const { isEngineHostSection } = require('../../../engine/contract/form-container-match.js');
const { decodeXmlEntities, XML_TAG, XML_ATTR } = require('../../../engine/features/app/sitemap-pages.js');
const { formColumnsOf, normalizeLanguageCode, isLocalizedLabelMap } = require('../../../engine/contract/app-spec.js');
const { compileFormIntent, isNonFieldControl, formFieldLogicals, declaredSectionByField } = require('../../../engine/features/forms/artifact-intent.js');
const { formRemovals } = require('../../../engine/features/app/op-diff.js');
const { AUTO_TAB_NAME } = require('../../../engine/contract/form-subgrid-placement.js');

// The read-only / hidden flags the build writes for an AUTO-layout form: one entry per field the compiled
// layout places — the primary column, the table's declared columns, its parent lookups — whose compiled cell
// carries a flag, in the cell's own terms (`control.isReadOnly`, `visible: false`). These are exactly the
// fields the build's reconcile places and re-asserts (`want` → applyFieldControlOptions in sdk-build.js); a
// `fieldOptions` flag on any other field is never written (spec-lint warns about it).
function autoLayoutFieldFlags(spec, formSpec) {
  const out = [];
  const seen = new Set();
  const def = compileFormIntent(spec, formSpec);
  for (const t of def.tabs || []) for (const col of t.columns || []) for (const sec of col.sections || []) {
    for (const row of sec.rows || []) for (const cell of row.cells || []) {
      const fn = cell.control && cell.control.fieldName;
      if (!fn || isNonFieldControl(cell.control)) continue;
      const field = String(fn).toLowerCase();
      if (seen.has(field)) continue;
      seen.add(field);
      const readOnly = cell.control.isReadOnly === true;
      const hidden = cell.visible === false;
      if (readOnly || hidden) out.push({ field, readOnly, hidden });
    }
  }
  return out;
}
// What a build does with each OTHER cell of a Notes host before it judges the section — the answer
// `timelineVerifyProblem` (form-timeline.js) asks for one cell at a time:
//
//   (cell) → {}                          not a bound field (a maker's web resource, a quick view, a sub-grid, a spacer): a build
//                                        never touches it, so it stays
//            { name }                    a field the build leaves where it is
//            { name, goes }              a field the build takes out of the host first — `destructive` when it removes it, which
//                                        takes --allow-destructive
//            { name, unsure, destructive? }  a field verify cannot tell the build's treatment of; `unsure` says why
//
// The build repairs the host LAST (repairTimelineHost) and declines a host that still holds another control, but by then
// its field passes have run, and they take out of the host the fields the spec says belong elsewhere. `--verify` reads the
// published form BEFORE any of that, so judging the form as published would send the maker to move by hand a field the
// build moves or removes itself. A bound field leaves the host by:
//   · placement  an explicit layout that declares it in another section moves its cell there (placeFieldInSection);
//   · an anchor  `fieldOptions[field].after` moves it beside the anchor (applyFieldPositions) — on any layout, whatever
//                `prune` says — unless the anchor is not on the form or sits in a section the build owns, where no field
//                is placed (planFieldAdjacent). The build places anchored fields in DEPENDENCY order, so an anchor that
//                sits in the host but has an anchor of its own is moved out first, and the field follows it (canAnchor);
//   · the prune  an explicit layout with prune on removes a field it does not list. That is `formRemovals`, the function
//                behind the destructive gate, so the two cannot disagree about which fields go; the removal needs
//                --allow-destructive.
//
// What a pass does is predicted only for a field the published form has ONE cell of. Each of those passes acts on a single cell
// of a field — the first it finds in the form's order AT THAT MOMENT, and the prune removes one cell of a field per run — and that
// is not the published order: the topology pass has reordered tabs and sections and moved named sections between tabs by then
// (planOrderMoves), and a pass can move the very cell a later pass looks for. With two cells in different sections nothing
// short of replaying the build says which one it acts on, so for a field the form has more than once that a pass WOULD act on
// verify does not predict either way: it says it cannot tell (`unsure`), rather than promise a repair the build then declines or
// send the maker to move by hand what the build moves itself. A field that no pass touches stays whichever cell is acted on, so
// that stays a plain "the build leaves it", one cell of it or several. The same uncertainty reaches a field anchored to an ANCHOR
// the form has more than once, one of whose cells is in a section the build owns — its own anchor, or the end of a chain of
// anchors (canAnchor) — and the reason names the field the form has more than once, not an anchor of one cell on the way to it.
//
// This is a prediction from the spec and the published form. It cannot see what only happens as the build runs: a removal
// the maker declines at the preflight, or one the build holds back because the form changed since, or a move it skips
// because the rows it would split carry a row-span. Where it is wrong the build says so (`skipped.layout`) and the form
// still fails `--verify` afterwards: the build's own report is the authority, and this spares the maker only the advice
// that is wrong for the common case.
//
// Returns nothing for a layout the compiler cannot read (only a spec that was never validated): nothing can be predicted
// for it, and `timelineVerifyProblem` then counts every other cell as in the way, as it does for a form it knows nothing about.
function notesHostInspector(spec, formSpec, deployed) {
  let def;
  try { def = compileFormIntent(spec, formSpec); } catch (e) { return undefined; }
  const want = new Set(formFieldLogicals(def));
  // An auto layout declares no section for a field and relocates nothing; only an explicit one places.
  const declaredIn = def.__explicitLayout ? declaredSectionByField(def.tabs) : {};
  // formRemovals takes a form, and `deployed` is the tabs array verify parsed from its FormXML.
  const removals = new Set(formRemovals({ tabs: deployed }, def));
  const anchors = def.__fieldPositions || {};
  // Every cell that binds a field, per field, in the published form's order, with the section it is in. A quick view carries
  // its lookup's name in `datafieldname` and is not that field — the build skips it when it looks for a field's cell
  // (findFieldCellLocation), so it must not count as one here.
  const cellsOf = new Map();
  for (const tab of deployed || []) for (const column of (tab && tab.columns) || []) for (const section of (column && column.sections) || []) {
    for (const row of (section && section.rows) || []) for (const cell of (row && row.cells) || []) {
      const control = cell && cell.control;
      if (!control || !control.fieldName || isNonFieldControl(control)) continue;
      const logical = String(control.fieldName).toLowerCase();
      if (!cellsOf.has(logical)) cellsOf.set(logical, []);
      cellsOf.get(logical).push({ section, cell });
    }
  }
  // Whether the build, positioning a field beside `field`, finds it in a section it does not own: `true` — it moves the field
  // there; `false` — it declines (planFieldAdjacent: the anchor is on the form in a section the build owns, or not on it at
  // all); `{ chain }` — that depends on which of several cells of a field the build finds first. `chain` runs from `field`
  // through the anchors it is itself placed after, down to that field: a field placed after one that hangs on such a field is
  // as uncertain as it is.
  const canAnchor = (field, seen = new Set()) => {
    const cells = cellsOf.get(field);
    // Not on the form: the build adds it, to a section of the form's own, when the layout places it.
    if (!cells) return want.has(field);
    if (cells.every((c) => !isEngineHostSection(c.section))) return true;
    if (cells.length > 1) return { chain: [field] };
    // One cell, in a section the build owns. It is taken out before anything is positioned beside it when the layout declares
    // it elsewhere, and when it is anchored itself its own move is made first (dependency order) — a field anchored to it
    // follows it out. `seen` ends a cycle, which the build refuses to place at all.
    if (declaredIn[field] !== undefined) return true;
    const next = anchors[field];
    if (!next || seen.has(field)) return false;
    seen.add(field);
    const below = canAnchor(next, seen);
    return below && below.chain ? { chain: [field, ...below.chain] } : below;
  };
  // Why a field cannot be predicted when its anchors lead to a field the form has more than once, in the chain's own terms: the
  // anchors on the way have one cell each and are not called otherwise. ['new_other', 'new_area'] reads "its anchor 'new_other'
  // follows 'new_area', which is on the form more than once"; a chain of one is the anchor itself.
  const moreThanOnce = (chain) => (chain.length === 1
    ? `its anchor '${chain[0]}' is on the form more than once`
    : `its anchor '${chain[0]}' follows ${chain.slice(1).map((f) => `'${f}'`).join(', which follows ')}, which is on the form more than once`);
  // What the build does with the cell of `logical` it acts on — the same three rules, in the order the passes run them — or
  // nothing when no pass touches the field.
  const ruleFor = (logical) => {
    if (declaredIn[logical] !== undefined) return { goes: `your layout places it in section '${declaredIn[logical]}', so it is moved there` };
    if (removals.has(logical)) return { goes: 'your layout does not list it, so it is removed', destructive: true };
    const anchor = anchors[logical];
    if (!anchor) return undefined;
    const usable = canAnchor(anchor);
    if (usable && usable.chain) return { unsure: moreThanOnce(usable.chain) };
    return usable ? { goes: `fieldOptions places it after '${anchor}', so it is moved there` } : undefined;
  };
  return (cell) => {
    const control = cell && cell.control;
    if (!control || !control.fieldName || isNonFieldControl(control)) return {};
    const logical = String(control.fieldName).toLowerCase();
    const name = `the field '${logical}'`;
    const cells = cellsOf.get(logical) || [];
    const mine = cells.find((c) => c.cell === cell);
    if (!mine) return { name };
    const rule = ruleFor(logical);
    if (!rule) {
      // No pass touches the field, so every cell of it stays. A further cell of it in the same section is named as one, so the
      // advice never names one field twice.
      const nth = cells.filter((c) => c.section === mine.section).indexOf(mine);
      return { name: nth === 0 ? name : `${nth === 1 ? 'a second' : 'another'} cell of ${name}` };
    }
    if (cells.length === 1) return Object.assign({ name }, rule);
    return Object.assign({ name, unsure: 'it is on the form more than once' }, rule.destructive ? { destructive: true } : {});
  };
}
// Repeated field bindings are valid (body/header), but duplicated cell/control identities are not.
// Collect definitions across the whole form, not only the sections an explicit layout declares.
function formIdentityProblems(xml) {
  const markup = String(xml || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '');
  // Reuse the quote-aware XML token patterns used by the sitemap oracle. A literal <control> in
  // a comment/CDATA is not a definition, and raw '>' inside a quoted attribute is not a tag end.
  const tags = [...markup.matchAll(XML_TAG)];
  if (tags.length !== (markup.match(/</g) || []).length) return ['could not parse the deployed FormXML to verify identities'];
  const open = [];
  const seen = { cell: new Set(), control: new Set() };
  const problems = [];
  let roots = 0;
  for (const [, closing, name, body, selfClosing] of tags) {
    if (closing) {
      if (open[open.length - 1] !== name) return ['could not parse the deployed FormXML to verify identities'];
      open.pop();
      continue;
    }
    const kind = name.toLowerCase();
    if (!open.length && kind === 'form') roots += 1;
    if (open.length && open[0].toLowerCase() === 'form' && (kind === 'cell' || kind === 'control')) {
      for (const match of body.matchAll(XML_ATTR)) {
        if (match[1].toLowerCase() !== 'id') continue;
        const id = decodeXmlEntities(match[2] !== undefined ? match[2] : match[3]).trim();
        if (!id) continue;
        // Cell IDs and GUID-shaped control IDs may arrive as "{ABC...}" or "abc...". Non-GUID
        // control names remain exact strings; the two ID namespaces are independent.
        const unwrapped = id.startsWith('{') && id.endsWith('}') ? id.slice(1, -1) : id;
        const key = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(unwrapped)
          ? unwrapped.toLowerCase() : id;
        if (seen[kind].has(key)) problems.push(`duplicate ${kind} id '${id}' in the deployed form`);
        seen[kind].add(key);
      }
    }
    if (!selfClosing) open.push(name);
  }
  if (open.length || roots !== 1) return ['could not parse one deployed FormXML root to verify identities'];
  return problems;
}
// How an AUTO layout's compiler-named containers are found on a deployed form: by name, because nothing there is
// matched by label or position (an explicit layout's matches are made where the layout is walked).
function layoutAutoMatch(deployed) {
  const lower = (v) => String(v == null ? '' : v).toLowerCase();
  return {
    tab: (i) => {
      const at = deployed.findIndex((t) => lower(t.name) === AUTO_TAB_NAME);
      return i === 0 && at >= 0 ? at : undefined;
    },
    section: (name) => {
      for (let ti = 0; ti < deployed.length; ti += 1) {
        for (let ci = 0; ci < (deployed[ti].columns || []).length; ci += 1) {
          const sections = deployed[ti].columns[ci].sections || [];
          for (let si = 0; si < sections.length; si += 1) {
            if (lower(sections[si].name) === name && !isEngineHostSection(sections[si])) return { ti, ci, si };
          }
        }
      }
      return undefined;
    },
  };
}
// The (LCID, text) pairs a spec's tab or section label declares. A non-empty string is one pair, in `language` — the language the build
// writes a string label in; a localized label, a map keyed by LCID ({ "1033": "Overview", "1036": "Aperçu" }), is one pair per entry
// that has a valid LCID and a non-empty text; anything else (no label, an empty one, a shape the build cannot write) declares nothing, and so
// is not held to anything.
function declaredLabels(authored, language) {
  if (typeof authored === 'string') return authored === '' ? [] : [[language, authored]];
  if (!isLocalizedLabelMap(authored)) return [];
  return Object.entries(authored)
    .map(([key, text]) => [normalizeLanguageCode(key), text])
    .filter(([lcid, text]) => lcid !== null && typeof text === 'string' && text !== '');
}
// Whether a form's explicit layout authors a tab or section label as a string, which is held to the build's authoring language.
function authorsStringLabel(f) {
  const isString = (label) => typeof label === 'string' && label !== '';
  return (f.tabs || []).some((t) => t && typeof t === 'object' && (isString(t.label)
    || formColumnsOf(t).some((c) => c && Array.isArray(c.sections) && c.sections.some((s) => s && typeof s === 'object' && isString(s.label)))));
}
// Parse a deployed form's FormXml into the container tree `--verify` needs to prove a layout.
//
// Why this exists: form verification used to prove only that a form row EXISTS with the right
// (entity, name, type), plus whether it is the table default. Every wrong-layout failure this plugin
// has hit — fields flattened into the first section, a tab appended on every rebuild, a relocated
// field piled into a full row — therefore finished with an unqualified PASS. Existence is not proof
// of shape.
//
// Shape being parsed (attribute order varies; quotes may be single or double):
//   <form><tabs>
//     <tab name="tab_overview" ...><columns>
//       <column width="60%"><sections>
//         <section name="sec_summary" ...><rows>
//           <row><cell ...><control datafieldname="new_name" .../></cell></row>
//   … and a cell may carry no control at all (a spacer), or a control with no datafieldname
//   (a sub-grid, the notes timeline, a web resource) — those are NOT bound fields and are skipped.
//   The form's HEADER and FOOTER, and a tab's own TABHEADER and TABFOOTER (before the tab's <columns>), hold cells in rows of their own,
//   outside the sections of the body:
//     <header id="…"><rows><row><cell …><control datafieldname="new_name" disabled="false" /></cell></row></rows></header>
//   They are returned beside the tabs, as `outer`: [{ part: 'header' | 'footer' | 'tabheader' | 'tabfooter', tab, cell }] in document
//   order, `tab` being the name of the tab a tabheader or tabfooter belongs to. A field placed there is a placement of the field as much as
//   a section's is, and the build flags it (artifact-intent.js findFieldOuterCells), so verify must see it.
//   `languages` is every language a label of the form is in — a tab's, a section's, a field's, a header cell's alike — as the LCIDs the labels name,
//   ascending: `<label description="Overview" languagecode="1033" />` adds 1033, and a label that names no language adds none. It is what the READ
//   carries of the form (see labelProblem, which is where it matters). A tab and a section also carry their `id`, when the FormXML gives them one: the key a translation
//   export has their captions by.
//
// Written as a depth scanner rather than nested non-greedy regexes: tabs contain columns contain
// sections contain rows contain cells, and a non-greedy `<section>[\s\S]*?</section>` stops at the
// first close tag, which for nested containers attributes children to the wrong parent.
function parseFormTopology(xml) {
  const s = String(xml || '');
  const tabs = [];
  const outer = [];
  const languages = new Set();
  // `part` is the form's header or footer, or a tab's own, while the scan is inside one: a cell then belongs to `outer`, not to a section's row.
  let tab = null, column = null, section = null, row = null, cell = null, part = null;
  // A <cell> carries its own <labels>, so a cell's label must not be attributed to its section.
  let inCell = false;
  const re = /<(\/?)(tab|column|section|row|cell|control|label|relationshipname|header|footer|tabheader|tabfooter)\b([^>]*?)(\/?)>/gi;
  const isPart = (name) => name === 'header' || name === 'footer' || name === 'tabheader' || name === 'tabfooter';
  const attr = (raw, name) => {
    const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(raw || '');
    return m ? (m[1] != null ? m[1] : m[2]) : undefined;
  };
  // The display flags verify compares — tab `expanded`/`visible`, section `visible`/`showlabel`, cell
  // `visible`, control `disabled` — are `xs:boolean`, so "true"/"false" or "1"/"0", and the schema gives
  // none of them a default. An absent (or unreadable) one stays undefined; the comparison applies what
  // the form renders without it.
  // See: https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/form-xml-schema
  const flag = (raw, name) => {
    const v = String(attr(raw, name) === undefined ? '' : attr(raw, name)).trim().toLowerCase();
    return v === 'true' || v === '1' ? true : (v === 'false' || v === '0' ? false : undefined);
  };
  // The `id` of a tab or a section as the FormXML writes it (`<tab id="0a0a0a0a-…" name="tab_one" …>`), kept only when the element has one. It is what a translation
  // export keys the element's captions by (lib/translation-labels.js), so the captions a read of this form cannot show can be found there.
  const idOf = (raw) => { const id = attr(raw, 'id'); return id === undefined ? {} : { id }; };
  let m;
  while ((m = re.exec(s)) !== null) {
    const closing = m[1] === '/';
    const tag = m[2].toLowerCase();
    const raw = m[3];
    const selfClosing = m[4] === '/';
    if (closing) {
      if (tag === 'tab') { tab = null; column = null; section = null; }
      else if (tag === 'column') { column = null; section = null; }
      else if (tag === 'section') { section = null; row = null; cell = null; }
      else if (tag === 'row') { row = null; cell = null; }
      else if (tag === 'cell') { inCell = false; cell = null; }
      else if (isPart(tag)) { part = null; row = null; cell = null; }
      continue;
    }
    if (isPart(tag)) { part = selfClosing ? null : tag; continue; }
    if (tag === 'tab') { tab = { name: attr(raw, 'name'), ...idOf(raw), label: undefined, expanded: flag(raw, 'expanded'), visible: flag(raw, 'visible'), columns: [] }; tabs.push(tab); if (selfClosing) tab = null; }
    else if (tag === 'column' && tab) { column = { width: attr(raw, 'width'), sections: [] }; tab.columns.push(column); if (selfClosing) column = null; }
    else if (tag === 'section' && column) {
      const ratio = attr(raw, 'columns');
      // `columns` is a width RATIO string, not a count: "11" is two equal columns, "1111" is four.
      // ABSENT means the width is UNKNOWN — left undefined so the occupancy check skips rather than
      // assuming a 1-column grid and inventing an overflow that is not there.
      section = { name: attr(raw, 'name'), ...idOf(raw), label: undefined, columns: ratio ? String(ratio).length : undefined, visible: flag(raw, 'visible'), showLabel: flag(raw, 'showlabel'), rows: [], fields: [] };
      column.sections.push(section);
      if (selfClosing) section = null;
    }
    else if (tag === 'row' && section) { row = { cells: [] }; section.rows.push(row); if (selfClosing) row = null; }
    else if (tag === 'cell') {
      inCell = !selfClosing;
      // A cell with no <control> child stays control-less, which is what keeps a SPACER from
      // reading as engine-owned. `auto` is the cell's own attribute (the timeline's cell carries
      // auto="false"); it is read only so the timeline helpers see the same cell either tree shape gives.
      cell = { colspan: Number(attr(raw, 'colspan')) || 1, rowspan: Number(attr(raw, 'rowspan')) || 1, visible: flag(raw, 'visible') };
      if (attr(raw, 'auto') !== undefined) cell.auto = attr(raw, 'auto');
      if (row) row.cells.push(cell);
      else if (part) outer.push({ part, tab: tab ? tab.name : undefined, cell });
      if (selfClosing) cell = null;
    }
    // FormXML carries the display label in a nested <labels><label description="..."/></labels>,
    // not an attribute. The BUILD matches containers name -> label -> position, so without this the
    // verifier can never make the label pass and would disagree with a label-matched reshape.
    // `label` is the FIRST one, which is what the container matching reads; `labels` is every language the container carries,
    // each as { lcid, text } (a label per <label languagecode="1033" description="…">), which is what --verify holds the layout's
    // label against: the build writes one language and a maker's translations stay beside it, listed in whatever order the platform
    // gives them. The language is kept because a label is only the spec's if it is the spec's in ITS language; one a label never
    // names (no `languagecode`) has `lcid: undefined`, and is the spec's in no language.
    // `languages` is wider than that: the language of EVERY label, a cell's (a field's caption, the empty one of a header cell) included, because it
    // answers a different question — which languages this read of the form carries at all (live: every label of a published form's read, the
    // fields' and the header cells' as much as the tabs' and sections', was in the one language, 1033).
    else if (tag === 'label') {
      const lcid = normalizeLanguageCode(attr(raw, 'languagecode'));
      if (lcid !== null) languages.add(lcid);
      const d = attr(raw, 'description') === undefined ? undefined : decodeXmlEntities(attr(raw, 'description'));
      if (d !== undefined && !inCell) {
        const owner = section || tab;
        if (owner) {
          (owner.labels = owner.labels || []).push({ lcid: lcid === null ? undefined : lcid, text: d });
          if (owner.label === undefined) owner.label = d;
        }
      }
    }
    else if (tag === 'control' && (section || part)) {
      // Only BOUND fields reach `fields[]`. A control with no `datafieldname` is a sub-grid, the
      // notes timeline or a web resource — engine-owned, never something the spec's field list
      // claims to place. The CELL still records that a control was present, because that is what
      // distinguishes an engine-owned section from a merely empty one — and its `classid`
      // (`{06375649-C143-495E-A496-C962E5B4488E}`, braces and case as written), which is what still
      // marks a timeline or sub-grid host a maker added a field to (isEngineHostSection).
      const f = attr(raw, 'datafieldname');
      const classId = attr(raw, 'classid');
      const controlId = attr(raw, 'id');
      const disabled = flag(raw, 'disabled');
      // A quick view binds a LOOKUP's datafieldname too, but it is not that field: counted as one, it placed
      // the lookup wherever the quick view sat and lent the field its visibility and state. The build skips it
      // the same way (isNonFieldControl) when it picks the cell to place or patch.
      if (section && f && !isNonFieldControl({ classId })) section.fields.push(String(f).toLowerCase());
      // `id` is what tells a timeline Dynamics renders (`notescontrol`) from one it does not (a generated id).
      if (cell) cell.control = Object.assign(f ? { fieldName: String(f).toLowerCase() } : {}, classId ? { classId } : {}, controlId === undefined ? {} : { id: controlId }, disabled === undefined ? {} : { disabled });
    }
    // A sub-grid names the relationship it shows as ELEMENT text, not as an attribute:
    //   <control id="…" classid="{E7A81278-8635-4D9E-8D4D-59480B391C5B}"><parameters>
    //     <RelationshipName>new_customer_new_ticket</RelationshipName><TargetEntityType>new_ticket</TargetEntityType>…
    // It is the only parameter verify reads — it is what says WHICH grid a section holds — so it is read up to the
    // next tag and kept on the control for findGridSection (engine/contract/form-subgrid-placement.js).
    else if (tag === 'relationshipname' && !selfClosing && cell && cell.control) {
      const end = s.indexOf('<', re.lastIndex);
      const text = (end < 0 ? s.slice(re.lastIndex) : s.slice(re.lastIndex, end)).trim();
      if (text) cell.control.relationshipName = decodeXmlEntities(text);
    }
  }
  return { tabs, outer, languages: [...languages].sort((a, b) => a - b) };
}

module.exports = { autoLayoutFieldFlags, notesHostInspector, formIdentityProblems, layoutAutoMatch, declaredLabels, authorsStringLabel, parseFormTopology };
