'use strict'; // @test area=hosts layer=unit kind=behaviour
// The ports of the workspace-state modules (scripts/lib/state/*.js), run against both implementations: Node's
// (scripts/host/node/state-files.js, state-locks.js, through the one factory scripts/host/node/ports.js) and the in-memory one. The
// contract itself is helpers/state-ports-contract.js, so any other implementation can run it the same way.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { scanSource } = require('./helpers/architecture.js');
const { stateFilesContract, stateLocksContract, stateModulesContract } = require('./helpers/state-ports-contract.js');
const { createMemoryStatePorts } = require('./helpers/memory-state-ports.js');
const { nodePorts } = require('../host/node/ports.js');

const nodeMake = () => {
  const root = makeTempDir('state-ports-');
  const ports = nodePorts();
  // The atomic replace publishes with one rename (lib/apply-snapshot-store.js writeFileAtomic): failing that rename once with EIO —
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

const STATE_DIR = path.join(__dirname, '..', 'lib', 'state');
const ENGINE_DIR = path.join(__dirname, '..', '..', 'engine');
const stateFiles = () => fs.readdirSync(STATE_DIR).filter((n) => n.endsWith('.js')).sort();

// Until the engine's file rule covers them (they move to engine/state/), the state modules are held to its core here, with the scanner
// that rule uses (helpers/architecture.js): they reach the world only through the ports they are given — no `process`, no clock or
// randomness of their own, no global a bare V8 host lacks, no dynamic code — and require only one another and the engine.
test('the state modules read no process, clock, randomness or host global of their own, and require only state and engine files', () => {
  const found = [];
  for (const name of stateFiles()) {
    const facts = scanSource(fs.readFileSync(path.join(STATE_DIR, name), 'utf8'));
    for (const key of ['dynamicRequires', 'processRefs', 'clockOrRandom', 'hostApis', 'dynamicCode', 'asyncLocalStorage', 'topLevelMutable', 'emptyTopLevelCollections']) {
      for (const fact of facts[key]) found.push(`${name}: ${key} ${JSON.stringify(fact)}`);
    }
    for (const { spec, line } of facts.requires) {
      const target = spec.startsWith('.') ? path.resolve(STATE_DIR, spec) : null;
      const inside = target && [STATE_DIR, ENGINE_DIR].some((dir) => !path.relative(dir, target).startsWith('..') && !path.isAbsolute(path.relative(dir, target)));
      if (!inside) found.push(`${name}:${line}: requires ${spec}`);
    }
  }
  assert.deepEqual(found, []);
});

// The same, proven by loading them: in a fresh process whose module loader refuses every Node built-in, each state module (and so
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
  const run = spawnSync(process.execPath, ['-e', script, JSON.stringify(stateFiles().map((n) => path.join(STATE_DIR, n)))], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), []);
});
