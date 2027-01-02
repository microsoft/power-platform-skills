'use strict'; // @test area=build layer=unit kind=behaviour
// The protected configuration write modules the engine now holds (engine/features/configuration/: the value entrance, the create
// writer, the create receipt guard, the configuration runtime and protected configuration; engine/managed/: the managed configuration
// restore) reach no Node global. Two proofs:
//
// - Each module loads in a bare V8 context (engine/tests/helpers/bare-vm.js: no Node built-in, no require outside engine/) and
//   exports there what it exports on Node, by name, type and arity.
// - The protected configuration pin files run again, unchanged, over these modules — and the configuration modules they call —
//   loaded with every global a fresh V8 context lacks shadowed (helpers/bare-engine-swap.js), and pass. They compare against answers
//   recorded from the code before it moved. The pin files are run in three groups, a child process each, so no child runs long
//   (helpers/configuration-foldb-bare.js SUITE_GROUPS): this file the pins (every export's shape and answers; each kind planned and
//   applied: created, adopted, updated, unchanged, refused; the requests with their bodies' hashes and the files each step leaves; a
//   planted protected value seen nowhere) and the host-port refusals, and checks that the groups together name every pin file;
//   configuration-foldb-bare-v8-faults.test.js the fault pins (a lost answer, 400, 401, 412, 429 and 500 at each protected write in
//   turn, then the rerun); configuration-foldb-bare-v8-recovery.test.js the recovery pins (inspect, accept, complete, cancel and
//   defer after a fault at each write).
//
// configuration-foldb-bare-v8-mutants.test.js shows the swap is what these ran over.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadBare } = require('../../../engine/tests/helpers/bare-vm.js');
const { MOVED, bareGroupProof } = require('../helpers/configuration-foldb-bare.js');

const ROOT = path.resolve(PLUGIN_ROOT);

const shapes = (exports) => Object.keys(exports).sort().map((k) => [k, typeof exports[k], typeof exports[k] === 'function' ? exports[k].length : null]);

test('every moved protected configuration module loads in a bare V8 context and exports what it exports on Node', () => {
  const { exports } = loadBare(Object.fromEntries(MOVED.map((rel) => [rel, rel])));
  for (const rel of MOVED) {
    assert.equal(JSON.stringify(shapes(exports[rel])), JSON.stringify(shapes(require(path.join(PLUGIN_ROOT, 'engine', rel)))), rel);
  }
});

bareGroupProof('pins', { coverage: true });
