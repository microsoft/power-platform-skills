'use strict'; // @test area=build layer=root kind=golden
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// What the recovery command (scripts/configuration-recovery.js) takes from the modules it uses, and when: an export replaced in a
// module it requires (directly, or lazily at a use) reaches a run or does not, read at the call or taken at the load, called on the
// module or on nothing, with how many arguments; and the Node stream it warns on (process.stderr.write, read at the warning). Pinned at
// the old path against answers recorded from the code before its rules moved into the engine (fixtures/configuration-recovery-captures.json),
// in two moments, each in a process of its own:
//   - load: every export of each module below is replaced the moment that module has loaded, before anything that requires it reads it;
//   - run: every one is replaced after the command and every module below has loaded, just before the first run.
// A replacement forwards to the export it replaced (a transparent proxy), so the run is the same run whichever is called. The runs are
// helpers/configuration-foldb-vectors.js's recovery cases (a lost answer, a 500; accepted or deferred), whose runs hand the command an
// HTTP client and a warning sink, then two with no seams at all: an inspect over the az-token client (host/sdk-http-client.js, its
// token and transport swapped for the case's org), and a prepare that takes over a lease left by a process that is gone, so it warns
// on stderr.
//
// CONFIGURATION_RECOVERY_CAPTURES_RECORD=1 rewrites the fixture; only ever from the code the pins are meant to hold.

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(PLUGIN_ROOT);
const FIXTURE = path.join(SORTED_TESTS_DIR, 'fixtures', 'configuration-recovery-captures.json');
const RECORD = process.env.CONFIGURATION_RECOVERY_CAPTURES_RECORD === '1';

// Every module the command requires, at its load or at a use (plugin-relative).
const LIBRARY = [
  'scripts/lib/dataverse-auth', 'scripts/host/app-spec', 'engine/contract/app-unique-name', 'scripts/lib/app-operation-lease',
  'engine/support/readonly-operations', 'engine/managed/system-solutions', 'scripts/lib/configuration-artifacts',
  'scripts/lib/configuration-create-bindings', 'scripts/lib/configuration-create-plan', 'scripts/lib/configuration-create-state',
  'scripts/lib/configuration-create-recovery', 'scripts/lib/configuration-create-guard', 'scripts/host/workspace-configuration-memory',
  'engine/support/unsynced-edits', 'engine/transport/sdk-lifetime', 'scripts/lib/maker-sdk', 'scripts/host/node/workspace-upgrade',
  'scripts/lib/sdk-http-client', 'scripts/host/node-transport',
];

function probe(moment) {
  const source = `
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const crypto = require('node:crypto');
    const Module = require('node:module');
    const { spawnSync } = require('node:child_process');
    const LIBRARY = ${JSON.stringify(LIBRARY)};
    // A library module that moved, unchanged, to scripts/host/ is read there, under the name it was recorded by.
    const file = (name) => { const at = path.join(process.cwd(), ...name.split('/')) + '.js'; return fs.existsSync(at) || !name.startsWith('scripts/lib/') ? at : path.join(process.cwd(), 'scripts', 'host', ...name.slice('scripts/lib/'.length).split('/')) + '.js'; };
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
        const of = (v) => (typeof v !== 'function' ? v : wrap(name + '.' + key, v, exports));
        let current = of(d.value);
        Object.defineProperty(exports, key, { configurable: true, enumerable: d.enumerable,
          get() { if (open) reads.add(name + '.' + key); return current; },
          set(v) { current = of(v); } });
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
    const W = require(${JSON.stringify(path.join(SORTED_TESTS_DIR, 'helpers', 'configuration-foldb-vectors.js'))});
    // The az-token client the command builds when it is handed none: the case's org answers, with no sign-in and no wait.
    let org = null;
    const http = require('./scripts/host/sdk-http-client.js');
    const realCreate = http.createAzHttpClient;
    http.createAzHttpClient = (env, deps = {}) => realCreate(env, { ...deps, getToken: () => 'test-token-0123456789abcdef', sleep: async () => {}, request: (req) => org.request(req) });
    if (${JSON.stringify(moment)} === 'run') {
      for (const name of LIBRARY) require(file(name));
      require('./scripts/configuration-recovery.js');
      for (const name of LIBRARY) replace(name, require(file(name)));
    }
    // The stream the default warning writes to: which write it reaches, read when, called on what.
    const stderr = process.stderr;
    const write = stderr.write;
    const warned = [];
    Object.defineProperty(stderr, 'write', { configurable: true, get() {
      if (open) reads.add('process.stderr.write');
      return new Proxy(write, { apply(target, self, args) {
        if (open) { calls.add('process.stderr.write on ' + (self === stderr ? 'stderr' : 'other') + ' args ' + args.length); warned.push(String(args[0])); return true; }
        return Reflect.apply(target, self, args);
      } });
    } });
    const restore = V.fastTimers();
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'configuration-recovery-captures-'));
    const env = () => {
      const caseDir = fs.mkdtempSync(path.join(tmpRoot, 'case-'));
      return { makeTemp: (prefix) => fs.mkdtempSync(path.join(caseDir, prefix)), norm: W.caseNorm([caseDir]) };
    };
    const hash = (v) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);
    const { runRecoveryCommand } = require('./scripts/configuration-recovery.js');
    const settle = (p) => p.then((value) => ({ value }), (e) => ({ error: e && e.message }));
    (async () => {
      const outcomes = {};
      let last = null;
      open = true;
      for (const [kind, at, resolution] of [['lost', 2, 'accept-current'], ['lost', 4, 'defer'], ['500', 3, 'accept-current']]) {
        last = await W.recoveryCase(env(), kind, at, resolution);
        outcomes[kind + '@' + at + ':' + resolution] = hash(last.record);
      }
      const { h } = last;
      org = h.org;
      const norm = W.caseNorm(h.dirs);
      outcomes.inspectNoSeams = hash(norm.value(await settle(runRecoveryCommand(['inspect', '--app-dir', h.appDir, '--env', h.org.origin]))));
      // A lease left by a process that is gone: the holder takes it and is killed while it holds it.
      open = false;
      const holder = spawnSync(process.execPath, ['-e', \`
        const { withAppBuildLease } = require(\${JSON.stringify(file('scripts/lib/app-operation-lease'))});
        withAppBuildLease({ workspaceDir: \${JSON.stringify(h.workspaceDir)}, appUniqueName: 'contoso_configured', warn: () => {} }, () => process.kill(process.pid, 'SIGKILL'));
      \`], { encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
      if (holder.status === 0) throw new Error('the lease holder was not killed');
      open = true;
      const unit = '00000000-0000-4000-8000-000000000001';
      outcomes.leaseGone = hash(norm.value(await settle(runRecoveryCommand(['prepare', '--app-dir', h.appDir, '--env', h.org.origin, '--unit', unit, '--resolution', 'defer']))));
      outcomes.warned = warned.map((text) => norm.text(text).replace(/pid \\d+ on [^,]+, since [^)]+/, 'pid <pid> on <host>, since <time>'));
      open = false;
      return { reads: [...reads].sort(), calls: [...calls].sort(), locked: [...locked].sort(), outcomes };
    })().then((out) => {
      restore();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      process.stdout.write(JSON.stringify(out));
    }, (e) => { process.stderr.write = write; process.stderr.write(String(e && e.stack)); process.exit(1); });
  `;
  const r = spawnSync(process.execPath, ['-e', source], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('the recovery command takes what it took, at the moment it took it, on the same receiver, with as many arguments', () => {
  const answers = { load: probe('load'), run: probe('run') };
  // In the load moment a module the command loads lazily reads its exports during the run; when a module loads is not what is pinned.
  delete answers.load.reads;
  if (RECORD) {
    const kept = fs.existsSync(FIXTURE) ? JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) : {};
    fs.writeFileSync(FIXTURE, `${JSON.stringify({ ...kept, ...answers }, null, 2)}\n`);
    return;
  }
  const recorded = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  for (const moment of ['load', 'run']) {
    for (const part of moment === 'run' ? ['reads', 'calls', 'locked', 'outcomes'] : ['calls', 'locked', 'outcomes']) assert.deepEqual(answers[moment][part], recorded[moment][part], `${moment} ${part}`);
  }
});

// A function replaced DURING a run (helpers/configuration-recovery-restores-probe.js says each case): the flag check handed a fresh,
// mutable declaration on each call, and its coded refusal answered as the command's; each node:path function taken before its arguments
// are evaluated; the draft kinds read when the command loads; what it requires at a use required through its own `require`; and a
// command loaded again running what it loaded. Values and identities only, recorded from the code before the rules moved.
test('the recovery command takes each function before its arguments, and what it loads at a use through its own require', () => {
  const r = spawnSync(process.execPath, [path.join(SORTED_TESTS_DIR, 'helpers', 'configuration-recovery-restores-probe.js')], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
  });
  assert.equal(r.status, 0, r.stderr);
  const restores = JSON.parse(r.stdout);
  if (RECORD) {
    const kept = fs.existsSync(FIXTURE) ? JSON.parse(fs.readFileSync(FIXTURE, 'utf8')) : {};
    fs.writeFileSync(FIXTURE, `${JSON.stringify({ ...kept, restores }, null, 2)}\n`);
    return;
  }
  const recorded = JSON.parse(fs.readFileSync(FIXTURE, 'utf8')).restores;
  // The specifiers are recorded as the command spelled them then (`./lib/maker-sdk.js`, relative to scripts/); the command of today asks
  // for the same module where the recorded moves put it, so the record is read on this side, never rewritten.
  const { currentPath } = require('../helpers/module-history.js');
  const now = (spec) => `./${path.posix.relative('scripts', currentPath(path.posix.join('scripts', spec)))}`;
  recorded.loads = { ...recorded.loads, specifiers: recorded.loads.specifiers.map(now).sort() };
  for (const part of Object.keys(recorded)) assert.deepEqual(restores[part], recorded[part], part);
  assert.deepEqual(Object.keys(restores), Object.keys(recorded));
});