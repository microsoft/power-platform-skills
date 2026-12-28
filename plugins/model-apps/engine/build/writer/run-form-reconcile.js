'use strict';
// One attempt's run state, part 9: reconciling a form and a view, the default form, the main-form order and creating in place.
// Moved from runSdkBuildPhases unchanged; its closure variables are read from and put on `run`.

const { isMainForm, declaredMainForms, listedMainForms, ordersByHand, plannedMainFormSequence } = require('../../contract/form-order.js');
// From the engine half directly: host/entity-provision.js re-exports both unchanged.
const { runBestEffort, requireSuccessfulPush, pushFailed } = require('../../features/tables/entity-provision.js');
const { interruptedCreateHalt, renamedCreateHalt, unreadableCopyHalt } = require('../../managed/push-outcome.js');
const { neverResend } = require('../../support/push-facts.js');
// Pure App Spec -> canonical SDK intent compiler (new form topology + generic-surface intents).
const { formFieldLogicals, findFieldCellPointer, findFieldCellLocation, declaredSectionByField } = require('../../features/forms/artifact-intent.js');
const { odataLit } = require('../../contract/odata.js');
const { hasUnsyncedEdits, unconfirmedCreate, workspaceCopies } = require('../../support/unsynced-edits.js');
// Readers, resolvers and projections that verify, teardown and the settlement modules share with the build: each lives in a module of
// its own, so those callers read them without loading this file.
const { COMPONENT_TYPE } = require('../../contract/solution-component-types.js');
const { normalizeFormId } = require('../../features/forms/form-lookup.js');
const { appliedFormDescription, formDescriptionChange, viewReconcileEdits } = require('./view-defs.js');
const { authorizedFormRemovalEntry } = require('./sitemap-fence.js');
const { diagnosticText } = require('../../contract/token-shapes.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// `run` is the attempt's one shared state object (runSdkBuildPhases in run.js): what this reads from it was set before the call,
// and what a later step needs is put back on it as soon as it is declared.
function setupFormReconcile(run) {
  const {
    spec,
    opts,
    provision,
    runner,
    createdFormsThisRun,
    result,
    ensureInSolution,
    publishReconciled,
    addSubgrids,
    applyFieldControlOptions,
    repairLookupCellLabelsOn,
    removeStrandedRows,
    departingSpan,
    applyFieldPositions,
    reconcileFormTopology,
    resolveSectionPointer,
    sectionAt,
    reportLayoutSkip,
    placeFieldInSection,
    addTimelineHost,
    repairTimelineHost,
  } = run;

  // The push of a reconciled form or view: a create the service refuses because the row exists is an interrupted build's
  // (push-outcome.js interruptedCreateHalt says what happened and what the maker can do).
  const pushReconciled = async (type, id, def, push, own, how) => {
    const pushed = await push();
    if (pushed && pushed.error && pushed.error.code === 'ARTIFACT_ALREADY_EXISTS' && pushFailed(pushed)) throw interruptedCreateHalt(type, id, def, pushed.error, how);
    return requireSuccessfulPush(pushed, `${type} ${def.name}`, opts.warn, own);
  };
  // The draft an earlier build sent as this row's create and never saw answered, or null. Read before the row is fetched: the fetch reads the
  // local copy too, and says less of one that cannot be read.
  const unconfirmedDraft = async (type, id, def) => {
    try { return await unconfirmedCreate(provision, type, id); } catch (error) { throw unreadableCopyHalt(type, id, def, error); }
  };
  // That draft is pushed right after the fetch, before any edit of this build, so that what the row is held against is what was sent. With no such
  // draft nothing is sent. Answers the draft it took, or null.
  const takeInterruptedCreate = async (type, id, def, draft, how) => {
    if (!draft) return null;
    // A view's lost answer is checked by one read of its id too, as where it is created; a form's never is (the SDK reads nothing then).
    const push = () => (type === 'view' ? provision.pushArtifact('view', id, { recoverLostView: 'adoptExact' }) : provision.pushArtifact(type, id));
    try {
      await pushReconciled(type, id, def, push, { ownCreate: true }, how);
      return draft;
    } catch (error) {
      // A push that may stand without this workspace knowing it. The create is at the one id, so the next build asks about the same row.
      if (error && error.code === 'already-exists') throw error;
      throw neverResend(error) ? interruptedCreateHalt(type, id, def, error, how) : error;
    }
  };
  // The build is about to create `def`, which no row of that name answers. A row an interrupted build made may stand under another name: renamed in
  // Power Apps since (the draft still has the spec's name), or by the maker in the spec (no form or view of the spec has the draft's name).
  // Either way a create would make a second one. So the copies the workspace held as this attempt began are looked at (noteWorkspaceCopies), and
  // only when one of that table is an unconfirmed draft is its id read. Answers a promise of the id of the row to go on with, or null at once:
  // forms and views are created side by side, and a wait here, however short, would change the order their creates are sent in.
  // `recorded(draft)`: a stop an earlier build recorded, and told the maker how to go on with; a spec without that view goes on without it.
  let copies = [];
  run.noteWorkspaceCopies = async () => { try { copies = await workspaceCopies(provision); } catch (error) { copies = { error }; } };
  const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  const createLeftBehind = (type, def, recorded = () => false) => {
    if (copies.error) throw unreadableCopyHalt(type, null, def, copies.error);
    const named = (spec[`${type}s`] || []).filter((x) => x && same(x.entity, def.entityLogicalName)).map((x) => x.name || `${x.entity} form`);
    const found = copies.filter((copy) => copy.type === type && same(copy.entityLogicalName, def.entityLogicalName) && (same(copy.name, def.name) || !named.some((name) => same(name, copy.name))));
    return found.length ? rowLeftBehind(type, def, found.sort((a, b) => same(b.name, def.name) - same(a.name, def.name)), recorded) : null;
  };
  const rowLeftBehind = async (type, def, found, recorded) => {
    const [entity, column] = type === 'form' ? ['systemform', 'formid'] : ['savedquery', 'savedqueryid'];
    for (const { id } of found) {
      const draft = await unconfirmedDraft(type, id, def);
      if (!draft || (type === 'form' && !same(draft.formType || 'Main', def.formType || 'Main'))) continue;
      const rows = await familiesOf(provision).records.queryRecords(entity, { select: [column], filter: `${column} eq ${id}`, top: 1 });
      if (!rows || !rows.length) continue; // never carried out, or deleted since
      if (same(draft.name, def.name)) return id;
      if (!recorded(draft)) throw renamedCreateHalt(type, id, draft.name, def);
    }
    return null;
  };
  run.createLeftBehind = createLeftBehind;

  const reconcileForm = async (formId, def, how) => {
    const draft = await unconfirmedDraft('form', formId, def);
    await familiesOf(provision).session.fetchArtifact('form', formId);
    const taken = await takeInterruptedCreate('form', formId, def, draft, how);
    // The def's field cells are already push-ready ({ control: { fieldName, isRequired? } }); index by
    // logical so a missing field is re-added with the same intent the create path would emit.
    const wantCellByLogical = {};
    for (const t of def.tabs || []) for (const col of t.columns || []) for (const s of col.sections || []) for (const r of s.rows || []) for (const c of r.cells || []) {
      const fn = c.control && c.control.fieldName;
      if (fn) wantCellByLogical[String(fn).toLowerCase()] = c;
    }
    const want = formFieldLogicals(def);
    // An EXPLICIT layout is author-controlled topology, so converge the containers first and then
    // place every field into the section that layout names. An AUTO layout has exactly one section
    // and no authored structure to honor, so it keeps the additive first-section behavior -
    // reshaping a form a maker built by hand is not something an auto layout ever asked for.
    let declaredSection = {};
    // Null-prototype: keyed by AUTHOR-CONTROLLED section names, so a section legitimately named
    // `__proto__` must land as an own enumerable property. On a plain object that assignment mutates
    // the prototype instead, leaving the claimed-set lookup below blind to it - and the sweep then
    // deleted a section the layout had explicitly asked for.
    let sectionTargets = Object.create(null);
    // Sections this run EMPTIED, by deployed name. The vacated-section sweep considers only these:
    // "holds no cells" cannot tell a section we just emptied from one a maker created empty and may
    // show/hide from a form script, and deleting the latter is invisible to the destructive preflight.
    const vacatedSections = new Set();
    // What the topology pass resolved on an explicit layout, for placing sub-grids by it (none on an auto layout).
    let topology = null;
    if (def.__explicitLayout) {
      declaredSection = declaredSectionByField(def.tabs);
      topology = await reconcileFormTopology(formId, def);
      sectionTargets = topology.sectionTargets;
    }
    // RAW authored spans, kept off the compiled cells because a cell is pushed verbatim to the SDK.
    // Reconcile re-clamps them against the section it actually writes into: the compiled span is
    // clamped to the COMPILER's section, which for an auto layout is a synthetic one- or two-column
    // stand-in that reconcile never deploys.
    const rawSpans = def.__fieldSpans || {};
    const newCells = [];
    for (const logical of want) {
      const created = await placeFieldInSection(formId, logical, wantCellByLogical[logical], sectionTargets[declaredSection[logical]], vacatedSections, rawSpans[logical], def.name);
      if (created) newCells.push(created);
    }
    // The Notes timeline: added to an auto layout that has none. Before the sub-grids, so a host an auto form gains
    // here sits where it does on a new form: ahead of the grids appended after it. An older host's repair comes last
    // (repairTimelineHost), once the prune and the field moves have emptied it of fields.
    await addTimelineHost(formId, def);
    await addSubgrids(formId, def, { topology, sectionTargets });
    // Re-assert per-control attributes (read-only / hidden) on fields that were ALREADY on the form.
    // New cells already carry their compiled flags; existing ones need this assertion before the
    // combined layout plan. Without it an author who marks an
    // existing field `readOnly: true` gets a successful build and no change - the same
    // create-only blind spot that made an existing column's RequiredLevel unchangeable.
    //
    // updateElement MERGES when both sides are objects (`{...current, ...patch}`), so patching
    // `/.../control` with `{ isReadOnly: true }` preserves classId, label and every other adapter-derived
    // value. It does NOT mint ids, which is exactly right here - the cell already has one.
    await applyFieldControlOptions(formId, def, want, wantCellByLogical);
    await repairLookupCellLabelsOn(formId, def);
    // Reposition any field the spec anchors after another (`fieldOptions[x].after`). Runs AFTER the
    // attribute pass; new cells and all anchored moves then persist together in one artifact edit.
    await applyFieldPositions(formId, def, vacatedSections, newCells);
    // Prune fields the deployed form carries that the spec's EXPLICIT layout dropped, so editing a
    // form to REMOVE a field lands. Gated to an author-controlled layout (explicit `tabs`); an AUTO
    // layout stays additive (never strip a column a user added in Maker). Never remove the primary.
    // `prune: false` opts out entirely, so a subset of the form can be restyled or reordered without
    // re-declaring every other field just to keep it (ADO 6651439).
    // removeElement is non-idempotent and shifts sibling indices, so re-locate each cell pointer from
    // a fresh read before removing it.
    if (def.__explicitLayout && def.__prune !== false) {
      const wantSet = new Set(want);
      const primary = def.__primaryField ? String(def.__primaryField).toLowerCase() : null;
      const { fenced, authorized, normalizedFormId } = authorizedFormRemovalEntry(opts.authorizedFormRemovals, formId, createdFormsThisRun);
      for (const logical of formFieldLogicals(await familiesOf(provision).session.getArtifact('form', formId) || {})) {
        if (wantSet.has(logical) || logical === primary) continue;
        if (fenced && (!authorized || !authorized.has(logical))) {
          // The preflight gate records the exact live field list the maker approved before this run.
          // If a later form read sees more fields, deleting them would exceed that approval (another
          // maker may have added the field while this build was starting), so keep the field and make
          // the skipped destructive change visible on the build result.
          result.skipped.unauthorizedRemovals.push({ formId: normalizedFormId, form: def.name, field: logical });
          reportLayoutSkip(`form ${def.name}: kept field '${logical}' because it was not among the removals authorized when this run started. Another maker may have added it; re-run to review it.`);
          continue;
        }
        const pruneForm = await familiesOf(provision).session.getArtifact('form', formId) || {};
        const loc = findFieldCellLocation(pruneForm, logical);
        // Pruning can empty a section too, so it feeds the vacated set on the same terms as a move.
        if (loc) {
          const sec = sectionAt(pruneForm, loc.sectionPointer);
          if (sec && sec.name) vacatedSections.add(String(sec.name).toLowerCase());
        }
        const ptr = loc ? loc.cellPointer : findFieldCellPointer(pruneForm, logical);
        if (ptr) {
          // Read the span first: getArtifact can hand back the live artifact, so the cell is gone from
          // `pruneForm` once removeElement returns.
          const span = loc ? departingSpan(pruneForm, loc) : 1;
          await provision.removeElement('form', formId, ptr);
          // Pruning a field must not leave a blank line where it was (see removeStrandedRows).
          if (loc) await removeStrandedRows(formId, loc.sectionPointer, loc.rowIndex, span);
        }
      }
    }
    // Reclaim a section the layout VACATED (#581). A generated section name encodes position
    // (`section_<tab>[_<column>]_<index>`), so moving a section between form-columns or tabs under a
    // generated name changes its identity: the topology pass creates a new one and the old one is
    // never matched again. The field pass then empties it, leaving a deployed form with two sections
    // headed the same thing, one of them blank - stable across rebuilds and permanently wrong.
    //
    // Runs LAST, after the field placement and prune passes, because only then is a vacated section
    // actually empty. Four conditions, each load-bearing:
    //   - explicit layout + prune ON - the same gate the field prune uses. An `auto` layout has no
    //     authored shape to vacate, and `prune: false` means "leave what I did not re-declare".
    //   - THIS RUN emptied it. `vacatedSections` records every section a cell was moved or pruned
    //     out of. Without this the sweep deleted a section a maker had created empty and may
    //     show/hide from a form script - an unchanged layout would silently destroy it, and the
    //     destructive preflight cannot see it because that compares fields, not containers.
    //   - the section is NOT one the authored layout claimed - judged by the section each target
    //     RESOLVES to on the live form, not by name: two same-named sections (a real one and a copy an
    //     older build left in another tab) share a name, and a name test spared the emptied copy
    //     forever while the field pass had moved everything into the real one.
    //   - it holds NO cells at all - not merely no bound fields. A section can carry a spacer or a
    //     control this reader does not model, and an empty-LOOKING section is not an empty one.
    //
    // That last test is also what protects the ENGINE's own sections. An explicit
    // `isEngineOwnedSection` check was written here first and then removed as dead: that predicate is
    // `cells.length > 0 && every cell unbound`, so anything it calls engine-owned already has cells
    // and is spared above. Mutation testing proved it unkillable, and a guard that cannot fail
    // implies coverage that does not exist.
    if (def.__explicitLayout && def.__prune !== false) {
      // Collected from a single read and removed from the BACK, because removeElement shifts the
      // indices of later siblings - deleting front-first would silently target the wrong section.
      const orphans = [];
      const live = await familiesOf(provision).session.getArtifact('form', formId) || {};
      const claimedPointers = new Set();
      for (const t of Object.values(sectionTargets || {})) {
        const p = t && resolveSectionPointer(live, t);
        if (p) claimedPointers.add(p);
      }
      (live.tabs || []).forEach((tab, ti) => {
        (tab.columns || []).forEach((col, ci) => {
          (col.sections || []).forEach((sec, si) => {
            const pointer = `/tabs/${ti}/columns/${ci}/sections/${si}`;
            if (claimedPointers.has(pointer)) return;
            const secName = sec && sec.name ? String(sec.name).toLowerCase() : null;
            if (!secName || !vacatedSections.has(secName)) return;
            const cells = ((sec && sec.rows) || []).flatMap((r) => (r && r.cells) || []);
            if (cells.length) return;
            orphans.push({ pointer, name: (sec && sec.name) || '(unnamed)', label: (sec && sec.label) || '' });
          });
        });
      });
      for (const o of orphans.slice().reverse()) {
        await provision.removeElement('form', formId, o.pointer);
        if (typeof opts.warn === 'function') {
          // The naming hint helps only a GENERATED name (`section_<tab>[_<column>]_<index>`), which is
          // the one that loses its identity on a move; a named copy or a dropped section needs none. The
          // shape alone is not proof: an author may NAME a section `section_0_0`, and a copy of that
          // needs no advice to give it a name.
          const generated = /^section_\d+(?:_\d+)?_\d+$/.test(String(o.name)) && !(def.__namedSectionNames || []).includes(String(o.name).toLowerCase());
          opts.warn(`form ${def.name}: removed the now-empty section '${o.name}'${o.label ? ` ("${o.label}")` : ''} \u2014 the layout no longer places anything in it.${generated ? ' Give a section an explicit `name` if you intend to move it between tabs or form-columns.' : ''}`);
        }
      }
    }
    // The Notes timeline of an older build, repaired in place - LAST of the passes that change a form's fields and
    // sections, so a host the prune and the field moves have just emptied is the clean host the repair needs.
    // It edits the workspace copy only, so the check below sees it: a repaired form is pushed, an unchanged one is not.
    await repairTimelineHost(formId, def);
    // The description (view-defs.js formDescriptionChange has the rule), so that it rides the one push below. What a create just taken sent is
    // what was last applied to that form; one that sent none says nothing of a text that is there now, which someone typed since.
    if (def.description) {
      const { description: live } = await familiesOf(provision).session.getArtifact('form', formId) || {};
      const change = formDescriptionChange(def, live, taken ? taken.description || undefined : appliedFormDescription(opts.baselineSpec, def));
      // Added to the form itself: the copy of a form without a description has no such member, and an update of one that is not there is refused.
      if (change.write) await provision.addElement('form', formId, '', { description: change.write });
      if (change.kept && typeof opts.warn === 'function') {
        opts.warn(`form ${def.name}: its description in the environment ${change.kept}, so it was left as it is. To keep it, put it in the spec; to have the spec's, clear it in Power Apps and run the build again.`);
      }
    }
    // Push only when the copy holds an edit the server has not seen: an unchanged form would be sent back
    // as the document the server already holds (three version reads, a PATCH and a read-back). A copy an
    // earlier interrupted run left edited still differs from its snapshot, so it is pushed as before.
    if (await hasUnsyncedEdits(provision, 'form', formId)) {
      await pushReconciled('form', formId, def, () => provision.pushArtifact('form', formId));
    }
    await publishReconciled('form', formId, def.entityLogicalName, `form ${def.name}`);
    await ensureInSolution(formId, COMPONENT_TYPE.form, def.entityLogicalName);
    return formId;
  };
  run.reconcileForm = reconcileForm;

  // Reconcile an EXISTING author view: fetch it, UNION its current columns with the spec's (so a
  // manual column add in Maker is preserved AND the spec's new lookup columns land), set, push when that
  // changed anything, publish. Editing a view's column set (e.g. to surface a parent lookup) now takes effect.
  const reconcileView = async (viewId, def, authoredQuery, how) => {
    const draft = await unconfirmedDraft('view', viewId, def);
    await familiesOf(provision).session.fetchArtifact('view', viewId);
    await takeInterruptedCreate('view', viewId, def, draft, how);
    const current = await familiesOf(provision).session.getArtifact('view', viewId) || {};
    // The columns, then the maker-facing description (#496: without it, a view's description reached
    // Dataverse only on CREATE - and the most-read view on a table is the platform's auto-generated
    // "Active <Plural>", which already exists, so the build reconciles onto it and the authored
    // description was never written). viewReconcileEdits holds both rules and their guards.
    // The description rides the push below rather than a separate PATCH: the push rewrites `description`
    // from the artifact, so a standalone PATCH would be immediately overwritten by the stale fetched value.
    for (const edit of viewReconcileEdits(current, def)) await provision.updateElement('view', viewId, edit.pointer, edit.value);
    // An EXISTING view's FetchXML (filters + sort) is not reapplied here - only columns and the
    // description converge. Silence made an authored filter edit look applied when it was not, so
    // the no-op is reported instead. It is a warning rather than a failure because the common way to
    // hit it is entirely benign: the build reconciles onto the platform's auto-generated
    // "Active <Plural>" view, which every table already has.
    //
    // `authoredQuery` is passed in rather than derived from `def`, because `viewDef` folds the
    // implicit `statecode eq 0` of `activeOnly` into the same `filters.conditions` array as the
    // author's own - so a non-empty array does not mean the author declared anything, and warning
    // off it would fire on every rebuild of every view. `--verify` proves the deployed fetchxml
    // separately and FAILS on a divergence; this explains what verification will report.
    if (authoredQuery && typeof opts.warn === 'function') {
      opts.warn(`view '${def.name}' already exists \u2014 its columns and description were updated, but authored filters/sort are NOT reapplied to an existing view. Rename the view to author a separate one, or adjust its filters in Maker.`);
    }
    // Push only when the copy holds an edit the server has not seen - a new column or description above, or
    // one an earlier interrupted run left in the workspace. The columns this build writes are the fetched ones
    // verbatim plus any the spec adds, so an ordinary rebuild changes nothing and issues no write here; this is
    // what the description guard above already promises.
    if (await hasUnsyncedEdits(provision, 'view', viewId)) {
      await pushReconciled('view', viewId, def, () => provision.pushArtifact('view', viewId));
    }
    await publishReconciled('view', viewId, def.entityLogicalName, `view ${def.name}`);
    await ensureInSolution(viewId, COMPONENT_TYPE.view, def.entityLogicalName);
    return viewId;
  };
  run.reconcileView = reconcileView;

  // Gap 2: mark our spec form the entity's DEFAULT main form so the app opens it, not the blank
  // stock "Information" form. Called ONLY for a table THIS build owns (a custom, publisher-prefixed
  // table - see the call-site guard), so it never touches a reused/system table's forms.
  //
  // By default we deliberately do NOT deactivate other main forms. That would be destructive: on a
  // shared system table it disables out-of-box forms env-wide, and on any table it kills legitimate
  // role-based / sibling author forms - and with concurrent form builds the winner is
  // nondeterministic. Marking ours `isdefault` is enough for the app to open it (the stock form
  // stays available in the form switcher). Best-effort - never fail the build over the flag.
  //
  // #6 (opt-in): when a form sets `deactivateOtherMainForms: true`, we ALSO deactivate every OTHER
  // active main form on the entity so only our form ships active (no blank "Information" form
  // competing in the switcher). This is gated to our OWN custom table (call-site) AND the explicit
  // flag, because it is destructive. Teardown's restoreStockMainForm reactivates a stock main form
  // before deleting ours so the table can be torn down - note that is a delete-enabler, NOT a perfect
  // restore of pre-build activation state (a form that was inactive before this build may be left
  // active after teardown).
  const promoteDefaultForm = async (formId, entityLogical, deactivateOthers, siblingFormIds = []) => {
    // Deactivating the OTHER main forms is only safe once OUR form is the entity default: if the
    // isdefault promote failed we must NOT deactivate the others, or the entity could be left with its
    // (now-deactivated) stock form still the default and no active default - a bricked form experience.
    let promoted = false;
    try {
      await provision.updateRecord('systemform', formId, { isdefault: true });
      promoted = true;
    } catch (err) {
      // Best-effort for the BUILD (leave promoted=false so the destructive deactivation below is
      // skipped), but no longer SILENT. Swallowing this outright let a build record a selected
      // default form it had not actually promoted, and report success - the exact silent-partial
      // class `--verify` exists to catch. Verification now proves `systemform.isdefault`
      // independently, so this warning is the signal that explains the failure it will report.
      const reason = (err && err.message) ? diagnosticText(err.message).slice(0, 200) : 'unknown error';
      if (typeof opts.warn === 'function') opts.warn(`could not make form the default for '${entityLogical}': ${reason} \u2014 the table keeps its previous default form`);
    }
    if (!promoted) return promoted;
    if (typeof familiesOf(provision).records.queryRecords === 'function') {
      for (const siblingId of siblingFormIds || []) {
        if (!siblingId || String(siblingId) === String(formId)) continue;
        try {
          const rows = await familiesOf(provision).records.queryRecords('systemform', {
            select: ['formid', 'isdefault'],
            filter: `formid eq ${siblingId}`,
            top: 1,
          });
          const sibling = rows && rows[0];
          if (sibling && sibling.isdefault === true) {
            await provision.updateRecord('systemform', String(sibling.formid || siblingId), { isdefault: false });
          }
        } catch (err) {
          const reason = (err && err.message) ? diagnosticText(err.message).slice(0, 200) : 'unknown error';
          if (typeof opts.warn === 'function') opts.warn(`could not clear the previous default Main form for '${entityLogical}': ${reason}`);
        }
      }
    }
    if (!deactivateOthers) return promoted;
    if (typeof familiesOf(provision).records.queryRecords !== 'function') return promoted;
    try {
      // Main forms only (systemform.type == 2). Every other ACTIVE main form is deactivated
      // (formactivationstate 1 -> 0); ours is skipped by id. A form already inactive
      // (formactivationstate === 0) is left alone to avoid a redundant write; a row without an
      // explicit state is presumed active and deactivated (the safe assumption).
      // See: https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/systemform
      const forms = await familiesOf(provision).records.queryRecords('systemform', {
        select: ['formid', 'formactivationstate'],
        filter: `objecttypecode eq '${odataLit(entityLogical)}' and type eq 2`,
        top: 50,
      });
      for (const f of forms || []) {
        if (String(f.formid) === String(formId)) continue; // never deactivate our own form
        if (f.formactivationstate === 0) continue; // already inactive
        try {
          await provision.updateRecord('systemform', String(f.formid), { formactivationstate: 0 });
        } catch {
          /* best-effort per form */
        }
      }
    } catch {
      /* best-effort */
    }
    return promoted;
  };
  run.promoteDefaultForm = promoteDefaultForm;

  // AB#6736948 - write one table's Main Form Set order (engine/contract/form-order.js has the platform model and
  // the measurements behind it).
  //
  // Only forms the spec declares are ever written. Where the spec orders the table - `mainFormOrder`,
  // an explicit `isDefault`, or any table the spec owns - its Main forms get Order 0..n-1 in the
  // planned order, skipping any already in place (a form the SDK just created has no Order, so it is
  // always written, the first of a table included). Elsewhere the order belongs to the
  // environment, and the build touches it only to put a Main form it CREATED in this run after the
  // table's other Main forms: a new form carries no Order, and where the platform serves a form with
  // none is not the build's choice, so it could come ahead of the form everyone opens today. (On a
  // table whose forms carry no order at all there is nothing to follow: it comes first, and the build
  // says so.) A table the author orders by hand (`securityRoles.order`) is left alone entirely.
  //
  // Best-effort like the promotion above: a failed read or write is reported (\u2717 and a warning) and
  // `--verify` fails on the order it reads back, but the build goes on.
  // The forms phase's default-form promotion and Main Form Set order read the spec without its declared forms (formOrderSpecOf): the
  // attempt state's orderSpec, which the form-order-spec step projects after web-resources, where it always was.
  const canOrderForms = () => typeof familiesOf(provision).session.getFormSecurityRoles === 'function'
    && typeof provision.setFormSecurityRoles === 'function' && typeof familiesOf(provision).records.queryRecords === 'function';
  const writeFormOrder = async (formId, order, stored) => {
    // The SDK re-attaches an existing <DisplayConditions> and changes only the attributes it is given,
    // so the form's roles and fallback setting are kept. A form with no <DisplayConditions> has nothing
    // to attach an order to (the SDK refuses), so it gets the element a new form is created with -
    // offered to everyone, eligible as a fallback - which is what having none means.
    await provision.setFormSecurityRoles(formId, stored ? { order } : { everyone: true, fallbackForm: true, order });
  };
  // The table's ACTIVE Main forms other than `exceptIds`, each with its stored order (undefined: none).
  const otherMainForms = async (entityLogical, exceptIds) => {
    const rows = await familiesOf(provision).records.queryRecords('systemform', {
      select: ['formid', 'name'],
      filter: `objecttypecode eq '${odataLit(entityLogical)}' and type eq 2 and formactivationstate eq 1`,
      top: 250,
    });
    const out = [];
    for (const r of rows || []) {
      const id = normalizeFormId(r && r.formid);
      if (!id || exceptIds.has(id)) continue;
      const stored = await familiesOf(provision).session.getFormSecurityRoles(id);
      out.push({ id, name: String((r && r.name) || id), order: stored ? stored.order : undefined });
    }
    return out;
  };
  const applyMainFormOrder = async (entityLogical, idOfForm) => {
    const mains = declaredMainForms(run.attemptState.orderSpec, entityLogical);
    if (!mains.length || ordersByHand(run.attemptState.orderSpec, entityLogical)) return;
    const entityName = mains[0].entity;
    const q = (f) => `'${f.name || `${entityName} form`}'`;
    const warn = (m) => { if (typeof opts.warn === 'function') opts.warn(m); };
    const planned = plannedMainFormSequence(run.attemptState.orderSpec, entityLogical);
    if (!canOrderForms()) {
      runner.skip('forms', `form order for ${entityName} (this SDK cannot read or write a form's order)`);
      return;
    }
    if (planned) {
      const notBuilt = mains.filter((f) => !idOfForm.get(f));
      if (notBuilt.length) {
        runner.skip('forms', `form order for ${entityName} (${notBuilt.map(q).join(', ')} not built in this run)`);
        return;
      }
      const listed = listedMainForms(run.attemptState.orderSpec, entityLogical);
      const head = listed && listed.length ? listed : planned.slice(0, 1);
      const more = mains.length - head.length;
      await runBestEffort(runner, 'forms', `form order for ${entityName}: ${head.map(q).join(' > ')}${more ? `, then ${more} more` : ''}`, async () => {
        const stored = new Map();
        for (const f of mains) stored.set(f, await familiesOf(provision).session.getFormSecurityRoles(idOfForm.get(f)));
        const current = new Map(mains.map((f) => [f, stored.get(f) ? stored.get(f).order : undefined]));
        const sequence = plannedMainFormSequence(run.attemptState.orderSpec, entityLogical, current);
        for (let i = 0; i < sequence.length; i += 1) {
          if (current.get(sequence[i]) === i) continue;
          await writeFormOrder(idOfForm.get(sequence[i]), i, stored.get(sequence[i]));
        }
        // A form this spec does not declare is never written - but one whose order does not put it
        // after the first form can still be what the table opens with. Say so now; `--verify` checks
        // the order the platform actually serves. The order above is already written, so a table form
        // that cannot be read here (another publisher's, say) costs this warning, not the step.
        let others = [];
        try {
          others = await otherMainForms(entityLogical, new Set(mains.map((f) => normalizeFormId(idOfForm.get(f)))));
        } catch (err) {
          warn(`'${entityName}': could not read its other Main forms to check that none comes before ${q(sequence[0])} (${(err && err.message) || err}); \`--verify\` checks the order the platform serves.`);
        }
        for (const o of others.filter((x) => Number.isFinite(x.order) && x.order <= 0)) {
          warn(`'${entityName}': Main form '${o.name}', which this spec does not declare, has form order ${o.order} \u2014 not after ${q(sequence[0])} (0) \u2014 so the platform may open the table with it. Move it down in Maker (Form settings > Form order), or declare it in forms[] and list it in entities[].mainFormOrder.`);
        }
      }, opts.warn, `could not set the Main Form Set order of '${entityName}'`);
      return;
    }
    // A Main form this run CREATED on this table was created already after the table's other Main forms
    // (createInPlace, below): its order was part of the create. What is left is to say what that means.
    const created = mains.filter((f) => idOfForm.get(f) && createdFormsThisRun.has(normalizeFormId(idOfForm.get(f))));
    if (!created.length) {
      runner.skip('forms', `form order for ${entityName} (no new Main form \u2014 its order is left as it is)`);
      return;
    }
    await runBestEffort(runner, 'forms', `form order for ${entityName} (${created.map(q).join(', ')} after its other Main forms)`, async () => {
      const list = created.map(q).join(', ');
      const plural = created.length > 1;
      const snapshot = await appendSnapshotFor(entityLogical);
      if (snapshot.error) {
        warn(`'${entityName}': could not read its other Main forms (${(snapshot.error && snapshot.error.message) || snapshot.error}), so ${list} ${plural ? 'were' : 'was'} created at the end of the form order (order ${APPEND_FALLBACK_ORDER} and up). Check the order in Maker (Form settings > Form order).`);
        return;
      }
      const unplaced = created.filter((f) => !createdInPlace.has(f));
      if (unplaced.length) {
        warn(`'${entityName}': ${unplaced.map(q).join(', ')} ${unplaced.length > 1 ? 'were' : 'was'} created without a form order the build could set, so ${unplaced.length > 1 ? 'they' : 'it'} may come first. Set the order in Maker (Form settings > Form order), or declare the table's order with entities[].mainFormOrder.`);
      }
      if (snapshot.base < 0) {
        warn(`'${entityName}': none of its other Main forms has a form order, so ${list} now come${plural ? '' : 's'} first \u2014 users without a remembered form open the table with ${q(created[0])}. To keep the form it opened with, set forms[].isDefault or entities[].mainFormOrder, or set the order in Maker (Form settings > Form order).`);
        return;
      }
      // A form with no order at all is served after every form that has one, so the new form(s) come before
      // it - and a user whose roles do not offer them an ordered form, and who therefore opened that one,
      // now opens the new form instead.
      const unranked = snapshot.others.filter((o) => !Number.isFinite(o.order));
      if (unranked.length) {
        warn(`'${entityName}': ${list} now come${plural ? '' : 's'} before ${unranked.map((o) => `'${o.name}'`).join(', ')}, which ${unranked.length > 1 ? 'have' : 'has'} no form order (a form without one is served after every form that has one) \u2014 so a user who opened ${unranked.length > 1 ? 'one of them' : 'it'} may now open ${q(created[0])}. To keep ${unranked.length > 1 ? 'their' : 'its'} place, give ${unranked.length > 1 ? 'them' : 'it'} an order in Maker (Form settings > Form order), or declare the table's order with entities[].mainFormOrder.`);
      }
    }, opts.warn, `could not check the place of the new Main form(s) of '${entityName}'`);
  };
  run.applyMainFormOrder = applyMainFormOrder;

  // AB#6736948 - a Main form the build CREATES on a table whose order it does not set is created already
  // after the table's other Main forms. Its order is written into the new form's own <DisplayConditions>
  // (the SDK gives every new form one, with no Order, in its root bag) BEFORE the first push, so the order
  // is part of the create: no interrupted run and no later failure can leave the form without one, which
  // can put it ahead of the form the table opens with. A separate write after the create, as first tried,
  // left exactly that on any failure between the two - and a later build cannot tell the form is new.
  //
  // The place is (highest order among the table's other Main forms) + 1 + (the form's index among the
  // spec's Main forms of that table), so several new forms keep spec order without coordinating (the
  // gaps are harmless: the order only sorts). The other forms are read ONCE per table, and every creator
  // awaits that one read before its own push, so no form this run creates is in it.
  const APPEND_FALLBACK_ORDER = 100000;
  const appendSnapshots = new Map(); // entity -> Promise<{ others, base } | { error }>
  const appendSnapshotFor = (entityLogical) => {
    if (!appendSnapshots.has(entityLogical)) {
      appendSnapshots.set(entityLogical, otherMainForms(entityLogical, new Set()).then(
        (others) => {
          const orders = others.map((o) => o.order).filter(Number.isFinite);
          return { others, base: orders.length ? Math.max(...orders) : -1 };
        },
        (error) => ({ error })
      ));
    }
    return appendSnapshots.get(entityLogical);
  };
  const createdInPlace = new Set(); // spec form entries whose create carried their order
  const createInPlace = async (formId, specForm) => {
    if (!specForm || !isMainForm(specForm) || !canOrderForms()) return;
    const entityLogical = String(specForm.entity || '').toLowerCase();
    if (plannedMainFormSequence(run.attemptState.orderSpec, entityLogical) || ordersByHand(run.attemptState.orderSpec, entityLogical)) return;
    const snapshot = await appendSnapshotFor(entityLogical);
    const idx = Math.max(0, declaredMainForms(run.attemptState.orderSpec, entityLogical).indexOf(specForm));
    // Unreadable neighbours: put it past any order Maker assigns (the step says so).
    const order = snapshot.error ? APPEND_FALLBACK_ORDER + idx : snapshot.base + 1 + idx;
    // The root bag of a new form, as the SDK builds it (abridged):
    //   { "c": [ { "i": 1, "node": { "n": "header", ... } }, { "i": 2, "node": { "n": "footer", ... } },
    //            { "i": 3, "node": { "n": "DisplayConditions", "a": [["FallbackForm", "true"]],
    //                                "c": [{ "n": "Everyone", "a": [], "c": [] }] } } ] }
    // Only the Order attribute is added; the node is replaced whole through the generic surface, as the
    // form-events region is (wireFormEvents).
    const art = await familiesOf(provision).session.getArtifact('form', formId);
    const bag = (art && art.bag && Array.isArray(art.bag.c)) ? art.bag.c : [];
    const at = bag.findIndex((e) => e && e.node && e.node.n === 'DisplayConditions');
    if (at < 0) return;
    const entry = JSON.parse(JSON.stringify(bag[at]));
    const attrs = Array.isArray(entry.node.a) ? entry.node.a : [];
    // The SDK gives a new form no Order, so it is added first, as Maker's own file has it. A node that already
    // carries one (an earlier SDK gave every new form Order "0") has it replaced, not repeated.
    const has = attrs.some((p) => Array.isArray(p) && p[0] === 'Order');
    entry.node.a = has ? attrs.map((p) => (Array.isArray(p) && p[0] === 'Order' ? ['Order', String(order)] : p)) : [['Order', String(order)], ...attrs];
    await provision.updateElement('form', formId, `/bag/c/${at}`, entry);
    createdInPlace.add(specForm);
  };
  run.createInPlace = createInPlace;
}

module.exports = { setupFormReconcile };
