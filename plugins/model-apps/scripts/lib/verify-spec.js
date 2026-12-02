'use strict';
// Reconcile an App Spec against a DEPLOYED app: for every declared entity/column/view/chart/form and
// every sitemap subarea (+ icon), check whether it actually exists server-side. Catches silent
// partial builds. Pure/testable: `read` provides the server lookups; `verifySpec` returns
// { ok, checks:[{kind,name,present,detail}], missing:[…] } and, only when a check could not be decided
// (neither a pass nor a failure), `unverified: ["<kind>:<name> (<reason>)"]`. A passing check may also carry a `note` that
// qualifies what it proves (a same-named declared view present only as a distinct row, not attributed to its key: #845).

const { odataLit } = require('../../engine/contract/odata.js');
const { distinctRows, hasMoreOf } = require('../../engine/support/query-completeness.js');
const { matchContainer, isEngineOwnedSection, isEngineHostSection, claimedByAuthoredName } = require('../../engine/contract/form-container-match.js');
const { authoredSectionNames, authoredTabNames } = require('./app-spec.js');
const { sitemapEntityTables } = require('./app-spec.js');
// XML_TAG / XML_ATTR are the one tag and attribute grammar for FormXML and SiteMap XML; they live with
// liveNavEntries in sitemap-pages.js so the form-identity scan and the navigation reader cannot drift.
const { decodeXmlEntities, liveNavEntries, XML_TAG, XML_ATTR } = require('../../engine/features/app/sitemap-pages.js');
// From the engine contract directly: lib/app-spec.js re-exports these unchanged and binds host facts only to validateAppSpec.
const { normalizePageSource, relationshipSchemaName, manyToManySchemaName, SDK_ROLE_MARKER, canonicalPersonaName, bpfUniqueName, BPF_ROLE_ACCESS, generatedTabName, generatedSectionName, formColumnsOf, formLayoutNames, subgridRelationshipName, normalizeLanguageCode, isLocalizedLabelMap, FORM_TYPE_CODE } = require('../../engine/contract/app-spec.js');
const { sameRelationship, compareRelationship, describeRelationship, describeIncomplete } = require('../../engine/features/tables/relationship-metadata.js');
const { resolveExistingFormId } = require('../../engine/features/forms/form-lookup.js');
const { resolveRoleBusinessUnit, roleBuClause } = require('../../engine/features/security/role-lookup.js');
const { appUniqueName } = require('../../engine/contract/app-unique-name.js');
const { businessRuleFilter } = require('../../engine/features/process-flows/business-rule-filter.js');
const { viewDef } = require('../../engine/features/views/view-def.js');
const { dashboardsInSolution, findDashboardsByName, findPinnedDashboard } = require('../../engine/features/dashboards/dashboard-lookup.js');
const { webResourceContentState } = require('./web-resource-content.js');
const { bpfFilter } = require('../../engine/features/process-flows/bpf-def.js');
const { DASHBOARD_LAUNCHER_URL, isDashboardLauncherUrl, subAreaTargetKey, specSubAreaTargetKey, specSubAreas, chromeByTargetKey, keepsLiveValue } = require('../../engine/features/app/sitemap-merge.js');
// Recorded on an icon check the build's keep rule satisfies (keepsLiveValue, sitemap-merge.js).
const KEPT_BY_DESIGNER = 'kept as the environment has it: changed in the designer since the spec\u2019s baseline, which the spec still matches';
const { extractNavTargets, strayPageRefs, describePageRefLocations } = require('./pageref-resolver.js');
const { AI_APP_SETTING, resolveAiFlags, specOptsIntoAi, featureWantValue, sameSettingValue, proofBudget } = require('../../engine/contract/ai-app-settings.js');
const { resolveAppModuleId, proveAppOverride } = require('./ai-app-settings.js');
const { declaredPrivileges, compareRolePrivileges } = require('../../engine/features/security/role-privileges.js');
const { resolveSurfaces } = require('../../engine/contract/surface-resolver.js');
const { selectSummaryTables } = require('../../engine/contract/ai-candidates.js');
const { isVisualizationUnsupported } = require('../../engine/features/charts/visualization-support.js');
const { resolveLanguageCode } = require('../../engine/features/tables/language-code.js');
const { mapLimit } = require('../../engine/support/map-limit.js');
const { settleCaption } = require('./translation-labels.js');
const { sectionGridWidth, mergeFieldOptions, fieldOptionsMap, normalizeFieldEntry, compileFormIntent, isNonFieldControl, formFieldLogicals, declaredSectionByField } = require('../../engine/features/forms/artifact-intent.js');
// The fields an explicit layout prunes, as the destructive gate and the build's prune pass both name them.
const { formRemovals } = require('../../engine/features/app/op-diff.js');
const { rowOccupancy } = require('../../engine/contract/form-occupancy.js');
const { wantsTimeline, timelineVerifyProblem, FULL_BUILD, TIMELINE_CLASS_ID } = require('../../engine/contract/form-timeline.js');
const { isDeclaredForm, formLayoutKey, verifyDeclaredForm } = require('./form-layout-reconcile.js');
const { isDeclaredDashboard, dashboardKey, committedDeclaration } = require('./dashboard-reconcile.js');
const { verifyDeclaredDashboard } = require('./declared-dashboard-io.js');
const { verifyDeclaredRule, declaredRulesByKey } = require('./declared-rule-io.js');
const { verifyDeclaredBpf, declaredBpfsByKey } = require('./declared-bpf-io.js');
const { declaredFeatureOn } = require('../../engine/contract/declared-features.js');
const { isDeclaredChart, declaredChartKey } = require('../../engine/managed/chart-reconcile.js');
const { chartContentChecks } = require('../../engine/features/charts/verify.js');
const { childRelationshipsFor } = require('./app-spec.js');
const { placementOf, resolvePlacement, columnSequence, neighbourOf, tokenLabel, findGridSection, AUTO_TAB_NAME } = require('../../engine/contract/form-subgrid-placement.js');
const { formOrderSpecOf, isDeclaredFormOn, isMainForm, selectDefaultForm, plannedMainFormSequence, displayConditionsOrder, compareServedOrder } = require('../../engine/contract/form-order.js');
const { hasLabelUses, resolveViewFilterLabels, memoizeChoiceReader, describeProblem } = require('../../engine/features/tables/filter-labels.js');
const { hostsCustomControl } = require('../../engine/features/dashboards/tiles.js');
const { formEmbedsOfPage } = require('../../engine/contract/form-page-embeds.js');
const { verifyFormPageEmbed } = require('../../engine/features/app/form-page-embeds.js');
const { answerOf, statusReasonChecks, alternateKeyChecks } = require('../../engine/features/tables/status-reasons-keys.js');
const { columnTypeChecks, declaredTableFlags, verifyTableFlags } = require('../../engine/features/tables/schema-feature-contract.js');
const { verifyDateBehaviors } = require('../../engine/features/tables/date-behavior.js');
const { isDeclaredView, declaredViewKey, compileViewIntent } = require('../../engine/managed/view-reconcile.js');
const { normalizeGuid } = require('../../engine/contract/declared-reconcile.js');
const { declaredViewGroups, createOwnerLedger, viewCandidates, matchDistinctRows } = require('../../engine/features/views/assignment.js');
const { expectedQuickFindProjection } = require('../../engine/features/views/quick-find.js');
const { readXmlElements, XML_PREDEFINED } = require('../../engine/codec/strict-xml.js');
const { usesCommandStates, normalizeCommandStates } = require('../../engine/contract/command-state-contract.js');

// How many verification reads may be in flight at once. A verify pass is nothing but reads, but each is a
// Dataverse request that already retries on its own 429s (lib/sdk-http-client.js), so the bound is small:
// enough to hide the per-request latency that made a pass cost the SUM of its reads, not so many that a
// large spec turns into a burst. `opts.concurrency` overrides it; 1 runs the checks one after another, in the
// order they are reported, which is the oracle the verify-parallel-checks tests compare the overlapped report with.
const VERIFY_CONCURRENCY = 4;

// The pass as an ordered list of tasks. Every check of a verify pass is a task that reads and then reports
// into ITS OWN buffer; the report is the buffers joined in task order, which is the order the checks have
// always been reported in, whatever order the reads answered in. The pool is mapLimit (engine/support/map-limit.js),
// the limiter every other bounded fan-out of this plugin uses, with its `firstInOrder` rule: tasks START in
// list order, nothing starts once one has failed, and the failure that is thrown is the one of the
// lowest-numbered task — the error a pass that ran them one after another would have met first.
//
// A task may wait for an EARLIER one (a promise `section`/`each` returned). That cannot deadlock: tasks start
// in order, so everything a task waits for has already started.
function makeCheckPlan(concurrency) {
  const tasks = [];
  // A section's promise -> its task, to find where in the report the section sits (`unlessFailed`).
  const taskOf = new Map();
  // Marks a promise as handled: its failure is the POOL's to report (as the failed task's error); only a
  // dependent task reads it, and one that never starts must not leave an unhandled rejection behind.
  const handled = (promise) => { promise.catch(() => {}); return promise; };
  // One check section: `fn` is handed the three places a check reports into. Resolves when it has run.
  const section = (fn) => {
    let settle;
    const done = handled(new Promise((resolve, reject) => { settle = { resolve, reject }; }));
    const task = async (buffers) => {
      try {
        await fn(buffers);
        settle.resolve();
      } catch (error) {
        settle.reject(error);
        throw error;
      }
    };
    tasks.push(task);
    taskOf.set(done, task);
    return done;
  };
  // A section whose items read independently of each other: one task per item, each handed `[item]` and the
  // item's index in the list, so the loop a section already has runs unchanged over its one item.
  const each = (items, fn) => handled(Promise.all(Array.from(items, (item, index) => section((buffers) => fn(buffers, [item], index)))));
  // A slow read that depends on no check's answer can be started WITH the pass instead of after the checks
  // listed before it. It is a task of its own, listed first, that reports nothing — so the report is
  // unchanged and it is one of the `concurrency` reads in flight like any other. `fn` must not throw: the
  // check that consumes its answer (`consumer`, the promise its `section` returned) throws it, in that check's own
  // place in the report. One read at a time there is nothing to overlap, so `fn` runs where its consumer first
  // asks — the original read order.
  //
  // It is also a read the pass stops waiting for once a check LISTED BEFORE ITS CONSUMER has failed (`unlessFailed`).
  // The pass throws the failure of the lowest-numbered task, so after that the consumer cannot change what is thrown
  // whatever it reports — and the read can be slow as far as this pass is concerned (it is a run of requests to the
  // environment, which the pass cannot cancel), so draining it would turn a failure that used to be immediate into a
  // hang. A check listed AFTER the consumer is another matter: the consumer's own failure outranks it, and the
  // pass must still throw that one, as it did when the checks ran one after another — so a failure there does not
  // end the wait. A read the pass gave up on is left to finish, or hang, on its own; `abandonedReads()` says there
  // was one, so that whoever started it can end it.
  let lowestFailure = Infinity;
  const watchers = new Set();
  let gaveUp = false;
  const abandoned = Symbol('abandoned');
  const positionOf = (consumer) => tasks.indexOf(taskOf.get(consumer));
  const notifyFailed = (position) => {
    if (position >= lowestFailure) return;
    lowestFailure = position;
    for (const check of [...watchers]) check();
  };
  // Answers `read`'s answer, or `abandoned` once a task listed before `consumer` has failed. A consumer that cannot
  // be found in the list is never given up on.
  const unlessFailed = (read, consumer) => new Promise((resolve, reject) => {
    const check = () => {
      const position = positionOf(consumer);
      if (position < 0 || lowestFailure >= position) return;
      watchers.delete(check);
      gaveUp = true;
      resolve(abandoned);
    };
    watchers.add(check);
    read.then((answer) => { watchers.delete(check); resolve(answer); }, (error) => { watchers.delete(check); reject(error); });
    check();
  });
  const early = (fn, consumer) => { if (concurrency > 1) tasks.unshift(async () => { await unlessFailed(fn(), consumer); }); };
  const run = async () => {
    const buffers = await mapLimit(tasks, concurrency, async (task, position) => {
      const b = { checks: [], environmentSkipped: [], phaseSkipped: [], unverified: [] };
      b.add = (kind, name, present, detail) => b.checks.push({ kind, name, present: !!present, detail: detail || '' });
      try {
        await task(b);
      } catch (error) {
        notifyFailed(position);
        throw error;
      }
      return b;
    }, { firstInOrder: true });
    return {
      checks: buffers.flatMap((b) => b.checks),
      environmentSkipped: buffers.flatMap((b) => b.environmentSkipped),
      phaseSkipped: buffers.flatMap((b) => b.phaseSkipped),
      unverified: buffers.flatMap((b) => b.unverified),
    };
  };
  return { section, each, early, unlessFailed, abandoned, abandonedReads: () => gaveUp, run };
}

// Memoizes an async read for ONE pass: every consumer, however many sections ask at once, awaits the single
// read in flight. (A Map of these is the same thing keyed.) The read starts on first use, never earlier.
const once = (read) => { let started; return () => (started || (started = Promise.resolve().then(read))); };

// The PER-APP setting each AI feature writes now lives in ./ai-app-settings.js, together with the
// flag-resolution and override-proof helpers the BUILD uses — see that module for why one source of
// truth matters here. Re-exported below so existing importers of this file keep working.

// `opts.proofAttempts` / `opts.proofDelayMs` tune the app-scope override retry (see the ai-feature
// block below). They exist so tests can drive the absent path without paying real backoff; the
// defaults are the budget the build's own proof after a publish shares (AI_PROOF_BUDGET).
//
// `opts.languageCode` / `opts.preResolvedLanguageCode` are the language the BUILD wrote its labels in, as the
// build holds it: its `--language-code` flag, and the language its SDK was made for (which is what every
// label was written in). A form's string tab and section labels are held to it, ahead of the spec's
// `languageCode` and the organization's base language (see `authoringLanguage`).
async function verifySpec(spec, read, opts = {}) {
  if (read && typeof read.beginVerificationPass === 'function') read.beginVerificationPass();
  // Every check below is a task of this plan and reports into its own buffers (see makeCheckPlan), which
  // are joined at the end in the order the tasks are listed — the order the checks were always reported in.
  // The section bodies keep the indentation they had when they ran one after another, so this reads as
  // additions around unchanged code.
  if (opts.concurrency !== undefined && (!Number.isInteger(opts.concurrency) || opts.concurrency < 1)) {
    throw new Error(`verify concurrency must be a positive integer (got ${JSON.stringify(opts.concurrency)})`);
  }
  const plan = makeCheckPlan(opts.concurrency === undefined ? VERIFY_CONCURRENCY : opts.concurrency);
  // Artifacts the BUILD reported as impossible on this environment, keyed `entity|name`. Supplied by
  // the caller because verify is also runnable standalone, where no build result exists — in that
  // case the set is empty and every declared rule is checked, which is the right default: absent a
  // build's own report, "not deployed" is the honest verdict.
  const environmentSkippedRules = new Set(
    ((opts.environmentSkipped && opts.environmentSkipped.businessRules) || []).map((k) => String(k)));
  // The phases the invocation actually ran, when it ran a SUBSET. A `--changed-only` fast apply runs
  // `phases: ['pages']`, so the business-rules loop never executes and `skipped.businessRules` comes
  // back empty — which made the skip list above useless on exactly the runs that need it most, and
  // reported every rule as missing on an environment that can never host one.
  //
  // Scoped to business rules on purpose. Business rules are the only artifact class that can be
  // PERMANENTLY absent through no fault of the run; everything else is absent because something
  // failed or has not been built yet, which is precisely what verify exists to report. Generalising
  // this would turn "verify is spec-complete regardless of --phases" into "verify checks whatever
  // this run happened to touch", and the failure mode of getting THAT wrong is a verify that
  // silently checks nothing.
  const ranPhases = Array.isArray(opts.phases) ? new Set(opts.phases) : null;
  const businessRulesPhaseRan = !ranPhases || ranPhases.has('business-rules');
  // Two DIFFERENT reasons a check was not performed, kept apart because they warrant opposite
  // messages. Reporting a phase that simply did not run as "this environment cannot host it" tells
  // an operator on a perfectly healthy environment that their environment is broken — and on the
  // normal `--changed-only` fast-apply path that would be wrong every single time. A THIRD thing is
  // neither: a check verify could not decide (`unverified` — the language a form's labels were written in
  // could not be established, or the form's read does not carry it). It is not a pass and it is not a failure, so it is listed apart and never
  // counted in `checks` or `missing`. (Each task collects its own `environmentSkipped` / `phaseSkipped` /
  // `unverified`; the plan joins them in report order.)

  const selectedDefaultForms = new Map();
  // The spec's Main forms the build promotes and orders, per table. A declared form (forms[].reconcile "declared") is not one of
  // them: the build sets neither its default flag nor its order (engine/contract/form-order.js formOrderSpecOf, the rule the build applies),
  // so no default-form, sibling or form-order check expects either of it; its own managed check holds its layout.
  const orderSpec = formOrderSpecOf(spec);
  const declaredMainFormsByEntity = new Map();
  for (const f of orderSpec.forms || []) {
    if (!isMainForm(f)) continue;
    const entity = String(f.entity || '').toLowerCase();
    if (!entity) continue;
    if (!declaredMainFormsByEntity.has(entity)) declaredMainFormsByEntity.set(entity, []);
    declaredMainFormsByEntity.get(entity).push(f);
  }
  // Mirror the BUILD's choice exactly (engine/contract/form-order.js `selectDefaultForm`, which sdk-build.js
  // promotes): an explicit `isDefault` or `mainFormOrder` on any table, the first-Main-form fallback
  // only on a table the spec owns. Asserting `isdefault` for a table the build deliberately never
  // promotes would make `--verify` permanently unsatisfiable for any spec that puts a Main form on
  // `account`, `contact`, or an `existing: true` table without choosing its default.
  for (const entity of declaredMainFormsByEntity.keys()) {
    const chosen = selectDefaultForm(orderSpec, entity);
    if (chosen) selectedDefaultForms.set(entity, chosen.form);
  }

  // Entities + their declared columns.
  plan.each(spec.entities || [], async ({ add, unverified }, entities) => {
  for (const e of entities) {
    const logical = e.schemaName.toLowerCase();
    const tbl = await read.findTable(logical);
    add('entity', e.schemaName, tbl);
    if (tbl) {
      const rows = (await read.findColumns(logical)) || [];
      const cols = new Set(rows.map((c) => String(c.logicalName || c).toLowerCase()));
      for (const c of e.columns || []) add('column', `${e.schemaName}.${c.schemaName}`, cols.has(String(c.schemaName).toLowerCase()));
      // A present column is also held to its declared type, from the rows just read for its existence — no further request. A type
      // cannot be changed in place, so a mismatch is a failed check that names both types; a row that does not state its type is
      // `unverified`, never a pass. A row that is only a name (some readers return strings) is not compared at all.
      const types = columnTypeChecks(e, rows);
      for (const m of types.failed) add('column-type', m.name, false, m.detail);
      unverified.push(...types.unverified);
      // Grid data visualization (preview). Reconciled by VALUE, not existence: the build writes a
      // specific renderer, so "a config row exists" would pass even if the deployed renderer were a
      // star rating where the spec asked for a radial dial.
      //
      // Guarded on the reader exposing the capability — most callers construct a reader with only
      // the methods they need, and an optional preview must never turn into a TypeError for them.
      // A 404 means the preview is not provisioned on this environment, which is exactly the case
      // the build SKIPS; reporting it as a failed check would flag every app on such an org for a
      // divergence the build deliberately declined to create.
      if (typeof read.columnVisualization === 'function') {
        for (const c of e.columns || []) {
          if (!c || c.visualization === undefined) continue;
          const name = `${e.schemaName}.${c.schemaName}`;
          let deployed;
          try {
            deployed = await read.columnVisualization(logical, String(c.schemaName).toLowerCase());
          } catch (err) {
            // Skip ONLY the "preview not provisioned here" case, matched on the server's
            // segment-missing phrasing rather than on the status alone. A bare `status === 404`
            // test also swallowed a row-level 404, turning a real divergence into silence.
            if (isVisualizationUnsupported(err)) continue;
            throw err;
          }
          add('column-visualization', name, deployed === c.visualization,
            deployed === c.visualization ? '' : `expected '${c.visualization}', deployed '${deployed}'`);
        }
      }
      // Status reasons and alternate keys, each declared one by its name (lib/status-reasons-keys.js): what the build gives a reason (its
      // state, and the value the spec pins) and a key (its columns) is what is held to. Reader-gated like the rest, and read once for the
      // table, only for a table that declares any — a spec that declares neither sends no request for them. A read that fails is reported on
      // each check it was for, with the reason, and the pass goes on.
      if (Array.isArray(e.statusReasons) && e.statusReasons.length && typeof read.statusReasons === 'function') {
        const answer = await answerOf(() => read.statusReasons(logical));
        for (const c of statusReasonChecks(e, answer, { languageCode: spec.languageCode })) add('status-reason', c.name, c.present, c.detail);
      }
      if (Array.isArray(e.alternateKeys) && e.alternateKeys.length && typeof read.alternateKeys === 'function') {
        const answer = await answerOf(() => read.alternateKeys(logical));
        for (const c of alternateKeyChecks(e, answer)) add('alternate-key', c.name, c.present, c.detail);
      }
      // Date behaviours and table flags, each declared one held to a fresh read of what is deployed. Reader-gated, and read once for the
      // table only when it declares one — a spec that declares neither sends no request for them. What the read cannot state is
      // `unverified`, never a pass.
      if ((e.columns || []).some((c) => c && c.type === 'DateTime' && c.dateTimeBehavior !== undefined) && typeof read.dateBehaviors === 'function') {
        reportFeatureChecks(verifyDateBehaviors(e, await readOrNull(() => read.dateBehaviors(logical))), add, unverified);
      }
      if (Object.keys(declaredTableFlags(e)).length && typeof read.tableFlags === 'function') {
        reportFeatureChecks(verifyTableFlags(e, await readOrNull(() => read.tableFlags(logical))), add, unverified);
      }
      // Quick Find: the declared find list, held to the table's Quick Find view (quickFindCheck). Only for a table that declares
      // one, so a spec without quickFind sends no request for it.
      if (e.quickFind && Array.isArray(e.quickFind.findColumns)) {
        if (typeof read.queryRecords === 'function') {
          const qf = await quickFindCheck(read, logical, e);
          if (qf.unverified) unverified.push(`quick-find:${e.schemaName} (${qf.unverified})`);
          else add('quick-find', e.schemaName, qf.present, qf.detail);
        } else {
          unverified.push(`quick-find:${e.schemaName} (the reader cannot read views)`);
        }
      }
    }
  }
  });

  // Secured columns, field security profiles and the users and teams given them: one check each, against what the environment holds.
  // A check of what an administrator's reads show, not of what a user without the profile can see. Only for a spec that declares any.
  const declaresFieldSecurity = (spec.fieldSecurityProfiles || []).length > 0
    || (spec.entities || []).some((e) => (e.columns || []).some((c) => c && typeof c.isSecured === 'boolean'));
  plan.each(declaresFieldSecurity && typeof read.fieldSecurity === 'function' ? [spec] : [], async ({ add, unverified }) => {
    reportFeatureChecks((await readOrNull(() => read.fieldSecurity(spec))) || [], add, unverified);
  });

  // Views / charts / forms — by (entity, name) identity.
  //
  // ADO 6691114: a filter's option LABEL is written as the value the ENVIRONMENT holds for it, so the value
  // verify expects has to come from there too — against the spec's own 100000000+n numbering, a value the
  // build resolved live (a global choice that already existed, a column of an existing table) would fail
  // here although it is exactly right. Reader-gated, as the other content checks are: a reader without
  // `choiceAttributes` keeps the spec-only expectation. One read per table for the whole pass.
  const readChoices = typeof read.choiceAttributes === 'function'
    ? memoizeChoiceReader((entity) => read.choiceAttributes(entity, { languageCode: spec.languageCode }))
    : null;
  // #845: which row is the view. A DECLARED view (views[].reconcile "declared") is found as the build finds it (engine/managed/view-reconcile.js
  // planViewReconcile): by the row its managed binding in this workspace (`opts.managedManifest`) records, else by its `viewId` pin,
  // and only then by its name on its table. Two declared views may share one name on one table under two keys (views[].key; a managed
  // download writes one for each view), and the build makes and binds a row for each: the name finds only one of them, so the other
  // view's columns and filters used to be held to its namesake's row and failed. A row read by id must be that id, on the view's
  // table; when it is not there the view is missing, and a view of the same name is not taken in its place. A binding with an attempt
  // still pending, a group record that is not usable, or a binding store that cannot be read at all (openBindingIn) proves nothing
  // yet: the view is unverified (its managed listing says why), never read by its name in place of the row the store may bind.
  // Two or more declared views sharing one name on one table under distinct keys are proven as a group (below). A keyed view that
  // shares its table and name with a view outside such a group (a legacy view, or a key the spec repeats), and has neither binding
  // nor pin, is found by its name as before, but which of the rows of that name it is cannot be told, so its content is unverified
  // rather than held to a row that may be the other view's; a check that fails on such a view names its key. Every other view is
  // read by its name, as it always was.
  const viewGuid = (g) => {
    const s = String(g || '').trim().toLowerCase().replace(/^\{|\}$/g, '');
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s) ? s : '';
  };
  const viewNameOn = (v) => `${String(v.entity).toLowerCase()}|${String(v.name).toLowerCase()}`;
  const viewsByName = new Map();
  for (const v of spec.views || []) if (v && v.entity != null) viewsByName.set(viewNameOn(v), (viewsByName.get(viewNameOn(v)) || 0) + 1);
  const keyedNamesake = (v) => isDeclaredView(v) && typeof v.key === 'string' && !!v.key && viewsByName.get(viewNameOn(v)) > 1;
  const viewIdentity = (v) => {
    if (!isDeclaredView(v)) return null;
    const key = declaredViewKey(v);
    const pin = v.viewId === undefined ? '' : viewGuid(v.viewId);
    const m = opts.managedManifest;
    if (m && Array.isArray(m.groups)) {
      const open = openBindingIn(m.pending, 'view', key) || openBindingIn(m.invalid, 'view', key);
      if (open) return { key, open: notSettledDetail(key, open) };
      const g = m.groups.find((x) => x && x.family === 'view' && x.key === key);
      if (g) {
        const id = viewGuid(g.root && g.root.id);
        if (!id) return { key, open: `its managed binding (${key}) records no view id — unverified, not proven correct` };
        if (pin && pin !== id) return { key, conflict: `its viewId ${String(v.viewId)} is not the view its managed binding (${key}) is bound to (${id}); correct or remove the viewId`, ids: [pin, id] };
        return { key, id, by: `the view its managed binding (${key}) is bound to (${id})`, source: 'managed binding' };
      }
    }
    return pin ? { key, id: pin, by: `the view its viewId pins (${pin})`, source: 'viewId' } : null;
  };
  // Which row is a DECLARED form (forms[].reconcile "declared", while the declared form build is on). The build takes the row its
  // managed binding records before any pin or name (engine/features/forms/form-layout-reconcile.js), so verify must too: a name read cannot tell the
  // bound row from a namesake made since, and a binding that is pending, not usable, or in a store that cannot be read at all
  // (openBindingIn) proves nothing about which row is the form. Answers, without any request:
  //   null                 not declared, or nothing in the store for it: the caller's own route (pin, then name) stands, as it always did;
  //   { key, open }        unsettled, or a committed group that names no usable id: unverified, and never looked up by id, pin or name;
  //   { key, conflict }    a formId pin that is not the bound row: a failure, and no other row is read in its place;
  //   { key, id, by }      the bound row: only this id may be read (readBoundFormId).
  // A pending form has no root here even when its attempt reserved one (lib/declared-form-io.js readVerifyManifest attaches roots to
  // rules and flows only), and one given anyway is not used: an attempt not yet proved does not identify the form.
  const formIdentity = (f) => {
    if (!isDeclaredFormOn(f)) return null;
    const key = formLayoutKey(f);
    const m = opts.managedManifest;
    if (!m || !Array.isArray(m.groups)) return null;
    const open = openBindingIn(m.pending, 'form', key) || openBindingIn(m.invalid, 'form', key);
    if (open) return { key, open: notSettledDetail(key, open) };
    const g = m.groups.find((x) => x && x.family === 'form' && x.key === key);
    if (!g) return null;
    const id = viewGuid(g.root && g.root.id);
    if (!id) return { key, open: `its managed binding (${key}) records no form id — unverified, not proven correct` };
    if (f.formId && viewGuid(f.formId) !== id) return { key, conflict: `its formId ${String(f.formId)} is not the form its managed binding (${key}) is bound to (${id}); correct or remove the formId` };
    return { key, id, by: `the form its managed binding (${key}) is bound to (${id})` };
  };
  // The bound row of a declared form (formIdentity `who` with an id), read by that id alone. Answers the id when the row answered IS
  // that id, on the form's table, of the form's type; null when nothing answers (the form is not there); and throws, with the reason
  // as its message, when the read fails or its answer cannot identify the row. Its display name is not compared: a bound form a maker
  // renamed is still the form (the build's own oracle checks root, table and type, not the name), which is why this is not
  // resolveExistingFormId with the bound id as a pin — that holds a pin to its name too. Never followed by a read by name.
  // The answer, e.g. [{ formid: '<guid>', objecttypecode: 'contoso_item', type: 2 }]; `type` is the systemform type code
  // (https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/systemform#type-choicesoptions), which a
  // reader may give as a number or a numeric string.
  const readBoundFormId = async (f, who) => {
    let rows;
    try {
      rows = await read.queryRecords('systemform', { select: ['formid', 'objecttypecode', 'type'], filter: `formid eq ${who.id}`, top: 1 });
    } catch (e) {
      throw new Error(`its bound form ${who.id} could not be read: ${String((e && e.message) || e)}`);
    }
    if (Array.isArray(rows) && rows.length === 0) return null;
    const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
    if (!row || typeof row !== 'object') throw new Error(`its bound form ${who.id} could not be identified: the read did not return one form row`);
    if (viewGuid(row.formid) !== who.id) throw new Error(`the read of its bound form ${who.id} answered another row; a form of the same name is not taken in its place`);
    if (row.objecttypecode == null || row.objecttypecode === '' || row.type == null || row.type === '') throw new Error(`its bound form ${who.id} was read without its table or type`);
    const table = String(f.entity).toLowerCase();
    if (String(row.objecttypecode).toLowerCase() !== table) throw new Error(`its bound form ${who.id} belongs to table '${row.objecttypecode}', not '${table}'`);
    const formType = f.formType || 'Main';
    const want = FORM_TYPE_CODE[formType];
    if (Number(row.type) !== want) throw new Error(`its bound form ${who.id} is a type-${row.type} form, not the declared ${formType} form (type ${want})`);
    return who.id;
  };
  // The content checks of one view against one savedquery row: the column, filter and sort checks the ordinary route reports, in
  // that order, as { kind, present, detail, unknown }. `unknown` marks a failure that is only that the content could not be read,
  // or that a label's options could not be (the deployed value may be the one the failed read would have named) — no contradiction
  // of the declaration. The distinct-row proof of a same-named group (below) takes a row as possible for a declaration when no check
  // fails other than unknowingly. A declaration's labels and expectations are prepared once a pass (by its position in views[]), and
  // a row's fetchxml is parsed once, so a group's graph costs no request per edge and choice metadata stays one read per table.
  const viewExpectations = new Map();
  const expectationsOf = (v, ordinal) => {
    if (!viewExpectations.has(ordinal)) {
      viewExpectations.set(ordinal, (async () => {
        const labels = readChoices && hasLabelUses(spec, v) ? await resolveViewFilterLabels(spec, [v], { read: readChoices }) : null;
        return { labels, expected: expectedViewFetchParts(spec, v, labels) };
      })());
    }
    return viewExpectations.get(ordinal);
  };
  const parsedFetch = new WeakMap();
  const fetchOf = (row) => {
    if (!parsedFetch.has(row)) parsedFetch.set(row, parseFetchXml(row.fetchxml));
    return parsedFetch.get(row);
  };
  const viewContentChecks = async (v, ordinal, row) => {
    const out = [];
    const push = (kind, present, detail, unknown = false) => out.push({ kind, present: !!present, detail, unknown });
    const specCols = specViewColumnNames(v);
    if (row.layoutxml && specCols.length) {
      // Deployed column set from the saved view's layoutxml (<cell name="…"/> per column). We require
      // spec columns ⊆ deployed columns (NOT set-equality): a deployed EXTRA column (default-view
      // enrichment, or a maker's manual add) is fine; a MISSING spec column is the divergence we flag.
      const deployed = new Set(layoutColumnNames(row.layoutxml));
      const missingCols = specCols.filter((c) => !deployed.has(c));
      push('view-columns', missingCols.length === 0, missingCols.length ? `missing column(s): ${missingCols.join(', ')}` : '');
    }
    if (!Object.prototype.hasOwnProperty.call(row, 'fetchxml')) return out;
    const { labels, expected } = await expectationsOf(v, ordinal);
    // A label no option answers to cannot be proven deployed — and a deployed value equal to the label's own
    // text is the very defect — so it is reported by name, with the labels that are valid, instead.
    const unresolved = labels ? labels.problems : [];
    // A label whose option metadata could not be READ is not resolved either: what the expectation below holds
    // for it is only the build's fallback (the spec's numbering, or the label as written), which a deployed
    // value from the environment may rightly differ from. Where a different value is deployed, that is reported
    // as UNRESOLVED, with the reason — never as a missing filter, which would call a correct view wrong because
    // a read failed. Where the fallback IS deployed, it was right, and it verifies; and where the view carries
    // no condition on the attribute at all, the filter is missing, and is reported as missing.
    // Keyed `<attribute>|<value>` — the identity a deployed condition is compared by.
    const guesses = new Map((labels ? labels.inconclusive : []).map((p) => [`${p.attr}|${p.assumed}`, p]));
    // Dataverse stores savedquery.fetchxml as the authoritative query content for a system view, so
    // the verifier proves the DEPLOYED predicates/orders rather than trusting the build's intended
    // view definition. Subset semantics are deliberate: Dataverse may add platform-owned predicates
    // that the App Spec never authored, and those must not block a good app.
    // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/savedquery
    if (!row.fetchxml && (expected.conditions.length || expected.orders.length || unresolved.length)) {
      if (expected.conditions.length || unresolved.length) push('view-filters', false, [...unresolved.map(describeProblem), ...(expected.conditions.length ? ['could not read deployed savedquery.fetchxml to prove authored filters'] : [])].join(' | '), unresolved.length === 0);
      if (expected.orders.length) push('view-sort', false, 'could not read deployed savedquery.fetchxml to prove authored sort', true);
      return out;
    }
    const actual = fetchOf(row);
    if (expected.conditions.length || unresolved.length) {
      const absent = expected.conditions.filter((want) => !actual.conditions.some((got) => conditionMatches(want, got)));
      // An absent condition is only UNRESOLVED where the view carries SOME condition on that attribute with that
      // operator — a value that may be the one the failed read would have named. A view with no such condition
      // at all is missing the filter, whatever the options are, and says so.
      const unresolvable = (c) => guesses.has(`${c.attribute}|${c.value}`)
        && actual.conditions.some((got) => got.attribute === c.attribute && got.operator === c.operator);
      const guessed = absent.filter(unresolvable);
      const missing = absent.filter((c) => !unresolvable(c));
      const notes = [
        ...unresolved.map(describeProblem),
        ...[...new Set(guessed.map((c) => guesses.get(`${c.attribute}|${c.value}`)))].map(describeProblem),
        ...(missing.length ? [`missing filter(s): ${missing.map(formatCondition).join('; ')}`] : []),
      ];
      push('view-filters', notes.length === 0, notes.join(' | '), unresolved.length === 0 && missing.length === 0);
    }
    if (expected.orders.length) {
      // Sort PRECEDENCE is the whole point of a sort, so membership is not enough: a deployed
      // `[name asc, createdon desc]` would satisfy an authored `[createdon desc, name asc]` under a
      // per-order `some(...)`, even though the two views return rows in different orders.
      //
      // Authored orders must therefore appear as an ordered SUBSEQUENCE of the deployed ones.
      // Extra platform-owned orders are still tolerated (same subset rule as the filters above),
      // but the authored ones may not be reordered relative to each other.
      let ei = 0;
      for (const got of actual.orders) {
        if (ei < expected.orders.length && orderMatches(expected.orders[ei], got)) ei++;
      }
      const satisfied = ei === expected.orders.length;
      const absent = expected.orders.filter((want) => !actual.orders.some((got) => orderMatches(want, got)));
      push('view-sort', satisfied, satisfied ? ''
        : absent.length
          ? `missing sort(s): ${absent.map(formatOrder).join('; ')}`
          : `deployed sort order does not match the authored precedence ${expected.orders.map(formatOrder).join(', ')} (deployed: ${actual.orders.map(formatOrder).join(', ')})`);
    }
    return out;
  };
  // Two views of one name on one table are told apart in what fails by their keys; every other view reports as before.
  const keyedDetail = (v, present, detail) => {
    const namesakeKey = keyedNamesake(v) ? declaredViewKey(v) : '';
    return namesakeKey && !present ? `${detail ? `${detail} ` : ''}(view key ${namesakeKey})` : detail;
  };
  // One view, found by its binding, its pin, or its name, as above, and held to its declaration. The route of every view outside a
  // same-named declared group, and of a group's bound and pinned members.
  const verifyViewByRoute = async ({ add: addCheck, unverified }, v, ordinal) => {
    const viewName = `${String(v.entity).toLowerCase()}.${v.name}`;
    const namesakeKey = keyedNamesake(v) ? declaredViewKey(v) : '';
    const add = (kind, name, present, detail) => addCheck(kind, name, present, keyedDetail(v, present, detail));
    const who = viewIdentity(v);
    if (who && who.open) { unverified.push(`view:${viewName} (${who.open})`); return; }
    if (who && who.conflict) { add('view', viewName, false, who.conflict); return; }
    // Also select layoutxml so a CONTENT check can catch a spec column the view does not carry (an
    // added or renamed column that never landed would otherwise pass an existence-only verify). It
    // cannot catch a column REMOVED from the spec: reconcileView is additive-union, so the column stays
    // deployed, and an extra deployed column is deliberately not a failure (see below). Best-effort: the
    // column check only runs when the deployed row actually carries layoutxml.
    let rows = [];
    let readError = null;
    try {
      rows = who
        ? await read.queryRecords('savedquery', { select: ['savedqueryid', 'returnedtypecode', 'layoutxml', 'fetchxml'], filter: `savedqueryid eq ${who.id}`, top: 1 })
        : await read.queryRecords('savedquery', { select: ['savedqueryid', 'layoutxml', 'fetchxml'], filter: `returnedtypecode eq '${String(v.entity).toLowerCase()}' and name eq '${odataLit(v.name)}'`, top: 1 });
    } catch (error) {
      readError = error;
    }
    let row = rows && rows[0];
    // Read by id, the row is the view only when it IS that id (a reader that did not apply the filter answers another row), on the
    // view's own table where the row says which.
    if (who && row && (viewGuid(row.savedqueryid) !== who.id || (row.returnedtypecode != null && String(row.returnedtypecode).toLowerCase() !== String(v.entity).toLowerCase()))) row = undefined;
    add('view', viewName, row, readError ? String(readError.message || readError) : who && !row ? `${who.by} was not found on its table; a view of the same name is not taken in its place` : '');
    if (row && !who && namesakeKey) {
      unverified.push(`view-content:${viewName} (several views on ${String(v.entity).toLowerCase()} have this name, and this one (${namesakeKey}) has neither a managed binding nor a viewId, so which of the rows it is cannot be told)`);
      return;
    }
    if (row) for (const c of await viewContentChecks(v, ordinal, row)) add(c.kind, viewName, c.present, c.detail);
  };

  // #845: two or more DECLARED views that share one name on one table under distinct keys (engine/features/views/assignment.js
  // declaredViewGroups) each need a row of their own, and a read by the name answers one row for all of them. So a group that is not
  // wholly bound or pinned is proven as a group, once, by its first member's task (a promise every member, and the sub-grid check,
  // awaits — it reads only for itself, so it never waits on a task queued behind it):
  //   1. who owns which savedqueryid, settled once for the whole pass before any group reads: every declaration's binding and pin,
  //      both ids of a binding its pin contradicts, the manifest's view roots, and — under createIdentity "stable-v1" — the id the
  //      build would create each unidentified member of EVERY such group at (creates-stable-build.js stableViewIdentityFor, loaded
  //      only here). Two owners of one id that concern the group fail it before any read; a group
  //      whose members are all bound, pinned or unsettled, with no such conflict, keeps the route above, request for request;
  //   2. bound and pinned members are read and checked by their ids, as above; a stable id is read the same way and, when its row
  //      is there, is that member's row — when the read is complete and empty, the member has no row of its own yet;
  //   3. the rest are matched, all in one paginated read of the name, onto distinct rows nobody owns (matchDistinctRows). A matching
  //      proves that distinct rows exist and could hold those declarations — never which row is whose — so each is reported present
  //      with a `note` saying so, and its content as unverified; too few rows, or content no one-to-one assignment can satisfy,
  //      fails the group. An unsettled binding or a stable id that cannot be computed in the group leaves the rest unverified.
  // Every member reports into its own buffer, in spec order; what concerns the group is reported once, after its first member's own.
  const viewEntries = (spec.views || []).map((v, ordinal) => (v && v.entity != null && v.name != null
    ? { ordinal, declared: isDeclaredView(v), table: String(v.entity), name: String(v.name), key: isDeclaredView(v) ? declaredViewKey(v) : '' }
    : null));
  const viewGroupOf = declaredViewGroups(viewEntries);
  const quoted = (s) => JSON.stringify(String(s));
  const notAttributed = 'no managed binding, viewId or observed stable id identifies its row';
  // The stable id is derived from the spec alone, once per declaration a pass, and only for one no binding or pin identifies. A
  // derivation that throws is reported as unverified with its reason, never answered by a name read.
  let stableViewIdentityFor = null;
  const stableIds = new Map();
  const stableIdOf = (v, ordinal) => {
    if (!stableIds.has(ordinal)) {
      let answer;
      try {
        if (!stableViewIdentityFor) ({ stableViewIdentityFor } = require('./creates-stable-build.js'));
        const found = stableViewIdentityFor(spec, v);
        answer = { id: found ? found.id : '' };
      } catch (error) {
        answer = { error: String((error && error.message) || error) };
      }
      stableIds.set(ordinal, answer);
    }
    return stableIds.get(ordinal);
  };
  // One owner ledger for the whole pass, frozen before any group reads or matches: a row one group's declaration owns — by its
  // binding, its pin, or (under createIdentity) the stable id it was assigned, whether or not a row is there yet — is no other
  // group's witness, and two groups selecting one id are a conflict in both. A ledger per group saw only its own members' stable
  // ids, so a second group could take the first group's stable row (renamed to the second group's name, which an authoritative row
  // may be) as an anonymous witness, or select the very same id (an implicit `<table>/<name>` key and an explicit key that derive
  // one id), and both groups passed on one row (#845). Stable ids are derived only for the members of eligible groups that neither
  // a binding nor a pin identifies: a unique-name view keeps its old route, and an id a bound or pinned view would only be created
  // at is not its row.
  let passLedger = null;
  const viewPassLedger = () => {
    if (passLedger) return passLedger;
    const views = spec.views || [];
    const whoOf = new Map();
    const identityOf = (ordinal) => {
      if (!whoOf.has(ordinal)) whoOf.set(ordinal, viewIdentity(views[ordinal]));
      return whoOf.get(ordinal);
    };
    const ledger = createOwnerLedger();
    const ordinalOfKey = new Map();
    views.forEach((v, ordinal) => {
      if (!isDeclaredView(v)) return;
      const key = declaredViewKey(v);
      if (!ordinalOfKey.has(key)) ordinalOfKey.set(key, ordinal);
      const who = identityOf(ordinal);
      if (who && who.id) ledger.claim(who.id, { ordinal, key, source: who.source });
      // A binding its pin contradicts is the declaration's own failure, reported as it always was: its bound row is its claim, and
      // the row its pin names is kept out of every witness without becoming a second claim on whoever else holds it.
      if (who && who.conflict && who.ids) {
        ledger.reserve(who.ids[0]);
        ledger.claim(who.ids[1], { ordinal, key, source: 'managed binding' });
      }
    });
    // The manifest's view roots: the same owner as the declaration of that key, else a row bound to a key the spec no longer
    // declares — still not a namesake's to be matched onto. A pending entry carries a root only when its reader attached one.
    const m = opts.managedManifest;
    const ownerOf = (key, source) => (ordinalOfKey.has(key) ? { ordinal: ordinalOfKey.get(key), key, source } : { key, source });
    if (m && Array.isArray(m.groups)) for (const g of m.groups) if (g && g.family === 'view' && g.root) ledger.claim(g.root.id, ownerOf(g.key, 'managed binding'));
    if (m && Array.isArray(m.pending)) for (const p of m.pending) if (p && p.family === 'view' && p.root) ledger.claim(p.root.id, ownerOf(p.key, 'pending managed binding'));
    // Every eligible group's unidentified members, in spec order, before any group is run: a preferred id stays claimed for the
    // pass even when its read later answers that no row is there, so no group can match a row onto it.
    const stable = new Map();
    if (Object.prototype.hasOwnProperty.call(spec, 'createIdentity')) {
      views.forEach((v, ordinal) => {
        if (!viewGroupOf.has(ordinal) || identityOf(ordinal)) return;
        const s = stableIdOf(v, ordinal);
        stable.set(ordinal, s);
        if (!s.error && s.id) ledger.claim(s.id, { ordinal, key: declaredViewKey(v), source: 'stable id' });
      });
    }
    passLedger = { ledger, identityOf, stable };
    return passLedger;
  };
  const viewGroupPlans = new Map();
  const viewGroupPlan = (group) => {
    if (viewGroupPlans.has(group)) return viewGroupPlans.get(group);
    const views = spec.views || [];
    const { ledger, identityOf, stable } = viewPassLedger();
    const inGroup = new Set(group.members.map((e) => e.ordinal));
    const members = group.members.map((e) => {
      const v = views[e.ordinal];
      const mem = { ordinal: e.ordinal, key: e.key, v, label: `${String(v.entity).toLowerCase()}.${v.name}`, who: identityOf(e.ordinal) };
      const s = stable.get(e.ordinal);
      if (s && s.error) mem.deriveError = s.error;
      else if (s && s.id) mem.preferred = s.id;
      return mem;
    });
    const conflicts = ledger.conflicts((o) => inGroup.has(o.ordinal));
    const plan = { group, members, ledger, conflicts, fast: conflicts.length === 0 && members.every((mem) => !!mem.who) };
    viewGroupPlans.set(group, plan);
    return plan;
  };
  const viewGroupRuns = new Map();
  const viewGroupResult = (group) => {
    if (!viewGroupRuns.has(group)) viewGroupRuns.set(group, runViewGroup(viewGroupPlan(group)));
    return viewGroupRuns.get(group);
  };
  const newViewSink = () => {
    const sink = { checks: [], unverified: [] };
    sink.add = (kind, name, present, detail, note) => sink.checks.push({ kind, name, present: !!present, detail: detail || '', ...(note ? { note } : {}) });
    return sink;
  };
  // Answers { sinks: ordinal -> what that member reports, groupSink: what the group reports, first, identity: ordinal -> the
  // identity a sub-grid may take (viewIdentity's shape: { key, id, by } or { key, open }) }.
  const runViewGroup = async ({ group, members, ledger, conflicts }) => {
    const sinks = new Map(members.map((mem) => [mem.ordinal, newViewSink()]));
    const sinkOf = (mem) => sinks.get(mem.ordinal);
    const groupSink = newViewSink();
    const identity = new Map();
    const first = members[0];
    const done = () => ({ sinks, groupSink, identity, first: first.ordinal });
    const table = group.table;
    const name = first.v.name;
    for (const mem of members) {
      if (mem.who && mem.who.open) {
        sinkOf(mem).unverified.push(`view:${mem.label} (${mem.who.open})`);
        identity.set(mem.ordinal, mem.who);
      } else if (mem.who && mem.who.conflict) {
        sinkOf(mem).add('view', mem.label, false, keyedDetail(mem.v, false, mem.who.conflict));
        identity.set(mem.ordinal, mem.who);
      } else if (mem.deriveError) {
        const why = `its stable id could not be computed: ${mem.deriveError}`;
        sinkOf(mem).unverified.push(`view:${mem.label} (view key ${quoted(mem.key)}: ${why} — unverified, not proven correct)`);
        identity.set(mem.ordinal, { key: mem.key, open: why });
      }
    }
    if (conflicts.length) {
      const text = conflicts.map((c) => `identity conflict: savedquery ${c.id} is claimed by view keys ${c.owners.map((o) => `${quoted(o.key)} (${o.source})`).join(', ')}; each declaration needs a row of its own`).join(' | ');
      groupSink.add('view', first.label, false, text);
      for (const mem of members) identity.set(mem.ordinal, { key: mem.key, open: text });
      return done();
    }
    for (const mem of members) {
      if (!mem.who || !mem.who.id) continue;
      await verifyViewByRoute(sinkOf(mem), mem.v, mem.ordinal);
      identity.set(mem.ordinal, mem.who);
    }
    const residual = [];
    for (const mem of members) {
      if (mem.who || mem.deriveError) continue;
      if (!mem.preferred) { residual.push(mem); continue; }
      // The row at the stable id, read as a bound row is. Only a complete, empty answer says it is not there; anything else that
      // does not answer as that id on the view's table is a read that failed, never a reason to take a row of the name instead.
      let rows;
      let failure = '';
      try {
        rows = await read.queryRecords('savedquery', { select: ['savedqueryid', 'returnedtypecode', 'layoutxml', 'fetchxml'], filter: `savedqueryid eq ${mem.preferred}`, top: 1 });
      } catch (error) {
        failure = String((error && error.message) || error);
      }
      let row = null;
      if (!failure) {
        if (!Array.isArray(rows)) failure = 'the read did not return a list of rows';
        else if (rows.length === 0) {
          if (hasMoreOf(rows) !== true) { residual.push(mem); continue; }
          failure = 'the read answered no row but reported more';
        } else if (!rows[0] || typeof rows[0] !== 'object') failure = 'the read did not return a view row';
        else if (normalizeGuid(rows[0].savedqueryid) !== mem.preferred) failure = `the read answered another row (${String(rows[0].savedqueryid)})`;
        else if (typeof rows[0].returnedtypecode !== 'string' || !rows[0].returnedtypecode) failure = 'the row was read without its table';
        else if (rows[0].returnedtypecode.toLowerCase() !== table) failure = `the row belongs to table '${rows[0].returnedtypecode}', not '${table}'`;
        else row = rows[0];
      }
      if (!row) {
        const text = `the view at its stable id ${mem.preferred} could not be read: ${failure}; a view of the same name is not taken in its place`;
        sinkOf(mem).add('view', mem.label, false, keyedDetail(mem.v, false, text));
        identity.set(mem.ordinal, { key: mem.key, open: `the view at its stable id ${mem.preferred} could not be read: ${failure}` });
        continue;
      }
      sinkOf(mem).add('view', mem.label, true, '');
      for (const c of await viewContentChecks(mem.v, mem.ordinal, row)) sinkOf(mem).add(c.kind, mem.label, c.present, keyedDetail(mem.v, c.present, c.detail));
      identity.set(mem.ordinal, { key: mem.key, id: mem.preferred, by: `the view at its stable id (${mem.preferred})`, source: 'stable id' });
    }
    if (!residual.length) return done();
    const keysOf = (list) => list.map((mem) => quoted(mem.key)).join(', ');
    const blocker = members.some((mem) => mem.who && mem.who.open) ? 'another declaration\'s managed binding is unsettled'
      : members.some((mem) => mem.deriveError) ? 'another declaration\'s stable identity is unresolved' : '';
    if (blocker) {
      for (const mem of residual) {
        sinkOf(mem).unverified.push(`view:${mem.label} (view key ${quoted(mem.key)}: ${blocker}, so a distinct-row assignment is not proven)`);
        identity.set(mem.ordinal, { key: mem.key, open: `${blocker}, so a distinct-row assignment is not proven` });
      }
      return done();
    }
    // Every row of the name, not the first: `hasMore` is read from the array the SDK returned, before anything copies it.
    let answer;
    let readFailure = '';
    try {
      answer = await read.queryRecords('savedquery', { select: ['savedqueryid', 'returnedtypecode', 'name', 'layoutxml', 'fetchxml'], filter: `returnedtypecode eq '${odataLit(table)}' and name eq '${odataLit(name)}'`, paginate: true });
      if (!Array.isArray(answer)) readFailure = 'the read did not return a list of rows';
    } catch (error) {
      readFailure = String((error && error.message) || error);
    }
    const failGroup = (kind, text) => {
      groupSink.add(kind, first.label, false, text);
      for (const mem of residual) identity.set(mem.ordinal, { key: mem.key, open: text });
    };
    if (readFailure) {
      failGroup('view', `the rows named ${quoted(name)} on ${table} could not be read: ${readFailure}; a distinct row for each declaration is not proven`);
      return done();
    }
    const inventory = viewCandidates(answer, { table, name, hasMore: hasMoreOf(answer) });
    const free = inventory.candidates.filter((c) => !ledger.has(c.id));
    if (free.length < residual.length) {
      failGroup('view', inventory.complete
        ? `only ${free.length} distinct unclaimed row(s) named ${quoted(name)} on ${table} were read for ${residual.length} declared view(s) (keys: ${keysOf(residual)}); each declaration needs a row of its own`
        : `a distinct row for each of the ${residual.length} declarations (keys: ${keysOf(residual)}) is not proven: the read identified only ${free.length} unclaimed row(s); ${inventory.reasons.join('; ')}`);
      return done();
    }
    for (const mem of residual) {
      sinkOf(mem).add('view', mem.label, true, '', `present only: a distinct row is available, but view key ${quoted(mem.key)} is not attributed to a row`);
      identity.set(mem.ordinal, { key: mem.key, open: notAttributed });
    }
    const edges = [];
    for (const mem of residual) {
      const ok = [];
      for (let r = 0; r < free.length; r++) {
        const checks = await viewContentChecks(mem.v, mem.ordinal, free[r].row);
        if (!checks.some((c) => !c.present && !c.unknown)) ok.push(r);
      }
      edges.push(ok);
    }
    const matched = matchDistinctRows(residual.length, edges);
    const incomplete = inventory.complete ? '' : '; the candidate read was incomplete; additional rows may exist';
    const undecided = !matched.covered && !inventory.complete ? '; a content assignment cannot be decided from this incomplete read' : '';
    const deficient = !matched.covered && inventory.complete ? new Set(matched.deficient.left) : new Set();
    if (deficient.size) {
      const short = matched.deficient.left.map((l) => residual[l]);
      groupSink.add('view-content', first.label, false, `only ${matched.deficient.right.length} distinct unclaimed row(s) can satisfy the ${short.length} declarations with keys ${keysOf(short)}; no one-to-one content assignment exists`);
    }
    residual.forEach((mem, l) => {
      if (deficient.has(l)) return;
      sinkOf(mem).unverified.push(`view-content:${mem.label} (view key ${quoted(mem.key)}: ${notAttributed}; content is not proven for this key${incomplete}${undecided})`);
    });
    return done();
  };
  plan.each(spec.views || [], async (buffers, views, index) => {
    for (const v of views) {
      const group = viewGroupOf.get(index);
      if (!group || viewGroupPlan(group).fast) { await verifyViewByRoute(buffers, v, index); continue; }
      const result = await viewGroupResult(group);
      for (const sink of index === result.first ? [result.sinks.get(index), result.groupSink] : [result.sinks.get(index)]) {
        buffers.checks.push(...sink.checks);
        buffers.unverified.push(...sink.unverified);
      }
    }
  });
  // The identity a sub-grid's view is taken by (resolveSubgridView): viewIdentity's, except for a member of a group proven as a
  // group, whose identity is what that proof found — its binding, pin or observed stable id, else the reason it has none. A
  // witnessed row is never one: a sub-grid's target is compared only with a row its declaration owns.
  const subgridViewIdentity = async (target) => {
    const ordinal = (spec.views || []).indexOf(target);
    const group = viewGroupOf.get(ordinal);
    if (!group || viewGroupPlan(group).fast) return viewIdentity(target);
    const found = (await viewGroupResult(group)).identity.get(ordinal);
    return found || { key: declaredViewKey(target), open: notAttributed };
  };
  // CHARTS — presence, then content. A chart is found, then held to what the spec says it is (engine/features/charts/verify.js chartContentChecks):
  // its type, the query it draws (table, group-by column, measure), and the description and title the build owns. A chart that exists
  // with another type, grouping, measure or an added filter used to pass on its name alone.
  //
  // Which row is the chart: a DECLARED chart (charts[].reconcile "declared") that the managed bindings of this workspace
  // (`opts.managedManifest`) bind is the bound row, read by its id — the build resolves it so, and a namesake made since is not it. A
  // bound row that is gone is missing; the name is not asked in its place. A group with an attempt still pending, a stored record
  // that is not usable, or a store that cannot be read at all (openBindingIn), proves nothing about the chart: it is unverified (its
  // managed listing says why). Every other chart is found by its name on its table, as before; two charts of that name are not told
  // apart, so the chart is present but its content unverified.
  //
  // The content columns are read only for the comparison; a reader that answers without them (the eval's synthesized reader answers
  // ids) has its charts checked for presence, and their content named unverified — a row's presence never stands in for what it holds.
  const chartGuid = (g) => String(g || '').trim().toLowerCase().replace(/^\{|\}$/g, '');
  const chartSelect = ['savedqueryvisualizationid', 'primaryentitytypecode', 'name', 'description', 'datadescription', 'presentationdescription'];
  const chartBinding = (ch) => {
    const m = opts.managedManifest;
    if (!m || !Array.isArray(m.groups) || !isDeclaredChart(ch)) return null;
    const key = declaredChartKey(ch);
    const open = openBindingIn(m.pending, 'chart', key) || openBindingIn(m.invalid, 'chart', key);
    if (open) return { key, open: notSettledDetail(key, open) };
    const g = m.groups.find((x) => x && x.family === 'chart' && x.key === key);
    if (!g) return null;
    const id = chartGuid(g.root && g.root.id);
    if (!id) return { key, open: `its managed binding (${key}) records no chart id — unverified, not proven correct` };
    return { key, id };
  };
  plan.each(spec.charts || [], async ({ add, unverified }, charts) => {
  for (const ch of charts) {
    const entity = String(ch.entity).toLowerCase();
    const bound = chartBinding(ch);
    if (bound && bound.open) { unverified.push(`chart:${ch.name} (${bound.open})`); continue; }
    let row;
    let ambiguous = false;
    if (bound) {
      const rows = await read.queryRecords('savedqueryvisualization', { select: chartSelect, filter: `savedqueryvisualizationid eq ${bound.id}`, top: 1 });
      const got = rows && rows[0];
      // Present only when the row answered IS the bound row, on the chart's table where the row says which.
      const sameTable = !got || got.primaryentitytypecode == null || String(got.primaryentitytypecode).toLowerCase() === entity;
      if (!got || chartGuid(got.savedqueryvisualizationid) !== bound.id || !sameTable) {
        add('chart', ch.name, false, `the chart its managed binding (${bound.key}) is bound to (${bound.id}) was not found${got && !sameTable ? ' on its table' : ''}; a chart of the same name is not taken in its place`);
        continue;
      }
      row = got;
    } else {
      const rows = await read.queryRecords('savedqueryvisualization', { select: chartSelect, filter: `primaryentitytypecode eq '${entity}' and name eq '${odataLit(ch.name)}'`, top: 2 });
      const list = Array.isArray(rows) ? rows : [];
      // A row that says it is on another table is not this chart (a reader that did not apply the table filter).
      const onTable = list.filter((r) => r && (r.primaryentitytypecode == null || String(r.primaryentitytypecode).toLowerCase() === entity));
      row = onTable[0];
      ambiguous = new Set(onTable.map((r) => chartGuid(r.savedqueryvisualizationid)).filter(Boolean)).size > 1;
    }
    add('chart', ch.name, row);
    if (!row) continue;
    if (ambiguous) {
      unverified.push(`chart-data:${ch.name} (several charts on ${entity} have this name, so which one the spec describes is not known)`);
      continue;
    }
    const content = chartContentChecks(ch, row, ch.name);
    for (const c of content.checks) add(c.kind, c.name, c.present, c.detail);
    unverified.push(...content.unverified);
  }
  });
  // DASHBOARDS — existence, then that every deployed chart tile is internally consistent (#586 item 3).
  // A chart tile names a table (`TargetEntityType`), a view and a chart. The platform accepts and
  // publishes a tile whose chart belongs to ANOTHER table, and two same-named charts on different
  // tables made the build produce exactly that — live, with the dashboard present and verify passing.
  // So a dashboard is proven only when each chart tile's view and chart both belong to its table.
  //
  // That is a check of the tiles the BUILD makes, so it holds native chart tiles only. A tile that is no native chart is skipped,
  // as it always was: the Assistant, an iframe, a web resource, and any custom control — a grid or a chart a custom control hosts
  // among them. The SDK types such a chart `chart`, as it does a native one (it used to type every custom-control tile as the
  // Assistant), but the App Spec cannot describe it and the build never writes or edits it, so the chart and view it carries are
  // not ones the spec declares: holding it to them failed a dashboard the build had left untouched. It is skipped, not listed
  // `unverified`, because that is for a check verify sets out to make and cannot decide, and this is one it never makes — the
  // same answer as before the SDK change. The classification is the download's (engine/features/dashboards/tiles.js), so the two agree.
  //
  // Existence is checked for every dashboard. The tile check needs `dashboardComponents` on the
  // reader (additive and reader-gated, like the other content checks); the CLI's reader supplies it.
  // Every read failure is reported as unverified, never as correct.
  const ownerTable = async (table, idColumn, entityColumn, id) => {
    if (!id) return undefined;
    try {
      const rows = await read.queryRecords(table, { select: [entityColumn], filter: `${idColumn} eq ${id}`, top: 1 });
      return rows && rows[0] ? String(rows[0][entityColumn] || '').toLowerCase() : null; // null = no such row
    } catch { return undefined; } // undefined = could not look
  };
  // Tile parameters carry braced GUIDs (`{…}`); a filter needs the bare, unquoted form.
  const bareGuid = (g) => { const s = String(g || '').replace(/[{}]/g, '').trim().toLowerCase(); return /^[0-9a-f-]{36}$/.test(s) ? s : ''; };
  // The dashboard this spec builds, by name → `{ id }`, or `{ id: null, detail }` when it is absent or
  // cannot be told apart. A name can also match another app's dashboard (names are not unique, and
  // Dataverse compares them ignoring case, most accents and trailing spaces), so with several matches
  // it is the one the app's solution holds — the one the build reuses (dashboardsInSolution,
  // dashboard-lookup.js). The dashboard check below and the sitemap subarea check both ask this, so the two
  // can never pick different dashboards: live, the subarea check took the first match, and a
  // same-named dashboard of another app sorted first and failed a correctly wired app. Memoized per
  // name, so each name is read once.
  const ownDashboards = new Map();
  // A downloaded dashboard's pinned id (dashboards[].dashboardId) is what the build binds first, so it
  // is what verify checks first — after a rename in the designer the name alone finds nothing.
  const pinByName = new Map((spec.dashboards || []).filter((d) => d && d.name && d.dashboardId).map((d) => [d.name, d.dashboardId]));
  const declaredPinNames = new Set([...declaredDashboardsByKey(spec).values()].filter((d) => d.name && d.dashboardId).map((d) => d.name));
  // A DECLARED dashboard (dashboards[].reconcile "declared", its build path on) that the managed bindings of this workspace
  // (`opts.managedManifest`) bind is identified by its binding, before its pin and its name: the build resolves it so
  // (committed root first), and keeps a maker's rename, so its spec name may find nothing, or a namesake made since. Every
  // check that asks ownDashboard (the dashboard check and its tile checks below, and the site map's dashboard subareas)
  // then reads the same row the managed check reads. A binding verify cannot use never falls back to the name: an
  // authored dashboardId that is not the bound row fails, and a group with an attempt still pending, a stored record
  // that is not usable, or a store that cannot be read at all (openBindingIn), is unverified (its managed listing says why).
  const boundByName = new Map();
  if (opts.managedManifest && Array.isArray(opts.managedManifest.groups)) {
    for (const [key, d] of declaredDashboardsByKey(spec)) {
      if (!d.name) continue;
      const open = openBindingIn(opts.managedManifest.pending, 'dashboard', key) || openBindingIn(opts.managedManifest.invalid, 'dashboard', key);
      if (open) {
        boundByName.set(d.name, { detail: notSettledDetail(key, open) });
        continue;
      }
      const g = opts.managedManifest.groups.find((x) => x && x.family === 'dashboard' && x.key === key);
      if (!g) continue;
      const bound = bareGuid(g.root && g.root.id);
      const pin = d.dashboardId === undefined ? '' : bareGuid(d.dashboardId);
      if (!bound) boundByName.set(d.name, { detail: `its managed binding (${key}) records no dashboard id — unverified, not proven correct` });
      else if (d.dashboardId !== undefined && pin !== bound) boundByName.set(d.name, { detail: `its dashboardId ${String(d.dashboardId)} is not the dashboard its managed binding (${key}) is bound to (${bound}); correct or remove the dashboardId` });
      else boundByName.set(d.name, { id: bound });
    }
  }
  const identifyDashboard = async (name) => {
    if (boundByName.has(name)) {
      const b = boundByName.get(name);
      if (!b.id) return { id: null, detail: b.detail };
      try {
        const row = await findPinnedDashboard(read, b.id);
        return row ? { id: row.id } : { id: null, detail: `the dashboard its managed binding is bound to (${b.id}) was not found` };
      } catch (e) {
        return { id: null, detail: `the dashboard its managed binding is bound to (${b.id}) could not be read (${(e && e.message) || e}) — unverified, not proven correct` };
      }
    }
    if (pinByName.has(name)) {
      try {
        const pinned = await findPinnedDashboard(read, pinByName.get(name));
        if (pinned) return { id: pinned.id };
      } catch (e) {
        return { id: null, detail: `its dashboardId could not be resolved (${(e && e.message) || e}) — unverified, not proven correct` };
      }
      // An unbound DECLARED dashboard is held to its dashboardId as the build holds it (the pin is resolved before any name
      // lookup there, and a pin that names no dashboard is refused, never replaced by a namesake). Its name is not evidence
      // that the pinned row exists: a downloaded declaration whose dashboard was deleted, with another made since under
      // its old name, would otherwise pass here. A legacy dashboard (or the build path off) keeps the name fallback.
      if (declaredPinNames.has(name)) {
        return { id: null, detail: `its dashboardId ${String(pinByName.get(name))} names no dashboard; a declared dashboard is held to its dashboardId and is never found by its name instead` };
      }
    }
    let rows = null;
    try {
      rows = await findDashboardsByName(read, name);
    } catch (e) {
      return { id: null, detail: `could not be read (${(e && e.message) || e}) — unverified, not proven correct` };
    }
    if (!rows || !rows.length) return { id: null, detail: '' };
    if (rows.length === 1) return { id: rows[0].id };
    let ours = null;
    let why = '';
    try {
      const members = await dashboardsInSolution(read, spec.solution && spec.solution.uniqueName, rows.map((r) => r.id));
      ours = members ? rows.filter((r) => members.has(String(r.id).replace(/[{}]/g, '').toLowerCase())) : null;
    } catch (e) {
      why = ` (${(e && e.message) || e})`;
    }
    if (ours && ours.length === 1) return { id: ours[0].id };
    const reason = ours === null
      ? `this app's solution cannot say which is its own${why}`
      : `${ours.length ? `${ours.length} of them are` : 'none of them is'} in this app's solution`;
    return { id: null, detail: `${rows.length} dashboards share this name and ${reason}, so the one this spec builds cannot be identified` };
  };
  const ownDashboard = (name) => {
    if (!ownDashboards.has(name)) ownDashboards.set(name, identifyDashboard(name));
    return ownDashboards.get(name);
  };
  plan.each(spec.dashboards || [], async ({ add }, dashboards) => {
  for (const d of dashboards) {
    if (!d || !d.name) continue;
    const own = await ownDashboard(d.name);
    if (!own.id) { add('dashboard', d.name, false, own.detail); continue; }
    const dashboardId = own.id;
    if (typeof read.dashboardComponents !== 'function') { add('dashboard', d.name, true); continue; }
    const problems = [];
    let components = null;
    try { components = await read.dashboardComponents(dashboardId); } catch (e) {
      problems.push(`its tiles could not be read (${(e && e.message) || e}) — unverified, not proven correct`);
    }
    for (const c of components || []) {
      if (!c || c.type !== 'chart' || hostsCustomControl(c)) continue;
      const p = c.parameters || {};
      const table = String(p.TargetEntityType || '').toLowerCase();
      const label = `chart tile '${c.name || '(unnamed)'}'`;
      const chartTable = await ownerTable('savedqueryvisualization', 'savedqueryvisualizationid', 'primaryentitytypecode', bareGuid(p.VisualizationId));
      const viewTable = await ownerTable('savedquery', 'savedqueryid', 'returnedtypecode', bareGuid(p.ViewId));
      if (chartTable === undefined || viewTable === undefined) {
        problems.push(`${label}: its chart or view could not be resolved — unverified, not proven correct`);
      } else if (chartTable !== table || viewTable !== table) {
        const wrong = [];
        if (chartTable !== table) wrong.push(`its chart ${chartTable ? `belongs to ${chartTable}` : 'does not exist'}`);
        if (viewTable !== table) wrong.push(`its view ${viewTable ? `belongs to ${viewTable}` : 'does not exist'}`);
        problems.push(`${label} shows ${table || '(no table)'}, but ${wrong.join(' and ')}`);
      }
    }
    add('dashboard', d.name, problems.length === 0, problems.join('; '));
  }
  });
  // One published systemform row feeds the default flag, the layout proof and the stored order.
  // formRow selects all of them. Memoized for THIS verify only: the reader is reused, and a later
  // verify must observe a row that changed in between (a recorded FormXML can be rewritten).
  const publishedFormP = new Map();
  const useCombinedFormRead = typeof read.formRow === 'function';
  const publishedForm = (entity, formId) => {
    const key = String(formId || '').toLowerCase();
    if (!publishedFormP.has(key)) publishedFormP.set(key, Promise.resolve().then(() => read.formRow(entity, formId)));
    return publishedFormP.get(key);
  };
  const readDefaultState = async (entity, formId) => {
    if (useCombinedFormRead) {
      const row = await publishedForm(entity, formId);
      return row ? { isDefault: row.isDefault === true } : null;
    }
    return read.formDefaultState(entity, formId);
  };
  const readFormXml = async (entity, formId) => {
    if (useCombinedFormRead) {
      const row = await publishedForm(entity, formId);
      return (row && row.formxml) || null;
    }
    return read.formTopology(entity, formId);
  };
  const canReadDefault = useCombinedFormRead || typeof read.formDefaultState === 'function';
  const resolvedMainFormsByIndex = [];
  const formsResolved = plan.each(spec.forms || [], async ({ add, unverified }, forms, formIndex) => {
  for (const f of forms) {
    const name = f.name || `${f.entity} form`;
    // A declared form is identified by its managed binding first (formIdentity): an unsettled one is unverified and read not at all,
    // a contradicting pin fails, and a bound one is read by its id alone. A declared form is never a default or ordered form
    // (formOrderSpecOf), so nothing below this concerns it.
    const who = formIdentity(f);
    if (who && who.open) { unverified.push(`form:${name} (${who.open})`); continue; }
    if (who && who.conflict) { add('form', name, false, who.conflict); continue; }
    if (who) {
      let bound = null;
      let detail = '';
      try { bound = await readBoundFormId(f, who); } catch (e) { detail = e.message; }
      add('form', name, !!bound, bound ? '' : detail || boundFormAbsent(who));
      continue;
    }
    // Resolve with the SAME identity the build reconcile uses — (entity, name, TYPE) or a validated pinned
    // formId (which checks the row's table/type/name) — so verify can't be fooled by a same-named sibling
    // of another type, a mismatched pin, or a residual (entity,type,name) collision. resolveExistingFormId
    // THROWS on a collision / bad pin → treat as NOT cleanly present (present:false surfaces the problem);
    // a not-yet-created table (MetadataCache 400) resolves to null → correctly reported missing.
    let id = null;
    try {
      id = await resolveExistingFormId(read, { entityLogicalName: String(f.entity).toLowerCase(), name, formType: f.formType, formId: f.formId });
    } catch { id = null; }
    add('form', name, id);
    const entityLogical = String(f.entity || '').toLowerCase();
    if (id && (declaredMainFormsByEntity.get(entityLogical) || []).includes(f)) {
      resolvedMainFormsByIndex[formIndex] = { entityLogical, form: f, name, id };
    }
    if (id && selectedDefaultForms.get(entityLogical) === f && canReadDefault) {
      let state = null;
      let readError = null;
      try { state = await readDefaultState(entityLogical, id); } catch (e) { readError = (e && e.message) || String(e); }
      // Default-form promotion is a stored systemform flag, not a property of the App Spec or the
      // build result. A form can exist with the right name/type while still not being the table's
      // default, so this proves the platform row the model-driven runtime uses.
      // See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/systemform
      const present = !!(state && state.isDefault === true);
      add('form-default', `${entityLogical}.${name}`, present, present ? '' :
        readError
          ? `could not read deployed systemform.isdefault: ${readError}`
          : `expected this Main form to be the table default, but deployed systemform.isdefault is ${state && state.isDefault === false ? 'false' : 'unreadable'}`);
    }
  }
  });
  // The forms that resolved as a declared Main form, per table, in the order the spec lists them — the
  // order the checks below report in — however the resolutions finished. They wait for every form's
  // resolution (`formsResolved`); tasks start in order, so those have all started by the time they ask.
  const resolvedMainForms = once(async () => {
    await formsResolved;
    const byEntity = new Map();
    for (const r of resolvedMainFormsByIndex) {
      if (!r) continue;
      if (!byEntity.has(r.entityLogical)) byEntity.set(r.entityLogical, []);
      byEntity.get(r.entityLogical).push({ form: r.form, name: r.name, id: r.id });
    }
    return byEntity;
  });
  if (canReadDefault) {
    plan.each([...selectedDefaultForms], async ({ add }, defaults) => {
    for (const [entityLogical, selected] of defaults) {
      const resolvedMainFormsByEntity = await resolvedMainForms();
      const selectedName = selected.name || `${selected.entity} form`;
      for (const sibling of resolvedMainFormsByEntity.get(entityLogical) || []) {
        if (sibling.form === selected) continue;
        let state = null;
        let readError = null;
        try { state = await readDefaultState(entityLogical, sibling.id); } catch (e) { readError = (e && e.message) || String(e); }
        const present = !!(state && state.isDefault !== true && !readError);
        add('form-default-unique', `${entityLogical}.${sibling.name}`, present, present ? '' :
          readError
            ? `could not read deployed systemform.isdefault: ${readError}`
            : state && state.isDefault === true
              ? `another spec-declared Main form is also default; expected only '${selectedName}' to be default`
              : 'could not prove this spec-declared Main form is not also default');
      }
    }
    });
  }

  // AB#6736948 — the Main Form Set order, for every table the build orders (engine/contract/form-order.js). Two
  // checks, because they answer different questions:
  //   form-order         what is STORED: each form's published <DisplayConditions Order>, which must
  //                      rise along the build's order. Independent of who runs verify.
  //   form-order-served  what the platform SERVES: the public RetrieveFilteredForms answer for the user
  //                      running verify. It sees what the stored check cannot — a form this spec does
  //                      not declare whose order puts it first — but only through that user's security
  //                      roles, so a form they may not open cannot be placed from their answer: that is
  //                      reported as not verifiable here, never as a pass.
  // Neither sees a user's remembered form (the one they last switched to), which opens first for them
  // while they may open it; it is per user and not configuration (references/app-spec-schema.md).
  if (useCombinedFormRead || typeof read.formTopology === 'function') {
    plan.each([...declaredMainFormsByEntity], async ({ add, environmentSkipped }, declaredMain) => {
    for (const [entityLogical, declared] of declaredMain) {
      if (!plannedMainFormSequence(orderSpec, entityLogical)) continue;
      const resolvedMainFormsByEntity = await resolvedMainForms();
      const resolved = resolvedMainFormsByEntity.get(entityLogical) || [];
      const idOf = new Map(resolved.map((r) => [r.form, r.id]));
      const nameOf = new Map(resolved.map((r) => [r.form, r.name]));
      // A form that did not resolve is already reported missing by its own check; its place cannot be.
      if (declared.some((f) => !idOf.get(f))) continue;
      const current = new Map();
      let readError = null;
      for (const f of declared) {
        try {
          current.set(f, displayConditionsOrder(await readFormXml(entityLogical, idOf.get(f))).order);
        } catch (e) {
          readError = `'${nameOf.get(f)}': ${(e && e.message) || e}`;
          break;
        }
      }
      const sequence = plannedMainFormSequence(orderSpec, entityLogical, current);
      const label = `${entityLogical}: ${sequence.map((f) => nameOf.get(f)).join(' > ')}`;
      if (readError) {
        add('form-order', label, false, `could not read the deployed form order (${readError})`);
        continue;
      }
      let problem = '';
      for (let i = 0; i < sequence.length && !problem; i += 1) {
        const o = current.get(sequence[i]);
        const prev = i > 0 ? current.get(sequence[i - 1]) : undefined;
        if (!Number.isFinite(o)) problem = `'${nameOf.get(sequence[i])}' has no form order in its published formxml`;
        else if (i > 0 && !(o > prev)) problem = `'${nameOf.get(sequence[i])}' (order ${o}) is not after '${nameOf.get(sequence[i - 1])}' (order ${prev})`;
      }
      add('form-order', label, !problem, problem ? `${problem} — build the spec again with --publish to put them in this order` : '');
      if (problem || typeof read.servedMainForms !== 'function') continue;

      let served = null;
      try { served = await read.servedMainForms(entityLogical); } catch (e) {
        add('form-order-served', entityLogical, false, `could not read the order the platform serves (RetrieveFilteredForms): ${(e && e.message) || e}`);
        continue;
      }
      const planned = sequence.map((f) => ({ name: nameOf.get(f), id: idOf.get(f) }));
      const cmp = compareServedOrder(planned, (served || []).map((s) => s.id));
      const first = planned[0].name;
      if (cmp.ok === null) {
        environmentSkipped.push(`form-order-served:${entityLogical} (the user running verify may not open '${first}' — check it as a user with that form's security roles)`);
      } else if (cmp.reason === 'order') {
        add('form-order-served', `${entityLogical} opens with '${first}'`, false, `'${cmp.before}' is served before '${cmp.after}' — build the spec again with --publish`);
      } else if (cmp.reason === 'ahead') {
        const ahead = (served || []).find((s) => String(s.id).replace(/[{}]/g, '').toLowerCase() === cmp.aheadId);
        const aheadName = (ahead && ahead.name) || cmp.aheadId;
        // The form served first can be one of this spec's declared forms (forms[].reconcile "declared"): formOrderSpecOf
        // leaves it out of the order the build sets, and validation refuses it in entities[].mainFormOrder, so the spec
        // remedy would fail. It is matched by its pinned formId or its name (a nameless form is "<entity> form", as
        // verify names it); a served row with no name and no pinned id cannot be matched, so it gets the neutral wording.
        const aheadNameLc = ahead && ahead.name ? String(ahead.name).toLowerCase() : null;
        const aheadDeclared = (spec.forms || []).some((f) => isDeclaredFormOn(f) && isMainForm(f)
          && String(f.entity || '').toLowerCase() === entityLogical
          && ((f.formId && String(f.formId).replace(/[{}]/g, '').toLowerCase() === cmp.aheadId)
            || (aheadNameLc !== null && String(f.name || `${f.entity} form`).toLowerCase() === aheadNameLc)));
        const what = aheadDeclared
          ? 'a declared form (forms[].reconcile "declared"), which is outside the form order the build sets'
          : aheadNameLc !== null ? 'a Main form this spec does not declare' : 'a Main form outside the form order the build sets';
        const remedy = aheadDeclared
          ? 'Move it down in Maker (Form settings > Form order)'
          : aheadNameLc !== null
            ? 'Move it down in Maker (Form settings > Form order), or declare it in forms[] and list it in entities[].mainFormOrder'
            : 'Move it down in Maker (Form settings > Form order)';
        add('form-order-served', `${entityLogical} opens with '${first}'`, false,
          `users without a remembered form open '${aheadName}' first: ${what}, whose form order is not after '${first}'. ${remedy}`);
      } else {
        add('form-order-served', `${entityLogical} opens with '${first}'`, true);
      }
    }
    });
  }

  // Relationships. A name on the child is not proof: a 1:N and an N:N between the same pair derive
  // the same schema name, and the second create used to be skipped. Match the endpoints the build
  // sends. Plain-string rows (older test doubles) stay name-only. A read failure stays an empty
  // list, which fails closed, same as before.
  plan.section(async ({ add }) => {
  if (typeof read.entityRelationships === 'function') {
    const prefix = spec.solution && spec.solution.publisherPrefix;
    const relCache = new Map();
    for (const r of spec.relationships || []) {
      if (!r || (r.type !== 'OneToMany' && r.type !== 'ManyToMany')) continue;
      const rawSchema = r.type === 'ManyToMany' ? manyToManySchemaName(r, prefix) : relationshipSchemaName(r, prefix);
      const schema = String(rawSchema).toLowerCase();
      // A 1:N lives on the referencing (child) entity; an N:N is symmetric — check entity1.
      const child = String((r.type === 'ManyToMany' ? (r.entity1 || r.entity2) : r.referencing) || '').toLowerCase();
      if (!child) continue;
      if (!relCache.has(child)) {
        let rows = [];
        try { rows = (await read.entityRelationships(child)) || []; } catch { rows = []; }
        relCache.set(child, rows);
      }
      const rows = relCache.get(child);
      const nameOnly = rows.length > 0 && rows.every((row) => typeof row === 'string');
      if (nameOnly) {
        add('relationship', schema, rows.some((n) => String(n).toLowerCase() === schema));
        continue;
      }
      const declared = Object.assign({}, r, { schemaName: rawSchema });
      const detailed = rows.filter((row) => row && typeof row === 'object');
      const named = (row) => String(row.schemaName || row.SchemaName || '').toLowerCase() === schema;
      if (detailed.some((row) => named(row) && sameRelationship(declared, row))) {
        add('relationship', schema, true);
        continue;
      }
      // A relationship is verified only when the answer states its whole identity (compareRelationship). One that leaves a part out
      // is neither verified nor shown to be another relationship, so the check FAILS and says what the answer lacked. It is not listed
      // `unverified`: that list leaves `ok` and the exit status as they were, and a relationship nobody identified must not read as a pass.
      const unproven = (verdict) => `exists, but ${describeIncomplete(verdict.missing)}, so verify cannot prove it is the declared ${describeRelationship(declared)}`;
      const nameHit = detailed.find(named);
      if (nameHit) {
        const verdict = compareRelationship(declared, nameHit);
        add('relationship', schema, false, verdict.state === 'incomplete' ? unproven(verdict) : `exists as ${describeRelationship(nameHit)}`);
        continue;
      }
      // The typed collection on this side cannot see a holder of the other type (a 1:N is not in
      // the parent's ManyToMany list). Ask the shared exact-name lookup so the failure names it.
      if (typeof read.relationshipHolder === 'function') {
        let holder = null;
        try {
          const candidates = r.type === 'ManyToMany' ? [r.entity1, r.entity2] : [r.referenced, r.referencing];
          holder = await read.relationshipHolder(rawSchema, candidates);
        } catch (e) {
          add('relationship', schema, false, `could not read the relationship that holds '${schema}' (${(e && e.message) || e})`);
          continue;
        }
        if (holder && holder.found === true) {
          const verdict = compareRelationship(declared, holder.holder);
          if (verdict.state === 'same') { add('relationship', schema, true); continue; }
          if (verdict.state === 'incomplete') { add('relationship', schema, false, unproven(verdict)); continue; }
          const declaredKind = r.type === 'ManyToMany' ? 'N:N' : '1:N';
          add('relationship', schema, false, `${schema} exists as ${describeRelationship(holder.holder)}, not as the declared ${declaredKind}`);
          continue;
        }
        if (holder && holder.found === null) {
          add('relationship', schema, false, `could not read the relationship that holds '${schema}'${holder.status ? ` (HTTP ${holder.status})` : ''}`);
          continue;
        }
      }
      add('relationship', schema, false);
    }
  }
  });

  // Form TOPOLOGY. Existence is not proof of shape: every wrong-layout defect this plugin has hit —
  // fields flattened into the first section, a duplicate tab appended on each rebuild, a relocated
  // field piled into an already-full row — deployed a form that EXISTS with the right name and type,
  // so verify reported an unqualified PASS while the layout was wrong.
  //
  // Scope is deliberately the AUTHORED subset, not an exact match: the engine appends sub-grid and
  // notes sections the spec never declares, and a maker may add their own. So this asserts that every
  // tab and section the author declared is present, and that every field lands in the section the
  // author put it in — and says nothing about containers it did not declare.
  //
  // Only EXPLICIT layouts are checked. An `auto` layout declares no shape to honour, so there is
  // nothing to verify beyond the field list the existing checks already cover.
  //
  // Fail-closed: when the formxml cannot be read the check is reported NOT present with the read
  // error, never skipped — "we could not look" must not read as "the layout is correct". That
  // applies to a MISSING READER CAPABILITY too: gating the whole oracle on
  // `typeof read.formTopology === 'function'` let a reader without it skip every layout check, so an
  // explicit form passed verify on identity and default checks alone with no layout proof at all.
  const canReadTopology = useCombinedFormRead || typeof read.formTopology === 'function';
  // The language the build wrote a STRING tab or section label in, which a label is held to (labelProblem). It is the build's own resolution
  // (resolveLanguageCode), whose first answer is the language the build was HANDED: `opts.preResolvedLanguageCode`, what its SDK was made for
  // and so what every label was written in, else `opts.languageCode`, its `--language-code` flag (the standalone verify takes the same flag);
  // then the spec's `languageCode`, then the organization's base language. A build run with the flag in an organization whose base language
  // is another one publishes its captions in the flag's language, so a verify that held them to the organization's called them missing.
  //
  // Known or not: the build stops rather than pick a language when it cannot read the organization, and here a picked language would pass as
  // evidence about what an existing deployment was written in — a guess that passes a stale caption as readily as it fails a
  // correct one. So when nothing answers, the string labels are reported `unverified` with the reason (`undetermined`), not held to a language.
  // `fromOrganization` says the language was inferred, not given, so a mismatch can tell the maker a build run with another one needs the flag.
  // Read once per pass, and only when a form authors a string label.
  //
  // A language that is known is not always one the form's READ can show (labelProblem says why): a label compared in a language no label of the
  // form is in is listed `unverified` too, whichever way the language was learnt — unless the translation export of the app's solution (below) can settle it.
  let authoringLanguageP;
  const authoringLanguage = () => authoringLanguageP || (authoringLanguageP = (async () => {
    let fromOrganization = false;
    let reason;
    const lcid = await resolveLanguageCode({
      provision: read && typeof read.queryRecords === 'function' ? { queryRecords: (...args) => { fromOrganization = true; return read.queryRecords(...args); } } : undefined,
      spec,
      languageCode: opts.preResolvedLanguageCode || opts.languageCode,
      undetermined: (why) => { reason = why; return null; },
    });
    return lcid ? { lcid, fromOrganization } : { reason };
  })());
  // The translation export of the app's solution: the one read that carries a tab's and a section's caption in EVERY provisioned language, where the form's own read carries the
  // languages the platform chooses to show (labelProblem). It is a request that takes seconds (7.5–11.2 s measured, for a solution of one table, and more as the solution grows),
  // so it is made only when some caption needs it — the settling step of the form loop, below, is the one place that asks — and once for the whole pass: every form's task awaits the same
  // promise. `reason` is why there is no export; a reader that cannot ask for one (`translationLabels` is optional, like the other reads) is treated as no export at all, with no reason
  // to give, so the captions are listed exactly as they were before an export was read.
  const solutionName = spec.solution && spec.solution.uniqueName;
  const canReadTranslations = typeof read.translationLabels === 'function' && typeof solutionName === 'string' && solutionName !== '';
  const translations = once(async () => {
    let answer;
    try {
      answer = await read.translationLabels(solutionName);
    } catch (e) {
      return { ok: false, reason: (e && e.message) || String(e) };
    }
    if (!answer || typeof answer !== 'object') return { ok: false, reason: 'the reader gave no answer' };
    if (answer.ok === false) return { ok: false, reason: typeof answer.reason === 'string' && answer.reason !== '' ? answer.reason : 'no reason was given' };
    if (answer.ok !== true || !Array.isArray(answer.languages) || typeof answer.lookup !== 'function') return { ok: false, reason: 'the reader\'s answer is not an export' };
    return answer;
  });
  {
    plan.each(spec.forms || [], async ({ add, unverified }, forms) => {
    for (const f of forms) {
      const explicit = Array.isArray(f.tabs) && f.tabs.length > 0;
      const entity = String(f.entity || '').toLowerCase();
      const name = f.name || `${f.entity} form`;
      const formFieldOptions = fieldOptionsMap(f);
      // An AUTO layout declares no shape, so it has no topology to prove — but its `fieldOptions` can
      // still make a field read-only or hidden, which the build asserts on every apply. Those flags are
      // proven on their own (`form-field-state`); without this an auto-layout form's declared state was
      // never checked at all. Exactly the flags the BUILD writes are proven: those on the fields the
      // compiled layout places (autoLayoutFieldFlags). A flag on any other field is never applied, so
      // proving it failed a form the build had never been asked to change.
      const flagsAny = !explicit && Object.values(formFieldOptions).some((o) => o.readOnly === true || o.hidden === true);
      let autoFlagged = [];
      let autoCompileError = null;
      if (flagsAny) {
        try { autoFlagged = autoLayoutFieldFlags(spec, f); } catch (e) { autoCompileError = (e && e.message) || String(e); }
      }
      const kind = explicit ? 'form-topology' : autoFlagged.length || autoCompileError ? 'form-field-state' : 'form-identities';
      if (autoCompileError) {
        // Only an unvalidated spec reaches this (validation requires every table's primary column), but a
        // layout the compiler cannot read cannot say which fields the build places — so nothing is proven.
        add(kind, `${entity}.${name}`, false,
          `could not compile the layout to tell which fields the build places (${autoCompileError}) — the field state is unverified, not proven correct`);
        continue;
      }
      // A declared form's layout is read from the row its binding identifies (formIdentity), as its presence is: one that is unsettled
      // is unverified before anything is read, and a contradicting pin has already failed the form, so no other row's layout is held up.
      const who = formIdentity(f);
      if (who && who.open) { unverified.push(`${kind}:${entity}.${name} (${who.open})`); continue; }
      if (who && who.conflict) continue;
      if (!canReadTopology) {
        add(kind, `${entity}.${name}`, false,
          'this reader exposes no deployed-layout source, so the layout is UNVERIFIED — not proven correct');
        continue;
      }
      let id = null;
      let idError = null;
      try {
        id = who
          ? await readBoundFormId(f, who)
          : await resolveExistingFormId(read, { entityLogicalName: entity, name, formType: f.formType, formId: f.formId });
      } catch (e) { idError = (e && e.message) || String(e); }
      if (!id) {
        // A form that genuinely does not exist was already reported by the existence check above, so
        // saying it twice adds nothing. A FAILED resolution is different: the form may well be there
        // and correct, and silently skipping the layout check let a transient read failure pass as a
        // verified layout.
        if (idError) {
          add(kind, `${entity}.${name}`, false,
            `could not resolve the deployed form id (${idError}) — the layout is unverified, not proven correct`);
        }
        continue;
      }

      let xml = null;
      let readError = null;
      try { xml = await readFormXml(entity, id); } catch (e) { readError = (e && e.message) || String(e); }
      if (!xml) {
        add(kind, `${entity}.${name}`, false,
          `could not read the deployed form layout${readError ? `: ${readError}` : ''} — the layout is unverified, not proven correct`);
        continue;
      }

      // A duplicated cell/control ID can bind two otherwise valid rows to one UI identity. Check
      // the whole form, including header/footer and unbound controls, even for an unshaped auto form.
      const identityProblems = formIdentityProblems(xml);
      add('form-identities', `${entity}.${name}`, identityProblems.length === 0, identityProblems.join('; '));
      const { tabs: deployed, outer, languages: carriedLanguages } = parseFormTopology(xml);
      // The Notes timeline, on any layout: Dynamics renders it only under the control id `notescontrol` in a
      // tall cell (engine/contract/form-timeline.js), so a form that carries it in the shape an older build wrote — or not at
      // all — has not got the timeline the spec asks for, however many other checks pass. The form need only
      // carry ONE timeline that renders: a maker may have moved it, or added their own, and the build never edits
      // a timeline it does not own. The engine's own host is judged by its rows as well (the build converges
      // them, so rows still missing are a fix not applied); a timeline a maker added, by its id and span alone.
      // What the detail tells the maker to do follows what a build will do about THIS form, which is not always
      // "build again" (timelineVerifyProblem) — and what it does to the fields in the host first is predicted from the
      // spec and this published form (notesHostInspector).
      if (wantsTimeline(spec, f)) {
        const problem = timelineVerifyProblem(deployed, isEngineHostSection, { inspect: notesHostInspector(spec, f, deployed) });
        add('form-timeline', `${entity}.${name}`, !problem, problem);
      }
      // Sub-grids that declare where they go (`tab` / `column` / `after` / `before`) are checked against the
      // deployed form on every layout; the others have no place to hold the form to. An explicit layout's tabs
      // and sections are matched the way the build matched them (further down, where the matches are made); an
      // auto layout's one tab and section are looked up by the names the compiler gives them.
      const placedGridChecks = (match) => {
        for (const c of subgridPlacementChecks(spec, f, deployed, match)) add('form-subgrid', `${entity}.${name}: ${c.name}`, c.ok, c.detail);
      };
      if (!explicit) {
        const autoTab = layoutAutoMatch(deployed);
        placedGridChecks(autoTab);
      }
      if (!explicit && !autoFlagged.length) continue;

      const problems = [];
      // A declared flag against the deployed attribute, where an absent attribute is what the form
      // renders without one: shown, expanded, labelled, editable. Reported in the spec's own terms
      // (`specClause`), which for `hidden` is the inverse of the attribute it sets.
      const flagProblem = (what, xmlAttr, deployedValue, wantAttr, renderedDefault, specClause) => {
        const got = deployedValue === undefined ? renderedDefault : deployedValue;
        if (got !== wantAttr) {
          problems.push(`${what} is deployed with ${xmlAttr}="${got}"${deployedValue === undefined ? ' (absent, the default)' : ''}, the spec declares ${specClause}`);
        }
      };
      const stateFlag = (what, specKey, xmlAttr, deployedValue, want) => flagProblem(what, xmlAttr, deployedValue, want, true, `${specKey}: ${want}`);
      // A container's published labels against the one the spec AUTHORS for it, language by language. A label is a (languagecode,
      // description) pair: the platform keeps one per language, and a maker's translations stay beside the one the build writes, so
      // a label is held to the pair the spec declares and never to the same text in any other language — "Summary" published only in
      // French is not the English relabel that never landed. A string is the build's authoring language (`language`); a localized
      // label, a map keyed by LCID, is one pair per entry, and only what it declares is held (a translation it does not mention is a
      // maker's). A declared label the published container carries in no such language — or carries no label at all — is a mismatch
      // like any other: nothing published is no proof of the caption, so it never certifies one. Not compared: a container the spec
      // gives no label (the compiler's `General` / `Details` default is what the build writes on create and fills in on a rebuild, but
      // the spec never asked for it, and a maker's own caption on such a container is not a relabel that failed to land).
      // `language` is the form's authoring language (authoringLanguage): a string label is held to it, and where it is not known there is nothing
      // to hold the string to — it is listed in `unverifiedLabels`, neither passed nor failed. A label map names its own languages and is compared
      // as ever. `comparedInOrganizationLanguage` is set when a string was held to a language inferred from the organization and the container
      // carries captions only in others, which is what a build run with a language flag leaves: the detail then says what to give verify.
      //
      // A language is also one the READ may not show, however well known: the platform decides which languages' labels go into the FormXML a caller
      // reads, and it can return fewer than the form stores. Measured live — a form built and published with Spanish (3082) captions in an
      // organization whose base language is English (1033) keeps both languages (a translation export finds them), yet the published FormXML
      // comes back with every label in 1033 alone, whether or not the request asks for the other language:
      //   <tab name="t"><labels><label description="Overview" languagecode="1033" /></labels> …
      // The Spanish caption is then missing from the READ, not from the form, and failing it as missing failed a build that had written it right. So
      // when no label anywhere in the form — `carriedLanguages`, any element's — is in the language a label is compared in, that language is one this
      // read cannot show: the label is not compared but listed in `unshownLabels`, neither passed nor failed, like a language that cannot be
      // established. A map is split the same way, entry by entry: the languages the read carries are compared and the others listed. A language
      // that some label does carry is compared exactly as above, strictly — a stale caption in it fails. `carriedLanguages` is empty only for a form
      // that publishes no label at all, which names no language to be missing from: what such a form lacks is a caption, and is a mismatch as ever
      // (the read measured live carried every label of the form, in the base language).
      // RetrieveLocLabels cannot read them either (a form's `formxml` "does not support localized labels": HTTP 400). A translation export can — it carries every provisioned
      // language, the published layer, one row per tab or section keyed by the id the element has in the FormXML — so the captions a read cannot show are looked up there
      // (the settling step below, which asks for the export once per pass and only when there is such a caption), and only the ones the export cannot settle stay `unverified`.
      const unverifiedLabels = [];
      const unshownLabels = new Map();
      let comparedInOrganizationLanguage;
      const labelProblem = (what, container, authored, language) => {
        const known = language && language.lcid;
        if (typeof authored === 'string' && authored !== '' && !known) { unverifiedLabels.push(what); return; }
        const have = (container && container.labels) || [];
        for (const [lcid, text] of declaredLabels(authored, known)) {
          if (carriedLanguages.length && !carriedLanguages.includes(lcid)) {
            if (!unshownLabels.has(lcid)) unshownLabels.set(lcid, { items: [] });
            // Each caption is kept with the id of the deployed tab or section it was compared against and the text the spec declares: all a translation export needs to settle it.
            // A string label is compared in the language verify is told, so a read that carries others is something a maker can act on by telling it one of them;
            // a map names its languages itself, and there is nothing to tell.
            unshownLabels.get(lcid).items.push({ what, id: container && container.id, text, string: typeof authored === 'string' });
            continue;
          }
          if (have.some((l) => l.lcid === lcid && l.text === text)) continue;
          const declared = `the spec declares label: ${JSON.stringify(text)} in language ${lcid}`;
          const same = have.filter((l) => l.lcid === lcid);
          if (same.length) problems.push(`${what} is deployed with ${same.length === 1 ? 'label' : 'labels'} ${same.map((l) => JSON.stringify(l.text)).join(', ')} in language ${lcid}, ${declared}`);
          else if (have.length) {
            problems.push(`${what} is deployed with no label in language ${lcid} (it has ${have.map((l) => `${JSON.stringify(l.text)} in ${l.lcid === undefined ? 'no language' : l.lcid}`).join(', ')}), ${declared}`);
            if (typeof authored === 'string' && language.fromOrganization) comparedInOrganizationLanguage = known;
          } else problems.push(`${what} is deployed with no label, ${declared}`);
        }
      };
      // The state the build asserts for a field: only the ENABLED flags are ever written (a rebuild never
      // clears a lock or a hide applied in the designer), so only `true` is proven. `where` says where a SECOND (or
      // later) cell of the field sits — "section 'x'", "the form header" — which the message then names as another placement; the first
      // cell reads as it always did.
      const fieldStateProblems = (fl, eff, dc, where) => {
        const what = where === undefined ? `field '${fl}'` : `field '${fl}' (another placement, in ${where})`;
        if (eff.hidden === true) flagProblem(what, 'visible', dc.visible, false, true, 'hidden: true');
        if (eff.readOnly === true) flagProblem(what, 'disabled', (dc.control || {}).disabled, true, false, 'readOnly: true');
      };
      // EVERY cell of a bound field on the published form, each with where it sits: the body's sections in form order, then the form's
      // header and its footer, and each tab's own header and footer, which hold cells of their own (a maker can place a field there). The
      // build asserts a read-only or hidden field on all of them (a deployed form can hold a field more than once: a maker can place it in
      // a second section, or in the header), so verify holds all of them to it — a second placement left editable or visible is a mismatch,
      // like the first.
      const bodyCellsOf = (fl) => {
        const out = [];
        for (const t of deployed) for (const c of t.columns || []) for (const s of c.sections || []) for (const r of s.rows || []) for (const cell of r.cells || []) {
          if (cell.control && cell.control.fieldName === fl && !isNonFieldControl(cell.control)) out.push({ cell, where: `section '${String(s.name || '(unnamed)')}'` });
        }
        return out;
      };
      const cellsOf = (fl) => [...bodyCellsOf(fl), ...outer
        .filter(({ cell }) => cell.control && cell.control.fieldName === fl && !isNonFieldControl(cell.control))
        .map(({ part, tab, cell }) => ({ cell, where: part === 'header' || part === 'footer' ? `the form ${part}` : `the ${part.slice(3)} of tab '${String(tab || '(unnamed)')}'` }))];
      // The cells of `fl` other than `first` — the one already judged — held to the same flags.
      const otherPlacementProblems = (fl, eff, first) => {
        for (const { cell, where } of cellsOf(fl)) if (cell !== first) fieldStateProblems(fl, eff, cell, where);
      };
      if (!explicit) {
        // Every field here is one the build places on the form, so a flagged field the deployed form does not carry is a
        // mismatch: its state cannot be deployed without it. Skipping it passed a form whose read-only
        // field a maker had removed. The build asserts the flags on every cell of the field, so each cell is proven.
        for (const { field, readOnly, hidden } of autoFlagged) {
          // The first cell is the one the layout places, in the body: a field only the header holds is not on the form's layout.
          const dc = (bodyCellsOf(field)[0] || {}).cell;
          if (!dc) {
            const declared = [readOnly && 'readOnly: true', hidden && 'hidden: true'].filter(Boolean).join(' and ');
            problems.push(`field '${field}' is not on the deployed form, so its ${declared} is not deployed`);
            continue;
          }
          fieldStateProblems(field, { readOnly, hidden }, dc);
          otherPlacementProblems(field, { readOnly, hidden }, dc);
        }
        add(kind, `${entity}.${name}`, problems.length === 0,
          problems.length ? `deployed field state does not match the authored one — ${problems.slice(0, 6).join('; ')}${problems.length > 6 ? `; +${problems.length - 6} more` : ''}` : '');
        continue;
      }
      // What the COMPILER emitted for this layout — tab state, form-column widths, section state — taken
      // from the compiler itself rather than re-derived, so verify expects exactly what the build was asked
      // to converge (an undeclared width is the equal split, an undeclared flag is `true`). Its tabs, their
      // form-columns and their sections line up index for index with the spec's; the compiler only APPENDS
      // (the notes section, after the first tab's authored sections). The build compiled this same layout,
      // so it compiles here too.
      // The language a string label of this layout is held to, when it authors one (labelProblem).
      const labelLanguage = authorsStringLabel(f) ? await authoringLanguage() : undefined;
      const compiledTabs = compileFormIntent(spec, f).tabs || [];
      // Where the DEPLOYED form actually placed each bound field, as the IDENTITY of the section
      // holding it — not merely its name.
      //
      // A name alone aliases: the builder can produce two sections called `packed_fields` in
      // DIFFERENT tabs (one holding the fields, one empty in the requested tab), and a name-keyed
      // comparison found the empty one equal to the real one and reported verify PASS while the
      // requested relocation had not happened. Live-reproduced: 28/28 PASS against a form whose
      // fields were in the wrong tab.
      //
      // The identity is the section object itself, so a later comparison can ask "is this the SAME
      // section I matched?" rather than "does it have the same name as the one I matched?".
      const placedIn = new Map();
      for (const t of deployed) for (const c of t.columns || []) for (const sec of c.sections || []) {
        for (const fl of sec.fields || []) if (!placedIn.has(fl)) placedIn.set(fl, sec);
      }

      // ORDER. The authored containers must deploy in the layout's order — the build moves them into it
      // (planOrderMoves). Only their RELATIVE order is compared: a tab or section the layout does not
      // mention (a maker's own, an engine host) has no place in it. `matched` holds the deployed index of
      // each container matched, in layout order.
      const orderProblem = (matched, what) => {
        if (matched.every((m, i) => i === 0 || matched[i - 1].index < m.index)) return;
        const deployedOrder = matched.slice().sort((a, b) => a.index - b.index).map((m) => m.name);
        problems.push(`${what} are deployed in the order ${deployedOrder.join(', ')}; the spec orders them ${matched.map((m) => m.name).join(', ')}`);
      };
      const sameWidth = (got, want) => {
        const pct = (w) => { const m = /^\s*(\d+(?:\.\d+)?)\s*%\s*$/.exec(String(w === undefined ? '' : w)); return m ? Number(m[1]) : null; };
        return pct(got) !== null && pct(got) === pct(want);
      };
      // Match containers the way the BUILD does — name, then label, then position — using the same
      // function it uses. A label- or position-matched container deliberately KEEPS its deployed
      // name (form scripts and business rules reference section names), so looking one up by the
      // AUTHORED name reported a perfectly good auto-to-explicit migration as "section absent" and
      // failed a build that had done exactly what was asked. Live-reproduced.
      const claimedTabs = new Set();
      const tabOrder = [];
      // Where each authored tab / section was matched on the deployed form — what a sub-grid's placement is
      // judged against (subgridPlacementChecks), since a matched container keeps its deployed name.
      const matchedTabs = [];
      const matchedSections = new Map();
      // The section names the author declared — the same set the build's compiler records — so the
      // label and position passes skip a section another want owns by name, exactly as the build does.
      // Tabs follow the same rule, from the same kind of set.
      const authoredNames = authoredSectionNames(f);
      const tabSkip = claimedByAuthoredName(authoredTabNames(f));
      const otherPlacementsChecked = new Set();
      f.tabs.forEach((t, ti) => {
        if (!t || typeof t !== 'object') return;
        const tabName = String(t.name || generatedTabName(ti)).toLowerCase();
        // Match the label the COMPILER emits, not the raw authored one. `compileFormIntent` defaults
        // a tab to 'General' and a section to 'Details', so the deployed container carries the
        // default — comparing against `undefined` would skip the label pass and fall through to
        // position, picking a different container than the build did.
        const tabHit = matchContainer(deployed, { name: tabName, label: t.label || 'General' }, ti, { claimed: claimedTabs, skip: tabSkip });
        if (!tabHit) { problems.push(`tab '${tabName}' is absent`); return; }
        claimedTabs.add(tabHit.index);
        tabOrder.push({ name: tabName, index: tabHit.index });
        matchedTabs[ti] = tabHit.index;
        const got = tabHit.item;
        const compiledTab = compiledTabs[ti] || {};
        stateFlag(`tab '${tabName}'`, 'expanded', 'expanded', got.expanded, compiledTab.expanded !== false);
        stateFlag(`tab '${tabName}'`, 'visible', 'visible', got.visible, compiledTab.visible !== false);
        labelProblem(`tab '${tabName}'`, got, t.label, labelLanguage);
        const authoredColumns = formColumnsOf(t);
        if ((got.columns || []).length < authoredColumns.length) {
          problems.push(`tab '${tabName}' has ${(got.columns || []).length} form-column(s), the spec declares ${authoredColumns.length}`);
        }
        authoredColumns.forEach((col, ci) => {
          const sections = (col && Array.isArray(col.sections)) ? col.sections : [];
          const deployedColumn = (got.columns || [])[ci];
          const deployedSections = (deployedColumn || {}).sections || [];
          const compiledColumn = (compiledTab.columns || [])[ci] || {};
          // The width the build writes on every apply — the authored one, or the compiler's equal split.
          if (deployedColumn && compiledColumn.width !== undefined && !sameWidth(deployedColumn.width, compiledColumn.width)) {
            problems.push(`tab '${tabName}' form-column ${ci + 1} is deployed ${deployedColumn.width === undefined ? 'with no width' : `${deployedColumn.width} wide`}, the spec declares ${compiledColumn.width}`);
          }
          const claimedSections = new Set();
          const sectionOrder = [];
          sections.forEach((sec, si) => {
            if (!sec || typeof sec !== 'object') return;
            const secName = String(sec.name || generatedSectionName(ti, ci, si)).toLowerCase();
            // Every want here is authored (the spec's own sections), and an authored section never
            // matches an engine HOST by name, label or position — the same rule the build's topology pass
            // follows, a host a maker added a field to included. A section a maker filled with a control
            // but that carries the authored name is still found by it.
            const secHit = matchContainer(deployedSections, { name: secName, label: sec.label || 'Details' }, si,
              { claimed: claimedSections, skip: (s) => isEngineOwnedSection(s) || isEngineHostSection(s) || claimedByAuthoredName(authoredNames)(s), nameSkip: isEngineHostSection });
            if (!secHit) {
              problems.push(`section '${secName}' is absent from tab '${tabName}' form-column ${ci + 1}`);
              return;
            }
            claimedSections.add(secHit.index);
            sectionOrder.push({ name: secName, index: secHit.index });
            matchedSections.set(secName, { ti: tabHit.index, ci, si: secHit.index });
            const compiledSection = (compiledColumn.sections || [])[si] || {};
            stateFlag(`section '${secName}'`, 'visible', 'visible', secHit.item.visible, compiledSection.visible !== false);
            stateFlag(`section '${secName}'`, 'showLabel', 'showlabel', secHit.item.showLabel, compiledSection.showLabel !== false);
            labelProblem(`section '${secName}'`, secHit.item, sec.label, labelLanguage);
            // The grid width the COMPILER emits for this authored section — taken from the same
            // function the compiler uses, never re-derived here. Reading the raw `columns` instead
            // failed forms that deployed exactly as compiled: an omitted `columns` compiles to 1,
            // and a QuickCreate section is capped at 1, so "the spec declares 2" was never what the
            // build was asked to produce. It is still the AUTHORED width, not the deployed one — see
            // the span comparison below for why that distinction matters.
            const wantCols = sectionGridWidth(sec, f.formType || 'Main');
            // GRID WIDTH. Checked independently, because the span comparison below derives its
            // expectation from the AUTHORED width: without this, a section deployed narrower than
            // asked would go unreported AND would quietly lower the span expectation to match
            // itself.
            const secCols = Number(secHit.item.columns);
            if (Number.isFinite(secCols) && secCols !== wantCols) {
              problems.push(`section '${secName}' is deployed ${secCols} column(s) wide, the spec declares ${wantCols}`);
            }
            // OCCUPANCY: no deployed row may carry more columns of content than its section has.
            // This is the shape defect the reconcile fixes (a field packed into a full row, or a
            // widened span overflowing one), and a field-to-section check alone cannot see it.
            // Skipped when the deployed section declares no width — unknown is not "one".
            //
            // A row-spanning cell also fills its column(s) in the rows beneath it (FormXML rows follow
            // HTML-table semantics), so a row's occupancy is its own cells PLUS the slots still reserved
            // by spans from the rows above. Counting a row's own cells alone verified a full row
            // sitting under a rowspan — live, `[name rowspan=2, tier] / [code, zeta]` in a 2-column
            // section passed, with row 2 needing three columns.
            if (Number.isFinite(secCols) && secCols >= 1) {
              for (const [ri, occupancy] of rowOccupancy(secHit.item.rows || []).entries()) {
                if (occupancy.used > secCols) {
                  problems.push(`section '${secName}' row ${ri + 1} carries ${occupancy.used} columns of content`
                    + (occupancy.reserved ? ` (${occupancy.reserved} reserved by a row-spanning cell above)` : '')
                    + ` in a ${secCols}-column section`);
                }
              }
            }
            // A span the author DECLARED must be the deployed span. An UNDECLARED one is not
            // checked — the build never writes it, so a maker's hand-widened cell must survive
            // both the rebuild and the verification.
            //
            // "Declared" means what the COMPILER was asked for: the inline entry merged over the
            // form's `fieldOptions`, by the compiler's own merge. Checking inline objects only left
            // every `fieldOptions` span unverified — including one the build had to skip.
            const deployedCellOf = (logical) => (secHit.item.rows || [])
              .flatMap((r2) => r2.cells || [])
              .find((c) => c.control && c.control.fieldName === logical && !isNonFieldControl(c.control));
            for (const entry of (sec.fields || [])) {
              const inline = normalizeFieldEntry(entry);
              const fl = inline.name;
              if (!fl) continue;
              const eff = mergeFieldOptions(formFieldOptions[fl], inline, fl);
              const dc = deployedCellOf(fl);
              if (!dc) continue; // placement is reported separately below
              fieldStateProblems(fl, eff, dc);
              // …and every other cell the form holds the field in, wherever it sits — once per field: a layout that lists one twice
              // (the spec gate refuses it) would otherwise report its other placements twice.
              if (!otherPlacementsChecked.has(fl)) {
                otherPlacementsChecked.add(fl);
                otherPlacementProblems(fl, eff, dc);
              }
              for (const key of ['colspan', 'rowspan']) {
                const declared = Number(eff[key]);
                if (!Number.isFinite(declared) || declared < 1) continue; // not declared
                // Compare the EFFECTIVE span, clamped against the AUTHORED grid width — never the
                // deployed one. Deriving the expectation from what was deployed let a section that
                // came out too narrow LOWER ITS OWN EXPECTATION and excuse a wrong span: authored
                // `columns: 4, colspan: 4` deployed as `columns: 1, colspan: 1` verified PASS. The
                // deployed width is now reported separately above, so both faults are visible.
                //
                // Only `colspan` is bounded by the grid; `rowspan` has no such limit, so it is
                // compared as authored.
                const want = key === 'colspan' ? Math.min(declared, wantCols) : declared;
                const got = Number(dc[key]) || 1;
                if (got !== want) {
                  problems.push(`field '${fl}' has ${key} ${got}, the spec declares ${declared}`
                    + (want !== declared ? ` (clamped to ${want} by the ${wantCols}-column section)` : ''));
                }
              }
            }
            // Fields are compared against the section OBJECT that was matched, not its name — the
            // deployed section legitimately keeps its own name, and two sections can share one.
            // Identity comparison is what catches a field sitting in a same-named section under a
            // DIFFERENT tab, which a name comparison reported as correct.
            for (const entry of (sec.fields || [])) {
              const fieldName = typeof entry === 'string' ? entry : (entry && entry.name);
              if (!fieldName) continue;
              const fl = String(fieldName).toLowerCase();
              const where = placedIn.get(fl);
              if (where === undefined) problems.push(`field '${fl}' is not placed on the deployed form`);
              else if (where !== secHit.item) {
                const whereName = String(where.name || '').toLowerCase();
                problems.push(`field '${fl}' is deployed in section '${whereName}'`
                  + (whereName === secName ? ' under a different tab' : '')
                  + `, the spec places it in '${secName}'`);
              }
            }
          });
          orderProblem(sectionOrder, `the sections of tab '${tabName}' form-column ${ci + 1}`);
        });
      });
      orderProblem(tabOrder, 'the tabs');

      // The captions the form's read cannot show (`unshownLabels`) are looked up in the translation export of the app's solution — by the id of the tab or section each was compared
      // against, in the language the spec declares it in — and judged like any other: the same text is right, and anything else is a mismatch (an empty cell is a caption that is not
      // there). What the export cannot say stays in `unshownLabels`, with the reason, to be listed `unverified` as it was before an export was read; `held.note` is what the entry
      // says of the export then — that it could not be read, or what it could not settle. A mismatch is a problem of THIS form, so this runs before its check is reported.
      if (unshownLabels.size && canReadTranslations) {
        const exported = await translations();
        for (const [lcid, held] of unshownLabels) {
          const whys = [];
          held.items = held.items.filter((item) => {
            if (!exported.ok) return true;
            const settled = settleCaption(exported, { entity, id: item.id, lcid, text: item.text, what: item.what });
            if (settled.state === 'same') return false;
            if (settled.state === 'unsettled') {
              if (!whys.includes(settled.why)) whys.push(settled.why);
              return true;
            }
            const declared = `the spec declares label: ${JSON.stringify(item.text)} in language ${lcid}`;
            const others = settled.others.map((other) => `${JSON.stringify(other.text)} in ${other.lcid}`).join(', ');
            const source = `the translation export of solution '${solutionName}'`;
            const absent = `the form read does not carry language ${lcid}`;
            problems.push(settled.have === ''
              ? `${item.what} is deployed with no label in language ${lcid} (${source} has none${others ? `, only ${others}` : ''}; ${absent}), ${declared}`
              : `${item.what} is deployed with label ${JSON.stringify(settled.have)} in language ${lcid} (${source} shows it; ${absent}), ${declared}`);
            // A string label held to the language the organization has is held to a guess when the build was run in another: the detail below says what to give verify.
            if (item.string && labelLanguage && labelLanguage.fromOrganization) comparedInOrganizationLanguage = lcid;
            return false;
          });
          if (held.items.length === 0) unshownLabels.delete(lcid);
          else held.note = exported.ok ? { whys } : { failed: exported.reason };
        }
      }

      add('form-topology', `${entity}.${name}`, problems.length === 0,
        problems.length ? `deployed layout does not match the authored one — ${problems.slice(0, 6).join('; ')}${problems.length > 6 ? `; +${problems.length - 6} more` : ''}${
          comparedInOrganizationLanguage === undefined ? '' : ` — the labels were compared in the organization's base language (${comparedInOrganizationLanguage}), because verify was told no other: if the build was run with --language-code, give verify the same flag (or pin "languageCode" in the spec)`}` : '');
      if (unverifiedLabels.length) {
        const n = unverifiedLabels.length;
        unverified.push(`form-labels:${entity}.${name} (${n === 1 ? 'the label' : 'the labels'} of ${unverifiedLabels.slice(0, 6).join(', ')}${n > 6 ? `, +${n - 6} more` : ''} ${n === 1 ? 'was' : 'were'} not compared: `
          + `the language the build wrote ${n === 1 ? 'it' : 'them'} in could not be established (${labelLanguage.reason}). `
          + `Pass --language-code <lcid> (the one the build was run with) or set "languageCode" in the spec to compare ${n === 1 ? 'it' : 'them'})`);
      }
      // The labels compared in a language the form's read does not carry (labelProblem), one entry per language: what happened, and what to do. A string
      // label's language is the one verify was told, so the maker may also tell it another the read carries — and where it was not told but inferred from
      // the organization, the flag that gives it the build's own is what most likely settles it.
      for (const [lcid, held] of unshownLabels) {
        const whats = held.items.map((item) => item.what);
        const n = whats.length;
        const string = held.items.some((item) => item.string);
        const inferred = string && labelLanguage && labelLanguage.fromOrganization
          ? ` (verify used the organization's base language, because it was told no other: if the build was run with --language-code, give verify the same flag, or pin "languageCode" in the spec)`
          : '';
        // What the translation export, asked for these captions, could not do about them: be read at all, or settle them.
        const exportNote = !held.note ? '' : held.note.failed !== undefined
          ? `A translation export of solution '${solutionName}' could not be read (${held.note.failed}). `
          : `A translation export of solution '${solutionName}' was read, but it cannot settle ${n === 1 ? 'it' : 'them'}: ${held.note.whys.join('; ')}. `;
        unverified.push(`form-labels:${entity}.${name} (${n === 1 ? 'the label' : 'the labels'} of ${whats.slice(0, 6).join(', ')}${n > 6 ? `, +${n - 6} more` : ''} in language ${lcid} ${n === 1 ? 'was' : 'were'} not compared: `
          + `the environment's form read returns labels only in ${carriedLanguages.join(', ')}, so labels written in ${lcid} cannot be read back from it. `
          + exportNote
          + `Check ${n === 1 ? 'it' : 'them'} in Power Apps with that language${string ? `, or verify in a language the read carries${inferred}` : ''})`);
      }
      placedGridChecks({
        tab: (i) => matchedTabs[i],
        section: (secName) => matchedSections.get(secName),
      });
    }
    });
  }

  // Commands (existence) — a spec can declare a command bar that didn't build and still pass verify
  // (commands weren't checked). The SDK models one command bar per entity, so verify per entity. Best-
  // effort: only when the reader can resolve a command bar (`commandBar(entity)` -> truthy when present).
  if (typeof read.commandBar === 'function') {
    const cmdEntities = new Set((spec.commands || []).map((c) => String(c.entity).toLowerCase()));
    plan.each([...cmdEntities], async ({ add }, entities) => {
    for (const entity of entities) {
      let present = false;
      try { present = !!(await read.commandBar(entity)); } catch { present = false; }
      add('command', `${entity} command bar`, present);
    }
    });
  }

  // Command states: each declared commandStates[] entry's row holds the flags it declares (verifyCommandStates, lib/command-state-read.js). Unlike
  // the existence check above this is not best-effort: a spec that declares states asked for them to be checked, so a reader that cannot read
  // command rows, or a read that fails, fails every entry — never a pass and never left out. Only stored flags are checked, not how the button renders.
  // A verify of a run that did not run the commands phase (exactly --stage data, which leaves command states alone) reports each entry as
  // phase-skipped and reads no row: that run never applied them. A verify with no phase list is unrestricted and still checks every entry.
  const commandsPhaseRan = !ranPhases || ranPhases.has('commands');
  if (usesCommandStates(spec)) {
    plan.each([spec], async ({ add, phaseSkipped }) => {
      const label = (s) => `${s.entity} ${s.bar} row ${s.rowId}`;
      if (!commandsPhaseRan) {
        for (const s of normalizeCommandStates(spec)) phaseSkipped.push(`command-state:${label(s)}`);
        return;
      }
      let checks;
      if (typeof read.commandStates !== 'function') {
        checks = normalizeCommandStates(spec).map((s) => ({ name: label(s), present: false, detail: 'this reader cannot read command rows' }));
      } else {
        try {
          checks = await read.commandStates(spec);
        } catch (error) {
          // Said as the feature says a failed read (lib/command-state-read.js readFailureText): a status and a code, never the service's text.
          const { readFailureText } = require('../../engine/features/commands/command-state-read.js');
          checks = normalizeCommandStates(spec).map((s) => ({ name: label(s), present: false, detail: `could not be read: ${readFailureText(error)}` }));
        }
      }
      for (const c of checks) add('command-state', c.name, c.present, c.detail);
    });
  }

  // Web resources: each declared one exists and — unless it is `external`, a shared web resource the build reuses as it finds it and never
  // writes — holds the content the spec gives it, compared exactly as the build compares it (webResourceContentState, web-resource-content.js). A
  // rebuild never writes the content of a web resource that exists (references/app-spec-schema-advanced.md), so a content edit that was not
  // recreated would otherwise verify PASS while the old script runs. Best-effort like the command check: only when the reader can read a web
  // resource (`webResource(name)` -> { id, content } or null). A read that fails is a failed check, as there; a spec content this machine
  // cannot read (a contentPath that is not there) decides nothing, so it is unverified; and a web resource whose phase the build did not
  // run is reported as phase-skipped, as a business rule is.
  if (typeof read.webResource === 'function') {
    const webResourcesPhaseRan = !ranPhases || ranPhases.has('web-resources');
    plan.each(spec.webResources || [], async ({ add, phaseSkipped, unverified }, resources) => {
    for (const wr of resources) {
      if (!wr || typeof wr.name !== 'string' || !wr.name) continue;
      if (!webResourcesPhaseRan) { phaseSkipped.push(`web-resource:${wr.name}`); continue; }
      let row;
      try {
        row = await read.webResource(wr.name);
      } catch (err) {
        add('web-resource', wr.name, false, `could not be read: ${(err && err.message) || err}`);
        continue;
      }
      if (!row) { add('web-resource', wr.name, false, 'not found'); continue; }
      if (wr.external === true) { add('web-resource', wr.name, true); continue; }
      const compared = webResourceContentState(wr, opts.appDir, row.content);
      if (compared.state === 'unknown') { unverified.push(`web-resource:${wr.name} (its content was not compared: ${compared.reason})`); continue; }
      add('web-resource', wr.name, compared.state === 'same', compared.state === 'same' ? '' : (wr.reconcile === 'declared' ? "its deployed content differs from the spec's — run the build again (with the approval it names if it stops at this web resource)" : "its deployed content differs from the spec's — a rebuild does not write the content of a web resource that exists; delete it (or tear the app down) and build again to deploy it"));
    }
    });
  }

  // Business rules. A rule that EXISTS is not a rule that RUNS: a Draft (statecode 0) rule is inert,
  // and a duplicate means the same logic fires twice. Both are states the BUILD can legitimately end
  // in without failing — activation is best-effort, and the SDK's fallback can leave a duplicate it
  // cannot remove (#482) — so the build warns and relies on verify to report the outcome. Without
  // this block that promise was empty: a missing, inert, or duplicated rule still verified PASS.
  //
  // Reconciled on THREE axes, because each fails differently and silently:
  //   existence   — the rule never built at all
  //   cardinality — more than one row for the same (entity, name) fires the logic repeatedly
  //   state       — deployed Draft when the spec asked for Active (or the reverse)
  plan.each(spec.businessRules || [], async ({ add, environmentSkipped, phaseSkipped, unverified }, rules) => {
  for (const rule of rules) {
    const entityLogical = String(rule.entity).toLowerCase();
    const name = `${entityLogical}.${rule.name}`;
    // A rule the BUILD skipped because this environment cannot host business rules at all is not a
    // verification failure — it is a capability gap the operator was already told about, by name,
    // during the build. Checking it anyway would report `not deployed` forever on the 18-of-20
    // environments that lack the bound member.
    //
    // That is not merely noisy. `verify.ok` gates the process EXIT CODE, whether
    // `.last-applied.json` is written, and whether the `--changed-only` snapshot is persisted — and
    // page-bearing specs make verify MANDATORY. So a permanently-false `ok` would permanently
    // withhold the changed-only baseline, forcing a full build on every subsequent run forever.
    // Those three gates are built for TRANSIENT failures that a later run clears; this one never
    // clears.
    //
    // Reported as its own outcome rather than passed: nothing here claims the rule exists.
    if (environmentSkippedRules.has(`${entityLogical}|${rule.name}`)) {
      environmentSkipped.push(`business-rule:${name}`);
      continue;
    }
    // A phase-limited run (a `--changed-only` fast apply is `phases: ['pages']`) never executed the
    // business-rules phase, so it has no skip list to offer and demanding the rule here would fail
    // a run that never touched it. On a gated environment that turned every fast apply into a
    // non-zero exit plus an invalidated snapshot, alternating full/failing-fast forever, and the log
    // line blamed PAGES for a business-rule gate.
    //
    // Reported SEPARATELY from the environment gate: on a healthy environment the rules are deployed
    // and fine, and telling that operator their environment cannot host business rules would be
    // wrong on every fast apply they ever run.
    if (!businessRulesPhaseRan) {
      phaseSkipped.push(`business-rule:${name}`);
      continue;
    }
    // A declared rule bound in this workspace's store, or one whose attempt is still pending, is checked by its own row id first
    // (boundWorkflowOf), never by name: a namesake must not pass for it. One the store cannot settle (its record not usable, or the
    // store unreadable) is unverified. Its key is the helper's (lib/rule-settlement.js ruleKey).
    const boundRule = boundWorkflowOf(opts.managedManifest, 'rule', rule.key ? String(rule.key) : `${entityLogical}/${rule.name}`, rule.reconcile === 'declared');
    if (boundRule) {
      await checkBoundWorkflow(read, 'business-rule', name, boundRule, (rule.status || 'Active') === 'Active', { add, unverified }, {
        draft: 'deployed but DRAFT — the rule does not run', active: 'deployed ACTIVE but the spec asks for Draft — the rule is running',
      });
      continue;
    }
    let rows;
    try {
      // `top: 50`, not 1 — the whole point is to SEE duplicates. Scoped to DEFINITION rows only
      // (see businessRuleFilter): activating a rule makes the platform create a second, `type 2`
      // activated copy, so counting both would report every healthy ACTIVE rule as duplicated.
      rows = await read.queryRecords('workflow', {
        select: ['workflowid', 'statecode'],
        filter: businessRuleFilter(rule.name, entityLogical),
        top: 50,
      });
    } catch (e) {
      // Fail CLOSED: a read that could not run must not read as "present and correct".
      add('business-rule', name, false, `could not be read: ${e && e.message}`);
      continue;
    }
    // Two or more distinct definitions prove a duplicate even when the read was cut short; a read cut short with
    // fewer proves nothing, so it is unverified rather than "deployed once" or "not deployed".
    const { list, more } = workflowRowsOf(rows);
    if (list.length > 1) {
      add('business-rule', name, false, `${list.length} rules share this name on ${entityLogical} — duplicates fire the same logic more than once (see issue #482)`);
      continue;
    }
    if (more) { unverified.push(`business-rule:${name} (${incompleteDuplicateRead(list.length)})`); continue; }
    if (!list.length) {
      // Name the most likely cause instead of the bare fact. The SDK writes rules ONLY through the
      // bound `CreateProcessWithWfomJson` member and no longer compiles a workflow-XAML fallback, so
      // an environment that does not declare that member cannot host business rules at all — and
      // that is the COMMON case. The build already skips them with a warning, so
      // without this hint the operator reads "not deployed" as a build failure and goes looking for
      // one that is not there.
      //
      // It stays a FAIL, not a pass or a skip: the app genuinely does not have the rule the spec
      // asks for, and verify's job is to report the deployed truth.
      add('business-rule', name, false,
        'not deployed — if the build reported "business rules were NOT created", this environment does not expose the CreateProcessWithWfomJson member and cannot host them');
      continue;
    }
    const wantActive = (rule.status || 'Active') === 'Active';
    const isActive = list[0].statecode === 1;
    add('business-rule', name, wantActive === isActive,
      wantActive === isActive ? '' : (wantActive ? 'deployed but DRAFT — the rule does not run' : 'deployed ACTIVE but the spec asks for Draft — the rule is running'));
  }
  });

  // Business process flows. Reconciled on the same three axes as business rules, because a BPF fails
  // the same three silent ways: it never built, it built twice (users are offered the same process
  // more than once), or it is deployed Draft and therefore invisible on the form. Activation is
  // best-effort in the build, so verify is what makes the outcome loud.
  plan.each(spec.businessProcessFlows || [], async ({ add, unverified }, flows) => {
  for (const flow of flows) {
    const entityLogical = String(flow.entity).toLowerCase();
    const name = `${entityLogical}.${flow.name}`;
    // A declared flow bound in this workspace's store, or one whose attempt is still pending, is checked by its own row id first
    // (boundWorkflowOf), never by name: a namesake must not pass for it. One the store cannot settle (its record not usable, or the
    // store unreadable) is unverified.
    const boundFlow = boundWorkflowOf(opts.managedManifest, 'bpf', `${entityLogical}/${flow.name}`, flow.reconcile === 'declared');
    if (boundFlow) {
      // An omitted status on a flow the store already holds means "keep the state its last build proved" (the build changes
      // nothing for it), so that state is the one expected here; Active is only the creation default, for a flow not yet
      // committed. An explicit status is always held to as written. (A business rule's omitted status means Active, as its
      // build does, so the rule check above keeps the default.)
      const wantStatus = flow.status || (!boundFlow.pending && boundFlow.appliedStatus) || 'Active';
      await checkBoundWorkflow(read, 'business-process-flow', name, boundFlow, wantStatus === 'Active', { add, unverified }, {
        draft: 'deployed but DRAFT — the process does not appear on the form', active: 'deployed ACTIVE but the spec asks for Draft — the process is running',
      });
      continue;
    }
    let rows;
    try {
      // DEFINITION rows only, BusinessFlow only (see bpfFilter) — counting the platform's activated
      // `type 2` copy would report every healthy ACTIVE flow as a duplicate, and counting task flows
      // would report an unrelated process as one.
      rows = await read.queryRecords('workflow', {
        select: ['workflowid', 'statecode'],
        filter: bpfFilter(flow.name, entityLogical),
        top: 50,
      });
    } catch (e) {
      // Fail CLOSED: a read that could not run must not read as "present and correct".
      add('business-process-flow', name, false, `could not be read: ${e && e.message}`);
      continue;
    }
    const { list, more } = workflowRowsOf(rows);
    if (list.length > 1) {
      add('business-process-flow', name, false, `${list.length} process flows share this name on ${entityLogical} — users are offered the same process more than once`);
      continue;
    }
    if (more) { unverified.push(`business-process-flow:${name} (${incompleteDuplicateRead(list.length)})`); continue; }
    if (!list.length) { add('business-process-flow', name, false, 'not deployed'); continue; }
    const wantActive = (flow.status || 'Active') === 'Active';
    const isActive = list[0].statecode === 1;
    add('business-process-flow', name, wantActive === isActive,
      wantActive === isActive ? '' : (wantActive ? 'deployed but DRAFT — the process does not appear on the form' : 'deployed ACTIVE but the spec asks for Draft — the process is running'));
  }
  });

  // Sitemap subareas (+ icons). Scope every check to the specific element type (and, for a subarea
  // icon, the owning entity) so an icon/entity value reused elsewhere in the XML can't satisfy an
  // unrelated check (e.g. an Area icon must not make a missing SubArea icon look present).
  //
  // The sitemap is read once for the pass, by whichever check needs it first: this section always reads it
  // (as it always has), and the page checks read the same promise.
  const sitemapXml = once(async () => (await read.sitemapXml()) || '');
  plan.section(async ({ add }) => {
  const xml = await sitemapXml();
  // AB#6726727: a rebuild KEEPS a nav entry's icon that changed in the designer since the spec's
  // baseline while the spec did not (sitemap-merge.js), and its own --verify must not fail on that.
  // Such a failing icon check is accepted only when the build's rule (keepsLiveValue) holds for the
  // LIVE entry the subarea targets — found by the target key the build matches on, resolved with the
  // dashboard and page ids this verify resolves, so an entry missing from the sitemap (or a sitemap
  // that could not be read) still fails. Resolved once, and only if an icon check fails.
  let keepContext = null;
  // The build merges into the SAVED sitemap and this check reads the PUBLISHED one, so the two meet only once the app is published:
  // after a build whose app publish was refused (sdk-build.js marks its `skipped`, handed here as `environmentSkipped`), a differing
  // published icon is the old copy still served, not one the build kept, and it fails.
  const keptByBuild = async (sa, field) => {
    if (!opts.baselineSpec || (opts.environmentSkipped && opts.environmentSkipped.appPublishRefused === true)) return false;
    if (!keepContext) keepContext = (async () => {
      const ids = { dashboards: {}, pages: {} };
      const dashboards = [];
      for (const s of specSubAreas(spec)) {
        if (!s.dashboard) continue;
        const own = await ownDashboard(s.dashboard);
        if (own.id) dashboards.push([s.dashboard, own.id]);
      }
      ids.dashboards = Object.fromEntries(dashboards);
      if (specSubAreas(spec).some((s) => s.page)) {
        // The same page identity the page checks below use: the spec's own pageId, then the manifest's.
        let man = null;
        try { man = typeof read.manifest === 'function' ? await read.manifest() : null; } catch { man = null; }
        const byKey = new Map(((man && man.pages) || []).filter((p) => p && p.key && p.pageId).map((p) => [p.key, p.pageId]));
        ids.pages = Object.fromEntries((spec.pages || []).filter((p) => p && (p.key || p.name))
          .map((p) => [p.key || p.name, p.pageId || byKey.get(p.key || p.name)]).filter(([, id]) => id));
      }
      return { ids, live: liveNavEntries(xml), base: chromeByTargetKey(opts.baselineSpec, ids) };
    })();
    const { ids, live, base } = await keepContext;
    const key = specSubAreaTargetKey(sa, ids);
    // An unreadable sitemap (liveNavEntries answered null) proves nothing was kept.
    const entries = key && live ? live.get(key) : undefined;
    if (!entries || entries.length !== 1) return false;
    return keepsLiveValue(field, sa[field], entries[0][field], base.get(key));
  };
  for (const a of (spec.appShell && spec.appShell.areas) || []) {
    if (a.icon) add('area-icon', a.label || '', hasElement(xml, 'Area', { Icon: a.icon }));
    if (a.vectorIcon) add('area-vectorIcon', a.label || '', hasElement(xml, 'Area', { VectorIcon: a.vectorIcon }));
    for (const g of a.groups || []) {
      for (const sa of g.subAreas || []) {
        if (sa.entity) add('subarea', sa.title || sa.entity, hasElement(xml, 'SubArea', { Entity: sa.entity }));
        if (sa.dashboard) {
          // Confirm the sitemap points a SubArea at the dashboard this spec builds — not just that
          // some dashboard subarea exists, and not at another app's same-named dashboard, which the
          // name lookup returns too (see ownDashboard above). Absent or unidentifiable => not present.
          const own = await ownDashboard(sa.dashboard);
          const wired = own.id ? subareaHasDashboard(xml, own.id) : false;
          add('subarea', sa.title || sa.dashboard, wired, own.id ? '' : own.detail);
          // AB#6726727: pointing at the dashboard is not enough. An entry without the launcher Url shows
          // a placeholder icon and is not a dashboard entry to the designer — the shape earlier builds
          // wrote over designer-made entries, which the check above passed.
          if (wired) {
            const launcher = subareaDashboardHasLauncher(xml, own.id);
            // Wired, but by a `<SubArea …>` that is no nav entry (in a comment, outside
            // SiteMap/Area/Group), or in a sitemap the walk cannot read: there is no entry to fault
            // for a missing Url, so say what is actually wrong.
            const detail = launcher ? ''
              : dashboardNavEntries(xml, own.id).length
                ? `its nav entry has no Url="${DASHBOARD_LAUNCHER_URL}", so the app shows a placeholder icon for it and the designer does not treat it as a dashboard entry — a rebuild restores it`
                : 'no nav entry points at it: the SubArea that does is not directly under SiteMap/Area/Group (or is inside a comment), or the sitemap XML could not be read';
            add('subarea-dashboard-launcher', sa.title || sa.dashboard, launcher, detail);
          }
        }
        if (sa.icon) {
          // Prefer matching the icon on the SubArea that also declares this entity; fall back to any
          // SubArea carrying the icon when the subarea has no entity identity.
          const present = sa.entity ? hasElement(xml, 'SubArea', { Entity: sa.entity, Icon: sa.icon }) : hasElement(xml, 'SubArea', { Icon: sa.icon });
          // AB#6726727: an icon changed in the designer since the spec's baseline, which the spec has not
          // changed, is one the build deliberately KEEPS — accepted here in exactly that case, or the
          // build's own --verify would fail on it.
          const kept = !present && await keptByBuild(sa, 'icon');
          add('subarea-icon', sa.title || '', present || kept, kept ? KEPT_BY_DESIGNER : '');
        }
        if (sa.vectorIcon) {
          // VectorIcon serializes as its own sitemap attribute, so check it independently from the
          // raster Icon attribute while keeping the same SubArea scoping rules.
          const present = sa.entity ? hasElement(xml, 'SubArea', { Entity: sa.entity, VectorIcon: sa.vectorIcon }) : hasElement(xml, 'SubArea', { VectorIcon: sa.vectorIcon });
          const kept = !present && await keptByBuild(sa, 'vectorIcon');
          add('subarea-vectorIcon', sa.title || '', present || kept, kept ? KEPT_BY_DESIGNER : '');
        }
      }
    }
  }
  });

  // App-module TABLE membership (appmodulecomponent componenttype 1).
  //
  // The sitemap and the app's component list are SEPARATE facts, and they can disagree: an app can
  // show a table in navigation while omitting it from its Tables list. That is an internally
  // inconsistent app definition and it breaks consumers that read app-module membership — but every
  // check above passes, because the table EXISTS and the sitemap DOES name it. Verify reported PASS
  // on exactly that app, which is what made the divergence invisible.
  //
  // Navigation tables and explicit app.tables are membership instructions. A data-model-only entity
  // with neither is not: requiring every entities[] entry would incorrectly pin supporting tables.
  //
  // Optional capability: verify-spec is also driven by minimal readers, and an optional reader must
  // never become a TypeError for them (same rule as `columnVisualization`).
  const hiddenTables = Array.isArray(spec.app && spec.app.tables) ? spec.app.tables : [];
  plan.section(async ({ add }) => {
  if (typeof read.appEntityComponents === 'function' || hiddenTables.length) {
    const sitemapEntities = [...new Set([...sitemapEntityTables(spec), ...hiddenTables.map((name) => String(name).toLowerCase())])];
    if (sitemapEntities.length) {
      let res;
      try {
        res = typeof read.appEntityComponents === 'function' ? await read.appEntityComponents(sitemapEntities)
          : { ok: false, reason: 'app table membership reader is unavailable' };
      } catch (error) {
        res = { ok: false, reason: (error && error.message) || String(error) };
      }
      if (!res || res.ok !== true) {
        // Fail closed. "We could not look" must never read as "the app is fine" — that is the exact
        // shape of the bug this check exists to catch.
        add('app-table-component', 'app tables', false, `could not be read: ${(res && res.reason) || 'unknown'} — unverified, not proven correct`);
      } else {
        // Case-insensitive: Dataverse does not guarantee the casing of a resolved logical name.
        const present = new Set((res.present || []).map((n) => String(n).toLowerCase()));
        for (const logical of sitemapEntities) add('app-table-component', logical, present.has(logical));
        // The known corruption: a table pinned as an `entity` INSTANCE pins the `entity` METADATA
        // table itself, so the row points at no real table. Those rows are junk, they accumulate
        // across reconciliation attempts, and they are worth naming even when every declared table
        // is present.
        if (res.placeholder) {
          add('app-table-component', 'invalid `entity` placeholder component(s)', false,
            'the app module contains component(s) pointing at the `entity` metadata table rather than a real table — remove them.');
        }
      }
    }
  }
  });

  const mainForms = spec.app && spec.app.mainForms;
  // "exact" asks the app to offer ONLY the listed Main forms, so its proof reads the component list strictly: a row the
  // read cannot place fails the check instead of being left out (readMainFormMembership's `strict`).
  const exactMainForms = Boolean(spec.app && spec.app.mainFormsOnUpdate === 'exact');
  plan.section(async ({ add }) => {
  if (mainForms && Object.keys(mainForms).length) {
    let membership;
    try {
      membership = typeof read.appMainForms === 'function'
        ? await read.appMainForms(appUniqueName(spec), mainForms, exactMainForms ? { strict: true } : undefined)
        : { kind: 'inconclusive', reason: 'app Main-form membership reader is unavailable' };
    } catch (error) {
      membership = { kind: 'inconclusive', reason: (error && error.message) || String(error) };
    }
    for (const rawTable of Object.keys(mainForms)) {
      const table = rawTable.toLowerCase();
      const result = membership && membership.kind === 'read' && Array.isArray(membership.tables)
        && membership.tables.find((entry) => entry && String(entry.table).toLowerCase() === table);
      if (!result || !Array.isArray(result.extras) || !Array.isArray(result.missing)) {
        add('app-main-forms', table, false,
          `Main-form membership could not be read: ${(membership && membership.reason) || `no complete result for '${table}'`} — unverified, not proven correct`);
        continue;
      }
      const names = (ids) => ids.map((id) => `'${(membership.formNames && membership.formNames[id]) || id}'`).join(', ');
      const problems = [];
      if (result.missing.length) problems.push(`Main form(s) ${names(result.missing)} are missing; re-run the build`);
      if (result.extras.length) {
        problems.push(exactMainForms
          ? `Main form(s) ${names(result.extras)} are outside the list, which app.mainFormsOnUpdate "exact" takes out of the app — re-run the build with --allow-destructive`
          : `Main form(s) ${names(result.extras)} are outside the list; an existing app keeps forms it already offered — `
            + `remove them in Maker (app designer -> ${table} -> Forms) or list them`);
      }
      add('app-main-forms', table, problems.length === 0, problems.join('; '));
    }
  }
  });

  // app.theme (Preview): checked only when the spec declares it (an omitted theme is not managed, so nothing is read). `live`
  // is the saved and resolved API state with nothing pending publication — not proof of what a browser paints.
  if (spec.app && spec.app.theme !== undefined) {
    plan.section(async ({ add }) => {
      let states;
      try {
        if (typeof read.appTheme !== 'function') throw new Error('the app theme reader is unavailable');
        states = await read.appTheme(spec);
        if (!Array.isArray(states) || !states.length) throw new Error('the app theme reader returned no result');
      } catch (error) {
        add('app-theme', 'app.theme', false, `could not be read: ${(error && error.message) || error} — unverified, not proven correct`);
        return;
      }
      for (const entry of states) {
        const state = entry && entry.state;
        let detail;
        if (state === 'live') detail = 'saved and resolved (API state, not render proof)';
        else if (state === 'pendingPublish') detail = `saved but not published yet${entry.reasons && entry.reasons.length ? ` (${entry.reasons.join(', ')})` : ''} — publish the app, then verify`;
        else if (state === 'mismatch') detail = `the app's theme differs from the spec${entry.code ? ` (${entry.code})` : ''} — re-run the build`;
        else detail = `unknown${entry && entry.code ? ` (${entry.code})` : ''} — unverified, not proven correct`;
        add('app-theme', (entry && entry.key) || 'app.theme', Boolean(entry && entry.ok === true && state === 'live'), detail);
      }
    });
  }

  // Pages (design §13.1). Match BY ID against three authorities — IDENTITY (manifest), EXISTENCE
  // (env-wide id set), MEMBERSHIP (app sitemap ids). Reader must supply sitemapPageIds(),
  // existenceIds(), manifest(), and pageCode(id) when any page has nav. Fail-closed:
  // reader-incapacity OR an absent/uncorrelatable manifest on a page-bearing spec → unableToRun
  // (NOT "every page missing" — without an id correlation we cannot tell what is there vs. absent).
  const implementedPages = (spec.pages || []).filter((p) => { const s = normalizePageSource(p); return s && s.kind === 'tsx' && s.codeFile; });
  const hasNavPages = implementedPages.some((p) => (p.navigatesTo || []).length > 0);
  // Reader-incapacity: required methods absent → cannot run, distinct from pages being absent in live.
  let unableToRun = !!(implementedPages.length && (
    typeof read.sitemapPageIds !== 'function' ||
    typeof read.existenceIds !== 'function' ||
    typeof read.manifest !== 'function'
  )) || !!(hasNavPages && typeof read.pageCode !== 'function');
  // Build key→id from the manifest (IDENTITY authority). A spec page's own pageId (edit-snapshot)
  // OUTRANKS the manifest entry for the same key — use idOf() consistently.
  const pageIdOf = (man) => {
    const idByKey = new Map(
      ((man && man.pages) || [])
        .filter((p) => p && p.key && p.pageId)
        .map((p) => [p.key, p.pageId]),
    );
    // idOf: spec pageId first (highest authority), then manifest key→id.
    return (p) => p.pageId || idByKey.get(p.key || p.name);
  };
  // The page checks' slow reads, made in the order the checks have always made them: the three authorities
  // (one is the environment's page listing) and then the code of the pages whose navigation is checked,
  // which a reader that can (`pageCodes`) reads a few at a time instead of one after another. One memo, so
  // the early start below and the check share the same reads. It never throws: a failed read is handed to the
  // pages check, which throws it in its own place in the report — the read is no longer made at that point,
  // and the error that ends the pass must not depend on when it was.
  const pageReads = once(async () => {
    try {
      const sitemapIds = new Set((await read.sitemapPageIds()).map((id) => String(id).toLowerCase()));
      const existenceIds = new Set((await read.existenceIds()).map((id) => String(id).toLowerCase()));
      const man = await read.manifest();
      let codes = null;
      if (typeof read.pageCodes === 'function') {
        // Only pages the checks below will read: deployed, in this app, with navigation to check — once
        // each, in spec order. A page that ends up unresolved here is simply asked for by itself later.
        const idOf = pageIdOf(man);
        const wanted = [];
        const seen = new Set();
        for (const p of implementedPages) {
          const id = idOf(p);
          const key = id ? String(id).toLowerCase() : '';
          if (!key || !(p.navigatesTo || []).length || seen.has(key)) continue;
          if (!existenceIds.has(key) || !sitemapIds.has(key)) continue;
          seen.add(key);
          wanted.push(id);
        }
        // One page is the one-page download, which pageCode already is.
        if (wanted.length > 1) {
          try { codes = await read.pageCodes(wanted); } catch { codes = null; }
        }
      }
      return { sitemapIds, existenceIds, man, codes };
    } catch (error) {
      return { error };
    }
  });
  // Why a page placed on a form is not shown as the spec declares it ('' when every form that embeds it shows it): each form is resolved by the
  // identity the build uses and read as deployed, then held to its embed (form-page-embeds.js verifyFormPageEmbed). Fail closed: a page no
  // form embeds, a form that cannot be resolved or read, or an embed that is not as declared is a miss. Answers { problem, unknown }:
  // `unknown` lists the embeds of a declared form whose managed binding is not settled (formIdentity) — which row is that form is not
  // known, so its embed is not compared, and the forms after it still are (a known-bad embed is never hidden behind an unknown one).
  // Validation and the build refuse a page on a declared form today; this only keeps such a spec from being passed on a namesake.
  const formEmbedProblem = async (p, id) => {
    const embeds = formEmbedsOfPage(spec, p);
    const unknown = [];
    if (!embeds.length) return { problem: 'no form embeds it', unknown };
    for (const { form, embed } of embeds) {
      const name = form.name || `${form.entity} form`;
      const entity = String(form.entity || '').toLowerCase();
      const who = formIdentity(form);
      if (who && who.open) { unknown.push(`form '${name}': ${who.open}; the declared embed was not compared`); continue; }
      if (who && who.conflict) return { problem: `form '${name}': ${who.conflict}`, unknown };
      let formId = null;
      if (who) {
        try { formId = await readBoundFormId(form, who); } catch (e) { return { problem: `form '${name}': ${e.message}`, unknown }; }
        if (!formId) return { problem: `form '${name}': ${boundFormAbsent(who)}`, unknown };
      } else {
        try { formId = await resolveExistingFormId(read, { entityLogicalName: entity, name, formType: form.formType, formId: form.formId }); } catch { formId = null; }
        if (!formId) return { problem: `form '${name}' is not found`, unknown };
      }
      let xml = null;
      try { xml = await readFormXml(entity, formId); } catch { xml = null; }
      const verdict = verifyFormPageEmbed(xml, embed, id);
      if (!verdict.ok) return { problem: `form '${name}' does not show it as declared (${verdict.reason})`, unknown };
    }
    return { problem: '', unknown };
  };
  const pagesCheck = plan.section(async ({ add, unverified }) => {
  const xml = await sitemapXml();
  if (implementedPages.length) {
    if (unableToRun) {
      // Reader is missing required page-authority methods — add a sentinel check and skip the loop.
      add('page-verify', 'pages', false, 'the verify reader cannot read existence / membership / manifest (unable to run)');
    } else {
      // ONE cached snapshot of each authority (never re-query per page). Throws from
      // sitemapPageIds/existenceIds propagate out of verifySpec; the build gate's try/catch converts them
      // to a non-zero exit (design §13.1). The caller that constructed the reader bears fail-closed responsibility.
      // The pass stops waiting for these reads once a check listed before this one has failed (see makeCheckPlan's
      // unlessFailed): whatever this check would go on to report cannot change what the pass throws then. A failure
      // in a check listed after this one does not end the wait — this check's own failure outranks it.
      const reads = await plan.unlessFailed(pageReads(), pagesCheck);
      if (reads === plan.abandoned) return;
      if (reads.error) throw reads.error;
      const { sitemapIds, existenceIds, man, codes } = reads;
      const idOf = pageIdOf(man);
      // The code `pageCodes` already fetched, else that one page's own download.
      const pageCodeOf = async (id) => {
        const got = codes && codes.get(String(id).toLowerCase());
        if (!got) return read.pageCode(id);
        if ('error' in got) throw got.error;
        return got.code;
      };
      // If NO implemented page can be given an id (manifest empty/absent AND no spec pageIds),
      // the verifier cannot correlate spec pages to live ids → unableToRun (page-identity), NOT N misses.
      const resolvable = implementedPages.filter((p) => !!idOf(p));
      if (resolvable.length === 0) {
        unableToRun = true;
        add('page-verify', 'pages', false, 'the page manifest is missing/empty/uncorrelatable — cannot map any spec page to a deployed id (page-identity)');
      } else {
        // specIds tracks which live ids are accounted for by spec pages (for set-equality below).
        const specIds = new Set();
        for (const p of implementedPages) {
          const key = p.key || p.name;
          const id = idOf(p);
          if (!id) {
            // Partially-resolvable manifest: some pages have ids, this one doesn't — emit a specific miss.
            add('page', p.name, false, 'no manifest/spec id for this page (page-identity)');
            continue;
          }
          specIds.add(String(id).toLowerCase());
          // page present ⟺ id ∈ existenceIds (deployed env-wide) AND id ∈ sitemapIds (placed in this app).
          // Both conditions required: existence alone doesn't mean the page belongs to this app.
          // A page placed on a form (placement 'form') has no sitemap entry: the form that embeds it places it, so it is present when it
          // exists, the app's navigation does not hold it, and every form the spec embeds it on shows it as declared (formEmbedProblem). A form
          // page found in the navigation is a miss that names the placement; it stays among the ids the spec declares, so it is not also an
          // extra page. Every other page is judged as before — and when a form also declares an embed of it (a page both in the navigation and
          // on a form), that form is held to the embed too, once the sitemap entry is there. A page no form declares reads no form.
          const lid = String(id).toLowerCase();
          const exists = existenceIds.has(lid);
          const inSitemap = sitemapIds.has(lid);
          let problem = '';
          let unknown = [];
          if (p.placement === 'form') {
            if (exists) {
              if (inSitemap) problem = 'it is in the app\'s navigation, but the spec places it on a form only';
              else ({ problem, unknown } = await formEmbedProblem(p, id));
            }
          } else if (exists && inSitemap && formEmbedsOfPage(spec, p).length) {
            ({ problem, unknown } = await formEmbedProblem(p, id));
          }
          const present = exists && (p.placement === 'form' || inSitemap) && !problem;
          // An embed whose form cannot be identified leaves the page neither passed nor failed: no `page` check, the reason listed instead.
          // What does not depend on that form (its navigation entry, its code) is still checked.
          for (const u of unknown) unverified.push(`page:${p.name} (${u})`);
          if (!(present && unknown.length)) add('page', p.name, present, problem);
          if (!present) continue;
          // page-subarea: verify the sitemap XML specifically carries a GenPageId="<id>" binding.
          // Only emitted when the appShell references this page key (headless pages have no subarea to verify).
          if (appShellReferencesPage(spec, key)) add('page-subarea', p.name, subareaHasGenPage(xml, id));
          const nav = p.navigatesTo || [];
          if (!nav.length) continue;
          let code;
          try {
            // Download THAT page's code by id (not all pages) — the real reader caches per id.
            code = (await pageCodeOf(id)) || '';
          } catch (e) {
            // A single page's download blip is a specific verifiable miss, not reader-incapacity.
            add('page-code', p.name, false, String((e && e.message) || e));
            continue;
          }
          // THE SINGLE STRUCTURAL ORACLE: parse the deployed page's real navigateTo call sites.
          // A decoy id in a comment, a stale GUID, or a dynamic pageId all FAIL.
          const targets = extractNavTargets(code);
          // No residual/malformed PAGEREF_ in deployed code means the resolve+upload step ran on this page. A token that no call accounts for
          // is read as well (strayPageRefs): the lexer can hide a call — and so its token — behind a misread, which the targets alone miss.
          const strays = strayPageRefs(code);
          add('page-no-pageref', p.name, !targets.some((t) => t.kind === 'pageref' || t.kind === 'pageref-malformed') && strays.length === 0, strays.length ? describePageRefLocations(strays) : '');
          // Every declared nav edge must resolve to the ACTUAL target's deployed id at a REAL call site. A literal at or after a place the
          // lexer reads by guess is not one: it may be text read as code (see the trust frontier in pageref-resolver.js).
          const navLiteralIds = new Set(targets.filter((t) => t.kind === 'literal' && !t.afterFrontier).map((t) => String(t.pageId).toLowerCase()));
          for (const edge of nav) {
            // Target id via the same resolution order (spec pageId > manifest) for nav targets.
            const targetPage = (spec.pages || []).find((pp) => (pp.key || pp.name) === edge.targetKey);
            const targetId = targetPage ? idOf(targetPage) : undefined;
            add('page-nav', `${p.name} -> ${edge.targetKey}`, !!targetId && navLiteralIds.has(String(targetId).toLowerCase()));
          }
        }
        // Set-equality: a live sitemap page not mapped by any spec page's id → page-extra.
        // The deployed app has a page the spec doesn't declare — surface it rather than silently ignore.
        for (const liveId of sitemapIds) {
          if (!specIds.has(liveId)) add('page-extra', liveId, false, 'a sitemap page not declared in the spec');
        }
      }
    }
  }
  });
  if (implementedPages.length && !unableToRun) plan.early(pageReads, pagesCheck);

  // Persona security roles. Existence + SDK-ownership is a sufficient content oracle here (unlike the
  // additive view/form checks): the SDK applies a role's privileges with ReplacePrivilegesRole, so an
  // existing role the SDK authored necessarily holds exactly its declared (converged) privilege set —
  // there is no additive-drift path where the role exists but a privilege silently failed to apply. We
  // therefore verify the role exists AND carries the SDK ownership marker (a same-name role someone
  // else built would pass a bare existence check but is NOT the role the security phase authored).
  const roleBuCache = {}; // memoize the root-BU lookup across personas in this verify pass
  let appRoleIdsP;
  const appRoleIds = async () => {
    if (!appRoleIdsP) appRoleIdsP = read.appRoleIds();
    return appRoleIdsP;
  };
  // The same table's privilege set, and the same role's privileges, are asked for by several personas,
  // grants and flows. Each is read once per pass (a failed read is remembered with it, which is how every
  // caller already treats a failure: a finding, never a pass).
  const readPerKey = (fn) => {
    const answers = new Map();
    return (key) => {
      const k = String(key).trim().toLowerCase();
      if (!answers.has(k)) answers.set(k, Promise.resolve().then(() => fn(key)));
      return answers.get(k);
    };
  };
  const entityPrivilegesOf = readPerKey((entity) => read.entityPrivileges(entity));
  const rolePrivilegesOf = readPerKey((roleId) => read.rolePrivileges(roleId));
  plan.each(spec.personas || [], async ({ add }, personas) => {
  for (const p of personas) {
    const roleName = canonicalPersonaName(p); // trimmed — matches the SDK's created name
    if (!roleName) continue;
    let row;
    try {
      // Roles table (logical `role`); exact-match name literal, scoped to the persona's business unit
      // (explicit, else the org root BU) so a same-named marker role in a DIFFERENT BU can't false-pass
      // the check. FAIL CLOSED if the BU can't be resolved: report the role missing rather than fall back
      // to a name-only match that could pass on the wrong BU's role. Best-effort on a reader without role
      // support (no queryRecords): `row` stays undefined and the check fails loudly as "missing".
      const bu = await resolveRoleBusinessUnit((e, o) => read.queryRecords(e, o), p.businessUnitId, roleBuCache);
      if (bu) {
        const rows = await read.queryRecords('role', { select: ['roleid', 'description', 'ismanaged'], filter: `name eq '${odataLit(roleName)}'${roleBuClause(bu)}`, top: 5 });
        row = (rows || []).find((r) => r.ismanaged !== true && (r.description || '') === SDK_ROLE_MARKER);
      }
    } catch { row = undefined; }
    add('role', roleName, row, row ? '' : 'persona security role not found (or its business unit could not be resolved)');

    if (row && p.appAccess !== false && typeof read.appRoleIds === 'function') {
      let res = null;
      try { res = await appRoleIds(); } catch (e) { res = { ok: false, reason: (e && e.message) || String(e) }; }
      if (!res || res.ok !== true) {
        add('app-role', roleName, false, `could not read appmoduleroles_association rows: ${(res && res.reason) || 'unknown'}`);
      } else {
        const ids = new Set((res.roleIds || []).map((id) => String(id).toLowerCase()));
        add('app-role', roleName, ids.has(String(row.roleid).toLowerCase()),
          ids.has(String(row.roleid).toLowerCase()) ? '' : 'persona role is not associated to the app module, so the app may not appear for users with this role');
      }
    }

    // Privilege depth check — reader-gated (see `entityRelationships` / `commandBar` above for the
    // same pattern), so an existence-only reader behaves exactly as before. Proving the role ROW
    // exists says nothing about what it GRANTS: a role created with the wrong access, or one whose
    // privilege write failed after the row landed, verified clean until this check existed.
    // SUBSET semantics — see engine/features/security/role-privileges.js for why equality would be wrong.
    if (row && typeof read.rolePrivileges === 'function' && typeof read.entityPrivileges === 'function') {
      const declared = declaredPrivileges(p);
      let actual = null;
      try {
        actual = await rolePrivilegesOf(row.roleid);
      } catch { actual = null; }
      if (!Array.isArray(actual)) {
        // Fail CLOSED: an unreadable role is not a role we can call correct.
        add('role-privileges', roleName, false, 'could not read the role\'s privileges');
      } else {
        const actualByPrivilegeId = new Map(actual.map((a) => [String((a && a.privilegeId) || '').trim().toLowerCase(), a && a.depth]));
        const entityPrivileges = new Map();
        for (const entity of new Set(declared.map((d) => d.entity))) {
          try {
            const privs = await entityPrivilegesOf(entity);
            if (Array.isArray(privs)) entityPrivileges.set(entity, privs);
          } catch { /* left absent → reported as a finding by compareRolePrivileges */ }
        }
        const cmp = compareRolePrivileges(declared, entityPrivileges, actualByPrivilegeId);
        const detail = cmp.ok
          ? `${declared.length} declared privilege(s) held`
          : cmp.missing.map((m) => `${m.entity}.${m.access}: ${m.reason}`).join('; ');
        add('role-privileges', roleName, cmp.ok, detail);
      }
    }
  }
  });

  // Role grants (`roleGrants[]`) — privileges ADDED to a pre-existing role. AB#6686429.
  //
  // Verified with the SAME subset comparison as personas, and for a stronger reason: unlike a persona
  // role (converged by ReplacePrivilegesRole, so existence implies content), a grant is ADDITIVE onto a
  // role we do not own. Nothing else proves the grant landed — the role existed before and still exists
  // whether or not the privileges were added. A subset check is exactly right here: every privilege the
  // role holds beyond the declared set is somebody else's and must never be a finding.
  //
  // Deliberately NOT checked: the SDK ownership marker. The role belongs to someone else by definition.
  plan.each(spec.roleGrants || [], async ({ add }, grants) => {
  for (const g of grants) {
    const declaredName = typeof g.role === 'string' ? g.role.trim() : '';
    const label = declaredName || String(g.roleId || '?');
    let row;
    try {
      if (g.roleId) {
        const rows = await read.queryRecords('role', { select: ['roleid', 'name'], filter: `roleid eq ${g.roleId}`, top: 1 });
        row = (rows || [])[0];
      } else {
        // Same fail-closed BU scoping as the apply path: a name-only fallback could verify against a
        // same-named role in another business unit and report a grant that never happened as held.
        const bu = await resolveRoleBusinessUnit((e, o) => read.queryRecords(e, o), g.businessUnitId, roleBuCache);
        if (bu) {
          const rows = await read.queryRecords('role', { select: ['roleid', 'name'], filter: `name eq '${odataLit(declaredName)}'${roleBuClause(bu)}`, top: 5 });
          row = (rows || []).length === 1 ? rows[0] : undefined; // ambiguity is not proof
        }
      }
    } catch { row = undefined; }
    add('role-grant', label, row, row ? '' : 'the role named by this roleGrant was not found (or its business unit could not be resolved, or the name is ambiguous)');
    if (!row || typeof read.rolePrivileges !== 'function' || typeof read.entityPrivileges !== 'function') continue;
    // `declaredPrivileges` folds in an `appmodule` read for a persona; a roleGrant grants exactly what it
    // declares and must not imply app access, so the triples are flattened here instead of reusing it.
    const declared = [];
    for (const pr of g.privileges || []) {
      for (const a of pr.access || []) declared.push({ entity: String(pr.entity || '').toLowerCase(), access: String(a), scope: pr.scope || 'user' });
    }
    let actual = null;
    try {
      actual = await rolePrivilegesOf(row.roleid);
    } catch { actual = null; }
    if (!Array.isArray(actual)) {
      add('role-grant-privileges', label, false, 'could not read the role\'s privileges');
      continue;
    }
    const actualByPrivilegeId = new Map(actual.map((a) => [String((a && a.privilegeId) || '').trim().toLowerCase(), a && a.depth]));
    const entityPrivileges = new Map();
    for (const entity of new Set(declared.map((d) => d.entity))) {
      try {
        const privs = await entityPrivilegesOf(entity);
        if (Array.isArray(privs)) entityPrivileges.set(entity, privs);
      } catch { /* left absent → reported as a finding by compareRolePrivileges */ }
    }
    const cmp = compareRolePrivileges(declared, entityPrivileges, actualByPrivilegeId);
    add('role-grant-privileges', label, cmp.ok, cmp.ok
      ? `${declared.length} granted privilege(s) held`
      : cmp.missing.map((m) => `${m.entity}.${m.access}: ${m.reason}`).join('; '));
  }
  });

  // Business process flow role grants (`businessProcessFlows[].securityRoles`). #513.
  //
  // Verified on the flow's BACKING TABLE, not on the flow row: activation creates an org-owned table
  // named `bpfUniqueName(flow.name)` (live-measured), and holding privileges on it is what lets a
  // persona run the process. Subset semantics as everywhere else — a persona legitimately holds far
  // more than this one grant.
  plan.each(spec.businessProcessFlows || [], async ({ add, unverified }, flows) => {
  for (const f of flows) {
    if (!f || !f.securityRoles || !Array.isArray(f.securityRoles.personas)) continue;
    if (typeof read.rolePrivileges !== 'function' || typeof read.entityPrivileges !== 'function') continue;
    // READ the deployed unique name, do not derive it. A flow authored in Maker, or one renamed
    // after creation, keeps a `uniquename` unrelated to its display name — and that name IS the
    // backing table. Verifying against the derivation would report a real grant as missing, or (if
    // an unrelated table happens to hold the derived name) PASS while the actual flow is ungranted,
    // which is the worse of the two. Falls back to the derivation only when the row cannot be read,
    // where it remains correct for anything this tool created.
    // See https://learn.microsoft.com/en-us/power-automate/developer/business-process-flows-code
    //
    // Three outcomes, kept apart because two of them used to collapse into one. A successful query
    // returning NO ROWS means the flow does not exist — it was never created, or never activated —
    // and the derivation must NOT be used then: `bpfUniqueName(f.name)` could coincide with an
    // unrelated table, whose privileges would verify clean and report a PASS for a flow that is
    // absent. That is the one direction this check exists to prevent. A read that THREW is different:
    // we could not look, so the derivation stands and the privilege read below fails closed anyway.
    let backingTable = bpfUniqueName(f.name);
    let flowMissing = false;
    // A DECLARED flow is the row the presence check above holds it to (boundWorkflowOf), read here by its id, as the build grants its
    // roles on the backing table of its settled row (sdk-build.js): a same-named flow found by name has another table, whose grants
    // would prove nothing about this one. A binding the store cannot settle, a pending attempt that names no row, and a read that
    // fails, answers another row or does not carry the row's stored backing table are unverified, never checked on a table found by
    // name or derived from it.
    const boundFlow = boundWorkflowOf(opts.managedManifest, 'bpf', `${String(f.entity).toLowerCase()}/${f.name}`, f.reconcile === 'declared');
    if (boundFlow) {
      if (!boundFlow.id) {
        unverified.push(`bpf-roles:${f.name} (${boundFlow.open || 'an earlier build\'s change of it is still waiting to be proved, and the store does not name its row, so it is not looked up by name'})`);
        continue;
      }
      const want = String(boundFlow.id).toLowerCase().replace(/^\{|\}$/g, '');
      let list;
      try {
        list = Array.from((await read.queryRecords('workflow', { select: ['workflowid', 'uniquename'], filter: `workflowid eq ${boundFlow.id}`, top: 1 })) || []);
      } catch (e) {
        unverified.push(`bpf-roles:${f.name} (its bound row ${boundFlow.id} could not be read: ${String((e && e.message) || e).replace(/\s+/g, ' ').slice(0, 200)})`);
        continue;
      }
      const row = list.find((w) => w && String(w.workflowid || '').toLowerCase().replace(/^\{|\}$/g, '') === want);
      if (!row && list.length) { unverified.push(`bpf-roles:${f.name} (the read of its bound row ${boundFlow.id} answered another row)`); continue; }
      if (!row) {
        add('bpf-roles', f.name, false, `its bound row ${boundFlow.id} is not there, so its backing table cannot be identified and no role grant on it can be verified`);
        continue;
      }
      // The build grants a declared flow's roles only on the backing table its row STORES (a table's logical name), never on one
      // derived from the display name (an adopted or renamed flow keeps another), and stops when that name cannot be read
      // (sdk-build.js bpf-backing-unproved). A row read without a usable stored name proves nothing about where the grants are.
      const stored = typeof row.uniquename === 'string' ? row.uniquename.toLowerCase() : '';
      if (!/^[a-z][a-z0-9_]{0,127}$/.test(stored)) {
        unverified.push(`bpf-roles:${f.name} (its bound row ${boundFlow.id} was read without the name of its backing table, so no role grant on it can be verified)`);
        continue;
      }
      backingTable = stored;
    } else {
      try {
        const rows = await read.queryRecords('workflow', {
          select: ['workflowid', 'uniquename'],
          filter: bpfFilter(f.name, String(f.entity).toLowerCase()),
          orderBy: 'createdon asc',
          top: 5,
        });
        const row = rows && rows[0];
        if (!row) flowMissing = true;
        else if (row.uniquename) backingTable = String(row.uniquename).toLowerCase();
        // A row WITHOUT a uniquename keeps the derivation: the flow demonstrably exists, so the
        // derived name is the best available answer for anything this tool created.
      } catch { /* could not look — keep the derivation; the privilege read below fails closed */ }
    }
    if (flowMissing) {
      add('bpf-roles', f.name, false,
        `no business process flow named '${f.name}' exists on '${String(f.entity).toLowerCase()}', so its backing table cannot be identified and no role grant on it can be verified`);
      continue;
    }
    let privs = null;
    try {
      privs = await entityPrivilegesOf(backingTable);
    } catch { privs = null; }
    if (!Array.isArray(privs)) {
      // Fail CLOSED: an unreadable backing table is not proof the grant landed. It also catches the
      // realistic case that the flow never activated, so the table does not exist at all.
      add('bpf-roles', f.name, false, `could not read privileges for the flow's backing table '${backingTable}' — it is created by ACTIVATION, so this also means the flow may not be active`);
      continue;
    }
    for (const personaName of f.securityRoles.personas) {
      // Resolve the reference to the persona's CANONICAL name, case-insensitively — the validator
      // accepts a case-mismatched reference, and the deployed role carries the persona's own casing.
      // Querying `name eq '<as written>'` would miss it and report a real grant as missing.
      const declaredPersona = (spec.personas || []).find((p) => String(canonicalPersonaName(p) || '').toLowerCase() === String(personaName).trim().toLowerCase());
      const roleName = String((declaredPersona && canonicalPersonaName(declaredPersona)) || personaName).trim();
      let row;
      try {
        const bu = await resolveRoleBusinessUnit((e, o) => read.queryRecords(e, o), declaredPersona && declaredPersona.businessUnitId, roleBuCache);
        if (bu) {
          const rows = await read.queryRecords('role', { select: ['roleid', 'description', 'ismanaged'], filter: `name eq '${odataLit(roleName)}'${roleBuClause(bu)}`, top: 5 });
          row = (rows || []).find((r) => r.ismanaged !== true && (r.description || '') === SDK_ROLE_MARKER);
        }
      } catch { row = undefined; }
      if (!row) { add('bpf-roles', `${f.name} / ${roleName}`, false, 'persona role not found'); continue; }
      let actual = null;
      try { actual = await rolePrivilegesOf(row.roleid); } catch { actual = null; }
      if (!Array.isArray(actual)) { add('bpf-roles', `${f.name} / ${roleName}`, false, "could not read the role's privileges"); continue; }
      const actualByPrivilegeId = new Map(actual.map((a) => [String((a && a.privilegeId) || '').trim().toLowerCase(), a && a.depth]));
      const declared = BPF_ROLE_ACCESS.map((access) => ({ entity: backingTable, access, scope: 'organization' }));
      const cmp = compareRolePrivileges(declared, new Map([[backingTable, privs]]), actualByPrivilegeId);
      add('bpf-roles', `${f.name} / ${roleName}`, cmp.ok, cmp.ok
        ? `${declared.length} privilege(s) held on ${backingTable}`
        : cmp.missing.map((m) => `${m.access}: ${m.reason}`).join('; '));
    }
  }
  });

  // AI app features. The verifier previously had NO awareness of `spec.ai` at all, so a build whose
  // every requested AI feature was skipped (admin gate off) or silently not persisted still reported a
  // clean PASS — a false success signal for automation (ADO 6603383).
  //
  // The oracle is the APP-SCOPE OVERRIDE ROW, not the effective value. `RetrieveSetting(name,
  // { appUniqueName })` FALLS BACK to the environment value when the app has no override, so a
  // matching effective read does NOT prove the build's app-scope write landed: if the environment
  // already holds the requested value, a write the platform silently ignored reads back as a match
  // and verify reports PASS for a feature that was never applied to this app. That is precisely the
  // false-PASS in ADO 6603383, so this proves the override in `appsettings` instead — the same
  // authoritative signal the SDK's own `setAppAiFeatures` uses to decide its `applied` bucket.
  //
  // CRITICAL: the set checked here is `resolveAiFlags(spec)`, the EXACT set the build writes — not
  // `spec.ai.appFeatures`. The build seeds a default for every feature whenever `spec.ai` exists, so
  // reconciling only what a spec DECLARED left a spec with `ai.summaries` and no `ai.appFeatures`
  // with three features written and ZERO verified: a clean PASS for features the platform may never
  // have stored. One resolver, both callers.
  //
  // A feature whose write did not persist therefore FAILS here, which is intended: the spec asked for
  // it and it is not configured on the app. That includes one the SDK bucketed as `skipped` — since
  // AB#6688904 that means "attempted, absent, and an org gate reads off", i.e. an admin action is
  // outstanding, not that the request was withdrawn. The effective value is still read, but only as
  // context in the failure message ("in effect as X by environment fallback").
  //
  // Reader-gated like the other content checks: this needs BOTH `retrieveSetting` (context) and
  // `queryRecords` (the proof), so an existence-only reader skips it entirely rather than falling
  // back to the unsound effective-value compare. The shipped CLI reader has both.
  plan.section(async ({ add }) => {
  const requestedFeatures = resolveAiFlags(spec);
  if (requestedFeatures && typeof read.retrieveSetting === 'function' && typeof read.queryRecords === 'function') {
    // MUST be the same identity the build wrote under — `appUniqueName(spec)`, which falls back to
    // `<publisherPrefix>_<app.name>` for an authored spec that carries no explicit `app.uniqueName`
    // (neither shipped sample does, and hydrate never emits `ai`, so that is the COMMON case). Reading
    // `spec.app.uniqueName` directly yields undefined there, and the SDK omits the `AppUniqueName` path
    // segment when it is absent — which silently reads the ENVIRONMENT-scoped value instead of the app's.
    const appUnique = appUniqueName(spec);
    // Resolved ONCE for the whole loop (see ai-app-settings.js for why it is never cached longer).
    const app = await resolveAppModuleId(read, appUnique);
    for (const [feature, requested] of Object.entries(requestedFeatures)) {
      const setting = AI_APP_SETTING[feature];
      if (!setting) continue; // unknown key — validation already reports it
      // Feature-aware: `true` is '2' for every AI setting, while `false` is '1' for most and '0' for
      // nlChart. Comparing against the wrong spelling reports a correctly-applied feature as missing.
      const want = featureWantValue(requested, feature);

      // (1) Authoritative: does an app-scope override row exist, holding `want`?
      //     A small retry on the ABSENT case only: an override row can lag briefly behind the write
      //     that created it, and a single read turns that lag into a false FAIL on the build's exit
      //     code (`--verify` gates it). A read ERROR is not retried — see proveAppOverride.
      const proof = app.error ? { error: app.error } : await proveAppOverride(read, app.appModuleId, setting, proofBudget(opts));

      // (2) Context only: what is currently in force (may be the ENVIRONMENT fallback). This read is
      //     genuinely non-load-bearing — it never participates in the comparison, so a transport
      //     failure here can only cost detail in a message, never flip the verdict.
      let effective;
      try {
        const res = await read.retrieveSetting(setting, { appUniqueName: appUnique });
        effective = res && res.value !== undefined && res.value !== null ? String(res.value).trim() : '';
      } catch { /* informational only */ }

      // Fail-closed: when the proof could not be run we could LOOK and looking failed, so we must not
      // claim PASS on the strength of a value that may simply be the environment default.
      const present = !proof.error && proof.exists && sameSettingValue(proof.value, want, feature);
      const inForce = effective === undefined ? '(unreadable)' : effective === '' ? '(unset)' : effective;
      add('ai-feature', feature, present, present ? '' :
        proof.error
          ? `could not prove the app-scope setting '${setting}' was applied: ${proof.error}`
          : !proof.exists
            ? `requested '${want}' but this app has NO app-scope override for '${setting}' (it is in effect as '${inForce}' only by environment fallback, so the app was never configured)`
            : `requested '${want}' but the app-scope override for '${setting}' holds '${proof.value === '' || proof.value === undefined ? '(empty)' : proof.value}'`);
    }
  }
  });

  // App routing description (`app.aiDescription`, #583). Asserted only when the spec sets one: absent
  // means the build left the deployed value alone, so there is nothing to compare. The oracle is the
  // row's own `appmodule.aiappdescription`, found by the SAME identity the build wrote under
  // (`appUniqueName(spec)`). Reader-gated on `queryRecords`; a failed read FAILS the check, because a
  // routing description nobody can read back is not proven applied.
  plan.section(async ({ add }) => {
  const wantAiDescription = spec.app && typeof spec.app.aiDescription === 'string' && spec.app.aiDescription.trim()
    ? spec.app.aiDescription : null;
  if (wantAiDescription && typeof read.queryRecords === 'function') {
    let got;
    let error;
    try {
      const rows = await read.queryRecords('appmodule', { select: ['aiappdescription'], filter: `uniquename eq '${odataLit(appUniqueName(spec))}'`, top: 1 });
      if (!rows || !rows[0]) error = `no app module with unique name '${appUniqueName(spec)}' was found`;
      else got = rows[0].aiappdescription;
    } catch (e) {
      error = (e && e.message) || String(e);
    }
    const present = !error && got === wantAiDescription;
    const shown = (s) => JSON.stringify(s.length > 80 ? `${s.slice(0, 77)}...` : s);
    add('app-ai-description', 'app.aiDescription', present, present ? ''
      : error ? `could not read the app's routing description: ${error}`
        : got ? `the deployed routing description ${shown(got)} differs from the spec's`
          : 'the app has no routing description (appmodule.aiappdescription is empty)');
  }
  });

  // AI row summaries (`ai.summaries`). AB#6689110.
  //
  // Without this a spec that REQUESTS a row summary verified clean when none was created: the build
  // legitimately degrades to a skip when the environment does not license AI Builder (see the
  // ai-features phase), but nothing downstream re-asserted the request, so a licensed-environment
  // failure and an unlicensed skip both ended in a green `PASS`. The reporter saw `PASS, 45/45` with
  // the requested summary absent — a build that reports success while a declared artifact does not
  // exist is the one outcome verification exists to prevent.
  //
  // `selectSummaryTables` is the SAME selector the build uses, so the set verified is exactly the set
  // requested — including the `default: 'off'` + per-table `enabled: true` opt-in the reporter used.
  // Duplicating the default-vs-override rule here would let the two drift, which is how a verifier
  // starts proving something other than what was built.
  //
  // The oracle is the `msdyn_aimodel` row the SDK creates, named `<entity> row summary` — the same
  // name the build's own orphan sweep matches, and the name the platform quotes back in its
  // duplicate-key error, so it is the stored value rather than a guess.
  //
  // Reader-gated: `queryRecords` only. A reader without it skips rather than guessing.
  //
  // AI-OPT-IN gated FIRST, via the shared predicate. `selectSummaryTables` is a candidate selector,
  // not an opt-in test: handed a spec with no `ai` block it reads `summaries` as `{}` — "default
  // auto" — and returns every entity with a descriptive column. Calling it ungated made verify FAIL
  // a spec that never mentioned AI, reporting "ai.summaries requests a row summary for 'x'" for a
  // summary nobody requested and the build never created. That is a false failure on the build's own
  // `--verify` exit code, and it hits most specs, since almost every table has a text column.
  const summaryTables = specOptsIntoAi(spec) ? selectSummaryTables(spec) : [];
  if (summaryTables.length && typeof read.queryRecords === 'function') {
    plan.each(summaryTables, async ({ add }, tables) => {
    for (const logical of tables) {
      const modelName = `${String(logical).toLowerCase()} row summary`;
      let rows = null;
      let readError = null;
      try {
        rows = await read.queryRecords('msdyn_aimodel', {
          select: ['msdyn_aimodelid', 'msdyn_name', 'statecode'],
          filter: `msdyn_name eq '${odataLit(modelName)}'`,
          top: 5,
        });
      } catch (e) { readError = (e && e.message) || String(e); }
      // Fail CLOSED. `msdyn_aimodel` is readable by any role that can run the build, so an
      // unreadable list is not evidence of absence — and reporting PASS on a read we could not make
      // is the same false confidence this check exists to remove.
      if (!Array.isArray(rows)) {
        add('ai-summary', logical, false,
          `could not read the AI model list to prove the requested row summary exists${readError ? `: ${readError}` : ''}`);
        continue;
      }
      const active = rows.filter((r) => Number(r && r.statecode) === 1);
      const present = active.length > 0;
      // `statecode` was selected but not USED — existence alone was the test. That is a reachable
      // false PASS rather than a theoretical one: on an environment that does not license the
      // row-summary capability the SDK CREATES the `msdyn_aimodel` row and only then fails to
      // publish it, leaving a committed but unusable row behind (the same orphan the build's own
      // sweep tries to remove, and deliberately leaves in place when it cannot). Verify then found a
      // row with the right name and reported PASS for a summary nobody can use.
      //
      // The encoding is MEASURED from the environment's own metadata, not assumed:
      //   EntityDefinitions(LogicalName='msdyn_aimodel')/Attributes(LogicalName='statecode') →
      //   0 = Inactive (defaultStatus 0), 1 = Active (defaultStatus 1)
      // See https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities
      add('ai-summary', logical, present, present ? `'${modelName}' exists and is active` :
        rows.length
          ? `ai.summaries requests a row summary for '${logical}', and an AI model named '${modelName}' exists but is INACTIVE `
            + `(statecode ${rows.map((r) => Number(r && r.statecode)).join(', ')}). The model row is created before it is published, so an `
            + 'environment that does not license the row-summary (AI Builder) capability leaves exactly this behind — the summary will not run.'
          : `ai.summaries requests a row summary for '${logical}', but no AI model named '${modelName}' exists in this environment. `
            + 'The build reports this as a skip when the environment does not license the row-summary (AI Builder) capability — '
            + 'run against a licensed environment, or set the table to enabled:false so the spec stops requesting it.');
    }
    });
  }

  // The configuration kinds: one check per declared item and aspect (definition, binding, value, implementation, publication, version),
  // in declaration order. A Custom API whose implementation is not proven (no plug-in type: a scaffold) is reported as unverified, not as
  // missing — the API is deployed; whether it runs is not something a read can prove. A reader without the getter says so. Under
  // `configurationIdentity: "stable-v1"` the getter reads each item at the id the workspace's binding store holds (`opts.managedManifest`),
  // and an item whose attempt is still pending (managed-settlement-pending) proves nothing yet: it is unverified, never a pass.
  if (require('../../engine/contract/configuration-artifacts.js').usesConfiguration(spec)) {
    plan.section(async ({ add, unverified }) => {
      if (!read || typeof read.configuration !== 'function') {
        unverified.push('configuration (this reader cannot read configuration items)');
        return;
      }
      for (const c of await read.configuration(spec, opts.configurationBindings, opts.managedManifest)) {
        const name = `${c.kind} ${c.key}: ${c.name}`;
        if (c.ok) add('configuration', name, true);
        else if (c.code === 'CUSTOM_API_IMPLEMENTATION_UNPROVEN' || c.code === 'managed-settlement-pending') unverified.push(`configuration:${name} (${c.code})`);
        else add('configuration', name, false, `${c.code}${Array.isArray(c.fields) && c.fields.length ? ` (${c.fields.join(', ')})` : ''}`);
      }
    });
  }

  // The managed bindings of this workspace (`opts.managedManifest`: managed-bindings.js managedManifestView, read-only). A committed view or
  // chart group is held to the row it is bound to, by a fresh read of the service by that id — the name checks above cannot tell a namesake
  // from the bound row. A group with an attempt still pending, or one whose stored record is not usable, proves nothing yet: it is listed as
  // unverified, never as a pass or a failure. Verify only reads: nothing here writes, binds, clears a debt or publishes.
  //
  // A committed FORM group the spec still declares (forms[].reconcile "declared") is held to its declaration and its last proof by the
  // form helper's own oracle (engine/features/forms/form-layout-reconcile.js verifyDeclaredForm): a fresh read of the form by the bound id through a
  // throwaway workspace (`read.declaredForm`, never the build's local copy), every declared field, section, span, flag, handler and host,
  // and every child the group proved still what and where it was proved. It needs the group's consumer state, which the manifest view
  // leaves out: lib/declared-form-io.js readVerifyManifest adds it from the same discovery. One the spec no longer declares is held to
  // its bound id, like a view.
  //
  // A committed DASHBOARD group the spec still declares (dashboards[].reconcile "declared") is held to its last proof and its declaration
  // by the dashboard helper's one read-only projection (lib/declared-dashboard-io.js verifyDeclaredDashboard): a fresh read of the
  // dashboard by the bound id through a throwaway workspace (`read.declaredDashboard`), its root and seed, every managed tile once, both
  // proof hashes, and the spec's declaration against the one the group settled. One the spec no longer declares is held to its bound id.
  //
  // A committed business RULE group the spec still declares (businessRules[].reconcile "declared") is held to its last proof and its
  // declaration (lib/declared-rule-io.js verifyDeclaredRule): a fresh read of the rule by the bound id through a throwaway workspace
  // (`read.declaredRule`), its whole body and state against the proof's hash, and the spec's declaration against the one the group has
  // applied. One the spec no longer declares is held to its bound workflow id.
  //
  // A committed business PROCESS FLOW group the spec still declares (businessProcessFlows[].reconcile "declared") is held the same way
  // (lib/declared-bpf-io.js verifyDeclaredBpf): a fresh read of the flow by the bound id (`read.declaredBpf`), its whole body, stages, steps
  // and state against the proof's hash, and the spec's declaration against the stages and steps the group holds and the one it has
  // applied. One the spec no longer declares is held to its bound workflow id.
  const managedManifest = opts.managedManifest;
  if (managedManifest && (managedManifest.groups.length || managedManifest.pending.length || managedManifest.invalid.length)) {
    plan.section(async ({ add, unverified }) => {
      for (const p of managedManifest.pending) unverified.push(`managed:${p.family} ${p.key} (${p.code})`);
      for (const p of managedManifest.invalid) unverified.push(`managed:${p.family} ${p.key} (${p.code || 'managed-binding-group-invalid'})`);
      const tables = { view: ['savedquery', 'savedqueryid'], chart: ['savedqueryvisualization', 'savedqueryvisualizationid'], form: ['systemform', 'formid'], dashboard: ['systemform', 'formid'], rule: ['workflow', 'workflowid'], bpf: ['workflow', 'workflowid'] };
      const declaredForms = declaredFormsByKey(spec);
      const declaredDashboards = declaredDashboardsByKey(spec);
      // Read only when a committed rule group is there: the rule helper loads the creates catalog (lib/declared-rule-io.js).
      const declaredRules = declaredFeatureOn('rules') && managedManifest.groups.some((g) => g.family === 'rule') ? declaredRulesByKey(spec.businessRules) : new Map();
      // Likewise a committed flow group: the flow helper loads the creates catalog too (lib/declared-bpf-io.js).
      const declaredBpfs = declaredFeatureOn('bpf') && managedManifest.groups.some((g) => g.family === 'bpf') ? declaredBpfsByKey(spec.businessProcessFlows) : new Map();
      for (const g of managedManifest.groups) {
        const t = tables[g.family];
        if (!t) continue;
        if (g.family === 'form' && declaredForms.has(g.key)) {
          await verifyManagedForm(spec, declaredForms.get(g.key), g, read, { add, unverified, formIdentity, readBoundFormId, viewIdentity: subgridViewIdentity });
          continue;
        }
        if (g.family === 'dashboard' && declaredDashboards.has(g.key)) {
          await verifyManagedDashboard(declaredDashboards.get(g.key), g, read, { add, unverified });
          continue;
        }
        if (g.family === 'rule' && declaredRules.has(g.key)) {
          await verifyManagedRule(declaredRules.get(g.key), g, read, { add, unverified });
          continue;
        }
        if (g.family === 'bpf' && declaredBpfs.has(g.key)) {
          await verifyManagedBpf(declaredBpfs.get(g.key), g, read, { add, unverified });
          continue;
        }
        if (!read || typeof read.queryRecords !== 'function') { unverified.push(`managed:${g.family} ${g.key} (this reader cannot read by id)`); continue; }
        let rows = [];
        let readError = null;
        try {
          rows = await read.queryRecords(t[0], { select: [t[1]], filter: `${t[1]} eq ${g.root.id}`, top: 1 });
        } catch (error) {
          readError = error;
        }
        // Present only when the row answered IS the bound row: a reader that answers some other row (a filter it did not apply) is not
        // evidence the bound id exists.
        const boundId = String(g.root.id || '').toLowerCase().replace(/^\{|\}$/g, '');
        const row = rows && rows[0];
        const same = !!row && String(row[t[1]] || '').toLowerCase().replace(/^\{|\}$/g, '') === boundId;
        add(`managed-${g.family}`, `${g.key} (${g.root.id})`, same, readError ? String(readError.message || readError) : row && !same ? 'the read answered another row than the bound id' : '');
      }
    });
  }

  // Every check above is registered and none has run yet: run them. The reads overlap (at most
  // `concurrency` at a time); the report below does not depend on which answered first.
  //
  // A page read the pass gave up on (see makeCheckPlan) can still be running when the pass ends: a request already sent
  // finishes on its own, and a read still to start would begin behind a pass that no longer needs it. So the reader is asked
  // to end what it started — to start no more page reads — before the pass returns, or throws, whichever it is, because a
  // verify CLI exits the moment it does. Best-effort: nothing it throws may replace the outcome of the pass.
  let ran;
  try {
    ran = await plan.run();
  } finally {
    if (plan.abandonedReads() && read && typeof read.endPageReads === 'function') {
      try { await read.endPageReads(); } catch { /* the pass's own outcome stands */ }
    }
  }
  const { checks, environmentSkipped, phaseSkipped, unverified } = ran;
  const add = (kind, name, present, detail) => checks.push({ kind, name, present: !!present, detail: detail || '' });

  // JTBD rollup — translates a technical failure into the business impact it caused. Every other
  // check answers "is this artifact deployed?"; this one answers "can this persona still do this
  // job?".
  //
  // Deliberately a PURE ROLLUP over checks already computed — no extra reads, so it costs nothing
  // and cannot fail independently. A job fails when a surface it names resolves to a spec artifact
  // whose own check failed. An UNRESOLVED surface is NOT failed here: it may name an out-of-the-box
  // artifact this spec never authors (see engine/contract/surface-resolver.js), and spec-lint already warns at
  // authoring time — failing it here would turn a plan-time smell into a deploy-time error.
  const failedNames = new Set(checks.filter((c) => !c.present).map((c) => String(c.name).toLowerCase()));
  if (failedNames.size) {
    // Each check kind names itself differently (a view is `<entity>.<name>`, a form/page/subarea is
    // its bare name, an entity is its schemaName), so a resolved surface is mapped to the candidate
    // check-name(s) its kind would have produced. Derived here rather than in the resolver because
    // the naming convention belongs to THIS file — a resolver that guessed it would silently rot
    // the moment a check kind renamed itself.
    const candidatesFor = (m) => {
      const name = String(m.name || '');
      if (m.kind === 'view') return [`${String(m.entity || '').toLowerCase()}.${name}`];
      if (m.kind === 'entity') return [String(m.entity || name)];
      return [name]; // form · page · subarea · dashboard
    };
    for (const r of resolveSurfaces(spec).resolved) {
      const broken = r.matches
        .flatMap(candidatesFor)
        .filter((n) => n && failedNames.has(n.toLowerCase()));
      if (broken.length) {
        add('job-surface', `${r.persona} → ${r.job}`, false, `surface "${r.surface}" is not deployed (${[...new Set(broken)].join(', ')})`);
      }
    }
  }

  const missing2 = checks.filter((c) => !c.present);
  // Keep unableToRun absent (undefined) on the normal path so existing callers and tests are unaffected.
  // `environmentSkipped` / `phaseSkipped` / `unverified` are likewise omitted when empty, for the same reason.
  return {
    ok: missing2.length === 0 && !unableToRun,
    checks,
    missing: missing2,
    unableToRun: unableToRun || undefined,
    ...(environmentSkipped.length ? { environmentSkipped } : {}),
    ...(phaseSkipped.length ? { phaseSkipped } : {}),
    ...(unverified.length ? { unverified } : {}),
  };
}

// The definition rows of a `top: 50` duplicate read, counted by DISTINCT `workflowid` (a paginating server can
// repeat a row, which is still one rule), and whether the read said more rows exist than it carries
// (engine/support/query-completeness.js; `hasMore` is read from the SDK's own array, before any copy). A row without its id —
// only a hand-made reader returns one — cannot be told apart from another, so then the rows count as they come.
function workflowRowsOf(rows) {
  const d = distinctRows(rows || [], 'workflowid');
  return { list: d.withoutId ? Array.from(rows || []) : d.rows, more: d.hasMore === true };
}

function incompleteDuplicateRead(n) {
  return `the read answered ${n} definition row(s) and said more exist, so neither "deployed once" nor "not deployed" is proven`;
}

// The entry of a managed manifest's `pending` or `invalid` list that leaves the declared `family` artifact `key` unsettled: its own
// group's, or the one entry readManagedManifest lists for a binding store it cannot read at all, e.g.
//   { family: 'store', key: 'managed-bindings', reason: '…', code: 'managed-binding-store-unreadable' }
// Such a store holds no group, so without this every declared artifact would look unbound and be found by its pin or name — a
// namesake could pass for it. Views, charts, dashboards, business rules and process flows all ask this one helper, so a family cannot
// miss the store case again. Null when nothing is open for the artifact.
function openBindingIn(list, family, key) {
  return (Array.isArray(list) ? list : []).find((x) => x && ((x.family === family && x.key === key) || x.family === 'store')) || null;
}

// What an artifact openBindingIn found unsettled reports: why, by the entry's code or reason, and that nothing about it is proven.
function notSettledDetail(key, open) {
  return `its managed binding (${key}) is not settled (${open.code || open.reason || 'managed-binding-group-invalid'}) — unverified, not proven correct`;
}

// What a declared form's bound row (formIdentity) that no longer answers on its table reports: it is missing, and a namesake is not it.
function boundFormAbsent(who) {
  return `${who.by} was not found on its table; a form of the same name is not taken in its place`;
}

// The row a declared workflow (a business rule, family 'rule', or a process flow, 'bpf') is bound to in this workspace's store,
// taken BEFORE any lookup by name: a name read cannot tell the bound row from a same-named one, so a pending rule renamed in Maker
// beside an Active namesake would pass on the namesake's state. Answers
//   null                   the store holds nothing for `key` (or the entry is not declared and nothing of it is pending):
//                          the name check stands, as it always did;
//   { id, pending }        the committed group's root, or the pending attempt's root (lib/declared-form-io.js readVerifyManifest
//                          carries it on the pending entry);
//   { id, pending, appliedStatus }
//                          a committed group whose declaration names the status its last build proved ('Active'|'Draft';
//                          a process flow's `declaration.applied.status`). For a flow, an omitted `status` keeps that state
//                          (lib/bpf-settlement.js editsOf), so it is the state verify expects; see the flow check;
//   { id: null, pending }  a pending attempt whose row the view does not name: nothing can be checked safely, so it is unverified;
//   { id: null, open }     a declared entry whose group record is not usable, or a store that cannot be read at all (openBindingIn):
//                          which row is its own is not known, so it is unverified and never looked up by name.
// A committed group whose entry is no longer declared is left to the name check here: the build's legacy path reuses the oldest
// namesake for it, and the managed section still holds the group to its bound id.
function boundWorkflowOf(manifest, family, key, declared) {
  if (!manifest) return null;
  const p = (manifest.pending || []).find((x) => x && x.family === family && x.key === key);
  if (p) return { id: p.root && typeof p.root.id === 'string' && p.root.id ? p.root.id : null, pending: true };
  if (!declared) return null;
  const open = openBindingIn(manifest.invalid, family, key);
  if (open) return { id: null, pending: false, open: notSettledDetail(key, open) };
  const g = (manifest.groups || []).find((x) => x && x.family === family && x.key === key);
  if (g && g.root && typeof g.root.id === 'string' && g.root.id) {
    const applied = g.declaration && g.declaration.applied && g.declaration.applied.status;
    return { id: g.root.id, pending: false, ...(applied === 'Active' || applied === 'Draft' ? { appliedStatus: applied } : {}) };
  }
  return null;
}

// Presence and state of a bound declared workflow, by a fresh read of its own id (boundWorkflowOf). Fails closed without ever
// reading by name: no id, a read that failed, or a reader that answered another row than the bound one is unverified, never a pass.
// `words` = { draft, active } are the kind's own failure details.
async function checkBoundWorkflow(read, kind, name, bound, wantActive, { add, unverified }, words) {
  if (bound.open) { unverified.push(`${kind}:${name} (${bound.open})`); return; }
  const pendingNote = bound.pending ? 'an earlier build\'s change of it is still waiting to be proved, and ' : '';
  if (!bound.id) { unverified.push(`${kind}:${name} (${pendingNote}the store does not name its row, so it is not looked up by name)`); return; }
  const want = String(bound.id).toLowerCase().replace(/^\{|\}$/g, '');
  let rows;
  try {
    rows = await read.queryRecords('workflow', { select: ['workflowid', 'statecode'], filter: `workflowid eq ${bound.id}`, top: 1 });
  } catch (e) {
    unverified.push(`${kind}:${name} (its bound row ${bound.id} could not be read: ${String((e && e.message) || e).replace(/\s+/g, ' ').slice(0, 200)})`);
    return;
  }
  const list = Array.from(rows || []);
  const row = list.find((w) => w && String(w.workflowid || '').toLowerCase().replace(/^\{|\}$/g, '') === want);
  if (!row && list.length) { unverified.push(`${kind}:${name} (the read of its bound row ${bound.id} answered another row)`); return; }
  if (!row) { add(kind, name, false, `not deployed — its bound row ${bound.id} is not there${bound.pending ? ' (an earlier build\'s change of it is still waiting to be proved)' : ''}`); return; }
  const isActive = row.statecode === 1;
  add(kind, name, wantActive === isActive, wantActive === isActive ? '' : (wantActive ? words.draft : words.active));
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function expectedViewFetchParts(spec, view, resolution) {
  const def = viewDef(spec, view, resolution);
  const conditions = [];
  const walk = (group) => {
    for (const c of (group && group.conditions) || []) {
      conditions.push({
        attribute: String(c.attribute || '').toLowerCase(),
        operator: String(c.operator || 'eq').toLowerCase(),
        value: c.value === undefined ? undefined : String(c.value),
      });
    }
    for (const child of (group && group.groups) || []) walk(child);
  };
  walk(def.filters);
  const orders = (def.sort || []).map((s) => ({
    attribute: String(s.attribute || '').toLowerCase(),
    descending: s.descending === true,
  }));
  // A label the environment could not resolve stays in `def` as the text it was written with; it is no
  // expectation of what is deployed, and the caller reports it as a problem of its own.
  const unresolved = new Set(((resolution && resolution.problems) || []).map((p) => `${p.attr}|${p.label}`));
  return { conditions: conditions.filter((c) => c.attribute && c.operator && !unresolved.has(`${c.attribute}|${c.value}`)), orders };
}

function xmlDecode(value) {
  return String(value || '')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function tagAttrs(tag) {
  const attrs = {};
  const re = /\b([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(String(tag || ''))) !== null) attrs[String(m[1]).toLowerCase()] = xmlDecode(m[2] != null ? m[2] : m[3]);
  return attrs;
}

// Parse only the FetchXML facts the App Spec authors and the verifier must prove. Raw deployed
// shape, with the platform quirks that matter:
//   <fetch><entity name="new_ticket">
//     <filter type="and">
//       <condition attribute="ownerid" operator="eq-userid" />
//       <condition attribute="modifiedon" operator="this-week"></condition>
//       <condition attribute="new_priority" operator="ne" value="100000000" />
//     </filter>
//     <order attribute="createdon" descending="true" />
//   </entity></fetch>
// Current-user and relative-date operators serialize with NO `value` attribute; that is a correct
// deployed condition, not malformed XML. Attribute order and quote style vary, and Dataverse may add
// extra filters, so callers compare for presence rather than byte equality.
// Strip every `<link-entity>` subtree, leaving only what belongs to the view's ROOT `<entity>`.
//
// FetchXML puts a joined table's own predicates and ordering inside `<link-entity>`:
//   <entity name="account">
//     <filter><condition attribute="statecode" operator="eq" value="0" /></filter>
//     <link-entity name="contact" from="parentcustomerid" to="accountid">
//       <filter><condition attribute="statecode" operator="eq" value="0" /></filter>
//     </link-entity>
//   </entity>
// Both conditions read `statecode eq 0`, but only the first is a predicate on `account`. Scanning the
// whole document let the linked one satisfy an authored base-entity condition by coincidence — a
// verifier reporting PASS on a view that does not filter the way the spec says, which is the one
// outcome an oracle must never produce.
//
// Written as a depth scanner rather than a regex because link-entities NEST, and `<link-entity ... />`
// may also be self-closing (a join used only for its column projection) — a non-greedy regex would
// stop at the first `</link-entity>` and let an outer subtree leak back in.
function baseEntityFetchXml(xml) {
  const s = String(xml || '');
  const re = /<(\/?)link-entity\b([^>]*)>/gi;
  let out = '';
  let last = 0;
  let depth = 0;
  let m;
  while ((m = re.exec(s)) !== null) {
    if (m[1] === '/') {
      if (depth > 0) depth -= 1;
      if (depth === 0) last = re.lastIndex;
      continue;
    }
    if (depth === 0) out += s.slice(last, m.index);
    // A self-closing start tag opens nothing, so only its own text is dropped.
    if (!/\/\s*$/.test(m[2])) depth += 1;
    last = re.lastIndex;
  }
  // An unbalanced document (depth still open) contributes no trailing text rather than guessing.
  if (depth === 0) out += s.slice(last);
  return out;
}

function parseFetchXml(xml) {
  // Both scans are scoped to the root entity — see baseEntityFetchXml. Orders are scoped for the
  // same reason as conditions: an `<order>` inside a link-entity sorts the joined table, and letting
  // it into this list would satisfy — or break — the authored sort precedence with a foreign order.
  const scoped = baseEntityFetchXml(xml);
  const conditions = [];
  const conditionRe = /<condition\b[^>]*?(?:\/>|>[\s\S]*?<\/condition>)/gi;
  let m;
  while ((m = conditionRe.exec(scoped)) !== null) {
    const tag = m[0];
    const attrs = tagAttrs(tag);
    if (!attrs.attribute || !attrs.operator) continue;
    // `in`/`not-in`/`between` serialize their operands as SIBLING <value> elements:
    //   <condition attribute="statuscode" operator="in"><value>1</value><value>2</value></condition>
    // Reading only the first made an authored `in 2` unprovable against a view that really does
    // filter on it. Single-operand conditions use the `value` ATTRIBUTE instead, which wins when
    // present; an operator with no operand at all (`eq-userid`, `last-x-days`) yields [undefined],
    // which conditionMatches treats as "attribute+operator is the whole claim".
    const inner = [];
    const valueRe = /<value\b[^>]*>([\s\S]*?)<\/value>/gi;
    let vm;
    while ((vm = valueRe.exec(tag)) !== null) inner.push(xmlDecode(vm[1].trim()));
    const values = attrs.value !== undefined ? [attrs.value] : (inner.length ? inner : [undefined]);
    for (const value of values) {
      conditions.push({
        attribute: String(attrs.attribute).toLowerCase(),
        operator: String(attrs.operator).toLowerCase(),
        value: value === undefined ? undefined : String(value),
      });
    }
  }
  const orders = [];
  const orderRe = /<order\b[^>]*>/gi;
  while ((m = orderRe.exec(scoped)) !== null) {
    const attrs = tagAttrs(m[0]);
    if (!attrs.attribute) continue;
    orders.push({
      attribute: String(attrs.attribute).toLowerCase(),
      descending: String(attrs.descending || 'false').toLowerCase() === 'true',
    });
  }
  return { conditions, orders };
}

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

// The declared forms (forms[].reconcile "declared") the spec holds while the declared form build is on (engine/contract/declared-features.js),
// by layout key (`<table>/<form type>/<name>`, lower case: formLayoutKey) — the key a committed form group is stored under.
function declaredFormsByKey(spec) {
  const out = new Map();
  if (!declaredFeatureOn('forms')) return out;
  for (const f of (spec && Array.isArray(spec.forms) ? spec.forms : [])) if (isDeclaredForm(f)) out.set(formLayoutKey(f), f);
  return out;
}

// The view the build embeds in a sub-grid of a declared form, resolved the way the build resolves it (sdk-build.js
// subgridViewId): the spec view the sub-grid names on its child table, else the first spec view of that table, else the
// table's default public view. A spec view is found in the environment by its (table, name), exactly one row; the default
// view as the build finds it (the `isdefault` row of the table's public views, else the first). Answers { id }, or
// { missing } when a view the spec declares is not in the environment (the grid the build would embed cannot be there),
// or { unverified } when the answer is ambiguous, unreadable or empty: never an unconstrained target.
// A DECLARED spec view (views[].reconcile "declared") with a managed binding or a viewId pin is identified as the top-level view check
// identifies it (viewIdentity), never by its name: the build embeds the id it holds for that (table, name), which is the LAST
// declaration of that name (sdk-build.js records created views by table and name, so a later twin overwrites an earlier one) — so
// that declaration's identity is the one asked. One unsettled, or contradicted by its pin, leaves the host out as unverified; a
// bound or pinned row is read by its id alone and must be a public view (querytype 0) of the child table, its name not compared,
// so a view a maker renamed is still the view and a namesake made beside it is never taken in its place. A view with neither a
// binding nor a pin keeps the name read below — except one of several declared views sharing its name (#845), whose identity the
// group's proof gives (`viewIdentity` may answer a promise): the row at its observed stable id, read the same way, or none, and
// then the host is left out as unverified. A row a distinct-row witness found is never compared: it is no declaration's own.
async function resolveSubgridView(spec, sg, child, read, viewIdentity) {
  if (!read || typeof read.queryRecords !== 'function') return { unverified: 'this reader cannot read views' };
  const own = (spec.views || []).filter((v) => v && v.entity && String(v.entity).toLowerCase() === child);
  const named = (sg.view && own.find((v) => v.name === sg.view)) || own[0];
  if (named) {
    const label = `the view '${named.name}' of '${child}' that the sub-grid shows`;
    const target = own.filter((v) => v.name === named.name).pop();
    const who = typeof viewIdentity === 'function' ? await viewIdentity(target) : null;
    if (who && (who.open || who.conflict)) return { unverified: `${label}: ${who.open || who.conflict}; the requested host target was not compared` };
    if (who) return boundSubgridView(read, child, label, who);
    let rows;
    try {
      rows = await read.queryRecords('savedquery', { select: ['savedqueryid'], filter: `returnedtypecode eq '${odataLit(child)}' and name eq '${odataLit(named.name)}' and querytype eq 0`, top: 2 });
    } catch (error) {
      return { unverified: `${label} could not be read: ${String((error && error.message) || error)}` };
    }
    rows = rows || [];
    if (!rows.length) return { missing: `${label} is not in the environment` };
    if (rows.length > 1 || !rows[0].savedqueryid) return { unverified: `${label} could not be identified: more than one view answers its name` };
    return { id: rows[0].savedqueryid };
  }
  let rows;
  try {
    rows = await read.queryRecords('savedquery', { select: ['savedqueryid', 'isdefault'], filter: `returnedtypecode eq '${odataLit(child)}' and querytype eq 0`, top: 20 });
  } catch (error) {
    return { unverified: `the default view of '${child}' that the sub-grid shows could not be read: ${String((error && error.message) || error)}` };
  }
  const def = (rows || []).find((r) => r.isdefault) || (rows || [])[0];
  return def && def.savedqueryid ? { id: def.savedqueryid } : { unverified: `'${child}' has no public view the sub-grid could show` };
}

// A sub-grid's declared view, read by the id its binding or pin gives (`who` from viewIdentity: { id, by }). The answer, e.g.
// [{ savedqueryid: '<guid>', returnedtypecode: 'contoso_child', querytype: 0 }], must be that one row, on the child table, a public
// view: savedquery querytype 0 (https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/savedquery#querytype-choicesoptions),
// which a reader may give as a number or a numeric string. Anything else is a host the build's grid cannot show ({ missing }); only
// a read that throws is { unverified }. Never followed by a read by name or of the default view.
async function boundSubgridView(read, child, label, who) {
  let rows;
  try {
    rows = await read.queryRecords('savedquery', { select: ['savedqueryid', 'returnedtypecode', 'querytype'], filter: `savedqueryid eq ${who.id}`, top: 1 });
  } catch (error) {
    return { unverified: `${label} could not be read: ${String((error && error.message) || error)}` };
  }
  if (Array.isArray(rows) && rows.length === 0) return { missing: `${label}: ${who.by} was not found on its table; a view of the same name is not taken in its place` };
  const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  if (!row || typeof row !== 'object') return { missing: `${label}: ${who.by} could not be identified: the read did not return one view row` };
  const id = String(row.savedqueryid || '').trim().toLowerCase().replace(/^\{|\}$/g, '');
  if (id !== who.id) return { missing: `${label}: the read of ${who.by} answered another row; a view of the same name is not taken in its place` };
  if (row.returnedtypecode == null || row.returnedtypecode === '' || row.querytype == null || row.querytype === '') return { missing: `${label}: ${who.by} was read without its table or query type` };
  if (String(row.returnedtypecode).toLowerCase() !== child || Number(row.querytype) !== 0) {
    return { missing: `${label}: ${who.by} is not a public view of '${child}' (table '${row.returnedtypecode}', query type ${row.querytype})` };
  }
  return { id: who.id };
}

// One committed form group the spec still declares, held to its declaration by the helper's oracle (verifyDeclaredForm) over a
// fresh read of the bound form. What verify cannot rebuild exactly as the build did is checked as far as it can be, and said so:
//   - a sub-grid's view is resolved as the build resolves it (resolveSubgridView) and matched exactly; a declared view the
//     environment does not hold fails the form, and one that cannot be identified leaves the host out, listed as unverified. A view the
//     spec DECLARES with a managed binding or a pin is the row that identity names (viewIdentity), never one of its name: one that is
//     unsettled or contradicted by its pin leaves the host out the same way, and a bound row that is gone or is not a public view of
//     the child table fails the form;
//   - a quick view's form is found by its (table, name) as a QuickView form; none or several answering cannot be judged, so the
//     host is left out and listed as unverified rather than failed. A quick view form the spec DECLARES (forms[].reconcile
//     "declared") with a managed binding is found by that binding instead (formIdentity, readBoundFormId), never by its name: one
//     unsettled, pinned elsewhere, or not answering as its bound row is left out and listed as unverified the same way.
// A group whose publication is still in flight (dispatching or unconfirmed) is checked on its saved form like any other, and listed
// as unverified too: the published layer it will show is not known yet.
async function verifyManagedForm(spec, f, g, read, { add, unverified, formIdentity, readBoundFormId, viewIdentity }) {
  const name = `${g.key} (${g.root.id})`;
  if (!read || typeof read.declaredForm !== 'function') { unverified.push(`managed:form ${g.key} (this reader cannot read a form by id)`); return; }
  if (!g.consumerState || !g.consumerState.children) { unverified.push(`managed:form ${g.key} (the managed group carries no child state to check)`); return; }
  const publication = g.publication && g.publication.state;
  if (publication === 'dispatching' || publication === 'unconfirmed') unverified.push(`managed:form ${g.key} (its publication is not confirmed: ${publication})`);
  let liveForm;
  try {
    liveForm = await read.declaredForm(g.root.id);
  } catch (error) {
    add('managed-form', name, false, String((error && error.message) || error));
    return;
  }
  const subgrids = [];
  const missingViews = [];
  const subgridSpecs = [...(f.subgrids || [])];
  if (f.autoSubgrids) {
    const declared = new Set(subgridSpecs.map((s) => String(s.childEntity).toLowerCase()));
    for (const c of childRelationshipsFor(spec, f.entity)) if (!declared.has(c.childEntity)) subgridSpecs.push({ childEntity: c.childEntity });
  }
  for (const sg of subgridSpecs) {
    const rel = sg && sg.childEntity ? subgridRelationshipName(spec, f.entity, sg.childEntity) : null;
    if (!rel) { unverified.push(`managed:form ${g.key} (the sub-grid for '${sg && sg.childEntity}' names no relationship the spec declares)`); continue; }
    const child = String(sg.childEntity).toLowerCase();
    const view = await resolveSubgridView(spec, sg, child, read, viewIdentity);
    if (view.missing) { missingViews.push(`form-host: ${view.missing}`); continue; }
    if (view.unverified) { unverified.push(`managed:form ${g.key} (${view.unverified})`); continue; }
    subgrids.push({ targetEntity: child, relationshipName: rel, viewId: view.id });
  }
  const quickViews = [];
  for (const qv of f.quickViews || []) {
    if (!qv || !qv.lookup || !qv.targetEntity || !qv.form) continue;
    const target = String(qv.targetEntity).toLowerCase();
    // The QuickView the spec declares for this lookup, as validation picks it (app-spec.js: its name on the target table, of type
    // QuickView — a same-named Main form is not it). Its binding decides which row it is; with none, the name query below stands.
    const declaredTarget = (spec.forms || []).find((x) => x && x.name === qv.form && String(x.entity).toLowerCase() === target && (x.formType || 'Main') === 'QuickView');
    const who = declaredTarget && typeof formIdentity === 'function' ? formIdentity(declaredTarget) : null;
    if (who) {
      const leftOut = (reason) => unverified.push(`managed:form ${g.key} (the quick view form '${qv.form}' of '${target}' for lookup '${qv.lookup}': ${reason}; the requested host target was not compared)`);
      if (who.open || who.conflict) { leftOut(who.open || who.conflict); continue; }
      let id = null;
      try { id = await readBoundFormId(declaredTarget, who); } catch (e) { leftOut(e.message); continue; }
      if (!id) { leftOut(boundFormAbsent(who)); continue; }
      quickViews.push({ lookupFieldName: String(qv.lookup).toLowerCase(), targetEntity: target, quickViewFormId: id });
      continue;
    }
    let rows = [];
    try {
      rows = typeof read.queryRecords === 'function'
        ? await read.queryRecords('systemform', { select: ['formid'], filter: `type eq 6 and objecttypecode eq '${odataLit(target)}' and name eq '${odataLit(qv.form)}'`, top: 2 })
        : [];
    } catch { rows = []; }
    if (!rows || rows.length !== 1 || !rows[0].formid) { unverified.push(`managed:form ${g.key} (the quick view form '${qv.form}' of '${target}' could not be identified)`); continue; }
    quickViews.push({ lookupFieldName: String(qv.lookup).toLowerCase(), targetEntity: target, quickViewFormId: rows[0].formid });
  }
  const intentTabs = compileFormIntent(spec, f, { notesClassId: TIMELINE_CLASS_ID }).tabs;
  const issues = verifyDeclaredForm({ form: f, spec, intentTabs, hosts: { subgrids, quickViews }, events: f.events || [], liveForm, group: g });
  const problems = [...missingViews, ...issues.map((i) => `${i.code}: ${i.message}`)];
  add('managed-form', name, problems.length === 0, problems.join('; '));
}

// The declared dashboards (dashboards[].reconcile "declared") the spec holds while the declared dashboard build is on
// (engine/contract/declared-features.js), by the key a committed dashboard group is stored under (dashboardKey: its `key`, else its name in
// lower case).
function declaredDashboardsByKey(spec) {
  const out = new Map();
  if (!declaredFeatureOn('dashboards')) return out;
  for (const d of (spec && Array.isArray(spec.dashboards) ? spec.dashboards : [])) if (isDeclaredDashboard(d)) out.set(dashboardKey(d), d);
  return out;
}

// One committed dashboard group the spec still declares, held to its last proof and its declaration (verifyDeclaredDashboard) over a
// fresh read of the bound dashboard. `read.declaredDashboard(id)` answers { artifact, languageCode }: the language is the reading SDK's,
// as the build's proof used its SDK's. A group that keeps no original declaration or no tile state proves nothing verify can check, so
// it is listed as unverified, never passed. A publication still in flight (dispatching or unconfirmed) is checked on the saved
// dashboard and listed as unverified too: the published layer it will show is not known yet.
async function verifyManagedDashboard(d, g, read, { add, unverified }) {
  const name = `${g.key} (${g.root.id})`;
  if (!read || typeof read.declaredDashboard !== 'function') { unverified.push(`managed:dashboard ${g.key} (this reader cannot read a dashboard by id)`); return; }
  if (!committedDeclaration(g) || !g.consumerState || !g.proof) { unverified.push(`managed:dashboard ${g.key} (the managed group keeps no original declaration or proof to check)`); return; }
  const publication = g.publication && g.publication.state;
  if (publication === 'dispatching' || publication === 'unconfirmed') unverified.push(`managed:dashboard ${g.key} (its publication is not confirmed: ${publication})`);
  let live;
  try {
    live = await read.declaredDashboard(g.root.id);
  } catch (error) {
    add('managed-dashboard', name, false, String((error && error.message) || error));
    return;
  }
  const issues = verifyDeclaredDashboard({ dashboard: d, group: g, art: live && live.artifact, languageCode: live && live.languageCode });
  add('managed-dashboard', name, issues.length === 0, issues.map((i) => `${i.code}: ${i.message}`).join('; '));
}

// One committed rule group the spec still declares, held to its last proof and its declaration (verifyDeclaredRule) over a fresh read of
// the bound rule. `read.declaredRule(id)` answers { artifact }. A group that keeps no declaration state or no proof proves nothing verify
// can check, so it is listed as unverified, never passed.
async function verifyManagedRule(rule, g, read, { add, unverified }) {
  const name = `${g.key} (${g.root.id})`;
  if (!read || typeof read.declaredRule !== 'function') { unverified.push(`managed:rule ${g.key} (this reader cannot read a business rule by id)`); return; }
  if (!g.declaration || !g.declaration.rule || !g.declaration.nodes || !g.proof) { unverified.push(`managed:rule ${g.key} (the managed group keeps no declaration or proof to check)`); return; }
  let live;
  try {
    live = await read.declaredRule(g.root.id);
  } catch (error) {
    add('managed-rule', name, false, String((error && error.message) || error));
    return;
  }
  const issues = verifyDeclaredRule({ rule, group: g, art: live && live.artifact });
  add('managed-rule', name, issues.length === 0, issues.map((i) => `${i.code}: ${i.message}`).join('; '));
}

// One committed process flow group the spec still declares, held to its last proof and its declaration (verifyDeclaredBpf) over a fresh
// read of the bound flow. `read.declaredBpf(id)` answers { artifact }. A group that keeps no declaration state or no proof proves nothing
// verify can check, so it is listed as unverified, never passed.
async function verifyManagedBpf(flow, g, read, { add, unverified }) {
  const name = `${g.key} (${g.root.id})`;
  if (!read || typeof read.declaredBpf !== 'function') { unverified.push(`managed:bpf ${g.key} (this reader cannot read a business process flow by id)`); return; }
  if (!g.declaration || !g.declaration.flow || !g.declaration.applied || !g.proof) { unverified.push(`managed:bpf ${g.key} (the managed group keeps no declaration or proof to check)`); return; }
  let live;
  try {
    live = await read.declaredBpf(g.root.id);
  } catch (error) {
    add('managed-bpf', name, false, String((error && error.message) || error));
    return;
  }
  const issues = verifyDeclaredBpf({ flow, group: g, art: live && live.artifact });
  add('managed-bpf', name, issues.length === 0, issues.map((i) => `${i.code}: ${i.message}`).join('; '));
}

// Whether each sub-grid that declares where it goes (`tab` / `column` / `after` / `before`) is where the spec
// puts it on the DEPLOYED form: in the form-column of its anchor and DIRECTLY beside it (or beside the grid
// anchored there ahead of it — see neighbourOf), or in the tab (and column) it names. The build converges these,
// so a grid still elsewhere means the fix was not applied — the same reason every other placement is verified,
// and the reason this is judged against what the form really holds rather than against the build's report.
// `match` says where the layout's tabs and sections are on the deployed form: { tab(specIndex) → deployed index,
// section(name) → { ti, ci, si } }, each undefined when absent. A grid with no placement is not checked.
function subgridPlacementChecks(spec, f, deployed, match) {
  const placed = [];
  for (const sg of f.subgrids || []) {
    const raw = placementOf(sg);
    if (!raw || !sg.childEntity) continue;
    const rel = subgridRelationshipName(spec, f.entity, sg.childEntity);
    if (rel) placed.push({ raw, rel, key: rel.toLowerCase(), child: String(sg.childEntity).toLowerCase() });
  }
  if (!placed.length) return [];
  const layout = formLayoutNames(f);
  // The anchored grids of each layout form-column, in declared order: what the build's sequence is made of.
  const groups = new Map();
  const resolvedOf = new Map();
  for (const p of placed) {
    const resolved = resolvePlacement(layout, p.raw);
    resolvedOf.set(p, resolved);
    if (!resolved.ok || !resolved.anchor) continue;
    const key = `${resolved.tabIndex}:${resolved.columnIndex}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ key: p.key, [resolved.anchor.side]: resolved.anchor.name });
  }
  const tabName = (ti) => String((deployed[ti] || {}).name || `#${ti + 1}`);
  const out = [];
  const judged = new Set();
  for (const p of placed) {
    const resolved = resolvedOf.get(p);
    const name = `sub-grid ${p.child}`;
    const fail = (detail) => out.push({ name, ok: false, detail });
    // A form holds one grid per relationship, and the spec gate refuses an entry that places a grid a second time. A
    // spec that reaches verify without the gate must not PASS such an entry: the grid sits where the first one puts it,
    // so the later entry's placement was never what the build honoured.
    if (judged.has(p.key)) { fail(`the sub-grid for ${p.rel} is listed more than once, and a form holds one grid per relationship — only the first entry's placement is checked`); continue; }
    judged.add(p.key);
    if (!resolved.ok) { fail('its placement does not resolve against the layout this spec declares'); continue; }
    const at = findGridSection(deployed, p.rel);
    if (!at) { fail(`the grid for relationship ${p.rel} is not on the deployed form`); continue; }
    const problems = [];
    if (resolved.anchor) {
      const anchor = match.section(resolved.anchor.name);
      if (!anchor) { fail(`its anchor section '${resolved.anchor.name}' is not on the deployed form, so where the grid sits cannot be proven`); continue; }
      if (at.ti !== anchor.ti || at.ci !== anchor.ci) {
        problems.push(`the grid is in tab '${tabName(at.ti)}' form-column ${at.ci + 1}, but the spec places it ${resolved.anchor.side} section '${resolved.anchor.name}', in tab '${tabName(anchor.ti)}' form-column ${anchor.ci + 1}`);
      } else {
        const key = `${resolved.tabIndex}:${resolved.columnIndex}`;
        const seq = columnSequence(layout[resolved.tabIndex].columns[resolved.columnIndex].sections, groups.get(key) || []);
        // Where a token of the sequence sits on the deployed form-column of the anchor. A grid counts only in the
        // section the build owns: one a maker put in a section of their own is nothing the build places by.
        const siOf = (token) => {
          if (token.section !== undefined) {
            const hit = match.section(token.section);
            return hit && hit.ti === anchor.ti && hit.ci === anchor.ci ? hit.si : undefined;
          }
          const hit = findGridSection(deployed, token.grid);
          return hit && hit.engine && hit.ti === anchor.ti && hit.ci === anchor.ci ? hit.si : undefined;
        };
        const near = neighbourOf(seq, p.key, (token) => siOf(token) !== undefined);
        if (!near) { fail(`its anchor section '${resolved.anchor.name}' is not on the deployed form, so where the grid sits cannot be proven`); continue; }
        const refSi = siOf(near.token);
        const wantSi = near.side === 'after' ? refSi + 1 : refSi - 1;
        if (at.si !== wantSi) {
          const sections = deployed[anchor.ti].columns[anchor.ci].sections || [];
          const ref = tokenLabel(near.token, (gridKey) => (placed.find((q) => q.key === gridKey) || {}).child);
          const from = near.side === 'after' ? refSi + 1 : at.si + 1;
          const between = near.side === 'after' ? sections.slice(refSi + 1, at.si) : sections.slice(at.si + 1, refSi);
          const names = between.map((s, i) => `'${s.name || `#${from + i + 1}`}'`).join(', ');
          const wrongSide = near.side === 'after' ? at.si < refSi : at.si > refSi;
          problems.push(wrongSide
            ? `the grid is ${near.side === 'after' ? 'above' : 'below'} ${ref} in tab '${tabName(anchor.ti)}' form-column ${anchor.ci + 1}, but the spec places it directly ${near.side} it`
            : `the grid is not directly ${near.side} ${ref} in tab '${tabName(anchor.ti)}' form-column ${anchor.ci + 1}: ${names} ${between.length === 1 ? 'sits' : 'sit'} between them`);
        }
      }
    } else {
      const ti = match.tab(resolved.tabIndex);
      if (ti === undefined) { fail(`tab '${layout[resolved.tabIndex].name}' is not on the deployed form, so where the grid sits cannot be proven`); continue; }
      if (at.ti !== ti) problems.push(`the grid is in tab '${tabName(at.ti)}', but the spec places it in tab '${tabName(ti)}'`);
      else if (resolved.columnIndex !== undefined && at.ci !== resolved.columnIndex) problems.push(`the grid is in form-column ${at.ci + 1} of tab '${tabName(ti)}', but the spec places it in form-column ${resolved.columnIndex + 1}`);
    }
    // What to do about a grid that is not where the spec puts it depends on whether a build will move it: it moves the
    // section it owns (a `section_grid_*` host) and leaves a grid a maker put in a section of their own. A full build —
    // `--changed-only` skips a spec that has not changed, which a form an older build left never reaches the fix by.
    const advice = at.engine
      ? `run ${FULL_BUILD} to move it`
      : 'it sits in a section a build did not create, so a build leaves it there — move that section in the maker, or delete it to let a build place a grid of its own';
    out.push({ name, ok: problems.length === 0, detail: problems.length ? `deployed where the spec does not place it — ${problems.join('; ')} — ${advice}` : '' });
  }
  return out;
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

function conditionMatches(want, got) {
  if (want.attribute !== got.attribute || want.operator !== got.operator) return false;
  return want.value === undefined || String(want.value) === String(got.value);
}

function orderMatches(want, got) {
  return want.attribute === got.attribute && want.descending === got.descending;
}

function formatCondition(c) {
  return `${c.attribute} ${c.operator}${c.value === undefined ? '' : ` ${c.value}`}`;
}

function formatOrder(o) {
  return `${o.attribute} ${o.descending ? 'desc' : 'asc'}`;
}

// Extract the deployed column logical names from a saved view's layoutxml. Shape (Dataverse grid
// layout), e.g.:
//   <grid name='resultset' ...><row ...><cell name='new_name' width='200' /><cell name='new_status' /></row></grid>
// Only <cell name="…"> carries a column; attribute order varies and quotes may be single or double, so
// match the `name` attribute on a `<cell` start-tag specifically (a `name` on <grid>/<row> is not a
// column). Returned lower-cased for case-insensitive comparison with spec column logical names.
function layoutColumnNames(xml) {
  const out = [];
  const re = /<cell\b[^>]*?\bname\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  let m;
  while ((m = re.exec(String(xml || ''))) !== null) out.push(String(m[1] != null ? m[1] : m[2]).toLowerCase());
  return out;
}

// The column names a spec view's layout must carry, lower-cased as layoutColumnNames returns them. A legacy view lists
// names; a declared view (engine/managed/view-reconcile.js) may list `{ name, width }` objects and joined-table columns, whose cell is
// named `<join alias or table>.<column>`, so its names come from the build's own compile of the view rather than from
// String(c), which made every object column "[object object]" and failed a correctly built view. A declared view that
// does not compile keeps each entry's own name: validation reports it, and this check only says what is missing.
function specViewColumnNames(v) {
  const listed = v.columns || [];
  if (isDeclaredView(v) && listed.length) {
    const { errors, intent } = compileViewIntent(v);
    if (!errors.length && intent) return intent.columns.map((c) => c.name);
  }
  return listed.map((c) => (typeof c === 'string' ? c : c && c.name)).filter((n) => typeof n === 'string' && n).map((n) => n.toLowerCase());
}

// The find columns a Quick Find view's FetchXML stores, in order, or `{ problem }` when it holds no list the spec could
// have declared. The list is the view's one find filter, a direct child of the root's table, e.g.:
//   <fetch><entity name="contoso_item">
//     <filter type="and"><condition attribute="statecode" operator="eq" value="0"/></filter>
//     <filter type="or" isquickfindfields="1">
//       <condition attribute="contoso_name" operator="like" value="{0}%"/>
//       <condition attribute="contoso_code" operator="like" value="{0}"/>
//     </filter>
//   </entity></fetch>
// It is read with the constraints the bundled SDK reads it with (its classifyFindFilter), so the check passes exactly the
// lists the build could have written and fails every filter the build refuses (quick-find-filter-unsupported):
//   - exactly one element below the root carries `isquickfindfields`; it is a <filter>, the value is "1", and its parent
//     is the root's first <entity> — a marked filter nested in another filter or in a <link-entity> is not the list;
//   - the filter holds conditions and white space only (no text, comment, CDATA or processing instruction), and each
//     condition holds nothing and carries exactly `attribute`, `operator` and `value`;
//   - `attribute` is a column of the table itself (non-empty, no "."), named once (case-insensitively);
//   - `value` holds a search placeholder {0}..{4} anywhere, so a retained template such as "{0}%" is a find column, and a
//     condition with a literal value or none at all ("not-null") is a constraint, not a find column.
// A self-closed <filter .../> is an empty list.
const FIND_PLACEHOLDER = /\{[0-4]\}/;
const FIND_CONDITION_ATTRS = ['attribute', 'operator', 'value'];

// The text directly inside `el` (its start and end tags and its child elements cut out), references decoded — what an XML
// parser would hand over as its text, comment, CDATA and processing-instruction nodes, the markup of the last three kept.
function ownContent(xml, el, children) {
  let p = el.start;
  for (let quote = 0; p < el.end; p += 1) {
    const c = xml.charCodeAt(p);
    if (quote) { if (c === quote) quote = 0; } else if (c === 0x22 || c === 0x27) quote = c; else if (c === 0x3e) break;
  }
  if (xml.charCodeAt(p - 1) === 0x2f) return '';
  const close = xml.lastIndexOf('</', el.end - 1);
  let text = '';
  let from = p + 1;
  for (const child of children) {
    text += xml.slice(from, child.start);
    from = child.end;
  }
  text += xml.slice(from, close);
  return text.replace(/&#x([0-9a-fA-F]+);|&#([0-9]+);|&(lt|gt|amp|apos|quot);/g, (m, hex, dec, name) => (name ? XML_PREDEFINED[name] : String.fromCodePoint(parseInt(hex || dec, hex ? 16 : 10))));
}

function quickFindColumnsOf(fetchxml) {
  const read = readXmlElements(fetchxml, () => true, { spans: true });
  if (!read.ok) return { problem: "the view's FetchXML could not be read as XML" };
  const elements = read.elements.slice().sort((a, b) => a.start - b.start);
  const childrenOf = (el) => {
    const path = el.path === '' ? el.name : `${el.path}/${el.name}`;
    return elements.filter((c) => c.path === path && c.start > el.start && c.end <= el.end);
  };
  const root = elements.find((e) => e.path === '');
  const marked = elements.filter((e) => e.path !== '' && Object.prototype.hasOwnProperty.call(e.attrs, 'isquickfindfields'));
  if (marked.length === 0) return { problem: 'the view has no find filter' };
  if (marked.length > 1) return { problem: 'the view has more than one find filter' };
  const filter = marked[0];
  if (filter.name !== 'filter') return { problem: `the view marks a <${filter.name}> as its find filter` };
  if (filter.attrs.isquickfindfields !== '1') return { problem: `the view's find filter is marked isquickfindfields="${filter.attrs.isquickfindfields}", not "1"` };
  const table = childrenOf(root).find((e) => e.name === 'entity');
  if (!table || !childrenOf(table).includes(filter)) return { problem: "the view has no find filter on its table: the marked filter is not a direct child of the view's table" };
  const conditions = childrenOf(filter);
  if (ownContent(fetchxml, filter, conditions).trim() !== '') return { problem: 'the find filter holds more than conditions' };
  const columns = [];
  const seen = new Set();
  for (const c of conditions) {
    const inner = childrenOf(c);
    if (c.name !== 'condition' || inner.length > 0 || ownContent(fetchxml, c, inner).trim() !== '') return { problem: 'the find filter holds more than conditions' };
    const names = Object.keys(c.attrs);
    const attribute = c.attrs.attribute || '';
    if (names.length !== FIND_CONDITION_ATTRS.length || !FIND_CONDITION_ATTRS.every((n) => names.includes(n))
      || attribute === '' || attribute.includes('.') || !FIND_PLACEHOLDER.test(c.attrs.value)) {
      return { problem: 'the find filter has a condition that is not a find column' };
    }
    const column = attribute.toLowerCase();
    if (seen.has(column)) return { problem: `the find filter names a column twice (${column})` };
    seen.add(column);
    columns.push(column);
  }
  return { columns };
}

// The Quick Find check of one table that declares `quickFind` (engine/features/views/quick-find.js): the table's ONE default Quick Find view
// (querytype 4, isdefault — the build's exact-one rule) must store exactly the declared list, in order. No view, several, a
// read that fails or a find filter that is not a list all fail the check with the reason: the build would not have written
// the list there either. The rows are also filtered here, as a reader may answer the whole set.
// querytype 4 = Quick Find: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/savedquery
async function quickFindCheck(read, logical, entity) {
  const expected = expectedQuickFindProjection(logical, entity).findColumns;
  let rows;
  try {
    rows = (await read.queryRecords('savedquery', { select: ['savedqueryid', 'fetchxml', 'querytype', 'isdefault', 'returnedtypecode'], filter: `returnedtypecode eq '${odataLit(logical)}' and querytype eq 4 and isdefault eq true` })) || [];
  } catch (error) {
    return { present: false, detail: `the Quick Find view could not be read: ${String((error && error.message) || error)}` };
  }
  // A reader that answers with rows carrying none of the selected fields, e.g. [{ savedqueryid: 'x' }], has not read the
  // view's content, so the list is reported as not verified rather than passed or failed — as the view column check does
  // for a row without layoutxml.
  const fields = ['fetchxml', 'querytype', 'isdefault', 'returnedtypecode'];
  if (rows.length && rows.every((r) => r && fields.every((f) => r[f] === undefined))) return { unverified: 'the reader returned the view without its content' };
  const views = rows.filter((r) => r && Number(r.querytype) === 4 && r.isdefault === true && String(r.returnedtypecode || '').toLowerCase() === logical);
  if (views.length === 0) return { present: false, detail: 'the table has no default Quick Find view' };
  if (views.length > 1) return { present: false, detail: `the table has ${views.length} default Quick Find views, so which one searches is ambiguous` };
  const stored = quickFindColumnsOf(views[0].fetchxml);
  if (stored.problem) return { present: false, detail: `${stored.problem}, so its find columns cannot be compared` };
  const same = stored.columns.length === expected.length && stored.columns.every((c, i) => c === expected[i]);
  return { present: same, detail: same ? '' : `expected find columns [${expected.join(', ')}], stored [${stored.columns.join(', ')}]` };
}

// True when the sitemap XML contains a `<tag ...>` start-tag whose attributes include every
// name="value" pair in `attrs` (order-independent, scoped to a single element). Used so icon/entity
// checks match on the intended element type rather than anywhere in the document.
function hasElement(xml, tag, attrs) {
  const re = new RegExp(`<${tag}\\b[^>]*>`, 'gi');
  const pairs = Object.entries(attrs);
  let m;
  while ((m = re.exec(xml)) !== null) {
    const startTag = m[0];
    if (pairs.every(([name, val]) => new RegExp(`\\b${escapeRe(name)}="${escapeRe(String(val))}"`, 'i').test(startTag))) return true;
  }
  return false;
}

// True when some `<SubArea ... DefaultDashboard="...">` in the sitemap points at `dashId`. Dataverse
// may store the GUID with braces and/or upper-cased, so compare normalized (braces stripped, lower).
function subareaHasDashboard(xml, dashId) {
  const norm = (s) => String(s).replace(/[{}]/g, '').toLowerCase();
  const target = norm(dashId);
  const re = /<SubArea\b[^>]*\bDefaultDashboard="([^"]*)"[^>]*>/gi;
  let m;
  while ((m = re.exec(xml)) !== null) if (norm(m[1]) === target) return true;
  return false;
}

// The live nav entries pointing at dashboard `dashId`, read by the nav-entry walk (liveNavEntries below):
// only a `SubArea` element directly under SiteMap/Area/Group counts, never one in a comment, a CDATA
// section, a processing instruction or elsewhere in the document. None when the walk cannot account for
// the sitemap (fail-closed), so nothing unreadable can vouch for an entry.
function dashboardNavEntries(xml, dashId) {
  const live = liveNavEntries(xml);
  return (live && live.get(subAreaTargetKey({ type: 'DashBoard', dashboardId: dashId }))) || [];
}

// True when a nav entry pointing at `dashId` also carries the dashboard launcher Url, e.g.
//   <SubArea Id="ops" Url="/workplace/home_dashboards.aspx" DefaultDashboard="{280948EC-…}" …>
// Read through the walk rather than by matching `<SubArea …>` start tags in the raw text, which would take
// a decoy in a comment or outside navigation carrying the Url as the entry. The Url is compared
// XML-decoded, as the runtime and the designer read it (isDashboardLauncherUrl, sitemap-merge.js).
function subareaDashboardHasLauncher(xml, dashId) {
  return dashboardNavEntries(xml, dashId).some((e) => isDashboardLauncherUrl(e.url));
}

// True when some sitemap `<SubArea GenPageId="<id>">` in the XML binds this page id. Generative-page
// subareas store the id in the GenPageId attribute SPECIFICALLY (vendor cds-maker-sdk.cjs:50 parses
// /GenPageId="([0-9a-fA-F-]{36})"/), so match THAT attribute only — a decoy id elsewhere on the
// SubArea start-tag (e.g. Url, Id) must NOT satisfy the check. Braces stripped, case-insensitive.
function subareaHasGenPage(xml, genPageId) {
  const norm = (s) => String(s).replace(/[{}]/g, '').toLowerCase();
  const target = norm(genPageId);
  const re = /<SubArea\b[^>]*\bGenPageId="([^"]*)"[^>]*>/gi;
  let m;
  while ((m = re.exec(String(xml || ''))) !== null) if (norm(m[1]) === target) return true;
  return false;
}

// True when any appShell subarea targets this page key (via `s.page === key`), indicating the sitemap
// MUST carry a `<SubArea GenPageId="…">` binding for this page. An unreferenced (headless) page has
// no sitemap entry to verify, so the page-subarea check is only emitted when this returns true.
function appShellReferencesPage(spec, key) {
  for (const a of (spec.appShell && spec.appShell.areas) || [])
    for (const g of a.groups || [])
      for (const s of g.subAreas || []) if (s && s.page === key) return true;
  return false;
}

// A feature check (`{ kind, target, status: pass | fail | unknown, detail }`, engine/features/tables/schema-feature-contract.js, engine/features/tables/date-behavior.js,
// engine/features/tables/field-security.js) into the report: pass and fail are checks, unknown is `unverified` with what could not be read.
function reportFeatureChecks(checks, add, unverified) {
  for (const c of checks) {
    // Named by its key without the key's first segment, e.g. `tableFlags:new_ticket.searchEnabled` -> new_ticket.searchEnabled,
    // `fieldSecurityProfile:hr:users:<id>` -> hr:users:<id>.
    const name = c.key.slice(c.key.indexOf(':') + 1);
    if (c.status === 'unknown') unverified.push(`${c.kind}:${name} (${c.detail})`);
    else add(c.kind, name, c.status === 'pass', c.status === 'pass' ? '' : c.detail);
  }
}
async function readOrNull(read) {
  try { return await read(); } catch (_) { return null; }
}

module.exports = { verifySpec, hasElement, subareaHasDashboard, subareaDashboardHasLauncher, liveNavEntries, subareaHasGenPage, appShellReferencesPage, layoutColumnNames, parseFetchXml, notesHostInspector };
