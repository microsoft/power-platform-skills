'use strict';
// The ports of an apply of the build command (engine/build/apply-run.js), by port and method: data only, so a descriptor can read
// them without loading the run. `files` is this machine as the command line holds it (the workspace, the app folder, the progress
// stream); `environment` is what reaches the environment (the socket, the identity and language reads, the build's construction).
// Every method calls the build entry's own binding the way the command line called it before the apply moved, so its order, its
// receiver and the moment each binding was taken are the command line's (scripts/build-model-app.js applyPortsOf).
//   files —
//     report(text) — writes `text` as it is to the command's progress stream (stderr), and answers what the writer answered;
//     acknowledgeQuarantines(workspaceDir, raw), assertConfigurationCreatesClear(workspaceDir, facts),
//       assertLegacyConfigurationCopiesClean(workspaceDir) — as app-plan-ports.js; an apply stops on what they throw;
//     resolvePath(p) — `p` made absolute against the process's folder;
//     confinedReader(dir) — the reader of the files under `dir`, confined to it;
//     openJournal(workspaceDir, header) — the build journal of the run (null when the workspace keeps none);
//     readBaseline(workspaceDir, identity) — the baseline an earlier apply left for this environment and app, or null;
//     baselineForBuild(baseline) — what the build reads of it;
//     invalidateSnapshot(workspaceDir) — invalidates the changed-only snapshot before an apply writes; throws when it cannot;
//     persistAppliedBaseline(result, facts) — keeps the applied spec as the next run's baseline when the result says to;
//     protectedConfigurationFull() — the reason a changed-only apply with protected configuration is a full one;
//   environment —
//     openEntry() — the engine entry pair of the run ({ seal, run });
//     transport(env) — the socket every request of the run goes out on;
//     dataverseRequest(...) — the raw Dataverse request the bootstrap reads are made with;
//     readProvisionedLanguages(env, read), readOrgLanguageCode(env, read, failed), preflightAuth(env, options),
//       resolveAuthoringLanguage(request), probeWorkspaceBinding({ env, workspaceDir }) — the identity and language reads;
//     dataverseOrigin(env), appUniqueName(spec) — the identity a baseline is kept under;
//     gates(facts) — the workflow and managed-create gate predicates the host is told;
//     make(engineInput) — the build's construction (the root);
//     makeGenpageSdk(env, options), verifySpec(spec, reader, options), inlineVerifyReader(made, spec, readers) — the inline verify;
//     engineBuildDeps(built, run, options) — the root's dependencies of the build;
//     validateForBuild(spec, opts), runChangedOnlyApply(request), resolveLiveIdentity(request) — the changed-only flow;
//     buildModelApp — the build itself, and discoverOpDiffState — its preflight read: both handed on as they are.
const APPLY_PORTS = Object.freeze({
  files: Object.freeze([
    'report', 'acknowledgeQuarantines', 'assertConfigurationCreatesClear', 'assertLegacyConfigurationCopiesClean', 'resolvePath', 'confinedReader',
    'openJournal', 'readBaseline', 'baselineForBuild', 'invalidateSnapshot', 'persistAppliedBaseline', 'protectedConfigurationFull',
  ]),
  environment: Object.freeze([
    'openEntry', 'transport', 'dataverseRequest', 'readProvisionedLanguages', 'readOrgLanguageCode', 'preflightAuth', 'resolveAuthoringLanguage',
    'probeWorkspaceBinding', 'dataverseOrigin', 'appUniqueName', 'gates', 'make', 'makeGenpageSdk', 'verifySpec', 'inlineVerifyReader',
    'engineBuildDeps', 'validateForBuild', 'runChangedOnlyApply', 'resolveLiveIdentity', 'buildModelApp', 'discoverOpDiffState',
  ]),
});

module.exports = { APPLY_PORTS };
