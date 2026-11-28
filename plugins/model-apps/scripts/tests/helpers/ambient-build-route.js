'use strict';
// Today's (ambient) build route for a test that drives the build command over doubles of the ambient host's own edges: its captured
// client and transport, its SDKs or its build body, or that measures or records that route. The product has one route for a run that
// names no host (host/build-host-select.js: an apply without a push preview takes the engine, anything else the ambient host) and reads
// no setting, so such a test names the ambient host itself, exactly as a caller naming a host does: the REAL selector is presented the
// command's own input with an own `host` that is the ambient host the command hands it (`hosts.ambient`). Nothing is decided here and
// nothing is replaced: the selector's identity rule answers and its answer is handed back, the host, its root, auth and transport are the
// command's, and an input that already names a host is passed through untouched.
const path = require('node:path');

// The input as the selector is shown it: an own, read-only `host` (the ambient host) over the command's own input, every other read going
// to that input with the input itself as the receiver of its getters. A frozen or sealed input cannot be shown a new own property through
// a Proxy, so it is shown through an object that inherits from it instead.
function namingAmbient(input, hosts) {
  if (Object.prototype.hasOwnProperty.call(input, 'host')) return input;
  const host = hosts.ambient;
  if (!Object.isExtensible(input)) return Object.create(input, { host: { value: host, enumerable: true } });
  const own = { value: host, writable: false, enumerable: true, configurable: true };
  return new Proxy(input, {
    getOwnPropertyDescriptor: (t, key) => (key === 'host' ? own : Reflect.getOwnPropertyDescriptor(t, key)),
    has: (t, key) => key === 'host' || Reflect.has(t, key),
    get: (t, key) => (key === 'host' ? host : Reflect.get(t, key, t)),
    ownKeys: (t) => [...Reflect.ownKeys(t).filter((k) => k !== 'host'), 'host'],
  });
}

// The selector module as the build command requires it (`./host/build-host-select.js`), every export its own, with `selectBuildHost`
// shown the ambient host. Loaded on first use, so the preload below can share namingAmbient without loading the selector early.
function ambientSelector() {
  const select = require('../../host/build-host-select.js');
  return { ...select, selectBuildHost: (input, hosts) => select.selectBuildHost(namingAmbient(input, hosts), hosts) };
}

// The `requires` a loadCli of build-model-app.js is given to run on the ambient route.
const ambientBuildRequires = () => ({ './host/build-host-select.js': ambientSelector() });

// The `--require` preload a child that runs the build command line is given to run it on the ambient route (ambient-route-preload.js).
const AMBIENT_PRELOAD = path.join(__dirname, 'ambient-route-preload.js');

module.exports = { namingAmbient, ambientSelector, ambientBuildRequires, AMBIENT_PRELOAD };
