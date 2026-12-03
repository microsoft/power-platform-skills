#!/usr/bin/env node
// app-builder builder: turn a validated App Spec into a model-driven app via the
// headless @maker-studio/cds-maker-sdk (vendored, self-contained — see scripts/vendor/).
// Auth is the caller's: an az-token HttpClient is injected into the SDK. Idempotent — new,
// existing, and mixed environments all work. Dry-run by default; --apply writes.
//
// Usage:
//   node build-model-app.js --env <orgUrl> --spec @<app-folder>/app-spec.json [--apply]
//        [--sample-data] [--publish] [--verify] [--no-live-plan] [--stage <data|ui|app|publish>]
//        [--only <phases>] [--skip <phases>] [--from <phase>] [--to <phase>]
//        [--workspace <dir>]
//   phases: solution,data-model,sample-data,web-resources,views,charts,forms,commands,dashboards,app-shell,pages,ai-features,security,publish
//
// Protected configuration (`configurationIdentity: "stable-v1"`, references/app-spec-schema-advanced.md) is checked before the
// build's first service change. An apply is a full build or exactly --stage data (every other range is refused before anything
// is sent), and while protected configuration is in play --changed-only runs the full build too, never its no-op or pages-only
// apply (its snapshot does not describe the configuration rows). Each of these stops sends nothing:
//   configuration-edit-unsupported               an edit the protected path does not make (make it outside the plugin)
//   configuration-protected-removal-unsupported  a removal (a Custom API child, a bound value's clear)
//   create-identity-opt-in-required              the opt-in was removed while the binding store holds a declared item
//   create-identity-unverified                   the binding store or a namesake lookup cannot be used
//   create-identity-conflict                     a namesake or a row the binding does not hold stands where a row would go
//                                                (a single namesake: the stop says whether it can be adopted, and prints the
//                                                --authorize adopt:<kind>:<key>@<row id> approvals when it can)
//   create-completion-required                   an earlier create is incomplete: complete it under the same ids, or let it go
//                                                (the stop prints how: remove the item, pass the --authorize retire:... it
//                                                names, restore the item)
//   create-ownership-required                    rows to bind: pass each printed --authorize adopt:<kind>:... after checking it
//   configuration-row-not-found                  a bound row is gone (never replaced by a namesake)
//   managed-pending-intent-changed               the declaration changed while its create was unfinished
//   managed-settlement-pending                   an unfinished item the App Spec no longer declares: restore it, or stop
//                                                tracking it with the printed --authorize retire:<kind>:<key>@<attempt token>
//   managed-binding-store-unreadable             the binding store cannot be read
//   workspace-copy-unsent-edits                  a local copy differs from the server's: --authorize overwrite:<kind>:<key>
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { sha256 } = require('../engine/support/hash.js');
require('./lib/lexer-alone.js'); /* MODEL_APPS_LEXER_ALONE is sampled as this entry loads, as when it loaded the page readers */ const { lazyFunctions, lazyExport } = require('../engine/support/lazy-functions.js'); const { validateAppSpec, migrateAppSpec, normalizePageSource, normalizeLanguageCode } = lazyFunctions(() => require('./lib/app-spec.js'));
const { createEngineEntry, openBuildBindingGroups, protectedConfigurationInPlay, appUniqueName, compileFormIntent, resolveExistingFormId, normalizeFormId, settleOwedPublishes, collectOwedPublishes, settleOwedLengths } = lazyFunctions(() => require('./lib/sdk-build.js'));
const { stagePhasesOrResolve, PHASES } = require('../engine/support/stages.js');
// #455: resolves the authoring LCID over the transport hatch, BEFORE constructing the SDK that
// bakes it into the App/Form/Dashboard adapters.
const { isTransientHalt } = require('../engine/build/build-halts.js'); const { resolveAuthoringLanguage, findExistingTable, entityHasLocalizedLabels } = lazyFunctions(() => require('./lib/entity-provision.js'));
const { nodeTransport } = require('./host/node-transport.js');
const { createPublicationBarrier, describeWithheld } = lazyFunctions(() => require('./lib/publication-barrier.js'));
const { commandStateAuthorizationKeys } = require('./lib/command-state-contract.js');
const { makeThrottleBudget } = require('../engine/transport/throttle-budget.js');
const { workspaceBindingError, probeWorkspaceBindingError } = require('./lib/workspace-binding.js');
const { parseArgs, validateFlags, readAliasedFlag, readJsonArg, emitResult, dataverseRequest, readProvisionedLanguages, readOrgLanguageCode, preflightAuth, dataverseOrigin } = require('./lib/dataverse-auth.js');
const { openJournal } = lazyFunctions(() => require('./lib/build-journal.js'));
const { assertSafeOutputDir, assertPlainFileTarget, writeFileSafe, assertWorkspaceDir } = require('./lib/safe-fs.js');
const { diffPhases, summarizeDiff } = require('../engine/contract/phase-diff.js');
const { annotateContentHashes, appSourceFileErrors } = lazyFunctions(() => require('./lib/content-hash.js'));
const { baselinePath, confinedReader, writeBaseline, readBaseline, baselineForBuild } = lazyFunctions(() => require('./lib/deployed-baseline.js'));
const { runChangedOnlyApply, resolveLiveIdentity } = lazyFunctions(() => require('./lib/changed-only-flow.js')); const protectedConfigurationFull = () => require('./lib/changed-only-flow.js').PROTECTED_CONFIGURATION_FULL;
const applySnapshotStore = require('./lib/apply-snapshot-store.js');
const { sitemapTargets } = lazyFunctions(() => require('../engine/features/app/op-diff.js'));
const { navigationHolds } = require('../engine/contract/app-navigation.js');
// Unattended-mode detection lives in one module so /app-builder and /genpage cannot drift apart
// on what "unattended" means. Re-exported from here because callers and tests already import it
// from this file.
const { envTruthy } = require('./lib/interaction-mode.js');
// Auto-verify: after a successful --apply the build can reconcile the spec against what actually
// deployed, so a silent partial build surfaces in the same run instead of only on a separate manual
// `verify-model-app.js` pass. Reuses the read-only reconcile core + the SDK reader (DRY — same code the
// standalone verifier runs). The sibling CLI is safe to require (it has a `require.main` guard).
const { verifySpec } = lazyFunctions(() => require('./lib/verify-spec.js'));
const { readerFor } = require('./verify-model-app.js');
const { makeGenpageSdk } = lazyFunctions(() => require('./lib/genpage-sdk.js'));
const { leftOnDiskWarning } = require('../engine/support/left-on-disk.js');
const { engineBuildDeps, ENGINE_MADE } = require('./host/engine-build-deps.js');
const { createPassthroughCreates } = require('./lib/creates-passthrough.js');
// The configuration kinds (lib/configuration-artifacts.js): the --authorize tokens they claim, the --deployment-settings bindings, the
// send-once scope of their writes (lib/configuration-transport.js), and the connection inventory a reference's binding is proven
// against, read as list-connections.js reads it (the SDK first, pac when the SDK's route is refused).
const { configurationAuthorizationKeys, readDeploymentBindings } = require('./lib/configuration-artifacts.js');
const { readConnections } = lazyFunctions(() => require('./list-connections.js'));
const { isDeclaredView, compileViewIntent } = require('../engine/managed/view-reconcile.js');
const { approvalKey } = require('../engine/contract/declared-reconcile.js');
const { isDeclaredChart, compileChartIntent } = require('../engine/managed/chart-reconcile.js');
const { isDeclaredForm, formLayoutKey } = lazyFunctions(() => require('./lib/form-layout-reconcile.js'));
const { captionSharingNoteOf } = require('../engine/managed/form-caption-sharing.js');
const { isDeclaredDashboard, dashboardKey } = lazyFunctions(() => require('./lib/dashboard-reconcile.js'));
const { declaredFeatureOn } = require('../engine/contract/declared-features.js');
const { isDeclaredWebResource } = require('./lib/web-resource-reconcile.js');
const { makeWritesBlocking } = require('./lib/output-redaction.js');
// The lease one apply of an app holds for the whole of its work in the workspace (lib/app-operation-lease.js). The binding-group openers are handed the one writer port they read (engine/ports/writer.js leases.workspaceOf), the lease binding's own function, rather than the whole Node writer ports (lib/sdk-build.js nodeWriterPorts): a sample-data run (data.plan, data.add) opens the binding store and never ran the build facade (op-closure.test.js). On these two lines so that no line after them moves.
const { withAppBuildLease, applyWorkspaceOf } = require('./lib/app-operation-lease.js'); const OPENER_PORTS = Object.freeze({ leases: Object.freeze({ workspaceOf: applyWorkspaceOf }) });
const { assertConfigurationCreatesClear, acknowledgeQuarantines } = require('./lib/configuration-create-guard.js');
// The dry run's half of this command (engine/build/plan-run.js and plan-body.js) and the Node ports it reads this machine through.
const { planPortsOver, legacyCopiesCheck, planModuleLoader } = require('./host/build-plan-ports.js');
const { runPlanCommand } = lazyFunctions(() => require('../engine/build/plan-run.js'));
const { planBody } = lazyFunctions(() => require('../engine/build/plan-body.js'));
const { publicationRiskApproval } = lazyFunctions(() => require('./lib/managed-bindings.js'));
const { readVerifyManifest } = lazyFunctions(() => require('./lib/declared-form-io.js'));
const { emitSkillCompleted, createStepTally } = lazyFunctions(() => require('./lib/telemetry/skill-completed.js'));
const { createNodeEngine, rethrow } = require('./host/engine-node-core.js');
const { buildHostOf, engineInput, engineBootstrap, settleNet } = require('../engine/build/host-select.js');
const { isTranslationExport } = lazyFunctions(() => require('./lib/translation-labels.js'));
const { configurationSendOnce } = require('./lib/configuration-transport.js');
// The destructive-approval record's rules (engine/build/apply-approvals.js); its file I/O is below (readApprovalRecord, writeApprovalRecord).
const { normalizeApprovalRecord } = lazyFunctions(() => require('../engine/build/apply-approvals.js').createApplyApprovals({ normalizeFormId: (...args) => normalizeFormId(...args) }));
const buildSendOnce = (method, url, scope) => isTranslationExport(method, url) || configurationSendOnce(method, url, scope); // sent once, never retried

// The modules the legacy-copies check loads (host/build-plan-ports.js legacyCopiesCheck), each loaded through this entry's own
// require by the request string the entry names it by, at the first call that needs it: one instance per process, and a test that
// runs this entry with a module replaced by its request string (tests/helpers/reach-cli.js) replaces it for the plan too. A table of
// literal requires, not `require` handed on: the build route's lock keeps `require` from being a value, and the graph follows only a
// literal path.
const PLAN_MODULES = Object.freeze({
  './lib/maker-sdk.js': () => require('./lib/maker-sdk.js'),
  './lib/workspace-configuration-memory.js': () => require('./lib/workspace-configuration-memory.js'),
});
const entryRequire = planModuleLoader(PLAN_MODULES);
// #807: the check of the configuration copies an earlier plugin version left in the workspace (host/build-plan-ports.js
// legacyCopiesCheck), which an apply runs here and a dry run through its ports.
const assertLegacyConfigurationCopiesClean = legacyCopiesCheck(entryRequire);
// The bindings a dry run's ports call (host/build-plan-ports.js planPortsOver): this entry's own, taken above as it loaded (or in
// their lazy groups, at the first call of any), so a dry run calls each as this entry always called it.
const entryCaptures = () => ({
  randomUUID, nodeTransport, dataverseRequest, readProvisionedLanguages, assertConfigurationCreatesClear, acknowledgeQuarantines,
  createPassthroughCreates, createEngineEntry, createPublicationBarrier, annotateContentHashes, baselinePath, confinedReader, readConnections,
  assertLegacyConfigurationCopiesClean,
});

// Whether this invocation's build needs the workflow effect gate (a rule or a business process flow is declared) and the managed-create
// gate (protected configuration is in play on an apply). The engine host is told them (engineInput).
const gatePredicates = ({ spec, env, workspaceDir, opts }) => Object.freeze({
  workflow: () => declaredFeatureOn('rules') || declaredFeatureOn('bpf'),
  managed: () => opts.apply && protectedConfigurationInPlay(spec, { apply: true, env, workspaceDir, appDir: opts.appDir, ports: OPENER_PORTS }),
});

// The build's own `--verify` reader, from everything a construction made (`made`): the same readers standalone verify gets (verify-model-app.js),
// so a check that needs one of them is never silently weaker inline. It takes the whole makeSdk result, not a hand-picked list, because a
// reader this call forgets fails every entry it checks: commandStates' rows are read with `commandStateClient`, and without it every declared
// entry failed inline verify after the build had applied it.
function inlineVerifyReader(made, spec, { genpage, workspaceDir, ...readers }) {
  return readerFor(made.provisionSdk, appUniqueName(spec), {
    genpage, workspaceDir, isolatedReader: made.isolatedReader, ...readers,
    ...(made.commandStateClient ? { commandStateClient: made.commandStateClient } : {}),
  });
}
// Pre-flight collision check: does an app (by deterministic unique name) or the solution already
// exist? A match is NOT an error — the build idempotently UPDATES it — but the user should know they
// are editing an existing app, not creating a fresh one. Best-effort (reads only). `provision` is
// the header-less SDK client. Returns { appExists, solutionExists, appUnique, solutionName }.
async function checkCollisions(spec, provision) {
  const odataLit = (v) => String(v == null ? '' : v).replace(/'/g, "''");
  const solutionName = spec.solution && spec.solution.uniqueName;
  const appUnique = appUniqueName(spec);
  const [sol, app] = await Promise.all([
    solutionName
      ? provision.queryRecords('solution', { select: ['solutionid'], filter: `uniquename eq '${odataLit(solutionName)}'`, top: 1 })
      : Promise.resolve([]),
    provision.queryRecords('appmodule', { select: ['appmoduleid'], filter: `uniquename eq '${odataLit(appUnique)}'`, top: 1 }),
  ]);
  return {
    appExists: !!(app && app[0] && app[0].appmoduleid),
    solutionExists: !!(sol && sol[0] && sol[0].solutionid),
    appUnique,
    solutionName,
  };
}

// Read-only discovery for the op-diff safety gate. Gathers ONLY what classifyOps needs — the collision
// result, deployed EXPLICIT-layout forms (an auto layout never prunes, so it can't be destructive), and
// the deployed app's sitemap targets — using read-only SDK calls (queryRecords via checkCollisions, then
// findArtifact/fetchArtifact + getArtifact). No writes. `provision` is the header-less SDK client.
// Returns the `discovered` shape classifyOps consumes.
async function discoverOpDiffState(spec, provision) {
  const collision = await checkCollisions(spec, provision);
  // Explicit-layout forms only. compileFormIntent needs no notesClassId here — that id only affects the
  // non-field notes cell, never the field-logical set formRemovals compares (artifact-intent.js).
  const forms = [];
  for (const f of spec.forms || []) {
    // A declared form never reaches this gate: its build keeps a control it does not declare and never deletes one
    // (engine/features/forms/form-layout-reconcile.js), and validation refuses `prune` on it, so a field found only on the deployed
    // form is not a removal and must not be refused as one.
    if (declaredFeatureOn('forms') && isDeclaredForm(f)) continue;
    const def = compileFormIntent(spec, f, {});
    if (!def.__explicitLayout || def.__prune === false) continue;
    // Resolve by (entity, name, TYPE) — NOT name alone. A table routinely has same-named Main / Quick View
    // / Card forms, so a name-only lookup matched multiple rows and the SDK's AmbiguousArtifactError halted
    // this preflight (fail-closed), blocking the edit. Type-scoped resolution targets the requested form.
    // The lookup's MetadataCache answer is also the lag of a table created moments ago (#796), so it says "no form" only when the
    // table itself reads absent; a table that is there keeps the failure, and the gate stops rather than miss a form it would check.
    // The table is asked about exactly as the data-model step asks (lib/entity-provision.js findExistingTable): this read runs BEFORE
    // that step creates the table, so for a table whose labels are localized an inconclusive narrow read is read again and, if it stays
    // inconclusive, stops the gate — never settled by the broad, label-bearing table list, which ahead of a localized create makes
    // Dataverse keep only the base-language label. A table the spec does not declare is never created by the build, so it has no such hazard.
    const declared = (spec.entities || []).find((e) => String(e && e.schemaName).toLowerCase() === def.entityLogicalName);
    const hasLocalizedLabels = !!declared && entityHasLocalizedLabels(declared);
    const tableAbsent = async () => (await findExistingTable(provision, def.entityLogicalName, { hasLocalizedLabels })) === null;
    const id = await resolveExistingFormId(provision, def, { tableNotInCache: tableAbsent });
    if (!id) continue; // not deployed yet → nothing to prune
    await provision.fetchArtifact('form', id); // seed the workspace copy so getArtifact can read it
    forms.push({ formId: id, label: `form "${f.name || f.entity}" (${String(f.entity).toLowerCase()})`, deployedForm: await provision.getArtifact('form', id) || {}, def });
  }
  // Sitemap removals only make sense when the app already exists (a fresh app has no deployed sitemap) and the build will write a navigation. A spec
  // whose appShell has no `areas` array is refused by the navigation check before anything is written (engine/contract/app-navigation.js: `appDef` has nothing to
  // build a sitemap from), so listing every live entry as dropped would ask the maker to authorize a removal the build is then going to refuse.
  let sitemap = null;
  if (navigationHolds(spec).declared && collision.appExists) {
    const appId = await provision.findArtifact('app', { uniqueName: collision.appUnique });
    if (appId) {
      await provision.fetchArtifact('app', appId);
      const deployed = await provision.getArtifact('app', appId) || {};
      sitemap = { deployedTargets: sitemapTargets(deployed.siteMap || {}), wantTargets: sitemapTargets(spec.appShell) };
    }
  }
  return { collision, forms, sitemap };
}

function destructiveApprovalPath(workspaceDir) {
  return workspaceDir ? path.join(workspaceDir, require('../engine/build/apply-approvals.js').DESTRUCTIVE_APPROVAL_FILE) : null;
}

// One read yields both the record and the fingerprint of the bytes it was parsed from, so the record a
// build compares with and the one it later claims as "the record I saw" cannot differ.
function readApprovalRecord(workspaceDir) {
  const file = destructiveApprovalPath(workspaceDir);
  if (!file) return { exists: false, file, record: null, fingerprint: null };
  let raw;
  try {
    raw = fs.readFileSync(file);
  } catch (err) {
    if (err && err.code === 'ENOENT') return { exists: false, file, record: null, fingerprint: null };
    return { exists: true, file, error: err, fingerprint: `unreadable:${(err && err.code) || 'error'}` };
  }
  const fingerprint = sha256(raw);
  try {
    const record = normalizeApprovalRecord(JSON.parse(raw.toString('utf8')));
    if (!record) throw new Error('record has an unsupported shape');
    return { exists: true, file, record, fingerprint };
  } catch (err) {
    return { exists: true, file, error: err, fingerprint };
  }
}

// The content fingerprint of the record on disk, or null when there is none. A file that cannot be
// read gets a fingerprint no build ever wrote, so an owner check never consumes or replaces it.
function approvalFingerprint(workspaceDir) {
  return readApprovalRecord(workspaceDir).fingerprint;
}

// Writes atomically and returns the fingerprint of what it wrote.
function writeApprovalRecord(workspaceDir, removals, runId) {
  const file = destructiveApprovalPath(workspaceDir);
  if (!file) return null;
  // Same rule as the workspace check above: a link at the workspace, or at the approval
  // file name, must not be followed. writeFileSafe replaces a plain file and refuses a link.
  assertSafeOutputDir(workspaceDir, { create: true });
  const text = JSON.stringify({ schemaVersion: 1, generatedAt: new Date().toISOString(), ...removals, runId }, null, 2) + '\n';
  writeFileSafe(file, text);
  return sha256(text);
}

function deleteApprovalRecord(workspaceDir) {
  const file = destructiveApprovalPath(workspaceDir);
  if (!file) return;
  try { fs.unlinkSync(file); } catch (err) { if (!err || err.code !== 'ENOENT') throw err; }
}

// The validation every build runs on load, with the profile its caller asked for. An APPLY never validates under the structural profile: that profile
// is for reading a spec (teardown, preview), and it takes the findings an earlier release accepted — an unknown key on a view, which the build drops —
// as warnings, so a build under it would write the view without that part. The same gate runs before a --changed-only apply may report a success
// without building (see main), so a spec a build refuses is never certified by a no-op.
function validateForBuild(spec, opts) {
  if (opts.apply && opts.profile === 'structural') {
    return { ok: false, errors: ["a build that applies cannot validate under the 'structural' profile, which reads a spec to tear it down or preview it and lets findings through that a build must refuse: use 'plan' or 'deploy'"] };
  }
  return validateAppSpec(spec, { profile: opts.profile || 'deploy' });
}

async function buildModelApp(spec, opts, deps) {
  const v = validateForBuild(spec, opts);
  if (!v.ok) {
    return { ok: false, errors: v.errors };
  }
  const fileErrors = appSourceFileErrors(spec, opts.appDir);
  if (fileErrors.length) return { ok: false, errors: fileErrors };
  // The cut between the command's two halves: a dry run is the engine's plan body, over the caller's own `deps`.
  if (!opts.apply) return planBody(spec, opts, deps, v, NODE_PLAN);
  // An APPLY runs under the app's build lease (lib/app-operation-lease.js), from the approval record it reads at its start, through every attempt
  // of the retry loop below and its waits, the settlement of what a halted run owes, the inline verify and the journal's close: a second apply of
  // the same app in the same workspace is refused before any of that. The CLI hands its own lease in (`opts.buildLease`), and it is borrowed; a
  // caller that holds none gets one taken here, and let go when this returns or throws.
  return withAppBuildLease({ workspaceDir: applyWorkspaceOf(opts), appUniqueName: appUniqueName(spec), buildLease: opts.buildLease, warn: deps.warn },
    (buildLease) => buildModelAppHeld(spec, opts, deps, v, buildLease));
}

// The cut between the command's two halves. A dry run (no --apply) is the engine's plan body (engine/build/plan-body.js), over the
// caller's own `deps` and, where they have none, what this process holds (NODE_PLAN): the run's id, the wait, the clock and the draw
// of a retry's backoff, and — for a caller with no root, as buildModelAppHeld makes them — the create port, the connection inventory
// and a publication barrier, each through this entry's own binding at the moment the body asks. An apply is buildModelAppHeld below.
const NODE_URL = Object.freeze({ parse: (text) => require('./lib/contract-host.js').parseUrlFacts(text) });
const NODE_PLAN = Object.freeze({
  runId: () => randomUUID(),
  sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
  clock: () => Date.now, // the clock itself: the body takes it where it resolves its dependencies and calls it bare, as an apply takes Date.now
  random: () => Math.random(),
  creates: () => createPassthroughCreates(),
  connections: (env) => async () => (await readConnections(env)).value,
  publicationBarrier: () => createPublicationBarrier(),
  url: NODE_URL,
});

// The body of an apply (engine/build/apply-body.js), made over this entry's host the first time an apply runs. Each member calls this
// entry's own binding as the body called it before it moved: a function taken at import, or in its lazy group at the first call of
// any, called bare; the apply-snapshot store's lease through the module object, read at the call. `wait`, `clock` and `random` are
// what the body took where `deps` has none: a timer wait, the clock function itself (called bare, as Date.now was) and the draw
// function itself (handed to a retry's backoff at each wait).
const bare = (fn) => (...args) => fn(...args);
const APPLY_HOST = Object.freeze({
  readApprovalRecord: bare(readApprovalRecord), approvalFingerprint: bare(approvalFingerprint), writeApprovalRecord: bare(writeApprovalRecord), deleteApprovalRecord: bare(deleteApprovalRecord),
  applySnapshotStore: Object.freeze({ acquireLease: (...args) => applySnapshotStore.acquireLease(...args), releaseLease: (...args) => applySnapshotStore.releaseLease(...args) }),
  randomUUID: bare(randomUUID), wait: NODE_PLAN.sleep, clock: NODE_PLAN.clock, random: () => Math.random, url: NODE_URL,
  discoverOpDiffState: bare(discoverOpDiffState), createPassthroughCreates: bare(createPassthroughCreates), readConnections: bare(readConnections), createPublicationBarrier: bare(createPublicationBarrier),
  describeWithheld: bare(describeWithheld), openBuildBindingGroups: bare(openBuildBindingGroups), collectOwedPublishes: bare(collectOwedPublishes), settleOwedPublishes: bare(settleOwedPublishes),
  settleOwedLengths: bare(settleOwedLengths), appUniqueName: bare(appUniqueName), normalizePageSource: bare(normalizePageSource), readVerifyManifest: bare(readVerifyManifest),
  applyWorkspaceOf: bare(applyWorkspaceOf), openerPorts: OPENER_PORTS, normalizeFormId: bare(normalizeFormId),
});
const { buildModelAppHeld } = lazyFunctions(() => require('../engine/build/apply-body.js').createApplyBody(APPLY_HOST));

function list(v) {
  return typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
}

// Read the language flag from either spelling, rejecting a conflicting pair rather than silently
// preferring one.
const readLanguageFlag = (flags) => readAliasedFlag(flags, 'language-code', 'languageCode');

// `--authorize <key>`, repeatable, consents to ONE destructive schema change the spec declares, and to nothing else:
//   dateTimeBehavior:<table>.<column>   a one-way Date and Time behaviour change of a column the table already has
//   isSecured:<table>.<column>          unsecuring a secured column, which deletes every permission any profile holds on it
//   tableFlags:<table>                  turning duplicate detection off, which unpublishes the table's duplicate rules
// and to ONE approval a declared view, chart or Quick Find view asks for, named by the artifact's family and id:
//   adopt:view:<table>/<name>           taking over an existing view of that name the spec (reconcile: "declared") has not managed
//   adopt:chart:<table>/<name>          the same for a declared chart (engine/managed/view-reconcile.js, engine/managed/chart-reconcile.js)
//   overwrite:view:<table>/<name>       replacing the changes made on the server since the build last wrote it, or a local copy
//   overwrite:chart:<table>/<name>      that differs from the server's (sdk-build.js, refuseUnsentCopy)
//   overwrite:quickfind:<table>         replacing a local copy of a table's Quick Find view (entities[].quickFind) that differs
//                                       from the server's; a Quick Find view is never adopted and has no server drift
//   overwrite:<kind>:<declared key>     replacing a protected configuration item's local copy (configurationIdentity "stable-v1";
//                                       kind customApi, environmentVariable, connectionReference or duplicateRule) that differs
//                                       from the server's (lib/configuration-protected.js; read by configurationAuthorizationKeys)
//   adopt:<kind>:<declared key>         binding the row of a protected configuration item that an earlier, unfinished build may have
//   adopt:<child kind>:<key>/<child>    created and whose answer was lost (child kind environmentVariableValue, customApiRequestParameter,
//                                       customApiResponseProperty or duplicateRuleCondition; both parts percent-encoded), exactly as
//                                       the stop printed it; one row each, a root's never covers its children (configurationApprovals)
//   adopt:<kind>:<key>@<row id>[+<digest>]  binding a protected configuration item's namesake, a row a maker made before the
//   adopt:<child kind>:<key>/<child>@<row id>  opt-in at an id the plugin did not derive, at its own id, sending nothing; exactly
//                                       as the create-identity-conflict stop printed them, one per row (the digest pins the
//                                       fields the build would then change; lib/configuration-protected.js adoptionOf). Kept as
//                                       adopt-row:..., apart from every plain approval; a token whose two readings both name a
//                                       declared item is refused (CONFIGURATION_ADOPT_AMBIGUOUS). Environment variables,
//                                       connection references and Custom APIs only: a duplicate rule is never adopted, so its
//                                       and its conditions' tokens keep only the plain reading above, as in 2.24.0
//   retire:<kind>:<key>@<attempt token>  letting the binding store stop tracking ONE unfinished protected configuration attempt of an
//                                       item the spec no longer declares, which may have been sent, exactly as the managed-settlement-
//                                       pending stop printed it (lib/configuration-protected.js pendingSweep); rows it may have created
//                                       stay in the environment, unmanaged, and nothing is deleted. Read with or without the opt-in;
//                                       a key the spec declares is refused (CONFIGURATION_RETIRE_DECLARED) (configurationRetirements)
// The family is part of the key because ids collide across families: a view and a chart may share <table>/<name>, and a view
// may be named "quickFind". Each approval is stored under its family-typed id (reconcile-common.js approvalKey, the flag minus
// its verb) and each guard asks only for its own family, so consent to one artifact never reaches another. The untyped form
// adopt:<table>/<name> / overwrite:<table>/<name> is still read when it names exactly one declared artifact — a view, a chart, or
// (overwrite:<table>/quickFind) a table's Quick Find view; one that could mean several, such as a view and a chart of one name or a
// view named "quickFind" on a table that declares quickFind, is refused, before any write, with the typed keys it could mean. Every refusal prints its artifact's typed key.
// The two approvals are separate Sets (opts.authorizedAdoption, opts.authorizedOverwrite), so consent to one is never consent to the
// other or to a destructive schema change.
// A declared business rule (businessRules[].reconcile "declared", lib/rule-settlement.js) takes adopt only, by its table and name:
//   adopt:rule:<table>/<name>           binding an existing rule of that name whole, or re-adopting one changed outside the spec
// (the untyped adopt:<table>/<name> reads it too when it names nothing else). A rule is never overwritten by an approval.
// A declared business process flow (businessProcessFlows[].reconcile "declared", lib/bpf-settlement.js) likewise, adopt only:
//   adopt:bpf:<table>/<name>            binding an existing flow of that name whole, or re-adopting one changed outside the spec
// and to ONE approval a declared web resource (reconcile: "declared", engine/features/web-resources/web-resource-reconcile.js) asks for, by its whole name:
//   adopt:webresource:<name>            writing the spec's content to an existing web resource the spec has not managed before
//   overwrite:webresource:<name>        replacing content changed on the server since the build last wrote it
// A web resource's approvals are typed too and kept in Sets of their own (opts.authorizedWebResourceAdoption,
// opts.authorizedWebResourceOverwrite): its name may hold '/', so `contoso_case/script` can be both a view's id and a web resource's
// name, and no view, chart or untyped key ever approves a web resource.
// and to the maker's acceptance of ONE managed publish whose answer was lost and that no fresh read can settle:
//   publication-risk:table:<table>/<dispatch>    accepting that the lost publish <dispatch> of the table may still complete
//   publication-risk:dashboard:<id>/<dispatch>  (managed-bindings.js acceptUncertainPublication); the same for a dashboard
// The dispatch is part of the key, exactly as the stop printed it, so a key printed for one lost publish never accepts a later
// one of the same scope. It is recorded only as the run's store opens, before any write, for the unconfirmed publication the
// store then holds under exactly that scope and dispatch (acceptPublicationRiskAtStart); that run still stops, and the next run
// publishes after the usual checks. A key that matches none is reported unused and grants nothing later in the run (a stop of
// the same run only prints the key for the next one, offerPublicationRisk). No other key implies it.
// It is deliberately not implied by --allow-destructive: that flag approves the form and sitemap removals the build lists, and a
// consent to delete security or to convert stored dates must name the column it is for. The build's refusal of such a change names
// the exact key, so the maker reads what will happen, then runs the build again with it. A key is refused unless the spec declares
// the change it consents to, so a stale or mistyped key cannot authorize something else later. Table and column names are matched
// case-insensitively, as the build matches them; a view or chart name is matched exactly, as the reconcile keys it.
// parseArgs keeps only the last value of a repeated flag, so the keys are read from argv.
function authorizationKeys(argv, spec) {
  const raw = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--authorize') { raw.push(argv[i + 1]); i += 1; } else if (typeof a === 'string' && a.startsWith('--authorize=')) raw.push(a.slice('--authorize='.length));
  }
  const lower = (s) => String(s || '').toLowerCase();
  // The configuration kinds' tokens, <kind>:<declared key>:<field> (e.g. connectionReference:contoso_sp:connectionId, environmentVariableValue:contoso_ApiKey:value),
  // are claimed first and checked against the spec by their own grammar (lib/configuration-artifacts.js); every other token is read below exactly as before.
  // No operating system can pass NUL in a process argument (Node's spawnSync throws ERR_INVALID_ARG_VALUE), so a key holding one can never be pasted
  // back as the one argument a hint asks for; it is refused by name here rather than read as a view or chart name by the patterns below.
  const hasNul = (k) => typeof k === 'string' && k.includes('\u0000');
  const nulKeys = raw.filter(hasNul);
  // commandStates' tokens (overwrite:command-state:..., publish:command-state-table:...) are claimed before them, and a token in either
  // family that names no declared row or table is refused (lib/command-state-contract.js); the rest go on exactly as before.
  const commandStates = commandStateAuthorizationKeys(raw.filter((k) => !hasNul(k)), spec);
  const configuration = configurationAuthorizationKeys(commandStates.rest, spec);
  const keys = new Set(configuration.keys);
  const adopt = new Set();
  // overwrite:<configuration kind>:<declared key> (a protected item's local copy, lib/configuration-protected.js) is claimed and checked
  // there and stored as <kind>:<key>, a family no view, chart or other approval spells.
  const overwrite = new Set(configuration.overwrite || []);
  const problems = nulKeys.map((key) => `'${key.replace(/\u0000/g, '\\u0000')}' holds a NUL character (U+0000), which a command-line argument cannot carry; give the item a name without it`).concat(configuration.problems.map(({ token, code }) => (code === 'CONFIGURATION_AUTHORIZATION_UNKNOWN_ITEM'
    ? `'${token}' names a configuration item the spec does not declare`
    : code === 'CONFIGURATION_OVERWRITE_UNPROTECTED'
      ? `'${token}' replaces a protected configuration item's local copy, and the spec does not set configurationIdentity "stable-v1", so there is no such copy to replace`
      : code === 'CONFIGURATION_ADOPT_UNPROTECTED'
        ? `'${token}' binds a row of a protected configuration item, and the spec does not set configurationIdentity "stable-v1", so there is no such row to bind`
        : code === 'CONFIGURATION_ADOPT_INVALID'
          ? `'${token}' is not adopt:<kind>:<declared key> or adopt:<child kind>:<declared key>/<declared child>, as a configuration stop prints it (ending @<row id> when it adopts a namesake)`
          : code === 'CONFIGURATION_ADOPT_AMBIGUOUS'
            ? `'${token}' reads both as the approval of one declared configuration item and, ending @<row id>, as the adoption of another's namesake; it approves neither. Rename one of the two keys`
            : code === 'CONFIGURATION_RETIRE_DECLARED'
              ? `'${token}' stops tracking a configuration item the spec still declares; a build of its declaration settles it instead. Remove the declaration first, or drop the approval`
              : code === 'CONFIGURATION_RETIRE_INVALID'
                ? `'${token}' is not retire:<kind>:<key>@<attempt token>, as the managed-settlement-pending stop prints it`
                : `'${token}' is not <kind>:<declared key>:<field> for a field a configuration change can consent to`)));
  problems.push(...commandStates.problems);
  // The ids each approval family's artifacts carry in this spec. A view's or chart's is the reconcile's intent key, `<table>/<name>`
  // with the table in lower case (a spec whose declared artifact does not compile fails validation before any key is used); a Quick
  // Find view's (entities[].quickFind, engine/features/views/quick-find.js) is its table, in lower case.
  // A declared form's (forms[].reconcile "declared", engine/features/forms/form-layout-reconcile.js) is its layout key, `<table>/<form type>/<name>`,
  // all in lower case (formLayoutKey); only while the declared form build is on (engine/contract/declared-features.js), as validation allows it.
  const declared = { view: new Set(), chart: new Set(), quickfind: new Set(), form: new Set() };
  if (declaredFeatureOn('forms')) {
    for (const f of (spec && Array.isArray(spec.forms) ? spec.forms : [])) if (isDeclaredForm(f)) declared.form.add(formLayoutKey(f));
  }
  // A declared dashboard's (dashboards[].reconcile "declared", lib/dashboard-reconcile.js) is its key as the helper spells it
  // (dashboardKey: its `key`, or its name in lower case), and each of its tiles' is `<key>/<tile key>`; only while the declared
  // dashboard build is on. The helper matches approvals exactly, so a key typed in any case is mapped back to that spelling here
  // (validation refuses two declared dashboards whose keys differ only in case, and two tiles of one dashboard alike).
  //   dashboards: Map(lower key -> { key, tiles: Map(lower tile key -> '<key>/<tile key>') })
  const dashboards = new Map();
  if (declaredFeatureOn('dashboards')) {
    for (const d of (spec && Array.isArray(spec.dashboards) ? spec.dashboards : [])) {
      if (!isDeclaredDashboard(d)) continue;
      const key = dashboardKey(d);
      const tiles = new Map();
      for (const t of (Array.isArray(d.tiles) ? d.tiles : [])) if (t && typeof t.key === 'string' && t.key) tiles.set(lower(t.key), `${key}/${t.key}`);
      if (key) dashboards.set(lower(key), { key, tiles });
    }
  }
  // The declared dashboard or tile `text` names: { root: true, id } for a dashboard, { root: false, id } for one tile, or null.
  // A dashboard key never holds '/' (validation), so only the last '/' can split a tile key off; both readings are still tried,
  // and a text that could be either is refused by the caller as ambiguous.
  const dashboardTargets = (text) => {
    const out = [];
    const root = dashboards.get(lower(text));
    if (root) out.push({ root: true, id: root.key });
    const cut = String(text).lastIndexOf('/');
    if (cut > 0) {
      const owner = dashboards.get(lower(String(text).slice(0, cut)));
      const tile = owner && owner.tiles.get(lower(String(text).slice(cut + 1)));
      if (tile) out.push({ root: false, id: tile });
    }
    return out;
  };
  // A declared business rule's (businessRules[].reconcile "declared", lib/rule-settlement.js) and a declared business process flow's
  // (businessProcessFlows[].reconcile "declared", lib/bpf-settlement.js bpfKey) approval id is `<table>/<name>`, the
  // table in lower case and the name as written: the helper's approval id, whatever `key` the rule or flow has. Only while that
  // feature's declared build is on. The helpers match approvals exactly, so a key typed in any case is mapped back to that spelling here
  // (validation refuses two declared rules, or two flows, on one table whose names differ only in case). A rule or flow is adopted whole
  // and never overwritten by an approval, so it takes adopt only. `reconcile === 'declared'` is isDeclaredRule / isDeclaredBpf, inlined:
  // those helpers load the creates catalog, which a default build must not reach (tests/creates-port.test.js).
  //   workflows.rule, workflows.bpf: Map(lower id -> id)
  const workflows = { rule: new Map(), bpf: new Map() };
  const workflowNoun = { rule: 'business rule', bpf: 'business process flow' };
  if (declaredFeatureOn('rules')) {
    for (const r of (spec && Array.isArray(spec.businessRules) ? spec.businessRules : [])) {
      if (r && r.reconcile === 'declared' && typeof r.entity === 'string' && typeof r.name === 'string') workflows.rule.set(lower(`${r.entity}/${r.name}`), `${lower(r.entity)}/${r.name}`);
    }
  }
  if (declaredFeatureOn('bpf')) {
    for (const f of (spec && Array.isArray(spec.businessProcessFlows) ? spec.businessProcessFlows : [])) {
      if (f && f.reconcile === 'declared' && typeof f.entity === 'string' && typeof f.name === 'string') workflows.bpf.set(lower(`${f.entity}/${f.name}`), `${lower(f.entity)}/${f.name}`);
    }
  }
  // Why `verb` cannot approve the declared workflow `id` of `family`, or null when it can: only adopt binds one.
  const workflowVerbProblem = (key, verb, family, id) => (verb === 'adopt' ? null
    : `'${key}' is not an approval a declared ${workflowNoun[family]} takes: it is adopted whole, never overwritten by an approval (use adopt:${approvalKey(family, id)} with a declaration that names its whole current body)`);
  for (const v of (spec && Array.isArray(spec.views) ? spec.views : [])) {
    if (isDeclaredView(v)) { const { intent } = compileViewIntent(v); if (intent) declared.view.add(intent.key); }
  }
  for (const ch of (spec && Array.isArray(spec.charts) ? spec.charts : [])) {
    if (isDeclaredChart(ch)) { const { intent } = compileChartIntent(ch); if (intent) declared.chart.add(intent.key); }
  }
  for (const e of (spec && Array.isArray(spec.entities) ? spec.entities : [])) {
    if (e && e.quickFind && typeof e.schemaName === 'string') declared.quickfind.add(lower(e.schemaName));
  }
  // A declared web resource's key is its name, lower-cased, as engine/features/web-resources/web-resource-reconcile.js keys it. Validation refuses a declared
  // web resource whose name another entry shares, letter case aside (app-spec.js); each key still counts the declared resources it
  // would name, so this parser is safe on its own.
  const webResourceAdopt = new Set();
  const webResourceOverwrite = new Set();
  const declaredWebResources = new Map();
  for (const wr of (spec && Array.isArray(spec.webResources) ? spec.webResources : [])) {
    if (isDeclaredWebResource(wr) && typeof wr.name === 'string') declaredWebResources.set(lower(wr.name), (declaredWebResources.get(lower(wr.name)) || 0) + 1);
  }
  // An untyped key that spells a declared web resource's name is not that resource's approval. Its own branch below refuses it or
  // keeps it for the view or chart it names; when it is refused, the refusal also says which typed key the maker meant.
  const webResourceHints = [];
  // One entry per approval family: the verbs it takes, how its id is read from the key (null: not an id of this family), and what
  // the spec must declare for the key to approve anything. A new family is one more entry (a web resource's approvals are read in the
  // loop first, into Sets of their own).
  // <table>/<name>: the name may hold spaces, ':' and '/', so only the first '/' splits.
  const tableAndName = (text) => { const m = /^([A-Za-z0-9_]+)\/(.+)$/.exec(text); return m ? `${lower(m[1])}/${m[2]}` : null; };
  const families = {
    view: { verbs: ['adopt', 'overwrite'], id: tableAndName, needs: 'a view with reconcile: "declared"' },
    chart: { verbs: ['adopt', 'overwrite'], id: tableAndName, needs: 'a chart with reconcile: "declared"' },
    quickfind: { verbs: ['overwrite'], id: (text) => (/^[A-Za-z0-9_]+$/.test(text) ? lower(text) : null), needs: 'a table that declares quickFind' },
    // <table>/<form type>/<name>, matched in any case: the form's key is lower case throughout (formLayoutKey), as the build matches forms.
    form: { verbs: ['adopt', 'overwrite'], id: (text) => (/^[A-Za-z0-9_]+\/[A-Za-z]+\/.+$/.test(text) ? lower(text) : null), needs: 'a form with reconcile: "declared"' },
  };
  const approve = (verb, family, id) => (verb === 'adopt' ? adopt : overwrite).add(approvalKey(family, id));
  // publication-risk:table:<table>/<dispatch> | publication-risk:dashboard:<id>/<dispatch> — the maker accepts the risk of the managed publish whose
  // answer was lost and that no fresh read can settle (managed-bindings.js acceptUncertainPublication). Kept in a Set of its
  // own, in the store's spelling (publicationRiskApproval), and never implied by any other key: the build accepts only the
  // approval an unconfirmed publication the store holds as the run starts carries, with its own scope and dispatch token
  // (acceptPublicationRiskAtStart). The scope is matched in any case, as the build names tables and dashboards; the dispatch
  // token is taken exactly as the stop printed it (a UUID; no white space, no '/'). A key with no dispatch is refused: a
  // decision about a scope alone could reach a publish of it the maker never saw.
  const publicationRisk = new Set();
  for (const key of configuration.unclaimed) {
    const risk = /^publication-risk:(table|dashboard):(.+)$/.exec(String(key));
    if (risk) {
      const parts = /^([^/]+)\/([^\s/]{1,128})$/.exec(risk[2]);
      const scope = !parts ? null : risk[1] === 'table' ? { type: 'table', table: lower(parts[1]) } : { type: 'dashboard', id: lower(parts[1]).replace(/^\{|\}$/g, '') };
      const ok = !!scope && (scope.type === 'table' ? /^[a-z0-9_]+$/.test(scope.table) : /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(scope.id));
      if (ok) publicationRisk.add(publicationRiskApproval(scope, parts[2]));
      else problems.push(`'${key}' is not publication-risk:table:<table>/<dispatch> or publication-risk:dashboard:<dashboard id>/<dispatch> (give the whole approval the stop printed: it names the lost publish it accepts)`);
      continue;
    }
    // adopt:webresource:new_/scripts/case.js | overwrite:webresource:new_casebanner — a declared web resource, by its whole name (any case).
    const resource = /^(adopt|overwrite):webresource:(.+)$/.exec(String(key));
    if (resource) {
      const named = declaredWebResources.get(lower(resource[2])) || 0;
      if (named === 1) (resource[1] === 'adopt' ? webResourceAdopt : webResourceOverwrite).add(lower(resource[2]));
      else if (named > 1) problems.push(`'${key}' names ${named} declared web resources that differ only in case, so it cannot say which one it approves (rename one of them)`);
      else problems.push(`'${key}' approves a web resource the spec does not declare with reconcile: "declared" (${lower(resource[2])})`);
      continue;
    }
    const spelled = /^(adopt|overwrite):(.+)$/.exec(String(key));
    if (spelled && declaredWebResources.has(lower(spelled[2]))) webResourceHints.push({ key: String(key), hint: `use ${spelled[1]}:webresource:${spelled[2]} for the declared web resource of that name` });
    const text = String(key);
    // adopt:dashboard:operations | overwrite:dashboard:operations | overwrite:dashboard:operations/open-orders — a declared
    // dashboard by its key, or one of its tiles by `<key>/<tile key>`, in any case. Only the dashboard takes adopt: the
    // dashboard is bound whole, so a tile has nothing to adopt on its own.
    const typedDashboard = /^(adopt|overwrite):dashboard:(.+)$/.exec(text);
    if (typedDashboard) {
      const [, verb, idText] = typedDashboard;
      const targets = dashboardTargets(idText);
      if (targets.length > 1) problems.push(`'${key}' could name the declared dashboard ${targets[0].id} or the tile ${targets[1].id}; give that dashboard a key without '/'`);
      else if (!targets.length) problems.push(`'${key}' approves an artifact the spec does not declare (it would need a dashboard with reconcile: "declared" keyed ${idText}, or a tile <key>/<tile key> of one)`);
      else if (verb === 'adopt' && !targets[0].root) problems.push(`'${key}' is not an approval a dashboard tile takes (a tile takes only overwrite:dashboard:<key>/<tile key>; adopt:dashboard:<key> binds the whole dashboard)`);
      else approve(verb, 'dashboard', targets[0].id);
      continue;
    }
    // adopt:rule:account/Require Email | adopt:bpf:account/Onboarding — a declared business rule or process flow by its table and
    // name, in any case.
    const typedWorkflow = /^(adopt|overwrite):(rule|bpf):(.+)$/.exec(text);
    if (typedWorkflow) {
      const [, verb, family, idText] = typedWorkflow;
      const id = workflows[family].get(lower(idText));
      if (!id) problems.push(`'${key}' approves an artifact the spec does not declare (it would need a ${workflowNoun[family]} with reconcile: "declared" named ${idText}, as <table>/<name>)`);
      else if (workflowVerbProblem(key, verb, family, id)) problems.push(workflowVerbProblem(key, verb, family, id));
      else approve(verb, family, id);
      continue;
    }
    // overwrite:quickfind:contoso_item | adopt:view:account/My Accounts | overwrite:chart:new_ticket/By Status
    const typed = /^(adopt|overwrite):([a-z]+):(.*)$/.exec(text);
    if (typed && Object.prototype.hasOwnProperty.call(families, typed[2])) {
      const [, verb, family, idText] = typed;
      const fam = families[family];
      const id = fam.id(idText);
      if (!fam.verbs.includes(verb)) problems.push(`'${key}' is not an approval a ${family} takes (it takes only ${fam.verbs.map((v) => `${v}:${family}:<id>`).join(' or ')})`);
      else if (id === null || !declared[family].has(id)) problems.push(`'${key}' approves an artifact the spec does not declare (it would need ${fam.needs}${id === null ? '' : ` with the id ${id}`})`);
      else approve(verb, family, id);
      continue;
    }
    // The untyped form, adopt:account/My Accounts | overwrite:new_ticket/Open Tickets: whichever single declared view, chart or form it
    // names. Candidates are found case-folded on both table and name, so two artifacts whose names differ only in case are both
    // candidates and the key is refused as ambiguous; a single view or chart candidate is still approved only on an exact name match,
    // as before (a form's key is lower case throughout, so it has no other spelling to match exactly).
    const untyped = /^(adopt|overwrite):([A-Za-z0-9_]+)\/(.+)$/.exec(text);
    if (untyped) {
      const verb = untyped[1];
      const wanted = `${lower(untyped[2])}/${untyped[3]}`;
      const candidates = [];
      for (const family of ['view', 'chart']) {
        for (const id of declared[family]) if (lower(id) === lower(wanted)) candidates.push({ family, id });
      }
      // A declared form's key has the same <table>/... shape (`<table>/<form type>/<name>`), so an untyped key may name one; its
      // key is lower case, so it matches in any case. It is one more candidate: a key that could also be a view or chart is refused.
      for (const id of declared.form) if (id === lower(wanted)) candidates.push({ family: 'form', id });
      // A declared dashboard's tile key, `<key>/<tile key>`, has the same shape too (a dashboard key may be a bare word): one more
      // candidate, matched in any case and approved in the helper's own spelling.
      for (const t of dashboardTargets(`${untyped[2]}/${untyped[3]}`)) candidates.push({ family: 'dashboard', id: t.id, root: t.root });
      // A declared business rule's or process flow's id is `<table>/<name>` too: one more candidate each, matched in any case and approved
    // in the helper's spelling.
      for (const family of Object.keys(workflows)) {
        const id = workflows[family].get(lower(`${untyped[2]}/${untyped[3]}`));
        if (id) candidates.push({ family, id });
      }
      // A table's Quick Find view is a view too, and takes an overwrite: an overwrite whose name is "quickFind" on a table that
      // declares quickFind might mean it. It is one more candidate: alone, overwrite:<table>/quickFind (that exact name) means it.
      const table = lower(untyped[2]);
      const quickFindToo = verb === 'overwrite' && lower(untyped[3]) === 'quickfind' && declared.quickfind.has(table);
      if (candidates.length + (quickFindToo ? 1 : 0) > 1) {
        const typedKeys = candidates.map((c) => `${verb}:${approvalKey(c.family, c.id)}`);
        if (quickFindToo) typedKeys.push(`overwrite:${approvalKey('quickfind', table)}`);
        problems.push(`'${key}' could approve more than one declared artifact; name the one you mean with its typed key: ${typedKeys.join(' or ')}`);
      } else if (candidates.length === 1 && candidates[0].family === 'dashboard' && !candidates[0].root && verb === 'adopt') {
        problems.push(`'${key}' names the tile ${candidates[0].id} of a declared dashboard, which takes only overwrite:dashboard:${candidates[0].id} (adopt:dashboard:<key> binds the whole dashboard)`);
      } else if (candidates.length === 1 && workflows[candidates[0].family] && workflowVerbProblem(key, verb, candidates[0].family, candidates[0].id)) {
        problems.push(workflowVerbProblem(key, verb, candidates[0].family, candidates[0].id));
      } else if (candidates.length === 1 && (candidates[0].family === 'form' || candidates[0].family === 'dashboard' || workflows[candidates[0].family] || candidates[0].id === wanted)) {
        approve(verb, candidates[0].family, candidates[0].id);
      } else if (quickFindToo && candidates.length === 0 && untyped[3] === 'quickFind') {
        approve(verb, 'quickfind', table);
      } else if (quickFindToo) {
        problems.push(`'${key}' does not name a declared view or chart; to replace the local copy of ${table}'s Quick Find view use overwrite:${approvalKey('quickfind', table)}`);
      } else {
        const others = [declared.form.size ? 'a form' : '', dashboards.size ? 'a dashboard tile' : '', ...Object.keys(workflows).map((f) => (workflows[f].size ? `a ${workflowNoun[f]}` : ''))].filter(Boolean);
        problems.push(`'${key}' approves an artifact the spec does not declare (it would need a view or chart${others.length ? `, or ${others.join(' or ')},` : ''} with reconcile: "declared" keyed ${wanted})`);
      }
      continue;
    }
    // The untyped dashboard, adopt:operations | overwrite:operations | overwrite:ops-board/map: a declared dashboard's key alone, or
    // a tile key the branch above could not read (a dashboard key may hold '.' or '-'), in any case. A declared web resource of the
    // same name makes it ambiguous.
    const bareDashboard = /^(adopt|overwrite):(.+)$/.exec(text);
    const bareTargets = bareDashboard ? dashboardTargets(bareDashboard[2]) : [];
    if (bareTargets.length) {
      const [, verb, idText] = bareDashboard;
      if (bareTargets.length > 1) problems.push(`'${key}' could name the declared dashboard ${bareTargets[0].id} or the tile ${bareTargets[1].id}; give that dashboard a key without '/'`);
      else if (declaredWebResources.has(lower(idText))) problems.push(`'${key}' could approve more than one declared artifact; name the one you mean with its typed key: ${verb}:dashboard:${bareTargets[0].id} or ${verb}:webresource:${idText}`);
      else if (verb === 'adopt' && !bareTargets[0].root) problems.push(`'${key}' names the tile ${bareTargets[0].id} of a declared dashboard, which takes only overwrite:dashboard:${bareTargets[0].id} (adopt:dashboard:<key> binds the whole dashboard)`);
      else approve(verb, 'dashboard', bareTargets[0].id);
      continue;
    }
    // dateTimeBehavior:new_ticket.new_due | isSecured:new_ticket.new_salary | tableFlags:new_ticket
    const m = /^(dateTimeBehavior|isSecured):([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)$|^(tableFlags):([A-Za-z0-9_]+)$/.exec(String(key));
    if (!m) { problems.push(`'${key}' is not dateTimeBehavior:<table>.<column>, isSecured:<table>.<column> or tableFlags:<table> (nor adopt:view:<table>/<name>, overwrite:view:<table>/<name>, the same for chart:, adopt:form:<table>/<form type>/<name>, overwrite:form:<table>/<form type>/<name>, adopt:dashboard:<key>, overwrite:dashboard:<key>, overwrite:dashboard:<key>/<tile>, adopt:rule:<table>/<name>, adopt:bpf:<table>/<name>, overwrite:quickfind:<table>, adopt:webresource:<name>, overwrite:webresource:<name>, publication-risk:table:<table>/<dispatch> or publication-risk:dashboard:<dashboard id>/<dispatch>)`); continue; }
    const kind = m[1] || m[4];
    const table = lower(m[2] || m[5]);
    const entity = ((spec && spec.entities) || []).find((e) => lower(e && e.schemaName) === table);
    const column = m[3] ? (((entity && entity.columns) || []).find((c) => lower(c && c.schemaName) === lower(m[3]))) : null;
    const declares = kind === 'tableFlags' ? !!entity && entity.duplicateDetectionEnabled === false
      : kind === 'isSecured' ? !!column && column.isSecured === false
        : !!column && column.type === 'DateTime' && column.dateTimeBehavior !== undefined;
    if (!declares) {
      const what = kind === 'tableFlags' ? `duplicateDetectionEnabled: false on table ${table}` : kind === 'isSecured' ? `isSecured: false on column ${table}.${lower(m[3])}` : `a dateTimeBehavior on the DateTime column ${table}.${lower(m[3])}`;
      problems.push(`'${key}' consents to a change the spec does not declare (it would need ${what})`);
      continue;
    }
    keys.add(kind === 'tableFlags' ? `tableFlags:${table}` : `${kind}:${table}.${lower(m[3])}`);
  }
  for (const { key, hint } of webResourceHints) {
    const i = problems.findIndex((p) => p.startsWith(`'${key}' `));
    if (i >= 0) problems[i] += ` — ${hint}`;
  }
  return { keys, adopt, overwrite, webResourceAdopt, webResourceOverwrite, publicationRisk, configurationApprovals: configuration.rowApprovals || new Set(), configurationRetirements: configuration.retire || new Set(), commandStateRows: commandStates.rows, commandStateTables: commandStates.tables, error: problems.length ? `--authorize: ${problems.join('; ')}` : null };
}

function parseLanguageCode(value) {
  if (value === undefined) return undefined;
  // Shares app-spec's normalizer so the CLI flag, the App Spec field and the resolver can never
  // disagree about which LCIDs are valid.
  const lc = normalizeLanguageCode(value);
  if (lc === null) {
    throw new Error(`--language-code / --languageCode must be digits only, a positive integer LCID up to 65535 (got '${value}')`);
  }
  return lc;
}

// Refuse to mutate unless the changed-only snapshot was demonstrably invalidated (#587 item 3).
//
// Extracted from main() so it can be tested by BEHAVIOUR. The first version of this guard was
// covered only by a source-level test, which proved worthless: both
// `if (false && …)` and a catch that manufactures `{ ok: true }` passed the whole file. A guard
// whose test survives its own removal is not a guard.
//
// Throws on anything that is not a definite success — `{ ok: false }`, a thrown error, and a
// missing/malformed return alike. A MISSING snapshot is not one of those: invalidateSnapshot
// reports `{ ok: true, reason: 'no snapshot to invalidate' }`, so an ordinary first build is
// unaffected. Halting costs a retry; continuing costs a silently incomplete deployment.
function assertSnapshotInvalidated(store, workspaceDir) {
  let inv;
  try {
    inv = store.invalidateSnapshot(workspaceDir);
  } catch (e) {
    inv = { ok: false, reason: e && e.message ? e.message : String(e) };
  }
  if (!inv || inv.ok !== true) {
    throw new Error(
      `refusing to apply: the changed-only snapshot in ${workspaceDir} could not be invalidated `
      + `(${(inv && inv.reason) || 'unknown reason'}). A later --changed-only run would trust it and `
      + 'skip work this apply is about to make necessary. Retry once any concurrent run has finished, '
      + 'or delete the snapshot to re-baseline.'
    );
  }
  return inv;
}

// #3: after a clean apply, persist the applied spec so the NEXT dry-run can diff against it and show
// what changed. Only on a real, successful, FULL apply, OR a changed-only fast apply (whose deployed
// state matches the spec: unchanged artifacts persist idempotently and the changed pages were just
// re-uploaded). A partial --stage data apply is NOT the whole desired state, so it must not overwrite
// the snapshot. Gated on EFFECTIVE success (verify passed) — a build that applied but whose auto-verify
// found a silent partial must NOT record its spec as the deployed baseline. Best-effort:
// returns whether the baseline was written, and never throws.
//
// The spec is persisted ANNOTATED with on-disk content hashes (#2) so the next dry-run's diff can
// detect a .tsx / contentPath byte edit, not just a spec-JSON change. It records the content that was
// actually deployed by THIS apply, stamped with the environment and app it was deployed to, and the
// dashboard/page ids this apply resolved there (AB#6726727: the sitemap baseline lines entries up by
// them, and a spec downloaded elsewhere carries another environment's). A page's hash is the one of the
// source the pages phase read and sent (`created.pageSourceShas`), not of the file as it is when the build
// ends: a page saved while the build ran must read as changed next time, and the build's Griffel check
// judges a page against this record (deployed-baseline.js annotateForBaseline). `write` is a test seam.
function persistAppliedBaseline(r, { spec, opts, workspaceDir, appDirAbs, baselineIdentity }, write = writeBaseline) {
  const fullPhaseApply = (opts.phases || PHASES).length === PHASES.length;
  const changedOnlyApplied = !!(r && r.changedOnly && (r.changedOnly.decision === 'fast' || r.changedOnly.decision === 'full'));
  const effectiveSuccess = !!(r && r.ok && (!r.verify || r.verify.ok));
  if (!(effectiveSuccess && opts.apply && !r.dryRun && (fullPhaseApply || changedOnlyApplied))) return false;
  try {
    // A changed-only run that found nothing to apply (`noop`, with no `created`) sent nothing, so it has no source to record: every page keeps the record it had.
    const created = r.created || (r.noop === true ? { pageSourceShas: {} } : r.created);
    write(workspaceDir, spec, { appDir: appDirAbs, ...baselineIdentity, created, previous: opts.baselineSpec });
    return true;
  } catch {
    return false;
  }
}

async function main() {
  const startedAt = Date.now();
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  const USAGE =
    'Usage: node scripts/build-model-app.js --env <url> --spec @<app-folder>/app-spec.json [--apply] [--sample-data] [--publish] [--verify] [--changed-only] [--no-live-plan] [--preview-push] [--stage <data|ui|app|publish>] [--only|--skip <phases>] [--from|--to <phase>] [--language-code|--languageCode <lcid>] [--non-interactive] [--allow-destructive] [--authorize <key>]... [--deployment-settings <file>] [--workspace <dir>] [--acknowledge-quarantined-configuration <id>[,<id>...]]';
  // The declared flag contract, enforced before anything else runs.
  //
  // `needValue` lists every flag whose MISSING value would be read as a default rather than an
  // error — critically the phase selectors, where a bare `--only` is dropped by
  // list()/stagePhasesOrResolve and silently resolves to the full phase set. `--apply --only` must
  // not become a full apply on this destructive tool.
  //
  // validateFlags additionally rejects an unrecognised flag, which parseArgs would otherwise drop
  // while swallowing the token after it. Measured before this guard: `--stage ui` planned 3 steps
  // but the one-letter typo `--stagee ui` planned all 9 and still exited 0 — a caller who believed
  // they had scoped an apply to the UI phases got a full data-model apply with no diagnostic.
  const flagError = validateFlags(argv, {
    known: ['env', 'spec', 'apply', 'sample-data', 'publish', 'verify', 'changed-only', 'no-live-plan', 'preview-push',
      'stage', 'only', 'skip', 'from', 'to', 'language-code', 'languageCode', 'non-interactive',
      'allow-destructive', 'authorize', 'deployment-settings', 'workspace', 'acknowledge-quarantined-configuration'],
    needValue: ['env', 'spec', 'stage', 'only', 'skip', 'from', 'to', 'language-code', 'languageCode', 'authorize', 'deployment-settings', 'workspace', 'acknowledge-quarantined-configuration'],
  });
  if (flagError) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`✗ ${flagError}\n${USAGE}\n`);
    process.exit(1);
  }
  // validateFlags has already rejected a bare or empty --env/--spec: each is now absent or a non-empty string.
  const env = flags.env;
  const specArg = flags.spec || positional[0];
  if (!env || !specArg) {
    process.stderr.write(USAGE + '\n');
    process.exit(1);
  }
  // #changed-only (Preview): a SAFE partial apply. Incompatible with manual phase selection — the flow
  // computes its own phases (pages-only fast path, or a full fallback), so combining it with a
  // --stage/--only/--skip/--from/--to range is ambiguous and rejected up front.
  const changedOnly = flags['changed-only'] === true;
  if (changedOnly && (flags.stage || flags.only || flags.skip || flags.from || flags.to)) {
    process.stderr.write('✗ --changed-only cannot be combined with --stage/--only/--skip/--from/--to — it selects its own phases.\n');
    process.exit(1);
  }
  // --preview-push previews against the live environment, so it needs the live plan it builds on (a dry run
  // with the live plan only), and an apply has nothing to preview. Refused like every other flag conflict here.
  if (flags['preview-push'] === true && (flags.apply === true || flags['no-live-plan'] === true)) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`✗ --preview-push runs on a dry run with the live plan; drop --apply / --no-live-plan\n${USAGE}\n`);
    process.exit(1);
  }
  const specPath = path.resolve(specArg.startsWith('@') ? specArg.slice(1) : specArg);
  const spec = migrateAppSpec(readJsonArg('@' + specPath));
  const workspaceDir = flags.workspace || path.join(path.dirname(specPath), '.maker-workspace');
  const decided = await require('./lib/dashboard-decision-command.js').recordDashboardDecision(argv, { apply: flags.apply === true, workspaceDir, env, appUniqueName: appUniqueName(spec), solutionUniqueName: spec.solution && spec.solution.uniqueName, warn: (m) => process.stderr.write(`⚠ ${m}\n`) }); if (decided) return emitResult(decided.ok, decided.ok ? { ok: true, message: decided.message } : new Error(`✗ ${decided.message}`)); // a dashboard key: record it, then stop
  const authorization = authorizationKeys(argv, spec);
  if (authorization.error) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`✗ ${authorization.error}\n${USAGE}\n`);
    process.exit(1);
  }
  // --deployment-settings <file>: per-environment environment variable values and connection reference connections, in the shape
  // `pac solution create-settings` writes: { "EnvironmentVariables": [{ "SchemaName", "Value" }], "ConnectionReferences": [{ "LogicalName", "ConnectionId", "ConnectorId" }] }.
  // The file can hold secrets, so nothing printed quotes its content: a JSON error names the file only (V8's message quotes the text near the
  // error), and readDeploymentBindings' errors name entries, never values. A UTF-8 BOM (Windows editors write one) is dropped before parsing.
  let configurationBindings;
  if (typeof flags['deployment-settings'] === 'string') {
    const settingsPath = path.resolve(flags['deployment-settings']);
    let settingsText;
    try {
      settingsText = fs.readFileSync(settingsPath, 'utf8');
    } catch (err) {
      makeWritesBlocking(process.stdout, process.stderr);
      process.stderr.write(`✗ --deployment-settings: cannot read ${settingsPath} (${(err && err.code) || 'error'})\n`);
      process.exit(1);
    }
    let settings;
    try {
      settings = JSON.parse(settingsText.replace(/^\uFEFF/, ''));
    } catch {
      makeWritesBlocking(process.stdout, process.stderr);
      process.stderr.write(`✗ --deployment-settings: ${settingsPath} is not valid JSON\n`);
      process.exit(1);
    }
    const bindings = readDeploymentBindings(settings, spec);
    if (bindings.errors.length) {
      makeWritesBlocking(process.stdout, process.stderr);
      process.stderr.write(`✗ --deployment-settings: ${bindings.errors.join('; ')}\n`);
      process.exit(1);
    }
    configurationBindings = bindings;
  }
  // Before auth, language resolution, and SDK construction. A link planted as the workspace
  // root is refused here so the factory below is never called; a real directory is allowed.
  // Only an --apply creates it: a dry run never opens this workspace (see makeSdk).
  try {
    assertWorkspaceDir(workspaceDir, { create: flags.apply === true });
  } catch (err) {
    emitResult(false, err instanceof Error ? err : new Error(String(err)));
    return;
  }
  // The journal is apply-only and best-effort. A LINK at its log name must still be refused
  // before auth and before the SDK factory, or the throwaway SDK directory is created and then
  // stranded when the journal later refuses the write. Any other reason the log cannot be used —
  // a folder at that name, an unreadable entry — is the journal's ordinary best-effort case:
  // openJournal disables journaling with a warning, and the build goes on.
  if (flags.apply === true) {
    try {
      assertPlainFileTarget(path.join(workspaceDir, 'build-log.jsonl'));
    } catch (err) {
      if (err && (err.reason === 'link' || err.reason === 'hard-link')) {
        emitResult(false, err instanceof Error ? err : new Error(String(err)));
        return;
      }
    }
  }
  const languageCode = parseLanguageCode(readLanguageFlag(flags));
  const phases = stagePhasesOrResolve({ stage: flags.stage, only: list(flags.only), skip: list(flags.skip), from: flags.from, to: flags.to });
  // Phases that stamp an authoring language onto something. `data-model` writes Dataverse label
  // objects; `forms`, `dashboards` and `app-shell` write FormXML `<labels>` and sitemap
  // `<Titles><Title LCID=…>` through the SDK, which since #455 takes the LCID as a construction
  // option. Anything else (views, pages, web-resources, publish, sample-data) creates no labels.
  //
  // This list must stay in step with what actually consumes the language. When it drifted before,
  // the warning told users the flag was ignored on `--stage ui` at the same time as the build was
  // faithfully applying it — worse than no warning, because it stops them investigating.
  const LANGUAGE_CONSUMING_PHASES = ['data-model', 'forms', 'dashboards', 'app-shell'];
  // A selector that excludes ALL of them makes the flag a genuine no-op. Say so rather than accept
  // it silently: a user who passed --language-code believes their labels are being pinned, and
  // finding out otherwise means re-running the whole build.
  if (languageCode !== undefined && Array.isArray(phases) && phases.length
      && !phases.some((p) => LANGUAGE_CONSUMING_PHASES.includes(p))) {
    process.stderr.write(`⚠ --language-code ${languageCode} has no effect for the selected phases (${phases.join('·')}) — none of them create labels (${LANGUAGE_CONSUMING_PHASES.join(', ')} do).\n`);
  }
  const opts = {
    apply: flags.apply === true,
    sampleData: flags['sample-data'] === true,
    publish: flags.publish === true,
    // #559: a dry run resolves create-vs-reuse against the live environment by default, because a
    // plan that cannot tell them apart is not a plan. `--no-live-plan` restores the offline,
    // spec-only listing for a caller with no environment access.
    livePlan: flags['no-live-plan'] !== true,
    verify: flags.verify === true,
    phases,
    profile: (flags.apply === true && flags.stage !== 'data') ? 'deploy' : 'plan',
    allowDestructive: flags['allow-destructive'] === true,
    authorizedDestructive: authorization.keys,
    configurationBindings,
    // Spread in only when given, so a run without them hands the engine exactly the options it did before.
    ...(authorization.adopt.size ? { authorizedAdoption: authorization.adopt } : {}),
    ...(authorization.overwrite.size ? { authorizedOverwrite: authorization.overwrite } : {}),
    ...(authorization.webResourceAdopt.size ? { authorizedWebResourceAdoption: authorization.webResourceAdopt } : {}),
    ...(authorization.webResourceOverwrite.size ? { authorizedWebResourceOverwrite: authorization.webResourceOverwrite } : {}),
    ...(authorization.publicationRisk.size ? { publicationRisk: authorization.publicationRisk } : {}),
    ...(authorization.configurationApprovals.size ? { configurationApprovals: authorization.configurationApprovals } : {}),
    ...(authorization.configurationRetirements.size ? { configurationRetirements: authorization.configurationRetirements } : {}),
    ...(authorization.commandStateRows.size || authorization.commandStateTables.size ? { commandStateApprovals: { rows: authorization.commandStateRows, tables: authorization.commandStateTables } } : {}),
    nonInteractive: flags['non-interactive'] === true || envTruthy(process.env.POWER_PLATFORM_SKILLS_NONINTERACTIVE),
    languageCode,
    appDir: path.dirname(specPath),
    env,
    workspaceDir,
    // --preview-push: only when given, so the options of a run without it are what they were.
    ...(flags['preview-push'] === true ? { previewPush: true } : {}),
  };
  // An APPLY runs under the app's build lease from here to its result (lib/app-operation-lease.js): taken after the arguments, the spec and the
  // paths have been checked, and BEFORE the auth check, the language read, the SDK's workspace, the journal, the baseline and the snapshot — so a
  // second apply of the same app in this workspace is refused (`build-locked`: on stderr, exit 1, no stdout JSON) before it sends a request or
  // touches a file another build is using. The lease covers the build's automatic re-runs and their waits, the settlement of a halt, the inline
  // verify, the SDK's cleanup and the baseline written last, and it is let go — in the `finally` of withAppBuildLease — before the result is
  // printed: emitResult ends the process, and a `finally` around it would never run. So the command's body ANSWERS its result, and it is printed
  // here, after the release; an error it throws goes on to main().catch the same way. A dry run reads only, and takes no lease.
  // --acknowledge-quarantined-configuration: the raw quarantine ids, validated against the workspace inside runBuildCommand (under the
  // lease) and never saved: an acknowledgment is good for this invocation only.
  const acknowledgeQuarantined = typeof flags['acknowledge-quarantined-configuration'] === 'string' ? flags['acknowledge-quarantined-configuration'] : undefined;
  const command = { env, spec, languageCode, changedOnly, workspaceDir, ...(acknowledgeQuarantined !== undefined ? { acknowledgeQuarantined } : {}) };
  // skill_completed telemetry, for an APPLY only: a dry run changes nothing in the environment. Set before the run so a halt thrown out of
  // it (main().catch) is reported too; reportCompletion awaits at most a short WhoAmI and never throws.
  if (opts.apply) {
    completionRun = {
      startedAt, env, changedOnly, opts,
      staged: !!(flags.stage || flags.only || flags.skip || flags.from || flags.to),
      tally: createStepTally(),
    };
  }
  // A dry run is the engine's `app.plan` (engine/build/plan-run.js), over this machine's ports (host/build-plan-ports.js) and the plan host; an apply is runBuildCommand, on the engine's build host (engine/build/host-select.js). A dry run hands back its plan's promise rather than awaiting it here, so this frame, and the spec it holds, is let go once the engine has its own copy (host/engine-node-core.js).
  if (!opts.apply) return planThroughEngine(command, opts).then(finishBuild);
  return finishBuild(await withAppBuildLease({ workspaceDir, appUniqueName: appUniqueName(spec), warn: (m) => process.stderr.write(`⚠ ${m}\n`) }, (buildLease) => runBuildCommand({ ...command, opts: { ...opts, buildLease }, stepTally: completionRun.tally })));
}

// The end of main(), for an apply and a dry run alike: skill_completed for an apply (completionRun), then the result.
async function finishBuild(outcome) {
  await reportCompletion(completionRun, { ok: outcome.ok, payload: outcome.payload }); emitResult(outcome.ok, outcome.payload);
}

// The apply this process is running, for skill_completed telemetry; null for a dry run or before an apply starts.
let completionRun = null;

// A dry run through the engine (`app.plan`). The engine checks the request — its shape, the capabilities, the local profile and the
// rollout flags of every App Spec feature the spec uses — and then runs the plan (engine/build/plan-run.js) over the files ports handed
// here (host/build-plan-ports.js): the answer, and everything printed on the way, is what the command line's dry run printed before. A thrown error is thrown again, to reach main().catch as before. Not async: that would keep `spec` alive across its await (see main()).
function planThroughEngine({ env, spec, languageCode, changedOnly, workspaceDir, acknowledgeQuarantined }, opts) {
  const files = {
    ...planPortsOver(entryCaptures, (text) => process.stderr.write(text), () => require('./host/build-plan-host.js').planBuildHost),
    // The source check through this entry's own binding (lib/content-hash.js, the lazy group the diff's hashing shares).
    appSourceFileErrors: (s, appDir) => appSourceFileErrors(s, appDir),
  };
  return createNodeEngine({ env: process.env, files })
    .run({ op: 'app.plan', input: { spec, env, workspaceDir, languageCode, changedOnly, acknowledgeQuarantined, options: opts } })
    .then((envelope) => (envelope.ok ? envelope.result : rethrow(envelope)));
}

// What an apply's result says, in the closed vocabulary of lib/telemetry/skill-completed.js — never its messages.
//   ok                                   → success
//   thrown build-locked/pages-locked     → locked          (another build holds the app; nothing was sent)
//   thrown BuildHalt with a phase        → halted, haltPhase
//   { ok: false, error }                 → auth            (the identity preflight refused; runBuildCommand)
//   { ok: true, verify.ok: false }       → verify-failed   (applied, but the auto-verify found it incomplete)
//   { ok: false, errors } after a step failed → deploy-failed; before any step → halted at preflight (spec checks, approvals)
function completionFor(run, { ok, payload, error }) {
  const steps = run.tally.snapshot();
  const stepErrors = Object.values(steps).some((row) => row.error > 0);
  const eventInfo = {
    operation: 'app-build',
    scope: run.changedOnly ? 'changed-only' : run.staged ? 'staged' : 'full',
    publish: !!run.opts.publish,
    steps,
  };
  const verify = payload && payload.verify;
  if (verify) eventInfo.verify = verify.ok ? 'passed' : 'failed';
  else if (payload && !error) eventInfo.verify = 'not-run';
  if (ok) return { outcome: 'success', eventInfo };
  if (error) {
    const code = error && error.code;
    if (code === 'build-locked' || code === 'pages-locked' || code === 'build-lease-invalid' || code === 'workspace-busy') return { outcome: 'failure', errorClass: 'locked', eventInfo };
    const phase = error && typeof error.phase === 'string' ? error.phase : undefined;
    return phase
      ? { outcome: 'failure', errorClass: 'halted', eventInfo: { ...eventInfo, haltPhase: phase } }
      : { outcome: 'failure', errorClass: 'unexpected', eventInfo };
  }
  if (payload && payload.ok && verify && !verify.ok) return { outcome: 'failure', errorClass: 'verify-failed', eventInfo };
  if (payload && typeof payload.error === 'string' && !Array.isArray(payload.errors)) return { outcome: 'failure', errorClass: 'auth', eventInfo: { ...eventInfo, haltPhase: 'preflight' } };
  if (stepErrors) return { outcome: 'failure', errorClass: 'deploy-failed', eventInfo };
  return { outcome: 'failure', errorClass: 'halted', eventInfo: { ...eventInfo, haltPhase: 'preflight' } };
}

// What the CLI prints for a failure: the error's message and then, for a halt that carries one, the display-only caption-sharing note
// (engine/managed/form-caption-sharing.js; a non-enumerable property on the halt or an error it wraps). The note may quote maker form names and
// captions, so it is never part of the message — the message is what buildModelApp's journal persists (build-log.jsonl and
// build-status.json) — and is joined to it here, for the console only, after everything the message says.
function haltDisplay(err) {
  const note = captionSharingNoteOf(err);
  return note && err instanceof Error ? new Error(`${err.message}\n${note}`) : err;
}

// main()'s failure: skill_completed telemetry for an apply that ran, then the error printed (haltDisplay) and exit 1 (emitResult).
async function reportMainFailure(err, { emit = emitResult } = {}) {
  await reportCompletion(completionRun, { ok: false, error: err });
  emit(false, haltDisplay(err));
}

async function reportCompletion(run, result, emit = emitSkillCompleted) {
  if (!run) return;
  try {
    const { outcome, errorClass, eventInfo } = completionFor(run, result);
    await emit({ skillName: 'app-builder', outcome, errorClass, eventInfo, envUrl: run.env, durationMs: Date.now() - run.startedAt });
  } catch { /* telemetry never changes the build's result */ }
}

// Everything main() does once the command line has been checked: auth, the authoring language, the SDK, the journal, the build and the baseline.
// Answers { ok, payload } for main() to print: a refusal of the identity as the `{ ok: false, error }` it has always printed, and otherwise the
// build's result, `ok` only when the build and its verify succeeded.
async function runBuildCommand(input) {
  const { env, spec, languageCode, changedOnly, workspaceDir, acknowledgeQuarantined, opts, stepTally } = input;
  // Chosen here, once for the whole invocation (engine/build/host-select.js); only the chosen host's module is read.
  const host = buildHostOf(input, { engine: () => require('./host/engine-build-host.js').engineBuildHost, plan: () => require('./host/build-plan-host.js').planBuildHost });
  // The cut: a dry run is the engine's (engine/build/plan-run.js), over this machine's ports and the plan host chosen above. Everything
  // below is the apply's.
  if (!opts.apply) {
    return runPlanCommand({ env, spec, languageCode, changedOnly, workspaceDir, acknowledgeQuarantined, opts, get getToken() { return input.getToken; } }, {
      // The plan host chosen above, used as chosen: only its make (the build route's lock).
      files: { ...planPortsOver(entryCaptures, (text) => process.stderr.write(text), () => ({ make: (made) => host.make(made) })), appSourceFileErrors: (s, appDir) => appSourceFileErrors(s, appDir) },
      validate: (s, o) => validateAppSpec(s, o),
      url: NODE_URL,
      // A caller of this export may set `opts.maxRetries`: its retries wait, read the clock and draw as an apply's do.
      waits: { sleep: NODE_PLAN.sleep, clock: NODE_PLAN.clock, random: NODE_PLAN.random },
    });
  }
  // The engine entry pair, made once for this invocation (engine/build/entry-pair.js): its sealer goes to the host, its runner stays here — or, for a plan or a preview, goes to the plan
  // host (host/build-plan-host.js), which reads through one session of the engine's transport with no root, gates or bootstrap reads and hands the runner back as its `runBuild`.
  const engineEntry = createEngineEntry();
  // The socket every Dataverse request of this run goes out on (host/node-transport.js): the SDK's clients, the page backend's, and the reads made through lib/dataverse-auth.js
  // dataverseRequest. On an apply only the reads made before the root use it (engine/build/host-select.js onceEach says which, and why they are allowed).
  const transport = nodeTransport(env);
  const dataverseRead = (u, method, apiPath, body, options) => dataverseRequest(u, method, apiPath, body, { ...options, ...transport });
  const boot = opts.apply ? engineBootstrap(dataverseRequest, () => readProvisionedLanguages(env, dataverseRead)) : null;
  // #455: the App, Form and Dashboard adapters bake the authoring LCID in at CONSTRUCTION, so it
  // has to be resolved before the SDK exists — which is why this reads over the transport hatch
  // rather than through `provision.queryRecords`. Resolving here also means the provisioned-language
  // halt fires once, before anything is constructed or written. Dry runs skip it: they perform no
  // writes, and a language read is a round trip a plan does not need.
  //
  // Resolution never guesses: an organization language it cannot read, or a missing value, stops the
  // build before anything is written (LANGUAGE_UNRESOLVED; no 1033 default), and only a failed probe is
  // best-effort (it skips the check). It is deliberately NOT best-effort in one direction — an EXPLICIT
  // `--language-code` / spec `languageCode` that the organization has not provisioned halts here
  // (#456), before the SDK is constructed and before any label is written. That halt is the point:
  // Dataverse would otherwise accept some labels under the wrong language and reject others
  // mid-build, phases away from the flag that caused it.
  // AB#6686427 — prove the ambient Azure CLI identity can reach this org BEFORE anything else on an
  // apply. Everything below (the language read, the destructive-apply safety probe, every phase)
  // authenticates through that identity, and when it is wrong they each fail in their own vocabulary
  // — "could not determine the organization's base language", "preflight safety check could not run"
  // — none of which names the actual cause. Dry runs skip it: they perform no writes and need no
  // identity. An INCONCLUSIVE verdict never blocks; see preflightAuth.
  if (opts.apply) {
    const auth = await preflightAuth(env, { identityOnSuccess: false, transport, ...(boot && { request: boot.request }) });
    // A single, already-explained failure uses `error`, not `errors: [...]`. `emitResult` reserves
    // the array for a genuine PARTIAL failure and summarises it as a COUNT ("completed with 1
    // error(s); see stdout JSON") — which would replace a message written specifically to tell the
    // operator which identity to sign in as. `download-model-app.js` uses `error` for the identical
    // failure, so the array here also made two sibling CLIs report the same problem differently.
    if (!auth.ok && !auth.inconclusive) return { ok: false, payload: { ok: false, error: auth.error } };
    if (auth.inconclusive) process.stderr.write(`⚠ ${auth.error}\n`);
  }
  const authoringLanguageCode = opts.apply
    ? await resolveAuthoringLanguage({ envUrl: env, languageCode, spec, warn: (m) => process.stderr.write(`⚠ ${m}\n`), readOrg: (u, failed) => readOrgLanguageCode(u, dataverseRead, failed), refusedFirst: () => probeWorkspaceBindingError(require('./lib/maker-sdk.js'), { env, workspaceDir }), provisionedLanguages: boot ? boot.bootstrap.provisionedLanguages : () => readProvisionedLanguages(env, dataverseRead) })
    : undefined;
  // Reuse the SAME resolved value for the data-model phase instead of repeating the org read and the
  // provisioned-languages probe. A disagreement between the two would label columns in one language
  // and FormXML/sitemap titles in another — assigned after resolution because `opts` is built above.
  opts.preResolvedLanguageCode = authoringLanguageCode;
  // #807: the configuration create receipt guard, a local read that sends nothing, run before the SDK is made, the journal opened or any
  // shortcut taken (changed-only, the protected path, a phase-only apply): an open create unit, an unreadable receipt, a receipt of
  // another environment, solution, app or language, a deferred unit's root brought back, or an unacknowledged quarantine stops an apply
  // with a retry-never halt naming configuration-recovery.js. The acknowledgment is validated here, under the lease, once; it is handed
  // on in-process only. A dry run sends no write, so the same finding is a warning and a `configurationCreate` note on its result.
  let configurationCreateNote = null;
  try {
    if (acknowledgeQuarantined !== undefined) opts.configurationQuarantineAcknowledgment = acknowledgeQuarantines(workspaceDir, acknowledgeQuarantined);
    assertConfigurationCreatesClear(workspaceDir, { spec, env, languageCode: authoringLanguageCode, phases: opts.phases, quarantineAcknowledgment: opts.configurationQuarantineAcknowledgment });
  } catch (err) {
    if (opts.apply || !err || typeof err.code !== 'string' || !err.code.startsWith('configuration-create-')) throw err;
    configurationCreateNote = { code: err.code, ...(err.unitId ? { unitId: err.unitId } : {}), ...(err.nextStep ? { nextStep: err.nextStep } : {}) };
    process.stderr.write(`⚠ ${err.message} An --apply of this App Spec stops here until the receipt is resolved.\n`);
  }
  // #807: copies of environment variables and connection references an earlier plugin version left in this app's DURABLE workspace.
  // The build's configuration step works in the solution-scoped SDK's own throwaway workspace (makeSdk), so the in-memory overlay
  // (lib/workspace-configuration-memory.js), which checks such a pair only when the SDK touches it, never meets one here: a draft the
  // maker edited and never sent would be passed over while the build PATCHes the same item from the App Spec. So every pair on disk
  // is checked here, under the lease and before the SDK, the journal or any shortcut: a dirty, malformed or orphaned pair stops an
  // apply with WORKSPACE_LEGACY_CONFIGURATION_COPY (nothing sent, the files kept as they are); a proven-clean pair changes nothing.
  // Only file names and those two files are read, through the SDK's own file storage (its path checks refuse a link inside the
  // workspace); main() has already refused a link at the workspace root. A dry run sends no write: the same finding is a warning.
  try {
    await assertLegacyConfigurationCopiesClean(workspaceDir);
  } catch (err) {
    if (opts.apply) throw err;
    process.stderr.write(`⚠ ${err && err.message ? err.message : String(err)} An --apply of this App Spec stops here until the files are dealt with.\n`);
  }
  // #3 (track the diff): on a DRY-RUN, if a prior apply left a snapshot, report which phases changed
  // since — so a small edit is visibly "only pages changed", not a re-read of the whole plan. Advisory
  // only (it does not yet gate --apply; see docs/app-builder-capabilities.md). Never fatal.
  const lastAppliedPath = baselinePath(workspaceDir);
  // #2 (content-aware diff): resolve a page codeFile / web-resource contentPath the SAME way the build
  // engine does — relative to the app folder (opts.appDir) — confined to it (deployed-baseline.js).
  const appDirAbs = path.resolve(opts.appDir || '.');
  const readContent = confinedReader(appDirAbs);
  // The environment and app a baseline must describe to count (see deployed-baseline.js).
  const baselineIdentity = { environment: dataverseOrigin(env), appUniqueName: appUniqueName(spec) };
  // Construct for both dry-run and apply: proves the vendored bundle + adapter wire up
  // (offline), and apply needs it. A spec validation error short-circuits before any write.
  // Only an apply opens (and so binds) the app folder's workspace; a dry run works in a throwaway one and
  // hands back a note when the folder would stop an --apply.
  // The run's budget for waiting out a throttled service (engine/transport/throttle-budget.js), made before anything that sends so that every layer draws from the one: the HTTP client the SDK is made over, the page backend (through the engine's
  // `throttle`) and the build's own retry loop (`deps.throttle`). A wait of more than a few seconds is announced on stderr — stdout carries the JSON result.
  const throttle = makeThrottleBudget({ warn: (m) => process.stderr.write(`⚠ ${m}\n`) });
  const engineIn = boot ? engineInput({ env, spec, workspaceDir, authoringLanguageCode, throttle, opts, seal: engineEntry.seal, gates: gatePredicates({ spec, env, workspaceDir, opts }), bootstrap: boot.bootstrap }) : null;
  const built = engineIn ? await host.make(engineIn) : await host.make({ route: 'plan', env, spec, workspaceDir, authoringLanguageCode, throttle, previewPush: opts.previewPush === true, seal: engineEntry.seal, run: engineEntry.run, ...(input.getToken ? { getToken: input.getToken } : {}) });
  // From here a host construction (for an apply, a root) is made: whatever throws below, the journal's open included, reaches `net`,
  // which ends it once with the outcome; a failure to end it is recorded on the error that stopped the run, never in its place.
  const net = settleNet(built, { report: (line) => process.stderr.write(line) });
  const { made = ENGINE_MADE, publicationBarrier, sendObserver, workflowEffectGate, managedCreateGate } = built;
  const { sdk, provisionSdk, cleanup, folderNote, previewHttpClient, commandStateClient } = made;
  if (folderNote) process.stderr.write(`⚠ ${folderNote}\n`);
  let r;
  try {
    // Durable build journal (apply runs only): a per-run record of steps + where a run halted,
    // written to <workspace>/build-log.jsonl. Resume = re-run the same command (idempotent).
    // Opened here, after the SDK exists, so a refusal still runs cleanup. The preflight above
    // is what keeps a link present at the start from constructing the SDK at all.
    const journal = opts.apply
      ? openJournal(workspaceDir, { app: spec.app && spec.app.name, solution: spec.solution && spec.solution.uniqueName, apply: true, phases: opts.phases })
      : null;
    // Surface the live-progress files so a long build is observable even if this process's stdout is
    // buffered by the launching shell (e.g. piping through Select-Object). `build-status.json` holds the
    // current step; `build-log.jsonl` is the full trace.
    if (journal && journal.statusPath) {
      process.stderr.write(`▸ live progress: read "${journal.statusPath}" for the current step (or tail "${journal.path}").\n`);
    }
    // AB#6726727: the same snapshot is the sitemap rewrite's baseline. Read BEFORE the apply, which replaces it on success; a missing or
    // mismatched one just means the spec wins and the build says so. Only what the build reads of it is held (baselineForBuild).
    if (opts.apply) opts.baselineSpec = baselineForBuild(readBaseline(workspaceDir, baselineIdentity)) || undefined;
    if (!opts.apply) {
      try {
        if (fs.existsSync(lastAppliedPath)) {
          const prior = JSON.parse(fs.readFileSync(lastAppliedPath, 'utf8'));
          // Annotate the CURRENT spec with on-disk content hashes so a .tsx / contentPath byte edit that
          // left the spec JSON identical is still reported changed. `prior` was persisted already annotated
          // (below). NOTE: a snapshot written by a pre-#2 build has no __contentSha, so the first dry-run
          // after upgrade may over-report pages/web-resources as changed — a one-time, fail-safe direction
          // (over-report), corrected on the next apply which re-persists WITH hashes.
          process.stderr.write(`\n▸ ${summarizeDiff(diffPhases(annotateContentHashes(spec, readContent), prior))}\n`);
        }
      } catch { /* advisory only — never block a dry-run */ }
    }
    // deps.verify: the real reconcile, wired to the live provision SDK. Only invoked when
    // opts.verify AND the build applied successfully. Constructed here (not in buildModelApp) so the
    // core stays free of SDK-reader wiring and fully injectable for tests.
    const deps = {
      log: (m) => process.stderr.write(m + '\n'),
      warn: (m) => process.stderr.write(`⚠ ${m}\n`),
      sdk, provisionSdk, journal, throttle, stepTally, publicationBarrier, sendObserver, latchBindingGroups: built.latchBindingGroups, runBuild: built.runBuild,
    ...(commandStateClient ? { commandStateClient } : {}),
      ...(workflowEffectGate ? { workflowEffectGate } : {}),
      ...(managedCreateGate ? { managedCreateGate } : {}), ...(changedOnly && !opts.apply && !(engineIn ? engineIn.managed : managedCreateGate) ? { changedOnlyPlan: true } : {}), // a dry run's closing line: its unmanaged apply may be the pages-only fast one
      ...(previewHttpClient ? { previewHttpClient } : {}),
      // The role-privileges check must actually RUN here. verify-spec skips it unless BOTH
      // `rolePrivileges` and `entityPrivileges` readers are present, and `entityPrivileges` used to
      // need the raw client plus the org URL — omitting them degraded silently, so `--apply --verify`
      // reported a clean PASS having never checked what any persona's role grants. Caught live:
      // standalone verify ran 10 checks against the same app where the build's inline verify ran 8.
      // The reader now takes its privilege read off the SDK, so there is nothing left to forget.
      verify: async (s, verifyOpts) => {
        // The page reads go through a backend of their own, in a throwaway workspace — not the app folder's `.maker-workspace`, which
        // would be left holding a copy of every page read — removed as soon as this verify ends.
        const genpage = makeGenpageSdk(env, { throttle, ...transport });
        try {
          return await verifySpec(s, inlineVerifyReader(made, s, { genpage, workspaceDir }), verifyOpts);
        } finally {
          // Awaited: a read the pass gave up on can still be running, and the workspace is removed only once the storage calls it had under way have settled. A folder it could not
          // remove holds page source, so it is a warning: the verify result is not changed by it.
          const leftOnDisk = leftOnDiskWarning(await genpage.dispose());
          if (leftOnDisk) deps.warn(leftOnDisk);
        }
      },
      // The set of LCIDs this organization actually has. Injected so the pure lib stays free of
      // transport; consulted for an EXPLICIT `--language-code` / spec `languageCode`, and by a declared
      // dashboard write that creates a tile (dashboard-reconcile.js tileCaptionLanguages).
      provisionedLanguages: () => readProvisionedLanguages(env, dataverseRead),
      // The socket the pages phase's own page backend sends on (lib/sdk-build.js).
      transport,
      ...(engineIn ? engineBuildDeps(built, engineEntry.run, { opts, bootstrap: engineIn.bootstrap, discoverOpDiffState, journal: net.closing(journal), complete: net.complete, disposed: (left) => { const w = leftOnDiskWarning(left); if (w) process.stderr.write(`⚠ ${w}\n`); },
        verifyOver: (s, lease, genpage, verifyOpts, { isolateOnly, ...readers }) => verifySpec(s, isolateOnly(inlineVerifyReader(lease, s, { genpage, workspaceDir, ...readers })), verifyOpts) }) : {}),
    };
    // Protected configuration in play (the managed-create gate exists) takes no changed-only shortcut: its debt sweep, its opt-in-removed
    // stop and its read-only preflight run in the engine before the build's first service change, and the snapshot a no-op or a fast
    // apply would trust does not describe the configuration rows (an unreadable store, a bound row deleted, an edit the protected path
    // refuses all leave it as it was). So such a --changed-only apply is the full build below, which also applies the edits; a pending
    // obligation stops it, never a success.
    if (changedOnly && opts.apply && !(engineIn ? engineIn.managed : managedCreateGate)) {
      // #changed-only: the flow decides fast (pages-only via the sdk-build seams) vs full, gated on the
      // persisted snapshot's eligibility + a live identity check (WhoAmI orgId + app discovery). It calls
      // buildModelApp itself (injected) and manages the snapshot lifecycle (invalidate-before-write +
      // re-bless-on-success). readContent + WhoAmI are injected so the flow is testable offline.
      // The flow can end in a success that never calls buildModelApp (a no-op over an unchanged spec), and an earlier release accepted specs
      // that the build now refuses (a view written with `filter`): validate first, as the build does, so such a spec is refused here rather
      // than certified by a baseline written for it. Only a refusal returns; a spec that passes is validated again by the build it reaches,
      // which is the one that narrates the warnings.
      const gate = validateForBuild(spec, opts);
      if (!gate.ok) r = { ok: false, errors: gate.errors };
      else r = await runChangedOnlyApply({
        spec, opts,
        deps: {
          ...deps,
          buildModelApp,
          buildDeps: deps,
          readContent,
          resolveLiveIdentity: (lease) => (deps.inLease || ((read) => read(provisionSdk)))((sdk) => resolveLiveIdentity({
            sdk,
            envUrl: env,
            appUniqueName: appUniqueName(spec),
            whoAmI: engineIn ? engineIn.bootstrap.whoAmI : (u) => dataverseRead(u, 'GET', 'WhoAmI'),
          }), lease),
        },
      });
    } else {
      // Invariant: EVERY state-changing apply must invalidate the changed-only snapshot BEFORE it writes
      // (design core invariant). A plain `--apply` (or `--stage data --apply`) mutates the app outside the
      // changed-only flow, so a stale eligible snapshot would otherwise describe pre-apply state.
      //
      // FAIL CLOSED (#587 item 3). This used to be best-effort: the `{ ok, reason }` result was discarded
      // and a throw was swallowed with "never block a build". But "the snapshot could not be invalidated"
      // is not cosmetic — the snapshot is exactly what a later `--changed-only` run trusts to decide what
      // it may SKIP. If a full apply mutates the environment while an ELIGIBLE snapshot survives (lease
      // contention from a concurrent run, an unwritable workspace), that later run certifies pre-apply
      // state and can skip work this apply just made necessary.
      if (opts.apply) assertSnapshotInvalidated(applySnapshotStore, workspaceDir);
      if (changedOnly && opts.apply) deps.log(`▸ changed-only: FULL — ${protectedConfigurationFull()}`);
      r = await buildModelApp(spec, opts, deps);
      if (changedOnly && opts.apply && r && typeof r === 'object') r = { ...r, changedOnly: { decision: 'full', reason: protectedConfigurationFull() } };
    }
    r = await net.ok(r); // a root that fails to end replaces a success; a plan's r comes back as it is
  } catch (error) {
    throw await net.thrown(error);
  } finally {
    cleanup();
  }
  // Still under the build lease: the baseline is this build's to write, and no other build of the app may write it meanwhile.
  persistAppliedBaseline(r, { spec, opts, workspaceDir, appDirAbs, baselineIdentity });
  // main() prints this once the lease is let go (emitResult calls process.exit). A build that applied cleanly but whose auto-verify found missing
  // artifacts exits NON-ZERO (the silent-partial signal auto-verify exists to raise), while r still carries the full build + verify detail.
  const ok = r.ok && (!r.verify || r.verify.ok);
  return { ok, payload: configurationCreateNote && r && typeof r === 'object' ? { ...r, configurationCreate: configurationCreateNote } : r };
}

if (require.main === module) {
  main().catch(reportMainFailure);
}
module.exports = { buildModelApp, buildSendOnce, runBuildCommand, inlineVerifyReader, authorizationKeys, planFor: undefined, isTransientHalt, checkCollisions, discoverOpDiffState, envTruthy, parseLanguageCode, assertSnapshotInvalidated, persistAppliedBaseline, completionFor, reportCompletion, haltDisplay, reportMainFailure }; lazyExport(module.exports, 'planFor', () => require('./lib/sdk-build.js').planFor);
