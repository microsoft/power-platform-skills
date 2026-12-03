'use strict';
// The plan host: how the build command makes the SDKs of a dry run and of a `--preview-push` (engine/build/host-select.js picks it for
// an unnamed run without --apply). A plan sends reads only, so it needs no write root, no lease of the build lock and no gate. What it
// does need is what an apply's root gives every request: the engine's run transport (engine/transport/run-transport.js) over the
// command line's evidenced port (host/node-transport.js `evidencedEngineHttp`), with the token read the same way as an apply's
// (lib/dataverse-auth.js getAuthToken), so a dry run and an apply share one socket, one kind of client and one token source. A plan the
// dispatcher runs in a batch signs with that operation's own tokens instead (`getToken`, host/engine-node-host.js defaultLegacy).
//
// One ungated session of that transport is opened, and its client is the only HTTP client of the run: both SDK instances
// (host/build-root-bases.js, made as an apply's root makes them, over a throwaway workspace — a plan never opens or binds the app
// folder's), the folder probe that says whether an --apply would be refused, the command-state reads and, for a preview, the
// read-only view of it lib/push-preview.js reads through. The session's send policy admits a bodyless GET and nothing else: a write
// reaching it is refused unsent with PLAN_READ_ONLY, whatever asked for it.
//
// The body runs through the invocation's engine entry (engine/build/entry-pair.js): the SDKs are sealed for a lease of this host's own,
// ready while the session is open, so a call after the run ended is refused rather than sent on a closed session. The lease's create
// port refuses: a plan creates nothing. Nothing is asked of the environment, the Azure CLI or the disk until the first read.

const { evidencedEngineHttp, processSocket, LOCAL_MAX_BYTES } = require('./node-transport.js');
const { takeSocket } = require('./injected-socket.js');
const { SOCKET_READING } = require('./node-command-run.js');
const { createNodeClock } = require('./node/clock.js');
const { createNodeEntropy } = require('./node/entropy.js');
const { createNodeCancel } = require('./node/cancel.js');
const { createNodeUrl } = require('./node/url.js');
const { UNREACHABLE_DEADLINE_MS } = require('./node/http.js');
const { makeBuildBases } = require('./build-root-bases.js');
const { withoutRootOwned } = require('./engine-build-deps.js');
const { createRunTransport } = require('../../engine/transport/run-transport.js');
const { readOnlyHttpClient } = require('../../engine/support/readonly-operations.js');
// Called through the module at each call, not destructured, so a test watching a token read sees each one (as build-write-parts.js).
const auth = require('../lib/dataverse-auth.js');
// The SDK and its store are made through the host's one factory (node/maker-ports.js), never constructed here.
const makerPorts = require('./node/maker-ports.js').nodeMakerPorts(() => require('../lib/maker-sdk.js'));
const { probeWorkspaceBindingNote } = require('../lib/workspace-binding.js');
const { usesCommandStates } = require('../lib/command-state-contract.js');

// The host's rules — the read-only send policy, the unsigned tokens port, the refusing create port and the settle of a construction with
// no root — are the engine's (engine/build/plan-host-rules.js); this file keeps the socket, the clock, the token read and the SDKs.
const { PLAN_READ_ONLY, makeError, UNSIGNED, admitPlanSend, SETTLED_OK, outcomeAsItIs, REFUSING_CREATES } = require('../../engine/build/plan-host-rules.js');

/**
 * One plan or preview's construction.
 * @param {{ env: string, spec: object, workspaceDir: string, throttle: object, previewPush: boolean, authoringLanguageCode?: number,
 *   seal: Function, run: Function, getToken?: Function }} input `seal` and `run`: the invocation's engine entry pair (engine/build/entry-pair.js);
 *   `getToken(origin, { fresh })`: the dispatcher's per-operation token source (engine-node-host.js), in place of the process memo
 */
async function makePlanBuild(input) {
  const { env, spec, workspaceDir, throttle, previewPush, authoringLanguageCode, seal, run, getToken } = input;
  const { agents, lookup, cancel } = takeSocket(processSocket());
  const target = auth.dataverseOrigin(String(env));
  if (!target) {
    throw new Error(`Invalid Dataverse org URL "${env}": expected the environment's https:// origin only (e.g. https://contoso.crm.dynamics.com).`);
  }
  const clock = createNodeClock();
  const { port } = evidencedEngineHttp(env, UNSIGNED, { agents, ...(lookup ? { lookup } : {}), clock });
  const transport = createRunTransport({
    http: port,
    clock,
    entropy: createNodeEntropy(),
    url: createNodeUrl(),
    cancel: cancel || createNodeCancel().signal,
    dataverseOrigin: (text) => auth.dataverseOrigin(text),
    target,
    makeError,
    deadlineMs: UNREACHABLE_DEADLINE_MS,
    maxResponseBytes: LOCAL_MAX_BYTES,
    reading: SOCKET_READING,
    tokenFailure: (origin) => auth.tokenFailureKind(origin),
    throttle,
    // The standalone command signs with the process memo, one command one account. A batch hands each operation its own tokens
    // (`getToken`), because the memo is keyed by resource alone: a sign-in change between two plans would not reach the second.
    getToken: typeof getToken === 'function' ? (origin, options) => getToken(origin, options) : (origin, options) => auth.getAuthToken(origin, options),
  });
  // A clean-up step of the session that failed (a cancel listener that threw) is told on stderr; stdout carries the JSON result.
  const session = transport.openSession({ admitSend: admitPlanSend, report: (e) => process.stderr.write(`⚠ ${e.step} failed: ${e.because}\n`) });
  const client = session.client;
  let open = true;
  const close = () => { if (!open) return; open = false; session.close(); };
  let bases;
  try {
    bases = await makeBuildBases({ env, spec, workspaceDir, authoringLanguageCode, persistent: false }, client);
  } catch (err) {
    close();
    throw err;
  }
  let folderNote = null;
  try {
    // The preview did not open the app folder's workspace, so it cannot be refused by it — but an --apply would be, and the operator is
    // better told now. The probe reads the folder read-only and answers null on any failure.
    folderNote = await probeWorkspaceBindingNote(makerPorts.sdk, makerPorts.workspaceStorage(workspaceDir), { env, workspaceDir, httpClient: client });
  } catch (err) {
    bases.release();
    close();
    throw err;
  }
  const { sdk, provisionSdk } = bases;
  const sealed = seal(Object.freeze({}), {
    state: () => (open ? 'ready' : 'ended'), sdk, provisionSdk, creates: REFUSING_CREATES, bound: Object.freeze({}),
  });
  const cleanup = () => {
    try { bases.release(); } finally { close(); }
  };
  const previewHttpClient = previewPush ? readOnlyHttpClient(client).client : undefined;
  const commandStateClient = usesCommandStates(spec) ? client : undefined;
  const made = Object.freeze({ sdk, provisionSdk, cleanup, folderNote, previewHttpClient, commandStateClient });
  return Object.freeze({
    route: 'plan', folderNote, previewHttpClient, connections: undefined, publicationBarrier: undefined, made,
    runBuild: (s, o) => run(s, withoutRootOwned(o), sealed),
    latchBindingGroups: () => {}, settle: async () => SETTLED_OK, settleOuter: outcomeAsItIs,
  });
}

const planBuildHost = Object.freeze({ make: makePlanBuild });

module.exports = { planBuildHost, PLAN_READ_ONLY };
