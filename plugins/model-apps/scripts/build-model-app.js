#!/usr/bin/env node
// app-builder builder: turn a validated App Spec into a model-driven app via the
// headless @maker-studio/cds-maker-sdk (vendored, self-contained - see scripts/vendor/).
// Auth is the caller's: an az-token HttpClient is injected into the SDK. Idempotent - new,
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
require('./host/lexer-alone.js'); /* MODEL_APPS_LEXER_ALONE is sampled as this entry loads, as when it loaded the page readers */ const { lazyFunctions, lazyExport, PREPARE } = require('../engine/support/lazy-functions.js'); const { validateAppSpec, migrateAppSpec, normalizePageSource, normalizeLanguageCode } = lazyFunctions(() => require('./host/app-spec.js'));
const { createEngineEntry, openApplyEntry, commandLineEngineEntry, openBuildBindingGroups, protectedConfigurationInPlay, appUniqueName, compileFormIntent, resolveExistingFormId, normalizeFormId, settleOwedPublishes, collectOwedPublishes, settleOwedLengths, [PREPARE]: loadSdkBuild } = lazyFunctions(() => require('./host/sdk-build.js'));
const { stagePhasesOrResolve, PHASES, ownedPlanSpecArg } = require('../engine/support/stages.js');
// The ordinary offline plan (engine/support/stages.js ownedPlanSpecArg: `--env`, `--spec`, `--no-live-plan` and little else), when this file is the
// command itself and is still loading. That plan sends nothing and writes nothing, so it is made over a composition of its own
// (host/build-plan-ports.js offlinePlan) and the parts only an apply, a live plan or an importer uses are not loaded: over half of what this
// command otherwise loads. `offline` stands in, member by member, for the modules it replaces below; null is every other run and every import,
// which load each module here, in this order, as they always did. A run cannot be told so by a caller: nothing but these two reads decides it.
const offline = require.main === module && module.loaded === false && ownedPlanSpecArg(process.argv.slice(2)) !== null ? require('./host/build-plan-ports.js').offlinePlan() : null;
const NOT_LOADED = Object.freeze({});
const unlessOffline = (load) => (offline ? NOT_LOADED : load());
// #455: resolves the authoring LCID over the transport hatch, BEFORE constructing the SDK that
// bakes it into the App/Form/Dashboard adapters.
const { isTransientHalt } = require('../engine/build/build-halts.js'); const { resolveAuthoringLanguage, findExistingTable, entityHasLocalizedLabels } = lazyFunctions(() => require('./host/entity-provision.js'));
const { nodeTransport } = require('./host/node-transport.js');
const { createPublicationBarrier, describeWithheld } = lazyFunctions(() => require('./host/publication-barrier.js'));
const { commandStateAuthorizationKeys } = unlessOffline(() => require('./host/command-state-contract.js'));
const { workspaceBindingError, probeWorkspaceBindingError } = require('./host/workspace-binding.js');
const { parseArgs, validateFlags, readAliasedFlag, readJsonArg, emitResult, dataverseRequest, readProvisionedLanguages, readOrgLanguageCode, preflightAuth, dataverseOrigin } = require('./host/dataverse-auth.js');
const { openJournal, [PREPARE]: loadJournal } = lazyFunctions(() => require('./host/build-journal.js'));
const { assertSafeOutputDir, writeFileSafe, assertBuildWorkspace } = require('./host/safe-fs.js');
const { annotateContentHashes, appSourceFileErrors } = lazyFunctions(() => require('./host/content-hash.js'));
const { baselinePath, confinedReader, writeBaseline, readBaseline, baselineForBuild, [PREPARE]: loadBaseline } = lazyFunctions(() => require('./host/deployed-baseline.js'));
const { runChangedOnlyApply, resolveLiveIdentity } = lazyFunctions(() => require('./host/changed-only-flow.js')); const protectedConfigurationFull = () => require('./host/changed-only-flow.js').PROTECTED_CONFIGURATION_FULL;
const applySnapshotStore = require('./host/apply-snapshot-store.js');
// Unattended-mode detection lives in one module so /app-builder and /genpage cannot drift apart
// on what "unattended" means. Re-exported from here because callers and tests already import it
// from this file.
const { envTruthy } = offline || require('./host/interaction-mode.js');
// Auto-verify: after a successful --apply the build can reconcile the spec against what actually
// deployed, so a silent partial build surfaces in the same run instead of only on a separate manual
// `verify-model-app.js` pass. Reuses the read-only reconcile core + the SDK reader (DRY - same code the
// standalone verifier runs). The sibling CLI is safe to require (it has a `require.main` guard). It is loaded only for a build that can verify, as its run begins (commandRunnerOf): one that cannot be loaded then stops the build before a request is sent. Met at the verify itself, after everything was written, it would be a warning at most.
const { verifySpec } = lazyFunctions(() => require('./host/verify-spec.js'));
let verifyCli = null; const loadVerifyCli = () => { try { return (verifyCli = verifyCli || require('./verify-model-app.js')); } catch (e) { throw new Error(`scripts/verify-model-app.js, or a file it needs, cannot be loaded (${String((e && e.message) || e).split('\n')[0]}): this build verifies what it deploys, so it was not run. Update or reinstall the plugin.`, { cause: e }); } }; /* the error names the file: a syntax error's own message does not, and main() prints only that */ // its readerFor is taken at the first inline verify
const { makeGenpageSdk } = lazyFunctions(() => require('./host/genpage-sdk.js'));
const { engineBuildDeps } = unlessOffline(() => require('./host/engine-build-deps.js'));
const { createPassthroughCreates } = offline || require('./host/creates-passthrough.js');
// The configuration kinds (host/configuration-artifacts.js): the --authorize tokens they claim, the --deployment-settings bindings, the
// send-once scope of their writes (host/configuration-transport.js), and the connection inventory a reference's binding is proven
// against, read as list-connections.js reads it (the SDK first, pac when the SDK's route is refused).
const { configurationAuthorizationKeys, readDeploymentBindings } = require('./host/configuration-artifacts.js');
const { readConnections } = lazyFunctions(() => require('./list-connections.js'));
const { createAuthorizationKeys } = offline || require('../engine/build/apply-authorize.js');
const { createApplyRules, outcomeRules: { assertSnapshotInvalidated, completionFor, haltDisplay } } = offline || require('../engine/build/apply-rules.js');
const { createOpDiffDiscovery } = unlessOffline(() => require('../engine/build/apply-discovery.js'));
const { isDeclaredForm, formLayoutKey } = lazyFunctions(() => require('./host/form-layout-reconcile.js'));
const { isDeclaredDashboard, dashboardKey } = lazyFunctions(() => require('./host/dashboard-reconcile.js'));
const { isDeclaredWebResource } = unlessOffline(() => require('../engine/features/web-resources/web-resource-reconcile.js'));
const { makeWritesBlocking, readWholeOnce } = require('./host/output-redaction.js');
// The lease one apply of an app holds for the whole of its work in the workspace (host/app-operation-lease.js). The binding-group openers are handed the one writer port they read (engine/ports/writer.js leases.workspaceOf), the lease binding's own function, rather than the whole Node writer ports (host/sdk-build.js nodeWriterPorts): a sample-data run (data.plan, data.add) opens the binding store and never ran the build facade (op-closure.test.js). On these two lines so that no line after them moves.
const { withAppBuildLease, applyWorkspaceOf } = require('./host/app-operation-lease.js'); const OPENER_PORTS = Object.freeze({ leases: Object.freeze({ workspaceOf: applyWorkspaceOf }) });
const { assertConfigurationCreatesClear, acknowledgeQuarantines } = offline || require('./host/configuration-create-guard.js');
// A member of a host this entry hands the engine: calls the entry's own binding bare, with the caller's arguments, at each call.
const bare = (fn) => (...args) => fn(...args);
// The dry run's half of this command (engine/build/plan-run.js and plan-body.js) and the Node ports it reads this machine through.
const { planPortsOver, legacyCopiesCheck, planModuleLoader } = require('./host/build-plan-ports.js');
// The apply's half: its Node ports and the dry run's Node supplies (host/build-apply-ports.js).
const { nodePlanOver, applyHostOver, applyPortsOver, approvalFilesOver, signInBesideLoading } = unlessOffline(() => require('./host/build-apply-ports.js'));
const { runPlanCommand } = lazyFunctions(() => require('../engine/build/plan-run.js'));
const { planBody } = lazyFunctions(() => require('../engine/build/plan-body.js'));
const { publicationRiskApproval } = lazyFunctions(() => require('./host/managed-bindings.js'));
const { readVerifyManifest } = lazyFunctions(() => require('./host/declared-form-io.js'));
const { emitSkillCompleted, createStepTally } = lazyFunctions(() => require('./lib/telemetry/skill-completed.js'));
const { createStockBuildCliPlanEngineInternal, runStockBuildCliPlanInternal, ownPlanEntry, readOwnedPlanSpec, rethrow } = require('./host/engine-node-core.js');
const { buildHostOf } = unlessOffline(() => require('../engine/build/host-select.js'));
const { isTranslationExport } = lazyFunctions(() => require('./host/translation-labels.js'));
const { configurationSendOnce } = unlessOffline(() => require('./host/configuration-transport.js'));
// The destructive-approval record's rules (engine/build/apply-approvals.js); its file I/O is made below (approvalFilesOver).
const { normalizeApprovalRecord } = lazyFunctions(() => require('../engine/build/apply-approvals.js').createApplyApprovals({ normalizeFormId: (...args) => normalizeFormId(...args) }));
const buildSendOnce = (method, url, scope) => isTranslationExport(method, url) || configurationSendOnce(method, url, scope); // sent once, never retried

// The modules the legacy-copies check loads (host/build-plan-ports.js legacyCopiesCheck), each loaded through this entry's own
// require by the request string the entry names it by, at the first call that needs it: one instance per process, and a test that
// runs this entry with a module replaced by its request string (tests/helpers/reach-cli.js) replaces it for the plan too. A table of
// literal requires, not `require` handed on: the build route's lock keeps `require` from being a value, and the graph follows only a
// literal path.
const PLAN_MODULES = Object.freeze({
  './host/maker-sdk.js': () => require('./host/maker-sdk.js'),
  './host/workspace-configuration-memory.js': () => require('./host/workspace-configuration-memory.js'),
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

// The build's rules (engine/build/apply-rules.js), made over this entry's own bindings: each member calls its binding bare, as the
// rule called it here - a function taken at import, or in its lazy group at the first call of any.
const { gatePredicates, validateForBuild, checkForBuild, parseLanguageCode, persistAppliedBaseline } = createApplyRules({
  protectedConfigurationInPlay: bare(protectedConfigurationInPlay), openerPorts: OPENER_PORTS, validateAppSpec: bare(validateAppSpec), appSourceFileErrors: bare(appSourceFileErrors),
  normalizeLanguageCode: bare(normalizeLanguageCode), writeBaseline: bare(writeBaseline),
});

// The build's own `--verify` reader, from everything a construction made (`made`): the same readers standalone verify gets (verify-model-app.js),
// so a check that needs one of them is never silently weaker inline. It takes the whole makeSdk result, not a hand-picked list, because a
// reader this call forgets fails every entry it checks: commandStates' rows are read with `commandStateClient`, and without it every declared
// entry failed inline verify after the build had applied it.
function inlineVerifyReader(made, spec, { genpage, workspaceDir, ...readers }) {
  return loadVerifyCli().readerFor(made.provisionSdk, appUniqueName(spec), {
    genpage, workspaceDir, isolatedReader: made.isolatedReader, ...readers,
    ...(made.commandStateClient ? { commandStateClient: made.commandStateClient } : {}),
  });
}
// The preflight's reads (engine/build/apply-discovery.js) over this entry's own bindings; `provision` is the header-less SDK client.
const opDiff = offline ? NOT_LOADED : createOpDiffDiscovery({
  appUniqueName: bare(appUniqueName), compileFormIntent: bare(compileFormIntent), resolveExistingFormId: bare(resolveExistingFormId),
  isDeclaredForm: bare(isDeclaredForm), findExistingTable: bare(findExistingTable), entityHasLocalizedLabels: bare(entityHasLocalizedLabels), stuckCopies: (where) => require('./host/save-conflicts.js').openSaveConflicts(where),
}); const { discoverOpDiffState } = opDiff; // its checkCollisions is taken when this entry's is obtained (below), not at --help

// The destructive-approval record's file I/O (host/build-apply-ports.js approvalFilesOver), over the functions this entry took as it
// loaded; the record's own rules module is loaded at the first call that has a workspace, as it always was.
const { readApprovalRecord, approvalFingerprint, writeApprovalRecord, deleteApprovalRecord } = offline ? NOT_LOADED : approvalFilesOver({
  fs, path, sha256, assertSafeOutputDir, writeFileSafe, normalizeApprovalRecord, approvals: () => require('../engine/build/apply-approvals.js'),
});
async function buildModelApp(spec, opts, deps) {
  const v = validateForBuild(spec, opts);
  if (!v.ok) {
    return { ok: false, errors: v.errors };
  }
  const fileErrors = appSourceFileErrors(spec, opts.appDir);
  if (fileErrors.length) return { ok: false, errors: fileErrors };
  // The cut between the command's two halves: a dry run is the engine's plan body, over the caller's own `deps`.
  if (!opts.apply) return planBody(spec, opts, deps, v, NODE_PLAN);
  // An APPLY runs under the app's build lease (host/app-operation-lease.js), from the approval record it reads at its start, through every attempt
  // of the retry loop below and its waits, the settlement of what a halted run owes, the inline verify and the journal's close: a second apply of
  // the same app in the same workspace is refused before any of that. The CLI hands its own lease in (`opts.buildLease`), and it is borrowed; a
  // caller that holds none gets one taken here, and let go when this returns or throws.
  return withAppBuildLease({ workspaceDir: applyWorkspaceOf(opts), appUniqueName: appUniqueName(spec), buildLease: opts.buildLease, warn: deps.warn },
    (buildLease) => buildModelAppHeld(spec, opts, deps, v, buildLease));
}

// The cut between the command's two halves. A dry run (no --apply) is the engine's plan body (engine/build/plan-body.js), over the
// caller's own `deps` and, where they have none, what this process holds (NODE_PLAN, host/build-apply-ports.js nodePlanOver): the run's
// id, the wait, the clock and the draw of a retry's backoff, and - for a caller with no root, as buildModelAppHeld makes them - the create
// port, the connection inventory and a publication barrier, each through this entry's own binding at the moment the body asks. An apply
// is buildModelAppHeld below.
const NODE_URL = Object.freeze({ parse: (text) => require('./host/contract-host.js').parseUrlFacts(text) });
const NODE_PLAN = offline ? NOT_LOADED : nodePlanOver(entryCaptures, NODE_URL);

// The bindings an apply's body and its run call (host/build-apply-ports.js applyHostOver, applyPortsOver): this entry's own, taken above
// as it loaded (or in their lazy groups, at the first call of any), so an apply calls each as this entry always called it.
const applyCaptures = () => ({
  ...entryCaptures(),
  readApprovalRecord, approvalFingerprint, writeApprovalRecord, deleteApprovalRecord, applySnapshotStore, discoverOpDiffState, describeWithheld,
  openBuildBindingGroups, collectOwedPublishes, settleOwedPublishes, settleOwedLengths, appUniqueName, normalizePageSource, readVerifyManifest,
  applyWorkspaceOf, normalizeFormId, openJournal, readBaseline, baselineForBuild, persistAppliedBaseline, protectedConfigurationFull,
  assertSnapshotInvalidated, transport: nodeTransport, readOrgLanguageCode, preflightAuth, resolveAuthoringLanguage, dataverseOrigin,
  gates: gatePredicates, makeGenpageSdk, verifySpec, inlineVerifyReader, engineBuildDeps, validateForBuild: checkForBuild, runChangedOnlyApply, resolveLiveIdentity,
  signIn: () => require('./host/build-write-parts.js').SIGN_IN, probeWorkspaceBindingError, makerSdk: () => entryRequire('./host/maker-sdk.js'), buildModelApp, createEngineEntry: openApplyEntry,
});

// The body of an apply (engine/build/apply-body.js), made over this entry's host the first time an apply runs.
const APPLY_HOST = offline ? NOT_LOADED : applyHostOver(applyCaptures, NODE_PLAN, OPENER_PORTS);
const { buildModelAppHeld, [PREPARE]: loadApplyBody } = lazyFunctions(() => require('../engine/build/apply-body.js').createApplyBody(APPLY_HOST));

// The ports of an apply (engine/contract/app-apply-ports.js) over the make of the host runBuildCommand chose: progress goes to this
// process's stderr, read here - `process` is this entry's own binding, which a host that loads the entry may give it - the stream and
// its writer at each write, before the line is made; the build and its preflight read are this entry's own functions, handed on as
// they are.
const { runApplyCommand } = lazyFunctions(() => require('../engine/build/apply-run.js')); /* what every apply loads after its sign-in check: main()'s own loads it while the Azure CLI answers (host/build-apply-ports.js signInBesideLoading). The write root, its parts and its gate are not among them: only the engine host's make loads those (build-route-edges.test.js) */ const LOADED_BESIDE_SIGN_IN = Object.freeze([() => entryRequire('./host/workspace-configuration-memory.js'), () => entryRequire('./host/maker-sdk.js'), loadBaseline, () => require('./host/configuration-create-bindings.js'), () => require('./host/configuration-protected.js'), () => require('./host/build-root-bases.js'), () => require('./host/build-protected-hookup.js'), () => require('./host/build-root-leases.js'), loadJournal, loadApplyBody]);
const progressReport = (line) => {
  const stream = process.stderr;
  const write = stream.write;
  return Reflect.apply(write, stream, [line()]);
};
const applyPortsOf = (make, commandLine) => applyPortsOver(commandLine === null ? applyCaptures : () => signingIn.over({ ...applyCaptures(), createEngineEntry: (binding) => commandLineEngineEntry(commandLine, binding) }), progressReport, make); /* `commandLine` is main()'s token for the apply main() makes and null for every other: with it the apply's engine entry is the command line's own (host/sdk-build.js commandLineEngineEntry), opened with the admission binding the apply hands it; without it the captures are this entry's own, whose apply opener (openApplyEntry) takes that binding too */

function list(v) {
  return typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
}

// Read the language flag from either spelling, rejecting a conflicting pair rather than silently
// preferring one.
const readLanguageFlag = (flags) => readAliasedFlag(flags, 'language-code', 'languageCode');

// `--authorize <key>`, repeatable: its grammar (engine/build/apply-authorize.js) over this entry's own bindings. parseArgs keeps only
// the last value of a repeated flag, so main() hands it the whole argv.
const authorizationKeys = createAuthorizationKeys({
  commandStateAuthorizationKeys: bare(commandStateAuthorizationKeys), configurationAuthorizationKeys: bare(configurationAuthorizationKeys),
  isDeclaredForm: bare(isDeclaredForm), formLayoutKey: bare(formLayoutKey), isDeclaredDashboard: bare(isDeclaredDashboard), dashboardKey: bare(dashboardKey),
  isDeclaredWebResource: bare(isDeclaredWebResource), publicationRiskApproval: bare(publicationRiskApproval),
});
async function main() {
  const startedAt = Date.now();
  const argv = process.argv.slice(2);
  const { positional, flags } = parseArgs(argv);
  if (offline) offline.assertPlanFlags(flags, positional);
  const USAGE =
    'Usage: node scripts/build-model-app.js --env <url> --spec @<app-folder>/app-spec.json [--apply] [--sample-data] [--publish] [--verify] [--changed-only] [--no-live-plan] [--preview-push] [--stage <data|ui|app|publish>] [--only|--skip <phases>] [--from|--to <phase>] [--language-code|--languageCode <lcid>] [--non-interactive] [--allow-destructive] [--authorize <key>]... [--deployment-settings <file>] [--workspace <dir>] [--acknowledge-quarantined-configuration <id>[,<id>...]]';
  // The declared flag contract, enforced before anything else runs.
  //
  // `needValue` lists every flag whose MISSING value would be read as a default rather than an
  // error - critically the phase selectors, where a bare `--only` is dropped by
  // list()/stagePhasesOrResolve and silently resolves to the full phase set. `--apply --only` must
  // not become a full apply on this destructive tool.
  //
  // validateFlags additionally rejects an unrecognised flag, which parseArgs would otherwise drop
  // while swallowing the token after it. Measured before this guard: `--stage ui` planned 3 steps
  // but the one-letter typo `--stagee ui` planned all 9 and still exited 0 - a caller who believed
  // they had scoped an apply to the UI phases got a full data-model apply with no diagnostic.
  const flagError = validateFlags(argv, {
    known: ['env', 'spec', 'apply', 'sample-data', 'publish', 'verify', 'changed-only', 'no-live-plan', 'preview-push',
      'stage', 'only', 'skip', 'from', 'to', 'language-code', 'languageCode', 'non-interactive',
      'allow-destructive', 'authorize', 'deployment-settings', 'workspace', 'acknowledge-quarantined-configuration'],
    needValue: ['env', 'spec', 'stage', 'only', 'skip', 'from', 'to', 'language-code', 'languageCode', 'authorize', 'deployment-settings', 'workspace', 'acknowledge-quarantined-configuration'],
  });
  if (flagError) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`\u2717 ${flagError}\n${USAGE}\n`);
    process.exit(1);
  }
  // validateFlags has already rejected a bare or empty --env/--spec: each is now absent or a non-empty string.
  const env = flags.env;
  const specArg = flags.spec || positional[0];
  if (!env || !specArg) {
    process.stderr.write(USAGE + '\n');
    process.exit(1);
  }
  // #changed-only (Preview): a SAFE partial apply. Incompatible with manual phase selection - the flow
  // computes its own phases (pages-only fast path, or a full fallback), so combining it with a
  // --stage/--only/--skip/--from/--to range is ambiguous and rejected up front.
  const changedOnly = flags['changed-only'] === true;
  if (changedOnly && (flags.stage || flags.only || flags.skip || flags.from || flags.to)) {
    process.stderr.write('\u2717 --changed-only cannot be combined with --stage/--only/--skip/--from/--to \u2014 it selects its own phases.\n');
    process.exit(1);
  }
  // --preview-push previews against the live environment, so it needs the live plan it builds on (a dry run
  // with the live plan only), and an apply has nothing to preview. Refused like every other flag conflict here.
  if (flags['preview-push'] === true && (flags.apply === true || flags['no-live-plan'] === true)) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`\u2717 --preview-push runs on a dry run with the live plan; drop --apply / --no-live-plan\n${USAGE}\n`);
    process.exit(1);
  }
  const commandLine = flags.apply === true && require.main === module ? require('./host/command-line-build.js').ownBuildEntry(module) : null; /* Mint only for an apply, before the first await while the main module is loading. */ const planEntry = flags.apply !== true && require.main === module ? ownPlanEntry(module, argv, planFiles) : null; /* a dry run's own token, minted then too, with the builder of its files ports: the engine runStockBuildCliPlanInternal composes over them alone validates as the stock command line, and the ordinary offline plan's spec is read and parsed by host/engine-node-core.js readOwnedPlanSpec, so the engine can take that parse as it is */ const specPath = path.resolve(specArg.startsWith('@') ? specArg.slice(1) : specArg);
  const owned = planEntry && readOwnedPlanSpec(planEntry); const spec = migrateAppSpec(owned ? owned.value : readJsonArg('@' + specPath));
  const workspaceDir = flags.workspace || path.join(path.dirname(specPath), '.maker-workspace');
  const nameless = require('../engine/contract/app-unique-name.js').missingAppParts(spec).length > 0; if (nameless && flags.apply === true) return emitResult(false, { ok: false, errors: validateForBuild(spec, {}).errors }); /* before the lease and the records, which are kept under the app's name; a dry run is answered by its plan */ const decided = await (offline || require('./host/dashboard-decision-command.js')).recordDashboardDecision(argv, { apply: flags.apply === true, workspaceDir, env, appUniqueName: nameless ? undefined : (offline || require('../engine/contract/app-unique-name.js')).appUniqueName(spec), solutionUniqueName: spec?.solution?.uniqueName, warn: (m) => process.stderr.write(`\u26a0 ${m}\n`) }); if (decided) return emitResult(decided.ok, decided.ok ? { ok: true, message: decided.message } : new Error(`\u2717 ${decided.message}`)); // a dashboard key: record it, then stop
  const authorization = authorizationKeys(argv, spec);
  if (authorization.error) {
    makeWritesBlocking(process.stdout, process.stderr);
    process.stderr.write(`\u2717 ${authorization.error}\n${USAGE}\n`);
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
      process.stderr.write(`\u2717 --deployment-settings: cannot read ${settingsPath} (${(err && err.code) || 'error'})\n`);
      process.exit(1);
    }
    let settings;
    try {
      settings = JSON.parse(settingsText.replace(/^\uFEFF/, ''));
    } catch {
      makeWritesBlocking(process.stdout, process.stderr);
      process.stderr.write(`\u2717 --deployment-settings: ${settingsPath} is not valid JSON\n`);
      process.exit(1);
    }
    const bindings = readDeploymentBindings(settings, spec);
    if (bindings.errors.length) {
      makeWritesBlocking(process.stdout, process.stderr);
      process.stderr.write(`\u2717 --deployment-settings: ${bindings.errors.join('; ')}\n`);
      process.exit(1);
    }
    configurationBindings = bindings;
  }
  // Before auth, language resolution, and SDK construction: a link at the workspace's name or at its journal's is refused here
  // (host/safe-fs.js assertBuildWorkspace, the check the Node engine host's app.build makes before its lease too).
  try {
    assertBuildWorkspace(workspaceDir, { apply: flags.apply === true });
  } catch (err) {
    emitResult(false, err instanceof Error ? err : new Error(String(err)));
    return;
  }
  const languageCode = parseLanguageCode(readLanguageFlag(flags));
  const phases = stagePhasesOrResolve({ stage: flags.stage, only: list(flags.only), skip: list(flags.skip), from: flags.from, to: flags.to });
  // Phases that stamp an authoring language onto something. `data-model` writes Dataverse label
  // objects; `forms`, `dashboards` and `app-shell` write FormXML `<labels>` and sitemap
  // `<Titles><Title LCID=...>` through the SDK, which since #455 takes the LCID as a construction
  // option. Anything else (views, pages, web-resources, publish, sample-data) creates no labels.
  //
  // This list must stay in step with what actually consumes the language. When it drifted before,
  // the warning told users the flag was ignored on `--stage ui` at the same time as the build was
  // faithfully applying it - worse than no warning, because it stops them investigating.
  const LANGUAGE_CONSUMING_PHASES = ['data-model', 'forms', 'dashboards', 'app-shell'];
  // A selector that excludes ALL of them makes the flag a genuine no-op. Say so rather than accept
  // it silently: a user who passed --language-code believes their labels are being pinned, and
  // finding out otherwise means re-running the whole build.
  if (languageCode !== undefined && Array.isArray(phases) && phases.length
      && !phases.some((p) => LANGUAGE_CONSUMING_PHASES.includes(p))) {
    process.stderr.write(`\u26a0 --language-code ${languageCode} has no effect for the selected phases (${phases.join('\u00b7')}) \u2014 none of them create labels (${LANGUAGE_CONSUMING_PHASES.join(', ')} do).\n`);
  }
  // Nothing is left to refuse here, and a dashboard decision has ended the command above: a plan makes a throwaway workspace, so Windows is
  // asked who the user is while the rest loads (host/windows-folder-acl.js). An apply asks beside its sign-in, under its lease (host/build-apply-ports.js signInBesideLoading), and starts nothing before that.
  if (require.main === module && flags.apply !== true) require('./host/temp-workspace.js').askUserEarly();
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
    ...(authorization.configurationRetirements.size ? { configurationRetirements: authorization.configurationRetirements } : {}), ...(authorization.roleGrants && authorization.roleGrants.size ? { authorizedRoleGrants: authorization.roleGrants } : {}),
    ...(authorization.commandStateRows.size || authorization.commandStateTables.size ? { commandStateApprovals: { rows: authorization.commandStateRows, tables: authorization.commandStateTables } } : {}),
    nonInteractive: flags['non-interactive'] === true || envTruthy(process.env.POWER_PLATFORM_SKILLS_NONINTERACTIVE),
    languageCode,
    appDir: path.dirname(specPath),
    env,
    workspaceDir,
    // --preview-push: only when given, so the options of a run without it are what they were.
    ...(flags['preview-push'] === true ? { previewPush: true } : {}),
  };
  // An APPLY runs under the app's build lease from here to its result (host/app-operation-lease.js): taken after the arguments, the spec and the
  // paths have been checked, and BEFORE the auth check, the language read, the SDK's workspace, the journal, the baseline and the snapshot - so a
  // second apply of the same app in this workspace is refused (`build-locked`: on stderr, exit 1, no stdout JSON) before it sends a request or
  // touches a file another build is using. The lease covers the build's automatic re-runs and their waits, the settlement of a halt, the inline
  // verify, the SDK's cleanup and the baseline written last, and it is let go - in the `finally` of withAppBuildLease - before the result is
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
  if (!opts.apply) { const planThroughEngine = planRunnerOf(planEntry); return planThroughEngine(command, opts).then(finishBuild); }
  const runBuildCommand = commandRunnerOf(commandLine); /* the apply main() makes itself, and only it, runs with the command line's token; the exported runBuildCommand never does */
  return finishBuild(await withAppBuildLease({ workspaceDir, appUniqueName: require('../engine/contract/app-unique-name.js').appUniqueName(spec) /* the function the writer hands on (host/sdk-build.js), taken where it is made: the writer then loads while the Azure CLI answers */, warn: (m) => process.stderr.write(`\u26a0 ${m}\n`) }, async (buildLease) => { if (commandLine !== null) signingIn = signInBesideLoading(require('./host/node/engine-node-tokens.js').signInAhead(env), () => require('./host/temp-workspace.js').askUserEarly(), LOADED_BESIDE_SIGN_IN); try { return await runBuildCommand({ ...command, opts: { ...opts, buildLease }, stepTally: completionRun.tally }); } finally { if (signingIn !== null) await signingIn.end(); } }));
}

// The end of main(), for an apply and a dry run alike: skill_completed for an apply (completionRun), then the result.
async function finishBuild(outcome) {
  await reportCompletion(completionRun, { ok: outcome.ok, payload: outcome.payload }); if (process.stderr.writableLength) await require('./host/drain-writes.js').drainWrites(process.stderr); /* the lines still queued: emitResult exits */
  // The ordinary offline plan is plain data this process made of the spec: it is serialised once, and that text is read (host/output-redaction.js).
  if (offline && outcome.ok) readWholeOnce(outcome.payload);
  emitResult(outcome.ok, outcome.payload);
}

// The apply this process is running, for skill_completed telemetry; null for a dry run or before an apply starts.
let completionRun = null; let signingIn = null; /* the sign-in of the apply main() makes, begun under its lease (host/build-apply-ports.js signInBesideLoading): set before that apply runs, read by its ports alone; null for a main() that is not the command line itself */

// A dry run through the engine (`app.plan`). The engine checks the request - its shape, the capabilities, the local profile and the
// rollout flags of every App Spec feature the spec uses - and then runs the plan (engine/build/plan-run.js) over the files ports planFiles builds: the answer, and everything printed on the way, is what the command line's dry run printed before. With main()'s token,
// trusted internal composition (host/engine-node-core.js runStockBuildCliPlanInternal) builds them and runs the plan; without one, an ordinary engine does. A thrown error is thrown again, to reach main().catch as before. Not async: that would keep `spec` alive across its await (see main()).
const planRunnerOf = (entry) => planThroughEngine.bind(undefined, entry);
function planThroughEngine(entry, { env, spec, languageCode, changedOnly, workspaceDir, acknowledgeQuarantined }, opts) {
  const request = { op: 'app.plan', input: { spec, env, workspaceDir, languageCode, changedOnly, acknowledgeQuarantined, options: opts } };
  return (runStockBuildCliPlanInternal(entry, request) || createStockBuildCliPlanEngineInternal({ env: process.env, files: planFiles() }).run(request)).then((envelope) => (envelope.ok ? envelope.result : rethrow(envelope)));
}
// The dry run's files ports (host/build-plan-ports.js), built only as its engine is composed, and the source check through this entry's own binding (host/content-hash.js, the lazy group the diff's hashing shares). A declaration: main() hands it to ownPlanEntry while this module is still being evaluated.
function planFiles() {
  const captures = offline ? () => ({ ...entryCaptures(), createEngineEntry: offline.createEngineEntry }) : entryCaptures;
  return { ...planPortsOver(captures, (text) => process.stderr.write(text), () => (offline || require('./host/build-plan-host.js')).planBuildHost), appSourceFileErrors: (s, appDir) => appSourceFileErrors(s, appDir) };
}
// main()'s failure: skill_completed telemetry for an apply that ran, then the error printed (haltDisplay) and exit 1 (emitResult).
async function reportMainFailure(err, { emit = emitResult } = {}) {
  await reportCompletion(completionRun, { ok: false, error: err }); if (process.stderr.writableLength) await require('./host/drain-writes.js').drainWrites(process.stderr);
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
// build's result, `ok` only when the build and its verify succeeded. The token is main()'s alone; every other runner, the exported one among them, is commandRunnerOf(null).
function commandRunnerOf(commandLine) { return async function runBuildCommand(input) {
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
  } if (opts.verify || ((opts.phases || PHASES).includes('pages') && (spec.pages || []).length > 0)) loadVerifyCli(); // asked for, or a build whose pages are verified without being asked (engine/build/apply-body.js mustVerifyPages): at least each of those
  // The apply (engine/build/apply-run.js), over this machine's ports and the host chosen above, with what this call read of its input; its write path is all this module's stock default, so its root holds a write permission minted for this call alone (engine/transport/write-outcome.js permitWrites).
  return runApplyCommand({ env, spec, languageCode, changedOnly, workspaceDir, acknowledgeQuarantined, opts, stepTally }, applyPortsOf((made) => host.make(require('../engine/transport/write-outcome.js').permitWrites(made)), commandLine));
}; } /* the export: a declaration, hoisted and rebindable as it always was (helpers/op-closure.js rebinds it before this file's body runs), async, so not constructible, as it always was; and a fresh ambient runner on every call, so no build it runs sees main()'s token */ async function runBuildCommand(build) { return commandRunnerOf(null)(build); }

if (require.main === module) {
  main().catch(reportMainFailure);
}
module.exports = { buildModelApp, buildSendOnce, runBuildCommand, inlineVerifyReader, authorizationKeys, planFor: undefined, isTransientHalt, checkCollisions: undefined, discoverOpDiffState, envTruthy, parseLanguageCode, assertSnapshotInvalidated, persistAppliedBaseline, completionFor, reportCompletion, haltDisplay, reportMainFailure }; lazyExport(module.exports, 'planFor', () => require('./host/sdk-build.js').planFor); /* the collision check is prepared when a caller takes it, with the app name binding it calls, so its first call loads nothing (engine/support/lazy-functions.js PREPARE) */ lazyExport(module.exports, 'checkCollisions', () => { loadSdkBuild(); return opDiff.checkCollisions; });
