'use strict';
// One attempt's run state, part 6: field control options and field positions.
// Moved from runSdkBuildPhases unchanged; its closure variables are read from and put on `run`.

const { repairLookupCellLabels } = require('../../features/forms/lookup-cell-labels.js');
// Pure App Spec -> canonical SDK intent compiler (new form topology + generic-surface intents).
const {
  formFieldLogicals,
  findFieldCellLocation,
  findFieldCellLocations,
  findFieldOuterCells,
  rowsFromCells,
} = require('../../features/forms/artifact-intent.js');
const { isEngineHostSection } = require('../../contract/form-container-match.js');
const { rowOccupancy, fitsGrid, strandedRows } = require('../../contract/form-occupancy.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// `run` is the attempt's one shared state object (runSdkBuildPhases in run.js): what this reads from it was set before the call,
// and what a later step needs is put back on it as soon as it is declared.
function setupFormFields(run) {
  const { spec, provision } = run;

  // Reconcile an EXISTING form to the spec: fetch it, ADD any spec field/sub-grid not already placed
  // (semantic identity = bound fieldName / relationship, so a rebuild never duplicates), PRUNE fields
  // an explicit layout dropped, then push (halt on a 412 conflict), publish, and ensure it's a
  // solution component. This is what makes editing a deployed form actually land.

  // Re-assert `readOnly` / `hidden` on fields already placed on a deployed form.
  //
  // Only the ENABLED state is ever written (`isReadOnly: true`, `visible: false`) - never the
  // negation. A spec that omits the flag means "I am not expressing an opinion", not "make it
  // editable/visible", so blanking here would silently undo a lock or a hide a maker applied in the
  // designer on a field the spec merely happens to list.
  //
  // Consequence, documented rather than worked around: turning a flag back OFF through the spec is
  // not supported - remove the field and let the next build re-add it, or clear it in the designer.
  //
  // EVERY cell of the field is asserted, each on its own. A spec places a field once (the layout gate refuses a
  // second placement), but a deployed form is not bound by that gate: a maker can place the same field in a second
  // section, and a field the spec makes read-only or hidden is so wherever the form shows it. Patching only the
  // first cell left the second one editable or visible. The lookup-label repair walks a field's cells the same way
  // (lookup-cell-labels.js).
  //
  // "Wherever the form shows it" includes the form's HEADER and FOOTER and a tab's own `tabheader` and `tabfooter`, which the SDK does not
  // model: it keeps their XML in the bag of the form (or the tab) and writes it back as it read it (findFieldOuterCells). Those cells are
  // flagged by an edit of the one attribute - the control's `disabled`, the cell's `visible` - and nothing else of the node is touched.
  const applyFieldControlOptions = async (formId, def, want, wantCellByLogical) => {
    for (const logical of want) {
      const wantCell = wantCellByLogical[logical];
      if (!wantCell) continue;
      const wantReadOnly = !!(wantCell.control && wantCell.control.isReadOnly);
      const wantHidden = wantCell.visible === false;
      if (!wantReadOnly && !wantHidden) continue; // nothing asserted for this field
      let form = (await familiesOf(provision).session.getArtifact('form', formId)) || {};
      const cells = findFieldCellLocations(form, logical).length;
      for (let i = 0; i < cells; i++) {
        // Re-read before every cell after the first: each updateElement rewrites the artifact, and a stale pointer
        // would patch whatever now sits at that index. A patch of a cell's own control or visibility moves no cell,
        // so the i-th cell of the field is still the i-th after the earlier writes.
        if (i > 0) form = (await familiesOf(provision).session.getArtifact('form', formId)) || {};
        const loc = findFieldCellLocations(form, logical)[i];
        if (!loc) break;
        if (wantReadOnly) await provision.updateElement('form', formId, `${loc.cellPointer}/control`, { isReadOnly: true });
        if (wantHidden) await provision.updateElement('form', formId, loc.cellPointer, { visible: false });
      }
      // The header, the footer and each tab's own: found on the form as read (the body writes above leave the bags as they were), and
      // located again before each write, as the body cells are.
      const outerCells = findFieldOuterCells(form, logical).length;
      for (let i = 0; i < outerCells; i++) {
        form = (await familiesOf(provision).session.getArtifact('form', formId)) || {};
        const at = findFieldOuterCells(form, logical)[i];
        if (!at) break;
        if (wantReadOnly) await setRawAttribute(formId, at.controlPointer, at.control, 'disabled', 'true', /^(true|1)$/i);
        if (wantHidden) await setRawAttribute(formId, at.cellPointer, at.cell, 'visible', 'false', /^(false|0)$/i);
      }
    }
  };
  run.applyFieldControlOptions = applyFieldControlOptions;

  // Set one attribute of a RAW node of the form's bag - a header or footer cell or control, whose attributes are `a`, a list of
  // [name, value] pairs in document order (findFieldOuterCells). One the node carries is replaced where it stands, so the others
  // keep their order; one it does not is appended; one that already means the wanted state is not written at all (`already` is
  // every spelling of it: the schema's xs:boolean takes "true"/"1" and "false"/"0").
  // See: https://learn.microsoft.com/en-us/power-apps/developer/model-driven-apps/form-xml-schema
  const setRawAttribute = async (formId, pointer, node, name, value, already) => {
    const pairs = Array.isArray(node.a) ? node.a : null;
    const at = pairs ? pairs.findIndex((pair) => Array.isArray(pair) && String(pair[0]).toLowerCase() === name) : -1;
    if (at >= 0) {
      if (already.test(String(pairs[at][1]).trim())) return;
      await provision.updateElement('form', formId, `${pointer}/a/${at}`, [pairs[at][0], value]);
    } else if (pairs) {
      await provision.addElement('form', formId, `${pointer}/a`, [name, value]);
    } else {
      await provision.updateElement('form', formId, pointer, { a: [[name, value]] });
    }
  };

  // ADO 6691205 - repair, on a deployed form, the label an older build gave a lookup cell: only the
  // old default, and only when the spec sets no lookup.displayName (engine/features/forms/lookup-cell-labels.js applies the rule).
  const repairLookupCellLabelsOn = (formId, def) => repairLookupCellLabels({
    provision, formId, entityLogical: def.entityLogicalName, spec, lookupLabels: run.attemptState.dataModel.lookupLabels,
  });
  run.repairLookupCellLabelsOn = repairLookupCellLabelsOn;

  // Remove the rows a cell's departure left holding nothing: its own row, and the rows its row-span
  // covered. An empty `<row/>` renders as a blank line, and one would accumulate per pruned or
  // relocated field. `strandedRows` keeps a row that a row-spanning cell above still reserves (it is
  // occupied, not empty) and never looks at a row this departure did not touch, so an empty row that
  // was already on the form stays. Shared by the prune pass and both move paths.
  const removeStrandedRows = async (formId, sectionPointer, rowIndex, span) => {
    const form = await familiesOf(provision).session.getArtifact('form', formId) || {};
    const section = run.sectionAt(form, sectionPointer);
    if (!section) return;
    // Bottom-up, so each removal leaves the earlier indexes valid without a re-read.
    for (const i of strandedRows(section.rows || [], rowIndex, span)) {
      await provision.removeElement('form', formId, `${sectionPointer}/rows/${i}`);
    }
  };
  run.removeStrandedRows = removeStrandedRows;
  // The departing cell's rowspan, read BEFORE it leaves: once it is gone, the rows it covered can only
  // be found from this number.
  const departingSpan = (form, location) => Number((run.cellAt(form, location) || {}).rowspan) || 1;
  run.departingSpan = departingSpan;

  const applyFieldPositions = async (formId, def, vacated, newCells) => {
    const original = await familiesOf(provision).session.getArtifact('form', formId) || {};
    let planned = JSON.parse(JSON.stringify(original));
    const affected = new Set();
    const departed = new Set();
    const narrowed = [];
    const newFields = new Set();
    for (const queued of newCells) {
      // The section the cell was queued for, found again as it is now (see queuedSectionPointer). Were it gone the field
      // goes where a field with no section goes, rather than being lost - or halting the build on a pointer that
      // addresses nothing.
      let sectionPointer = run.queuedSectionPointer(planned, queued);
      if (!sectionPointer) {
        const rowsPointer = run.firstFieldSectionRowsPointer(planned);
        if (!rowsPointer) {
          run.reportLayoutSkip(`form ${def.name}: '${queued.logical}' was not added \u2014 the form has no section to put it in.`);
          continue;
        }
        sectionPointer = rowsPointer.slice(0, -'/rows'.length);
        run.reportLayoutSkip(`form ${def.name}: '${queued.logical}' was added to the first section of the form \u2014 the section the layout names for it was no longer there.`, formId);
      }
      run.appendCellPacked(planned, sectionPointer, queued.cell);
      affected.add(sectionPointer);
      newFields.add(queued.logical);
    }
    const place = (logical, anchor, before = false) => {
      const move = planFieldAdjacent(planned, logical, anchor, def.name, before);
      if (move.warning) {
        run.reportLayoutSkip(move.warning);
        return false;
      }
      if (!move.affected) return true;
      planned = move.form;
      for (const pointer of move.affected) affected.add(pointer);
      if (move.departed) departed.add(move.departed);
      if (move.narrowed) narrowed.push({ logical, ...move.narrowed });
      return true;
    };
    if (def.__explicitLayout) placeNewFieldsByList(def, newFields, place);

    // An accepted adjacency can be broken when its anchor moves later: [area|code] [notes|name]
    // plus a new extra must settle code-after-area BEFORE notes-after-code, regardless of key order.
    const anchors = new Map(Object.entries(def.__fieldPositions || {}));
    const dependents = new Map();
    const pending = new Map();
    for (const [logical, anchor] of anchors) {
      pending.set(logical, anchors.has(anchor) ? 1 : 0);
      if (!dependents.has(anchor)) dependents.set(anchor, []);
      dependents.get(anchor).push(logical);
    }
    const order = [...anchors.keys()].filter((logical) => pending.get(logical) === 0);
    for (let i = 0; i < order.length; i += 1) {
      for (const child of dependents.get(order[i]) || []) {
        pending.set(child, pending.get(child) - 1);
        if (pending.get(child) === 0) order.push(child);
      }
    }
    const skipped = new Set([...anchors.keys()].filter((logical) => pending.get(logical) > 0));
    if (skipped.size) {
      // Validation rejects cycles; direct library callers still get a bounded, non-fatal refusal.
      run.reportLayoutSkip(`form ${def.name}: 'after' placements were skipped because their anchors contain a cycle: `
        + [...skipped].map((logical) => `'${logical}' after '${anchors.get(logical)}'`).join(', ') + '.');
    }
    for (const logical of order) {
      if (!place(logical, anchors.get(logical))) skipped.add(logical);
    }
    for (const [logical, anchor] of anchors) {
      if (skipped.has(logical)) continue;
      const from = findFieldCellLocation(planned, logical);
      const to = findFieldCellLocation(planned, anchor);
      if (!from || !to) continue;
      if (from.sectionPointer !== to.sectionPointer || from.flatIndex !== to.flatIndex + 1) {
        run.reportLayoutSkip(`form ${def.name}: placement of '${logical}' after '${anchor}' remains unsatisfied `
          + '- the fields are not adjacent in section-flat order. Adjust the layout in the maker.');
      }
    }
    if (!affected.size) return;

    // moveElement followed by row copies/trimming persisted [area|code|name] [name] on a failed
    // trim, with the SAME IDs twice. A single SDK mutation persists the complete plan or its prior
    // state. Cross-section moves replace /tabs once so source removal and destination insertion
    // cannot be interrupted separately. Existing cell/control IDs and opaque state are copied.
    if (affected.size === 1) {
      const [pointer] = affected;
      const section = run.sectionAt(planned, pointer);
      if (section) await provision.updateElement('form', formId, pointer + '/rows', section.rows);
    } else {
      await provision.updateElement('form', formId, '/tabs', planned.tabs);
    }
    for (const name of departed) vacated.add(name);
    for (const note of narrowed) run.warnNarrowedField(formId, def.name, note.logical, note.destination, note.landing);
  };
  run.applyFieldPositions = applyFieldPositions;
  // One placement path keeps new listed fields and targeted anchors from disagreeing about
  // carried rowspan capacity.
  // SECTION-FLAT adjacency, not row-local: [count|name] [code] becomes [count|code] [name].
  // A splice into a full row must split its trailing cells immediately below, not append them at
  // the section's end. Plan against a copy first: a rowspan can make that split, or even a whole-row
  // move, unsafe. A declined layout nicety must leave no half-applied move or overflowing push.
  const planFieldAdjacent = (form, logical, anchor, formName, before = false) => {
    const from = findFieldCellLocation(form, logical);
    const to = findFieldCellLocation(form, anchor);
    // An absent anchor may simply be a column this layout does not place.
    if (!from || !to) return {};
    const alreadyPlaced = from.sectionPointer === to.sectionPointer && from.flatIndex === to.flatIndex + (before ? -1 : 1);
    const source = run.sectionAt(form, from.sectionPointer);
    const destination = run.sectionAt(form, to.sectionPointer);
    const span = departingSpan(form, from);
    const landing = run.landingSpans(run.cellAt(form, from), {}, undefined, destination);
    // Earlier releases could persist an adjacent but overfull row. Repair its width once without
    // moving the field; a valid adjacent layout remains a true no-op.
    if (alreadyPlaced && rowOccupancy(destination.rows)[from.rowIndex].used <= landing.gridWidth) return {};
    const skip = (reason) => ({ warning: `form ${formName}: placement of '${logical}' ${before ? 'before' : 'after'} '${anchor}' `
      + `was skipped - ${reason}. Adjust the layout in the maker.` });
    // A field is never placed into a section the engine owns - the Notes timeline's rows are spacers its cell
    // spans, and a sub-grid host holds nothing else. The anchor can only be here because a maker put a field
    // into the host; positioning another control beside it would put the engine's own section's layout in
    // the spec's hands.
    if (!alreadyPlaced && isEngineHostSection(destination)) {
      return skip('the anchor sits in a section the build owns (the Notes timeline or a sub-grid), which no field is placed into');
    }
    const fits = (candidate) => [from.sectionPointer, to.sectionPointer].every((pointer) => {
      const section = run.sectionAt(candidate, pointer);
      return fitsGrid(section.rows || [], Number(section.columns) || 1);
    });
    const project = () => {
      // getArtifact may return the stored tree itself; preflight must never mutate that live value.
      const candidate = JSON.parse(JSON.stringify(form));
      if (landing.narrowed) run.cellAt(candidate, from).colspan = landing.colspan;
      return candidate;
    };
    let rowMove = false;
    let index;
    let candidate;
    // A reserved source row must stay even after its cell leaves. Moving a row-spanning cell as a
    // whole row would also leave its formerly covered empty rows behind, so it uses the cell route.
    if (!alreadyPlaced && !before && from.rowCellCount === 1 && to.cellIndex === to.rowCellCount - 1 && span === 1
      && run.rowReservationAt(source.rows, from.rowIndex) === 0) {
      candidate = project();
      const sourceRows = run.sectionAt(candidate, from.sectionPointer).rows;
      const targetRows = run.sectionAt(candidate, to.sectionPointer).rows;
      index = to.rowIndex + 1;
      // The SDK removes first, then splices into the already-resolved target array.
      if (from.rowsPointer === to.rowsPointer && from.rowIndex < index) index -= 1;
      const [row] = sourceRows.splice(from.rowIndex, 1);
      targetRows.splice(index, 0, row);
      rowMove = fits(candidate);
    }
    if (!rowMove) {
      candidate = project();
      const sourceRows = run.sectionAt(candidate, from.sectionPointer).rows;
      const targetRows = run.sectionAt(candidate, to.sectionPointer).rows;
      if (!alreadyPlaced) {
        const [cell] = sourceRows[from.rowIndex].cells.splice(from.cellIndex, 1);
        index = to.cellIndex + (before ? 0 : 1);
        if (from.cellsPointer === to.cellsPointer && from.cellIndex < index) index -= 1;
        targetRows[to.rowIndex].cells.splice(index, 0, cell);
        if (from.rowPointer !== to.rowPointer) {
          for (const ri of strandedRows(sourceRows, from.rowIndex, span)) sourceRows.splice(ri, 1);
        }
      }
      const target = findFieldCellLocation(candidate, alreadyPlaced ? logical : anchor);
      const row = targetRows[target.rowIndex];
      const occupancy = rowOccupancy(targetRows)[target.rowIndex];
      if (occupancy.used > landing.gridWidth) {
        // rowsFromCells packs WIDTH only. Splitting under a carried span, or moving a cell that
        // follows a spanning one in this row, would lose the maker's reservation/spacer geometry.
        if (occupancy.reserved || run.reflowBreaksReservation([row])) {
          return skip('splitting the anchor row would disturb a row-spanning reservation');
        }
        const packed = rowsFromCells(row.cells, landing.gridWidth);
        targetRows.splice(target.rowIndex, 1, { ...row, cells: packed[0].cells }, ...packed.slice(1));
      }
      if (!fits(candidate)) {
        return skip('the resulting rows would overflow the section grid after counting colspans and row-spanning reservations');
      }
    }
    // A declined move must keep both the maker's span and the vacated-section sweep unchanged.
    return {
      form: candidate,
      affected: [from.sectionPointer, to.sectionPointer],
      departed: from.sectionPointer !== to.sectionPointer && source.name ? String(source.name).toLowerCase() : null,
      narrowed: landing.narrowed ? { destination: destination.name || to.sectionPointer, landing } : null,
    };
  };
  // Only cells CREATED by this reconcile take the listed position. Existing fields keep their
  // relative order. A leading run of new fields anchors before an established successor first;
  // anchoring its first cell to another appended new cell would leave the whole run at the end.
  const placeNewFieldsByList = (def, newFields, place) => {
    for (const tab of def.tabs || []) for (const column of tab.columns || []) for (const section of column.sections || []) {
      const fields = formFieldLogicals({ tabs: [{ columns: [{ sections: [section] }] }] });
      for (let i = 0; i < fields.length; i += 1) {
        const logical = fields[i];
        if (!newFields.has(logical)) continue;
        const previous = fields[i - 1];
        const next = fields.slice(i + 1).find((field) => !newFields.has(field)) || fields[i + 1];
        const anchor = previous || next;
        if (anchor) place(logical, anchor, !previous);
      }
    }
  };

  // Identity of a deployed tab/section across rebuilds, in descending order of confidence:
  //   1. NAME  - what the compiler emits, so a form this plugin created matches itself exactly.
  //   2. LABEL - what the author sees and types; survives a name this plugin did not choose
  //      (a form built in Maker, or by a much older version).
  //   3. POSITION - last resort, and the one that makes an AUTO -> EXPLICIT migration converge.
  //      The auto layout emits `tab_general`/`section_general`, while an explicit layout with no
  //      authored names emits `tab_0`/`section_0_0` - so name matching alone would append a second
  //      tab to every form this plugin had already built, on every single rebuild.
  // A container is CREATED only when all three miss, which is what stops a rebuild duplicating one.
  //
  // `claimed` carries the indices an EARLIER want already took. Without it every want is matched
  // independently, and because the compiler substitutes a DEFAULT label for an unlabeled container
  // ('General' for a tab, 'Details' for a section), an author who labels nothing produces several
  // wants with an identical label - the label pass then returns index 0 for all of them and the
  // whole layout collapses into one container. Position has the same failure with repeated indices.
  //
  // `skip` hides containers the weaker passes must not claim. Only NAME may match them, because a
  // name is positive evidence and a label/position is not.
  // Send only the keys that actually differ, so a rebuild that changes nothing issues no writes.
  const diffPatch = (live, want, keys) => {
    const patch = {};
    for (const k of keys) if (want[k] !== undefined && live[k] !== want[k]) patch[k] = want[k];
    return patch;
  };
  run.diffPatch = diffPatch;
}

module.exports = { setupFormFields };
