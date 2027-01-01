'use strict';

// The entry's own parts of the build root (scripts/host/build-root.js `createBuildHost`): what the command hands the root that the
// root must not build itself, because each is this host's I/O. Nothing on today's route requires this module; the engine route
// imports it from here, in one place, when it is switched on. `engineBuildParts` lists every part this module makes, so a part
// added later is one more entry there.

const { sdkFirst, connectivity, connectivityRouteRefusal } = require('./sdk-first.js');
const { TOKEN_UNAVAILABLE } = require('./power-apps-service-client.js');
const { connectionRowFromSdk, listConnectionsWithPac } = require('../list-connections.js');
const { fallbackUnlessCancelled } = require('../../engine/gates/build-ports.js');
// Called through the module at each call, not destructured: a reference taken at load would keep whatever `makeGenpageSdk` was when
// this file was first required, so a test that replaces it on the module (tests/build-command-order.test.js) would see its calls only
// if it happened to load this file, and every later test would keep the first test's replacement.
const genpage = require('./genpage-sdk.js');
const { postPlannedVariableValue, DELETE_CODE, NOT_FOUND_CODE, readDefaultConfigurationRow: defaultRowRead } = require('./configuration-create-bindings.js');
const { readLocalCreateState: localCreateState } = require('../../engine/managed/creates-local.js');
const { intentSha256 } = require('../../engine/contract/declared-reconcile.js');
const { EDIT_CODES } = require('../../engine/gates/edit-writer.js');
// Called through the modules at each call, not destructured, so a test watching either export sees each call and what it was handed.
const managedCreateContext = require('./managed-create-context.js');
const configurationProtected = require('./configuration-protected.js');
const { classifierFor, acceptValueResult } = require('./configuration-value-entrance.js');
// Called through the module at each call, not destructured, so a test watching the throwaway opener sees each one.
const throwaway = require('./throwaway-sdk.js');
// The reclaim workspace's factories, called through their modules at each call for the same reason; its SDK is made through the
// host's one factory (node/maker-ports.js), which reads host/maker-sdk.js at each call too, through the loader handed in here. `maker` is that module object, also kept for its error class.
const maker = require('./maker-sdk.js');
const makerPorts = require('./node/maker-ports.js').nodeMakerPorts(() => maker);
const memoryStorage = require('../../engine/support/memory-storage.js');
const lifetime = require('../../engine/transport/sdk-lifetime.js');
const { reclaimWorkspaceOver } = require('../../engine/features/process-flows/workflow-reclaim-workspace.js');
const { captureCreateBody } = require('./create-request-body.js');
const { runManagedFeature } = require('./managed-feature-contract.js');
const { createPassthroughCreates } = require('./creates-passthrough.js');
const { writeRootOver } = require('./build-write-parts.js');
const { makeApplyBases } = require('./build-root-bases.js');
const { makers } = require('../../engine/build/lease-makers.js');
const { familiesOf } = require('../../engine/support/sdk-families.js'); // the SDK's members where the SDK places them

/**
 * The `connections` part: the environment's connections as rows, read as list-connections.js `readConnections` reads them - the
 * SDK first, pac when the SDK refuses its route - but through the lease's task. The throwaway SDK's Dataverse client is the task's
 * client and its Power Apps client is the task's GET-only one, so every request goes through the root.
 *
 * Only the cloud check runs before the SDK is made. Today's token check reads the Azure CLI's tokens itself, and on this route a
 * credential is the root's: a missing Power Apps token is the compat connection's own refusal, which the SDK wraps and
 * `connectivity.refusal` sends to pac as today.
 *
 * That refusal needs the SDK to reach its first Power Apps GET, which comes after it found the organisation. When that discovery
 * fails for good (the SDK's own final 5xx for the bound org's `RetrieveCurrentOrganization` lookup), today's route would already
 * have learnt from its preflight whether a credential exists. So then, and only then, the part asks the root's `availability`
 * check once: no credential is today's token refusal with today's words, read by pac after the SDK is disposed; a credential
 * leaves the SDK's failure exactly as it was; a cancelled check is thrown and a failed one leaves the SDK's failure, neither of
 * which is a refusal, so pac never starts.
 * The shared classifier is not widened: a 5xx is still no refusal on any other read.
 *
 * pac runs only as a second registered task, so the lease's end waits for it; once the lease is cancelled it is never started.
 *
 * @param {string} env - the build's validated Dataverse origin
 * @param {{pacRead?: (env: string, refusal: object|null) => Promise<object[]>}} [deps] - test seam for the pac read
 * @returns {(t: {client: object, getOnly: object, cancelled: () => boolean}, task: Function,
 *   availability?: () => Promise<'available'|{code: string, message: string}>) => Promise<object[]>}
 */
function connectionsPart(env, { pacRead = listConnectionsWithPac } = {}) {
  const lookups = discoveryLookups(env);
  return async (t, task, availability) => {
    // The one failure the check turned into a refusal, keyed by the very error the SDK threw: sdkFirst hands its catch that object.
    const proven = new WeakMap();
    return (await sdkFirst(env, {
      ...connectivity,
      refusal: (error) => proven.get(error) || connectivity.refusal(error),
      preflight: async (origin) => connectivityRouteRefusal(origin),
      sdkOptions: { ...connectivity.sdkOptions, powerAppsServiceClient: t.getOnly },
      httpClient: () => t.client,
      fromSdk: async (sdk) => {
        let rows;
        try {
          rows = await familiesOf(sdk).connectivity.listConnections();
        } catch (error) {
          if (typeof availability === 'function' && discoveryFailedForGood(error, lookups)) {
            // Awaited here, before sdkFirst's catch disposes the SDK. A cancel is thrown as it is, which is no refusal; any other
            // failure of the check proves nothing about the credential, so the SDK's own failure stands, as with no check.
            let answer;
            try {
              answer = await availability();
            } catch (failure) {
              if (failure && failure.code === 'CANCELLED') throw failure;
              throw error;
            }
            if (answer && typeof answer === 'object' && answer.code === TOKEN_UNAVAILABLE && typeof answer.message === 'string') {
              proven.set(error, { code: TOKEN_UNAVAILABLE, message: answer.message });
            }
          }
          throw error;
        }
        return rows.map(connectionRowFromSdk);
      },
      fromPac: (why) => task('connections-pac', (pt) => fallbackUnlessCancelled(pt.cancelled, (refusal) => pacRead(env, refusal))(why)),
    })).value;
  };
}

// The organisation lookup the SDK sends first for `env` (its `readEnvironmentId`), with the alias's quotes as the SDK writes them
// and as a client may have escaped them:
//   https://contoso.crm.dynamics.com/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType'Default'
//   ...EndpointAccessType%27Default%27
// Exact strings, not a pattern, so another org, version, alias or a suffix is no match.
function discoveryLookups(env) {
  const base = `${String(env).replace(/\/+$/, '')}/api/data/v9.0/RetrieveCurrentOrganization(AccessType=@p1)?@p1=Microsoft.Dynamics.CRM.EndpointAccessType`;
  return new Set([`${base}'Default'`, `${base}%27Default%27`]);
}

// The SDK's own final answer for that lookup: a genuine ConnectionError (the SDK's class, which it raises only after its retry
// policy is spent) with an HTTP 5xx. Its fields are read as own data properties, never through a getter, and its message, cause
// and body are not read at all: they carry text from the network, which may spell anything. A status of 0 is a transport or
// layer refusal the SDK wrapped, a 4xx is an answer, and neither says the organisation could not be found.
function discoveryFailedForGood(error, lookups) {
  if (!(error instanceof maker.ConnectionError)) return false;
  const own = (name) => {
    const d = Object.getOwnPropertyDescriptor(error, name);
    return d && 'value' in d ? d.value : undefined;
  };
  const status = own('statusCode');
  return own('code') === 'CONNECTION_ERROR' && Number.isInteger(status) && status >= 500 && status <= 599 && lookups.has(own('url'));
}

/**
 * The `readers` part: the makers of a lease's isolated reader, page backend and dry create, each handed only a client of the lease's own session
 * (build-root-leases.js says which) and the environment, with no transport, socket, token or barrier of its own. The isolated
 * reader is verify's (verify-model-app.js `isolatedReaderFor`, as the ambient host makes it): one fresh SDK over a throwaway workspace
 * per call, made when it is opened, so nothing is sent when the opener is made. The page backend makes its SDK on first use. The
 * next two are readers the root calls itself, each over what it hands them: a plain edit's exact-row proof and a view or chart
 * create's local draft check. The last is the private workspace of an attempt lease's activation reclaim
 * (engine/features/process-flows/workflow-reclaim-workspace.js): one fresh SDK over fresh, bounded memory storage per operation, over the lease's GET-only
 * client alone, so a reclaim's deciding read and its replan never touch the maker's durable workspace.
 */
// Both makers fall back to a session of their own (the az CLI's) when handed no client, so a missing one is refused as they are made.
const clientOf = (client, which) => {
  if (client === null || typeof client !== 'object') throw new TypeError(`the ${which} is made over the lease's client, and none was handed`);
  return client;
};
// The dry create's workspace and recipe (engine/build/dry-opener.js says what the root keeps): for each call, one throwaway SDK in a
// fresh workspace (host/throwaway-sdk.js, as the isolated reader's), made with what the root predicted, and the one recipe
// (create-request-body.js `captureCreateBody`) over the lease's GET-only read. The SDK's client is filled with the recipe's own
// capturing client when the recipe asks for its SDK: no other client reaches the workspace. Nothing is sent when it is made.
function dryCreateOver(get, env) {
  if (typeof get !== 'function') throw new TypeError('the dry create is made over the lease\'s GET-only read, and none was handed');
  return (predicted, kind, id, artifact) => {
    const client = {};
    return throwaway.withThrowawaySdk({ env, prefix: 'dry-create-', httpClient: client }, (make) => captureCreateBody({
      instanceUrl: env,
      get,
      make: (capturing) => {
        for (const verb of Object.keys(capturing)) client[verb] = capturing[verb];
        return make(predicted);
      },
    }, kind, id, artifact));
  };
}
// A plain edit's row proof when its lease holds none (configuration-create-bindings.js readDefaultConfigurationRow, over the GET the
// root hands it - the owning lease's fenced solution read): one exact-id read whose decoded answer alone decides. Only a present row
// at this id answers 200 and only Dataverse's own "does not exist" answers 404; an unknown answer, a row that does not decode, a read
// that failed or a target that is not a configuration row refuses `target-absent` (the edit writer's code), so no 404 is invented
// and no row body leaves here.
async function exactRow(get, kind, id) {
  const refuse = (why, cause) => Object.assign(new Error(`${kind} ${id}: the row could not be proved (${why}), so nothing was sent`, cause ? { cause } : undefined), { code: EDIT_CODES.ABSENT });
  if (typeof get !== 'function') throw refuse('no read was handed');
  let read;
  try {
    read = await defaultRowRead({ get }, kind, id);
  } catch (err) {
    throw refuse('the target is not a configuration row', err);
  }
  if (read && read.state === 'present') return { status: 200 };
  if (read && read.state === 'absent') return { status: 404 };
  throw refuse((read && read.reason) || 'the read answered nothing the build can use');
}

// Whether the local draft a view or chart create is about to dry-run is the one this build made (creates-local.js
// readLocalCreateState over the create's own provision workspace, `{listArtifacts, diffArtifact}`, both local reads): true only for
// a pending create whose draft hashes as `artifact` does (declared-reconcile.js intentSha256, the hash the default route pins its
// draft check on). Read once; an unreadable workspace's own failure is thrown as it is. Nothing of the workspace or the draft leaves
// here - only the answer.
async function localDraft(local, kind, id, artifact) {
  const state = await localCreateState(local, kind, id);
  return state !== null && typeof state === 'object' && state.state === 'pending' && intentSha256(state.draft) === intentSha256(artifact);
}

const READERS = Object.freeze({
  // Only a verification opens it, so the verify command is loaded at the first opening: a build that can verify has loaded it as it began (build-model-app.js
  // loadVerifyCli), and any other never does.
  isolatedReader: (dataverseGet, env) => {
    const httpClient = clientOf(dataverseGet, 'isolated reader');
    let open = null;
    return (options) => (open = open || require('../verify-model-app.js').isolatedReaderFor(env, { httpClient }))(options);
  },
  // The apply's page backend opts in to the Node hash port's digest as the apply's bases do (build-root-bases.js makeApplyBases): its
  // SDK fetches every page the build reads into a throwaway workspace and digests each baseline it stores, which in the SDK's own
  // JavaScript SHA-256 was about a quarter of a warm 200-page rebuild. The port is made at the call, so loading this module does not load it.
  genpage: async (pageClient, env) => genpage.makeGenpageSdk(env, { httpClient: clientOf(pageClient, 'page backend'), hostHash: require('./node/ports/hash.js').hashPort() }),
  dryCreate: dryCreateOver,
  exactRow,
  localDraft,
  workflowReclaim: (client, env, language) => reclaimWorkspaceOver(clientOf(client, 'workflow reclaim reader'), env, language, {
    createMakerSdk: makerPorts.sdk,
    createMemoryStorage: (limits) => memoryStorage.createMemoryStorage(limits),
    disposeSdk: (sdk) => lifetime.disposeSdk(sdk),
  }),
});

// The configuration driver today's build hands the hookup factory (sdk-build.js, where it makes its hookup): the not-found code
// and the protected configuration factory, read when the factory asks, as there.
const configurationDriver = () => ({ notFoundCode: NOT_FOUND_CODE, createProtectedConfiguration: configurationProtected.createProtectedConfiguration });
const tokens = (given, what) => {
  if (!Array.isArray(given)) throw new TypeError(`the protected configuration hookup's ${what} are an array of tokens`);
  return new Set(given);
};
// The build's one protected configuration hookup (managed-create-context.js protectedConfigurationFor) over the gate and store the
// root hands it. The approvals and retirements arrive as frozen token arrays (the root's configuration carrier) and become fresh
// sets for each call, so nothing the factory or the hookup keeps is shared with the carrier or with another hookup.
function protectedConfigurationFor(gate, store, { env, approvals, retirements } = {}) {
  const args = { env, approvals: tokens(approvals, 'approvals'), retirements: tokens(retirements, 'retirements') };
  return managedCreateContext.protectedConfigurationFor(gate, store, args, configurationDriver);
}

/**
 * The `terminal` part: the configuration family's planned value POST, the code a removal in a value set is refused with, the
 * value entrance's two per-record factories, the managed feature runner the lease's managed lifecycle runs each attempt
 * through (unwrapped: the lifecycle supplies the owner, store and preflight), the maker of the build's protected
 * configuration hookup (with today's driver supplied), the maker of a plain lease's creation port (the pass-through port,
 * creates-passthrough.js, made afresh and frozen at each call, whose ids come from Node's crypto), and the check of a plain
 * dashboard's ordinary registration (dashboard-plain-publication.js consumeOrdinaryClaim, required at its first call so this
 * part loads nothing more) - handed in because the modules that define them reach the host's file system, processes, network and crypto.
 */
const TERMINAL = Object.freeze({
  postValue: postPlannedVariableValue, deleteCode: DELETE_CODE, classifierFor, acceptValueResult, runManagedFeature, protectedConfigurationFor,
  plainCreates: () => Object.freeze(createPassthroughCreates()),
  consumeOrdinaryClaim: (claim, bound) => require('./dashboard-plain-publication.js').consumeOrdinaryClaim(claim, bound),
});

/**
 * The six parts this module makes for one build, keyed as `createBuildHost` reads them: none is a stand-in. The bases are made over
 * the root's one Dataverse session (build-root-bases.js makeApplyBases, which opts both in to the Node hash port's digest) and the makers
 * are the six production ones (engine/build/lease-makers.js). `deps`
 * are test seams: `pacRead` (the connections part's pac read) and `host`, the socket a test injects in place of the network
 * (build-write-parts.js; the process socket when absent).
 */
function engineBuildParts(env, deps = {}) {
  return {
    makers,
    connections: connectionsPart(env, deps),
    readers: READERS,
    writeRoot: writeRootOver(deps.host),
    bases: makeApplyBases,
    terminal: TERMINAL,
  };
}

module.exports = { engineBuildParts, connectionsPart };
