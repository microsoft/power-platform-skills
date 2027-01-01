'use strict';
// One attempt's run state, part 5: form shells, subgrid placement, quick views and form events.
// Moved from runSdkBuildPhases unchanged; its closure variables are read from and put on `run`.

// Pure App Spec -> canonical SDK intent compiler (new form topology + generic-surface intents).
const {
  findSectionLocation,
  subgridSectionIntent,
  formEventsRegionIntent,
  eventHandlerKey,
  eventHandlersOf,
  firstColumnSectionsPointer,
} = require('../../features/forms/artifact-intent.js');
const { KEY, FORM_WRITES } = require('../../features/forms/form-parts.js');
const { isEngineHostSection } = require('../../contract/form-container-match.js');
const { columnSequence, neighbourOf, findGridSection: findSubgridSection } = require('../../contract/form-subgrid-placement.js');
const { refusal } = require('../../transport/retry-policy.js');
const { FORM_EVENTS, QUICK_VIEW_CLASS_ID, SUBGRID_CLASS_ID } = require('./common.js');
const { createCancelController } = require('../../ports/cancel.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// `run` is the attempt's one shared state object (runSdkBuildPhases in engine/build/writer/run.js): what this reads from it was set before the call,
// and what a later step needs is put back on it as soon as it is declared.
function setupFormGrids(run) {
  const { opts, provision } = run;
  const { clock } = run.ports;

  // --- Form authoring via the SDK's generic surface (addElement/updateElement/removeElement) -------
  // The new SDK removed the per-artifact form mutators; a form is built as canonical intent
  // (../../engine/features/forms/artifact-intent.js) and applied through the generic surface.
  //
  // EVERY read/mutate call below is awaited because the SDK's generic surface is ASYNC as of the
  // upstream "300s cache staleness with async revalidating reads" change: getArtifact, addElement,
  // updateElement, removeElement, moveElement, findElements and queryTree all return Promises now
  // (a read may re-fetch from the server before serving a cached copy). Dropping an `await` here
  // does NOT throw - a Promise is truthy, so the `|| {}` fallbacks stay dormant and the pure
  // helpers below silently see a Promise instead of an artifact (hasSubgrid -> false -> duplicate
  // sub-grid; findFieldCellPointer -> null -> the field is never pruned). That silence is why
  // scripts/tests/sdk-async-surface.test.js scans this file for bare calls.

  // Create a NEW form body: create a MINIMAL form (the adapter seeds one default tab), append each
  // compiled tab (addElement recursively mints cell/section/tab ids - updateElement does NOT, so a
  // coarse whole-tab insert is the adapter-blessed path), then drop the seed tab at index 0. Every
  // intermediate state keeps >=1 tab, so the structural validator never rejects an empty form.
  const createFormShell = async (def) => {
    // `description` is new on forms in this SDK uptake (dashboards, rows in the same systemform
    // table, always had it). Passed only when the spec sets one: omitted on push it is not written,
    // so an existing server-side description survives an edit that did not set one.
    const art = await provision.createArtifact('form', { name: def.name, entityLogicalName: def.entityLogicalName, formType: def.formType, status: def.status, ...(def.description ? { description: def.description } : {}) });
    const tabs = def.tabs || [];
    // Sequential (not Promise.all): tab ORDER is the on-form order, and addElement appends.
    for (const tab of tabs) await provision.addElement('form', art.id, '/tabs', tab);
    // Drop the adapter's seed tab (my tabs were appended after it) - but ONLY if I actually added at
    // least one tab, so a degenerate spec with an empty `tabs: []` still leaves the valid seed tab
    // rather than a tab-less form the designer can't open.
    if (tabs.length > 0) await provision.removeElement('form', art.id, '/tabs/0');
    return art.id;
  };
  run.createFormShell = createFormShell;

  const normClassId = (id) => String(id || '').replace(/[{}]/g, '').toUpperCase();

  // A form hosts at most one sub-grid per relationship, so a sub-grid's semantic identity is its
  // RelationshipName. Scan the fetched form's controls so a rebuild does not splice a duplicate.
  const hasSubgrid = (formJson, relationshipName) => {
    for (const t of formJson.tabs || []) for (const col of t.columns || []) for (const s of col.sections || []) for (const r of s.rows || []) for (const c of r.cells || []) {
      const ctrl = c.control;
      if (ctrl && normClassId(ctrl.classId) === SUBGRID_CLASS_ID && ctrl.parameters && ctrl.parameters.RelationshipName === relationshipName) return true;
    }
    return false;
  };

  const noTabFor = (def, sg) => run.result[FORM_WRITES].leftOut(def, KEY.grid(sg.relationshipName), 'the form has no tab to put it in', false);

  // Add each sub-grid to the form in its OWN full-width (1-column) section (#5), skipping any already
  // present (idempotent rebuild). Re-reads the form between adds so the sections pointer stays valid.
  // A sub-grid used to be spliced as a single cell into the first field section's rows, which rendered
  // it half-width inside a 2-column section; giving it a dedicated section makes the related list span
  // the form. `sg.label` is already resolved to the child's display name by the forms phase.
  //
  // A grid that declares no placement (`tab` / `column` / `after` / `before`) goes where it always has: the end
  // of the first tab's first form-column, and is never moved. One that does is put where it says, and a rebuild
  // CONVERGES it there - see placeGridSection below. `ctx` carries what the topology pass
  // resolved on an existing explicit layout ({ topology, sectionTargets }); a form this run created, or an auto
  // layout, has none and resolves the layout's names on the form itself.
  //
  // The order the grids are placed in matters. Those that name no anchor (no key, or a tab only) are appended to
  // the end of their column first, in declared order, as they always were. The anchored ones follow, each put
  // DIRECTLY beside the nearest token toward its anchor that is on the form already: `after` grids in declared
  // order, so a grid sharing an anchor with an earlier one lands after it; `before` grids in REVERSE declared
  // order, so the one declared last sits against the anchor and the earlier ones in front of it.
  const addSubgrids = async (formId, def, ctx) => {
    const subs = def.__subgrids || [];
    // The anchored grids of each layout form-column, in declared order: what a column's sequence is built from.
    const groups = new Map();
    for (const sg of subs) {
      const resolved = sg.placement && sg.placement.resolved;
      if (!resolved || !resolved.anchor) continue;
      const key = `${resolved.tabIndex}:${resolved.columnIndex}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push({ key: String(sg.relationshipName).toLowerCase(), [resolved.anchor.side]: resolved.anchor.name });
    }
    const sideOf = (sg) => (sg.placement && sg.placement.resolved.anchor ? sg.placement.resolved.anchor.side : null);
    for (const sg of subs) {
      if (sideOf(sg)) continue;
      if (sg.placement) {
        await placeGridSection(formId, def, sg, groups, ctx);
        continue;
      }
      if (hasSubgrid(await familiesOf(provision).session.getArtifact('form', formId) || {}, sg.relationshipName)) continue;
      const sectionsPtr = firstColumnSectionsPointer(await familiesOf(provision).session.getArtifact('form', formId) || {});
      if (!sectionsPtr) { noTabFor(def, sg); continue; }
      await provision.addElement('form', formId, sectionsPtr, subgridSectionIntent({ subgridClassId: SUBGRID_CLASS_ID, targetEntity: sg.targetEntity, relationshipName: sg.relationshipName, viewId: sg.viewId, label: sg.label }));
    }
    for (const sg of subs.filter((s) => sideOf(s) === 'after')) await placeGridSection(formId, def, sg, groups, ctx);
    for (const sg of subs.filter((s) => sideOf(s) === 'before').reverse()) await placeGridSection(formId, def, sg, groups, ctx);
  };
  run.addSubgrids = addSubgrids;

  // --- sub-grid placement (engine/contract/form-subgrid-placement.js) ------------------------------------------------

  const columnAtPointer = (form, pointer) => {
    const t = String(pointer || '').split('/').filter(Boolean);
    if (t.length !== 4) return null;
    const tab = (form.tabs || [])[Number(t[1])];
    return (tab && (tab.columns || [])[Number(t[3])]) || null;
  };
  const columnPointerOfSection = (pointer) => String(pointer).replace(/\/sections\/\d+$/, '');
  // `/tabs/<ti>/columns/<ci>` -> the two indices, for naming the tab and form-column in a report.
  const columnIndicesOf = (columnPointer) => {
    const t = String(columnPointer).split('/').filter(Boolean);
    return { ti: Number(t[1]), ci: Number(t[3]) };
  };
  const tabNameAt = (form, ti) => ((form.tabs || [])[ti] || {}).name || `#${ti + 1}`;

  // The section a form holds a relationship's sub-grid control in, with its pointers (engine/contract/form-subgrid-placement.js
  // finds it; `engine` says the build owns it). A grid a maker put in a section of their own is found too, but it
  // is not the build's to move.
  const findGridSection = (form, relationshipName) => {
    const hit = findSubgridSection(form.tabs, relationshipName);
    if (!hit) return null;
    const columnPointer = `/tabs/${hit.ti}/columns/${hit.ci}`;
    return Object.assign(hit, { columnPointer, listPointer: `${columnPointer}/sections`, pointer: `${columnPointer}/sections/${hit.si}` });
  };

  // The recorded section targets address sections by index, so adding a section to a column pushes the ones after
  // it up and taking one out pulls them down. Corrected here, so the prune and the vacated-section sweep that
  // run after the sub-grids still resolve every section the topology pass gave them.
  const shiftSectionTargets = (targets, listPointer, index, delta) => {
    for (const t of Object.values(targets || {})) {
      const m = t && /^(.*\/sections)\/(\d+)$/.exec(String(t.pointer || ''));
      if (!m || m[1] !== listPointer) continue;
      const at = Number(m[2]);
      if (delta > 0 ? at >= index : at > index) t.pointer = `${listPointer}/${at + delta}`;
    }
  };

  // Where the layout's tab `wantTabIndex` is on the live form: the index the topology pass matched it to on an
  // explicit layout, else the tab of that name (a form this run created has its tabs where the compiler put them;
  // an auto layout's only tab is `tab_general`). -1 when it cannot be found.
  const deployedTabIndex = (form, def, wantTabIndex, ctx) => {
    if (ctx && ctx.topology) {
      const matched = ctx.topology.tabIndexOf[wantTabIndex];
      return Number.isInteger(matched) && (form.tabs || [])[matched] ? matched : -1;
    }
    const name = ((def.__subgridLayout || [])[wantTabIndex] || {}).name;
    return (form.tabs || []).findIndex((t) => String((t && t.name) || '').toLowerCase() === name);
  };

  // The live section a layout section name stands for: the section the topology pass matched it to - which can
  // carry another name, matched by label or position - else the section of that name, never an engine host that
  // shares it. `{ pointer, section }`, or null.
  const deployedSectionByName = (form, name, ctx) => {
    const targets = ctx && ctx.sectionTargets;
    const key = targets ? Object.keys(targets).find((k) => k.toLowerCase() === name) : undefined;
    if (key !== undefined) {
      const pointer = run.resolveSectionPointer(form, targets[key]);
      const section = pointer && run.sectionAt(form, pointer);
      if (section) return { pointer, section };
    }
    const loc = findSectionLocation(form, name, (s) => !isEngineHostSection(s));
    return loc ? { pointer: loc.pointer, section: loc.section } : null;
  };

  // The form-column a placed grid belongs in on the live form - where its anchor is, or the tab (and column) it
  // names - or null when the layout name it is placed by cannot be found there.
  const gridDestination = (form, def, sg, ctx) => {
    const resolved = sg.placement.resolved;
    if (resolved.anchor) {
      const at = deployedSectionByName(form, resolved.anchor.name, ctx);
      return at ? { columnPointer: columnPointerOfSection(at.pointer), anchored: true } : null;
    }
    const ti = deployedTabIndex(form, def, resolved.tabIndex, ctx);
    if (ti < 0) return null;
    const ci = resolved.createColumn;
    if (!((form.tabs[ti].columns || [])[ci])) return null;
    return { columnPointer: `/tabs/${ti}/columns/${ci}`, tabIndex: ti, anyColumn: resolved.columnIndex === undefined, anchored: false };
  };

  // The live index, in the column at `columnPointer`, of one token of a column's sequence - a section of the
  // layout or an engine grid section - or undefined when it is not in that column.
  const tokenIndexIn = (form, columnPointer, token, ctx) => {
    if (token.grid !== undefined) {
      const hit = findGridSection(form, token.grid);
      return hit && hit.engine && hit.columnPointer === columnPointer ? hit.si : undefined;
    }
    const at = deployedSectionByName(form, token.section, ctx);
    if (!at || columnPointerOfSection(at.pointer) !== columnPointer) return undefined;
    return Number(at.pointer.slice(at.pointer.lastIndexOf('/') + 1));
  };

  // The column's sequence of layout sections and anchored grids (columnSequence) for the layout column a placed
  // grid is anchored in.
  const gridSequence = (def, resolved, groups) => {
    const column = ((def.__subgridLayout || [])[resolved.tabIndex] || { columns: [] }).columns[resolved.columnIndex] || { sections: [] };
    return columnSequence(column.sections, groups.get(`${resolved.tabIndex}:${resolved.columnIndex}`) || []);
  };

  // Where an ANCHORED grid goes in its column right now: DIRECTLY beside the nearest token of its sequence toward
  // its anchor that is already in the column (neighbourOf) - right after it for an `after` grid, right before it
  // for a `before` grid. `gap` is the insertion point in the column as it stands, i.e. the index the grid would
  // be inserted before. That is where a fresh build puts the grid, so a rebuilt form and a new one agree.
  const anchoredPosition = (form, columnPointer, seq, gridKey, ctx) => {
    const near = neighbourOf(seq, gridKey, (token) => tokenIndexIn(form, columnPointer, token, ctx) !== undefined);
    if (!near) return null;
    const refIndex = tokenIndexIn(form, columnPointer, near.token, ctx);
    return { side: near.side, token: near.token, refIndex, gap: near.side === 'after' ? refIndex + 1 : refIndex };
  };

  // Put ONE placed grid where the spec says: add its section when it has none, and when the build's own section
  // for it is somewhere else - the end of the first tab, where an earlier build appended it, behind the Notes
  // section, in another form-column - MOVE that same section: its id, its control, anything a maker set on it
  // travel with it. An anchored grid ends DIRECTLY beside its anchor (anchoredPosition); a grid that names only a
  // tab (and column) is put at the end of that column and, once in it, left where it is.
  //
  // Only the grid moves. The fewest-moves planner the topology pass orders sections with (planOrderMoves) is NOT
  // used here because it moves whichever section is cheapest - and where the Notes section sits between the
  // anchor and a grid an older build appended after it, that is the authored section or the timeline, leaving the
  // Notes section in the middle of the form. What a placement never does: touch a grid in a section the build did
  // not create, or move one the spec does not place.
  const placeGridSection = async (formId, def, sg, groups, ctx) => {
    const form = await familiesOf(provision).session.getArtifact('form', formId) || {};
    const existing = findGridSection(form, sg.relationshipName);
    const dest = gridDestination(form, def, sg, ctx);
    const warn = (message) => { if (typeof opts.warn === 'function') opts.warn(message); };
    const shown = `the sub-grid for '${sg.targetEntity}'`;
    if (!dest) {
      // The tab or section the layout names is not on this form - the spec gate cannot see a deployed form. The
      // grid is still added where it always goes, so it is never lost to an unresolvable placement.
      const r = sg.placement.resolved;
      run.reportLayoutSkip(`form ${def.name}: ${shown} was not placed ${r.anchor ? `${r.anchor.side} section '${r.anchor.name}'` : `in tab '${(def.__subgridLayout[r.tabIndex] || {}).name}'`}`
        + ' \u2014 the deployed form has no such section or tab to place it by'
        + `${existing ? '; it stays where it is' : ', so it was added at the end of the first tab'}. Adjust the layout in the maker.`);
      if (existing) return;
      const sectionsPtr = firstColumnSectionsPointer(form);
      if (!sectionsPtr) noTabFor(def, sg);
      else await provision.addElement('form', formId, sectionsPtr, subgridSectionIntent({ subgridClassId: SUBGRID_CLASS_ID, targetEntity: sg.targetEntity, relationshipName: sg.relationshipName, viewId: sg.viewId, label: sg.label }));
      return;
    }
    const listPointer = `${dest.columnPointer}/sections`;
    const sectionCount = ((columnAtPointer(form, dest.columnPointer) || {}).sections || []).length;
    const resolved = sg.placement.resolved;
    const seq = dest.anchored ? gridSequence(def, resolved, groups) : null;
    const gridKey = String(sg.relationshipName).toLowerCase();
    const position = dest.anchored ? anchoredPosition(form, dest.columnPointer, seq, gridKey, ctx) : null;
    // The insertion point as the column stands now: beside the neighbour for an anchored grid, the end otherwise.
    const gap = position ? position.gap : sectionCount;
    const to = columnIndicesOf(dest.columnPointer);
    const where = `tab '${tabNameAt(form, to.ti)}' (form-column ${to.ci + 1})`;
    if (existing) {
      const name = existing.section.name || `#${existing.si + 1}`;
      const sameColumn = existing.listPointer === listPointer;
      // Already where the spec puts it - directly beside its neighbour, or in the tab (and form-column) it names:
      // nothing to write, and nothing to report either. The report below is advice for a grid that is NOT in place
      // ("move that section"); one that already is has nothing to move, and a notice that repeats on every rebuild
      // is one a maker learns to ignore.
      const inPlace = dest.anchored
        ? !!position && sameColumn && existing.si === (position.side === 'after' ? position.refIndex + 1 : position.refIndex - 1)
        : (dest.anyColumn ? existing.ti === dest.tabIndex : existing.columnPointer === dest.columnPointer);
      if (inPlace) return;
      if (!existing.engine) {
        run.reportLayoutSkip(`form ${def.name}: ${shown} sits in section '${name}', which this build did not create, `
          + 'so it was left there. Move that section in the maker, or delete it to let the build place a grid of its own.');
        return;
      }
      // moveElement removes the section before it inserts, so within one column an insertion point below the
      // section's own index is one lower once it has gone.
      const index = sameColumn && existing.si < gap ? gap - 1 : gap;
      await provision.moveElement('form', formId, existing.pointer, listPointer, { index });
      shiftSectionTargets(ctx && ctx.sectionTargets, existing.listPointer, existing.si, -1);
      shiftSectionTargets(ctx && ctx.sectionTargets, listPointer, index, 1);
      const from = `from tab '${tabNameAt(form, existing.ti)}' (form-column ${existing.ci + 1}) `;
      if (position) {
        const next = position.token.section !== undefined ? `section '${position.token.section}'`
          : `the sub-grid for '${((def.__subgrids || []).find((s) => String(s.relationshipName).toLowerCase() === position.token.grid) || {}).targetEntity || position.token.grid}'`;
        warn(`form ${def.name}: moved ${shown} (section '${name}') ${sameColumn ? '' : from}to sit directly ${position.side} ${next}, in ${where}, where subgrids[] places it.`);
      } else {
        warn(`form ${def.name}: moved ${shown} (section '${name}') ${from}to ${where}, where subgrids[] places it.`);
      }
      return;
    }
    const intent = subgridSectionIntent({ subgridClassId: SUBGRID_CLASS_ID, targetEntity: sg.targetEntity, relationshipName: sg.relationshipName, viewId: sg.viewId, label: sg.label });
    if (!dest.anchored) {
      // The end of the column: appended, so no recorded section moves.
      await provision.addElement('form', formId, listPointer, intent);
      return;
    }
    await provision.addElement('form', formId, listPointer, intent, { position: { index: gap } });
    shiftSectionTargets(ctx && ctx.sectionTargets, listPointer, gap, 1);
  };

  // A quick-view's semantic identity is the lookup field it renders through (one quick-view per lookup).
  const hasQuickView = (formJson, lookupFieldName) => {
    for (const t of formJson.tabs || []) for (const col of t.columns || []) for (const s of col.sections || []) for (const r of s.rows || []) for (const c of r.cells || []) {
      const ctrl = c.control;
      if (ctrl && normClassId(ctrl.classId) === QUICK_VIEW_CLASS_ID && String(ctrl.fieldName || '').toLowerCase() === String(lookupFieldName).toLowerCase()) return true;
    }
    return false;
  };
  run.hasQuickView = hasQuickView;

  // Wire onload/onsave/onchange handlers into the form's root-bag <events> region. First build: the
  // region doesn't exist -> add it whole. Rebuild: MERGE (append only handlers not already present,
  // keyed by event, column of an onchange, function and library) so a re-run never duplicates a handler or appends a second
  // <events> root. The adapter mints each handlerUniqueId at serialize (we omit it).
  const wireFormEvents = async (formId, events) => {
    const wanted = (events || []).filter((ev) => FORM_EVENTS.has(ev.event) && ev.library && ev.function);
    if (!wanted.length) return false;
    const form = await familiesOf(provision).session.getArtifact('form', formId) || {};
    const bagC = (form.bag && form.bag.c) || [];
    const regionIdx = bagC.findIndex((e) => e && e.node && e.node.n === 'events');
    if (regionIdx < 0) {
      const nextI = bagC.reduce((m, e) => Math.max(m, e.i), -1) + 1;
      await provision.addElement('form', formId, '/bag/c', { i: nextI, node: formEventsRegionIntent(wanted) });
      return true;
    }
    // Existing region: append only handlers that are on the form nowhere, in no event.
    const existing = new Set(eventHandlersOf(form).map(({ key }) => key));
    let added = false;
    for (const ev of wanted) {
      if (existing.has(eventHandlerKey(ev))) continue;
      await provision.addElement('form', formId, `/bag/c/${regionIdx}/node/c`, formEventsRegionIntent([ev]).c[0]);
      added = true;
    }
    return added;
  };
  run.wireFormEvents = wireFormEvents;

  // Fetch a just-created form before wiring its event handlers, tolerating the workspace-metadata
  // race. AB#6688905.
  //
  // `buildArtifact` resolves once the form ROW exists, but the SDK persists the workspace copy as two
  // files - `.maker-workspace/forms/<id>.json` and `.maker-workspace/.metadata/forms/<id>.meta.json`
  // - and `fetchArtifact` reads the metadata one. Under `mapLimit` several forms are written
  // concurrently, and the reporter hit the window between them:
  //   UNKNOWN: unknown error, open '...\.maker-workspace\.metadata\forms\<id>.meta.json'
  // with the sibling `.json` already on disk. `UNKNOWN` (not ENOENT) is what Windows reports for a
  // concurrent-access/sharing violation, which is why this matches on the PATH rather than the code
  // - matching only ENOENT would miss the shape that was actually observed.
  //
  // A retry is the correct remedy rather than a workaround: the reporter's second identical run
  // succeeded, so the state is transient by construction, and the build is idempotent. Bounded and
  // narrow on purpose - a form whose metadata never lands still fails, with a message that names the
  // race instead of the bare `UNKNOWN` the operator could do nothing with.
  //
  // \u26a0 THE SDK NOW RETRIES TOO, and this is deliberately kept as a SECOND layer rather than deleted.
  // The vendored `WorkspaceManager` retries `EPERM`/`EACCES`/`EBUSY`/`UNKNOWN` on its own and treats a
  // file deleted between its `exists` probe and its open as absent. Two reasons this outer retry still
  // earns its place: the SDK's authors explicitly decline to call that fix MEASURED (a two-process
  // harness never reproduced the failure, so the trigger is environmental - an AV scanner or indexer
  // holding a handle), and an exhausted SDK budget rethrows the bare `UNKNOWN` unchanged, which is the
  // message the operator could do nothing with. The layering costs nothing on the happy path. Delete
  // this only against evidence that the SDK's budget is sufficient, not merely because it exists.
  const isWorkspaceMetadataRace = (err) => {
    const msg = (err && err.message) || String(err || '');
    return /[\\/]\.metadata[\\/]/.test(msg) && /\.meta\.json/.test(msg);
  };
  const fetchFormForWiring = async (id, f) => {
    const attempts = 4;
    let last;
    for (let i = 0; i < attempts; i += 1) {
      try {
        return await familiesOf(provision).session.fetchArtifact('form', id);
      } catch (err) {
        last = err;
        if (!isWorkspaceMetadataRace(err) || i === attempts - 1) break;
        // Linear, not exponential: the writer is a local file flush, so the wait needed is
        // milliseconds - a doubling backoff would spend seconds waiting for something already done.
        // The wait goes through the run's clock; nothing cancels it (the timer it replaced could not be cleared), so its signal is never cancelled.
        await clock.sleep(150 * (i + 1), { cancel: createCancelController().signal });
      }
    }
    if (isWorkspaceMetadataRace(last)) {
      throw refusal(`form ${f && (f.name || f.entity)}: the workspace metadata for this form was still not readable after ${attempts} attempts `
        + `(${(last && last.message) || last}). The form row itself was created \u2014 this is a local workspace write race, not a Dataverse failure. `
        + 'Re-run the same command: the build is idempotent and the metadata will exist on the next run.');
    }
    throw last;
  };
  run.fetchFormForWiring = fetchFormForWiring;
}

module.exports = { setupFormGrids };
