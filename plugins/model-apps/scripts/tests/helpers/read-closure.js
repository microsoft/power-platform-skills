'use strict';
// Measures what readModelApp (engine/read/model-app.js, which download-model-app.js calls) actually EXECUTES: every first-party
// module it loads and every exported function it calls while it runs, as opposed to what its files merely require. The static
// closure of the download script is far larger than this (its command-line host, the sign-in, the file writes), and only the
// runtime closure has to become engine code for the read to run without Node.
//
// Preloaded with `node --require <this file>` (directly, or through NODE_OPTIONS so a test runner's children inherit it). It:
// The recorder is op-closure.js's, under the profile below:
//   - wraps the exports of every first-party module as it is required, so a call to an exported function is seen;
//   - wraps readModelApp itself, by adding one statement to the end of an early line of engine/read/model-app.js as it is compiled
//     (the line count, and so every line number a stack trace or golden prints, stays the same): the module's own binding is what
//     it exports, so the download script, its command-line run and every other caller call the measured one;
//   - tells the read's own work apart from the work of what is handed in to it, with an AsyncLocalStorage store: readModelApp runs
//     under 'core', and every function reached through what it is handed (the SDK, options.genpage, the prior readers, the parser,
//     warn, progress, the page sink) runs under 'injected' — those are the host's side of the seam, not the read's. A function the
//     read passes INTO one of them (a callback) runs under 'core' again.
// Only calls and first loads made under 'core' are counted. A module whose constants alone are used (a table, a regex) is never
// called, so it is not seen here; read-closure.test.js names those separately.
//
// With READ_CLOSURE_OUT set, each process writes what it saw to <READ_CLOSURE_OUT>/<pid>-<n>.json as it exits; otherwise read
// `collected()` in-process. Test-only: nothing in product code knows this exists.
const path = require('node:path');
const { createRecorder, PLUGIN } = require('./op-closure.js');

const DOWNLOAD = path.join(PLUGIN, 'scripts', 'download-model-app.js');
const READ = path.join(PLUGIN, 'engine', 'read', 'model-app.js');
const KEY = Symbol.for('model-apps.read-closure');

const READ_PROFILE = {
  key: KEY,
  // The download script's own exports are the subject, not a dependency.
  subjects: [DOWNLOAD],
  // A read's handed objects are put back as they were once the last read ends: the suite reuses its fake SDKs between reads.
  restore: true,
  outEnv: 'READ_CLOSURE_OUT',
  entries: [{
    file: READ, name: 'readModelApp', op: () => 'app.read',
    hand: ([sdk, options = {}, deps = {}], h) => {
      h.object(sdk, 'sdk');
      if (options) h.object(options.genpage, 'options.genpage');
      return [sdk, options, h.bag(deps || {}, 'deps')];
    },
  }],
  // The SDK core the engine's sdk port is handed (ports/sdk.js; scripts/host/node-command-run.js vendoredSdk): the engine's own
  // composition (engine/compat/sdk-v1-over-v2.js) makes its families and per-session views from these exports when a read opens its
  // session, inside the read. That is the host's SDK making a port, as makeDownloadSdk did before the read for the older route — so
  // these calls are host work, and any other export of the bundle the read reaches is still counted.
  factories: {
    'scripts/vendor/cds-maker-sdk.v2.core.cjs': [
      'createAppSettingsApi', 'createConnectivityApi', 'createDiscoveryApi', 'createInspectionApi', 'createPromotionApi', 'createRecordsApi',
      'createSchemaApi', 'createSecurityApi', 'createSolutionsApi', 'createWebResourcesApi', 'withSessionTransport', 'withTransport',
    ],
  },
  // The shape read-closure-baseline.js reads: the read's runs, calls and first loads.
  collect: ({ runs, ops }) => ({ runs: runs['app.read'] || 0, calls: (ops['app.read'] || {}).calls || {}, loaded: (ops['app.read'] || {}).loaded || [] }),
};

// One recorder per process, even if the file is required twice (a preload and a test that requires it).
if (!globalThis[KEY]) {
  const recorder = createRecorder(READ_PROFILE);
  globalThis[KEY] = { ...recorder, wrapRead: (readModelApp) => recorder.entry('engine/read/model-app.js#readModelApp', readModelApp) };
}
module.exports = globalThis[KEY];