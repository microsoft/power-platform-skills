'use strict';

const Module = require('node:module');
const path = require('node:path');
const events = require('node:events');
const timers = require('node:timers');
const timerPromises = require('node:timers/promises');
const asyncHooks = require('node:async_hooks');

const constructors = {
  'scripts/host/publication-barrier.js': ['createPublicationBarrier'],
  'scripts/host/deferred-workflow-gate.js': ['createDeferredWorkflowGate'],
  'scripts/host/workflow-effect-context.js': ['createWorkflowEffectGate', 'createRunWorkflowEffectGate'],
  'scripts/host/managed-create-transport.js': ['createDeferredManagedCreateGate', 'composeWriteGates'],
  'scripts/host/managed-feature-contract.js': ['createAttemptSendObserver'],
  'scripts/host/managed-bindings.js': ['openManagedBindings'],
  'scripts/host/build-journal.js': ['openJournal'],
  'scripts/host/configuration-build.js': ['createConfigurationRuntime'],
  'scripts/host/configuration-create-writer.js': ['createDefaultConfigurationWriter'],
  'scripts/host/configuration-protected.js': ['createProtectedConfiguration'],
  'scripts/host/creates-stable-build.js': ['createStableCreates'],
  'scripts/host/managed-create-context.js': ['createManagedCreateContext'],
  'scripts/host/workflow-drive.js': ['createWorkflowDriver'],
  'scripts/host/command-state-run.js': ['createCommandStatePublicationObserver'],
  'scripts/host/maker-sdk.js': ['createMakerSdk', 'createNodeWorkspaceStorage'],
  'scripts/vendor/cds-maker-sdk.cjs': ['createMakerSdk', 'createNodeWorkspaceStorage'],
  'scripts/host/genpage-sdk.js': ['makeGenpageSdk'],
  'scripts/host/sdk-http-client.js': ['createAzHttpClient'],
  'scripts/host/node-transport.js': ['nodeTransport'],
  'engine/transport/throttle-budget.js': ['makeThrottleBudget'],
  'engine/gates/gate-run.js': ['createGateRun'],
};

const plugin = path.resolve(__dirname, '..', '..', '..');
const relative = (file) => path.relative(plugin, file).split(path.sep).join('/');
const counts = Object.create(null);
const count = (kind) => { counts[kind] = (counts[kind] || 0) + 1; };
const wrap = (fn, observe) => new Proxy(fn, {
  apply(target, receiver, args) {
    observe();
    return Reflect.apply(target, receiver, args);
  },
  construct(target, args, newTarget) {
    observe();
    return Reflect.construct(target, args, newTarget);
  },
});

// Each target gets a fresh require graph. Record the allocating module, not just a total: moving an allocation from
// one producer to another could otherwise cancel an extra construction out.
function callerFiles() {
  const { prepareStackTrace, stackTraceLimit } = Error;
  try {
    Error.prepareStackTrace = (_, frames) => frames;
    Error.stackTraceLimit = 32;
    return new Error().stack.map((frame) => frame.getFileName());
  } finally {
    Error.prepareStackTrace = prepareStackTrace;
    Error.stackTraceLimit = stackTraceLimit;
  }
}
function allocatingModule(files = callerFiles()) {
  const file = files.find((file) => file && file !== __filename && file.startsWith(plugin + path.sep));
  return file ? relative(file) : '<outside plugin>';
}
function countListener() {
  const files = callerFiles();
  // Node's shared HTTP agents install their own listeners on first require. Measure those separately from
  // listeners registered by the producer: the number of listeners inside an Agent can vary by Node version.
  count(files.includes('node:_http_agent') ? 'node agent listener' : `listener: ${allocatingModule(files)}`);
}

const observedHooks = {
  ...asyncHooks,
  AsyncLocalStorage: wrap(asyncHooks.AsyncLocalStorage, () => count(`AsyncLocalStorage: ${allocatingModule()}`)),
};
// Node lazily creates the standard streams; their own pipe listeners are not listeners installed by a producer.
const output = process.stdout;
void process.stderr;
void process.stdin;
for (const source of [globalThis, timers, timerPromises]) {
  for (const name of ['setTimeout', 'setInterval', 'setImmediate']) {
    source[name] = wrap(source[name], () => count(`timer ${name}: ${allocatingModule()}`));
  }
}
// `once` installs through `on`, and `prependOnceListener` through `prependListener`.
for (const name of ['on', 'addListener', 'prependListener']) {
  const proto = events.EventEmitter.prototype;
  proto[name] = wrap(proto[name], countListener);
}
EventTarget.prototype.addEventListener = wrap(EventTarget.prototype.addEventListener, countListener);

const load = Module._load;
const installed = new WeakSet();
Module._load = function measuredLoad(id, parent, isMain) {
  const answer = Reflect.apply(load, this, arguments);
  if (answer === asyncHooks) return observedHooks;
  if ((typeof answer === 'object' && answer !== null) || typeof answer === 'function') {
    if (installed.has(answer)) return answer;
    const resolved = Module._resolveFilename(id, parent, isMain);
    if (!path.isAbsolute(resolved)) return answer;
    for (const name of constructors[relative(resolved)] || []) {
      answer[name] = wrap(answer[name], () => count(`factory ${relative(resolved)}:${name}`));
    }
    installed.add(answer);
  }
  return answer;
};

for (const target of process.argv.slice(2)) require(target.startsWith('node:') ? target : path.resolve(plugin, target));
Module._load = load;
output.write(JSON.stringify(counts));
