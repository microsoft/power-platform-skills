'use strict';
// TEST CODE. `--require`d into a child process that runs the build command line (scripts/build-model-app.js) on the old route seam
// (helpers/old-route-seam.js): the route-oracle recorder's set-up builds and the tests that run the command line over it. It targets one
// import only: the build entry's own `require('./host/build-host-select.js')`, as Node loads it and before the entry destructures it. That
// import is handed the host choice module with every export its own and `buildHostOf` the seam's (old-route-seam.js seamBuildHostOf). Nothing else is touched:
// no other module, no other importer of the module, no root, auth, transport, answer or option, and nothing is written or printed. No
// environment variable is read or set; the child is given this file in its own argv, never through NODE_OPTIONS, so nothing the build
// starts inherits it.
const path = require('node:path');
const Module = require('node:module');
const { seamBuildHostOf } = require('./old-route-seam.js');

const SELECTOR_REQUEST = './host/build-host-select.js';
const isBuildEntry = (file) => typeof file === 'string' && path.basename(file) === 'build-model-app.js' && path.basename(path.dirname(file)) === 'scripts';

const load = Module._load;
Module._load = function oldRouteSeamLoad(request, parent, isMain) {
  const exported = load.apply(this, arguments);
  if (request !== SELECTOR_REQUEST || !parent || !isBuildEntry(parent.filename)) return exported;
  // The entry's sibling module, and no look-alike: the request is resolved exactly as Node resolved it for the entry.
  if (Module._resolveFilename(request, parent, isMain) !== path.join(path.dirname(parent.filename), 'host', 'build-host-select.js')) return exported;
  return { ...exported, buildHostOf: seamBuildHostOf(exported) };
};