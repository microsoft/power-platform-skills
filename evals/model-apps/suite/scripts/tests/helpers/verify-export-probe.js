'use strict';
// Preloaded (through a one-line scenario file, `--require`) into the verify command line that helpers/memory-budget.js runs, to
// change what verify-model-app.js publishes as `module.exports.verifyDeployment` around the verify host, and to record what the
// host did with it. The command's own check is handed to the host once, by the entry itself; the host must neither recognise
// nor call the check by reading that public export, so every state below leaves the command's requests, output and exit as they
// are with the export untouched, and the record shows the export was never read and a replacement never called.
//   replaced-before / deleted-before   the export is a non-function, or gone, before the engine is made
//   replaced-after / deleted-after     the same after the engine is made, before its run
//   callable-after                     a function of the probe's own replaces it after the engine is made
//   getter-genuine / getter-throws     a getter that returns the genuine check, or throws, from before the engine is made
//   second                             a second module hands the host a function of its own (published as the export, and through
//                                      every channel the host offers): it must be handed a writable copy, never the frozen spec
// The record ({ getterReads, replacementCalls, secondFrozen }) is written to `outFile` as it changes.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const HOST = path.join(PLUGIN_ROOT, 'scripts', 'host', 'engine-node-core.js');

module.exports = function install(scenario, outFile) {
  const record = { getterReads: 0, replacementCalls: 0, secondFrozen: [] };
  const save = () => fs.writeFileSync(outFile, JSON.stringify(record));
  save();
  // The host is patched as the entry first requires it, never loaded here: a module's require.main is fixed when the module loads,
  // and a module first loaded from a preload has none. `entry` is the module that required it: verify-model-app.js.
  const load = Module._load;
  Module._load = function loadAndPatch(request, parent, ...more) {
    const loaded = load.call(this, request, parent, ...more);
    if (parent && parent.filename && path.resolve(path.dirname(parent.filename), request) === HOST) {
      Module._load = load;
      patch(loaded, parent);
    }
    return loaded;
  };

  function patch(core, entry) {
    const make = core.createNodeVerifyEngine;
    // The entry takes createNodeVerifyEngine from the host's exports as that require returns, so it takes this one.
    core.createNodeVerifyEngine = function createNodeVerifyEngine(options, ...rest) {
      const published = entry.exports;
      const genuine = published.verifyDeployment;
      if (scenario === 'replaced-before') published.verifyDeployment = 42;
      if (scenario === 'deleted-before') delete published.verifyDeployment;
      if (scenario === 'getter-genuine' || scenario === 'getter-throws') {
        Object.defineProperty(published, 'verifyDeployment', {
          configurable: true,
          enumerable: true,
          get() {
            record.getterReads += 1;
            save();
            if (scenario === 'getter-throws') throw new Error('verify-export-probe: the export was read');
            return genuine;
          },
        });
      }
      const engine = make.call(this, options, ...rest);
      const run = async (request, runOptions) => {
        if (scenario === 'replaced-after') published.verifyDeployment = 42;
        if (scenario === 'deleted-after') delete published.verifyDeployment;
        if (scenario === 'callable-after') {
          published.verifyDeployment = (args, context) => {
            record.replacementCalls += 1;
            save();
            return genuine(args, context);
          };
        }
        if (scenario === 'second') {
          // The command hands its request in a holder the host opens once, at the call (heldRequest): each run here is handed the request
          // as the host encodes it, the spec in its place, so the command's own run below reads what it would have.
          request = core.encodeRequest(request);
          // The second module's function is both what it hands as the check and the member the run hands the spec (the comparison
          // pass, engine/verify/verify-run.js), over members that open nothing: it sends nothing, and only what it is handed is recorded.
          const own = (spec) => {
            record.secondFrozen.push(Object.isFrozen(spec) || Object.isFrozen(spec.app));
            save();
            return { ok: true, app: spec.app };
          };
          published.verifyDeployment = own;
          const { memoryVerifyEnvironment } = require('../../../engine/tests/helpers/verify-environment.js');
          const secondOptions = { env: options.env, pluginVersion: options.pluginVersion, environment: memoryVerifyEnvironment({ verifySpec: own }) };
          const channels = [make(secondOptions, own)];
          if (typeof core.ownVerifyCheck === 'function') channels.push(make(secondOptions, core.ownVerifyCheck(entry, own)));
          for (const second of channels) await second.run(request);
          published.verifyDeployment = genuine;
        }
        return engine.run(request, runOptions);
      };
      return Object.create(engine, { run: { value: run } });
    };
  }
};
