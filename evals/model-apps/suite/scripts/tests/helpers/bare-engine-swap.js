'use strict';
// A preload (`node --require`, or NODE_OPTIONS) that loads the engine files named in MODEL_APPS_BARE_SWAP (a JSON array of paths
// relative to engine/) as a bare V8 context would see them, before anything else requires them: each file runs in a wrapper whose
// parameters shadow every global this process has and a fresh V8 context has not (process, Buffer, URL, timers, crypto, fetch, ...),
// and its `require` takes only a relative path inside engine/. The module goes into the require cache at its own path, so the
// library bindings and every test that requires it get this instance, and the chain's behaviour suites then run the same assertions
// over it. Unlike engine/tests/helpers/bare-vm.js the code shares this realm's intrinsics, so a test's deepStrictEqual still holds on
// what the engine returns; a code path that names a Node global reads `undefined` instead and fails, as it would in a bare realm.
// What this does not see: a Node global reached through `Function('return process')()` (no folded module builds code from text).
//
// MODEL_APPS_BARE_SWAP_MUTANT (optional JSON `{ "file": <engine path>, "anchor": <source text> }`) plants `void process.pid;` right
// after the anchor, so a proof can show the suites fail once a swapped module reaches a Node global.
const { PLUGIN_ROOT } = require('./plugin-root.js');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');

const ENGINE = path.resolve(PLUGIN_ROOT, 'engine');
const files = JSON.parse(process.env.MODEL_APPS_BARE_SWAP || '[]').map((rel) => path.join(ENGINE, rel));
const swapped = new Set(files);
const mutant = process.env.MODEL_APPS_BARE_SWAP_MUTANT ? JSON.parse(process.env.MODEL_APPS_BARE_SWAP_MUTANT) : null;

const bare = new Set(Object.getOwnPropertyNames(vm.runInNewContext('globalThis')));
const SHADOWED = [...new Set([...Object.getOwnPropertyNames(globalThis), '__filename', '__dirname'])]
  .filter((name) => !bare.has(name) && /^[A-Za-z_$][\w$]*$/.test(name));

function sourceOf(abs) {
  const source = fs.readFileSync(abs, 'utf8');
  if (!mutant || path.join(ENGINE, mutant.file) !== abs) return source;
  if (!source.includes(mutant.anchor)) throw new Error(`bare swap: the mutant anchor is not in ${mutant.file}`);
  return source.replace(mutant.anchor, `${mutant.anchor} void process.pid;`);
}

function load(abs) {
  if (Module._cache[abs]) return Module._cache[abs].exports;
  const module = new Module(abs, null);
  module.filename = abs;
  module.paths = [];
  Module._cache[abs] = module;
  const nodeRequire = Module.createRequire(abs);
  const bareRequire = (spec) => {
    if (typeof spec !== 'string' || !spec.startsWith('.')) throw new Error(`bare swap: require('${spec}') is not available`);
    const target = path.resolve(path.dirname(abs), spec);
    const rel = path.relative(ENGINE, target);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`bare swap: ${target} is outside engine/`);
    return swapped.has(target) ? load(target) : nodeRequire(target);
  };
  const wrapper = vm.runInThisContext(`(function (module, exports, require, ${SHADOWED.join(', ')}) {${sourceOf(abs)}\n})`, { filename: abs });
  wrapper.call(undefined, module, module.exports, bareRequire);
  module.loaded = true;
  return module.exports;
}

for (const abs of files) load(abs);

// The engine files of the managed create chain (engine/managed/), as a proof swaps them.
const CREATE_CHAIN = ['managed-create-set-scope', 'managed-create-batch', 'managed-create-batch-text', 'managed-create-answer',
  'managed-create-transport', 'managed-create-context', 'managed-create-rows', 'creates-port', 'stable-view-refusal', 'creates-stable-build',
  'stable-create-prove']
  .map((name) => `managed/${name}.js`);

// `node --test` over the test files `suites` (names under scripts/tests/) with `modules` swapped and, if given, the mutant planted.
// A child that inherits NODE_TEST_CONTEXT reports to the calling run's runner instead of running as a run of its own, so it is
// dropped. NODE_OPTIONS takes forward slashes: it unescapes backslashes. By default a case is cut at 60 s and the run at 3 min, so a mutant
// that leaves a promise unsettled fails the proof instead of hanging it.
function runSwapped({ modules = CREATE_CHAIN, suites, namePattern = null, mutant = null, testTimeoutMs = 60000, runTimeoutMs = 180000 }) {
  const { spawnSync } = require('node:child_process');
  const env = { ...process.env, MODEL_APPS_BARE_SWAP: JSON.stringify(modules) };
  delete env.NODE_TEST_CONTEXT;
  delete env.MODEL_APPS_BARE_SWAP_MUTANT;
  env.NODE_OPTIONS = `--require "${__filename.replace(/\\/g, '/')}"`;
  if (mutant) env.MODEL_APPS_BARE_SWAP_MUTANT = JSON.stringify(mutant);
  const tests = path.resolve(__dirname, '..');
  const args = ['--test', '--test-reporter=spec', `--test-timeout=${testTimeoutMs}`, ...(namePattern ? [`--test-name-pattern=${namePattern}`] : []),
    ...suites.map((name) => require('node:fs').readdirSync(tests, { recursive: true }).map((one) => path.join(tests, one)).find((one) => path.basename(one) === `${path.basename(name)}.test.js`))];
  const run = spawnSync(process.execPath, args, { cwd: path.resolve(PLUGIN_ROOT), env, encoding: 'utf8', timeout: runTimeoutMs, maxBuffer: 64 * 1024 * 1024 });
  const out = `${run.error ? `${run.error.message} (child limit ${runTimeoutMs} ms)\n` : ''}${run.stdout}\n${run.stderr}`;
  const count = (label) => Number((out.match(new RegExp(`^ℹ ${label} (\\d+)$`, 'm')) || [])[1]);
  return { status: run.status, out, tests: count('tests'), fail: count('fail') };
}

module.exports = { SHADOWED, CREATE_CHAIN, runSwapped };
