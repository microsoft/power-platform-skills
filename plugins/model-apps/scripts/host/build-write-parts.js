'use strict';
// The Node host's `writeRoot` part of the build root (build-root.js `createBuildHost`): the PARTS of one invocation's write root,
// never the root itself - build-root.js alone makes it (engine/gates/write-root.js createBuildWriteRoot), fixes its workflow mode
// and reserves its roles. Each call is one invocation and makes everything below afresh, so no port, record, barrier or kit is
// shared between two builds:
//
//   transport  the Node frame a teardown's apply sends through (host/teardown-apply.js openTeardownApply): the command line's
//              evidenced port (host/node-transport.js `evidencedEngineHttp`) over the socket the host was handed (taken once by
//              host/injected-socket.js; the process socket, Node's global agent, when none was), the Node clock, entropy, URL
//              reader and cancel signal, no deadline a clock reaches, the socket's byte limit and reading, the --env check and
//              the token failure kinds, the process's one workflow effect kit's store gates - and the input's shared throttle budget, so this root waits a throttled service out
//              inside the one budget the command's other clients draw from. The port signs nothing: the run signs each send.
//   evidence   the adapter's record of each physical attempt, made beside that very port (`covers` answers only for it).
//   sources    the Dataverse credential (host/dataverse-auth.js getAuthToken: the process memo, the 401 re-read and the note that
//              keeps a token out of output), and - only when the input reserves the compat connection - the Power Apps service
//              client's bound GET, which signs with its own credential (host/power-apps-service-client.js) and sends on the socket
//              above, never on the client's own request path (`compatRequest`). That credential is read as today's route reads it
//              (host/sdk-first.js: getPowerAppsTokenAsync), off the event loop and ended with the invocation (`powerAppsTokenOver`).
//   barrier    the invocation's ONE publication barrier (host/publication-barrier.js): every publish of the run is screened by it.
//   dispatch   the dispatch kit, the ambient observer's own reply rules (host/managed-feature-contract.js).
//   managedCreate the managed create set's content kit: the readers the ambient managed create transport judges content with.
//   powerAppsAvailability  only with the compat role: whether the invocation has a Power Apps credential, over the compat client's
//              own reader, answering 'available' or the token-unavailable code and never the token (`availabilityOver`). build-root.js
//              takes it off the parts before the write root is made and hands it to the connections inventory alone.
//
// Nothing is asked of the environment, the Azure CLI or the disk when the parts are made: a token is read at the first send, and
// no store is opened here (the build latches its one store later). Never handed: the teardown's root constructor, an effect store,
// a socket decorator, a test kit, or a credential on the transport.

const { evidencedEngineHttp, nodeTransport, processSocket, LOCAL_MAX_BYTES } = require('./node-transport.js');
const { heldToOneAccount } = require('./build-apply-ports.js');
const { takeSocket } = require('./injected-socket.js');
const { SOCKET_READING } = require('./node-command-run.js');
const { createNodeClock } = require('./node/clock.js');
const { createNodeEntropy } = require('./node/entropy.js');
const { createNodeCancel } = require('./node/cancel.js');
const { createNodeUrl } = require('./node/url.js');
const { UNREACHABLE_DEADLINE_MS } = require('./node/http.js');
// Called through the modules at each call, not destructured, so a test watching a token read sees each one and when it came.
const auth = require('./dataverse-auth.js');
const { createPowerAppsServiceClient, TOKEN_UNAVAILABLE } = require('./power-apps-service-client.js');
// Called through the module at each call, not destructured, for the same reason as `auth` above: a watched barrier factory sees each
// root's barrier, whichever test first loaded this file.
const publicationBarrier = require('./publication-barrier.js');
const { onProcessEnd } = require('./node/exit-cleanup.js');
const MFC = require('./managed-feature-contract.js');
const MCT = require('./managed-create-transport.js');
const MCB = require('./managed-create-batch.js');
const workflowEffectContext = require('./workflow-effect-context.js');

const { apiPath } = workflowEffectContext;

// The 'engine' credential shape needs a tokens port; this one answers no token, because the write root's run signs each send with
// the Dataverse source and never asks the port's (as host/teardown-apply.js).
const UNSIGNED = Object.freeze({ identity: () => null, read: () => ({ token: null }) });

// The dispatch kit (engine/gates/dispatch-facets.js checkDispatchKit): which reply is a dashboard create's acknowledgement and
// which a request's proof that it never started, judged by the ambient observer's own rules.
const DISPATCH = Object.freeze({
  createAnswered: (res, rootId) => MFC.createAnswered(res, rootId),
  notStartedAnswer: (req, res, receipt) => (receipt ? MFC.notStartedAnswer(req, res, receipt) : MFC.notStartedAnswer(req, res)),
});

// The managed create set's content kit (engine/gates/managed-create-set.js checkCreateKit): the functions the ambient managed
// create transport reads answers, change sets and hashes with, so both routes judge content alike.
const MANAGED_CREATE = Object.freeze({
  apiPath, sentProjection: MCT.sentProjection, answerOf: MCT.answerOf, batchConfig: MCB.batchConfig, parseCustomApiChangeset: MCB.parseCustomApiChangeset,
  constituentFault: MCB.constituentFault, readChangesetAnswer: MCB.readChangesetAnswer, MAX_BATCH_PARTS: MCB.MAX_BATCH_PARTS, ROLES: MCB.ROLES,
  notStartedAnswer: MFC.notStartedAnswer, dataverseErrorCode: MFC.dataverseErrorCode,
});

// The process's ONE workflow effect kit (host/workflow-effect-context.js), whose store gates the transport's gated sessions are
// screened with (engine/transport/run-transport.js `effectGates`), so the transport makes no second kit of its own. Its gate maker
// is looked up at each call on the module, as a test watching it sees each gate made. The library's kit reads a body and a path as
// the transport's own did for every body and address a build hands it: text, a Buffer, an absolute or relative URL
// (workflow-effect-kit-once.test.js).
const EFFECT_GATES = Object.freeze({ createRunWorkflowEffectGate: (options) => workflowEffectContext.createRunWorkflowEffectGate(options) });

// The process's sign-in, which a run's token reader is made over (host/build-apply-ports.js heldToOneAccount), for the run's reads before
// this root as for the root: `auth` is this module's own, so no caller's stand-in for the entry's module is asked instead.
const SIGN_IN = Object.freeze({ read: (origin, options) => auth.getAuthToken(origin, options), accounts: () => require('./node/engine-node-tokens.js').ACCOUNTS });

const reservesCompat = (input) => {
  const roles = input.roles;
  return roles !== null && typeof roles === 'object' && roles.connectivity === true;
};

/**
 * The `writeRoot` part over a host's socket.
 * @param {{ agents: { https: import('node:https').Agent }, lookup?: Function, cancel?: object }} [host] the socket a test injects in
 *   place of the network; the process socket (processSocket) when none is given, read at each invocation
 * @returns {(input: object) => Readonly<{ transport: object, evidence: object, sources: object, barrier: object, dispatch: object, managedCreate: object, powerAppsAvailability?: () => Promise<'available'|{code: string, message: string}> }>}
 */
function writeRootOver(host) {
  return function writeRoot(input) {
    // The socket first: a host with no socket of its own never reaches the --env check or a port.
    const { agents, lookup, cancel } = takeSocket(host === undefined ? processSocket() : host);
    const env = input.env;
    const target = auth.dataverseOrigin(String(env));
    if (!target) {
      throw new Error(`Invalid Dataverse org URL "${env}": expected the environment's https:// origin only (e.g. https://contoso.crm.dynamics.com).`);
    }
    const clock = createNodeClock();
    const { port, evidence } = evidencedEngineHttp(env, UNSIGNED, { agents, ...(lookup ? { lookup } : {}), clock });
    const transport = Object.freeze({
      http: port,
      clock,
      entropy: createNodeEntropy(),
      url: createNodeUrl(),
      cancel: cancel || createNodeCancel().signal,
      dataverseOrigin: (text) => auth.dataverseOrigin(text),
      target,
      makeError: (code, message) => Object.assign(new Error(message), { code }),
      deadlineMs: UNREACHABLE_DEADLINE_MS,
      maxResponseBytes: LOCAL_MAX_BYTES,
      reading: SOCKET_READING,
      tokenFailure: (origin) => auth.tokenFailureKind(origin),
      throttle: input.throttle,
      effectGates: EFFECT_GATES,
    });
    // An operation's own tokens (engine/build/host-select.js engineInput `tokens`), when the input holds some, sign both credentials
    // of the root in place of the process's sign-in: a host serving several callers builds as each caller. The command line's input
    // holds none, and both are read as they always were, the Dataverse one through the run's own reader (input `getToken`), which is held to
    // the account the run signed in as (host/build-apply-ports.js heldToOneAccount); a root made with no reader holds one of its own.
    const tokens = input.tokens;
    const dataverse = Object.freeze({ audience: 'dataverse', getToken: tokens ? require('./node/engine-node-tokens.js').legacyTokenGetter(tokens) : input.getToken || heldToOneAccount(SIGN_IN).getToken });
    const parts = { transport, evidence, sources: Object.freeze({ dataverse }), barrier: publicationBarrier.createPublicationBarrier(), dispatch: DISPATCH, managedCreate: MANAGED_CREATE };
    if (reservesCompat(input)) {
      // ONE credential reader per invocation, shared by the compat GET and the availability check, so the check never starts a
      // second `az` beside a GET's and is cancelled by the same port.
      const getToken = tokens ? powerAppsTokenFrom(tokens, transport.cancel) : powerAppsTokenOver(transport.cancel);
      const client = createPowerAppsServiceClient({ getToken, request: compatRequest({ agents, lookup, cancel: transport.cancel }) });
      parts.sources = Object.freeze({ dataverse, powerapps: Object.freeze({ audience: 'powerapps', get: bindGet(client) }) });
      parts.powerAppsAvailability = availabilityOver(getToken);
    }
    return Object.freeze(parts);
  };
}

// The compat client's request path (makeRequest's contract) over the invocation's socket: the same agents, lookup and cancel signal
// as the Dataverse port, so a compat GET is never sent on Node's global agent behind the root's back. The Node request client is
// the command line's own (nodeTransport, which leaves the signing to the caller): its allow-list is the URL's own origin, and a
// GET carries no body, so the wire is today's makeRequest's - method, URL, header lines in order and the idle timeout. One
// transport per origin per invocation; nothing is opened until the first GET. GET-only is the surface's: the client's `get` sends
// a GET and bindGet hands on nothing else.
function compatRequest({ agents, lookup, cancel }) {
  const byOrigin = new Map();
  return (options) => {
    const origin = new URL(options.url).origin;
    if (!byOrigin.has(origin)) byOrigin.set(origin, nodeTransport(origin, { agents, ...(lookup ? { lookup } : {}), cancel }));
    return byOrigin.get(origin).request(options);
  };
}

// The compat client's credential for one invocation: the Azure CLI's Power Apps token, read with getPowerAppsTokenAsync - the same
// argv, timeout (azTimeoutMs), memo, failure record and redaction note as the synchronous helper, without blocking the event loop.
// The synchronous read (execFileSync) froze the process while `az` ran, so an interrupt waited up to the CLI's 60 s timeout.
// Cancelling: the invocation's `cancel` port and the process ending (host/node/exit-cleanup.js, only while a read is outstanding) abort the
// read, which stops the CLI's whole process tree (host/process-runner.js, a tree call) and settles once it is gone. A read that was
// cancelled - before it began, while it ran, or after it answered - is refused as a CANCELLATION: not as a missing credential (which
// host/sdk-first.js would answer by starting pac), with no failure recorded and the memo left as it was. Overlapping GETs of one
// invocation share one outstanding read, so a cold inventory starts one `az`; a read that settled is not kept here (the helper's memo
// keeps a token), so a failure or an abort is never answered twice.
function powerAppsTokenOver(cancel) {
  let outstanding = null;
  return async function getToken() {
    if (cancel.isCancelled()) throw cancelledError();
    if (!outstanding) {
      outstanding = readCancellably(cancel);
      const settled = () => { outstanding = null; };
      outstanding.then(settled, settled);
    }
    const token = await outstanding;
    if (cancel.isCancelled()) throw cancelledError();
    return token;
  };
}

async function readCancellably(cancel) {
  const controller = new AbortController();
  // Subscribed before the read starts; a port that is already cancelled calls back at once (engine/ports/cancel.js).
  const unsubscribe = cancel.subscribe(() => controller.abort());
  let release = null;
  try {
    // The helper answers from its memo before it looks at the signal, so an aborted read is refused here, warm memo or not.
    if (controller.signal.aborted) throw cancelledError();
    release = onProcessEnd(() => controller.abort());
    const token = await auth.getPowerAppsTokenAsync({ signal: controller.signal });
    // An abort that came while the CLI was answering: what it answered is not used.
    if (controller.signal.aborted || cancel.isCancelled()) throw cancelledError();
    return token;
  } finally {
    if (release) release();
    unsubscribe();
  }
}

// The compat client's credential over an operation's own tokens: the source answers synchronously (a token or null), so there is no
// outstanding read to share or abort, only the same cancellation refusals as powerAppsTokenOver's, before and after the read.
function powerAppsTokenFrom(tokens, cancel) {
  return async function getToken() {
    if (cancel.isCancelled()) throw cancelledError();
    const token = tokens.get(auth.POWER_APPS_RESOURCE);
    if (cancel.isCancelled()) throw cancelledError();
    return token || null;
  };
}

function cancelledError() {
  const error = new Error('The build was cancelled while the Power Apps service credential was being read; nothing was sent.');
  error.name = 'CancelledError';
  error.code = 'CANCELLED';
  return error;
}

// Only the client's GET, bound to it: the compat role never reaches the client's refusing write methods, and no caller can call
// the GET on another receiver.
const bindGet = (client) => (url) => client.get(url);

// Whether this invocation has a Power Apps credential, asked once by the connections part (host/engine-build-parts.js) only after
// the SDK's organisation discovery failed with a final 5xx. Today's route reads the credential BEFORE that discovery
// (host/sdk-first.js preflight) and falls back to `pac connection list` when there is none; the engine route reads it lazily at its
// first compat GET, which a failed discovery never reaches, so without this check it would never learn the credential is missing.
// It reads through the invocation's own reader (the same outstanding `az`, memo and cancel port as the compat GET), takes no input,
// keeps no answer (an absence is read again, never remembered) and hands on no token: only 'available' or the client's own
// token-unavailable code with the helper's fixed sentence. A cancellation throws (`CANCELLED`), so it can never read as an absence.
function availabilityOver(getToken) {
  return Object.freeze(async function powerAppsAvailability() {
    const token = await getToken();
    if (token) return 'available';
    return Object.freeze({ code: TOKEN_UNAVAILABLE, message: auth.powerAppsTokenFailureMessage() });
  });
}

module.exports = { writeRootOver, compatRequest, SIGN_IN };
