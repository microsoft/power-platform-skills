'use strict';
// The forms phase. Moved from host/sdk-build.js unchanged.

// From the engine contract directly: host/app-spec.js re-exports these unchanged and binds host facts only to validateAppSpec.
const {
  childRelationshipsFor,
  formIdentityKey,
  formLayoutNames,
  subgridRelationshipName,
} = require('../../contract/app-spec.js');
const { isDeclaredFormOn, isOwnCustomTable, selectDefaultForm } = require('../../contract/form-order.js');
const { requireSuccessfulPush } = require('../../features/tables/entity-provision.js');
// Pure App Spec -> canonical SDK intent compiler (new form topology + generic-surface intents).
const { compileFormIntent, quickViewCellIntent } = require('../../features/forms/artifact-intent.js');
const { placementOf, resolvePlacement } = require('../../contract/form-subgrid-placement.js');
const { ensureSolutionComponent } = require('../../managed/membership.js');
const { refusal } = require('../../transport/retry-policy.js');
// isDeclaredFormOn, and the forms the build's default-form promotion and Main Form Set order may write (formOrderForms and
// formOrderSpecOf: the spec without its declared forms), come from engine/contract/form-order.js: verify reads the same rule.
// The declared form's reconcile is made over the host's one managed feature contract, so it is handed (callInputs.defaults.formSettlement,
// engine/ports/writer.js WRITER_DEFAULTS); what it shares with verify and the catalog is stateless and read from its engine home.
const { declaredHostsOf, formLayoutKey, formCatalogIntent } = require('../../features/forms/form-layout-reconcile.js');
const { boundRunner } = require('../../managed/bound-runner.js');
// Readers, resolvers and projections that verify, teardown and the settlement modules share with the build: each lives in a module of
// its own, so those callers read them without loading this file.
const { COMPONENT_TYPE } = require('../../contract/solution-component-types.js');
const { resolveExistingFormId } = require('../../features/forms/form-lookup.js');
const { FORM_EVENTS, NOTES_CLASS_ID, QUICK_VIEW_CLASS_ID, storeIncarnations } = require('./common.js');
const { subgridLabel, subgridViewId } = require('./view-defs.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// The forms phase.
async function formsPhase(callInputs, attemptState) {
  const { spec, opts, provision, concurrency } = callInputs;
  const { reconcileDeclaredForm } = callInputs.defaults.formSettlement;
  const { sol, owed, runner, result, featureCtx, bindingGroups, managedStop, managedTables, ensureInSolution, publishReconciled, readFresh, hasQuickView, wireFormEvents, fetchFormForWiring, reportLayoutSkip, firstFieldSectionRowsPointer, promoteDefaultForm, orderSpec, applyMainFormOrder, buildArtifact, saveConflicts: conflicts, tablePublication } = attemptState;

  // 6. Forms (independent -> parallel; sub-grids reference the child view ids built above).
  //    A form with `events[]` then gets its JS handlers wired: fetch the pushed form (to
  //    retain its formxml), inject onload/onsave/onchange handlers, push + publish.
  {
    const allDefs = await Promise.all((spec.forms || []).map(async (f) => {
      const def = compileFormIntent(spec, f, { notesClassId: NOTES_CLASS_ID });
      const subs = [];
      // The tabs, form-columns and sections this form declares - what a sub-grid's placement is resolved against.
      const layoutNames = formLayoutNames(f);
      // Gap 7: opt-in auto sub-grids. `forms[].autoSubgrids: true` adds a sub-grid for every child
      // relationship of this form's entity (1:N where it's the parent + N:N) that isn't already
      // declared in subgrids[], so a hub table's form lists its children without hand-authoring each.
      const subgridSpecs = [...(f.subgrids || [])];
      if (f.autoSubgrids) {
        const declared = new Set(subgridSpecs.map((s) => String(s.childEntity).toLowerCase()));
        for (const c of childRelationshipsFor(spec, f.entity)) {
          if (!declared.has(c.childEntity)) subgridSpecs.push({ childEntity: c.childEntity });
        }
      }
      for (const sg of subgridSpecs) {
        // A sub-grid can hang off a 1:N (child has the lookup) or an N:N (intersect) relationship.
        const relationshipName = subgridRelationshipName(spec, f.entity, sg.childEntity);
        if (!relationshipName) continue;
        const childLogical = sg.childEntity.toLowerCase();
        const viewId = await readFresh(childLogical, () => subgridViewId(provision, result.created.views, spec, sg, childLogical));
        // Every sub-grid needs a concrete view id (the SDK embeds it in the control XML). If the
        // child entity has neither an explicit nor a built view AND no default public view can be
        // found, skip the sub-grid rather than crash the whole forms phase.
        if (!viewId) { runner.skip('forms', `sub-grid ${sg.label || sg.childEntity} on ${f.entity} (no resolvable view \u2014 skipped)`); continue; }
        // #5: title the sub-grid with the child's display name, not its logical name. Shared pure
        // helper (subgridLabel) so the eval harness grades the same title the engine writes.
        const gridLabel = subgridLabel(spec, sg);
        const entry = { targetEntity: childLogical, relationshipName, viewId, label: gridLabel };
        // Where the entry places its grid (tab / column / after / before), resolved against the layout this form
        // declares. A key-less entry carries no `placement` at all, which is what keeps it on the original path.
        const raw = placementOf(sg);
        if (raw) {
          const resolved = resolvePlacement(layoutNames, raw);
          if (resolved.ok) entry.placement = { raw, resolved };
          else reportLayoutSkip(`form ${f.name || f.entity}: the placement of the sub-grid for '${childLogical}' was ignored \u2014 the layout does not declare what it names, so the grid goes where it always does.`);
        }
        subs.push(entry);
      }
      def.__subgrids = subs;
      def.__subgridLayout = layoutNames;
      return { f, def };
    }));
    // Declared forms (forms[].reconcile "declared", flag on) are settled one at a time by the managed form helper
    // (engine/features/forms/form-layout-reconcile.js reconcileDeclaredForm): resolve, plan, one push, a fresh read proved against the
    // expected layout, solution membership and one commit of the whole group. None of the build's own form steps runs
    // for them - the push, the event wiring, the quick-view placement, the default-form promotion and the Main Form Set
    // order - because each would write onto a form the helper just proved (its handlers and quick views are in the
    // helper's layout). Their compiled defs are the same as a legacy form's. With the flag off `declaredDefs` is empty and
    // `defs` is every form, in spec order, exactly as before.
    const declaredDefs = allDefs.filter((d) => isDeclaredFormOn(d.f));
    const defs = declaredDefs.length ? allDefs.filter((d) => !isDeclaredFormOn(d.f)) : allDefs;
    const declaredIdOf = new Map(); // raw spec form -> the id its committed group binds
    const declaredTables = []; // the tables of the declared forms that settled, in settle order
    // `${entity}|${name}` -> id of every QuickView form this run built or settled: a quick view on a legacy host or a declared
    // one names its form by (target table, name). The declared QuickView forms settle first, then the legacy forms are built
    // and their QuickView ids are added beside them, and only then do the declared hosts settle, so a declared host can embed
    // a QuickView form of either kind built in the same run.
    const quickViewIds = {};
    const keyQuickView = (d, id, { keep = false } = {}) => {
      if (!id || !d.f.name || (d.f.formType || 'Main') !== 'QuickView') return;
      const k = `${String(d.f.entity).toLowerCase()}|${d.f.name}`;
      if (!(keep && quickViewIds[k])) quickViewIds[k] = id;
    };
    let formCatalog = null;
    // The helper calls the halt factory with { cause } only; the build's halt names the finding the cause carries, so the
    // printed line says the code, the message and the approval that settles it (cliApproval: `declared form "<key>"`).
    const declaredFormStop = (phase, label, code, { cause } = {}) => managedStop(phase, label, code, {
      cause,
      findings: [{ key: label, code, message: String((cause && cause.message) || code).replace(/\s+/g, ' ') }],
    });
    const settleDeclaredForm = (d) => {
      const { f, def } = d;
      const table = String(f.entity).toLowerCase();
      const key = formLayoutKey(f);
      return runner.run('forms', `declared form "${key}"`, async () => {
        conflicts.refuseDeclaredForm(def, f.formId);
        // One catalog for the run's declared forms: each new form takes its id from it, so the id is the same on every plan.
        // Required here, not at the top: the catalog pulls in the stable-identity modules, which a build with no declared
        // form must not load (tests/creates-port.test.js walks the require graph of a default build).
        if (!formCatalog) {
          const { createIntentCatalog } = require('../../contract/creates-catalog.js');
          formCatalog = createIntentCatalog(declaredDefs.map((x) => formCatalogIntent(x.f, { solution: sol && sol.uniqueName })), { incarnations: storeIncarnations(bindingGroups && bindingGroups.store) });
        }
        const out = await reconcileDeclaredForm({
          form: f,
          spec,
          def,
          sdk: provision,
          hosts: declaredHostsOf(f, def, { quickViewFormIdOf: (target, name) => quickViewIds[`${String(target).toLowerCase()}|${name}`] || '' }),
          events: f.events || [],
          // A failed lookup is never "no form" (#796, as for the build's own form step): the lag of a table this invocation
          // created is read again in place, and any other failure refuses the form with the service's answer, creating nothing.
          resolveExisting: () => readFresh(table, () => resolveExistingFormId(provision, def, { tableNotInCache: 'fail' })),
        }, {
          store: bindingGroups && bindingGroups.store,
          barrier: owed.barrier,
          catalog: formCatalog,
          halt: declaredFormStop,
          // Solution membership of the bound form, a reused one included: read once per run (solutionMembers) and added unless proved; a sender the lifecycle hands carries the add.
          ensureMembership: async ({ root }, membership) => { if (root && root.id) await (membership ? ensureSolutionComponent(membership, attemptState.solutionMembers, { componentId: root.id, componentType: COMPONENT_TYPE.form, solutionUniqueName: sol.uniqueName }, { table }) : ensureInSolution(root.id, COMPONENT_TYPE.form, table)); },
          // The run's typed approvals; only `form:<key>` in them approves this form (isApproved(..., 'form', key)).
          authorizedAdoption: featureCtx.authorizedAdoption,
          authorizedOverwrite: featureCtx.authorizedOverwrite,
          sendObserver: opts.sendObserver || null,
          phase: 'forms',
        }, callInputs.bound ? boundRunner(callInputs.bound, 'provision') : undefined);
        // The committed group owes its table's publish; from now on only the managed publisher puts that table live
        // (host/managed-scope-publisher.js), and the helper does not route it itself.
        owed.barrier.route(table, `managed form "${key}"`);
        if (!declaredTables.includes(table)) declaredTables.push(table);
        declaredIdOf.set(f, out.formId);
        keyQuickView(d, out.formId);
        return out.formId;
      });
    };
    // Stored form groups the spec no longer declares (with the build path on) whose managed state is not settled: an attempt
    // an earlier build started (a create whose answer was lost included), or a publish still owed, or one that may have been
    // sent and is not confirmed ('dispatching', 'unconfirmed'). The plain path knows nothing of them: it finds a form by its
    // formId or its name, so it would PATCH the saved layer that change owes or is still changing, or, where the bound form
    // is gone or never answered, create a second form of that name beside the one that may still land. So a plain form that
    // is one of them, by its key (`<table>/<type>/<name>`, formLayoutKey), or by its formId naming a root the group or its
    // attempt holds, is refused before any request for it, coded managed-form-unsettled; every other plain form builds as
    // before. The key is taken with the name the plain path finds the form by, which is the COMPILED name: a plain form with
    // no `name` is compiled as `<entity> form` (artifact-intent.js), so `{ entity: "contoso_item" }` is looked up as the
    // form "contoso_item form" and must be held as `contoso_item/main/contoso_item form`, not as `contoso_item/main/`. The
    // raw spec key is kept beside it. Both stay scoped to the table and the form type, so a form of the same name and
    // another type (a Quick Create beside a held Main form) still builds. A settled group (no attempt, its publish confirmed
    // or not needed) is not held: switching a settled declared form back to the plain path stays allowed. Nothing is read
    // when the store holds no such group.
    const unsettledForms = [];
    const formStore = bindingGroups && bindingGroups.store;
    if (formStore && defs.length) {
      const declaredKeys = new Set(declaredDefs.map((d) => formLayoutKey(d.f)));
      const bareFormId = (id) => String(id).replace(/[{}]/g, '').toLowerCase();
      for (const unit of formStore.snapshot().units()) {
        if (unit.invalid || unit.family !== 'form' || declaredKeys.has(unit.key)) continue;
        const { group, attempt } = unit;
        const pub = group && group.publication;
        const why = attempt ? 'a change an earlier build started on it is not finished'
          : pub && pub.state === 'owed' ? 'its last change is saved and its publish is still owed'
            : pub && (pub.state === 'dispatching' || pub.state === 'unconfirmed') ? 'a publish of it may have been sent and is not confirmed'
              : null;
        if (!why) continue;
        const ids = new Set([group && group.root && group.root.id, attempt && attempt.root && attempt.root.id, attempt && attempt.expected && attempt.expected.rootId].filter(Boolean).map(bareFormId));
        unsettledForms.push({ key: unit.key, ids, why });
      }
    }
    const unsettledFormOf = ({ f, def }) => {
      const keys = new Set([formLayoutKey(f), formLayoutKey({ ...f, name: (def && def.name) || f.name })]);
      const pinned = f.formId ? String(f.formId).replace(/[{}]/g, '').toLowerCase() : null;
      return unsettledForms.find((u) => keys.has(u.key) || (pinned && u.ids.has(pinned))) || null;
    };
    for (const d of declaredDefs) if ((d.f.formType || 'Main') === 'QuickView') await settleDeclaredForm(d);
    const ids = await runner.mapLimit(defs, concurrency, async (d) => {
      const held = unsettledForms.length ? unsettledFormOf(d) : null;
      if (held) {
        const label = `declared form "${held.key}"`;
        await runner.run('forms', `form ${d.f.name || d.f.entity}`, async () => {
          const message = `form "${(d.def && d.def.name) || d.f.name || d.f.entity}" of ${String(d.f.entity).toLowerCase()} is the form the removed managed declaration "${held.key}" holds, and ${held.why}; it is not built as a plain form, which could change a saved layer that change owes or make a second form in its place. Declare it again with reconcile: "declared" and its key so the build settles it, or run the build again once that change has settled; nothing was sent for it`;
          throw managedStop('forms', label, 'managed-form-unsettled', { cause: refusal(message, { code: 'managed-form-unsettled' }), findings: [{ key: held.key, code: 'managed-form-unsettled', message }] });
        });
      }
      const id = await buildArtifact('form', d.def, { specForm: d.f });
      const wantedEvents = (d.f.events || []).filter((ev) => FORM_EVENTS.has(ev.event) && ev.library && ev.function);
      if (wantedEvents.length) {
        await runner.run('forms', `wire ${wantedEvents.length} event handler(s) on ${d.f.entity}`, async () => {
          await fetchFormForWiring(id, d.f);
          // Merge into the root-bag <events> region (idempotent - a rebuild only pushes if a NEW
          // handler was appended, so re-runs don't duplicate a handler or a second <events> root).
          if (await wireFormEvents(id, wantedEvents)) {
            conflicts.form(id, d.def, d.f);
            const waiting = conflicts.checkForm(id);
            if (waiting) await waiting;
            try { requireSuccessfulPush(await provision.pushArtifact('form', id), `form ${d.f.name || d.f.entity} events`, opts.warn); } catch (error) { throw await conflicts.failedForm(id, error); }
            await publishReconciled('form', id, d.f.entity, `form ${d.f.name || d.f.entity} events`);
          }
        });
      }
      return id;
    });
    // The legacy QuickView ids, before any declared host resolves its quick views (they settle further down). A declared
    // QuickView of the same (table, name) keeps its entry for the declared hosts; the legacy placement below re-keys the
    // legacy ids over it for the legacy hosts, as it always did.
    defs.forEach((d, i) => keyQuickView(d, ids[i], { keep: true }));
    // Key the entity's MAIN form by entity (the app wires one form per entity below); quick-create
    // / quick-view forms are still built + added to the solution, just not the entity's app form.
    //
    // AB#6686426 - default-form promotion, ONCE per entity, AFTER every form exists.
    //
    // This used to run inside the concurrent per-form build above, so on a table with several Main
    // forms every one of them promoted itself and the LAST to finish won. Which form a table opened
    // with therefore depended on completion order - an alternate read-only or OnSave-blocked form
    // could silently become the default, changing normal app behaviour.
    //
    // Selection is explicit first (`forms[].isDefault`, then the first entry of
    // `entities[].mainFormOrder`), then a documented stable fallback: the FIRST Main form in spec
    // order. All are order-independent, which is the property that was missing. The FALLBACK is still
    // guarded to a table THIS build owns - re-pointing the default form of a system or reused table is
    // an environment-wide side effect nobody asked for - but an explicit choice is applied on any
    // table (AB#6736948: an `isDefault` on an existing table used to be dropped without a word).
    // `engine/contract/form-order.js` holds the rule, shared with the spec gate and verify.
    const promotedEntities = new Set();
    const mainByEntity = new Map(); // entity -> { id, f } chosen for promotion
    const mainIdsByEntity = new Map(); // entity -> spec-declared Main form ids for sibling demotion
    const idOfForm = new Map(); // spec form entry -> the id this run built or reconciled
    defs.forEach((d, i) => {
      if (ids[i]) idOfForm.set(d.f, ids[i]);
      if ((d.f.formType || 'Main') !== 'Main') return;
      const key = d.f.entity.toLowerCase();
      if (!mainIdsByEntity.has(key)) mainIdsByEntity.set(key, []);
      if (ids[i]) mainIdsByEntity.get(key).push(ids[i]);
    });
    for (const entityLogical of mainIdsByEntity.keys()) {
      const chosen = selectDefaultForm(orderSpec, entityLogical);
      const chosenId = chosen && idOfForm.get(chosen.form);
      if (!chosenId) continue;
      mainByEntity.set(entityLogical, { id: chosenId, f: chosen.form });
      // Serialized deliberately: two promotions racing is the bug being fixed. `promoted` gates the
      // bookkeeping below - a build that could not set the flag must not report a default form it
      // did not set, which is what `result.created.defaultForms` claims. Deactivating the other Main
      // forms stays limited to a table this build owns, whatever the spec says: it is destructive.
      const deactivateOthers = chosen.form.deactivateOtherMainForms === true && isOwnCustomTable(spec, entityLogical);
      const promoted = await promoteDefaultForm(chosenId, entityLogical, deactivateOthers, mainIdsByEntity.get(entityLogical) || []);
      if (promoted) promotedEntities.add(entityLogical);
    }
    if (promotedEntities.size) result.created.defaultForms = Object.fromEntries(
      [...mainByEntity].filter(([k]) => promotedEntities.has(k)).map(([k, v]) => [k, v.id])
    );

    // AB#6736948 - the Main Form Set order. `isdefault` alone does not decide what a table opens with:
    // the order does (see engine/contract/form-order.js for the measurements), so the default form is also put
    // first. Once per table, after every form exists and after the promotion above.
    for (const entityLogical of mainIdsByEntity.keys()) {
      await applyMainFormOrder(entityLogical, idOfForm);
    }
    // The declared Main and QuickCreate forms, after the legacy forms (whose QuickView ids a declared host may name; they are
    // keyed above).
    for (const d of declaredDefs) if ((d.f.formType || 'Main') !== 'QuickView') await settleDeclaredForm(d);
    // The id of every form, legacy or declared, in spec order: what the output maps below report.
    const legacyIdOf = new Map(defs.map((d, i) => [d, ids[i]]));
    const formIdOfDef = (d) => (declaredIdOf.has(d.f) ? declaredIdOf.get(d.f) : legacyIdOf.get(d));

    // overwrites the first. That is correct for what the map is for - the app shell wires one form
    // per entity - but it is invisible to a consumer reading the emitted JSON, who reasonably
    // concludes the other ids were lost. `created.formIds` below is keyed by the (entity, formType,
    // name) triple and normally holds them all.
    //
    // The warning deliberately does NOT promise that `formIds` is complete: `formIdentityKey` omits
    // `formId`, which the App Spec supports precisely so two forms can share an entity, type and
    // name. Two such pinned forms collide in `formIds` as well, and claiming otherwise would send
    // the reader to a map that cannot answer them either.
    const mainFormSeen = new Map(); // entity -> { shownName, identityKey } for the first Main form, in spec order
    allDefs.forEach((d) => {
      if ((d.f.formType || 'Main') !== 'Main') return;
      const key = d.f.entity.toLowerCase();
      // `name` is optional on a form and is compiled to "<entity> form"; using the raw spec value
      // here would print "undefined" for exactly the forms the author did not name.
      const shownName = d.f.name || (d.def && d.def.name) || `${key} form`;
      if (!mainFormSeen.has(key)) {
        mainFormSeen.set(key, { shownName, identityKey: formIdentityKey(d.f) });
      } else if (typeof opts.warn === 'function') {
        const first = mainFormSeen.get(key);
        // Compared on the stored IDENTITY KEY of the earlier form, not on a key rebuilt from its
        // DISPLAY name. Those differ for an UNNAMED form: `formIdentityKey` uses `f.name || ''`
        // while `shownName` falls back to "<entity> form", so rebuilding from the display name made
        // two unnamed Main forms look distinct when they actually collide in `created.formIds` -
        // and the warning then pointed the reader at a map that could not separate them either.
        const distinct = formIdentityKey(d.f) !== first.identityKey;
        opts.warn(`entity ${key} has more than one Main form ("${first.shownName}" and "${shownName}"); `
          + `created.forms keeps ONE id per entity for the app shell, so it now reports "${shownName}". `
          + (distinct
            ? 'The other ids are in created.formIds, keyed "entity|formType|name" \u2014 read that map rather than re-querying systemform.'
            : 'These two share an entity, type and name, so created.formIds cannot separate them either \u2014 give them distinct names.'));
      }
      result.created.forms[key] = formIdOfDef(d);
    });
    // Every form, addressable individually. `created.forms` is keyed by ENTITY and holds only the
    // Main form, which is all the app shell needs - but `forms[].securityRoles` is applied in the
    // SECURITY phase (roles do not exist until then), by which time the forms phase is long over and
    // a non-Main form would be unreachable. Keyed on the same (entity, formType, name) triple the
    // spec uses to identify a form, so the lookup cannot silently bind to a same-named sibling.
    allDefs.forEach((d) => {
      result.created.formIds[formIdentityKey(d.f)] = formIdOfDef(d);
    });
    // Quick-view placement: embed a built QuickView form onto a host form via a lookup column,
    // added as a canonical quick-view control cell (semantic identity = the lookup field, so a
    // rebuild doesn't duplicate it). Runs after ALL forms are built so a host can reference a
    // QuickView form created concurrently. Placed in the host's first FIELD section: a sub-grid placed ahead of the
    // form's own sections, or the Notes section, is a section the engine owns and holds nothing else.
    const formIdByEntityName = quickViewIds;
    // Only QuickView forms are quick-view targets. Keying ALL forms by (entity, name) let a same-named
    // Main form on the SAME entity OVERWRITE the QuickView entry (order-dependent), embedding the wrong
    // form id - so key QuickView forms only. The declared QuickView forms are already in it (keyQuickView).
    defs.forEach((d, i) => keyQuickView(d, ids[i]));
    for (let i = 0; i < defs.length; i++) {
      const f = defs[i].f;
      const qvs = (f.quickViews || []).filter((q) => q && q.lookup && q.targetEntity && q.form);
      if (!qvs.length) continue;
      const hostId = ids[i];
      await runner.run('forms', `place ${qvs.length} quick-view(s) on ${f.entity}`, async () => {
        await familiesOf(provision).session.fetchArtifact('form', hostId);
        let changed = false;
        for (const qv of qvs) {
          // A quick-view embeds a QuickView form OF THE TARGET ENTITY - key by (targetEntity, name), not a
          // global name, so two entities with same-named QuickView forms don't cross-wire.
          const qvFormId = formIdByEntityName[`${String(qv.targetEntity).toLowerCase()}|${qv.form}`];
          if (!qvFormId) throw refusal(`form "${f.name || f.entity}" quick-view references form '${qv.form}' on '${qv.targetEntity}' which wasn't built \u2014 declare it in forms[] with formType: "QuickView", entity "${qv.targetEntity}", and a matching name`);
          const lookup = String(qv.lookup).toLowerCase();
          if (hasQuickView(await familiesOf(provision).session.getArtifact('form', hostId) || {}, lookup)) continue; // idempotent
          const rowsPtr = firstFieldSectionRowsPointer(await familiesOf(provision).session.getArtifact('form', hostId) || {});
          if (!rowsPtr) continue;
          await provision.addElement('form', hostId, rowsPtr, { cells: [quickViewCellIntent({ quickViewClassId: QUICK_VIEW_CLASS_ID, lookupFieldName: lookup, targetEntity: String(qv.targetEntity).toLowerCase(), quickViewFormId: qvFormId, label: qv.label })] });
          changed = true;
        }
        if (changed) {
          conflicts.form(hostId, defs[i].def, f);
          const waiting = conflicts.checkForm(hostId);
          if (waiting) await waiting;
          try { requireSuccessfulPush(await provision.pushArtifact('form', hostId), `form ${f.name || f.entity} quick-views`, opts.warn); } catch (error) { throw await conflicts.failedForm(hostId, error); }
          await publishReconciled('form', hostId, f.entity, `form ${f.name || f.entity} quick-views`);
        }
      });
    }
    // The last step that saves a form, but for one that also gets a page (the pages phase).
    for (let i = 0; i < defs.length; i++) { const ending = (defs[i].f.genPages || []).length ? null : conflicts.endForm(ids[i]); if (ending) await ending; }
    // One publish per table a declared form owes, after all of the table's form work above (a legacy form's events or
    // quick views on the same table included), through the managed publisher: publishReconciled hands a routed table to
    // it, now, or with phase 8 under --publish (whose ask includes every owed routed table). A table a committed form of
    // the spec still owes from an earlier run is paid here too, a no-op re-run's included. The publisher reads every
    // managed group on the table with its family's layer reader first and withholds the publish when one is not safe.
    // A table that holds a publish whose answer was lost (its publication 'dispatching' or 'unconfirmed') goes to the publisher too, though
    // nothing is owed on it: an unchanged form never reaches the settlement that would confirm it, so without this no run
    // would. The publisher confirms it read-only first (publishManagedScope -> confirmUncertainPublication), never sends it
    // again, and the scope stays quarantined for this run (openManagedContext's block is never cleared), so the next run
    // is the clean one. One it cannot confirm stops here with the dispatch as data, which the CLI offers to the maker as
    // the typed publication-risk:<scopeKey>/<dispatch> approval (build-model-app.js offerPublicationRisk).
    // The form tables are those of the declared forms AND those of every stored form group, so a table whose declared form
    // the spec no longer declares (or a spec that declares no form at all) still has its earlier owed or uncertain publish
    // settled here: omitting a declaration never skips that check.
    if (managedTables) {
      const stored = bindingGroups.store.snapshot().units();
      const formTables = new Set([...declaredTables, ...declaredDefs.map((d) => String(d.f.entity).toLowerCase())]);
      for (const unit of stored) {
        const scope = unit.family === 'form' && !unit.invalid && unit.group && unit.group.publication && unit.group.publication.scope;
        if (scope && scope.type === 'table' && scope.table) formTables.add(String(scope.table).toLowerCase());
      }
      const due = managedTables.owedTables().filter((t) => formTables.has(t));
      for (const unit of stored) {
        const pub = !unit.invalid && unit.group && unit.group.publication;
        if (!pub || (pub.state !== 'dispatching' && pub.state !== 'unconfirmed') || !pub.scope || pub.scope.type !== 'table') continue;
        const t = String(pub.scope.table || '').toLowerCase();
        if (t && formTables.has(t) && !due.includes(t)) due.push(t);
      }
      // A routed table's publishReconciled never reads the id: the table stands for it.
      for (const t of due) await publishReconciled('form', t, t, `declared forms of ${t}`);
    }
    conflicts.areDone('form');
    if (owed.heldBack.size) await tablePublication.sendHeldBack();
  }
}

module.exports = { formsPhase };
