'use strict';
// `--require`d into a child process that runs the build command line (scripts/build-model-app.js) as a recording or a measurement of
// today's (ambient) route: the route-oracle recordings of the build command, their set-up and chained builds, and the legacy drivers.
// It targets one import only: the build entry's own `require('./host/build-host-select.js')`, as Node loads it and before the entry
// destructures it. That import is handed the selector module with every export its own and `selectBuildHost` shown the ambient host the
// entry hands it (ambient-build-route.js namingAmbient), so the REAL selector makes the choice, by its identity rule for a named host.
// Nothing else is touched: no other module, no other importer of the selector, no host, root, auth, transport, answer or option, and
// nothing is written or printed. No environment variable is read or set; the child is given this file in its own argv, never through
// NODE_OPTIONS, so nothing the build starts inherits it.
const path = require('node:path');
const Module = require('node:module');
const { namingAmbient } = require('./ambient-build-route.js');

const SELECTOR_REQUEST = './host/build-host-select.js';
const isBuildEntry = (file) => typeof file === 'string' && path.basename(file) === 'build-model-app.js' && path.basename(path.dirname(file)) === 'scripts';

const load = Module._load;
Module._load = function ambientRouteLoad(request, parent, isMain) {
  const exported = load.apply(this, arguments);
  if (request !== SELECTOR_REQUEST || !parent || !isBuildEntry(parent.filename)) return exported;
  // The entry's sibling module, and no look-alike: the request is resolved exactly as Node resolved it for the entry.
  if (Module._resolveFilename(request, parent, isMain) !== path.join(path.dirname(parent.filename), 'host', 'build-host-select.js')) return exported;
  // The selector is looked up when the entry calls it, so a passive witness that wraps the module's own export still sees the call.
  return { ...exported, selectBuildHost: (input, hosts) => exported.selectBuildHost(namingAmbient(input, hosts), hosts) };
};
