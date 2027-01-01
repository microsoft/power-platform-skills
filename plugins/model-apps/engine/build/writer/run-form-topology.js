'use strict';
// One attempt's run state, part 7: a form's tab and section topology and repacking its section rows.
// Moved from runSdkBuildPhases unchanged; its closure variables are read from and put on `run`.

// Pure App Spec -> canonical SDK intent compiler (new form topology + generic-surface intents).
const { compileFormIntent, findSectionLocation, findSectionById, cellFitsInRow, rowsFromCells } = require('../../features/forms/artifact-intent.js');
const { appliedForm } = require('./view-defs.js');
const { normalizeLanguageCode } = require('../../contract/app-spec.js');
const {
  captionedOnlyIn,
  matchContainer,
  isEngineOwnedSection,
  isEngineHostSection,
  holdsControlOf,
  claimedByAuthoredName,
  planOrderMoves,
} = require('../../contract/form-container-match.js');
const { rowOccupancy, fitsGrid } = require('../../contract/form-occupancy.js');
const { timelineInSection, TIMELINE_CLASS_ID } = require('../../contract/form-timeline.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// When the caption of an existing tab or section may be written. The patch compares the label the SDK answers, which is a caption in another language
// when this account is not shown the one in the build's (captionedOnlyIn): "it differs" then says nothing of the caption that would be written over.
// It is written only when the spec itself changed it since the build last applied from this folder; otherwise it stays as it is stored.
//   held(patch, live, want, kind)   the patch, without a label that may not be written; `kind` is how a message names an authored container
//   say(warn)                       one warning for the captions nothing could be told of: no record of the last build holds them
function captionRule(opts, spec, def, formId) {
  // The language the SDK writes a label in: the build's own, else its default.
  const lcid = normalizeLanguageCode(opts.preResolvedLanguageCode || opts.languageCode || (spec && spec.languageCode)) || 1033;
  const left = [];
  const shown = new Set();
  let applied;
  const appliedLabel = (want, isTab) => {
    if (applied === undefined) {
      const form = appliedForm(opts.baselineSpec, def, formId);
      try { applied = form ? compileFormIntent(opts.baselineSpec, form, { notesClassId: TIMELINE_CLASS_ID }).tabs : []; } catch { applied = []; }
    }
    const all = isTab ? applied : applied.flatMap((t) => (t.columns || []).flatMap((c) => c.sections || []));
    const was = all.find((c) => String(c.name).toLowerCase() === String(want.name).toLowerCase());
    return was && was.label;
  };
  return {
    held(patch, live, want, kind) {
      const only = patch.label === undefined ? null : captionedOnlyIn(live, lcid);
      if (!only) return patch;
      const was = appliedLabel(want, Array.isArray(want.columns));
      if (was !== undefined && was !== want.label) return patch;
      if (was === undefined && kind) { left.push(`${kind} '${want.name}'`); only.forEach((l) => shown.add(l)); }
      const { label: _unread, ...rest } = patch;
      return rest;
    },
    say(warn) {
      if (!left.length) return;
      const one = left.length === 1;
      warn(`form ${def.name}: the caption${one ? '' : 's'} of ${left.slice(0, 6).join(' and ')}${left.length > 6 ? ` and ${left.length - 6} more` : ''} ${one ? 'was' : 'were'} left as ${one ? 'it is' : 'they are'}: `
        + `this account is not shown ${one ? 'it' : 'them'} in language ${lcid}, which the build writes (only in ${[...shown].join(', ')}), and this folder has no record of a build that set ${one ? 'it' : 'them'}. `
        + `To have the spec's, run the build as a user whose language is ${lcid}, or type ${one ? 'it' : 'them'} in Power Apps in that language.`);
    },
  };
}

// `run` is the attempt's one shared state object (runSdkBuildPhases in run.js): what this reads from it was set before the call,
// and what a later step needs is put back on it as soon as it is declared.
function setupFormTopology(run) {
  const { opts, spec, provision, result, diffPatch } = run;

  // Converge an EXISTING form's CONTAINER topology (tabs, form-columns, sections) onto the spec's
  // explicit layout, before any field is placed.
  //
  // Why this exists: the reconcile used to flatten an explicit layout entirely - every field was
  // appended to `firstSectionRowsPointer`, i.e. the first section of the first tab, and no tab or
  // section was ever created or reshaped. Because declaring explicit `tabs` ALSO switches pruning
  // on, an author who moved to an explicit two-column layout to reorganize a deployed form got the
  // old topology, minus any field they had not re-declared, and a successful build (#575).
  //
  // Containers are created EMPTY (`rows: []`) and every field is placed by the single pass that
  // follows. Adding a tab with its compiled cells intact would duplicate any field already on the
  // form elsewhere, and would leave two code paths that can each place a control.
  //
  // Existing containers are UPDATED IN PLACE rather than replaced, so ids - and any control a maker
  // added to a section by hand - survive. `updateElement` merges when both sides are objects, so
  // patching only the differing keys preserves everything else in the container.
  //
  // Returns the desired-section-name -> deployed-section locator map the field pass places through.
  // It cannot re-derive this by name: a position-matched section keeps its own deployed name (it is
  // deliberately NOT renamed, because form scripts and business rules can reference a section name).
  const reconcileFormTopology = async (formId, def) => {
    // An engine-owned section carries its rows INTACT when created: the field pass places only bound
    // fields, so a notes/timeline section created empty would deploy a visible section header
    // promising a control that nothing ever adds.
    const stripRows = (section) => (isEngineOwnedSection(section) ? Object.assign({}, section) : Object.assign({}, section, { rows: [] }));
    // Null-prototype, because this map is keyed by AUTHOR-CONTROLLED section names. On a plain
    // object a section legitimately named `__proto__` would mutate the prototype instead of becoming
    // an own enumerable property, so it would be invisible to `Object.values` - and the
    // vacated-section sweep would then treat a section the layout explicitly claimed as unclaimed.
    //
    // Only AUTHORED wants are recorded: the map routes the author's fields. The compiler's notes section
    // is also named `section_notes`, and an authored section may be too - recording the engine's want
    // after the author's replaced the author's target, and the field pass then poured the author's fields
    // into the timeline and the sweep removed the emptied authored section. An engine section routes no
    // field, and the sweep never removes a section that still holds its control.
    const sectionTargets = Object.create(null);
    const wantTabs = def.tabs || [];
    // The section names the AUTHOR declared, computed by the compiler from the spec with the same
    // function verify uses, so the label and position passes cannot hand one want's named section to
    // another (see claimedByAuthoredName) - and build and verify skip the same containers.
    const authoredSectionNames = new Set(def.__authoredSectionNames || []);
    // ...and the subset the author NAMED. Only those are looked for across the form (see the form-wide
    // lookup below): a generated name encodes the section's place.
    const namedSectionNames = new Set(def.__namedSectionNames || []);
    // A section MOVE shifts its siblings: the ones after it in the source column slide up one. Every
    // recorded target pointer there is corrected, not only the name-less ones resolveSectionPointer
    // falls back to - the vacated-section sweep also treats recorded pointers as claims, and a stale
    // one would spare a section it should reclaim. Nothing recorded can sit at or after the INSERTION
    // point: the target column's own matches all precede it, and every other column's matches live in
    // that column (an authored name hit in another column is moved, never recorded in place; an engine
    // want, which is never moved, is never recorded at all).
    const shiftRecordedSectionPointers = (fromPointer) => {
      const split = (p) => { const m = /^(.*\/sections)\/(\d+)$/.exec(p || ''); return m ? { list: m[1], index: Number(m[2]) } : null; };
      const from = split(fromPointer);
      if (!from) return;
      for (const t of Object.values(sectionTargets)) {
        const at = t && split(t.pointer);
        if (at && at.list === from.list && at.index > from.index) t.pointer = at.list + '/' + (at.index - 1);
      }
    };
    // Indices already taken by an earlier want, so two wants can never converge on one container.
    const claimedTabs = new Set();
    const claimedSections = new Map(); // column pointer -> Set(index)
    const claimedIn = (key) => { if (!claimedSections.has(key)) claimedSections.set(key, new Set()); return claimedSections.get(key); };
    const warn = (message) => { if (typeof opts.warn === 'function') opts.warn(message); };
    const captions = captionRule(opts, spec, def, formId);
    // Every tab is matched - or created - before any section is touched, so that the tabs can be put in
    // the layout's order first: the section pass records section pointers under their tab's index, and
    // ordering the tabs after it would shift those.
    const tabIndexOf = []; // want index -> deployed tab index (a hole when the tab could not be placed)
    // A tab another tab of the layout claims by NAME is matched only by that name (claimedByAuthoredName)
    // - the rule sections follow, and verify's rule.
    const tabSkip = claimedByAuthoredName(new Set(def.__authoredTabNames || []));
    for (let ti = 0; ti < wantTabs.length; ti++) {
      const wantTab = wantTabs[ti];
      // Re-read before every mutation: addElement appends and shifts sibling indices, so a pointer
      // computed against an earlier snapshot can address the wrong container.
      const form = await familiesOf(provision).session.getArtifact('form', formId) || {};
      let tabMatch = matchContainer(form.tabs, wantTab, ti, { claimed: claimedTabs, skip: tabSkip });
      if (!tabMatch) {
        // A new tab is added with EMPTY form-columns, and its sections then go through the same
        // per-section pass as an existing tab's: a section the deployed form already carries elsewhere
        // is MOVED in, and only a genuinely new one is created. Adding the tab with its sections created
        // a same-named DUPLICATE of any section it relocated - the field pass then emptied the original,
        // which the vacated-section sweep spared for its claimed name.
        //
        // It goes where the layout places it - right after the furthest tab already matched, the rule a
        // new section follows - rather than last, where a tab declared mid-layout used to land for good.
        // Every tab matched so far sits before that index, so inserting there shifts none of them.
        const at = Math.min((form.tabs || []).length, claimedTabs.size ? Math.max(...claimedTabs) + 1 : 0);
        await provision.addElement('form', formId, '/tabs', Object.assign({}, wantTab, {
          columns: (wantTab.columns || []).map((c) => Object.assign({}, c, { sections: [] })),
        }), { position: { index: at } });
        const added = await familiesOf(provision).session.getArtifact('form', formId) || {};
        tabMatch = matchContainer(added.tabs, wantTab, at, { claimed: claimedTabs, skip: tabSkip });
        if (!tabMatch) continue; // defensive: the added tab could not be found again
      }
      claimedTabs.add(tabMatch.index);
      tabIndexOf[ti] = tabMatch.index;
      const tabPatch = captions.held(diffPatch(tabMatch.item, wantTab, ['label', 'expanded', 'visible']), tabMatch.item, wantTab, 'tab');
      if (Object.keys(tabPatch).length) await provision.updateElement('form', formId, '/tabs/' + tabMatch.index, tabPatch);
    }
    // The tabs in the layout's order. The build used to leave every existing tab where it was, so a
    // reordered layout deployed in the old order, and verify - which checked no order - passed it.
    // Like a section's width or label, the spec wins over a tab a maker dragged: reported, never silent.
    const placedTabs = wantTabs.map((_, ti) => ti).filter((ti) => Number.isInteger(tabIndexOf[ti]));
    const tabPlan = planOrderMoves(placedTabs.map((ti) => tabIndexOf[ti]));
    if (tabPlan.moves.length) {
      for (const m of tabPlan.moves) await provision.moveElement('form', formId, '/tabs/' + m.from, '/tabs', { index: m.to });
      placedTabs.forEach((ti, k) => { tabIndexOf[ti] = tabPlan.positions[k]; });
      const ordered = await familiesOf(provision).session.getArtifact('form', formId) || {};
      const names = placedTabs.map((ti) => (((ordered.tabs || [])[tabIndexOf[ti]]) || {}).name || `#${tabIndexOf[ti] + 1}`);
      warn(`form ${def.name}: moved ${tabPlan.moves.length} tab(s) to put the tabs in the layout's order: ${names.join(', ')}.`);
    }
    for (let ti = 0; ti < wantTabs.length; ti++) {
      if (!Number.isInteger(tabIndexOf[ti])) continue;
      const wantTab = wantTabs[ti];
      const tabIndex = tabIndexOf[ti];
      const tabPointer = '/tabs/' + tabIndex;
      let form;

      const wantColumns = wantTab.columns || [];
      for (let ci = 0; ci < wantColumns.length; ci++) {
        form = await familiesOf(provision).session.getArtifact('form', formId) || {};
        let liveTab = (form.tabs || [])[tabIndex];
        if (!liveTab) break; // defensive: the tab vanished mid-reconcile
        if (ci >= (liveTab.columns || []).length) {
          // A tab that gained a form-column - e.g. a single-column form widened into two. Added EMPTY,
          // for the same reason as a new tab: its sections go through the per-section pass below.
          await provision.addElement('form', formId, tabPointer + '/columns', Object.assign({}, wantColumns[ci], { sections: [] }));
          form = await familiesOf(provision).session.getArtifact('form', formId) || {};
          liveTab = (form.tabs || [])[tabIndex];
          if (!liveTab || ci >= (liveTab.columns || []).length) break; // defensive: the add did not land
        }
        const liveColumns = liveTab.columns || [];
        if (wantColumns[ci].width && liveColumns[ci].width !== wantColumns[ci].width) {
          await provision.updateElement('form', formId, tabPointer + '/columns/' + ci, { width: wantColumns[ci].width });
        }
        const columnPointer = tabPointer + '/columns/' + ci;
        const wantSections = wantColumns[ci].sections || [];
        for (let si = 0; si < wantSections.length; si++) {
          const wantSection = wantSections[si];
          form = await familiesOf(provision).session.getArtifact('form', formId) || {};
          const liveSections = (((form.tabs || [])[tabIndex] || {}).columns || [])[ci];
          const claimedHere = claimedIn(columnPointer);
          // A section may have been dragged to a different tab in Maker, or the spec may now place it
          // somewhere else; either way it is still THAT section, so a form-wide name hit outranks a
          // positional one inside this column. A name hit INSIDE this column is preferred, so a pair of
          // same-named sections left by an older build resolves to the one already in place.
          const liveList = ((liveSections || {}).sections) || [];
          // An AUTHORED want never takes an engine HOST (the notes timeline, a sub-grid host, still under
          // the name the compiler gave it) by name, here or anywhere below. An authored section may legally
          // carry the name the engine gives its host - `section_notes` is a natural name for a section
          // holding a notes field - and taking the host MOVED it into the author's column and poured
          // authored fields into it. Such a host is simply not a candidate: the want is matched or created
          // like any other authored section - and a host a maker added a field to is still one, since it
          // still holds its control. A section a maker filled with a control but that carries an AUTHORED
          // name stays a candidate: the name is the evidence it is the author's (see isEngineHostSection). An ENGINE want, in turn, takes only a section holding its own control
          // (the notes timeline's class id): its name is shared with any authored `section_notes`, and taking
          // the author's section for its host meant an existing form never got its timeline (see
          // holdsControlOf).
          const authoredWant = !isEngineOwnedSection(wantSection);
          const engineHost = authoredWant ? null : holdsControlOf(wantSection);
          const candidate = (s) => (authoredWant ? !isEngineHostSection(s) : engineHost(s));
          const sameName = (s) => !!(s && s.name) && String(s.name).toLowerCase() === String(wantSection.name).toLowerCase() && candidate(s);
          const inColumn = wantSection.name ? liveList.findIndex((s, i) => !claimedHere.has(i) && sameName(s)) : -1;
          // The form-wide lookup is for a section the author NAMED - and for an engine want, whose host a
          // maker may have moved. A GENERATED name (`section_<tab>[_<column>]_<index>`) encodes the
          // section's place, so a section of that name elsewhere - dragged there in Maker, or another one
          // that carries it after a reorder - is not taken from there: as documented for a generated
          // section (app-spec-schema.md, "Moving a section"), it is created where the layout places it,
          // its fields follow, and the emptied original is removed. The in-column hit above still finds it
          // where it belongs, so an unchanged layout converges.
          const lookFormWide = !!wantSection.name && (!authoredWant || namedSectionNames.has(String(wantSection.name).toLowerCase()));
          let global = inColumn >= 0 ? { pointer: columnPointer + '/sections/' + inColumn, section: liveList[inColumn] }
            : (lookFormWide ? findSectionLocation(form, wantSection.name, candidate) : null);
          // A named section the spec places in THIS column but that lives elsewhere is MOVED here: the
          // same node, so its id, name, rows and any maker-set properties travel with it. It used to be
          // reused in place - its attributes patched, its location left alone - so the build reported
          // success, the section stayed in the wrong tab, and verify, which checks placement, failed.
          // It lands right after the furthest section this column has already matched - exactly the
          // sections the layout places before it here - so it follows all of them (or goes first when
          // there are none) and stays ahead of any sub-grid host appended after them.
          //
          // An ENGINE-owned want (the notes section, a sub-grid host) is never moved: the author did
          // not place it - the compiler appends it to the first tab - so a maker who moved the
          // timeline elsewhere keeps it there, and nothing verifies its placement either.
          if (global && !isEngineOwnedSection(wantSection) && !global.pointer.startsWith(columnPointer + '/sections/')) {
            const liveCount = liveList.length;
            const index = Math.min(liveCount, claimedHere.size ? Math.max(...claimedHere) + 1 : 0);
            // Named for the report before the move: after it, `global` addresses the new place.
            const fromTab = ((form.tabs || [])[global.tabIndex] || {}).name || `#${global.tabIndex + 1}`;
            const fromColumn = global.columnIndex + 1;
            // Source and target are different arrays here, so moveElement's remove-then-splice needs no
            // index compensation (it is only off by one within a single array).
            await provision.moveElement('form', formId, global.pointer, columnPointer + '/sections', { index });
            shiftRecordedSectionPointers(global.pointer);
            // Moving a section a maker may have dragged there on purpose is the spec winning, as it does
            // for a section's columns and label - so it is reported, never silent.
            if (typeof opts.warn === 'function') {
              opts.warn(`form ${def.name}: moved section '${wantSection.name}' from tab '${fromTab}' (form-column ${fromColumn}) `
                + `to tab '${liveTab.name || `#${tabIndex + 1}`}' (form-column ${ci + 1}), where the layout places it.`);
            }
            form = await familiesOf(provision).session.getArtifact('form', formId) || {};
            const moved = ((((form.tabs || [])[tabIndex] || {}).columns || [])[ci] || {}).sections || [];
            global = { pointer: columnPointer + '/sections/' + index, section: moved[index] || global.section };
          }
          // An ENGINE want has no label or position to go on: its evidence is its name and its own control,
          // both weighed above. Running it through the label and position passes let the notes section, when
          // no host qualified, take whatever maker section sat at its index - relabelled "Notes", re-flowed
          // to one column, and still no timeline.
          const local = (global || !authoredWant) ? null : matchContainer((liveSections || {}).sections, wantSection, si,
            { claimed: claimedHere, skip: (s) => isEngineOwnedSection(s) || isEngineHostSection(s) || claimedByAuthoredName(authoredSectionNames)(s), nameSkip: (s) => !candidate(s) });
          if (!global && !local) {
            // The Notes host carries the control id Dynamics renders a timeline under, so it is not added to a
            // form that already has a control by that id - a second `notescontrol` would be a duplicate.
            if (!authoredWant && timelineInSection(wantSection) && run.timelineCreationBlocked(form, def.name)) continue;
            // An authored section is created where the layout places it: right after the furthest section this
            // column has already matched, the index the move above uses. Appended, it landed after every
            // section still to come - a new one declared mid-column, or a generated one recreated after a
            // drag in Maker. Nothing recorded sits at or after that index, so no recorded pointer shifts.
            // An ENGINE want is still appended: the compiler puts the notes section last.
            const at = authoredWant ? Math.min(liveList.length, claimedHere.size ? Math.max(...claimedHere) + 1 : 0) : null;
            await provision.addElement('form', formId, columnPointer + '/sections', stripRows(wantSection), ...(at === null ? [] : [{ position: { index: at } }]));
            form = await familiesOf(provision).session.getArtifact('form', formId) || {};
            const addedList = ((((form.tabs || [])[tabIndex] || {}).columns || [])[ci] || {}).sections || [];
            const addedIdx = at === null ? addedList.length - 1 : at;
            claimedHere.add(addedIdx);
            if (authoredWant) sectionTargets[wantSection.name] = { pointer: columnPointer + '/sections/' + addedIdx, name: (addedList[addedIdx] || {}).name };
            continue;
          }
          if (local) claimedHere.add(local.index);
          else if (global && global.pointer.startsWith(columnPointer + '/sections/')) {
            // A form-wide NAME hit inside THIS column still consumes that index. Without this, a
            // later want in the same column could match the very section the name hit already took
            // (by label or position), routing two authored sections onto one deployed section.
            const idx = Number(global.pointer.slice((columnPointer + '/sections/').length));
            if (Number.isInteger(idx)) claimedHere.add(idx);
          }
          const pointer = global ? global.pointer : columnPointer + '/sections/' + local.index;
          const live = global ? global.section : local.item;
          if (authoredWant) sectionTargets[wantSection.name] = { pointer, name: live.name };
          // `columns` is the key that matters most: it is what makes a section render as two
          // columns rather than one, and it was previously unreachable on an existing form.
          const patch = captions.held(diffPatch(live, wantSection, ['columns', 'label', 'showLabel', 'visible']), live, wantSection, authoredWant ? 'section' : null);
          // The engine's own timeline host keeps the width a maker gave the timeline. The spec says nothing about it -
          // the compiler writes one column - so a maker who widened the timeline (a cell of `colspan` 2 in a
          // 2-column section, as the platform's Contact form has it) must not have the section narrowed under it: a
          // cell wider than its section is not a layout, and the re-flow that would clamp it never runs on a host
          // (repackSectionRows). A host whose cell still fits the one column is narrowed as before.
          if (!authoredWant && patch.columns !== undefined && !fitsGrid(live.rows || [], Number(patch.columns))) delete patch.columns;
          // NARROWING the grid overflows rows that no cell changed. Three unit-width cells sit
          // legally in a 4-column row and illegally in a 1-column one, so a width change alone can
          // invalidate the layout - and the span-change repack never fires, because no span changed.
          // Live-reproduced: occupancy 3 in width 1, on both applies.
          //
          // Only a NARROWING needs this. Widening cannot overflow a row that already fitted, and
          // re-packing on every widen would reflow rows the author never asked to touch.
          const narrowing = patch.columns !== undefined && Number(patch.columns) < Number(live.columns || 1);
          let reflow = narrowing;
          if (narrowing && reflowBreaksReservation(live.rows)) {
            // A reflow here would move a cell into a row-spanning cell's reservation, so it cannot
            // run - and the decision has to be made BEFORE the width is written. Writing the width
            // and then refusing the reflow left rows overflowing the new grid for good: the next
            // apply sees the width already applied and has nothing to do.
            const width = Number(patch.columns);
            reflow = false;
            if (!fitsGrid(live.rows || [], width)) {
              delete patch.columns;
              reportLayoutSkip(`form section '${live.name || pointer}' keeps its ${live.columns}-column grid: narrowing it `
                + `to ${width} would overflow rows that cannot be re-flowed without moving a cell into a row-spanning `
                + 'cell\'s reservation. Adjust the layout in the maker.');
            }
            // ...otherwise every row already fits the narrower grid: the width is written and nothing
            // is moved, because a reflow would only reshuffle cells that are already valid.
          }
          if (Object.keys(patch).length) await provision.updateElement('form', formId, pointer, patch);
          if (reflow) await repackSectionRows(formId, pointer, Number(patch.columns));
        }
        // The authored sections of this form-column in the layout's order. Moves and creations above land
        // after the sections already matched, but a section that was ALREADY here in a different order
        // stayed there: a reordered layout deployed in the old order, and verify checked no order, so it
        // passed. Ordered once the column's sections are all matched and before any later column can take
        // a section from this one; only this column's recorded targets live in this array, so theirs are
        // the only pointers the moves shift. An ENGINE section is not the author's and keeps its place.
        const sectionListPointer = columnPointer + '/sections';
        const orderedWants = wantSections.filter((s) => !isEngineOwnedSection(s) && sectionTargets[s.name]
          && String(sectionTargets[s.name].pointer || '').startsWith(sectionListPointer + '/'));
        const sectionPlan = planOrderMoves(orderedWants.map((s) => Number(sectionTargets[s.name].pointer.slice(sectionListPointer.length + 1))));
        if (sectionPlan.moves.length) {
          for (const m of sectionPlan.moves) await provision.moveElement('form', formId, sectionListPointer + '/' + m.from, sectionListPointer, { index: m.to });
          orderedWants.forEach((s, k) => { sectionTargets[s.name].pointer = sectionListPointer + '/' + sectionPlan.positions[k]; });
          warn(`form ${def.name}: moved ${sectionPlan.moves.length} section(s) in tab '${liveTab.name || `#${tabIndex + 1}`}' (form-column ${ci + 1}) `
            + `to put them in the layout's order: ${orderedWants.map((s) => sectionTargets[s.name].name || s.name).join(', ')}.`);
        }
      }
    }
    // The deployed index each layout tab was matched to (a hole where one could not be placed), beside the section
    // targets: a sub-grid placed by `tab` is put in the tab the layout's tab resolved to, which is not its index in
    // the spec once a maker's own tab sits among them.
    captions.say(warn);
    return { sectionTargets, tabIndexOf };
  };
  run.reconcileFormTopology = reconcileFormTopology;

  // Resolve a section target recorded during the topology pass back to a live pointer.
  // Prefer the deployed NAME (stable across the row-level mutations the field pass makes) and fall
  // back to the recorded pointer for a section that carries no name at all.
  const resolveSectionPointer = (form, target) => {
    if (!target) return null;
    // The recorded pointer, when the section there still carries the recorded name, is EXACT - and
    // only it can tell two same-named sections apart (a real one and an empty twin an older build left
    // in another tab), where a name search always returns the first in document order. Section indices
    // do not move under the field pass (it mutates rows and cells; the topology pass corrects them
    // across its own section moves), so a mismatch means the pointer went stale, and the name decides.
    if (target.name && target.pointer) {
      const at = sectionAt(form, target.pointer);
      if (at && String(at.name || '').toLowerCase() === String(target.name).toLowerCase()) return target.pointer;
    }
    if (target.name) {
      const loc = findSectionLocation(form, target.name);
      if (loc) return loc.pointer;
    }
    return target.pointer || null;
  };
  run.resolveSectionPointer = resolveSectionPointer;

  const sectionAt = (form, pointer) => {
    const t = String(pointer || '').split('/').filter(Boolean);
    if (t.length !== 6) return null;
    const tab = (form.tabs || [])[Number(t[1])];
    const col = tab && (tab.columns || [])[Number(t[3])];
    return (col && (col.sections || [])[Number(t[5])]) || null;
  };
  run.sectionAt = sectionAt;

  // Where the section a field being ADDED was queued for is on the form NOW, or null when it is gone.
  //
  // A new field is not written when it is queued: it is held until every positioning step is done (see
  // appendCellPacked), and the sub-grids are placed in between. A grid section added to a column, taken out of it
  // or moved within it changes the index of every section behind it, so the pointer recorded when the field was
  // queued can address the grid's section by then - the field lands in the grid - or none at all. The section is
  // therefore found again by what it is: its id, the one identity a move leaves alone, else (a form whose sections
  // carry none) its recorded name and place, as every other recorded section is (resolveSectionPointer).
  const queuedSectionPointer = (form, queued) => {
    const byId = queued.sectionId ? findSectionById(form, queued.sectionId) : null;
    if (byId) return byId.pointer;
    const pointer = resolveSectionPointer(form, { pointer: queued.sectionPointer, name: queued.sectionName });
    return pointer && sectionAt(form, pointer) ? pointer : null;
  };
  run.queuedSectionPointer = queuedSectionPointer;

  // Reflow an ENTIRE section against a new grid width, using the create path's own packer so both
  // routes produce the same shape. Called when a section NARROWS: no cell changed, but rows that
  // fitted the old width can overrun the new one.
  //
  // The cells are re-laid in their existing reading order, so the author's field order survives, and
  // they are MOVED (written as cells arrays) rather than recreated, so ids and any maker-edited
  // control state survive with them. Rows beyond the new count are removed from the END backwards,
  // because removing by index shifts every later index.
  const repackSectionRows = async (formId, sectionPointer, width) => {
    const form = await familiesOf(provision).session.getArtifact('form', formId) || {};
    const section = sectionAt(form, sectionPointer);
    if (!section) return;
    // An engine host is never re-flowed. The timeline's rows are the empty rows its cell spans - which a
    // re-flow would delete as "beyond the new count" - and a host holds a single control, so there is
    // nothing for a narrower grid to re-pack.
    if (isEngineHostSection(section)) return;
    const liveRows = section.rows || [];
    // A ROWSPAN makes a row's cells positionally meaningful: the cell beneath a vertically spanning
    // one is a SPACER reserving the covered slot, and reading-order flattening moves it beside the
    // spanning cell instead of under it. Live shape, narrowed 4 -> 2, before this guard:
    //     [A rowspan=2] [spacer, B] [C, D]   became   [A rowspan=2, spacer] [B, C] [D]
    // i.e. B took the reserved position. `rowsFromCells` models width only, so it cannot express
    // that reservation - and the authored-rowspan restriction does not help, because the span
    // belongs to the fetched MAKER form, not to the spec.
    //
    // REFUSE rather than guess. Leaving a maker's valid arrangement alone is the recoverable
    // outcome; silently rearranging their form is not. The caller makes this decision BEFORE it
    // writes the new width (so the grid and its rows never disagree); this is the backstop for any
    // future caller that does not.
    if (reflowBreaksReservation(liveRows)) {
      reportLayoutSkip(`form section at ${sectionPointer}: its rows were left as they are rather than re-flowed to `
        + `${width} column(s) \u2014 re-flowing them would move a cell into a row-spanning cell's reservation. `
        + 'Adjust the layout in the maker if it no longer fits.');
      return;
    }
    const cells = liveRows.flatMap((r) => (r && r.cells) || []);
    if (!cells.length) return;
    const packed = rowsFromCells(cells, width);
    const live = liveRows;
    // Nothing to do only when the existing rows match the packing the new width implies - INCLUDING
    // each cell's span. Comparing field names alone discarded exactly the change this exists to make:
    // `rowsFromCells` clamps a too-wide cell without moving it, so a section narrowed to 1 while
    // holding a colspan-4 cell had identical row membership and was judged unchanged. The stale
    // width then survived, and a second apply issued no corrective write either.
    const shapeOf = (rows) => JSON.stringify((rows || []).map((r) => ((r && r.cells) || []).map((c) => [
      c.control && c.control.fieldName,
      Number(c.colspan) || 1,
      Number(c.rowspan) || 1,
    ])));
    if (shapeOf(packed) === shapeOf(live)) return;
    for (let i = 0; i < packed.length; i += 1) {
      if (i < live.length) {
        await provision.updateElement('form', formId, `${sectionPointer}/rows/${i}`, { cells: packed[i].cells });
      } else {
        await provision.addElement('form', formId, `${sectionPointer}/rows`, { cells: [] });
        await provision.updateElement('form', formId, `${sectionPointer}/rows/${i}`, { cells: packed[i].cells });
      }
    }
    for (let i = live.length - 1; i >= packed.length; i -= 1) {
      await provision.removeElement('form', formId, `${sectionPointer}/rows/${i}`);
    }
  };

  // Re-laying rows by reading order is unsafe exactly when a cell FOLLOWS a row-spanning one. That
  // later cell - or the empty spacer holding a covered slot - has a position only relative to the
  // span above it, and `rowsFromCells` models WIDTH only, so a reflow can move it into the reserved
  // slot. A section whose row spans are all TRAILING reflows safely: nothing comes after the span to
  // land in its reservation. Stock account and contact Main forms put `rowspan` on the last cell of
  // a section, so treating every rowspan as unsafe refused exactly the commonest real shape.
  //
  // Shared by grid/span reflow and field-position row splits. End-of-section placement separately
  // counts carried reservations when choosing a row, without flattening the maker's layout.
  const reflowBreaksReservation = (rows) => {
    let spanning = false;
    for (const r of rows || []) {
      for (const c of (r && r.cells) || []) {
        if (spanning) return true;
        if ((Number(c.rowspan) || 1) > 1) spanning = true;
      }
    }
    return false;
  };
  run.reflowBreaksReservation = reflowBreaksReservation;
  const rowWidth = (cells) => (cells || []).reduce((n, c) => n + (Number(c.colspan) || 1), 0);
  run.rowWidth = rowWidth;
  const maxRowspan = (rows) => Math.max(1, ...(rows || []).flatMap((r) => ((r && r.cells) || []).map((c) => Number(c.rowspan) || 1)));
  const rowReservationAt = (rows, rowIndex) => {
    const padded = (rows || []).slice();
    while (padded.length <= rowIndex) padded.push({ cells: [] });
    const occupancy = rowOccupancy(padded)[rowIndex];
    return occupancy ? occupancy.reserved : 0;
  };
  run.rowReservationAt = rowReservationAt;
  const fitsWithCellAtRow = (rows, rowIndex, cell, width) => {
    const row = ((rows || [])[rowIndex]) || { cells: [] };
    return cellFitsInRow(row, cell, width, rowReservationAt(rows, rowIndex));
  };
  const firstAppendRowThatFits = (rows, cell, width) => {
    const start = Math.max(0, (rows || []).length - 1);
    const limit = (rows || []).length + maxRowspan(rows);
    for (let rowIndex = start; rowIndex <= limit; rowIndex += 1) {
      if (fitsWithCellAtRow(rows, rowIndex, cell, width)) return rowIndex;
    }
    return Math.max(0, (rows || []).length);
  };
  run.firstAppendRowThatFits = firstAppendRowThatFits;
  // Whether any cell - a field or an empty spacer - comes after (rowIndex, cellIndex) in reading order.
  const cellFollows = (rows, rowIndex, cellIndex) => (rows || []).some((r, ri) => ri >= rowIndex
    && ((r && r.cells) || []).some((_, ci) => ri > rowIndex || ci > cellIndex));
  run.cellFollows = cellFollows;

  // A layout change the build declined to make. Reported, AND recorded on the result: a stderr line
  // alone is invisible to a non-interactive run, and `--verify` does not check every route - an
  // auto layout's topology is never verified, so a skipped `fieldOptions` span would pass silently.
  const reportLayoutSkip = (message) => {
    result.skipped.layout.push(message);
    if (typeof opts.warn === 'function') opts.warn(message);
  };
  run.reportLayoutSkip = reportLayoutSkip;
}

module.exports = { setupFormTopology };
