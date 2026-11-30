'use strict';
// The Node host of a teardown's apply on the engine route (scripts/teardown-model-app.js `main`, which the command line runs, and
// `runOnEngine`, a test's): the teardown root (engine/gates/teardown-root.js) over this machine's evidenced Node socket, signed with
// the Azure CLI token the command line has always used, and bound to the publication barrier the host made for this run.
//
//   the socket   host/node-transport.js `evidencedEngineHttp`: the command line's own port (its allow-list, byte limits and
//                answer limits), with the adapter's record of each physical attempt the write root requires. The port given to
//                it signs nothing ('engine' credentials with no token of its own): the run signs each send itself;
//   the token    lib/dataverse-auth.js `getAuthToken`, as createAzHttpClient's default (lib/sdk-http-client.js): the process
//                memo, the 401 re-read (`{ fresh: true }`), the failure record whose kind words a slow or missing Azure CLI as
//                the command line did (host/node-command-run.js SOCKET_READING), and the note that keeps every token out of
//                what the process writes (lib/output-redaction.js);
//   the frame    the local profile's (host/node-command-run.js localInvocation): no deadline a clock reaches, the Node socket's
//                byte limit and its reading, so the client waits, re-sends and words its failures as the older one did;
//   the barrier  the persisted holds' barrier the managed fence opened (lib/managed-standalone-fence.js), or — when the app's
//                managed binding store could not be read — a barrier that withholds every table and dashboard
//                (lib/publication-barrier.js `createWithholdAllBarrier`): a teardown that cannot read its holds cannot show
//                that any table's saved layer is safe to put live. The older route sent such a publish with no gate at all.
//                The entry hands in exactly one of the two outcomes of that read, each an own property read once: a barrier
//                on the prototype, or both at once, is refused — an inherited barrier must never stand in for a failed read.
// No signal listener is added: an interrupt ends the process as it always did. `host` is the socket the entry hands in — the process
// socket on the command line (host/node-transport.js processSocket), a test's injected one otherwise — its own `agents`, and
// optionally `lookup` and the invocation's `cancel` signal, each read once.

const { evidencedEngineHttp, LOCAL_MAX_BYTES } = require('./node-transport.js');
const { takeSocket } = require('./injected-socket.js');
const { SOCKET_READING } = require('./node-command-run.js');
const { createNodeClock } = require('./node/clock.js');
const { createNodeEntropy } = require('./node/entropy.js');
const { createNodeCancel } = require('./node/cancel.js');
const { createNodeUrl } = require('./node/url.js');
const { UNREACHABLE_DEADLINE_MS } = require('./node/http.js');
const { createTeardownRoot } = require('../../engine/gates/teardown-root.js');
const { createWithholdAllBarrier } = require('../lib/publication-barrier.js');
const { dataverseOrigin, getAuthToken, tokenFailureKind } = require('../lib/dataverse-auth.js');

// The 'engine' credential shape needs a tokens port; this one answers no token, because the write root's run signs each send with
// the Dataverse source below (write-root.js `sources`) and never asks the port's.
const UNSIGNED = Object.freeze({ identity: () => null, read: () => ({ token: null }) });

const WITHHOLD_ALL_LABEL = 'the app\'s managed binding store could not be read';

/**
 * The barrier a teardown's apply sends behind on the engine route.
 * @param {{ publicationBarrier: object } | { managedFenceError: unknown }} managed what the entry read of the workspace's managed
 *   debt: the fence's barrier, or the failure that kept it from being read — one of them, as an own property
 */
function teardownBarrier(managed) {
  const own = (key) => managed !== null && typeof managed === 'object' && Object.hasOwn(managed, key);
  const read = own('publicationBarrier');
  const failed = own('managedFenceError');
  if (read === failed) throw new TypeError('teardown: the managed debt is read as exactly one of a barrier or the failure to read it');
  if (failed) return createWithholdAllBarrier(WITHHOLD_ALL_LABEL);
  const barrier = managed.publicationBarrier;
  if (barrier === null || typeof barrier !== 'object') throw new TypeError('teardown: the managed fence answered no barrier');
  return barrier;
}

/**
 * The read of the managed debt that decides, made under the app's build lease before the first publish the root could send
 * (teardown-model-app.js runTeardownApp). The entry's first read (runEntry) only gates the transport from its first request: a build
 * of this app could record a hold after it and let its lease go before the teardown took the lease. Once the lease is held no build
 * of this workspace can add debt, so the store is discovered again into the barrier the transport is already bound to — the second
 * read a standalone page write makes under its leases (lib/managed-standalone-fence.js). A store that cannot be read now widens
 * that barrier to withhold every table and dashboard (the transport cannot be handed another), and the failure is named on the
 * answer so the resets' publish is withheld with it (lib/sdk-teardown.js).
 * @param {object} opts the teardown's options: `publicationBarrier` or `managedFenceError` as the entry read them, `env`, `workspaceDir`
 * @param {Function} openFence the entry's own openStandaloneManagedFence
 * @returns {object} `opts`, or a copy of it carrying the failure of this read
 */
function rereadManagedFence(opts, spec, openFence) {
  const barrier = opts.publicationBarrier;
  if (!barrier || opts.managedFenceError || !opts.workspaceDir) return opts;
  try {
    openFence({ environment: opts.env, workspaceDir: opts.workspaceDir, spec, barrier });
    return opts;
  } catch (error) {
    barrier.withholdAll(WITHHOLD_ALL_LABEL);
    return { ...opts, managedFenceError: error };
  }
}

/**
 * @param {{ env: string, managed: object, host: { agents: { https: object }, lookup?: Function, cancel?: object } }} options
 * @returns {Readonly<{ own(fn: Function): Promise<object>, attempts(): ReadonlyArray<object> }>} the teardown root
 */
function openTeardownApply(options) {
  // The socket first: a host with no socket of its own never reaches the --env check, a token or a port.
  const { agents, lookup, cancel } = takeSocket(options.host);
  const { env, managed } = options;
  // The --env check the older route made first, as it made it (engine/transport/http-client.js, at the client's construction): the
  // same words at the same point, before any folder, socket or token.
  if (!dataverseOrigin(String(env))) {
    throw new Error(`Invalid Dataverse org URL "${env}": expected the environment's https:// origin only (e.g. https://contoso.crm.dynamics.com).`);
  }
  const barrier = teardownBarrier(managed);
  const socket = { agents, ...(lookup ? { lookup } : {}) };
  const clock = createNodeClock();
  const { port, evidence } = evidencedEngineHttp(env, UNSIGNED, { ...socket, clock });
  return createTeardownRoot({
    transport: {
      http: port,
      clock,
      entropy: createNodeEntropy(),
      url: createNodeUrl(),
      cancel: cancel || createNodeCancel().signal,
      dataverseOrigin: (text) => dataverseOrigin(text),
      target: env,
      makeError: (code, message) => Object.assign(new Error(message), { code }),
      deadlineMs: UNREACHABLE_DEADLINE_MS,
      maxResponseBytes: LOCAL_MAX_BYTES,
      reading: SOCKET_READING,
      tokenFailure: (origin) => tokenFailureKind(origin),
    },
    evidence,
    source: { audience: 'dataverse', getToken: (origin, options) => getAuthToken(origin, options) },
    barrier,
  });
}

module.exports = { openTeardownApply, teardownBarrier, rereadManagedFence };
