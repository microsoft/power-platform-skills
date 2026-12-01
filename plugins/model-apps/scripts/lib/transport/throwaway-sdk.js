'use strict';
// The bundled SDK over a throwaway workspace folder, for a script that reads — or makes one write — and keeps nothing.
//
// `createMakerSdk` requires a workspace storage even for a call that never touches it (the SDK's design: "no workspace, no cache"), so every
// such script made a folder under the OS temp directory, built the SDK over it and removed the folder whichever way the run ended. That was
// written out in each of them; this is the one copy. The folder is made by lib/temp-workspace.js, in the plugin's own folder of the temp directory
// and with a record of whose it is: a run that is killed cannot remove it, and the next run does.
//
//   const tables = await withThrowawaySdk({ env, httpClient, prefix: 'list-tables-' }, async (make) => {
//     const sdk = make();                       // a reader
//     return sdk.findTables('account');
//   });
//
//   `make(extra)` builds another instance over the same folder and the same HTTP client. `languageCode` is a construction option of the
//   SDK, so a writer that labels in the environment's base language is a second instance (`make({ languageCode })`), never a changed one.
//
// The SDK is made through lib/maker-sdk.js, never the bundle itself (tests/maker-sdk.test.js), and INSIDE the guarded block: a constructor
// that throws, or a module that cannot be loaded, must not strand the folder. The other entry points that make a throwaway workspace are held
// to the same rule by tests/sdk-async-surface.test.js, which reads their syntax tree; this module's own tests (tests/throwaway-sdk.test.js)
// make each of those things fail and look for the folder.
//
// This is the lifecycle alone, bound for engine/transport/throwaway-sdk.js: it needs no Node. What it touches is handed in as ports —
// `scratch` (make(prefix) a fresh folder, remove(dir) it and all it holds, a folder already gone included), `loadMakerSdk()` (the module that
// makes the SDK, loaded only inside the guarded block) and `createAzHttpClient` (the az-token client for an origin). scripts/lib/throwaway-sdk.js
// binds them to lib/temp-workspace.js, fs.rmSync, lib/maker-sdk.js and lib/sdk-http-client.js, so its callers keep the two-argument call they had.
const { disposeSdk } = require('../../../engine/transport/sdk-lifetime.js');
const { requirePorts } = require('../../../engine/support/required-ports.js');

// Every port, checked before the folder is made: one found missing later would strand the folder (no `remove`) or be met after it was
// made (no `loadMakerSdk` / `createAzHttpClient`). The test seams in `options.deps` do not excuse a port: the set is the host's, whole.
const PORTS = Object.freeze({ scratch: ['make', 'remove'], loadMakerSdk: null, createAzHttpClient: null });

/**
 * Runs `run(make)` with a way to make SDK instances over one throwaway workspace folder, removed whichever way the run ends.
 * @param {object} options
 * @param {string} options.env - a Dataverse https origin
 * @param {string} options.prefix - what the folder's name starts with (in the plugin's folder of the OS temp directory), so a folder left behind says whose it was
 * @param {object} [options.httpClient] - the SDK's HttpClient; the az-token one for `env` when omitted (a test seam). One client serves every instance made
 * @param {object} [options.clientDeps] - the options the az-token client is made with when httpClient is omitted (e.g. the engine's getToken); none by default
 * @param {object} [options.deps] - a test seam: { makerSdk: { createMakerSdk, createNodeWorkspaceStorage }, createAzHttpClient }
 * @param {(make: (extra?: object) => object) => Promise<*>} run
 * @param {object} ports
 * @param {{ make: (prefix: string) => string, remove: (dir: string) => void }} ports.scratch
 * @param {() => { createMakerSdk: Function, createNodeWorkspaceStorage: Function }} ports.loadMakerSdk
 * @param {(env: string, clientDeps?: object) => object} ports.createAzHttpClient
 * @throws {TypeError} code 'PORT_MISSING' (engine/support/required-ports.js) when a port is missing, before the folder is made
 */
async function withThrowawaySdk({ env, prefix, httpClient, clientDeps, deps = {} }, run, ports) {
  requirePorts('withThrowawaySdk', ports, PORTS);
  const { scratch, loadMakerSdk, createAzHttpClient } = ports;
  const workspaceDir = scratch.make(prefix);
  // Every instance `make` returned, ended before the folder goes (engine/transport/sdk-lifetime.js).
  const made = [];
  try {
    const { createMakerSdk, createNodeWorkspaceStorage } = deps.makerSdk || loadMakerSdk();
    const client = httpClient || (deps.createAzHttpClient || createAzHttpClient)(env, ...(clientDeps ? [clientDeps] : []));
    const make = (extra = {}) => {
      const sdk = createMakerSdk({
        workspaceStorage: createNodeWorkspaceStorage(workspaceDir),
        instanceUrl: env,
        httpClient: client,
        ...extra,
      });
      made.push(sdk);
      return sdk;
    };
    return await run(make);
  } finally {
    for (const sdk of made) disposeSdk(sdk);
    try {
      scratch.remove(workspaceDir);
    } catch {
      // A folder that held at most a copy of what was just written must not turn a finished run, or hide the failure of a failed one.
    }
  }
}

module.exports = { withThrowawaySdk };
