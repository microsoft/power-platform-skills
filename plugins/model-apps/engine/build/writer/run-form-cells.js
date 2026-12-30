'use strict';
// One attempt's run state, part 8: cell spans, placing a field in a section, and the timeline host.
// Moved from runSdkBuildPhases unchanged; its closure variables are read from and put on `run`.

// Pure App Spec -> canonical SDK intent compiler (new form topology + generic-surface intents).
const {
  firstSectionRowsPointer,
  findFieldCellLocation,
  findSectionLocation,
  notesSectionIntent,
  firstColumnSectionsPointer,
  rowsFromCells,
} = require('../../features/forms/artifact-intent.js');
const { isEngineHostSection } = require('../../contract/form-container-match.js');
const { rowOccupancy } = require('../../contract/form-occupancy.js');
const { TIMELINE_CONTROL_ID, FULL_BUILD, timelineInSection, controlIdTaken, timelineRepairPlan, timelineRefusal } = require('../../contract/form-timeline.js');
const { NOTES_CLASS_ID } = require('./common.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// `run` is the attempt's one shared state object (runSdkBuildPhases in run.js): what this reads from it was set before the call,
// and what a later step needs is put back on it as soon as it is declared.
function setupFormCells(run) {
  const {
    opts,
    provision,
    removeStrandedRows,
    departingSpan,
    resolveSectionPointer,
    sectionAt,
    reflowBreaksReservation,
    rowWidth,
    firstAppendRowThatFits,
    cellFollows,
    reportLayoutSkip,
  } = run;

  // The span to WRITE for a cell landing in `liveSection`: the authored value when there is one,
  // else the compiled one, with `colspan` clamped to the LIVE grid. `undefined` means no opinion -
  // a span the author never declared is never written, so a maker's hand-widened cell survives.
  //
  // Clamped against the section the write actually lands in, NOT the one the compiler laid out. On
  // an existing form they can differ: an AUTO layout compiles a synthetic section of one column (two
  // once it holds more than six fields) while reconcile deliberately keeps the deployed geometry, so
  // the compiled clamp narrowed a maker's four-column cell. `rawSpan` is the authored value carried
  // past compilation for exactly this.
  // Used by BOTH the existing-cell route and the add route - the add route once used the compiled
  // span alone, so a newly added field landed narrow and was only widened by a second apply.
  const spanForLiveSection = (key, wantCell, rawSpan, liveSection) => {
    const raw = rawSpan && typeof rawSpan[key] === 'number' ? rawSpan[key] : undefined;
    const compiled = wantCell && wantCell[key];
    if (raw === undefined && compiled === undefined) return undefined;
    const value = raw === undefined ? compiled : raw;
    if (key !== 'colspan') return value; // only colspan is bounded by the grid
    return Math.min(value, Math.max(1, Math.min(4, Number(liveSection && liveSection.columns) || 1)));
  };

  // Write an authored `colspan`/`rowspan` onto a cell that is already on the form. Only a span the
  // author explicitly declared is sent, and only when the deployed value differs, so a rebuild that
  // changes nothing issues no writes.
  const convergeCellSpans = async (formId, form, location, wantCell, rawSpan) => {
    if (!location || !wantCell) return;
    const live = cellAt(form, location);
    if (!live) return;
    const liveSection = sectionAt(form, location.sectionPointer) || {};
    const patch = {};
    for (const key of ['colspan', 'rowspan']) {
      const want = spanForLiveSection(key, wantCell, rawSpan, liveSection);
      if (want === undefined) continue; // no opinion - never overwrite a maker's span
      const current = live[key] === undefined ? 1 : live[key];
      if (current !== want) patch[key] = want;
    }
    if (!Object.keys(patch).length) return;

    // A span change can require a REFLOW of its row, and a reflow by reading order cannot honour a
    // row-spanning cell's reservation. For example, on a maker form holding
    // `[A rowspan=2, B] / [spacer]`, widening `B` overflows the row, and `repackRowAt` splits it
    // by reading order - placing `B` in the row `A` reserves. Judged on the rows AS THEY WILL BE.
    const current = await familiesOf(provision).session.getArtifact('form', formId) || {};
    const sec = sectionAt(current, location.sectionPointer) || {};
    const rows = sec.rows || [];
    const field = (live.control && live.control.fieldName) || location.cellPointer;
    // A rowspan RAISED on a cell that other cells follow creates a reservation they must route
    // around: the next row's cells are displaced past the covered slot, so a full row beneath needs
    // more columns than its grid has - even when the patched row itself still fits, which the
    // overflow check below cannot see. The validator only allows an authored rowspan on the LAST
    // field of the spec's list, but the reconcile keeps a staying cell where the maker put it, so the
    // deployed order can differ. Only the rowspan is withheld; a colspan in the same patch proceeds.
    if (patch.rowspan !== undefined && patch.rowspan > (Number(live.rowspan) || 1)
      && cellFollows(rows, location.rowIndex, location.cellIndex)) {
      delete patch.rowspan;
      reportLayoutSkip(`form section at ${location.sectionPointer}: the rowspan on '${field}' was not applied \u2014 `
        + 'other cells follow it, and a row-spanning cell displaces the cells beneath it. Make it the last '
        + 'field of its section in the maker.');
      if (!Object.keys(patch).length) return;
    }
    const row = rows[location.rowIndex];
    const beforeCells = (row && row.cells) || [];
    const afterCells = beforeCells.map((c, i) => (i === location.cellIndex ? { ...c, ...patch } : c));
    const afterRows = rows.map((r, i) => (i === location.rowIndex ? { ...r, cells: afterCells } : r));
    const patchedCell = afterCells[location.cellIndex] || live;
    const occupiedUntil = location.rowIndex + Math.max(1, Number(patchedCell && patchedCell.rowspan) || 1) - 1;
    const paddedAfterRows = afterRows.slice();
    while (paddedAfterRows.length <= occupiedUntil) paddedAfterRows.push({ cells: [] });
    const occupancy = rowOccupancy(paddedAfterRows);
    const overflows = occupancy.slice(location.rowIndex, occupiedUntil + 1)
      .some((row) => row && row.used > (Number(sec.columns) || 1));
    const unsafe = reflowBreaksReservation(afterRows);
    if (overflows && unsafe) {
      if (rowWidth(afterCells) > rowWidth(beforeCells)) {
        // A WIDENING into an overflow: skipped whole, not half-applied. Applying it without the
        // reflow would leave an overflowing row - a shape `rowsFromCells` would never emit and
        // Dataverse renders unpredictably - which is worse than a form that does not match the spec.
        reportLayoutSkip(`form section at ${location.sectionPointer}: the span change on '${field}' was skipped \u2014 `
          + 'it would overflow the row, and re-flowing that row would move a cell into a row-spanning cell\'s '
          + 'reservation. Adjust the layout in the maker.');
        return;
      }
      // A narrowing inside a row that ALREADY overflowed is strictly an improvement, so it is
      // written - but the row is not re-flowed, for the same reason.
      await provision.updateElement('form', formId, location.cellPointer, patch);
      reportLayoutSkip(`form section at ${location.sectionPointer}: the span change on '${field}' was applied, `
        + 'but its row still overflows the grid and was NOT re-flowed \u2014 that would move a cell into a '
        + 'row-spanning cell\'s reservation. Adjust the layout in the maker.');
      return;
    }
    await provision.updateElement('form', formId, location.cellPointer, patch);
    // A WIDENED span can overflow the row it sits in: a 2-column section holding two colspan-1
    // cells becomes 2+1 = 3 columns of content the moment one is widened to 2. The create path
    // packs rows by WIDTH (`rowsFromCells`), but an in-place span change never re-ran that
    // packing, so the row was left overflowing - a shape `rowsFromCells` would never emit, and one
    // Dataverse renders unpredictably. Live-reproduced: widening a field left three columns of
    // content in a two-column row across two applies.
    await repackRowAt(formId, location);
  };

  // Re-pack the row a span change just overflowed, using the create path's own packer so both routes
  // produce the same shape. The displaced cells move DOWN into rows inserted immediately below,
  // rather than to the bottom of the section, so the author's field order survives.
  //
  // The cells are moved by `updateElement` (the same mechanism `appendCellPacked` uses to write a
  // cells array), and the new rows are created EMPTY first - an existing cell carries an `id`, and
  // handing one to `addElement` risks re-keying the node rather than moving it.
  const repackRowAt = async (formId, location) => {
    const form = await familiesOf(provision).session.getArtifact('form', formId) || {};
    const section = sectionAt(form, location.sectionPointer);
    const row = section && (section.rows || [])[location.rowIndex];
    if (!row) return;
    const packed = rowsFromCells(row.cells || [], section.columns);
    if (packed.length <= 1) return; // still fits - nothing to do
    for (let k = 1; k < packed.length; k += 1) {
      await provision.addElement('form', formId, location.sectionPointer + '/rows', { cells: [] },
        // The SDK's position resolver accepts `undefined | 'end' | 'start' | {index} | {before} |
        // {after}` and tests `'index' in position`, so a BARE NUMBER throws
        // "Cannot use 'in' operator to search for 'index' in 1".
        { position: { index: location.rowIndex + k } });
      await provision.updateElement('form', formId,
        `${location.sectionPointer}/rows/${location.rowIndex + k}`, { cells: packed[k].cells });
    }
    await provision.updateElement('form', formId,
      `${location.sectionPointer}/rows/${location.rowIndex}`, { cells: packed[0].cells });
  };

  // The live cell a findFieldCellLocation result points at.
  const cellAt = (form, location) => {
    const section = sectionAt(form, location.sectionPointer);
    const row = section && (section.rows || [])[location.rowIndex];
    return (row && (row.cells || [])[location.cellIndex]) || null;
  };
  run.cellAt = cellAt;

  // Place one field in the section the layout declares, whether it is absent or merely misplaced.
  //
  // A field whose declared section could not be resolved falls back to the form's first section -
  // exactly the pre-existing behavior. A layout the topology pass could not materialize must still
  // never lose a field.
  // Append a cell to a section, PACKING it the way the create path does.
  //
  // `rowsFromCells` fills a row until the section's grid width is used, so a 2-column section holds
  // two single-width fields per row. The reconcile path used to ignore that entirely - every ADDED
  // field became its own single-cell row and every MOVED field was appended to the last row whatever
  // its width - so the same spec deployed a different shape depending only on whether the form
  // already existed. The effective-capacity check below is the create path's width rule plus
  // any columns still reserved by row-spanning cells above the target row.
  //
  // Keep the add in copied rows until positioning finishes. Persisting it first would let a failed
  // insertion become an "existing" appended field that the next run deliberately never reorders.
  const appendCellPacked = (form, sectionPointer, wantCell) => {
    const section = sectionAt(form, sectionPointer) || {};
    const rows = section.rows || [];
    const rowIndex = firstAppendRowThatFits(rows, wantCell, section.columns);
    // This mutates only the copied plan: a failed new-field insertion must not leave an appended
    // control that the next build mistakes for an existing field and never positions.
    while (rows.length <= rowIndex) rows.push({ cells: [] });
    rows[rowIndex].cells.push(wantCell);
    section.rows = rows;
  };
  run.appendCellPacked = appendCellPacked;

  // The rows a field with no resolved section falls back to: the form's first section that is not one the
  // engine owns. A field must never land in the Notes host or a sub-grid host - in the timeline's section it
  // would sit under its spacer rows, or beside the timeline once a maker widened the grid - so a host that
  // happens to come first is passed over. Where every section is a host there is nowhere better to put the
  // field than the old fallback, which is kept so a field is never lost.
  const firstFieldSectionRowsPointer = (form) => {
    const tabs = form.tabs || [];
    for (let ti = 0; ti < tabs.length; ti += 1) {
      const columns = (tabs[ti] && tabs[ti].columns) || [];
      for (let ci = 0; ci < columns.length; ci += 1) {
        const sections = (columns[ci] && columns[ci].sections) || [];
        for (let si = 0; si < sections.length; si += 1) {
          if (!isEngineHostSection(sections[si])) return `/tabs/${ti}/columns/${ci}/sections/${si}/rows`;
        }
      }
    }
    return firstSectionRowsPointer(form);
  };
  run.firstFieldSectionRowsPointer = firstFieldSectionRowsPointer;

  const placeFieldInSection = async (formId, logical, wantCell, target, vacated, rawSpan, formName) => {
    let form = await familiesOf(provision).session.getArtifact('form', formId) || {};
    const targetPointer = resolveSectionPointer(form, target);
    const existing = findFieldCellLocation(form, logical);

    if (!existing) {
      const rowsPtr = targetPointer ? targetPointer + '/rows' : firstFieldSectionRowsPointer(form);
      if (!rowsPtr) return;
      const sectionPointer = rowsPtr.slice(0, -'/rows'.length);
      // Span the NEW cell for the section it is landing in, by the same rule as an existing one.
      // The compiled cell alone carried the compiler's clamp, which for an auto layout is a
      // synthetic one- or two-column section: a field added to a four-column maker form arrived
      // narrow and was only widened - and its row reflowed - by a SECOND apply of the same spec.
      const liveSection = sectionAt(form, sectionPointer) || {};
      const cell = { ...wantCell };
      for (const key of ['colspan', 'rowspan']) {
        const span = spanForLiveSection(key, wantCell, rawSpan, liveSection);
        if (span === undefined) delete cell[key]; else cell[key] = span;
      }
      // The section is queued by what it IS (its id, its name) as well as where it is: the cell is written only
      // once every positioning step is done, and addSubgrids runs in between and moves sections about (see
      // queuedSectionPointer).
      return { logical, sectionPointer, sectionId: liveSection.id, sectionName: liveSection.name, cell };
    }
    // Converge the cell SHAPE even when the cell is already where it belongs. `colspan`/`rowspan`
    // used to be create-only on an existing form: an author who widened a field to `colspan: 2` on a
    // deployed form got a green build and an unchanged cell.
    //
    // Only spans the author EXPLICITLY set are written. `fieldCellIntent` omits a span of 1, so an
    // absent span means "no opinion" and leaves a cell a maker widened by hand alone - the same rule
    // that keeps `isReadOnly: false` from ever being written.
    //
    // Converging BEFORE a relocation would clamp the span against the section the cell is LEAVING:
    // a `colspan: 4` bound for a 4-column destination was cut to the 2-column source's width and
    // then moved, arriving narrower than authored (and only widening on a second apply). So when the
    // cell is staying, converge here; when it is moving, converge in the DESTINATION after the move.
    const staying = !targetPointer || existing.sectionPointer === targetPointer;
    if (staying) {
      await convergeCellSpans(formId, form, existing, wantCell, rawSpan);
      // Already on the form and already in the right section (or we have no opinion) - leave it be,
      // so a rebuild converges instead of reshuffling the form on every run.
      return;
    }

    // Misplaced: relocate the CELL rather than delete-and-recreate it, so its id and any
    // adapter-derived or maker-edited control state survive the move.
    //
    // Record the section this cell is LEAVING. That is what makes the vacated-section sweep precise:
    // "empty" alone cannot distinguish a section this run emptied from one a maker created empty and
    // may reference from a form script.
    const sourceSection = sectionAt(form, existing.sectionPointer);
    if (vacated && sourceSection && sourceSection.name) vacated.add(String(sourceSection.name).toLowerCase());
    //
    // The destination ROW is chosen by the same packing rule the create path uses, not simply the
    // last one: appending every relocated field to `rows.length - 1` piled four fields into a single
    // row of a 2-column section, a shape `rowsFromCells` would never emit.
    const targetSection = sectionAt(form, targetPointer) || {};
    const targetRows = targetSection.rows || [];
    // Captured BEFORE the add below. `getArtifact` can hand back a live reference to the artifact
    // tree rather than a copy, so `targetRows` may be the very array `addElement` pushes into -
    // reading `.length` afterwards would yield the POST-add count and target a row one past the end,
    // which silently skips the move (the `if (!row) return` guard below).
    const priorRowCount = targetRows.length;
    // The row is sized for the cell being MOVED, as it will be in the destination - not for the
    // compiled one. A span the author did not declare is kept from the live cell, so the compiled cell
    // (no span: "no opinion") under-states it: a maker's colspan-2 field moved into a one-column
    // section was placed as if it were one column wide and then kept its colspan 2, overflowing that
    // section on every apply. A kept colspan wider than the destination grid is clamped to the grid -
    // a cell cannot be wider than the grid it sits in, and it is the clamp a grid narrowing applies
    // (`rowsFromCells`).
    const landing = landingSpans(cellAt(form, existing) || {}, wantCell, rawSpan, targetSection);
    let rowIndex = firstAppendRowThatFits(targetRows, { ...wantCell, colspan: landing.colspan, rowspan: landing.rowspan }, targetSection.columns);
    // Either the section this run just created has no row yet, or all existing rows whose carried
    // row-span reservations leave enough capacity are behind us. The SDK accepts a row with an empty
    // cells array and serializes it correctly, so seed rows until the chosen target exists. Counted
    // locally: whether `targetSection` aliases the stored artifact is the SDK's business, and
    // re-assigning its `rows` to track the count added a phantom row wherever it does.
    for (let rowCount = priorRowCount; rowCount <= rowIndex; rowCount += 1) {
      await provision.addElement('form', formId, targetPointer + '/rows', { cells: [] });
    }
    form = await familiesOf(provision).session.getArtifact('form', formId) || {};
    const from = findFieldCellLocation(form, logical);
    const liveTarget = resolveSectionPointer(form, target);
    if (!from || !liveTarget) return;
    const row = ((sectionAt(form, liveTarget) || {}).rows || [])[rowIndex];
    if (!row) return;
    const span = departingSpan(form, from);
    await provision.moveElement('form', formId, from.cellPointer, liveTarget + '/rows/' + rowIndex + '/cells', { index: (row.cells || []).length });
    // The rows the move left holding nothing go (see removeStrandedRows). Row indices are unchanged by
    // a cell move, so the source rows are still where they were.
    await removeStrandedRows(formId, from.sectionPointer, from.rowIndex, span);

    // Converge the span NOW, in the destination, so it is clamped and packed against the section the
    // cell actually landed in rather than the one it left. Re-resolve the location: the move (and a
    // possible stranded-row removal) invalidated every pointer computed above.
    const settledForm = await familiesOf(provision).session.getArtifact('form', formId) || {};
    const settled = findFieldCellLocation(settledForm, logical);
    if (!settled) return;
    if (landing.narrowed) {
      // Written through the span-convergence path as if declared, so it is applied exactly like an
      // authored narrowing (a narrowing never overflows its row). Reported: the build changed the
      // width of a cell whose width the spec leaves to the maker.
      await convergeCellSpans(formId, settledForm, settled, { ...wantCell, colspan: landing.colspan }, { ...(rawSpan || {}), colspan: landing.colspan });
      const destination = (sectionAt(settledForm, settled.sectionPointer) || {}).name || settled.sectionPointer;
      warnNarrowedField(formName, logical, destination, landing);
      return;
    }
    await convergeCellSpans(formId, settledForm, settled, wantCell, rawSpan);
  };
  run.placeFieldInSection = placeFieldInSection;

  // The spans a cell MOVING into `section` will have there: a span the author declared (clamped to
  // the section's grid, as spanForLiveSection clamps it), otherwise the one the live cell already
  // carries - with an undeclared colspan wider than the grid clamped to it. `narrowed` says the clamp
  // changed a width the spec did not declare, which the caller writes and reports.
  const landingSpans = (liveCell, wantCell, rawSpan, section) => {
    const gridWidth = Math.max(1, Math.min(4, Number(section && section.columns) || 1));
    const liveColspan = Math.max(1, Number(liveCell && liveCell.colspan) || 1);
    const liveRowspan = Math.max(1, Number(liveCell && liveCell.rowspan) || 1);
    const declaredColspan = spanForLiveSection('colspan', wantCell, rawSpan, section);
    const declaredRowspan = spanForLiveSection('rowspan', wantCell, rawSpan, section);
    const colspan = declaredColspan !== undefined ? declaredColspan : Math.min(liveColspan, gridWidth);
    return {
      colspan,
      rowspan: declaredRowspan !== undefined ? declaredRowspan : liveRowspan,
      liveColspan,
      gridWidth,
      narrowed: declaredColspan === undefined && colspan < liveColspan,
    };
  };
  run.landingSpans = landingSpans;

  const warnNarrowedField = (formName, logical, destination, landing) => {
    if (typeof opts.warn === 'function') {
      opts.warn(`form ${formName}: '${logical}' spanned ${landing.liveColspan} columns, wider than the ${landing.gridWidth}-column `
        + `section '${destination}' the layout moves it to, so it now spans ${landing.colspan}. Declare its colspan to choose the width.`);
    }
  };
  run.warnNarrowedField = warnNarrowedField;
  // A new Notes host carries the control id `notescontrol`, the one Dynamics renders a timeline under (see
  // engine/contract/form-timeline.js). A form that already has a control by that id - a maker's own timeline, or a host an
  // older build wrote that was renamed since - must not get a second one: ids are names the platform's
  // designer and scripts address, so a duplicate is not a harmless extra. Reported on the build result, not
  // dropped: the spec asked for Notes.
  const timelineCreationBlocked = (form, formName) => {
    if (!controlIdTaken(form.tabs, TIMELINE_CONTROL_ID)) return false;
    reportLayoutSkip(`form ${formName}: no Notes section was added \u2014 a control on this form already uses the id '${TIMELINE_CONTROL_ID}', `
      + 'the only id Dynamics renders a timeline under, so a second one would duplicate it. Keep that control as the form\'s timeline, '
      + `or remove it in the maker, then run ${FULL_BUILD} to let the build add one.`);
    return true;
  };
  run.timelineCreationBlocked = timelineCreationBlocked;

  // An AUTO layout has no topology pass to add the Notes host, so one the form lacks is added here - unless the form
  // already has a control by `notescontrol` (timelineCreationBlocked). An explicit layout's pass already created the
  // host, or declined to. It runs BEFORE the sub-grids, so a host an auto form gains here sits where it does on a
  // new form: ahead of the grids appended after it.
  const addTimelineHost = async (formId, def) => {
    if (!def.__notes || def.__explicitLayout) return;
    const form = await familiesOf(provision).session.getArtifact('form', formId) || {};
    if (findSectionLocation(form, 'section_notes', (s) => !!timelineInSection(s))) return;
    const sectionsPointer = firstColumnSectionsPointer(form);
    if (!sectionsPointer || timelineCreationBlocked(form, def.name)) return;
    await provision.addElement('form', formId, sectionsPointer, notesSectionIntent(NOTES_CLASS_ID));
    if (typeof opts.warn === 'function') opts.warn(`form ${def.name}: added the Notes section (timeline) the spec asks for.`);
  };
  run.addTimelineHost = addTimelineHost;

  // Make the Notes section's timeline the shape Dynamics renders (engine/contract/form-timeline.js): the control id
  // `notescontrol`, a tall cell with `auto="false"`, and the empty rows that cell spans. An older build wrote
  // the timeline as a generated-id control in a one-row cell, which is published and never shown (#680) - and
  // because that host is the engine's own section, a rebuild repairs it in place: same section, same position,
  // same cell and control identity, in ONE write so an interruption leaves either the old rows or the new.
  //
  // Only the engine's own host is touched: the section named `section_notes` that holds the timeline control. A
  // timeline a maker added elsewhere is never edited. Two shapes are left alone and reported (timelineRefusal):
  //  - a host that holds more than the timeline - a maker put a field in it, and the spacer rows the span needs
  //    would have to be inserted between the timeline and that field;
  //  - a host whose control id cannot be renamed because another control already uses `notescontrol`.
  // Both would leave a form that renders neither better nor worse than before, so the write is refused whole
  // rather than half-applied.
  //
  // It runs LAST of the passes that place fields - after the prune of a field the layout dropped and the moves that
  // put a field beside its `fieldOptions` anchor - because it rewrites only this section's rows, and because the
  // first of the two refusals is about what else the section holds. Run before those, it would refuse an old host
  // whose stray field the SAME build is about to take out: the maker would be told to delete the section while the
  // build prunes the field, and the form would stay in the old shape until a second build.
  //
  // `--verify` reads the form BEFORE these passes, so it predicts what they take out of the host (notesHostInspector in
  // verify-spec.js). A change to which fields a pass takes out has to be made there too; the cases in
  // form-timeline-real-bundle.test.js ("verify before the build and the build itself agree") are what keep the two from drifting.
  // Each of those passes acts on the FIRST cell it finds of a field, in the order the form is in by then - which the topology
  // pass has already changed - so verify predicts a field only while the form has one cell of it, and says it cannot tell otherwise.
  //
  // A host the maker already sized (a cell spanning more than one row) keeps its span: only a one-row cell is
  // not a working timeline, and the spec says nothing about how tall the timeline is. Platform forms differ in
  // height too - a cell of N rows with the N-1 rows under it, N being 5, 20, 23 on different forms - and in
  // whether the cell carries `auto="false"`, so a cell of ANY height with its rows is in shape and nothing is
  // written for it; `auto` goes in only with the conversion of an old cell (see timelineRepairPlan).
  const repairTimelineHost = async (formId, def) => {
    if (!def.__notes) return;
    const warn = (message) => { if (typeof opts.warn === 'function') opts.warn(message); };
    const form = await familiesOf(provision).session.getArtifact('form', formId) || {};
    const host = findSectionLocation(form, 'section_notes', (s) => !!timelineInSection(s));
    if (!host) return;
    const found = timelineInSection(host.section);
    const plan = timelineRepairPlan(found);
    if (!Object.keys(plan).length) return;
    const refusal = timelineRefusal(form.tabs, found);
    if (refusal === 'other-controls') {
      reportLayoutSkip(`form ${def.name}: the Notes section's timeline was left as it is \u2014 the section also holds other controls, so the rows `
        + 'its cell needs cannot be inserted without moving them. Move them out of it, or delete the section, in the maker, '
        + `then run ${FULL_BUILD} to get a timeline that renders.`);
      return;
    }
    if (refusal === 'id-taken') {
      reportLayoutSkip(`form ${def.name}: the Notes section's timeline was left as it is \u2014 its control id cannot become '${TIMELINE_CONTROL_ID}', `
        + 'the only id Dynamics renders a timeline under, because another control on the form already uses it. '
        + `Remove or rename one of the two in the maker, then run ${FULL_BUILD}.`);
      return;
    }
    // getArtifact can hand back the stored tree itself, so the repair is made on a copy.
    const rows = JSON.parse(JSON.stringify(host.section.rows || []));
    const cell = rows[found.rowIndex].cells[found.cellIndex];
    if (plan.id) cell.control.id = plan.id;
    if (plan.rowspan) cell.rowspan = plan.rowspan;
    if (plan.auto) {
      // `auto` is a cell attribute the typed cell does not model: it lives in the bag of own attributes.
      const pairs = ((cell.bag && cell.bag.a) || []).map((pair) => pair.slice());
      const at = pairs.findIndex((pair) => pair[0] === 'auto');
      if (at >= 0) pairs[at][1] = plan.auto; else pairs.push(['auto', plan.auto]);
      cell.bag = Object.assign({ c: [] }, cell.bag, { a: pairs });
    }
    for (let i = 0; i < (plan.addRows || 0); i += 1) rows.push({ cells: [] });
    await provision.updateElement('form', formId, host.rowsPointer, rows);
    warn(`form ${def.name}: repaired the Notes section's timeline in place to the shape Dynamics renders \u2014 control id '${TIMELINE_CONTROL_ID}', `
      + `a ${cell.rowspan}-row cell and ${rows.length - 1 - found.rowIndex} empty row(s) under it.`);
  };
  run.repairTimelineHost = repairTimelineHost;
}

module.exports = { setupFormCells };
