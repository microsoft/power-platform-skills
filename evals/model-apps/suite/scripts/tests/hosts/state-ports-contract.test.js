'use strict'; // @test area=hosts layer=unit kind=behaviour
// The ports of the workspace-state modules (engine/state/*.js and the feature halves), run against both implementations: Node's
// (scripts/host/node/state-files.js, state-locks.js, through the one factory scripts/host/node/ports.js) and the in-memory one. The
// contract itself is helpers/state-ports-contract.js, so any other implementation can run it the same way.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { stateFilesContract, stateLocksContract, stateModulesContract } = require('../helpers/state-ports-contract.js');
const { createMemoryStatePorts } = require('../helpers/memory-state-ports.js');
const { nodePorts } = require('../../../../../../plugins/model-apps/scripts/host/node/ports.js');

const nodeMake = () => {
  const root = makeTempDir('state-ports-');
  const ports = nodePorts();
  // The atomic replace publishes with one rename (host/apply-snapshot-store.js writeFileAtomic): failing that rename once with EIO —
  // a code the Windows sharing-violation retry does not take — is the replace stopped at its last step. The files port reaches
  // `fs.renameSync` at call time, so replacing the method on the module object is what it calls.
  const interruptNextWrite = () => {
    const rename = fs.renameSync;
    fs.renameSync = () => {
      fs.renameSync = rename;
      throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO', syscall: 'rename' });
    };
  };
  return { files: ports.files, locks: ports.locks, root, ports, interruptNextWrite };
};

stateFilesContract(test, 'node files', nodeMake);
stateLocksContract(test, 'node locks', nodeMake);
stateModulesContract(test, 'node state modules', nodeMake);
stateFilesContract(test, 'memory files', () => createMemoryStatePorts());
stateLocksContract(test, 'memory locks', () => createMemoryStatePorts());
stateModulesContract(test, 'memory state modules', () => createMemoryStatePorts());

// The state modules' logic, now under engine/ (the engine's file rule, checked by the architecture tests, holds them to its core: no
// `process`, no clock or randomness of their own, no host global, require only the engine).
const ENGINE_DIR = path.join(PLUGIN_ROOT, 'engine');
const STATE_MODULES = [
  'state/apply-snapshot.js', 'state/attempt-state.js', 'state/build-journal.js', 'state/dashboard-creation-records.js',
  'state/deployed-baseline.js', 'state/genpage-base.js', 'state/hashing.js', 'state/page-ownership-records.js',
  'state/page-publish-records.js', 'state/record-lease.js', 'state/web-resource-records.js', 'state/workspace-binding.js',
  'state/workspace-manifest.js', 'features/views/default-view-holds.js', 'features/pages/page-turn-intent.js',
  'features/pages/page-turn-store.js',
].map((name) => path.join(ENGINE_DIR, ...name.split('/')));

// Proven by loading them: in a fresh process whose module loader refuses every Node built-in, each state module (and so
// everything it pulls in) loads.
test('each state module loads in a process that refuses every Node built-in', () => {
  const script = `
    const Module = require('node:module');
    const load = Module._load;
    Module._load = function (request, parent, isMain) {
      if (Module.isBuiltin(request)) throw new Error('a Node built-in was required: ' + request + ' from ' + (parent && parent.filename));
      return load.apply(this, arguments);
    };
    const failed = [];
    for (const file of JSON.parse(process.argv[1])) {
      try { require(file); } catch (e) { failed.push(file + ': ' + e.message); }
    }
    process.stdout.write(JSON.stringify(failed));
  `;
  const run = spawnSync(process.execPath, ['-e', script, JSON.stringify(STATE_MODULES)], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), []);
});
