'use strict';
// The ambient build host: how the build command makes the SDKs, clients and gates of one invocation today, moved here
// verbatim from build-model-app.js (makeSdk and the gates made before it). It is handed everything a test replaces at the
// command's entry (`captured`, made by build-model-app.js ambientCaptured): the HTTP client factory, the socket, the runner and
// four modules loaded only when this file reaches them, each through a named loader over the entry's own `require`. So a stub
// a test installs at the entry is the one used here, and this file can load nothing else through the entry: it requires none
// of those four modules itself, and every require below names its module literally (scripts/tests/ambient-build-host.test.js).
const fs = require('node:fs');
const path = require('node:path');
const { assertSafeOutputDir } = require('../lib/safe-fs.js');
const { isTranslationExport } = require('../lib/translation-labels.js');
const { configurationSendOnce } = require('../lib/configuration-transport.js');
const { usesCommandStates } = require('../lib/command-state-contract.js');
const { commandStateSendOnce } = require('../lib/command-state-transport.js');
const { usesConfiguration } = require('../lib/configuration-artifacts.js');
// Read through the module object when a build starts, not destructured here: this module is loaded once per process, and a test
// that watches the factory replaces the module's export before it drives the command.
const barriers = require('../lib/publication-barrier.js');
const sendObservers = require('../lib/managed-feature-contract.js');

const buildSendOnce = (method, url, scope) => isTranslationExport(method, url) || configurationSendOnce(method, url, scope);

// The folder an app's workspace lives in, checked before anything is built on it. An APPLY makes the folder if it is
// missing and re-checks it (mkdir on an existing junction succeeds, so the re-check is what refuses one). A DRY RUN
// only ever reads from it, so a folder that is not there — or cannot be inspected — is just one with no workspace; a
// link or a file in its place is refused either way, as everywhere the plugin takes a workspace.
function assertWorkspaceDir(workspaceDir, { create }) {
  try {
    assertSafeOutputDir(workspaceDir, { create });
  } catch (err) {
    if (create || !(err && err.reason === 'uninspectable')) throw err;
  }
}

// Construct the SDK against the vendored bundle + an az-token HttpClient. Two clients:
//   sdk          — carries solutionUniqueName (metadata + record writes auto-join the
//                  solution via the MSCRM.SolutionUniqueName header). Its workspace is a throwaway, prepared
//                  only for a spec with configuration items: they are the one thing written through it as
//                  an artifact (see below); for every other spec it does no workspace I/O.
//   provisionSdk — header-less; owns a workspace. In an APPLY (`persistent`) that is the app
//                  folder's PERSISTENT one: every discovery read (findTables/findColumns/
//                  fetchEntityMetadata) and every artifact (views/charts/forms/app) lands there, so
//                  the app folder accumulates the metadata for reuse/edits — and opening it binds it
//                  to the environment of this run (lib/workspace-binding.js). In a DRY RUN it is a
//                  throwaway inside the SDK's own temp dir: a preview builds nothing, so it must not
//                  bind a folder to an environment it only previewed (the next --apply, against the
//                  environment the operator meant, would be refused), and every read its live plan
//                  makes goes to the server anyway. The persistent folder is only ASKED, read-only,
//                  which environment it belongs to, and the answer comes back as `folderNote` so the
//                  preview can warn that an --apply would stop. Construction is offline (no token
//                  until first call).
async function makeSdk(captured, env, spec, workspaceDir, languageCode, { persistent = true, throttle, previewPush = false, publicationBarrier, sendObserver, workflowEffectGate, managedCreateGate, transport = captured.nodeTransport } = {}) {
  // A link at the workspace root would make the provision SDK's storage follow it. Refuse
  // before either constructor: the first SDK does not use this directory, but once the
  // directory has been refused the factory must not run at all.
  assertWorkspaceDir(workspaceDir, { create: persistent });
  const { createMakerSdk, createNodeWorkspaceStorage } = captured.makerSdk();
  const { makeTempWorkspace, sdkWorkspace } = captured.tempWorkspace();
  const { workspaceBindingError, probeWorkspaceBindingNote } = captured.workspaceBinding();
  const { isolatedReaderFor } = captured.verifySpec();
  const createAzHttpClient = captured.createHttpClient;
  // The one client of both SDK instances and of verify's isolated reader draws its waits for a throttled answer from the run's budget (`throttle`, made by main()).
  // The build's own `--verify` reads a form's captions in a language the form read does not carry from a translation export (verify-model-app.js readerFor), through this client:
  // that request is sent once whatever answers it (isTranslationExport), as in the standalone verify — a long action, which a re-send would run a second time.
  // The publication barrier checks every publish request when it is dispatched (publicationBarrier.gateRequest). The send observer of managed
  // attempts (managed-feature-contract.js createAttemptSendObserver) sits INSIDE the gate, so a request the barrier answers itself is never counted
  // as sent; with no attempt's window open it passes every request untouched.
  // A configuration write is sent once too, by the request's explicit scope or the ambient one (buildSendOnce; lib/configuration-transport.js says why).
  // A declared business rule's or process flow's workflow write is screened by the gate of the store that holds its effect
  // (lib/deferred-workflow-gate.js): main() makes the gate only when one of those features is on, and the build binds it to its
  // store; with no gate the client is made exactly as before.
  // Protected configuration's deferred managed-create gate (lib/managed-create-transport.js), made by main() only while protected
  // configuration is in play, shares that one slot with it through composeWriteGates: both screen every request, and one both claim is
  // refused unsent. It is installed on this one client, so the requests the SDK sends without the solution header (an environment
  // variable value's create, a duplicate rule's publication) are screened as well. Inert outside a protected create set.
  const writeGate = managedCreateGate ? require('../lib/managed-create-transport.js').composeWriteGates(workflowEffectGate, managedCreateGate) : workflowEffectGate;
  // The Node socket (host/node-transport.js), behind the publication barrier and the send observer when the build has them.
  const gatedSocket = (socket) => (publicationBarrier ? publicationBarrier.gateRequest(sendObserver ? sendObserver.wrap(socket) : socket) : socket);
  const httpClient = createAzHttpClient(env, { throttle, sendOnce: buildSendOnce, request: gatedSocket(transport.request), ...(writeGate ? { workflowEffectGate: writeGate } : {}) });
  // commandStates (lib/command-state-run.js): a client of their own, made only for a spec that declares them, through which nothing but the
  // command-state transport sends (lib/command-state-transport.js: the appaction reads and one row PATCH). Its row PATCH is sent once, whatever
  // answers it (commandStateSendOnce): a conditional write sent again after an unseen answer would hide whether the first one landed. It is
  // screened by the same publication barrier and write gate as the client above.
  const commandStateClient = usesCommandStates(spec)
    ? createAzHttpClient(env, { throttle, sendOnce: commandStateSendOnce, request: gatedSocket(transport.request), ...(writeGate ? { workflowEffectGate: writeGate } : {}) })
    : undefined;
  const sdkTempDir = makeTempWorkspace('model-app-');
  let sdk;
  let provisionSdk;
  // Ends the two instances made below, then removes their folder (lib/temp-workspace.js sdkWorkspace) — on every path that removes it.
  const { holdSdk, cleanup } = sdkWorkspace(sdkTempDir);
  // Inside the temp dir that `cleanup` removes, so a preview has nothing more to strand.
  const provisionDir = persistent ? workspaceDir : path.join(sdkTempDir, 'preview-workspace');
  // Everything fallible after the directory exists runs INSIDE this guard, because the caller's
  // `finally { cleanup() }` only becomes reachable once this function RETURNS — so anything that
  // throws before the return strands the throwaway workspace for the life of the machine.
  //
  // That deliberately includes the `createMakerSdk` CONSTRUCTORS, not just `initWorkspace`: the
  // constructor now builds the injected-storage adapter (`createNodeWorkspaceStorage`), so it
  // touches the filesystem and can fail on its own. Guarding only the init left both constructions
  // outside the net. Matches provision-solution.js and ai-preflight.js, which already keep
  // construction inside their protected region for this exact reason.
  //
  // `workspaceDir` is deliberately NOT removed — it is the caller's durable workspace, not a
  // throwaway, so a failed run must leave it exactly as it found it.
  let folderNote = null;
  try {
    sdk = holdSdk(createMakerSdk({
      // A throwaway workspace: only the configuration items work in it (prepared below), and each of them re-reads the server's copy.
      workspaceStorage: createNodeWorkspaceStorage(sdkTempDir),
      instanceUrl: env,
      httpClient,
      solutionUniqueName: spec.solution && spec.solution.uniqueName,
      // #455: the App, Form and Dashboard adapters bake this in at construction, so it is the ONLY
      // way to stop sitemap titles and FormXML labels being written at a hardcoded 1033. Omitted
      // (undefined) means the SDK's own DEFAULT_LCID, which preserves the previous behaviour exactly.
      ...(languageCode ? { languageCode } : {}),
    }));
    provisionSdk = holdSdk(createMakerSdk({
      // An apply's store announces, or refuses, the SDK's one-way upgrade of an older app folder (node/workspace-upgrade.js).
      workspaceStorage: persistent
        ? require('./node/workspace-upgrade.js').announcingStorage(createNodeWorkspaceStorage(provisionDir), { workspaceDir: provisionDir, spec })
        : createNodeWorkspaceStorage(provisionDir),
      instanceUrl: env,
      httpClient,
      // Must match the `sdk` instance above: `pushArtifact` refuses a push whose stored artifact
      // language disagrees with the SDK performing it (for language-sensitive registrations), so two
      // instances at different LCIDs would make every push of a fetched artifact fail.
      ...(languageCode ? { languageCode } : {}),
      // A form create whose answer was lost converges instead of halting. The HTTP client re-sends a POST that
      // got no answer; when the first attempt had committed, the SDK sees the re-send's 412 for the id it minted
      // and, without this, reports ARTIFACT_ALREADY_EXISTS — a halt a re-run repeats until the workspace is
      // reset by hand (requireSuccessfulPush). With it the SDK reads that row and adopts it ONLY when it is
      // exactly what was sent, writing nothing (a Main form only; anything else is refused with the reason,
      // and the halt is as before). It is on THIS instance because it pushes every form. This instance is
      // header-less, so no solution membership is demanded of the row — a form joins its solution after its
      // push. An adoption reports `saved: false`; pushFailed knows that is not a failure.
      createRecovery: 'adoptExact',
      // app.theme (Preview) runs on THIS instance (lib/sdk-build.js ensureThemeApplied): its reads go through the strict
      // theme read policy only when the spec declares a theme, so a spec without one makes exactly the requests it made before.
      ...(spec.app && spec.app.theme !== undefined ? { themeReads: true } : {}),
    }));
    if (!persistent) fs.mkdirSync(provisionDir);
    try {
      await provisionSdk.initWorkspace();
    } catch (err) {
      // `initWorkspace` is where the SDK refuses a workspace that belongs to another environment, before it
      // reads or writes anything, and where it reads a manifest the JSON parser may reject. That is an
      // operator's problem to solve, not a crash: say which environments are involved and what the safe ways
      // forward are (lib/workspace-binding.js). Only an apply can meet it: a preview's workspace is brand new.
      throw workspaceBindingError(err, { env, workspaceDir }) || require('./node/workspace-upgrade.js').workspaceUpgradeError(err, { workspaceDir }) || err;
    }
    // The configuration items (environment variables, connection references, Custom APIs, duplicate-detection rules) are written through
    // `sdk`, because their creates must join the solution, and the SDK writes each one as an artifact: it creates it in the workspace, pushes
    // it, and reads the server's copy back with `fetchArtifact(…, { overwrite: true })`. Every one of those refuses a workspace that was never
    // prepared (WORKSPACE_NOT_INITIALIZED), so without this a spec that declared one halted at the data model, every time.
    // Prepared only for a spec that uses them (lib/configuration-artifacts.js usesConfiguration, the test the engine makes before building
    // their runtime), so every other spec keeps the client it had. Preparing sends no request: it reads and writes this throwaway folder only
    // (manifest.json and the kind folders), which is removed with the rest of the run's temporary files.
    if (usesConfiguration(spec)) await sdk.initWorkspace();
    // The default build's new configuration rows (lib/configuration-create-writer.js) are sent through this one authenticated
    // client, never through `sdk`'s solution-scoped writes, so that the writer alone decides each request's headers (a value row
    // and a rule's publication carry no solution header). Held for `sdk` by lib/configuration-create-bridge.js (no requires, so the writer and its
    // stable-identity modules load only when the configuration runtime compiles a create), with the durable app
    // workspace its receipt lives in and the header-less provision SDK its proof reads use, both handed over apart from this
    // temporary solution SDK. An apply only: a preview never writes a receipt.
    if (persistent && usesConfiguration(spec)) {
      require('../lib/configuration-create-bridge.js').attachConfigurationCreateBridge(sdk, {
        httpClient, apiUrl: (p) => sdk.dataverse.apiUrl(p), workspaceDir, reader: provisionSdk, environmentUrl: env, authoringLanguageCode: languageCode,
      });
    }
    if (!persistent) {
      // The preview did not open the app folder's workspace, so it cannot be refused by it — but an --apply
      // would be, and the operator is better told now than after the plan has been read and approved.
      folderNote = await probeWorkspaceBindingNote(createMakerSdk, createNodeWorkspaceStorage(workspaceDir), { env, workspaceDir, httpClient });
    }
  } catch (err) {
    cleanup();
    throw err;
  }
  // Only the two SDK instances, the cleanup and verify's isolated dashboard reader are returned (and, for a
  // preview, the note it owes about the app folder). The raw `httpClient` used to come back with them so the
  // caller could wire verify's role-privilege reader — that read had no SDK surface and had to compose an
  // absolute `EntityDefinitions(...)?$select=Privileges` request itself. The vendored bundle now exposes
  // `getEntityPrivileges`, so the reader takes the SDK and the raw client has no caller. Returning it anyway
  // would advertise a bypass this file no longer takes.
  //
  // The isolated reader is built HERE so it shares this client, and with it the Azure CLI token: made by the
  // caller, it created a client of its own, and a second `az account get-access-token`, for every build's
  // dashboard verify. Each read still gets its own throwaway workspace and SDK (verify-model-app.js).
  const isolatedReader = isolatedReaderFor(env, { httpClient });
  // `--preview-push` hands the SDK's push preview a client to read with (lib/push-preview.js), and only then. It
  // is the same client wrapped read-only, so it can be given out without the bypass above: a write through it is
  // refused before it is sent. Undefined otherwise, so a run without the flag gets nothing it did not get before.
  const previewHttpClient = previewPush ? require('../../engine/support/readonly-operations.js').readOnlyHttpClient(httpClient).client : undefined;
  return { sdk, provisionSdk, cleanup, isolatedReader, folderNote, previewHttpClient, commandStateClient };
}

// One invocation's ambient construction (AmbientInput: route 'ambient', env, spec, workspaceDir, authoringLanguageCode, throttle,
// persistent, apply, previewPush, captured), in today's order: barrier, send observer, the two gates the predicates ask for, then
// the SDKs. `made` and the gates are handed back for the command to wire as it always has.
async function makeAmbientBuild({ env, spec, workspaceDir, authoringLanguageCode, throttle, persistent, previewPush, captured }) {
  const { createPublicationBarrier } = barriers;
  const { createAttemptSendObserver } = sendObservers;
  const publicationBarrier = createPublicationBarrier();
  const sendObserver = createAttemptSendObserver();
  // The workflow effect gate of declared business rules and process flows, bound to the managed binding store once the build opens
  // it (lib/deferred-workflow-gate.js). Made only while one of those features is on, so with both off the client is unchanged.
  const workflowEffectGate = captured.predicates.workflow() ? require('../lib/deferred-workflow-gate.js').createDeferredWorkflowGate() : null;
  // Protected configuration's deferred managed-create gate, made only for an apply where protected configuration is in play: the App
  // Spec sets configurationIdentity "stable-v1", or the workspace's binding store still holds configuration state after the opt-in was
  // removed (sdk-build.js protectedConfigurationInPlay, a local read that sends nothing). Otherwise none is made and no protected module
  // is loaded, so such a build sends, prints and loads exactly what it did before. The engine binds it to the binding store.
  const managedCreateGate = captured.predicates.managed() ? require('../lib/managed-create-transport.js').createDeferredManagedCreateGate() : null;
  const made = await makeSdk(captured, env, spec, workspaceDir, authoringLanguageCode, { persistent, throttle, previewPush, publicationBarrier, sendObserver, ...(workflowEffectGate ? { workflowEffectGate } : {}), ...(managedCreateGate ? { managedCreateGate } : {}), transport: captured.nodeTransport });
  return Object.freeze({
    route: 'ambient', folderNote: made.folderNote, previewHttpClient: made.previewHttpClient, connections: undefined, publicationBarrier,
    runBuild: captured.runner, made, sendObserver, workflowEffectGate, managedCreateGate, latchBindingGroups: latchNothing,
    settle: settledAtOnce, settleOuter: outcomeAsItIs,
  });
}

// The ambient host binds nothing to the build's binding store: its gates are bound by the engine body, as today.
function latchNothing() {}
// Nor does it have a root to end: settle resolves ok at once, and the outer net hands back the outcome as it is (a thrown primary rethrown).
async function settledAtOnce() { return SETTLED_OK; }
function outcomeAsItIs(outcome) { if (outcome.thrown) throw outcome.thrown.error; return outcome.r; }
const SETTLED_OK = Object.freeze({ status: 'ok', error: null, cleanup: Object.freeze([]) });

// The host's identity, what an entry selects by (frozen, so it cannot be redirected). The command calls makeAmbientBuild, the same
// function, by its module export, so the per-operation closure measurement (tests/helpers/op-closure.js) sees this module run.
const ambientBuildHost = Object.freeze({ make: makeAmbientBuild });

module.exports = { ambientBuildHost, makeAmbientBuild, assertWorkspaceDir, buildSendOnce };
