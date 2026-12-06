'use strict';
// Loaded with --require into a measured command line (memory-budget.test.js, through measure()'s `nodeFlags`): while the stock files
// port checks the spec's app sources — that is, while the operation runs on the engine's copy — it collects garbage and prints the
// live heap, and the size of one more copy of the spec it was handed, to stderr as
//   memory-port-probe <live bytes> <one copy's bytes>
// then checks the sources as it would have. The port reaches host/content-hash.js through require() at each call
// (host/engine-node-core.js NODE_CAPABILITIES.files), so replacing the export here is what it calls; nothing it returns changes.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const path = require('node:path');
const v8 = require('node:v8');
const vm = require('node:vm');

v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc');
const live = () => { gc(); gc(); return process.memoryUsage().heapUsed; };
const hash = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'content-hash.js'));
const own = hash.appSourceFileErrors;
hash.appSourceFileErrors = function appSourceFileErrors(spec, appDir) {
  const held = live();
  let copy = structuredClone(spec);
  const one = live() - held;
  copy = null;
  process.stderr.write(`memory-port-probe ${held} ${one}\n`);
  return own.call(this, spec, appDir);
};
