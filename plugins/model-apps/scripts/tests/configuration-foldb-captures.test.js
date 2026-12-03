'use strict'; // @test area=build layer=root kind=transition
// What the protected configuration write modules (lib/configuration-protected.js, -value-entrance.js, -build.js, -create-writer.js,
// -create-guard.js and declared-configuration-io.js) take from the modules they use, and when: an export replaced in a module they
// require (their own old paths among them) reaches a build or does not, read at the call or taken at the load, called on the module
// or on nothing, with how many arguments; and the Node globals they reach (URL, setTimeout), with how many arguments. (What the guards
// read from the workspace folder is pinned by what they answer, helpers/configuration-foldb-vectors.js: app-operation-lease.js watches
// node:fs itself, so a probe cannot stand in its place.) Pinned at the old paths against answers recorded from the code before it moved into the engine
// (fixtures/configuration-foldb-captures.json), in two moments, each in a process of its own (what a process took is fixed for the
// rest of it):
//   - load: every export of each module below is replaced the moment that module has loaded, before anything that requires it reads it;
//   - run: every one is replaced after every module of the routes has loaded, just before the first build.
// A replacement forwards to the export it replaced (a transparent proxy: same name, length, kind and members), so the build is the
// same build whichever is called, unless a module compares an export by identity. The probe reads which exports a build read off a
// module object while it ran (in the run moment only: in the load moment a module the build loads lazily reads its exports during the
// build, and when a module loads is not what is pinned), which replacements it called, on what and with how many arguments, and a hash
// of each scenario's records. The scenarios are helpers/configuration-foldb-vectors.js's: every protected pass, a value write lost,
// refused before it was carried out (400) or failed (500) and the next builds, the recovery command after three faults, and the restore of a download.
//
// CONFIGURATION_FOLDB_CAPTURES_RECORD=1 rewrites the fixture; only ever from the code the pins are meant to hold.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const FIXTURE = path.join(__dirname, 'fixtures', 'configuration-foldb-captures.json');
const RECORD = process.env.CONFIGURATION_FOLDB_CAPTURES_RECORD === '1';

// The modules whose exports the protected configuration write modules use, and those modules' own old paths (plugin-relative).
const LIBRARY = [
  'scripts/lib/configuration-create-bindings', 'scripts/lib/configuration-artifacts', 'scripts/lib/managed-create-context', 'scripts/lib/managed-bindings',
  'scripts/lib/configuration-transport', 'scripts/lib/workspace-configuration-memory', 'scripts/lib/configuration-protected-sets',
  'scripts/lib/configuration-create-plan', 'scripts/lib/configuration-create-state', 'scripts/lib/configuration-create-bridge', 'scripts/lib/entity-provision',
  'scripts/lib/retry-policy', 'scripts/lib/configuration-body-creates', 'scripts/lib/configuration-create-recovery', 'scripts/lib/page-bindings',
  'scripts/lib/declared-form-io', 'scripts/lib/managed-restore-report', 'scripts/lib/app-spec',
  'engine/contract/declared-reconcile', 'engine/support/unsynced-edits', 'engine/managed/system-solutions', 'engine/contract/app-unique-name',
  'engine/features/pages/page-binding-targets',
  'scripts/lib/configuration-protected', 'scripts/lib/configuration-value-entrance', 'scripts/lib/configuration-build', 'scripts/lib/configuration-create-writer',
  'scripts/lib/configuration-create-guard', 'scripts/lib/declared-configuration-io',
];

function probe(moment) {
  const source = `
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const crypto = require('node:crypto');
    const Module = require('node:module');
    const LIBRARY = ${JSON.stringify(LIBRARY)};
    const file = (name) => path.join(process.cwd(), ...name.split('/')) + '.js';
    const files = new Map(LIBRARY.map((name) => [file(name), name]));
    let open = false;
    const reads = new Set();
    const calls = new Set();
    const locked = new Set();
    const receiver = (self, exports) => (self === exports ? 'module' : self === undefined ? 'none' : 'other');
    function wrap(label, fn, exports) {
      const proxy = new Proxy(fn, {
        apply(target, self, args) { if (open) calls.add(label + ' on ' + receiver(self, exports) + ' args ' + args.length); return Reflect.apply(target, self, args); },
        construct(target, args, newTarget) { if (open) calls.add(label + ' new args ' + args.length); return Reflect.construct(target, args, newTarget === proxy ? target : newTarget); },
      });
      return proxy;
    }
    function replace(name, exports) {
      for (const key of Object.keys(exports)) {
        const d = Object.getOwnPropertyDescriptor(exports, key);
        if (!d.configurable || !('value' in d)) { locked.add(name + '.' + key); continue; }
        let current = typeof d.value !== 'function' ? d.value : wrap(name + '.' + key, d.value, exports);
        Object.defineProperty(exports, key, { configurable: true, enumerable: d.enumerable,
          get() { if (open) reads.add(name + '.' + key); return current; },
          set(v) { current = v; } });
      }
    }
    if (${JSON.stringify(moment)} === 'load') {
      const compile = Module.prototype._compile;
      Module.prototype._compile = function _compile(...args) {
        const out = compile.apply(this, args);
        if (files.has(this.filename)) replace(files.get(this.filename), this.exports);
        return out;
      };
    }
    const V = require('./scripts/tests/helpers/configuration-fold-vectors.js');
    const W = require('./scripts/tests/helpers/configuration-foldb-vectors.js');
    if (${JSON.stringify(moment)} === 'run') {
      for (const name of LIBRARY) require(file(name));
      require('./scripts/configuration-recovery.js');
      for (const name of LIBRARY) replace(name, require(file(name)));
    }
    // The globals are replaced in both moments before the first build: the modules read them at each use.
    const restore = V.fastTimers();
    globalThis.URL = wrap('global.URL', globalThis.URL, globalThis);
    globalThis.setTimeout = wrap('global.setTimeout', globalThis.setTimeout, globalThis);
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'configuration-foldb-captures-'));
    const env = () => {
      const caseDir = fs.mkdtempSync(path.join(tmpRoot, 'case-'));
      return { makeTemp: (prefix) => fs.mkdtempSync(path.join(caseDir, prefix)), norm: W.caseNorm([caseDir]) };
    };
    const hash = (v) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);
    (async () => {
      const outcomes = {};
      open = true;
      for (const [scenario, run] of Object.entries(W.PROTECTED_SCENARIOS)) outcomes[scenario] = hash((await run(env())).runs);
      for (const kind of ['lost', '400', '500']) outcomes[kind + '@2'] = hash((await W.protectedFaultCase(env(), kind, 2)).runs);
      for (const [kind, at, resolution] of [['lost', 2, 'accept-current'], ['lost', 4, 'defer'], ['500', 3, 'accept-current']]) {
        outcomes[kind + '@' + at + ':' + resolution] = hash((await W.recoveryCase(env(), kind, at, resolution)).record);
      }
      outcomes.restore = hash((await W.restoreCase(env())).runs);
      open = false;
      return { reads: [...reads].sort(), calls: [...calls].sort(), locked: [...locked].sort(), outcomes };
    })().then((out) => {
      restore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      process.stdout.write(JSON.stringify(out));
    }, (e) => { process.stderr.write(String(e && e.stack)); process.exit(1); });
  `;
  const r = spawnSync(process.execPath, ['-e', source], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('the protected configuration write modules take what they took, at the moment they took it, on the same receiver, with as many arguments', () => {
  const answers = { load: probe('load'), run: probe('run') };
  delete answers.load.reads;
  if (RECORD) {
    fs.writeFileSync(FIXTURE, `${JSON.stringify(answers, null, 2)}\n`);
    return;
  }
  const recorded = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  for (const moment of ['load', 'run']) {
    for (const part of moment === 'run' ? ['reads', 'calls', 'locked', 'outcomes'] : ['calls', 'locked', 'outcomes']) assert.deepEqual(answers[moment][part], recorded[moment][part], `${moment} ${part}`);
  }
});
