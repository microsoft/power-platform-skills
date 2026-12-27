'use strict';
// The plan host: how the build command makes the SDKs of a dry run and of a `--preview-push` (engine/build/host-select.js picks it for
// an unnamed run without --apply). A plan sends reads only, so it needs no write root, no lease of the build lock and no gate. What it
// does need is what an apply's root gives every request: the engine's run transport (engine/transport/run-transport.js) over the
// command line's evidenced port (host/node-transport.js `evidencedEngineHttp`), with the token read the same way as an apply's
// (host/dataverse-auth.js getAuthToken), so a dry run and an apply share one socket, one kind of client and one token source. A plan the
// dispatcher runs in a batch signs with that operation's own tokens instead (`getToken`, host/engine-node-host.js defaultFiles).
//
// One ungated session of that transport is opened, and its client is the only HTTP client of the run: both SDK instances
// (host/build-root-bases.js, made as an apply's root makes them, over a throwaway workspace - a plan never opens or binds the app
// folder's), the folder probe that says whether an --apply would be refused, the command-state reads and, for a preview, the
// read-only view of it host/push-preview.js reads through. The session's send policy admits a bodyless GET and nothing else: a write
// reaching it is refused unsent with PLAN_READ_ONLY, whatever asked for it.
//
// The body runs through the invocation's engine entry (engine/build/entry-pair.js): the SDKs are sealed for a lease of this host's own,
// ready while the session is open, so a call after the run ended is refused rather than sent on a closed session. The lease's create
// port refuses: a plan creates nothing. Nothing is asked of the environment, the Azure CLI or the disk until the first read.

const { evidencedEngineHttp, processSocket, LOCAL_MAX_BYTES, planBuildOver } = require('./node-transport.js');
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
const auth = require('./dataverse-auth.js');
// The SDK and its store are made through the host's one factory (node/maker-ports.js), never constructed here.
const makerPorts = require('./node/maker-ports.js').nodeMakerPorts(() => require('./maker-sdk.js'));
const { probeWorkspaceBindingNote } = require('./workspace-binding.js');
const { usesCommandStates } = require('./command-state-contract.js');

// The host's rules - the read-only send policy, the unsigned tokens port, the refusing create port and the settle of a construction with
// no root - are the engine's (engine/build/plan-host-rules.js); this file keeps the socket, the clock, the token read and the SDKs.
const { PLAN_READ_ONLY, makeError, UNSIGNED, admitPlanSend, SETTLED_OK, outcomeAsItIs, REFUSING_CREATES } = require('../../engine/build/plan-host-rules.js');

// The host's one body (host/node-transport.js planBuildOver), over this module's own bindings.
const makePlanBuild = planBuildOver({
  takeSocket, processSocket, auth, evidencedEngineHttp, createNodeClock, createNodeEntropy, createNodeUrl, createNodeCancel, UNREACHABLE_DEADLINE_MS,
  LOCAL_MAX_BYTES, SOCKET_READING, createRunTransport, makeBuildBases, probeWorkspaceBindingNote, makerPorts, readOnlyHttpClient, usesCommandStates,
  withoutRootOwned, report: (e) => process.stderr.write(`\u26a0 ${e.step} failed: ${e.because}\n`),
  rules: { makeError, UNSIGNED, admitPlanSend, SETTLED_OK, outcomeAsItIs, REFUSING_CREATES },
});
const planBuildHost = Object.freeze({ make: makePlanBuild });

module.exports = { planBuildHost, PLAN_READ_ONLY };
