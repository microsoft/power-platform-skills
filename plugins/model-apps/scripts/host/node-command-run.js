'use strict';
// What a command line hands a registered operation it runs through the engine on this machine, the same for every such command
// (host/app-read-download.js for `app.read`, host/app-teardown-plan.js for `app.teardown.plan`): one place, so the commands sign,
// read the socket and attest the SDK alike, and a change to any of it is made once.
//
//   commandTokens  the command's token source (host/node/engine-node-tokens.js `reuseProcessToken`): ONE token memo for the command, its first
//                  token read as the older client read it (getAuthToken: the process memo and failure record, so a missing or slow Azure
//                  CLI is worded as before), kept until a 401, and every run held to the first principal a token names;
//   SOCKET_READING how the older route's client read the Node socket (node-transport.js NODE_SOCKET_READING): its failure words, so a
//                  reset or a timeout is sent again as before, its date reader (Date.parse: a Retry-After date is read on this local
//                  profile as the command line read it), and the words it said for a token it could not get;
//   vendoredSdk    the vendored maker SDK core as the engine's `sdk` port, attested by the SHA-256 of the core bundle's bytes;
//   hostPorts      this host's adapters (node/*.js), made fresh for each run;
//   localInvocation the invocation's frame on the local profile: the environment's origin, no deadline a clock reaches (the older
//                  client had none), the Node socket's byte limit and, for a run that reads page-ownership records, this machine's
//                  bounds on their listing (LOCAL_RECORD_LIMITS) and the records folder's own name, for its refusals' words.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { LOCAL_MAX_BYTES, NODE_SOCKET_READING } = require('./node-transport.js');
const { createNodeStorage } = require('./node/storage.js');
const { createNodeClock } = require('./node/clock.js');
const { createNodeEntropy } = require('./node/entropy.js');
const { createNodeCancel } = require('./node/cancel.js');
const { createNodeUrl } = require('./node/url.js');
const { UNREACHABLE_DEADLINE_MS } = require('./node/http.js');
const { createAzTokenSource, commandSignIn, signInAhead, tokenFailureText } = require('./node/engine-node-tokens.js');
const { dataverseOrigin } = require('./dataverse-auth.js');

const SDK_CORE = path.join(__dirname, '..', 'vendor', 'cds-maker-sdk.core.cjs');
// The Node socket's reading, with the words its client said for a token it could not get (a slow or missing Azure CLI).
const SOCKET_READING = Object.freeze({ ...NODE_SOCKET_READING, describeTokenFailure: tokenFailureText });

let sdkPort = null;
function vendoredSdk() {
  if (!sdkPort) {
    // The Node adapters first: they install the headless `window` the core needs when it loads.
    require('../vendor/cds-maker-sdk.node.cjs');
    const core = require('../vendor/cds-maker-sdk.core.cjs');
    const bytes = fs.readFileSync(SDK_CORE);
    sdkPort = Object.freeze({ core, attestation: Object.freeze({ sha256: crypto.createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.length }) });
  }
  return sdkPort;
}

const commandTokens = () => createAzTokenSource({ env: process.env, reuseProcessToken: true });

/**
 * A command's sign-in (commandSignIn) whose first token read is under way while the modules its run needs load: `load`'s, and the SDK. The
 * Azure CLI is started first and waited for last (host/node/engine-node-tokens.js signInAhead), so whatever the caller sends with the sign-in,
 * its first request included, still comes after the token. Only for a sign-in check that reads its token through it: another one may ask for
 * none, or for one of its own.
 * @param {string} env the environment URL
 * @param {() => void} load loads what the command's run needs, and throws nothing
 */
async function signInLoading(env, load) {
  const ahead = signInAhead(env);
  if (ahead === null) return commandSignIn({ env: process.env });
  ahead.begin();
  load();
  try { vendoredSdk(); } catch { /* the run loads it again, and says why it cannot */ }
  await ahead.settled();
  return commandSignIn({ env: process.env, exec: ahead.exec });
}

function hostPorts() {
  return {
    clock: createNodeClock(),
    entropy: createNodeEntropy(),
    cancel: createNodeCancel().signal,
    url: createNodeUrl(),
    storage: createNodeStorage({ profile: 'local' }).port,
  };
}

function localInvocation(env, ports, { app, reading, recordLimits, recordFolder }) {
  return {
    ports, target: dataverseOrigin(env), deadlineMs: UNREACHABLE_DEADLINE_MS, maxResponseBytes: LOCAL_MAX_BYTES, app, reading,
    ...(recordLimits ? { recordLimits } : {}), ...(recordFolder ? { recordFolder } : {}),
  };
}

// The page-ownership listing's bounds on this machine (the engine's are a hosted runtime's: contract/page-ownership-names.js
// RECORD_LIMITS). The older command line read every name in the workspace folder, so the counts here are far past any build's
// workspace, kept only so one listing cannot hold the machine; a record and the records together keep the hosted byte bounds, a
// record being a few hundred bytes. `recordStoreLimits` says them in the Node store's terms (node/records.js `limits`).
const LOCAL_RECORD_LIMITS = Object.freeze({ matches: 65536, scanned: 1048576, recordBytes: 32 * 1024 * 1024, listBytes: 64 * 1024 * 1024 });
const recordStoreLimits = (limits) => ({ listMax: limits.matches, maxScan: limits.scanned, maxRecordBytes: limits.recordBytes, maxListBytes: limits.listBytes });

module.exports = { SOCKET_READING, LOCAL_RECORD_LIMITS, recordStoreLimits, vendoredSdk, commandTokens, signInLoading, hostPorts, localInvocation };
