'use strict';
// The Node host of the model-apps engine with its default ports: host/engine-node-core.js, plus the build's plan ports, the
// environment methods and the Azure CLI token source the one-process dispatcher (scripts/modelapps.js) is given when it names none.
//
// Two ways in:
//   createNodeEngine({ env, legacy, environment }) - the host over the caller's own ports, exactly as host/engine-node-core.js makes
//     it. A CLI shim that wants no defaults requires engine-node-core.js itself, so it does not load this file, which names the
//     command-line scripts.
//   createNodeEngine({ env, defaults: true }) - for the one-process dispatcher: every default port is loaded here, lazily, on first
//     use, so `--describe` loads none of the build engine.

const core = require('./engine-node-core.js');
const { VERIFY_RUN_PORTS } = require('../../engine/contract/app-verify-ports.js');

// The dispatcher's files port for app.plan (host/build-plan-ports.js): the build command's own ports over the bindings the
// dispatcher takes once per process at its first plan (build-plan-ports.js hostCaptures), as it once loaded the build entry there.
// Nothing loads until the plan first calls a method. The run's tokens, when the engine hands them over, become the plan host's token
// source there: without them a batch's second live plan would sign with the token the process memo kept for the first plan's account.
// app.build's files (applyForwarders) are beside them. The four members both name are the plan's: three are the same guard functions
// over the same bindings, and `report` is told apart by its argument - a plan hands the text, an apply a function that makes the line
// (engine/contract/app-apply-ports.js), each as its command writes it.
function defaultFiles(stock) {
  const { planPortsOver, hostCaptures } = require('./build-plan-ports.js');
  const plan = planPortsOver(hostCaptures, (text) => process.stderr.write(text));
  const apply = applyForwarders('files', stock);
  return { ...apply, ...plan, report: (line) => (typeof line === 'function' ? apply.report(line) : plan.report(line)) };
}

// app.build's ports (host/build-apply-node.js nodeApplyPorts), one forwarder per member the operation calls (its descriptor's `calls`,
// engine/operations/app-build.js, which the engine's registry loads when the operation is first asked for): the module is loaded and the ports are made only when
// an apply first calls a member, so a dispatcher that runs no apply neither loads it nor reads anything of it. `stock`: the caller gave
// no port of its own (host/engine-node-core.js), so these are the stock composition's ports, whose build root holds a write permission.
function applyForwarders(port, stock) {
  const { calls } = require('../../engine/operations/app-build.js');
  return Object.fromEntries(calls[port].map((name) => [name, (...args) => require('./build-apply-node.js').nodeApplyPorts(stock === true)[port][name](...args)]));
}

// The run's tokens (engine/tokens.js), when the engine hands them over, become the `getToken` the legacy HTTP client takes; without them
// the legacy function is called exactly as its CLI calls it.
const legacyAuth = (options) => (options && options.tokens ? { getToken: require('./node/engine-node-tokens.js').legacyTokenGetter(options.tokens) } : {});

// The command's environment (host/verify-node.js): the command is required at each call, as it was when the dispatcher called its export
// (the module cache loads it once, and again only once its entry was dropped); loading it makes the environment over what it took from
// its modules, and the environment used is the one the command this require answers made.
function commandVerifyEnvironment() {
  const command = require('../verify-model-app.js');
  return require('./verify-node.js').commandVerifyEnvironment(command);
}

// app.build's environment (applyForwarders) comes first, so that every member another operation already names stays that
// operation's: verifySpec is app.verify's (the verify command's own binding of host/verify-spec.js verifySpec), dataverseOrigin and
// appUniqueName configuration.recover's (the same functions, by that command's bindings), and app.build reaches them there.
function defaultEnvironment(stock) {
  return {
    ...applyForwarders('environment', stock),
    readAppAccess: (envUrl, spec, options) => require('../write-app-spec-doc.js').discoverAppAccess(envUrl, spec, legacyAuth(options)),
    // app.verify's members (engine/contract/app-verify-ports.js): the command's own environment (host/verify-node.js), which loads the command
    // at the first call, as the dispatcher's verify always did. The run's tokens become the HTTP client's `getToken` here, in the
    // dispatcher's own module, where its verify always made that getter (outside what the command itself reads): at clientAuth, which the
    // run calls once the command is loaded and before the workspace check - where the dispatcher made it before it called the command.
    ...Object.fromEntries(VERIFY_RUN_PORTS.map((member) => [member, (...args) => commandVerifyEnvironment()[member](...args)])),
    clientAuth: (auth) => legacyAuth(auth),
    ...recoveryEnvironment(),
  };
}

// configuration.recover's methods (engine/contract/configuration-recover-ports.js): the recovery command line's own Node host
// (host/configuration-recovery-node.js registeredRecoveryHost), the command line loaded at the first call of any of them, so a dispatcher
// that runs no recovery loads none of it. It is looked up at every call, never kept: a command line loaded again registers the host of
// what it loaded, and requiring it here (never from its host module) keeps the two out of a require cycle.
function recoveryEnvironment() {
  const { CONFIGURATION_RECOVER_PORTS } = require('../../engine/contract/configuration-recover-ports.js');
  const current = () => {
    require('../configuration-recovery.js');
    return require('./configuration-recovery-node.js').registeredRecoveryHost();
  };
  return Object.fromEntries(CONFIGURATION_RECOVER_PORTS.environment.map((member) => [member, (...args) => current()[member](...args)]));
}

// The defaults, as factories host/engine-node-core.js calls at the point each is needed, and only when the caller asked for defaults:
// the caller's own ports still win over them, port by port, and a capability that is not supplied never has its default made.
const DEFAULT_PORTS = Object.freeze({
  files: defaultFiles,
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

// What the dispatcher asks of the registry before it runs anything, so that an installation that cannot load an operation it was
// asked for, or holds a defective descriptor of one, says so first - as when every descriptor and implementation loaded, and was
// checked, with the engine. Only the named operations load; an id the registry does not know is left to the engine, which refuses
// it in its own envelope. A load failure throws the module's own error (class and code).
//   checkOperationsOf       each named descriptor, loaded and checked in full (operations/registry.js findOperation): for the one
//                           operation a command line names, before its flags are read or its --input file is opened;
//   loadImplementationsOf   that, and each one's implementation (registry.js loadImplementation): for a batch, which names all its
//                           operations before it runs any, so a defect on a later line fails before the first line runs.
function checkOperationsOf(ids) {
  const { findOperation } = require('../../engine/operations/registry.js');
  return ids.map((id) => (typeof id === 'string' ? findOperation(id) : undefined));
}
function loadImplementationsOf(ids) {
  const { loadImplementation } = require('../../engine/operations/registry.js');
  for (const op of checkOperationsOf(ids)) if (op) loadImplementation(op);
}

module.exports = {
  createNodeEngine,
  loadImplementationsOf,
  checkOperationsOf,
  encodeRequest: core.encodeRequest,
  ENCODED_POSITIONS: core.ENCODED_POSITIONS,
  rolloutFlags: core.rolloutFlags,
  rethrow: core.rethrow,
  NODE_CAPABILITIES: core.NODE_CAPABILITIES,
  NATIVE_COMMANDS,
};
