'use strict';
// The Node host of the model-apps engine with its default ports: host/engine-node-core.js, plus the legacy implementations, the
// environment methods and the Azure CLI token source the one-process dispatcher (scripts/modelapps.js) is given when it names none.
//
// Two ways in:
//   createNodeEngine({ env, legacy, environment }) — the host over the caller's own ports, exactly as host/engine-node-core.js makes
//     it. A CLI shim that wants no defaults requires engine-node-core.js itself, so it does not load this file, which names the
//     command-line scripts.
//   createNodeEngine({ env, defaults: true }) — for the one-process dispatcher: every legacy port is loaded here, lazily, on first
//     use, so `--describe` loads none of the build engine.

const core = require('./engine-node-core.js');
const { VERIFY_RUN_PORTS } = require('../../engine/contract/app-verify-ports.js');

// The dispatcher's legacy port, loaded on first use: the one member app.plan still delegates to (its op.legacy). Required from the
// script itself (not its libraries) because the CLI holds the logic, so the dispatcher and the CLI run the same code. Every other
// operation (app.verify, spec.validate, spec.lint, spec.render …) judges the spec in the engine and takes none.
function defaultLegacy() {
  return {
    // The script's export is read at each call, so the module is loaded on first use. The run's tokens, when the engine hands them
    // over, become the plan's token source (legacyAuth below): without them a batch's second live plan would sign with the token the
    // process memo kept for the first plan's account.
    planBuild: (input, options) => require('../build-model-app.js').runBuildCommand({ ...input, ...legacyAuth(options) }),
  };
}

// The run's tokens (engine/tokens.js), when the engine hands them over, become the `getToken` the legacy HTTP client takes; without them
// the legacy function is called exactly as its CLI calls it.
const legacyAuth = (options) => (options && options.tokens ? { getToken: require('./node/engine-node-tokens.js').legacyTokenGetter(options.tokens) } : {});

// The command's environment (host/verify-node.js): the command is loaded (once per process) at the first call, as it was when the
// dispatcher called its export; loading it makes the environment over what it took from its modules.
function commandVerifyEnvironment() {
  require('../verify-model-app.js');
  return require('./verify-node.js').commandVerifyEnvironment();
}

function defaultEnvironment() {
  return {
    readAppAccess: (envUrl, spec, options) => require('../write-app-spec-doc.js').discoverAppAccess(envUrl, spec, legacyAuth(options)),
    // app.verify's members (engine/contract/app-verify-ports.js): the command's own environment (host/verify-node.js), which loads the command
    // at the first call, as the dispatcher's verify always did. The run's tokens reach openClient as `auth`; they become the HTTP client's
    // `getToken` here, in the dispatcher's own module, where its verify always made that getter (outside what the command itself reads).
    ...Object.fromEntries(VERIFY_RUN_PORTS.map((member) => [member, (...args) => commandVerifyEnvironment()[member](...args)])),
    openClient: (env, auth) => commandVerifyEnvironment().openClient(env, auth && auth.tokens ? legacyAuth(auth) : auth),
  };
}

// The defaults, as factories host/engine-node-core.js calls at the point each is needed, and only when the caller asked for defaults:
// the caller's own ports still win over them, port by port, and a capability that is not supplied never has its default made.
const DEFAULT_PORTS = Object.freeze({
  legacy: defaultLegacy,
  environment: defaultEnvironment,
  tokens: (env) => require('./node/engine-node-tokens.js').createAzTokenSource({ env }),
});

// The native operations --describe lists, and the command that runs each today: a native operation takes the host's ports with
// every call, which the dispatcher (modelapps.js) does not supply, so it refuses one by name and points at this command instead.
const NATIVE_COMMANDS = Object.freeze({
  'app.read': 'download an app with download-model-app.js',
  'app.teardown.plan': 'preview a teardown with teardown-model-app.js (without --apply)',
});

/**
 * @param {object} options the options of host/engine-node-core.js createNodeEngine, handed to it as they are; among them:
 * @param {boolean} [options.defaults] fill every port the caller did not give from the real modules (the dispatcher), including the
 *   Azure CLI token source (host/node/engine-node-tokens.js) and the per-run redaction
 */
function createNodeEngine(options) {
  return core.createNodeEngine(options, DEFAULT_PORTS);
}

// A batch names all its operations before it runs any: the dispatcher loads their implementations (registry.js loadImplementation)
// before the first command, so an install that cannot load one of them fails before any request is sent, as it did when every
// implementation loaded with the engine. Only the named operations load; an id the registry does not know is left to the engine,
// which refuses it in its own envelope when the line runs. A load failure throws the module's own error (class and code).
function loadImplementationsOf(ids) {
  const { findOperation, loadImplementation } = require('../../engine/operations/registry.js');
  for (const id of ids) {
    const op = typeof id === 'string' ? findOperation(id) : undefined;
    if (op) loadImplementation(op);
  }
}

module.exports = {
  createNodeEngine,
  loadImplementationsOf,
  encodeRequest: core.encodeRequest,
  ENCODED_POSITIONS: core.ENCODED_POSITIONS,
  rolloutFlags: core.rolloutFlags,
  rethrow: core.rethrow,
  NODE_CAPABILITIES: core.NODE_CAPABILITIES,
  NATIVE_COMMANDS,
};