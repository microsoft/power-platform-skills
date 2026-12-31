'use strict';
// The Node side of an apply of the build: what the apply's body (engine/build/apply-body.js) and its run (engine/build/apply-run.js, over
// the ports of engine/contract/app-apply-ports.js) read of this machine, and the dry run's own Node supplies (the run id, the wait, the
// clock and the draw of a retry's backoff, the create port, the connection inventory and a publication barrier).
//
// Each composer calls each function through the BINDINGS `capture()` answers, called once, at the first method that needs one (and, for
// applyPortsOver, as the ports are made: the build and its preflight read are handed on as they are). The bindings are the functions
// themselves, as the build entry took them: a module's function destructured when the module loads, or a lazy group of them
// (engine/support/lazy-functions.js) taken together at the first call of any. Each is called bare, with the caller's arguments, at the
// call, so its order, its receiver and the moment it was taken are the command line's (scripts/tests/apply-pins.test.js pins them).
//   build-model-app.js hands its own top-level bindings; the Node engine host hands those of host/build-apply-node.js, taken once per
//   process at its first apply. Nothing here loads a module of the build but NODE_URL's parse, at its first parse.

const path = require('node:path');

// A port member that calls the binding `name` bare, with the caller's arguments, at each call.
const bareOf = (take) => (name) => (...args) => {
  const fn = take()[name];
  return fn(...args);
};
const once = (capture) => {
  let bound = null;
  return () => bound || (bound = capture());
};

// The parse of a URL's facts the plan and the apply are handed (host/contract-host.js), loaded at its first parse.
const NODE_URL = Object.freeze({ parse: (text) => require('./contract-host.js').parseUrlFacts(text) });

/**
 * The dry run's Node supplies (engine/build/plan-body.js): read where the caller's `deps` have none.
 * @param {() => object} capture answers randomUUID, createPassthroughCreates, readConnections, createPublicationBarrier
 * @param {object} [url] the URL parse to hand on: the caller's own (the command line's, loaded by its own require), else NODE_URL
 */
function nodePlanOver(capture, url = NODE_URL) {
  const call = bareOf(once(capture));
  return Object.freeze({
    runId: () => call('randomUUID')(),
    sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
    clock: () => Date.now, // the clock itself: the body takes it where it resolves its dependencies and calls it bare, as an apply takes Date.now
    random: () => Math.random(),
    creates: () => call('createPassthroughCreates')(),
    connections: (env) => async () => (await call('readConnections')(env)).value,
    publicationBarrier: () => call('createPublicationBarrier')(),
    url,
  });
}

// The members of the apply body's host (engine/build/apply-body.js createApplyBody) that call a binding of the same name.
const APPLY_HOST_CALLS = Object.freeze([
  'readApprovalRecord', 'approvalFingerprint', 'writeApprovalRecord', 'deleteApprovalRecord', 'randomUUID', 'discoverOpDiffState',
  'createPassthroughCreates', 'readConnections', 'createPublicationBarrier', 'describeWithheld', 'openBuildBindingGroups', 'collectOwedPublishes',
  'settleOwedPublishes', 'settleOwedLengths', 'appUniqueName', 'normalizePageSource', 'readVerifyManifest', 'applyWorkspaceOf', 'normalizeFormId',
]);

/**
 * The host of an apply's body. `wait`, `clock` and `random` are what the body takes where `deps` has none: a timer wait, the clock
 * function itself (called bare, as Date.now was) and the draw function itself (handed to a retry's backoff at each wait). The
 * apply-snapshot store's lease is reached through the module object, read at the call.
 * @param {() => object} capture answers the bindings APPLY_HOST_CALLS names and `applySnapshotStore`
 * @param {object} plan nodePlanOver's supplies (its `sleep` and `clock`)
 * @param {object} openerPorts the writer-opener ports the body hands on (held, never called here)
 */
function applyHostOver(capture, plan, openerPorts) {
  const take = once(capture);
  const call = bareOf(take);
  return Object.freeze({
    ...Object.fromEntries(APPLY_HOST_CALLS.map((name) => [name, call(name)])),
    applySnapshotStore: Object.freeze({
      acquireLease: (...args) => take().applySnapshotStore.acquireLease(...args),
      releaseLease: (...args) => take().applySnapshotStore.releaseLease(...args),
    }),
    wait: plan.sleep, clock: plan.clock, random: () => Math.random, url: plan.url,
    openerPorts,
  });
}

/**
 * A run's token reader over `read`, held to the account the run's first token names. After a 401 a client asks the Azure CLI for a fresh
 * token (engine/transport/http-client.js), and an `az login` made meanwhile would have the rest of the run read and written as someone else.
 * Such a token is refused before anything is sent with it, and so is every later read of the run. Whom a token names is asked only when its
 * text differs from the last one's (`accounts()`, node/engine-node-tokens.js ACCOUNTS, loaded then); a token that names no account is
 * accepted, as it always was. Kept for the one run, in memory. `accountChanged()` answers what to say once that has happened, else null.
 * Not covered: the Power Apps service's token (host/build-write-parts.js `powerapps`), another sign-in of the same CLI, which only reads.
 */
function heldToOneAccount({ read, accounts }) {
  let last = null;
  let who = null; // every id the run's tokens have named its account by
  let changed = null;
  const getToken = (origin, options) => {
    if (changed) throw new Error(changed);
    const token = read(origin, options);
    if (!token || token === last) return token;
    if (last !== null) {
      const { accountOf, namesAccount, isAnotherAccount, changed: message } = accounts();
      const now = accountOf(token);
      who = who || accountOf(last);
      if (isAnotherAccount(who, now)) throw new Error(changed = message);
      if (namesAccount(now)) who = { ...now, ...who };
    }
    last = token;
    return token;
  };
  return { getToken, accountChanged: () => changed };
}

/**
 * The sign-in of the apply the command line makes itself, begun as its run begins, so that the Azure CLI answers while the run loads. The CLI
 * takes from a fifth of a second to several, and the apply used to load most of its modules before it asked, stand idle for the answer, and
 * load a quarter of them only then.
 *
 * Called under the build lease (scripts/build-model-app.js), after everything the command line refuses by itself: a refused command and a second
 * apply start no CLI. It starts the run's first token read (node/engine-node-tokens.js signInAhead) and asks Windows who the user is
 * (temp-workspace.js askUserEarly: the throwaway workspace needs the answer). `over` wraps two of the run's bindings: the sign-in check loads what
 * the run loads after it and then waits for the CLI, so nothing is sent before the token is there; the check and the run's reader (`signIn`, held to
 * one account by applyPortsOver) take that answer once, a failed one too, so it is said in the same words after one start; every later read is
 * the reader's own. `end` is for a run that is over, however it ended: a run that stopped before its check gives the CLI up and waits until it
 * has gone, so that nothing it started outlives the command.
 * An apply made by an importer or an operation has none of this: its caller decides when a token is read.
 * @param {{ begin: () => void, getToken: Function, settled: () => Promise<void>, end: () => void } | null} ahead signInAhead's answer: null when
 *   there is nothing to start (no environment to ask for, or a token this process holds), and then every binding is the run's own
 * @param {() => void} askUserEarly handed in, as `ahead` is, so that this module still reaches no process, file or socket
 * @param {(() => unknown)[]} loads what the run loads after the check whatever it finds. One that cannot be loaded is left alone here: the
 *   run loads it again where it always did, and says why it cannot
 */
function signInBesideLoading(ahead, askUserEarly, loads) {
  if (ahead === null) return { over: (bindings) => bindings, end: async () => {} };
  ahead.begin();
  // From here the CLI is this run's to end, and only `end` below does it: nothing may throw before the caller holds it. The question is a head
  // start and no more; what it could not ask, or could not load, the run meets itself, and says so.
  try { askUserEarly(); } catch { /* as with `loads` below */ }
  return {
    over: ({ signIn, preflightAuth, ...bindings }) => ({
      ...bindings,
      signIn: () => ({ ...signIn(), read: (origin, options) => ahead.getToken(origin, options) }),
      preflightAuth: async (...args) => {
        for (const load of loads) {
          try { load(); } catch { /* the run meets it, and says so */ }
        }
        await ahead.settled();
        return preflightAuth(...args);
      },
    }),
    end: () => {
      ahead.end();
      return ahead.settled();
    },
  };
}

const FILES_CALLS = Object.freeze([
  'acknowledgeQuarantines', 'assertConfigurationCreatesClear', 'assertLegacyConfigurationCopiesClean', 'confinedReader', 'openJournal', 'readBaseline',
  'baselineForBuild', 'persistAppliedBaseline', 'protectedConfigurationFull',
]);
const ENVIRONMENT_CALLS = Object.freeze([
  'transport', 'dataverseRequest', 'readProvisionedLanguages', 'readOrgLanguageCode', 'preflightAuth', 'resolveAuthoringLanguage', 'dataverseOrigin',
  'appUniqueName', 'gates', 'makeGenpageSdk', 'verifySpec', 'inlineVerifyReader', 'engineBuildDeps', 'validateForBuild', 'runChangedOnlyApply',
  'resolveLiveIdentity',
]);

/**
 * The ports of an apply (engine/contract/app-apply-ports.js) over the make of the host the caller chose.
 *   report(line) reads the progress stream and its writer at each write, before it makes the line, as `process.stderr.write(...)` read
 *   them before it evaluated its argument; resolvePath reads path.resolve before the folder.
 * @param {() => object} capture answers the bindings FILES_CALLS and ENVIRONMENT_CALLS name, and createEngineEntry, nodeTransport,
 *   signIn (what a run's token reader is made over: heldToOneAccount), probeWorkspaceBindingError, makerSdk (the maker SDK module, loaded by the caller's own require), assertSnapshotInvalidated,
 *   applySnapshotStore, buildModelApp and discoverOpDiffState
 * @param {(line: () => string) => unknown} report the progress writer
 * @param {(made: object) => unknown} make the chosen host's make
 */
function applyPortsOver(capture, report, make) {
  const take = once(capture);
  const call = bareOf(take);
  const { buildModelApp, discoverOpDiffState } = take();
  return {
    files: {
      report: (line) => report(line),
      ...Object.fromEntries(FILES_CALLS.slice(0, 3).map((name) => [name, call(name)])),
      resolvePath: (dir) => {
        const resolve = path.resolve;
        return Reflect.apply(resolve, path, [dir()]);
      },
      ...Object.fromEntries(FILES_CALLS.slice(3, 7).map((name) => [name, call(name)])),
      invalidateSnapshot: (workspaceDir, fence) => {
        const { assertSnapshotInvalidated, applySnapshotStore } = take();
        return fence === undefined ? assertSnapshotInvalidated(applySnapshotStore, workspaceDir) : assertSnapshotInvalidated(applySnapshotStore, workspaceDir, fence);
      },
      ...Object.fromEntries(FILES_CALLS.slice(7).map((name) => [name, call(name)])),
    },
    environment: {
      openEntry: (binding) => call('createEngineEntry')(binding),
      ...Object.fromEntries(ENVIRONMENT_CALLS.slice(0, 6).map((name) => [name, call(name)])),
      // The socket of this run, with the run's own token reader where an operation's tokens do not sign it (`getToken`): its sign-in
      // check, its reads before the write root and the root itself all ask that one reader.
      transport: (...args) => {
        const made = call('transport')(...args);
        return made && made.getToken ? made : { ...made, ...heldToOneAccount(call('signIn')()) };
      },
      probeWorkspaceBinding: ({ env, workspaceDir }) => {
        const { probeWorkspaceBindingError, makerSdk } = take();
        return probeWorkspaceBindingError(makerSdk(), { env, workspaceDir });
      },
      ...Object.fromEntries(ENVIRONMENT_CALLS.slice(6, 9).map((name) => [name, call(name)])),
      make: (made) => make(made),
      ...Object.fromEntries(ENVIRONMENT_CALLS.slice(9).map((name) => [name, call(name)])),
      buildModelApp, discoverOpDiffState,
    },
  };
}

/**
 * The destructive-approval record's file I/O: the build entry's own functions, over what it took as it loaded.
 * @param {object} taken `fs`, `path`, `sha256`, `assertSafeOutputDir`, `writeFileSafe` and `normalizeApprovalRecord` as the entry holds
 *   them; `approvals()` answers the record's rules module (engine/build/apply-approvals.js), loaded only for a call with a workspace
 */
function approvalFilesOver({ fs, path, sha256, assertSafeOutputDir, writeFileSafe, normalizeApprovalRecord, approvals }) {
  function destructiveApprovalPath(workspaceDir) {
    return workspaceDir ? path.join(workspaceDir, approvals().DESTRUCTIVE_APPROVAL_FILE) : null;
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

  return Object.freeze({ readApprovalRecord, approvalFingerprint, writeApprovalRecord, deleteApprovalRecord });
}

module.exports = { NODE_URL, nodePlanOver, applyHostOver, applyPortsOver, approvalFilesOver, heldToOneAccount, signInBesideLoading };
