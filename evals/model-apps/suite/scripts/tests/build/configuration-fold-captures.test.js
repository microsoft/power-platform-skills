'use strict'; // @test area=build layer=root kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// What the configuration plan and create modules take from the library modules they use, and when: an export replaced in a library
// module (the configuration modules' own old paths among them) reaches a build or does not, read at the call or taken at the load,
// called on the module or on nothing. Pinned at the old paths against answers recorded from the code before it moved into the engine
// (fixtures/configuration-fold-captures.json), in two moments, each in a process of its own (what a process took is fixed for the rest
// of it):
//   - load: every export of each library module below is replaced the moment that module has loaded, before anything that requires
//     it reads it;
//   - run: every one is replaced after every module of the routes has loaded, just before the first build.
// A replacement forwards to the export it replaced (a transparent proxy: same name, length, kind and members), so the build is the
// same build whichever is called, unless a module compares an export by identity; the probe reads which exports a build read off a
// module object while it ran (in the run moment only: in the load moment a module the build loads lazily reads its exports during the
// build, and when a module loads is not what is pinned), which replacements it called and on what, and a hash of each scenario's records.
//
// CONFIGURATION_FOLD_CAPTURES_RECORD=1 rewrites the fixture; only ever from the code the pins are meant to hold.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(PLUGIN_ROOT);
const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'configuration-fold-captures.json');
const RECORD = process.env.CONFIGURATION_FOLD_CAPTURES_RECORD === '1';

// The library modules whose exports the configuration modules use, and the configuration modules' own old paths.
const LIBRARY = ['cli-failure', 'connection-inventory-refusals', 'workspace-configuration-memory', 'creates-passthrough', 'configuration-body-creates',
  'configuration-create-state', 'configuration-transport', 'workflow-effect-context', 'managed-create-transport', 'managed-create-context',
  'creates-port', 'managed-checked-run', 'configuration-artifacts', 'configuration-create-plan', 'configuration-create-bindings',
  'configuration-protected-sets', 'configuration-create-bridge'];

function probe(moment) {
  const source = `
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const crypto = require('node:crypto');
    const Module = require('node:module');
    const LIBRARY = ${JSON.stringify(LIBRARY)};
    const HOST = new Set(['workspace-configuration-memory']);
    // A library module since moved from scripts/lib to scripts/host is found there.
    const lib = (name) => path.join(process.cwd(), 'scripts', HOST.has(name) || !fs.existsSync(path.join(process.cwd(), 'scripts', 'lib', name + '.js')) ? 'host' : 'lib', name + '.js');
    const files = new Map(LIBRARY.map((name) => [lib(name), name]));
    let open = false;
    const reads = new Set();
    const calls = new Set();
    const locked = new Set();
    const receiver = (self, exports) => (self === exports ? 'module' : self === undefined ? 'none' : 'other');
    function replace(name, exports) {
      for (const key of Object.keys(exports)) {
        const d = Object.getOwnPropertyDescriptor(exports, key);
        if (!d.configurable || !('value' in d)) { locked.add(name + '.' + key); continue; }
        let current = typeof d.value !== 'function' ? d.value : new Proxy(d.value, {
          apply(target, self, args) { if (open) calls.add(name + '.' + key + ' on ' + receiver(self, exports)); return Reflect.apply(target, self, args); },
          construct(target, args, newTarget) { if (open) calls.add(name + '.' + key + ' new'); return Reflect.construct(target, args, newTarget === current ? target : newTarget); },
        });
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
    const V = require(${JSON.stringify(path.join(SORTED_TESTS_DIR, 'helpers', 'configuration-fold-vectors.js'))});
    const C = require('./scripts/host/configuration-artifacts.js');
    if (${JSON.stringify(moment)} === 'run') {
      for (const name of LIBRARY) require(lib(name));
      require('./scripts/host/configuration-build.js');
      require('./scripts/host/configuration-create-writer.js');
      for (const name of LIBRARY) replace(name, require(lib(name)));
    }
    const restore = V.fastTimers();
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'configuration-fold-captures-'));
    (async () => {
      const outcomes = {};
      open = true;
      for (const [scenario, run] of Object.entries(V.SCENARIOS)) {
        const caseDir = fs.mkdtempSync(path.join(tmpRoot, 'case-'));
        const norm = V.caseNormaliser([caseDir]);
        const { runs } = await run({ C, makeTemp: (prefix) => fs.mkdtempSync(path.join(caseDir, prefix)), norm });
        outcomes[scenario] = crypto.createHash('sha256').update(JSON.stringify(runs)).digest('hex').slice(0, 16);
      }
      open = false;
      return { reads: [...reads].sort(), calls: [...calls].sort(), locked: [...locked].sort(), outcomes };
    })().then((out) => {
      restore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      process.stdout.write(JSON.stringify(out));
    }, (e) => { process.stderr.write(String(e && e.stack)); process.exit(1); });
  `;
  const r = spawnSync(process.execPath, ['-e', source], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('the configuration modules take from the library modules what they took, at the moment they took it, on the same receiver', () => {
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
