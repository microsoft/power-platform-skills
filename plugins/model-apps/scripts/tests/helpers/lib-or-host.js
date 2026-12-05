'use strict';
// The Node composition that lived in scripts/lib/ moves to scripts/host/ one batch at a time (each move is recorded under
// scripts/tests/fold-moves/). A test that names such a module by its bare name — to load it, to drop it from require.cache,
// or to hand its path to a child process — finds it in whichever of the two folders holds it now, so the test does not
// change again with each batch and keeps the labels it recorded.
const fs = require('node:fs');
const path = require('node:path');

const SCRIPTS = path.resolve(__dirname, '..', '..');

// 'creates-stable-build' or 'creates-stable-build.js' -> <scripts>/lib/creates-stable-build.js while it is there, else <scripts>/host/….
function libOrHost(name, scripts = SCRIPTS) {
  const file = name.endsWith('.js') ? name : `${name}.js`;
  const lib = path.join(scripts, 'lib', file);
  return fs.existsSync(lib) ? lib : path.join(scripts, 'host', file);
}

module.exports = { libOrHost };
