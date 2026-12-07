'use strict';
// An engine folder whose operation registry lists every operation in engine/operations/catalog/*.json, for the tests of an
// operation that is declared in the catalogue but not yet in the generated lists (engine/operations/index.js,
// engine/contract/request-operations.js, the operation rows of engine/profiles/*.json). Those lists are regenerated from the
// catalogue with `node scripts/tests/helpers/operations-catalog.js --write`; a tree in which they are current is used as it is.
// Otherwise the engine folder (without its tests) is copied under a fresh temporary directory and the lists are generated THERE,
// by the same generator, so the test runs the engine exactly as it runs once the lists are regenerated — and the tree is left as it is.
//
//   const { engineDir, engine } = registeredEngine();          // engine = require(<engineDir>/index.js)
//   registeredEngine({ plant: { 'operations/x.js': '…', 'operations/catalog/x.json': '…' } })   // files added before generating
//
// A `plant` always takes a copy, so a deliberate violation never touches the tree.
const { PLUGIN_ROOT: MODEL_APPS_PLUGIN_ROOT } = require('../../../scripts/tests/helpers/plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const catalog = require('../../../scripts/tests/helpers/operations-catalog.js');
const { makeTempDir } = require('../../../scripts/tests/helpers/temp-dirs.js');

const PLUGIN_ROOT = path.resolve(MODEL_APPS_PLUGIN_ROOT);
const ENGINE = path.join(MODEL_APPS_PLUGIN_ROOT, 'engine');

function registeredEngine({ plant = null } = {}) {
  if (!plant && catalog.stale(PLUGIN_ROOT).length === 0) return { engineDir: ENGINE, engine: require(path.join(ENGINE, 'index.js')) };
  const root = makeTempDir('registered-engine-');
  fs.cpSync(ENGINE, path.join(root, 'engine'), { recursive: true, filter: (src) => path.relative(ENGINE, src).split(path.sep)[0] !== 'tests' });
  for (const [file, text] of Object.entries(plant || {})) fs.writeFileSync(path.join(root, 'engine', ...file.split('/')), text);
  catalog.write(root);
  const engineDir = path.join(root, 'engine');
  return { engineDir, engine: require(path.join(engineDir, 'index.js')) };
}

module.exports = { registeredEngine };
