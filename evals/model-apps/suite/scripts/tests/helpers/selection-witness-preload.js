'use strict';
// `--require`d into a child that runs the build command line, to see which build host the product's own selection chose and whether the
// process read any build-route environment variable. It is passive: it chooses nothing and hands every answer back unchanged.
//
// THE SELECTION. engine/build/host-select.js buildHostOf is wrapped as the module loads, before build-model-app.js destructures it; the
// wrapper notes whether a host was named and what the real selection chose (or the code it threw). What it chose is read off the host it
// returned: the selection is handed host factories that note what each made, and the route is the one whose host came back ('other' when
// none did) — never assumed, so a selection that picked the plan host for an apply is seen as one.
//
// THE READS. process.env is swapped for a view of itself that counts every look-up (get, `in`, descriptor) of a name containing
// `BUILD_ROUTE`, whoever makes it; every other name is answered as before.
//
// At exit it writes the file SELECTION_WITNESS_LOG names (read once, here, before the swap), e.g.
//   { "selections": [{ "named": false, "route": "engine" }], "routeReads": [] }
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const out = process.env.SELECTION_WITNESS_LOG;
if (!out) throw new Error('selection-witness-preload: set SELECTION_WITNESS_LOG');

const selections = [];
const routeReads = [];
const noted = (key) => { if (typeof key === 'string' && key.includes('BUILD_ROUTE')) routeReads.push(key); };
// Listing the whole environment (Object.keys, as host/process-runner.js does to find PATH without regard to case) asks for each name's
// descriptor in turn; that is not a look-up of the name, so a descriptor asked for by a listing is not counted. Node 20 and 22 name the frame
// `Function.keys (<anonymous>)`, Node 24 and later `Object.keys (<anonymous>)`.
const ENUMERATING = /^\s*at (?:Object|Function)\.(keys|entries|values|getOwnPropertyDescriptors) \(/;
// Nor is copying the whole environment for a program of Windows (host/process-runner.js withPathFirst: `{ ...env }`, for the whoami an apply starts
// beside its sign-in), which reads every name there is and looks at none.
const COPYING = /^\s*at withPathFirst \(/;
const caller = () => new Error().stack.split('\n')[3] || '';
const real = process.env;
process.env = new Proxy(real, {
  get(t, key) { if (!COPYING.test(caller())) noted(key); return Reflect.get(t, key); },
  has(t, key) { noted(key); return Reflect.has(t, key); },
  getOwnPropertyDescriptor(t, key) { const from = caller(); if (!ENUMERATING.test(from) && !COPYING.test(from)) noted(key); return Reflect.getOwnPropertyDescriptor(t, key); },
});

const SELECTOR = path.resolve(PLUGIN_ROOT, 'engine', 'build', 'host-select.js');
const fold = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const load = Module._load;
let wrapped = false;
Module._load = function witnessedLoad(request, parent, isMain) {
  const exported = load.apply(this, arguments);
  if (wrapped || !exported || typeof exported.buildHostOf !== 'function') return exported;
  if (fold(Module._resolveFilename(request, parent, isMain)) !== fold(SELECTOR)) return exported;
  wrapped = true;
  const select = exported.buildHostOf;
  exported.buildHostOf = function witnessedSelect(input, hosts) {
    const named = Object.prototype.hasOwnProperty.call(input, 'host');
    const made = [];
    const noting = Object.fromEntries(Object.entries(hosts).map(([name, make]) => [name, (...args) => { const h = make(...args); made.push([name, h]); return h; }]));
    try {
      const host = select.call(this, input, noting);
      const chose = made.find(([, h]) => h === host);
      selections.push({ named, route: chose ? chose[0] : 'other' });
      return host;
    } catch (error) {
      selections.push({ named, route: { threw: (error && error.code) || null } });
      throw error;
    }
  };
  return exported;
};

process.on('exit', () => fs.writeFileSync(out, JSON.stringify({ selections, routeReads })));
