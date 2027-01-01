'use strict';
// The Node engine host's ports for app.build (engine/operations/app-build.js over engine/contract/app-apply-ports.js), the default the
// host (host/engine-node-host.js) fills when its caller names none: the apply's ports as the build command makes them
// (host/build-apply-ports.js applyPortsOver), over the bindings below, the engine build host's make, and the app's build lease.
//
// Nothing of the build loads until a method is first called: the host's ports are forwarders until then (engine-node-host.js), and the
// ports and their bindings are made once per process, at the first apply. The build itself, its preflight read, its baseline and its
// inline verify reader are the build entry's own exports (scripts/build-model-app.js, loaded then, as the host loads the verify command
// for app.verify), so an apply served here runs the same body over the same lazy groups as the command line's; the rest are taken as
// the entry takes them.

// The progress writer: the stream and its writer are read at each write, before the line is made, as the command line writes them.
const stderrReport = (line) => {
  const stream = process.stderr;
  const write = stream.write;
  return Reflect.apply(write, stream, [line()]);
};

let hostBindings = null;
function hostApplyCaptures() {
  if (hostBindings) return hostBindings;
  const { lazyFunctions } = require('../../engine/support/lazy-functions.js');
  const entry = require('../build-model-app.js');
  // The build entry loads the verify command as its own command's run begins, which an apply made here is not. So it is loaded with the bindings, before the
  // apply's lease: an installation that cannot load it makes no apply, whether or not this one verifies.
  require('../verify-model-app.js');
  const { createApplyRules, outcomeRules: { assertSnapshotInvalidated } } = require('../../engine/build/apply-rules.js');
  const plan = require('./build-plan-ports.js').hostCaptures();
  const { nodeTransport } = require('./node-transport.js');
  const { dataverseRequest, readProvisionedLanguages, readOrgLanguageCode, preflightAuth, dataverseOrigin } = require('./dataverse-auth.js');
  const { openApplyEntry, protectedConfigurationInPlay, appUniqueName } = lazyFunctions(() => require('./sdk-build.js'));
  const { validateAppSpec, normalizeLanguageCode } = lazyFunctions(() => require('./app-spec.js'));
  const { resolveAuthoringLanguage } = lazyFunctions(() => require('./entity-provision.js'));
  const { openJournal } = lazyFunctions(() => require('./build-journal.js'));
  const { appSourceFileErrors } = lazyFunctions(() => require('./content-hash.js'));
  const { readBaseline, baselineForBuild, writeBaseline } = lazyFunctions(() => require('./deployed-baseline.js'));
  const { runChangedOnlyApply, resolveLiveIdentity } = lazyFunctions(() => require('./changed-only-flow.js'));
  const { makeGenpageSdk } = lazyFunctions(() => require('./genpage-sdk.js'));
  const { verifySpec } = lazyFunctions(() => require('./verify-spec.js'));
  const { probeWorkspaceBindingError } = require('./workspace-binding.js');
  const { engineBuildDeps } = require('./engine-build-deps.js');
  const { applyWorkspaceOf } = require('./app-operation-lease.js');
  const applySnapshotStore = require('./apply-snapshot-store.js');
  // The gates and the build's spec check are the engine's rules (engine/build/apply-rules.js) over the same functions the entry's are.
  const { gatePredicates, checkForBuild } = createApplyRules({
    protectedConfigurationInPlay: (...args) => protectedConfigurationInPlay(...args),
    openerPorts: Object.freeze({ leases: Object.freeze({ workspaceOf: applyWorkspaceOf }) }),
    validateAppSpec: (...args) => validateAppSpec(...args), normalizeLanguageCode: (...args) => normalizeLanguageCode(...args),
    writeBaseline: (...args) => writeBaseline(...args), appSourceFileErrors: (...args) => appSourceFileErrors(...args),
  });
  // An operation's tokens (engine/build/apply-run.js `signing`) become the legacy clients' `getToken`: the socket's reads, the SDK
  // clients and page backends made over it, and the sign-in check. Without them each binding is called exactly as the command line's.
  // The sign-in check is not let read the Azure CLI's account either (its 401 wording): the token came from the caller's source, so
  // the machine's own sign-in says nothing about whom it was issued to.
  const signedBy = (signing) => require('./node/engine-node-tokens.js').legacyTokenGetter(signing.tokens);
  const transport = (env, signing) => (signing ? { ...nodeTransport(env), getToken: signedBy(signing) } : nodeTransport(env));
  const signedPreflight = (env, deps, signing) => (signing ? preflightAuth(env, { ...deps, getToken: signedBy(signing), azIdentity: () => null }) : preflightAuth(env, deps));
  hostBindings = Object.freeze({
    acknowledgeQuarantines: plan.acknowledgeQuarantines, assertConfigurationCreatesClear: plan.assertConfigurationCreatesClear,
    assertLegacyConfigurationCopiesClean: plan.assertLegacyConfigurationCopiesClean, confinedReader: plan.confinedReader,
    openJournal, readBaseline, baselineForBuild, persistAppliedBaseline: entry.persistAppliedBaseline,
    protectedConfigurationFull: () => require('./changed-only-flow.js').PROTECTED_CONFIGURATION_FULL,
    assertSnapshotInvalidated, applySnapshotStore,
    createEngineEntry: openApplyEntry, transport, nodeTransport, dataverseRequest, readProvisionedLanguages, readOrgLanguageCode, preflightAuth: signedPreflight,
    resolveAuthoringLanguage, dataverseOrigin, appUniqueName, gates: gatePredicates, makeGenpageSdk, verifySpec,
    inlineVerifyReader: entry.inlineVerifyReader, engineBuildDeps, validateForBuild: checkForBuild, runChangedOnlyApply, resolveLiveIdentity,
    signIn: () => require('./build-write-parts.js').SIGN_IN, probeWorkspaceBindingError, makerSdk: () => require('./maker-sdk.js'),
    buildModelApp: entry.buildModelApp, discoverOpDiffState: entry.discoverOpDiffState,
  });
  return hostBindings;
}

// An apply always runs on the engine build host (engine/build/host-select.js buildHostOf: an apply without a push preview, which
// app.build refuses), so its make is the engine build host's, loaded at the first make. The stock composition's (a dispatcher whose
// caller gave no port of its own, host/engine-node-core.js) hands each root a write permission minted for that make alone
// (engine/transport/write-outcome.js permitWrites); any other composition's root holds none.
const engineMake = (made) => require('./engine-build-host.js').engineBuildHost.make(made);
const stockEngineMake = (made) => engineMake(require('../../engine/transport/write-outcome.js').permitWrites(made));

/**
 * The `app.build` ports: `files` (with `appLease`, the app's build lease, host/app-operation-lease.js withAppBuildLease) and
 * `environment`, the apply's ports as the build command makes them (host/build-apply-ports.js applyPortsOver). They are made once per
 * process, at the first call: the Node engine host (host/engine-node-host.js) hands the engine forwarders that call this only when an
 * apply first calls a member, so an engine that runs no apply never loads this module.
 */
const nodePorts = new Map(); // by `stock`: the two compositions' ports, each made once per process
const LEASE_EFFECTS = Object.freeze({ transientBeforeAdmission: true });
function nodeApplyPorts(stock = false) {
  const key = stock === true;
  if (nodePorts.has(key)) return nodePorts.get(key);
  const made = require('./build-apply-ports.js').applyPortsOver(hostApplyCaptures, stderrReport, key ? stockEngineMake : engineMake);
  const { withAppBuildLease } = require('./app-operation-lease.js');
  const { assertBuildWorkspace } = require('./safe-fs.js');
  // The workspace checks the command line makes before its lease (a link at the workspace's name or at its journal's), made here before
  // this lease too: the operation calls its lease port first, so a direct request is refused before it reads, signs in or writes.
  const appLease = (scope, operation) => {
    assertBuildWorkspace(scope.workspaceDir, { apply: true });
    // What this lease does before the apply's grant admission (engine/operations/app-build.js) is transient: it creates the workspace
    // folder and takes and lets go of the lease file. Nothing a later run trusts (manifest, snapshot, receipts, approvals) is written by
    // it, so the operation may answer a refused admission as having changed nothing; it is told so beside the lease.
    return withAppBuildLease(scope, (buildLease) => operation(buildLease, LEASE_EFFECTS));
  };
  const ports = Object.freeze({ files: Object.freeze({ ...made.files, appLease }), environment: made.environment });
  nodePorts.set(key, ports);
  return ports;
}

module.exports = { nodeApplyPorts };