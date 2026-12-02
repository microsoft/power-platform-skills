'use strict'; // @test area=engine-core layer=unit kind=guard
// An operation's implementation loads on the operation's first run, not when the engine is created. The registry's descriptors (id,
// calls, input and result schemas: what admission, the profiles and `--describe` read) stay eager; the modules an operation needs
// only to RUN are listed per operation in engine/operations/index.js IMPLEMENTATIONS, which helpers/operations-catalog.js generates
// from the requires each operation file makes inside a function. Every command line constructs the engine and most run one
// operation, so an eager registry made each of them load every operation's code (and hold it in the heap for the whole run).
//
// Each case runs in a fresh child process, so require.cache shows exactly what that process loaded. The checks count modules; none
// of them measures time.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { implementationRequires } = require('./helpers/operations-catalog.js');

const PLUGIN = path.resolve(__dirname, '..', '..');
const OPERATIONS_DIR = path.join(PLUGIN, 'engine', 'operations');
const rel = (file) => path.relative(PLUGIN, file).split(path.sep).join('/');
const SPEC = path.join(PLUGIN, 'samples', 'app-spec.support-desk.json');

// Modules that are the implementation of one operation and nothing else, named here (not derived from the generated list) so that
// this guard fails on a registry that loads every operation eagerly, whatever the generator says.
const PINNED_IMPLEMENTATIONS = Object.freeze({
  'spec.lint': ['engine/features/app/lint-report.js'],
  'spec.render': ['engine/features/app/preview.js', 'engine/features/forms/preview.js'],
  'app.read': ['engine/read/model-app.js'],
  'app.teardown.plan': ['engine/teardown/preview.js'],
  'app.teardown': ['engine/teardown/apply.js'],
  'solution.provision': ['engine/features/solution/provision.js'],
  'promotion.plan': ['engine/read/promotion-plan.js'],
});

// The child: creates the Node engine the way a command line does, then (optionally) loads one operation's implementation list or
// runs requests, and prints which plugin modules were loaded at each point. A planted load failure (PLANT=<plugin-relative file>)
// makes requiring that file throw the error eager loading would have thrown at engine creation.
const CHILD = `
const path = require('node:path');
const Module = require('node:module');
const PLUGIN = ${JSON.stringify(PLUGIN)};
const rel = (f) => path.relative(PLUGIN, f).split(path.sep).join('/');
const loaded = () => Object.keys(require.cache).filter((f) => f.startsWith(PLUGIN)).map(rel);
const plant = process.env.PLANT ? path.join(PLUGIN, process.env.PLANT) : null;
if (plant) {
  const realLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    const file = Module._resolveFilename(request, parent, isMain);
    if (file === plant) throw Object.assign(new Error('planted load failure of ' + process.env.PLANT), { code: 'PLANTED_LOAD_FAILURE' });
    return realLoad.apply(this, arguments);
  };
}
(async () => {
  const out = {};
  let engine;
  try {
    engine = require(path.join(PLUGIN, 'scripts', 'host', 'engine-node-core.js')).createNodeEngine({ env: {} });
  } catch (err) {
    out.createError = { message: err.message, code: err.code };
    process.stdout.write(JSON.stringify(out));
    return;
  }
  out.created = loaded();
  if (process.env.LOAD_SPECS) {
    for (const spec of JSON.parse(process.env.LOAD_SPECS)) require(path.join(PLUGIN, 'engine', 'operations', spec));
    out.afterLoad = loaded();
  }
  out.runs = [];
  for (const request of JSON.parse(process.env.REQUESTS || '[]')) {
    try {
      const envelope = await engine.run(request);
      out.runs.push({ ok: envelope.ok, code: envelope.ok ? null : envelope.error && envelope.error.code, loaded: loaded() });
    } catch (err) {
      out.runs.push({ thrown: { message: err.message, code: err.code }, loaded: loaded() });
    }
  }
  process.stdout.write(JSON.stringify(out));
})();
`;

function child(env = {}) {
  const r = spawnSync(process.execPath, ['-e', CHILD], {
    cwd: PLUGIN,
    encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: '', POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', ...env },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

const specOf = (id) => implementationRequires()[id] || [];
const filesOf = (specs) => specs.map((s) => rel(require.resolve(path.join(OPERATIONS_DIR, s))));
const lint = { op: 'spec.lint', input: { spec: require(SPEC) } };
const render = { op: 'spec.render', input: { spec: require(SPEC), view: 'app' } };

test('creating the Node engine loads no operation\'s implementation', () => {
  const { created } = child();
  for (const [id, files] of Object.entries(PINNED_IMPLEMENTATIONS)) {
    for (const file of files) assert.ok(!created.includes(file), `${file} (${id}) is loaded when the engine is created`);
  }
  for (const [id, specs] of Object.entries(implementationRequires())) {
    for (const file of filesOf(specs)) assert.ok(!created.includes(file), `${file} (${id}) is loaded when the engine is created`);
  }
});

test('every operation the guard names is one the generated implementation list covers', () => {
  const generated = implementationRequires();
  for (const [id, files] of Object.entries(PINNED_IMPLEMENTATIONS)) {
    const { afterLoad } = child({ LOAD_SPECS: JSON.stringify(generated[id] || []) });
    for (const file of files) assert.ok(afterLoad.includes(file), `${id}'s implementation list does not load ${file}`);
  }
});

for (const request of [lint, render]) {
  test(`running ${request.op} loads its own implementation and no other operation's`, () => {
    // What the operation's own implementation list loads (with everything it requires) may be loaded by its run; another
    // operation's implementation module may be loaded only when it is also part of that closure.
    const { created, afterLoad } = child({ LOAD_SPECS: JSON.stringify(specOf(request.op)) });
    const closure = new Set(afterLoad.filter((f) => !created.includes(f)));
    const { runs } = child({ REQUESTS: JSON.stringify([request]) });
    assert.equal(runs[0].ok, true, JSON.stringify(runs[0]));
    for (const file of closure) assert.ok(runs[0].loaded.includes(file), `${request.op} ran without loading ${file}`);
    for (const [id, specs] of Object.entries(implementationRequires())) {
      if (id === request.op) continue;
      for (const file of filesOf(specs)) {
        if (closure.has(file)) continue;
        assert.ok(!runs[0].loaded.includes(file), `running ${request.op} loaded ${file}, part of ${id}'s implementation`);
      }
    }
  });
}

test('a request admission refuses loads no implementation', () => {
  const { runs } = child({ REQUESTS: JSON.stringify([{ op: 'spec.lint', input: { spec: require(SPEC), profile: 'no-such-profile', unknown: 1 } }]) });
  assert.equal(runs[0].ok, false);
  assert.ok(!runs[0].loaded.includes('engine/features/app/lint-report.js'));
});

test('an implementation that fails to load fails its operation\'s runs with the error eager loading threw at creation', () => {
  const planted = { message: 'planted load failure of engine/features/app/lint-report.js', code: 'PLANTED_LOAD_FAILURE' };
  const out = child({ PLANT: 'engine/features/app/lint-report.js', REQUESTS: JSON.stringify([render, lint, lint, render]) });
  // Created; another operation runs; the failing one throws the same message and code at each of its runs (Node does not cache a
  // module whose evaluation threw, so a second run tries again and fails alike), and the engine keeps serving the others.
  assert.equal(out.createError, undefined, 'the engine failed at creation, so the implementation was loaded eagerly');
  assert.equal(out.runs[0].ok, true);
  assert.deepEqual(out.runs[1].thrown, planted);
  assert.deepEqual(out.runs[2].thrown, planted);
  assert.equal(out.runs[3].ok, true);
});
