'use strict';
// The socket the command line's Dataverse requests go out on: the Node http adapter (node/http.js) under the plugin's HTTP
// policy, in the answer shape that policy reads (engine/transport/legacy-request.js). An entry script hands it to the policy in
// one line -
//   const client = createAzHttpClient(env, nodeTransport(env));            // host/sdk-http-client.js
//   await dataverseRequest(env, 'GET', 'WhoAmI', null, { ...nodeTransport(env) });
// - so scripts/lib never reaches the Node adapters itself (docs/architecture/guardrails.md, "Who may use the Node host adapters").
//
// What it holds, per call of nodeTransport:
//   - one adapter in the 'engine' credential shape, allow-listing exactly the environment's origin for the 'dataverse' audience.
//     The policy signs (it puts the Azure CLI token in the Authorization header itself), so the adapter's tokens port is a
//     placeholder no code reads;
//   - Node's own defaults for everything the adapter does not choose: the global agents (keep-alive, the proxy routing the
//     runtime's NODE_USE_ENV_PROXY sets up, the CA store with NODE_EXTRA_CA_CERTS), shared with every other request the process
//     makes, so a run that also sends through the older helper (host/dataverse-auth.js makeRequest) shares its connections;
//   - the adapter as Node's request client (node/http.js `asNodeRequestClient`), so what makeRequest's use of that client decided
//     is decided the same: a body in one write (an upload that outlasts the idle limit times out; an early final answer leaves
//     Node to finish the body and pool the connection), the idle limit handed to Node as given;
//   - a request that client never settled - a protocol switch, an end Node reports by 'close' alone - left waiting, as it was:
//     the port settles it and gives back its bytes and its cancel subscription, and only then is the caller's promise kept
//     pending, here, on the outcome the adapter marked (node/http.js leftUnsettledByNode). So the next request on this transport
//     is not refused for what the first one held;
//   - limits set so no answer the older socket read is refused: the largest Buffer Node can make, for both the reply limit and
//     the adapter's byte budget; any three-digit status and any number of header lines (LOCAL_ANSWER_LIMITS below); and ONE
//     deadline for every request sent through it, one no clock reaches (node/http.js UNREACHABLE_DEADLINE_MS), which arms no
//     timer: makeRequest had no deadline, so a run that lasts weeks, or a wall clock moved forward, ends nothing, and a request
//     left waiting (a protocol switch) holds nothing of the process alive. A request is bounded, as it always was, by its idle
//     limit;
//   - a reply's headers read as Node's request client read them by default: its first 1000 lines (node/http.js
//     answerHeaderView), so a header past them - a late ETag or Retry-After - is not seen, and a retry that read the headers
//     decides as it did, and merged into the object that client made of them (node/http-headers.js nodeMergedHeaders: a
//     `__proto__` line is dropped, as Node drops it). The port's outcome still carries every line;
//   - a reply's singleton headers read as Node merged them (legacy-request.js `singletons`), where a hosting host reads a
//     conflicting pair as an answer it cannot read;
//   - the words Node gave a failure (node/http-failures.js failureWords), handed to the answer the way makeRequest worded it, so what a
//     script prints is unchanged; they are never inside a port outcome.
// On the wire it differs from makeRequest only in a body's framing: a body always goes out with a Content-Length, written after
// the caller's headers (engine/transport/legacy-request.js lists the two cases; scripts/tests/transport-wire-parity.test.js
// holds them, and the answers, failures, retries and process endings that are the same).
//
// `request` rejects, as makeRequest did, for a URL Node cannot parse or a header Node would not write - the same checks Node's
// request client makes synchronously (https://nodejs.org/api/http.html#httpvalidateheadernamename-label) - before anything is
// sent. `overrides` is for tests: `agents` (a test certificate, a pinned pool), `clock`, `lookup`, a smaller byte budget
// (`maxInFlightBytes`) and a `cancel` signal to watch.
const http = require('node:http');
const https = require('node:https');
const { constants: bufferConstants } = require('node:buffer');
const { createNodeHttp, createEvidencedNodeHttp, failureWords, leftUnsettledByNode, answerHeaderView, nodeMergedHeaders, UNREACHABLE_DEADLINE_MS } = require('./node/http.js');
const { createNodeClock } = require('./node/clock.js');
const { createNodeUrl } = require('./node/url.js');
const { createLegacyRequest } = require('../../engine/transport/legacy-request.js');
const { answerLimits, requestLimits } = require('../../engine/ports/http.js');
const { dataverseOrigin } = require('./dataverse-origin.js');

// The largest Buffer this runtime makes: what makeRequest could have assembled at the most, so no reply it read is refused.
const LOCAL_MAX_BYTES = bufferConstants.MAX_LENGTH;
// What Node's own parser lets through, which the older socket read as an answer: any three-digit status (000 to 999), and any
// number of header lines - the adapter, as Node's request client, lets its parser read every line, and the answer is read by the
// first 1000 of them as that client read it (answerHeaderView). Wider than a hosting host's (engine/ports/http.js
// HOSTED_ANSWER_LIMITS), so a reply the command line read before is not refused now, nor retried differently.
const LOCAL_ANSWER_LIMITS = answerLimits({ maxHeaders: Number.MAX_SAFE_INTEGER, maxHeaderValues: Number.MAX_SAFE_INTEGER, minStatus: 0, maxStatus: 999 });
// What makeRequest sent, which had no limits of its own (Node's request client writes any number of header lines, and a URL of
// any length): so a request the older socket sent - a query built from many names, an apiPath given to dataverse-request.js - is
// not refused now. Wider than a hosting host's (engine/ports/http.js HOSTED_REQUEST_LIMITS).
const LOCAL_REQUEST_LIMITS = requestLimits({ maxHeaders: Number.MAX_SAFE_INTEGER, maxHeaderValues: Number.MAX_SAFE_INTEGER, maxUrlLength: Number.MAX_SAFE_INTEGER });
// The 'engine' shape requires a tokens port; the policy above reads its token from the Azure CLI and signs, so nothing reads this.
const POLICY_SIGNS = Object.freeze({ identity: () => null, read: () => ({ token: null }) });

const asBuffer = (bytes) => (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));

// How the command line's older socket was read, beyond the port: the answer as makeRequest shaped it (legacy-request.js options)
// and the client over it as createAzHttpClient made it (host/sdk-http-client.js: Date.parse for a Retry-After, Buffers).
// nodeTransport reads its answers with it, and the download's engine run (host/app-read-download.js) hands it to
// the run's transport as its `reading` (engine/transport/legacy-request.js takeReading), so the run reads, waits and resends as the
// older route did: a reset or a timeout sent again because the socket's words diagnose it (answer-evidence.js mayResend), a
// date read as Date.parse reads it. That client had no throttle budget either; the download's session is made without one by its
// gated settings (engine/transport/read-policy.js SESSION_SETTINGS, app.read on the local profile), not by this reading. scripts/tests/run-transport-node-parity.test.js holds
// the two alike, case for case.
const NODE_SOCKET_ANSWER = Object.freeze({
  answerLimits: LOCAL_ANSWER_LIMITS,
  // A reply repeating a singleton header (ETag, OData-EntityId, Retry-After, Content-Type) with values that differ is read as
  // Node merged it - the first, or OData-EntityIds joined - as the command line always read it, not as unreadable.
  singletons: 'as-node-merged',
  // Read by the first 1000 header lines, as Node's request client read a reply by default, and merged by Node's own code.
  answerHeaderView,
  mergeAnswerHeaders: nodeMergedHeaders,
  describeFailure: failureWords,
  decodeText: (bytes) => asBuffer(bytes).toString('utf8'),
  encodeText: (text) => Buffer.from(text, 'utf8'),
  toHostBytes: asBuffer,
});
const NODE_SOCKET_READING = Object.freeze({ ...NODE_SOCKET_ANSWER, parseDate: Date.parse });
// The reading of a run that signs its own sends: the socket's, with the words the caller's token source gives a token it could not get
// (host/node/engine-node-tokens.js tokenFailureText).
const socketReadingOver = (tokenFailureText) => Object.freeze({ ...NODE_SOCKET_READING, describeTokenFailure: tokenFailureText });

// The command line's http port for one environment, the one both nodeTransport (under the policy, which signs) and the engine's
// download (nodeEngineHttp, whose run signs with `tokens`) send through: the same allow-list, limits and Node request client, so
// a request the older socket sent goes out, and an answer it read is read, the same on either.
function commandLinePort(envUrl, tokens, overrides, evidence) {
  // The origin every request URL is built on (host/dataverse-origin.js reads the environment URL with the white space around it
  // trimmed, NBSP and U+FEFF included), and the URL as given for one that is not a Dataverse host (a loopback test server).
  const facts = createNodeUrl().parse(String(envUrl));
  const origins = [...new Set([dataverseOrigin(String(envUrl)), facts && facts.origin].filter(Boolean))];
  const clock = overrides.clock || createNodeClock();
  // A write root's adapter is made by its own constructor (createEvidencedNodeHttp); the plain ports' options are the ones they
  // always were, and are read as they always were.
  const make = evidence ? (options) => createEvidencedNodeHttp(options, evidence) : createNodeHttp;
  const native = make({
    credentials: 'engine',
    tokens,
    allow: { dataverse: origins },
    maxInFlightBytes: overrides.maxInFlightBytes || LOCAL_MAX_BYTES,
    answerLimits: LOCAL_ANSWER_LIMITS,
    requestLimits: LOCAL_REQUEST_LIMITS,
    asNodeRequestClient: true,
    clock,
    ...(overrides.agents ? { agents: overrides.agents } : {}),
    ...(overrides.lookup ? { lookup: overrides.lookup } : {}),
  });
  // A write root's port is the adapter's own: every outcome settles - one Node's request client never settled (a 101 that
  // switched protocols) is a no-answer the gate run refuses as unknown, with the attempt's evidence - so the root's end drains
  // it. Only the command line keeps the wait below, which its callers have always had.
  if (evidence) return native;
  // The adapter as the policy's port, but for a settled outcome Node's request client never settled: that one is never handed
  // on, so the request waits as it did with makeRequest. A promise nothing will settle holds no handle; the process still ends.
  const nativeSend = native.send;
  return Object.freeze({
    ...native,
    send: (call) => nativeSend(call).then((outcome) => (leftUnsettledByNode(outcome) ? new Promise(() => {}) : outcome)),
  });
}

/**
 * The http port the download's engine run (host/app-read-download.js) sends through: the command line's own (commandLinePort),
 * signed by the run with `tokens` (host/node/engine-node-tokens.js) rather than by the policy.
 * @param {string} envUrl
 * @param {object} tokens the engine's tokens port
 * @param {{ agents?: object, clock?: object, lookup?: Function, maxInFlightBytes?: number }} [overrides] tests only
 */
function nodeEngineHttp(envUrl, tokens, overrides = {}) {
  return commandLinePort(envUrl, tokens, overrides);
}

/**
 * The command line's port for a write root (engine/gates/write-root.js), with the adapter's record of each physical attempt
 * beside it: `accepted` once the port's send returned without throwing, and `delivery`, said only as far as the adapter knows it:
 *   'flushed'  Node emitted the request's 'finish' - its last byte was handed to the local OS. Not delivery to the peer, nor the
 *              service's acknowledgement: a reset can still follow, and a 503 can follow it.
 *   'unsent'   the attempt settled not-sent and nothing of it was ever handed to Node (the hand-over in node/http.js never ran):
 *              no byte of it can have left. The only negative that is proof.
 *   'unknown'  anything else - still in flight, or handed over without 'finish' (a reset part-way through the body delivers some
 *              of it). Never read as "no bytes": the peer may hold part or all of the request.
 * `request` is the method and path Node was handed for the attempt (null for one never handed over), read off Node's request so
 * the call is read exactly as the plain port reads it. It names no logical send: two attempts with the same request are not
 * thereby the same send. `offer` does, and only as far as the one reader registered with `offers(take)` says: the adapter
 * records, at each send's entry, what that reader answers for the call - null while none is registered, and never one made up
 * here. Registration is one call, kept once and answered with the reader itself; a second is refused (it throws) and never
 * replaces the first. It belongs to the host that hands this evidence to exactly one write root, whose reader
 * (engine/gates/write-root.js `framed`) answers the same opaque token, compared by reference, for every attempt of one call (a
 * retry, a 401 re-send), another for an identical sibling call, and null for any send not entered through that root's port. So
 * a consumer may trust `offer` only on evidence it gave to a write root itself: on evidence whose binder anyone else could reach
 * first, `offer` is whatever that reader said. None of it is read off an answer, nor is it the gate's books. The plain ports
 * above are made without it, so their callers see no new argument, lookup or promise turn.
 * @returns {{ port: object, evidence: { covers(http: object): boolean, attempts(): ReadonlyArray<object>, offers(take: (call: object) => object | null): Function } }}
 */
function evidencedEngineHttp(envUrl, tokens, overrides = {}) {
  const records = [];
  let current = null;
  let take = null;
  const native = commandLinePort(envUrl, tokens, overrides, () => {
    const record = current;
    return (req) => {
      record.handedOver = true;
      record.request = `${req.method} ${req.path}`;
      // 'finish': Node handed the request's last byte to the OS. https://nodejs.org/api/http.html#event-finish
      // Listened on this request, never its socket: a kept-alive socket's next request does not inherit it.
      req.once('finish', () => { record.flushed = true; });
    };
  });
  const port = Object.freeze({
    ...native,
    send(call) {
      // Taken first, before anything of the adapter runs: the root's frame is for this exact call only while its send is entered.
      const offer = take === null ? null : take(call);
      const record = { offer, request: null, accepted: false, handedOver: false, flushed: false, notSent: false };
      records.push(record);
      current = record;
      const sent = native.send(call);
      current = null;
      record.accepted = true;
      // Beside the outcome, never on its path: the promise handed back is the adapter's own.
      sent.then((outcome) => { record.notSent = outcome !== null && typeof outcome === 'object' && outcome.kind === 'not-sent'; }, () => {});
      return sent;
    },
  });
  const delivery = (r) => (r.flushed ? 'flushed' : (r.notSent && !r.handedOver ? 'unsent' : 'unknown'));
  const evidence = Object.freeze({
    covers: (http) => http === port,
    attempts: () => Object.freeze(records.map((r, i) => Object.freeze({ attempt: i + 1, offer: r.offer, request: r.request, accepted: r.accepted, delivery: delivery(r) }))),
    offers: (fn) => {
      if (typeof fn !== 'function' || take !== null) throw new TypeError('evidencedEngineHttp: the reader of each attempt\'s logical send is registered once');
      take = fn;
      return fn;
    },
  });
  return { port, evidence };
}

/**
 * The Node socket for one Dataverse environment, as `{ request }` for createAzHttpClient and dataverseRequest.
 * @param {string} envUrl the environment URL; an unreadable one allow-lists nothing (the caller refuses it with its own words)
 * @param {{ agents?: object, clock?: object, lookup?: Function, maxInFlightBytes?: number, cancel?: object }} [overrides] tests only
 * @returns {{ request: (opts: object) => Promise<object> }}
 */
function nodeTransport(envUrl, overrides = {}) {
  const port = commandLinePort(envUrl, POLICY_SIGNS, overrides);
  const send = createLegacyRequest({
    http: port,
    ...(overrides.cancel ? { cancel: overrides.cancel } : {}),
    // One deadline for everything sent through this transport (the invocation's), not one renewed per send: one no clock reaches.
    deadlineMs: UNREACHABLE_DEADLINE_MS,
    maxResponseBytes: LOCAL_MAX_BYTES,
    ...NODE_SOCKET_ANSWER,
  });
  function request(opts) {
    return new Promise((resolve) => {
      // What Node's request client throws before it sends anything, thrown here the same way, so the promise rejects with it.
      const options = opts || {};
      new URL(options.url); // eslint-disable-line no-new
      const headers = options.headers || {};
      for (const name of Object.keys(headers)) {
        http.validateHeaderName(name);
        for (const value of Array.isArray(headers[name]) ? headers[name] : [headers[name]]) http.validateHeaderValue(name, value);
      }
      resolve(send(options));
    });
  }
  return { request };
}

/**
 * The process socket: what the command line hands the teardown's engine route (host/teardown-apply.js, through
 * host/injected-socket.js takeSocket) for a real run - Node's global https agent itself, by identity.
 *
 * The older route passed no agent, so Node sent each request on `https.globalAgent`, read at that request. The engine route takes
 * the agent it is handed once, as an own property, and a host that hands none is refused, so nothing falls through to Node's
 * default implicitly. Handing it the global agent object keeps what the older route had: the keep-alive pool shared with every
 * other request of the process (the older helper's included), the CA store (NODE_EXTRA_CA_CERTS) and the proxy routing. The
 * proxy configuration Node reads at start-up applies by default to the global agents: with NODE_USE_ENV_PROXY (Node 22.21 and
 * 24.5 onwards) Node builds the global agent with `proxyEnv: process.env`, while an agent made with `new https.Agent()` sends
 * direct unless it opts in with a `proxyEnv` option of its own (https://nodejs.org/api/http.html#built-in-proxy-support). So the
 * engine route is handed this object, never a fresh agent.
 *
 * Read once, at the call: a global agent replaced later in the run (http.setGlobalProxyFromEnv, a module assigning
 * `https.globalAgent`) would be followed by the older route and not by this one. Nothing in the plugin replaces it.
 * @returns {Readonly<{ agents: Readonly<{ https: import('node:https').Agent }> }>}
 */
function processSocket() {
  return Object.freeze({ agents: Object.freeze({ https: https.globalAgent }) });
}

// The plan host's one body (host/build-plan-host.js says what the plan host is), made over what a composition holds: that module's for every
// plan but the command line's offline one, whose own (host/build-plan-ports.js) loads none of the build root's parts. This module requires
// nothing for it, and `processSocket` and `evidencedEngineHttp` are handed in too, as the composition took them when it loaded.
function planBuildOver({
  takeSocket, processSocket, auth, evidencedEngineHttp, createNodeClock, createNodeEntropy, createNodeUrl, createNodeCancel, UNREACHABLE_DEADLINE_MS,
  LOCAL_MAX_BYTES, SOCKET_READING, createRunTransport, makeBuildBases, probeWorkspaceBindingNote, makerPorts, readOnlyHttpClient, usesCommandStates,
  withoutRootOwned, report, rules: { makeError, UNSIGNED, admitPlanSend, SETTLED_OK, outcomeAsItIs, REFUSING_CREATES },
}) {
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
    const session = transport.openSession({ admitSend: admitPlanSend, report });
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
      // The preview did not open the app folder's workspace, so it cannot be refused by it - but an --apply would be, and the operator is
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
    // Whether the app folder's workspace holds the create of app `id` as not confirmed: its copy, with no header beside it (engine/transport/sensitive-configuration.js
    // holdAppRecords). The dry run's own workspace is a throwaway, so it asks here, read-only; a folder that cannot be read answers no.
    const createNotConfirmed = async (id) => {
      try {
        const [folder, name] = [makerPorts.workspaceStorage(workspaceDir), String(id).toLowerCase()];
        return await folder.exists(['apps', `${name}.json`]) && !await folder.exists(['.metadata', 'apps', `${name}.meta.json`]);
      } catch { return false; }
    };
    const made = Object.freeze({ sdk, provisionSdk, cleanup, folderNote, previewHttpClient, commandStateClient });
    return Object.freeze({
      route: 'plan', folderNote, previewHttpClient, connections: undefined, publicationBarrier: undefined, made, createNotConfirmed,
      runBuild: (s, o) => run(s, withoutRootOwned(o), sealed),
      latchBindingGroups: () => {}, settle: async () => SETTLED_OK, settleOuter: outcomeAsItIs,
    });
  }

  return makePlanBuild;
}

module.exports = {
  nodeTransport, nodeEngineHttp, evidencedEngineHttp, processSocket, LOCAL_MAX_BYTES, LOCAL_ANSWER_LIMITS, NODE_SOCKET_READING, socketReadingOver, planBuildOver,
};
