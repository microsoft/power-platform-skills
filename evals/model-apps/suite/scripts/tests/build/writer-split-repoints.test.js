'use strict'; // @test area=build layer=unit kind=guard
// Several build-writer parts take names from a module that was split into an engine half and a Node binding (the binding keeps the old
// library path for its other callers). A part takes a name from the engine half directly only where the binding hands on the engine's
// OWN function: the binding wraps some of its exports (a default clock, sleep or stderr; a URL parser bound to Node), and a part that took
// one of those from the engine instead would lose the default the library route relies on. This pins each such name to the binding's
// export by identity, so a binding that starts wrapping one of them fails here instead of silently changing what the build does.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PLUGIN = path.join(PLUGIN_ROOT);
// engine half (plugin-relative) → its Node binding at the old library path.
const SPLITS = {
  'engine/features/tables/entity-provision.js': 'scripts/host/entity-provision.js',
  'engine/contract/command-state-contract.js': 'scripts/host/command-state-contract.js',
  'engine/contract/form-layout-reconcile.js': 'scripts/host/form-layout-reconcile.js',
};
// The parts are looked up in both writer folders, since a part moves from the library to the engine when its gates are in.
const WRITER_DIRS = ['scripts/host/build-writer', 'engine/build/writer'];
const PARTS = ['forms.js', 'views.js', 'plan.js', 'run-artifacts.js', 'publication.js', 'run-form-retirement.js', 'run-publish-app.js'];

function partFile(name) {
  const found = WRITER_DIRS.map((dir) => path.join(PLUGIN, ...dir.split('/'), name)).filter((file) => fs.existsSync(file));
  assert.equal(found.length, 1, `${name}: expected in exactly one writer folder, found ${found.length}`);
  return found[0];
}

// The require shape these parts use, single- or multi-line:
//   const { requireSuccessfulPush } = require('../../../engine/features/tables/entity-provision.js');
//   const {\n  findExistingTable,\n  findExistingColumns,\n} = require('../../../engine/features/tables/entity-provision.js');
// A renamed binding (`{ a: b }`) is read by its source name `a`.
function splitImports(file) {
  const src = fs.readFileSync(file, 'utf8');
  const out = [];
  for (const m of src.matchAll(/const\s*\{([^}]*)\}\s*=\s*require\(\s*'([^']+)'\s*\)/g)) {
    const target = path.relative(PLUGIN, path.resolve(path.dirname(file), m[2])).split(path.sep).join('/');
    if (!SPLITS[target]) continue;
    const names = m[1].split(',').map((s) => s.split(':')[0].trim()).filter(Boolean);
    out.push({ target, names });
  }
  return out;
}

test('a writer part takes from a split module\'s engine half only the names its Node binding hands on unwrapped', () => {
  let checked = 0;
  for (const part of PARTS) {
    for (const { target, names } of splitImports(partFile(part))) {
      const engine = require(path.join(PLUGIN, target));
      const binding = require(path.join(PLUGIN, SPLITS[target]));
      for (const name of names) {
        assert.equal(typeof engine[name], 'function', `${part}: ${name} is not exported by ${target}`);
        assert.ok(engine[name] === binding[name], `${part}: ${name} from ${target} is not the export of ${SPLITS[target]} (the binding wraps it)`);
        checked += 1;
      }
    }
  }
  // forms 1, views 1, run-artifacts 1, plan 6, publication 2 + 2, run-form-retirement 1, run-publish-app 1: an empty scan would prove nothing.
  assert.equal(checked, 15);
});
