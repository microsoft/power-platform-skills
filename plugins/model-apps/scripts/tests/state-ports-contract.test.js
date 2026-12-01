'use strict'; // @test area=hosts layer=unit kind=behaviour
// The `files` and `locks` ports of the workspace-state modules (scripts/lib/state/*.js), run against both implementations: Node's
// (scripts/host/node/state-files.js, state-locks.js, through the one factory scripts/host/node/ports.js) and the in-memory one. The
// contract itself is helpers/state-ports-contract.js, so any other implementation can run it the same way.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { stateFilesContract, stateLocksContract } = require('./helpers/state-ports-contract.js');
const { createMemoryStatePorts } = require('./helpers/memory-state-ports.js');
const { nodePorts } = require('../host/node/ports.js');

const nodeMake = () => {
  // Each case its own folder under the system temp root, removed when the process ends: the contract writes nowhere else.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'state-ports-'));
  process.once('exit', () => { try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* best-effort */ } });
  const { files, locks } = nodePorts();
  return { files, locks, root };
};

stateFilesContract(test, 'node files', nodeMake);
stateLocksContract(test, 'node locks', nodeMake);
stateFilesContract(test, 'memory files', () => createMemoryStatePorts());
stateLocksContract(test, 'memory locks', () => createMemoryStatePorts());

// Until the engine's file rule covers them (they move to engine/state/), the state modules are held to its core here: they reach the
// world only through the ports they are given — no Node built-in, no `process`, no clock or randomness of their own.
test('the state modules require no Node built-in and read no process, clock or randomness of their own', () => {
  const dir = path.join(__dirname, '..', 'lib', 'state');
  const found = [];
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith('.js')).sort()) {
    const code = fs.readFileSync(path.join(dir, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    for (const [what, re] of [
      ['a Node built-in', /require\(\s*['"](node:[^'"]+|fs|path|os|crypto|child_process)['"]\s*\)/],
      ['process', /\bprocess\./],
      ['Buffer', /\bBuffer\b/],
      ['Date.now', /\bDate\.now\b/],
      ['new Date()', /new Date\(\s*\)/],
      ['Math.random', /\bMath\.random\b/],
      ['new URL', /\bnew URL\b/],
      ['a timer', /\b(setTimeout|setInterval|setImmediate)\b/],
    ]) if (re.test(code)) found.push(`${name}: ${what}`);
  }
  assert.deepEqual(found, []);
});
