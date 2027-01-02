'use strict';
// The Node side of verify's command line (scripts/verify-model-app.js): the work the engine's verify run (engine/verify/verify-run.js)
// and its reader (engine/verify/verify-reader.js) hand to the host because it is Node's - a module loaded where it is first needed,
// the global timer. What the command takes from its modules as it loads (the HTTP client, the transport, the translation export, the
// lazy groups of the declared artifacts' readers) it takes itself, as it always did, and hands in here: `captured`.

/**
 * The reader's host (engine/verify/verify-reader.js `host`).
 * @param {{ readTranslationLabels: Function, readLiveForm: Function, readLiveDashboard: Function, readLiveRule: Function, readLiveBpf: Function,
 *   loadConfigurationArtifacts: Function, loadConfigurationProtected: Function, loadContractHost: Function, loadAppThemeReads: Function }} captured
 *   the command's bindings, and its own loaders of the modules it loads where they are first needed (each `() => require(...)` in the command)
 */
function verifyReaderHost(captured) {
  const {
    readTranslationLabels, readLiveForm, readLiveDashboard, readLiveRule, readLiveBpf,
    loadConfigurationArtifacts, loadConfigurationProtected, loadContractHost, loadAppThemeReads,
  } = captured;
  // The engine takes these as ports (engine/support/required-ports.js takePorts), which calls each with this object as its receiver; the
  // command called its own bindings bare, with the arguments it was given, and so are they called here: through one arrow that hands on
  // the call and reads nothing of the function (the route recordings leave its frame out, helpers/route-oracle-recorder.js FORWARDING).
  const bare = (fn) => (...args) => fn(...args);
  return {
    readTranslationLabels: bare(readTranslationLabels),
    readLiveForm: bare(readLiveForm),
    readLiveDashboard: bare(readLiveDashboard),
    readLiveRule: bare(readLiveRule),
    readLiveBpf: bare(readLiveBpf),
    // The reader's `configuration` member over the reader's SDK: the configuration kinds (host/configuration-artifacts.js verifyConfiguration), read
    // through that SDK - each declared item's definition, its binding when the build was given one (--deployment-settings), a required
    // variable's value, a Custom API's implementation, a rule's publication and the solution's version. Reads only. Under
    // `configurationIdentity: "stable-v1"` the workspace's binding store (`managedManifest`, readVerifyManifest) names the one row each item
    // is checked at (host/configuration-protected.js protectedVerifyPort): never a name lookup, never a write. Both modules load at the first
    // check, the protected one only for that identity, so a verify of a spec without configuration loads neither - which is why the
    // identity test stays here with the loads. Named `configuration`, the member it is. Each module is loaded through the command's own
    // loader, at the check, as the command loaded it.
    configurationCheck: (sdk) => ({
      configuration: async (spec, bindings, managedManifest) => {
        const C = loadConfigurationArtifacts();
        const solutionUniqueName = spec && spec.solution && spec.solution.uniqueName;
        const creates = spec && spec.configurationIdentity === 'stable-v1'
          ? loadConfigurationProtected().protectedVerifyPort({ spec, manifest: managedManifest, dataverse: require('../../engine/transport/dataverse-requests.js').requestClientOf(sdk), solution: solutionUniqueName, bindings })
          : undefined;
        return C.verifyConfiguration(spec, C.configurationContext({ sdk, bindings, solutionUniqueName, creates }));
      },
    }).configuration,
    // Read at each command-state check, as the command read it: Node's URL parser, the parse the transport was written against, through
    // the command's own loader.
    parseUrlFacts: () => loadContractHost().parseUrlFacts,
    ambientThemeRunFor: (sdk) => loadAppThemeReads().ambientThemeRunFor(sdk),
    // The global timer, looked up when the bound is set and before its delay is read: `delayOf` answers the delay, as the command's own
    // expression was evaluated after it named setTimeout.
    setTimer: (fn, delayOf) => setTimeout(fn, delayOf()),
    clearTimer: (timer) => clearTimeout(timer),
  };
}

// This file lives in scripts/host, so its folder minus 'host' is scripts/ with the platform's own separator kept.
const VERIFY_ENTRY = __dirname.slice(0, -'host'.length) + 'verify-model-app.js';
// The environment each load of the command's own module made, by that module, and the loads themselves, oldest first. The dispatcher
// (host/engine-node-host.js) verifies through the environment of the command its own require answers, so a dispatched verify loads the
// command and takes what it takes, as it did when it called that command's export - and a command loaded again (its cache entry dropped)
// is the one used. A copy of the command's source compiled some other way (a test harness) has no such file name and is never one of
// these. Weak: a module the module cache let go is held by nothing here.
const commandEnvironments = new WeakMap();
const commandLoads = [];

/**
 * The environment port of the engine's app.verify (engine/contract/app-verify-ports.js), over what the command took from its modules:
 * { environment, isWorkspaceRefusal, throwawayReaderFor }.
 * Each capture is destructured here, once, and called bare, as the command called it; a lazy group's forwarder is handed on unread.
 * @param {object} entry the module that hands its captures (the command's own, as it loads)
 * @param {object} captured fs, path, createAzHttpClient, nodeTransport, standaloneClient, isTranslationExport, dataverseOrigin, readBaseline,
 *   readVerifyManifest, makeGenpageSdk, verifySpec, makeTempWorkspace, sdkWorkspace, assertSafeOutputDir, loadMakerSdk, readerHost
 */
function nodeVerifyEnvironment(entry, captured) {
  const {
    fs, path, createAzHttpClient, nodeTransport, standaloneClient, isTranslationExport, dataverseOrigin, readBaseline, readVerifyManifest,
    makeGenpageSdk, verifySpec, makeTempWorkspace, sdkWorkspace, assertSafeOutputDir, loadMakerSdk, readerHost,
  } = captured;

  // An SDK on a THROWAWAY workspace - a temporary folder `dispose()` removes - and never on the app folder's own.
  //
  // For the run's own reads: every one of them goes to the server (queries, catalog and relationship reads,
  // the privilege and setting reads), so nothing in the app folder's workspace could answer them, and opening it
  // would only tie a read-only verify to the environment that workspace was first opened for (the SDK refuses a
  // workspace for another one, WORKSPACE_ORG_MISMATCH) - a folder built in one environment and imported into another
  // could not be verified there - and bind a folder that has no workspace yet to whichever environment verified first.
  //
  // For a dashboard read (the reader's dashboardComponents) the tiles verify checks must be the server's: read
  // through the build's own workspace, a copy holding unpushed edits - or one another writer changed mid-read - was
  // what got verified, and a forced refresh there could discard a concurrent writer's edit. A fresh workspace has no
  // local copy to read, discard or race with, and a fresh SDK no cached read to hand back. One per read, not per run:
  // a second read of the same dashboard must not come from the first one's cache.
  async function throwawaySdk(env, httpClient, prefix, sdkOptions, ready) {
    const asked = require('./temp-workspace.js').userAnswer(); // verify-model-app.js asked as it started (host/windows-folder-acl.js ASKED EARLY)
    if (asked !== null) await asked;
    const dir = makeTempWorkspace(prefix);
    const { holdSdk, cleanup } = sdkWorkspace(dir);
    try {
      return { sdk: await makeProvision(env, dir, httpClient, sdkOptions, holdSdk, ready), dispose: () => cleanup({ quietly: true }) };
    } catch (e) {
      cleanup({ quietly: true });
      throw e;
    }
  }

  // The reader for ONE dashboard read: a throwaway SDK (throwawaySdk), deleted after it. The HTTP client - and with it
  // the Azure CLI token - is shared: `opts.httpClient` (the run's own), else one made on the first read. A client per
  // read ran `az account get-access-token` once per dashboard. `opts.makeClient` is a test seam.
  // The command exports this as its own isolatedReaderFor (verify-model-app.js), a function of its own that calls this one. It is named
  // apart so that the code a build runs (scripts/host) names that export at one place only: host/engine-build-parts.js, which makes the
  // build's one reader over its lease's own client. A second place there would be a second reader, and with it a second client.
  function throwawayReaderFor(env, opts = {}) {
    let client = opts.httpClient || null;
    const makeClient = opts.makeClient || createAzHttpClient;
    // sdkOptions.themeReads: the theme's read (the reader's appTheme), strict theme policy (host/app-theme-reads.js), `verify-theme-` folder, read where it always was. Without it, `throwawayPrefix` names the folder ALONE (the engine's lease judges its own theme reads): one of the two names, else refused before a folder is made.
    const nameOnly = (options) => { const named = options ? options.throwawayPrefix : undefined; if (named === undefined) return 'verify-dashboard-'; if (['verify-theme-', 'verify-dashboard-'].includes(named)) return named; throw new TypeError('verify: a throwaway folder is named verify-theme- or verify-dashboard-'); };
    return async (sdkOptions) => throwawaySdk(env, client || (client = makeClient(env, nodeTransport(env))), sdkOptions && sdkOptions.themeReads ? 'verify-theme-' : nameOnly(sdkOptions), sdkOptions);
  }

  async function makeProvision(env, workspaceDir, httpClient = createAzHttpClient(env, nodeTransport(env)), sdkOptions = {}, holdSdk = (sdk) => sdk, ready = null) {
    // A link at the workspace root would make the SDK storage follow it. Refuse before the
    // factory runs. An explicit real directory is created if missing, then re-checked.
    // The command's own fs, not a second copy: a caller that replaced fs must see the same create.
    assertSafeOutputDir(workspaceDir, { create: true, fs });
    // Through the command's own require (loadMakerSdk), at this call, as the command loaded it: a harness that hands the command a
    // replacement maker SDK replaces this one.
    const { createMakerSdk, createNodeWorkspaceStorage } = loadMakerSdk();
    const sdk = holdSdk(createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(workspaceDir), instanceUrl: env, httpClient, ...(sdkOptions && sdkOptions.themeReads ? { themeReads: true } : {}) }));
    await sdk.initWorkspace(); // files only: it sends nothing, so a folder it refuses does not wait for the sign-in below
    if (ready) await ready(); // the run's own sign-in, begun when its client was made (overlapSignIn): nothing is sent before it has ended
    // Only the SDK is returned. The raw `httpClient` used to come back with it because the role
    // privilege check had no SDK surface to read `EntityDefinitions(...)?$select=Privileges`; the
    // vendored bundle now exposes `getEntityPrivileges`, so that escape hatch is gone. Handing the
    // raw transport back with no caller is worse than useless - it advertises a bypass of the SDK
    // that this file deliberately no longer takes.
    return sdk;
  }

  // The command's own run (overlapSignIn, called by its main() alone) begins its Azure CLI token read as the run's client is made - after the
  // spec was accepted and the workspace looked at, so a verify refused for its input starts no CLI - and does the work that needs no token
  // while the CLI answers: the throwaway workspace, the maker SDK, and `loads`, the modules the comparison takes next. openSession, which the
  // run calls straight after openClient, then waits for the read to end before anything can be sent. A run handed a token source of its own,
  // and a process that already holds the token, sign in as they always did.
  let armed = null;
  let signingIn = null;
  const overlapSignIn = (loads) => { armed = loads; };
  function openClient(env, auth) {
    const own = auth ? auth.getToken : undefined;
    const loads = armed;
    armed = null;
    const ahead = loads !== null && own === undefined ? require('./node/engine-node-tokens.js').signInAhead(env) : null;
    signingIn = ahead && { ahead, loads };
    return standaloneClient({ createAzHttpClient, nodeTransport }, env, { sendOnce: isTranslationExport, ...(ahead ? { getToken: ahead.getToken, beginSignIn: ahead.begin } : { getToken: own }) });
  }
  async function openSessionSigningIn({ ahead, loads }, env, httpClient, prefix, sdkOptions) {
    try {
      return await throwawaySdk(env, httpClient, prefix, sdkOptions, () => {
        for (const load of loads) {
          try { load(); } catch { /* the run loads it again where it always did, and says why it cannot */ }
        }
        return ahead.settled();
      });
    } catch (error) {
      // No session will use the token, and the command exits on this failure: the CLI is given up and waited for, so that what it started
      // has ended before the process has (host/node/engine-node-tokens.js startTree says why the exit alone would not do).
      ahead.end();
      await ahead.settled();
      throw error;
    }
  }

  // The workspace refusals the run throws, which the command reports itself (emitResult) and does not leave to its catch-all - as when the
  // check was inline in main(). Identity only: a WeakSet holds nothing alive and carries nothing from one run to the next.
  const workspaceRefusals = new WeakSet();

  const environment = {
    checkWorkspace: (workspaceDir) => assertSafeOutputDir(workspaceDir, { fs }),
    workspaceRefusal: (err) => {
      const refusal = err instanceof Error ? err : new Error(String(err));
      workspaceRefusals.add(refusal);
      return refusal;
    },
    // The run's `auth` as the HTTP client takes it: { getToken } from a caller of the command's export, as it is; { tokens } from an engine
    // with a token source, as the getter the client takes; else nothing - this process's own memo. The dispatcher (host/engine-node-host.js)
    // makes its own getter in its own module, where its verify always made it.
    clientAuth: (auth) => (auth && auth.getToken === undefined && auth.tokens ? { getToken: require('./node/engine-node-tokens.js').legacyTokenGetter(auth.tokens) } : auth),
    // `auth` is what clientAuth answered.
    openClient,
    openSession: (...args) => {
      const pending = signingIn;
      signingIn = null;
      return pending ? openSessionSigningIn(pending, ...args) : throwawaySdk(...args);
    },
    openPageBackend: (env, options) => makeGenpageSdk(env, options),
    environmentOrigin: (env) => dataverseOrigin(env),
    readBaseline: (workspaceDir, key) => readBaseline(workspaceDir, key),
    // With the business rules this workspace's last build found that the environment cannot host (`unavailableRules`), where its record names any.
    readVerifyManifest: (key) => {
      const manifest = readVerifyManifest(key);
      const { workspaceDir, environment: origin, appUniqueName: app, solutionUniqueName: solution } = key;
      const { DIRECTORY, openUnavailableRules } = require('../../engine/state/unavailable-rules.js');
      if (!workspaceDir || !require('node:fs').existsSync(require('node:path').join(workspaceDir, DIRECTORY))) return manifest;
      const unavailableRules = openUnavailableRules(require('./node/ports.js').nodePorts(), { workspaceDir, environment: origin, solution, app }).read();
      return unavailableRules.length ? { ...manifest, unavailableRules } : manifest;
    },
    // The command's own path module, its dirname read at the call.
    specFolder: (specPath) => path.dirname(specPath),
    isolatedReader: throwawayReaderFor,
    readerHost: () => readerHost,
    verifySpec: (spec, reader, options) => verifySpec(spec, reader, options),
  };
  if (entry && entry.filename === VERIFY_ENTRY) {
    commandEnvironments.set(entry, environment);
    commandLoads.push(new WeakRef(entry));
  }
  // Beside the port: how the command recognises a refusal of its own among the envelope's errors, the maker of its exported dashboard reader,
  // and how its main() has the sign-in overlap the run's other work.
  return { environment, isWorkspaceRefusal: (err) => workspaceRefusals.has(err), throwawayReaderFor, overlapSignIn };
}

// The environment of the command whose exports are `commandExports` - what a require of the command answers now (the dispatcher,
// host/engine-node-host.js, requires it first) - or, without them, of the command loaded last; null when there is none.
function commandVerifyEnvironment(commandExports) {
  let found = null;
  for (let i = commandLoads.length - 1; i >= 0; i -= 1) {
    const entry = commandLoads[i].deref();
    if (entry === undefined) commandLoads.splice(i, 1);
    else if (found === null && (commandExports === undefined || entry.exports === commandExports)) found = entry;
  }
  return found === null ? null : commandEnvironments.get(found);
}

module.exports = { verifyReaderHost, nodeVerifyEnvironment, commandVerifyEnvironment };
