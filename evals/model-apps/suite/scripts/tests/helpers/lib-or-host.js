'use strict';
// The Node composition that lived in scripts/lib/ moved to scripts/host/ (helpers/module-history.js records each move). A test
// that names such a module by its bare name — to load it, to drop it from require.cache, or to hand its path to a child
// process — finds it in whichever of the two folders holds it now, so it keeps the labels it recorded.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');

const SCRIPTS = path.resolve(PLUGIN_ROOT, 'scripts');

// 'creates-stable-build' or 'creates-stable-build.js' -> <scripts>/lib/creates-stable-build.js while it is there, else <scripts>/host/….
function libOrHost(name, scripts = SCRIPTS) {
  const file = name.endsWith('.js') ? name : `${name}.js`;
  const lib = path.join(scripts, 'lib', file);
  return fs.existsSync(lib) ? lib : path.join(scripts, 'host', file);
}

module.exports = { libOrHost };
