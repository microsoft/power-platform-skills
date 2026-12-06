'use strict';
// The apply's capture table, observed (record-apply-pins.js `captures`): loaded with --require into a route-oracle child that runs
// the build's command line, ahead of the entry. Every function a listed module exports is replaced by a passive wrapper that notes
// its name, the phase it was installed in and its receiver, then calls through: `import` is installed here, before the entry loads;
// `guard` is installed again at the first configuration create guard, so a row of that phase is a member the entry reads at the
// moment it calls it (a late read), and an `import` row after the guard is one it captured earlier. Accessors (a lazy export) are
// left alone. The table goes to a sidecar beside the run's events file, outside the run folder the recording lists.
//
// Beside it, `handed`: the function the entry hands on to the two calls that take one of its own exports (the build to the changed-only
// flow, the discovery read to the engine's build deps) — whether it is that export itself, and its arity, at every call.

const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');

const OBSERVED = Object.freeze([
  'node:crypto',
  'host/app-operation-lease.js',
  'host/apply-snapshot-store.js',
  'host/configuration-create-guard.js',
  'host/deployed-baseline.js',
  'host/content-hash.js',
  'host/sdk-build.js',
  'host/node-transport.js',
  'host/dataverse-auth.js',
  'host/entity-provision.js',
  'host/build-journal.js',
  'host/publication-barrier.js',
  'host/genpage-sdk.js',
  'host/verify-spec.js',
  'host/engine-build-deps.js',
  'host/changed-only-flow.js',
  'host/creates-passthrough.js',
  'list-connections.js',
  'lib/telemetry/skill-completed.js',
  'host/workspace-binding.js',
  'host/keep-primary.js',
  'host/build-root.js',
  'host/build-root-leases.js',
  '../engine/build/apply-lease-ports.js',
  'host/build-create-drivers.js',
  'host/build-protected-hookup.js',
]);
const CRYPTO = ['randomUUID', 'randomBytes', 'createHash'];
const HANDED = Object.freeze({
  'host/engine-build-deps.js#engineBuildDeps': ['discoverOpDiffState', (a) => a[2] && a[2].discoverOpDiffState],
  'host/changed-only-flow.js#runChangedOnlyApply': ['buildModelApp', (a) => a[0] && a[0].deps && a[0].deps.buildModelApp],
});

const config = global.__modelAppsRouteOracleConfig || {};
const scripts = path.join(config.pluginDir || path.resolve(PLUGIN_ROOT), 'scripts');
const trace = [];
const handed = [];
const originals = new Map();
const load = (rel) => (rel.startsWith('node:') ? require(rel) : require(path.join(scripts, rel)));
const receiverOf = (self, mod) => (self === undefined ? 'bare' : self === mod ? 'module' : self === globalThis ? 'global' : typeof self);
let guarded = false;

function install(phase) {
  for (const rel of OBSERVED) {
    let mod;
    try { mod = load(rel); } catch { continue; }
    const names = rel === 'node:crypto' ? CRYPTO : Object.keys(mod);
    for (const name of names) {
      const d = Object.getOwnPropertyDescriptor(mod, name);
      if (!d || !('value' in d) || typeof d.value !== 'function' || (!d.writable && !d.configurable)) continue;
      const key = `${rel}#${name}`;
      if (!originals.has(key)) originals.set(key, d.value);
      const orig = originals.get(key);
      const wrapper = { [name]: function (...a) {
        trace.push([`${rel}#${name}`, phase, receiverOf(this, mod)]);
        if (name === 'assertConfigurationCreatesClear' && !guarded) { guarded = true; install('guard'); }
        if (HANDED[key]) {
          const [exported, pick] = HANDED[key];
          const fn = pick(a);
          handed.push([key, exported, fn === require(path.join(scripts, 'build-model-app.js'))[exported], typeof fn === 'function' ? fn.length : typeof fn]);
        }
        return new.target ? Reflect.construct(orig, a, new.target) : orig.apply(this, a);
      } }[name];
      if (d.writable) mod[name] = wrapper;
      else Object.defineProperty(mod, name, { value: wrapper, writable: false, configurable: true, enumerable: d.enumerable });
    }
  }
}

install('import');
process.on('exit', () => {
  if (!config.events) return;
  // Repeated rows in a row are one row with a count.
  const rows = [];
  for (const [name, phase, receiver] of trace) {
    const last = rows[rows.length - 1];
    if (last && last[0] === name && last[1] === phase && last[2] === receiver) last[3] += 1;
    else rows.push([name, phase, receiver, 1]);
  }
  fs.writeFileSync(path.join(path.dirname(config.events), 'apply-captures.json'), JSON.stringify(rows));
  fs.writeFileSync(path.join(path.dirname(config.events), 'apply-handed.json'), JSON.stringify(handed));
});
