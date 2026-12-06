'use strict';
// Counts, in THIS test process only, how often each ambient gate store of the plugin is entered and read, so a test of a
// command-line path can say that the path really reached a gate rather than passing beside it. The seven stores are
// module-private AsyncLocalStorage instances, so the probe wraps the prototype's methods and tells the instances apart by
// the module that calls them (each store is entered and read only by the module that declares it):
//   configuration      host/configuration-transport.js      the configuration write scope
//   workflow           host/workflow-effect-context.js      the managed workflow effect gate
//   theme              host/app-theme-reads.js              the strict theme read scope
//   createRun          host/creates-stable-build.js         the build's create run
//   managedCreate      host/managed-create-transport.js     the deferred managed-create gate
//   dashboardReceipts  host/managed-feature-contract.js     the dashboard receipts of a managed build
//   permits            host/publication-barrier.js          the publication barrier's send permits
// `entered` counts run/enterWith; `readValue` and `readEmpty` count getStore calls that found a store and found none.
// Calls are passed through unchanged: the probe observes, it never changes what a store holds. Install it before the
// modules under test are loaded (a module may keep a method of its store) and restore it when the file is done; node --test
// runs each test file in its own process, so no other file sees it.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const path = require('node:path');
const { AsyncLocalStorage } = require('node:async_hooks');

const STORES = {
  'configuration-transport.js': 'configuration',
  'workflow-effect-context.js': 'workflow',
  'app-theme-reads.js': 'theme',
  'creates-stable-build.js': 'createRun',
  'managed-create-transport.js': 'managedCreate',
  'managed-feature-contract.js': 'dashboardReceipts',
  'publication-barrier.js': 'permits',
};
const NAMES = Object.values(STORES);
const LIB = path.join(PLUGIN_ROOT, 'scripts', 'lib');
const PROTO = AsyncLocalStorage.prototype;
const SELF = __filename;

// The calling file is read from V8's structured call sites (Error.prepareStackTrace receives CallSite objects), not from the
// stack text: a printed frame such as
//   at withSendPermit (D:\work\path with spaces (2)\plugins\model-apps\scripts\lib\publication-barrier.js:716:18)
// has spaces and parentheses inside the path, which no pattern over the text can split from the frame's own parentheses.
// Node's own frames (`node:internal/...`) and frames without a file are skipped (a store is never declared there); an ES module
// frame names a file:// URL, which is turned back into a path. The hook and the frame limit are restored before returning.
// https://v8.dev/docs/stack-trace-api#customizing-stack-traces
const { fileURLToPath } = require('node:url');
function callerFile() {
  const { prepareStackTrace, stackTraceLimit } = Error;
  let frames;
  try {
    Error.stackTraceLimit = 32;
    Error.prepareStackTrace = (_, callSites) => callSites;
    const holder = {};
    Error.captureStackTrace(holder, callerFile);
    frames = holder.stack;
  } finally {
    Error.prepareStackTrace = prepareStackTrace;
    Error.stackTraceLimit = stackTraceLimit;
  }
  for (const frame of Array.isArray(frames) ? frames : []) {
    let file = frame.getFileName();
    if (!file || file.startsWith('node:')) continue;
    if (file.startsWith('file:')) file = fileURLToPath(file);
    if (file === SELF) continue;
    return file;
  }
  return null;
}

// A store's name is fixed the first time it is used: by the plugin's own lib module that calls it, or `null` for any other
// instance (a test helper's own store, a copy of a lib module under tests/fixtures), which is not counted.
function nameOf(labels, instance) {
  if (!labels.has(instance)) {
    const file = callerFile();
    labels.set(instance, file && path.dirname(file) === LIB ? STORES[path.basename(file)] || null : null);
  }
  return labels.get(instance);
}

// The gates' scoped half: a request sent through a run's view carries that run's facet (engine/context/request-scope.js), and each
// gate reads it through engine/context/run-scope-gates.js gateFacet or requestFacet, named by the facet. `carried` counts, per store, the reads
// whose request carried a value of that gate's facet: a run that reached a gate over a view, not through its ambient store.
const FACETS = {
  configurationWrite: 'configuration',
  workflowEffect: 'workflow',
  appThemeReadScope: 'theme',
  managedCreateSet: 'managedCreate',
  dashboardCreateReceipt: 'dashboardReceipts',
  publicationSendPermit: 'permits',
};

function installStoreProbe() {
  const labels = new WeakMap();
  const counts = Object.fromEntries(NAMES.map((name) => [name, { entered: 0, readValue: 0, readEmpty: 0, carried: 0 }]));
  // Wrapped on the module's exports before the gate modules load and take them (each takes them once, as it loads).
  const gates = require('../../../../../../plugins/model-apps/engine/context/run-scope-gates.js');
  const realFacets = { gateFacet: gates.gateFacet, requestFacet: gates.requestFacet };
  for (const [fn, real] of Object.entries(realFacets)) {
    gates[fn] = function probedFacet(carrier, name, ...rest) {
      const answer = real.call(this, carrier, name, ...rest);
      if (answer.scoped && answer.value !== undefined && FACETS[name]) counts[FACETS[name]].carried += 1;
      return answer;
    };
  }
  const real = { run: PROTO.run, enterWith: PROTO.enterWith, getStore: PROTO.getStore };
  // Node's own `run` is built on the other two methods (the async-context-frame implementation reads the prior store, enters the
  // new one, and re-enters the prior one after the callback), so one `run` would otherwise count as three entries and an empty
  // read. Calls made by `run` itself, before and after the callback, are not counted; calls the callback makes are.
  let quiet = 0;
  const count = (instance, field) => {
    if (quiet) return;
    const name = nameOf(labels, instance);
    if (name) counts[name][field] += 1;
  };
  PROTO.run = function probedRun(store, fn, ...args) {
    count(this, 'entered');
    const callback = typeof fn === 'function'
      ? function probedCallback(...inner) { quiet -= 1; try { return fn.apply(this, inner); } finally { quiet += 1; } }
      : fn;
    quiet += 1;
    try { return real.run.call(this, store, callback, ...args); } finally { quiet -= 1; }
  };
  PROTO.enterWith = function probedEnterWith(...args) { count(this, 'entered'); return real.enterWith.apply(this, args); };
  PROTO.getStore = function probedGetStore(...args) {
    const value = real.getStore.apply(this, args);
    count(this, value === undefined ? 'readEmpty' : 'readValue');
    return value;
  };
  const snapshot = () => Object.fromEntries(NAMES.map((name) => [name, { ...counts[name] }]));
  return {
    snapshot,
    // What `work` added to each store's counts, as one object per store.
    async measure(work) {
      const before = snapshot();
      const result = await work();
      const after = snapshot();
      const delta = Object.fromEntries(NAMES.map((name) => [name, {
        entered: after[name].entered - before[name].entered,
        readValue: after[name].readValue - before[name].readValue,
        readEmpty: after[name].readEmpty - before[name].readEmpty,
        carried: after[name].carried - before[name].carried,
      }]));
      return { result, stores: delta };
    },
    restore() { Object.assign(PROTO, real); Object.assign(gates, realFacets); },
  };
}

// The stores a measurement touched at all, as `name entered/readValue/readEmpty`, for a readable assertion message.
const touched = (stores) => NAMES.filter((name) => stores[name].entered || stores[name].readValue || stores[name].readEmpty)
  .map((name) => `${name} ${stores[name].entered}/${stores[name].readValue}/${stores[name].readEmpty}`);
// The same as one string, for an assertion message (node:assert takes a string or an Error there, never an array).
const describeStores = (stores) => touched(stores).join('; ') || 'no store touched';

module.exports = { installStoreProbe, touched, describeStores, STORE_NAMES: NAMES };
