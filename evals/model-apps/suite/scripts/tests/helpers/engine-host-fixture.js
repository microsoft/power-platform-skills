'use strict';
// The real engine build host (host/engine-build-host.js), loaded through the test loader (helpers/cli-harness.js loadCli) with only its
// parts dependency bound: the host's `engineBuildParts(env)` is answered by the production parts over a socket this fixture names, in
// place of the process socket. The command line never binds a socket; only a test that loads the host through here does, and the
// command then reaches this host as its engine identity through the build-command harness's module map, never as a caller's `host`.
// A socket that is not an own https.Agent under `agents` stops the fixture before any host exists, so no case can fall through to the
// network. `log` says which of the root's modules the host required and when, what it handed the parts and the root, the write root
// parts the root was made over (`writeRoots`, as the parts made them: transport, evidence, barrier), the root each make built (`built`)
// and each end of it (`ends`: the outcome `settle` was handed; `order`: each `settle` and `settleOuter` call as it was made). The built root is handed on as a
// frozen copy of its own members with `settle` counted, so the command uses the root's own members and nothing else. The production bases part is
// heard, not replaced: `bases` notes each preparation, each pair made and each release, and the trace gets 'bases', 'bases made' and
// 'bases released' as they happen. What the host hands the root factory beside the parts (its construction mode) is forwarded as it is.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const path = require('node:path');
const https = require('node:https');
const { loadCli } = require('./cli-harness.js');

const HOST = path.join(PLUGIN_ROOT, 'scripts', 'host', 'engine-build-host.js');
const BASES = path.join(PLUGIN_ROOT, 'scripts', 'host', 'build-root-bases.js');

/**
 * @param {{ agents: { https: import('node:https').Agent } }} socket
 * @param {{ trace?: string[], makerSdk?: object }} [options] `trace`: a shared log the fixture appends `parts` and `root` to as the host
 *   reaches them; `makerSdk`: the host/maker-sdk.js module the production bases part is loaded over (the real one by default)
 * @returns {{ host: object, exports: object, log: { required: string[], parts: unknown[][], roots: unknown[] } }}
 */
function engineHostOver(socket, { trace = [], makerSdk } = {}) {
  const ownHttps = socket !== null && typeof socket === 'object' && Object.hasOwn(socket, 'agents') && socket.agents !== null
    && typeof socket.agents === 'object' && Object.hasOwn(socket.agents, 'https') && socket.agents.https instanceof https.Agent;
  if (!ownHttps) throw new Error('the engine host fixture needs a socket with its own https agent under `agents`');
  const realParts = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
  const realRoot = require('../../../../../../plugins/model-apps/scripts/host/build-root.js');
  // `makerSdk`: a test's watch on the SDKs the bases part makes (its host/maker-sdk.js module), for a test that counts the SDKs a build
  // makes or the workspaces it prepares. The production bases part is then loaded over that module and nothing else.
  const madeBases = makerSdk ? basesOver(makerSdk) : null;
  const log = { required: [], parts: [], roots: [], writeRoots: [], built: [], ends: [], order: [], bases: [] };
  const parts = {
    engineBuildParts: (...args) => {
      log.parts.push(args);
      trace.push('parts');
      const made = realParts.engineBuildParts(args[0], { host: socket });
      const writeRoot = made.writeRoot;
      const bases = async (input, client) => {
        log.bases.push('prepare');
        trace.push('bases');
        const pair = await (madeBases || made.bases)(input, client);
        log.bases.push('made');
        trace.push('bases made');
        return Object.freeze({ ...pair, release: (...rest) => { log.bases.push('release'); trace.push('bases released'); return pair.release(...rest); } });
      };
      return { ...made, bases, writeRoot: (input) => { const w = writeRoot(input); log.writeRoots.push(w); return w; } };
    },
  };
  const root = {
    ...realRoot,
    createBuildHost: (given, ...rest) => {
      const made = realRoot.createBuildHost(given, ...rest);
      // The input reaches the real root as the command made it - with the write permission a stock apply put on it (engine/transport/
      // write-outcome.js permitWrites) - unless a test watches the SDKs the bases make: that watch is a part of the write path the command
      // did not choose, so the root is then handed the input without it, as any other composition's root is.
      return Object.freeze({ make: async (input) => {
        log.roots.push(input);
        trace.push('root');
        const built = await made.make(madeBases ? withoutPermission(input) : input);
        log.built.push(built);
        const own = Object.getOwnPropertyDescriptors(built);
        own.settle = { ...own.settle, value: (outcome, ...rest) => { log.ends.push(outcome); log.order.push('settle'); return built.settle(outcome, ...rest); } };
        own.settleOuter = { ...own.settleOuter, value: (...args) => { log.order.push('settleOuter'); return built.settleOuter(...args); } };
        return Object.freeze(Object.defineProperties(Object.create(Object.getPrototypeOf(built)), own));
      } });
    },
  };
  // Getters, so the log says when the host requires each module, not only that it may.
  const requires = {};
  Object.defineProperty(requires, './engine-build-parts.js', { enumerable: true, get: () => { log.required.push('engine-build-parts'); return parts; } });
  Object.defineProperty(requires, './build-root.js', { enumerable: true, get: () => { log.required.push('build-root'); return root; } });
  const { exports } = loadCli(HOST, { requires });
  return { host: exports.engineBuildHost, exports, log };
}

// The production bases part (host/build-root-bases.js makeBuildBases) loaded over `makerSdk` (a host/maker-sdk.js-shaped module): bound at
// the host's maker port (host/node/maker-ports.js), which is where the part makes its SDKs and workspace stores — an override of
// host/maker-sdk.js on the part itself would bind a module the part never requires, and the real SDK would run unseen.
// The engine input without its write permission (the one member the fixture removes; everything else is the command's).
function withoutPermission(input) {
  const { WRITE_PERMISSION } = require('../../../../../../plugins/model-apps/engine/transport/write-outcome.js');
  const { [WRITE_PERMISSION]: _dropped, ...rest } = input;
  return Object.freeze(rest);
}

function basesOver(makerSdk) {
  const { nodeMakerPorts } = require('../../../../../../plugins/model-apps/scripts/host/node/maker-ports.js');
  const port = { nodeMakerPorts: () => nodeMakerPorts(() => makerSdk) };
  return loadCli(BASES, { requires: { './node/maker-ports.js': port } }).exports.makeBuildBases;
}

// A socket whose agent never connects: each attempt is counted and refused, for the cases that must acquire nothing.
function refusingSocket() {
  const agent = new https.Agent();
  const counted = { connections: 0 };
  agent.createConnection = () => { counted.connections += 1; throw new Error('this case opens no connection'); };
  return { socket: Object.freeze({ agents: Object.freeze({ https: agent }) }), counted };
}

module.exports = { engineHostOver, refusingSocket, basesOver };
