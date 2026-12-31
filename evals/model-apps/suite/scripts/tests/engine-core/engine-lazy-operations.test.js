'use strict'; // @test area=engine-core layer=unit kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// An operation's implementation loads on the operation's first run, not when the engine is created, and its descriptor (id, calls,
// input and result schemas: what admission and `--describe` read) when the operation is first asked for: the generated
// engine/operations/index.js names each operation's file, and the modules it needs only to RUN (IMPLEMENTATIONS, which
// helpers/operations-catalog.js generates from the requires each operation file makes inside a function), inside a function. Every
// command line constructs the engine and most run one operation, so an eager registry made each of them load every operation's
// code (and hold it in the heap for the whole run).
//
// Each case runs in a fresh child process, so require.cache shows exactly what that process loaded. The checks count modules; none
// of them measures time.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { implementationRequires } = require('../helpers/operations-catalog.js');

const PLUGIN = path.resolve(PLUGIN_ROOT);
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
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const PLUGIN = ${JSON.stringify(PLUGIN)};
const rel = (f) => path.relative(PLUGIN, f).split(path.sep).join('/');
const loaded = () => Object.keys(require.cache).filter((f) => f.startsWith(PLUGIN + path.sep)).map(rel);
const plant = process.env.PLANT ? path.join(PLUGIN, process.env.PLANT) : null;
const defect = process.env.DEFECT ? path.join(PLUGIN, process.env.DEFECT) : null;
if (plant || defect) {
  const realLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    const file = Module._resolveFilename(request, parent, isMain);
    if (file === plant) throw Object.assign(new Error('planted load failure of ' + process.env.PLANT), { code: 'PLANTED_LOAD_FAILURE' });
    // A descriptor with a defect: without its result schema (which the registry's own check names), or naming an engine service
    // there is none of (which the engine's check of what a descriptor declares names).
    if (file === defect) return process.env.DEFECT_KIND === 'service' ? { ...realLoad.apply(this, arguments), services: ['no-such-service'] } : { ...realLoad.apply(this, arguments), result: undefined };
    return realLoad.apply(this, arguments);
  };
}
(async () => {
  const out = {};
  let engine;
  try {
    // HOSTED: an engine under the hosting profile, which answers with safe projections; otherwise the Node engine a command line makes.
    engine = process.env.HOSTED ? require(path.join(PLUGIN, 'engine', 'index.js')).createEngine({}, { profile: 'hosting' })
      : require(path.join(PLUGIN, 'scripts', 'host', 'engine-node-core.js')).createNodeEngine({ env: {} });
  } catch (err) {
    out.createError = { message: err.message, code: err.code };
    process.stdout.write(JSON.stringify(out));
    return;
  }
  out.created = loaded();
  if (process.env.CHECK_EVERY) {
    try {
      out.checked = require(path.join(PLUGIN, 'engine', 'operations', 'registry.js')).OPERATION_IDS.map(require(path.join(PLUGIN, 'engine', 'create-with-profile.js')).checkedOperation).length;
    } catch (err) {
      out.checkError = err.message;
    }
  }
  if (process.env.LOAD_SPECS) {
    for (const spec of JSON.parse(process.env.LOAD_SPECS)) require(path.join(PLUGIN, 'engine', 'operations', spec));
    out.afterLoad = loaded();
  }
  out.runs = [];
  for (const request of JSON.parse(process.env.REQUESTS || '[]')) {
    try {
      const envelope = await engine.run(request);
      out.runs.push({ ok: envelope.ok, op: envelope.op, code: envelope.ok ? null : envelope.error && envelope.error.code, outcome: envelope.ok ? null : envelope.error && envelope.error.outcome, message: envelope.ok ? null : envelope.error && envelope.error.message, loaded: loaded() });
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

// The operation files a process loaded: engine/operations/<file>.js, without the generated index and the registry that reads it.
const operationFilesOf = (loaded) => loaded.filter((f) => /^engine\/operations\/[^/]+\.js$/.test(f) && !['engine/operations/index.js', 'engine/operations/registry.js'].includes(f)).sort();

test('creating the Node engine loads no operation\'s descriptor, and a refusal of an unknown name loads none either', () => {
  const { created, runs } = child({ REQUESTS: JSON.stringify([{ op: 'no.such.operation', input: {} }]) });
  assert.ok(created.includes('engine/operations/registry.js'), 'the engine was created over the registry (control)');
  assert.deepEqual(operationFilesOf(created), [], 'creating the engine loaded an operation\'s file');
  assert.equal(runs[0].code, 'UNKNOWN_OPERATION', JSON.stringify(runs[0]));
  assert.deepEqual(operationFilesOf(runs[0].loaded), [], 'refusing an unknown operation loaded an operation\'s file');
});

test('running an operation loads its own descriptor, with the operation files that one requires, and no other', () => {
  const { tokenize: tokens, resolveRelative: resolve } = require('../helpers/architecture.js');
  // The operation files a descriptor requires at its top level, followed: spec.lint's own file and nothing else today; an operation
  // that shares another's run (spec.writeDoc renders through spec-render.js) loads that file with its own.
  const closureOf = (file, seen = new Set()) => {
    if (seen.has(file)) return seen;
    seen.add(file);
    const src = fs.readFileSync(path.join(PLUGIN, file), 'utf8');
    const t = tokens(src);
    for (let k = 0; k < t.length; k++) {
      if (t[k].type !== 'name' || t[k].value !== 'require' || t[k].depth !== 0 || !t[k + 2] || t[k + 2].type !== 'string') continue;
      const target = rel(resolve(path.join(PLUGIN, file), t[k + 2].value));
      if (/^engine\/operations\/[^/]+\.js$/.test(target)) closureOf(target, seen);
    }
    return seen;
  };
  const cases = [[lint, 'engine/operations/spec-lint.js'], [render, 'engine/operations/spec-render.js']];
  for (const [request, file] of cases) {
    const { runs } = child({ REQUESTS: JSON.stringify([request]) });
    assert.equal(runs[0].ok, true, JSON.stringify(runs[0]));
    assert.deepEqual(operationFilesOf(runs[0].loaded), [...closureOf(file)].sort(), `${request.op} loaded another operation's descriptor`);
  }
  // Both in one process: each loaded at its own first run, the first not again.
  const { runs } = child({ REQUESTS: JSON.stringify([lint, render]) });
  assert.ok(!operationFilesOf(runs[0].loaded).includes('engine/operations/spec-render.js'), 'the second operation\'s descriptor was loaded by the first run');
  assert.ok(operationFilesOf(runs[1].loaded).includes('engine/operations/spec-render.js'));
});

test('a defective descriptor fails its own operation\'s runs and the check of every descriptor, and no other operation', () => {
  const out = child({ DEFECT: 'engine/operations/spec-lint.js', CHECK_EVERY: '1', REQUESTS: JSON.stringify([render, lint, lint, render]) });
  // Created, and another operation runs: the defect is found when its operation is first asked for, at each ask, in the words the
  // registry's check has for it — and by the check that loads every descriptor, which the catalogue's `--check` and its test run.
  assert.equal(out.createError, undefined, 'the engine failed at creation, so the descriptor was loaded eagerly');
  assert.match(out.checkError || '', /spec\.lint/, 'the check of every descriptor did not name the defective one');
  assert.equal(out.runs[0].ok, true);
  for (const run of [out.runs[1], out.runs[2]]) assert.match((run.thrown && run.thrown.message) || '', /spec\.lint/, JSON.stringify(run));
  assert.equal(out.runs[3].ok, true);
  assert.equal(child({ CHECK_EVERY: '1' }).checked, Object.keys(implementationRequires()).filter((id) => !id.endsWith(' (hosted)')).length, 'the check of every descriptor counts every registered operation');
});

// A request refused for its shape is answered from the request and the operation asked for. The names a refusal may quote (every
// callable operation's input names) are generated data, so answering loads no other operation — and another operation's defect, or
// its file being unreadable, cannot turn "your input is invalid, nothing happened" into "the operation failed, outcome unknown".
test('an invalid input is answered INVALID_INPUT with nothing done, loading no other operation, whatever state another descriptor is in', () => {
  const invalid = { op: 'spec.validate', input: {} };
  for (const env of [{}, { DEFECT: 'engine/operations/app-list.js' }, { PLANT: 'engine/operations/app-teardown.js' }]) {
    const { runs } = child({ HOSTED: '1', REQUESTS: JSON.stringify([invalid]), ...env });
    assert.deepEqual([runs[0].code, runs[0].outcome], ['INVALID_INPUT', 'nothing'], JSON.stringify(env));
    assert.deepEqual(operationFilesOf(runs[0].loaded), ['engine/operations/spec-validate.js'], `${JSON.stringify(env)}: the refusal loaded another operation`);
  }
});

// A finding's path is rebuilt from the names the engine knows: 'view' is an input name (spec.render's), which the safe answer keeps
// because the generated list of every callable operation's input names holds it — not because any descriptor was loaded to find
// it. Another descriptor that cannot be loaded, or is defective, does not change the path, and is not loaded.
test('an invalid input\'s finding path is rebuilt from the generated input names, loading no other descriptor', () => {
  const invalid = { op: 'spec.render', input: { spec: {}, view: 5 } };
  for (const env of [{}, { PLANT: 'engine/operations/spec-lint.js' }, { DEFECT: 'engine/operations/app-list.js' }]) {
    const { runs } = child({ HOSTED: '1', REQUESTS: JSON.stringify([invalid]), ...env });
    assert.deepEqual([runs[0].code, runs[0].outcome, runs[0].message], ['INVALID_INPUT', 'nothing', 'invalid input for \'spec.render\': wrong-type at view'], JSON.stringify(env));
    assert.deepEqual(operationFilesOf(runs[0].loaded), ['engine/operations/spec-render.js'], `${JSON.stringify(env)}: rebuilding the path loaded another operation`);
  }
});

// A batch names every operation before it runs any, and each named descriptor is checked in full — the registry's checks and the
// engine's of the services and run context it declares — before line one runs: a defect on a later line runs nothing.
for (const [what, plant, said] of [['names a service the engine does not have', "services: ['no-such-service']", /no-such-service/], ['leaves out what its input requires', 'input: { type: \'object\', properties: real.input.properties }', /app\.list.*input\.required/]]) test(`a batch whose second line names a descriptor that ${what} runs no line`, () => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lazy-batch-'));
  try {
    const target = path.join(PLUGIN, 'engine', 'operations', 'app-list.js');
    const preload = path.join(dir, 'defect.js');
    fs.writeFileSync(preload, [
      "const Module = require('node:module');",
      'const realLoad = Module._load;',
      'Module._load = function (request, parent, isMain) {',
      `  if (Module._resolveFilename(request, parent, isMain) === ${JSON.stringify(target)}) { const real = realLoad.apply(this, arguments); return { ...real, ${plant} }; }`,
      '  return realLoad.apply(this, arguments);',
      '};',
    ].join('\n'));
    fs.writeFileSync(path.join(dir, 'spec.json'), fs.readFileSync(SPEC));
    fs.writeFileSync(path.join(dir, 'batch.json'), JSON.stringify([['spec.validate', '--spec', '@spec.json'], ['app.list', '--env', 'https://contoso.crm.dynamics.com']]));
    const r = spawnSync(process.execPath, ['--require', preload, path.join(PLUGIN, 'scripts', 'modelapps.js'), '--batch', '@batch.json'], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
    });
    assert.notEqual(r.status, 0, r.stdout);
    assert.equal(r.stdout, '', 'a line ran: the first line\'s answer was printed');
    assert.match(r.stderr, said);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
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

// An operation that reads no app spec, run by its own command line over the fake Power Platform (helpers/fake-power-platform-preload.js):
// the engine it constructs must not load the spec modules, the native operations (native-views.js and the gates and ports they
// bind), another operation's implementation or a Node port the run never takes. Loading them is what made a ~20 MiB import run out
// of heap after the import was sent (solution-settings-footprint.test.js measures the cost).
const SETTINGS_NEVER_LOADS = Object.freeze([
  'scripts/host/app-spec.js', 'engine/contract/app-spec.js', 'engine/contract/app-spec-host.js', 'engine/native-views.js',
  'engine/read/prior-snapshot.js', 'engine/read/prior-spec.js', 'engine/read/staging-publish.js', 'engine/managed/app-components.js',
  'engine/gates/session-root.js', 'engine/ports/records.js', 'engine/ports/storage.js', 'engine/ports/staging.js', 'engine/ports/sources.js',
  // The reconcile contracts a spec's feature detection asks (contract/spec-features.js loads them at its first look at a spec).
  'engine/contract/view-reconcile.js', 'engine/contract/chart-reconcile.js', 'engine/contract/command-reconcile.js', 'engine/contract/reconcile-common.js',
]);
// The Node ports the settings run takes (host/solution-settings-node.js): its scratch folder and the UTF-8 decoder of the engine's
// owned inputs. Any other file under scripts/host/node/ports/ is a port the run never takes.
const SETTINGS_NODE_PORTS = Object.freeze(['scripts/host/node/ports/scratch.js', 'scripts/host/node/ports/utf8.js']);

test(`running solution.settings loads none of ${SETTINGS_NEVER_LOADS.length} spec and native modules, no other operation's implementation and no port it never takes`, () => {
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lazy-settings-'));
  try {
    fs.writeFileSync(path.join(dir, 'platform.json'), JSON.stringify({ solution: { stage: { variables: [], references: [] } } }));
    const hook = path.join(dir, 'loaded.js');
    fs.writeFileSync(hook, `process.on('exit', () => require('node:fs').writeFileSync(${JSON.stringify(path.join(dir, 'loaded.json'))}, `
      + 'JSON.stringify(Object.keys(require.cache))));');
    const r = spawnSync(process.execPath, ['--require', path.join(SORTED_TESTS_DIR, 'helpers', 'fake-power-platform-preload.js'), '--require', hook,
      path.join(PLUGIN, 'scripts', 'solution-settings.js'), 'template', '--env', 'https://contoso.crm.dynamics.com', '--solution', 'ContosoCore',
      '--out', 'settings.json'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, NODE_OPTIONS: '', POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', FAKE_PLATFORM: path.join(dir, 'platform.json') },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /"ok":true/);
    const loaded = JSON.parse(fs.readFileSync(path.join(dir, 'loaded.json'), 'utf8')).filter((f) => f.startsWith(PLUGIN + path.sep)).map(rel);
    assert.ok(loaded.includes('engine/operations/solution-settings.js') && loaded.includes('engine/features/solution/settings-run.js'),
      'the run did not go through the engine operation');
    for (const file of SETTINGS_NEVER_LOADS) assert.ok(!loaded.includes(file), `running solution.settings loaded ${file}`);
    // A module the operation's own implementation list loads (a shared support module) may be loaded by its run.
    const { afterLoad: own } = child({ LOAD_SPECS: JSON.stringify(specOf('solution.settings')) });
    for (const [id, specs] of Object.entries(implementationRequires())) {
      if (id === 'solution.settings') continue;
      for (const file of filesOf(specs).filter((f) => !own.includes(f))) assert.ok(!loaded.includes(file), `running solution.settings loaded ${file}, part of ${id}'s implementation`);
    }
    const ports = loaded.filter((f) => f.startsWith('scripts/host/node/ports/') && !SETTINGS_NODE_PORTS.includes(f));
    assert.deepEqual(ports, [], 'running solution.settings loaded Node ports it never takes');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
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

// ---------------------------------------------------------------------------------------------------------------------------------
// The same rule, read from the operation files themselves rather than from the generated list: a guard that trusted the generator
// would pass whenever the generator missed an implementation (a descriptor that imports a constant from the module that also holds
// its operation's body loads that body at creation, and the generator, which reads only the requires made inside functions, lists
// nothing for it).

const { tokenize, resolveRelative } = require('../helpers/architecture.js');

// What a descriptor may load when the engine is created: data (engine/contract/), the lazy-function helper, other operation files,
// and these modules, each pinned with what the descriptor reads from it at creation or on admission. A new entry is a decision: the
// module is then loaded by every command line that constructs the engine.
const DESCRIPTOR_IMPORTS = Object.freeze({
  'engine/support/local-inputs.js': 'spec.lint and app.verify: portReadsOnly; loaded with the engine core anyway (snapshot.js)',
});
const descriptorMayLoad = (target) => target.startsWith('engine/contract/') || target === 'engine/support/lazy-functions.js'
  || target.startsWith('engine/operations/') || Object.prototype.hasOwnProperty.call(DESCRIPTOR_IMPORTS, target);

// Every literal require of each operation file, split by where it is made: at the top of the file (it runs when the registry loads
// the file) or inside a function or an arrow (it runs on the operation's first run). A require inside brackets may still run at the
// top (`foo(require('x'))`), and an arrow's body need not be bracketed (`const f = (...a) => require('x').f(...a);`), so "inside a
// function" is read from the statement: a `=>` or `function` between the statement's start and the require.
function operationRequires() {
  const out = [];
  for (const name of fs.readdirSync(OPERATIONS_DIR).sort()) {
    if (!name.endsWith('.js') || name === 'index.js' || name === 'registry.js') continue;
    const file = path.join(OPERATIONS_DIR, name);
    const tokens = tokenize(fs.readFileSync(file, 'utf8'));
    const top = []; const lazy = [];
    tokens.forEach((tok, k) => {
      if (tok.type !== 'name' || tok.value !== 'require' || !tokens[k + 1] || tokens[k + 1].value !== '(') return;
      const arg = tokens[k + 2];
      if (!arg || arg.type !== 'string' || !arg.value.startsWith('.')) return;
      const target = rel(resolveRelative(file, arg.value));
      let start = k - 1;
      while (start >= 0 && !(tokens[start].depth === 0 && tokens[start].type === 'punct' && (tokens[start].value === ';' || tokens[start].value === '}'))) start--;
      // The tokenizer reads `=>` as `=` then `>`.
      const inFunction = tokens.slice(start + 1, k).some((x, i, all) => (x.value === '=' && all[i + 1] && all[i + 1].value === '>')
        || (x.type === 'name' && x.value === 'function'));
      (inFunction ? lazy : top).push({ target, line: tok.line });
    });
    out.push({ file: rel(file), top, lazy });
  }
  return out;
}

test('an operation file requires at its top only what its descriptor reads', () => {
  const found = operationRequires();
  assert.ok(found.length >= 25, `only ${found.length} operation files were read`);
  for (const { file, top } of found) {
    for (const { target, line } of top) {
      assert.ok(descriptorMayLoad(target), `${file}:${line} requires ${target} at its top, so every command line that creates the engine `
        + 'loads it. A descriptor may load only data. Move the constants the descriptor reads (its schemas, the checks admission runs) '
        + 'to a data-only module under engine/contract/, and require what only the run needs through lazyFunctions(() => require(...)) '
        + '(engine/support/lazy-functions.js); then run node scripts/tests/helpers/operations-catalog.js --write. If the descriptor '
        + 'itself needs the module, pin it in DESCRIPTOR_IMPORTS with what it reads.');
    }
  }
  for (const pinned of Object.keys(DESCRIPTOR_IMPORTS)) {
    assert.ok(found.some(({ top }) => top.some(({ target }) => target === pinned)), `${pinned} is pinned in DESCRIPTOR_IMPORTS but no descriptor requires it any more: remove the pin`);
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------
// What Node actually evaluates when the engine is created and when `modelapps.js --describe` runs (what a host reads to learn the
// operations), compared with each operation's RUN-BODY closure read from the operation's own source. A run root is a module the
// body of `run` reaches: a require made inside a function, or a top-level import one of whose bindings `run` uses, directly or
// through a top-level helper of the file. A module that both the descriptor and `run` read (BARS and listCommands from one file)
// is a run root: the descriptor's constant must then move to a data-only module. Nothing here reads the generated list, and the
// modules creation loads are not subtracted from a closure: a run-only module that creation loads is the failure.

// Every top-level statement of an operation file, the names it declares, and the names `run` and the descriptor reach.
function runRoots(file) {
  const tokens = tokenize(fs.readFileSync(file, 'utf8'));
  const isPunct = (t, v) => t && t.type === 'punct' && t.value === v;
  const closeOf = (open) => {
    let k = open + 1;
    while (k < tokens.length && !(tokens[k].type === 'punct' && ')]}'.includes(tokens[k].value) && tokens[k].depth === tokens[open].depth)) k++;
    return k;
  };
  const runAt = tokens.findIndex((t, k) => t.type === 'name' && t.value === 'run' && t.depth === 1 && isPunct(tokens[k + 1], '('));
  assert.ok(runAt > 0, `${rel(file)} has no run method`);
  const bodyOpen = closeOf(runAt + 1) + 1;
  assert.ok(isPunct(tokens[bodyOpen], '{'), `${rel(file)}: run's body is not where it was looked for`);
  const run = [bodyOpen, closeOf(bodyOpen)];
  const inRun = (k) => k > run[0] && k < run[1];
  // A name read in [from, to): an identifier not after a dot.
  const refs = (from, to) => {
    const out = new Set();
    for (let k = from; k < to; k++) if (tokens[k].type === 'name' && !isPunct(tokens[k - 1], '.') && !inRun(k)) out.add(tokens[k].value);
    return out;
  };
  const isRequire = (k) => tokens[k].type === 'name' && tokens[k].value === 'require' && isPunct(tokens[k + 1], '(')
    && tokens[k + 2] && tokens[k + 2].type === 'string' && tokens[k + 2].value.startsWith('.');
  const targetAt = (k) => rel(resolveRelative(file, tokens[k + 2].value));
  // Split the top level into statements: a depth-0 `;`, or the `}` that closes a function declaration.
  const statements = [];
  let start = 0;
  for (let k = 0; k < tokens.length; k++) {
    const t = tokens[k];
    if (t.depth !== 0 || t.type !== 'punct') continue;
    const declaration = ['function', 'async', 'class'].includes(tokens[start] && tokens[start].value);
    if (t.value === ';' || (t.value === '}' && declaration && !isPunct(tokens[k + 1], ';') && !isPunct(tokens[k + 1], ')'))) {
      statements.push([start, k + 1]); start = k + 1;
    }
  }
  if (start < tokens.length) statements.push([start, tokens.length]);
  const imports = new Map(); // local name -> required module, for a top-level `const <names> = require('./x')...`
  const helpers = new Map(); // local name -> [from, to) of what it is bound to
  const lazy = []; // a require made inside a function: always a run root
  const descriptorRanges = [];
  for (const [from, to] of statements) {
    const head = tokens[from];
    const requires = [];
    for (let k = from; k < to; k++) if (isRequire(k)) requires.push(k);
    const inFunction = (k) => tokens.slice(from, k).some((x, i, all) => (x.value === '=' && all[i + 1] && all[i + 1].value === '>')
      || (x.type === 'name' && x.value === 'function'));
    for (const k of requires) if (inFunction(k) || inRun(k)) lazy.push({ target: targetAt(k), line: tokens[k].line });
    if (head && head.type === 'name' && ['const', 'let', 'var'].includes(head.value)) {
      const eq = tokens.findIndex((t, k) => k > from && k < to && t.depth === 0 && isPunct(t, '='));
      const names = [];
      for (let k = from + 1; k < eq; k++) {
        if (tokens[k].type === 'name' && !isPunct(tokens[k + 1], ':')) names.push(tokens[k].value);
      }
      const topRequire = requires.find((k) => !inFunction(k));
      for (const name of names) {
        if (topRequire !== undefined) imports.set(name, { target: targetAt(topRequire), line: tokens[topRequire].line });
        else helpers.set(name, [eq + 1, to]);
      }
      for (const k of requires) if (!inFunction(k) && k !== topRequire) descriptorRanges.push([k, k + 3]);
    } else if (head && (head.value === 'function' || head.value === 'async')) {
      const name = tokens.slice(from, to).find((t, i, all) => i > 0 && all[i - 1].value === 'function' && t.type === 'name');
      if (name) helpers.set(name.value, [from, to]);
    } else {
      descriptorRanges.push([from, to]);
    }
  }
  const reach = (seed) => {
    const seen = new Set(seed);
    const work = [...seed];
    while (work.length) {
      const name = work.pop();
      if (!helpers.has(name)) continue;
      for (const next of refs(...helpers.get(name))) if (!seen.has(next)) { seen.add(next); work.push(next); }
    }
    return seen;
  };
  const runReach = new Set();
  for (let k = run[0] + 1; k < run[1]; k++) if (tokens[k].type === 'name' && !isPunct(tokens[k - 1], '.')) runReach.add(tokens[k].value);
  const fromRun = reach(runReach);
  const fromDescriptor = reach(descriptorRanges.flatMap(([from, to]) => [...refs(from, to)]));
  const roots = new Map();
  const add = (target, line, how) => { if (!roots.has(target)) roots.set(target, { target, line, how }); };
  for (const { target, line } of lazy) add(target, line, 'required inside a function');
  const runNames = new Map(); // module -> the names imported from it that run uses
  for (const [name, { target, line }] of imports) {
    if (fromRun.has(name)) runNames.set(target, { line, names: [...(runNames.get(target) || { names: [] }).names, name] });
  }
  for (const [target, { line, names }] of runNames) add(target, line, `imported at the top for ${names.join(', ')}, which run uses`);
  const descriptorOnly = new Set();
  for (const [name, { target }] of imports) if (fromDescriptor.has(name) && !roots.has(target)) descriptorOnly.add(target);
  return { file: rel(file), roots: [...roots.values()], descriptorOnly: [...descriptorOnly] };
}

function operationFiles() {
  return fs.readdirSync(OPERATIONS_DIR).filter((n) => n.endsWith('.js') && n !== 'index.js' && n !== 'registry.js').sort()
    .map((n) => path.join(OPERATIONS_DIR, n));
}

// The module graph a process evaluated: every plugin module in require.cache with the plugin modules it required (Node records an
// edge for a require that found its module already cached too, so the graph has every edge, not only first loads).
const GRAPH = `const path = require('node:path'); const PLUGIN = ${JSON.stringify(PLUGIN)};
const inPlugin = (f) => f.startsWith(PLUGIN + path.sep); const rel = (f) => path.relative(PLUGIN, f).split(path.sep).join('/');
const graph = () => Object.fromEntries(Object.entries(require.cache).filter(([f]) => inPlugin(f))
  .map(([f, m]) => [rel(f), m.children.map((c) => c.filename).filter(inPlugin).map(rel)]));`;
function spawnJson(script, env = {}) {
  const { spawn } = require('node:child_process');
  return new Promise((resolve, reject) => {
    const c = spawn(process.execPath, ['-e', `${GRAPH}\n${script}`], {
      cwd: PLUGIN, env: { ...process.env, NODE_OPTIONS: '', POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', ...env },
    });
    let out = ''; let err = '';
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
    c.on('error', reject);
    c.on('close', (code) => {
      if (code !== 0) return reject(new Error(`exit ${code}: ${err}`));
      try { return resolve(JSON.parse(out.slice(out.lastIndexOf('\n', out.length - 2) + 1))); } catch (e) { return reject(new Error(`${e.message}: ${out}`)); }
    });
  });
}
const TRACES = {
  'creating the engine': { root: 'scripts/host/engine-node-core.js', script: `require(path.join(PLUGIN, 'scripts', 'host', 'engine-node-core.js')).createNodeEngine({ env: {} });
    process.stdout.write('\\n' + JSON.stringify(graph()));` },
  'modelapps.js --describe': { root: 'scripts/modelapps.js', script: `require(path.join(PLUGIN, 'scripts', 'modelapps.js')).main(['--describe'])
    .then(() => process.stdout.write('\\n' + JSON.stringify(graph())));` },
};
// An operation's file, or a file two operations share (engine/operations/shared/): what a descriptor is made of.
const isOperationFile = (m) => /^engine\/operations\/(?:shared\/)?[^/]+\.js$/.test(m) && !['engine/operations/index.js', 'engine/operations/registry.js'].includes(m);

test('creating the engine and --describe evaluate no module of an operation\'s run-body closure, read from the operation sources', async () => {
  const operations = operationFiles().map(runRoots);
  assert.equal(operations.length, 40, `${operations.length} operation files were read`);
  for (const { file, roots } of operations) assert.ok(roots.length, `${file}: no module of its run body was found, so the reading of its source is broken`);
  // The run-body closure of each operation: every plugin module a fresh process evaluates when it requires the operation's run
  // roots, nothing subtracted.
  const closures = [];
  for (let i = 0; i < operations.length; i += 8) {
    closures.push(...await Promise.all(operations.slice(i, i + 8).map(({ roots }) => spawnJson(`
      for (const target of ${JSON.stringify(roots.map(({ target }) => target))}) require(path.join(PLUGIN, target));
      process.stdout.write('\\n' + JSON.stringify(Object.keys(graph())));`))));
  }
  const descriptorOnly = new Set(operations.flatMap(({ descriptorOnly: d }) => d));
  const problems = [];
  for (const [what, { root, script }] of Object.entries(TRACES)) {
    const graph = await spawnJson(script);
    // What may be evaluated: what the entry and the engine core reach without going through an operation file, the operation files
    // themselves, and what a descriptor reads (its data-only imports and what they require). An operation file's edge to a run root
    // is not followed: whatever only such an edge reaches is evaluated for a run that has not happened.
    const allowed = new Set();
    const work = [root];
    while (work.length) {
      const m = work.pop();
      if (allowed.has(m)) continue;
      allowed.add(m);
      for (const next of graph[m] || []) {
        if (isOperationFile(m) && !isOperationFile(next) && !descriptorOnly.has(next) && !next.startsWith('engine/contract/')
          && next !== 'engine/support/lazy-functions.js') continue;
        work.push(next);
      }
    }
    const evaluated = Object.keys(graph);
    for (const m of evaluated) assert.ok(allowed.has(m) || evaluated.some((p) => graph[p].includes(m)), `${m} was evaluated by no module (${what})`);
    operations.forEach(({ file, roots }, i) => {
      for (const { target, line, how } of roots) {
        if (graph[target] && !allowed.has(target)) problems.push(`${what} evaluates ${target} (${file}:${line}: ${how})`);
      }
      for (const m of closures[i]) {
        if (graph[m] && !allowed.has(m) && !roots.some(({ target }) => target === m)) {
          problems.push(`${what} evaluates ${m}, part of ${file}'s run-body closure and reached only through a run root`);
        }
      }
    });
  }
  assert.deepEqual(problems, [], 'A module only an operation\'s run needs is evaluated before any run. Move what the descriptor reads to a '
    + 'data-only module under engine/contract/ and require the rest through lazyFunctions(() => require(...)) '
    + '(engine/support/lazy-functions.js); then run node scripts/tests/helpers/operations-catalog.js --write.');
});

test('a run-only module that cannot load fails neither the engine\'s creation nor --describe', async () => {
  // The listing's environment reader is reached only through app.commandStates' run: a damaged copy must not stop a host from
  // creating the engine or listing the operations.
  const plant = path.join(PLUGIN, 'engine', 'features', 'commands', 'command-state-read.js');
  const planted = `const Module = require('node:module'); const realLoad = Module._load;
    Module._load = function (request, parent, isMain) {
      if (Module._resolveFilename(request, parent, isMain) === ${JSON.stringify(plant)}) throw new Error('planted load failure');
      return realLoad.apply(this, arguments);
    };`;
  for (const [what, { script }] of Object.entries(TRACES)) {
    const graph = await spawnJson(`${planted}\n${script}`);
    assert.ok(!graph['engine/features/commands/command-state-read.js'], `${what} evaluated the listing's reader`);
    assert.ok(!graph['engine/features/commands/command-list.js'], `${what} evaluated the listing`);
  }
});

// ---- deciding whether a request is acceptable never depends on which modules happen to load ------------------------------------
// For a known operation its descriptor is loaded first — before the request is formed, read or checked — and a descriptor that
// cannot be loaded is that operation's failure, with nothing done.

// The dispatcher, for the ONE operation its command line names: the descriptor before the flags are read, an --input file is opened
// or a refusal is worded, so an installation that cannot load it says so (the module's own error, on stderr), as when every
// descriptor loaded with the engine.
for (const [what, args] of [['a switch the operation does not have', ['--no-such-switch']], ['an input file that is not there', ['--input', '@missing.json']]]) {
  test(`the dispatcher reports an operation it cannot load as that, not as ${what}`, () => {
    const os = require('node:os');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lazy-named-'));
    try {
      const target = path.join(PLUGIN, 'engine', 'operations', 'spec-lint.js');
      const preload = path.join(dir, 'unloadable.js');
      fs.writeFileSync(preload, [
        "const Module = require('node:module');",
        'const realLoad = Module._load;',
        'Module._load = function (request, parent, isMain) {',
        `  if (Module._resolveFilename(request, parent, isMain) === ${JSON.stringify(target)}) throw Object.assign(new Error('planted load failure of spec-lint.js'), { code: 'PLANTED_LOAD_FAILURE' });`,
        '  return realLoad.apply(this, arguments);',
        '};',
      ].join('\n'));
      const r = spawnSync(process.execPath, ['--require', preload, path.join(PLUGIN, 'scripts', 'modelapps.js'), 'spec.lint', ...args], {
        cwd: dir, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
      });
      assert.equal(r.status, 1, r.stdout + r.stderr);
      assert.equal(r.stdout, '', 'the command answered on stdout');
      assert.match(r.stderr, /planted load failure of spec-lint\.js/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

// What two operations share — a list of validation profiles, a plan's options, the Web API answer's schema, the design document's
// view — is in files that are not operations (engine/operations/shared/, engine/contract/): no operation's file requires another's.
// So a refusal of an operation loads its own descriptor and no other, and another operation's file being unreadable cannot change it.
const ONCE_SIBLINGS = [['spec.lint', 'spec-lint.js', 'spec-validate.js'], ['app.plan', 'app-plan.js', 'spec-validate.js'], ['app.build', 'app-build.js', 'app-plan.js'],
  ['dataverse.read', 'dataverse-read.js', 'dataverse-request.js'], ['spec.writeDoc', 'spec-write-doc.js', 'spec-render.js']];
for (const [id, own, sibling] of ONCE_SIBLINGS) {
  test(`a refusal of ${id} loads its own descriptor and no other operation's, whether or not ${sibling} can be loaded`, () => {
    const invalid = { op: id, input: { 'not-an-input': true } };
    for (const env of [{}, { PLANT: `engine/operations/${sibling}` }]) {
      const { runs, createError } = child({ REQUESTS: JSON.stringify([invalid]), ...env });
      assert.equal(createError, undefined);
      assert.deepEqual([runs[0].thrown, runs[0].op, runs[0].code, runs[0].outcome], [undefined, id, 'INVALID_INPUT', 'nothing'], JSON.stringify(env));
      assert.deepEqual(operationFilesOf(runs[0].loaded), [`engine/operations/${own}`], `${JSON.stringify(env)}: the refusal loaded another operation`);
    }
  });
}

test('no operation\'s file requires another operation\'s file', () => {
  // The catalogue's own check (helpers/operations-catalog.js operationRequires: the parser's reading, through every file an
  // operation's file requires), and beside it a plain reading of the text, as a second witness of the common spelling.
  assert.deepEqual(require('../helpers/operations-catalog.js').operationRequires(), []);
  const files = fs.readdirSync(OPERATIONS_DIR).filter((f) => f.endsWith('.js') && !['index.js', 'registry.js'].includes(f));
  const found = [];
  for (const file of files) {
    for (const m of fs.readFileSync(path.join(OPERATIONS_DIR, file), 'utf8').matchAll(/require\('\.\/([\w-]+\.js)'\)/g)) if (files.includes(m[1])) found.push(`${file} requires ${m[1]}`);
  }
  assert.deepEqual(found, []);
  assert.ok(files.length >= 38, `${files.length} operation files were read (control)`);
});

// A descriptor that cannot be loaded is known to have done nothing: under safe diagnostics the answer names the operation and says
// so, where a failure whose effects are not known keeps the fixed "unknown" answer. Under full diagnostics the module's own error
// is thrown, as before.
test('an operation whose descriptor cannot be loaded is answered as that operation\'s failure with nothing done', () => {
  const lintOf = { op: 'spec.lint', input: {} };
  const safe = child({ HOSTED: '1', PLANT: 'engine/operations/spec-lint.js', REQUESTS: JSON.stringify([lintOf, { op: 'spec.validate', input: {} }, lintOf]) });
  for (const run of [safe.runs[0], safe.runs[2]]) assert.deepEqual([run.thrown, run.ok, run.op, run.code, run.outcome], [undefined, false, 'spec.lint', 'OPERATION_FAILED', 'nothing']);
  // The text a safe answer carries is the projector's own, built from the operation's name and the outcome — never the module's error.
  assert.equal(safe.runs[0].message, "operation 'spec.lint' failed; it changed nothing");
  assert.deepEqual([safe.runs[1].op, safe.runs[1].code], ['spec.validate', 'INVALID_INPUT'], 'another operation answers for itself');
  const full = child({ PLANT: 'engine/operations/spec-lint.js', REQUESTS: JSON.stringify([lintOf]) });
  assert.deepEqual(full.runs[0].thrown, { message: 'planted load failure of engine/operations/spec-lint.js', code: 'PLANTED_LOAD_FAILURE' });
});

// ---- the public entry: a descriptor that cannot be loaded or checked fails outside the operation, and only the engine speaks ----
// A host that embeds the engine (engine/index.js createEngine) is handed every answer through the engine's one final hand-over
// (engine/redaction.js finish). A descriptor that cannot be loaded or checked is found as the request is admitted, so under 'full'
// the run is rejected with a fresh error of the engine's making — RUN_FAILED, none of what was thrown, no cause — and under 'safe' it
// answers that operation's named failure, which changed nothing. Either way before the request's input is looked at — the request's
// own `input` property (read, looked at, or called through a getter) as well as the input object — or the operation's port is read;
// a second run of it alike; another operation answers for itself. The command line, which reads its own
// answers, is handed the original error instead (the child above, and the Node engine's entry below). The plants on app.list: an
// evaluation throw with a code the engine does not list, a module that is not found, a descriptor without its result schema (the
// registry's check) and one naming an engine service there is none of (the engine's check of what a descriptor declares).
const PUBLIC = `
const path = require('node:path');
const Module = require('node:module');
const PLUGIN = ${JSON.stringify(PLUGIN)};
const target = path.join(PLUGIN, 'engine', 'operations', 'app-list.js');
const kind = process.env.KIND;
const realLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (kind && Module._resolveFilename(request, parent, isMain) === target) {
    if (kind === 'evaluation') throw Object.assign(new Error('planted load failure of app-list.js'), { code: 'PLANTED_LOAD_FAILURE' });
    if (kind === 'missing') throw Object.assign(new Error("Cannot find module './app-list.js'"), { code: 'MODULE_NOT_FOUND' });
    const own = realLoad.apply(this, arguments);
    return kind === 'service' ? { ...own, services: ['no-such-service'] } : { ...own, result: undefined };
  }
  return realLoad.apply(this, arguments);
};
const { createEngine } = require(path.join(PLUGIN, 'engine', 'index.js'));
const { SERVICES } = require(${JSON.stringify(path.join(SORTED_TESTS_DIR, '..', '..', 'engine', 'tests', 'helpers', 'node-url-facts.js'))});
(async () => {
  // The operation's port answers every read and records it; each request's input records every way it is looked at.
  const reads = [];
  const environment = new Proxy({}, {
    get: (_, name) => { reads.push(String(name)); return async () => []; },
    has: () => true,
    getOwnPropertyDescriptor: (_, name) => { reads.push(String(name)); return { value: async () => [], writable: true, enumerable: true, configurable: true }; },
  });
  const engine = createEngine({ environment }, { profile: 'local', capabilities: ['environment'], diagnostics: process.env.DIAGNOSTICS, services: SERVICES });
  const runs = [];
  const thrown = [];
  for (const [at0, [op, given]] of [['app.list', { search: 'a' }], ['app.list', { search: 'a' }], ['spec.validate', { spec: require(${JSON.stringify(SPEC)}) }]].entries()) {
    const looks = [];
    const input = new Proxy(given, Object.fromEntries(['ownKeys', 'getOwnPropertyDescriptor', 'get', 'has', 'getPrototypeOf', 'isExtensible'].map((name) => [name, (t, ...rest) => { looks.push(name); return Reflect[name](t, ...rest); }])));
    // The request's own \`input\` is watched too: a look at that property, or at the request's keys, before the descriptor is
    // checked is a look at the request. The second request holds it through a getter, which counts each call.
    const requestLooks = [];
    const watched = (name) => (t, key, ...rest) => { if (name === 'ownKeys' || key === 'input') requestLooks.push(name); return Reflect[name](t, ...(name === 'ownKeys' ? [] : [key]), ...rest); };
    const request = at0 === 1
      ? Object.defineProperty({ op }, 'input', { get: () => { requestLooks.push('getter'); return input; }, enumerable: true, configurable: true })
      : new Proxy({ op, input }, Object.fromEntries(['ownKeys', 'getOwnPropertyDescriptor', 'get', 'has'].map((name) => [name, watched(name)])));
    const before = reads.length;
    const at = { op };
    try {
      const envelope = await engine.run(request);
      at.answered = envelope.ok ? { ok: true, op: envelope.op } : { ok: false, op: envelope.op, code: envelope.error.code, outcome: envelope.error.outcome, message: envelope.error.message };
    } catch (err) {
      // Identity is compared here, before the error is reduced to plain fields: a rejection handed to an earlier run is not fresh.
      at.thrown = { isError: err instanceof Error, code: err.code, message: err.message, cause: Object.getOwnPropertyDescriptor(err, 'cause') !== undefined, earlier: thrown.includes(err) };
      thrown.push(err);
    }
    at.looks = looks.length;
    at.requestLooks = requestLooks.length;
    at.portReads = reads.length - before;
    runs.push(at);
  }
  process.stdout.write(JSON.stringify(runs));
})();
`;
test('the public entry answers a descriptor that cannot be loaded or checked in its own words: under full a neutral rejection, under safe the operation\'s failure', () => {
  const publicRuns = (env) => {
    const r = spawnSync(process.execPath, ['-e', PUBLIC], { cwd: PLUGIN, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', ...env } });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const failed = {
    full: { thrown: { isError: true, code: 'RUN_FAILED', message: 'the run failed outside its operation; what was thrown is not handed back', cause: false, earlier: false } },
    safe: { answered: { ok: false, op: 'app.list', code: 'OPERATION_FAILED', outcome: 'nothing', message: "operation 'app.list' failed; it changed nothing" } },
  };
  for (const kind of ['evaluation', 'missing', 'result', 'service']) {
    for (const diagnostics of ['full', 'safe']) {
      const [first, second, other] = publicRuns({ KIND: kind, DIAGNOSTICS: diagnostics });
      for (const run of [first, second]) assert.deepEqual(run, { op: 'app.list', ...failed[diagnostics], looks: 0, requestLooks: 0, portReads: 0 }, `${kind}, ${diagnostics}`);
      assert.deepEqual([other.thrown, other.answered], [undefined, { ok: true, op: 'spec.validate' }], `${kind}, ${diagnostics}: another operation answers for itself`);
    }
  }
  // Control: the operation as shipped looks at its input and reads its port, so the zeros above are the plants' doing.
  for (const diagnostics of ['full', 'safe']) {
    const [shipped] = publicRuns({ DIAGNOSTICS: diagnostics });
    assert.ok(shipped.looks > 0 && shipped.requestLooks > 0 && shipped.portReads > 0, `${diagnostics}: ${JSON.stringify(shipped)}`);
  }
});

// ---- the public preflight: a confirmation, never a registry object ----
// engine/index.js checkedOperation(id) is what a host that names several operations before it runs any asks. It answers strict `true`
// once that one descriptor loaded and passed the full check, and strict `undefined` for a name that is not registered (one every
// object answers to, such as 'constructor', and a value that is not a string included): never the registry's descriptor, nor a copy
// of one. A descriptor that cannot be loaded or checked throws its ORIGINAL error as the call is made — the call is outside run, like
// the engine's creation, so the run's own rule (engine/redaction.js finish) is not its answer. It loads that one descriptor and no
// other operation's file. The plants on app.list are the PUBLIC child's (above); `original` is identity with the error the plant threw.
const PREFLIGHT = `
const path = require('node:path');
const Module = require('node:module');
const PLUGIN = ${JSON.stringify(PLUGIN)};
const target = path.join(PLUGIN, 'engine', 'operations', 'app-list.js');
const kind = process.env.KIND;
let planted = null;
const realLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (kind && Module._resolveFilename(request, parent, isMain) === target) {
    if (kind === 'evaluation') throw (planted = Object.assign(new Error('planted load failure of app-list.js'), { code: 'PLANTED_LOAD_FAILURE' }));
    const own = realLoad.apply(this, arguments);
    return kind === 'service' ? { ...own, services: ['no-such-service'] } : { ...own, result: undefined };
  }
  return realLoad.apply(this, arguments);
};
const rel = (f) => path.relative(PLUGIN, f).split(path.sep).join('/');
const operationFiles = () => Object.keys(require.cache).filter((f) => f.startsWith(PLUGIN + path.sep)).map(rel)
  .filter((f) => f.startsWith('engine/operations/') && !f.slice('engine/operations/'.length).includes('/') && !['engine/operations/index.js', 'engine/operations/registry.js'].includes(f)).sort();
const { checkedOperation } = require(path.join(PLUGIN, 'engine', 'index.js'));
const out = { before: operationFiles(), asks: [] };
for (const id of JSON.parse(process.env.IDS)) {
  const at = { id };
  try {
    const answer = checkedOperation(id);
    at.answer = answer === true ? 'true' : answer === undefined ? 'undefined' : 'another value: ' + (answer === null ? 'null' : typeof answer);
  } catch (err) {
    at.thrown = { original: planted === null ? null : err === planted, code: err.code, message: err.message };
  }
  at.loaded = operationFiles();
  out.asks.push(at);
}
// The registry's own words for the descriptor it refuses, to compare with what the public preflight threw.
if (kind && kind !== 'evaluation') {
  try { require(path.join(PLUGIN, 'engine', 'operations', 'registry.js')).findOperation('app.list'); } catch (err) { out.registry = err.message; }
}
process.stdout.write(JSON.stringify(out));
`;
test('the public preflight answers true for a descriptor that loaded and passed the check, undefined for no operation, and throws the original error otherwise', () => {
  const preflight = (env) => {
    const r = spawnSync(process.execPath, ['-e', PREFLIGHT], { cwd: PLUGIN, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', ...env } });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const UNREGISTERED = ['no.such.operation', 'constructor', '__proto__', 'toString', 'hasOwnProperty', null, 7];
  const shipped = preflight({ IDS: JSON.stringify(['app.list', ...UNREGISTERED]) });
  assert.deepEqual(shipped.before, [], 'the entry loaded an operation\'s file');
  assert.deepEqual(shipped.asks, [
    // A hosted engine runs app.list from a file of its own, and the preflight checks both (engine/index.js checkedOperation).
    { id: 'app.list', answer: 'true', loaded: ['engine/operations/app-list-hosted.js', 'engine/operations/app-list.js'] },
    ...UNREGISTERED.map((id) => ({ id, answer: 'undefined', loaded: ['engine/operations/app-list-hosted.js', 'engine/operations/app-list.js'] })),
  ]);
  // An evaluation throw: the very error the module threw, and no operation's file loaded.
  const evaluation = preflight({ KIND: 'evaluation', IDS: JSON.stringify(['app.list', 'no.such.operation']) });
  assert.deepEqual(evaluation.asks, [
    { id: 'app.list', thrown: { original: true, code: 'PLANTED_LOAD_FAILURE', message: 'planted load failure of app-list.js' }, loaded: [] },
    { id: 'no.such.operation', answer: 'undefined', loaded: [] },
  ]);
  // A descriptor the check refuses (the registry's check of its result schema; the engine's check of the services it declares): the
  // check's own error, in the registry's words — not the engine's RUN_FAILED — and no other operation's file loaded.
  for (const kind of ['result', 'service']) {
    const checked = preflight({ KIND: kind, IDS: JSON.stringify(['app.list']) });
    const [ask] = checked.asks;
    assert.match(checked.registry || '', /app\.list/, `${kind}: the registry refused the plant (control)`);
    assert.deepEqual(ask, { id: 'app.list', thrown: { original: null, message: checked.registry }, loaded: ['engine/operations/app-list.js'] }, kind);
  }
});

// The Node engine's entry (host/engine-node-core.js run) loads the operation a request names before it looks at the request's
// input: with every descriptor loaded as the engine was made, an operation that could not be loaded was the answer before any
// request existed. The input here records every way it can be looked at; the request is handed as it is and in a holder
// (heldRequest), as lint-app-spec.js and verify-model-app.js hand theirs. The descriptor fails to load (PLANT) or loads without its
// result schema (DEFECT), which the registry's check refuses; either way the command line is handed the original error.
const WATCHED = `
const path = require('node:path');
const Module = require('node:module');
const PLUGIN = ${JSON.stringify(PLUGIN)};
const plant = process.env.PLANT ? path.join(PLUGIN, process.env.PLANT) : null;
const defect = process.env.DEFECT ? path.join(PLUGIN, process.env.DEFECT) : null;
const realLoad = Module._load;
Module._load = function (request, parent, isMain) {
  const file = (plant || defect) && Module._resolveFilename(request, parent, isMain);
  if (plant && file === plant) throw Object.assign(new Error('planted load failure of ' + process.env.PLANT), { code: 'PLANTED_LOAD_FAILURE' });
  if (defect && file === defect) return { ...realLoad.apply(this, arguments), result: undefined };
  return realLoad.apply(this, arguments);
};
const { createNodeEngine, heldRequest } = require(path.join(PLUGIN, 'scripts', 'host', 'engine-node-core.js'));
(async () => {
  const out = {};
  for (const form of ['bare', 'held']) {
    const looks = [];
    const trap = (name) => (target, ...rest) => { looks.push(name); return Reflect[name](target, ...rest); };
    const input = new Proxy({ spec: {} }, Object.fromEntries(['ownKeys', 'getOwnPropertyDescriptor', 'get', 'has', 'getPrototypeOf', 'isExtensible'].map((name) => [name, trap(name)])));
    const request = { op: 'spec.lint', input };
    const engine = createNodeEngine({ env: {} });
    try {
      const envelope = await engine.run(form === 'held' ? heldRequest(request) : request);
      out[form] = { answered: envelope.op, looks: looks.length };
    } catch (err) {
      out[form] = { thrown: { message: err.message, code: err.code }, looks: looks.length };
    }
  }
  process.stdout.write(JSON.stringify(out));
})();
`;
test('the Node engine loads the operation a request names before it looks at the request\'s input, held or not', () => {
  const watched = (env) => {
    const r = spawnSync(process.execPath, ['-e', WATCHED], { cwd: PLUGIN, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1', ...env } });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const failure = { message: 'planted load failure of engine/operations/spec-lint.js', code: 'PLANTED_LOAD_FAILURE' };
  assert.deepEqual(watched({ PLANT: 'engine/operations/spec-lint.js' }), { bare: { thrown: failure, looks: 0 }, held: { thrown: failure, looks: 0 } });
  // The registry's own words for the descriptor it refuses, as the check of every descriptor says them.
  const checked = watched({ DEFECT: 'engine/operations/spec-lint.js' });
  assert.match(checked.bare.thrown && checked.bare.thrown.message, /spec\.lint/, JSON.stringify(checked));
  assert.notEqual(checked.bare.thrown.code, 'RUN_FAILED', 'the command line is handed the original error');
  assert.deepEqual(checked, { bare: { thrown: checked.bare.thrown, looks: 0 }, held: { thrown: checked.bare.thrown, looks: 0 } });
  // Control: an operation that loads is handed its input, which is then looked at.
  const control = watched({});
  for (const form of ['bare', 'held']) assert.ok(control[form].looks > 0, `${form}: the input of a loadable operation was not looked at (${JSON.stringify(control[form])})`);
});

// A batch names all its operations before it runs any (scripts/modelapps.js): one whose descriptor cannot be loaded, or is refused by
// the registry's check, on a LATER line fails the batch before its first line runs — nothing printed — with the original error, as
// when every descriptor loaded with the engine. A batch prints its answers when every line has run, so whether line one ran is
// recorded at spec.lint's own run; it runs, and prints its envelope, when nothing is planted (the control).
test('a batch whose later operation\'s descriptor cannot be loaded or checked fails before its first line, with the original error', () => {
  const os = require('node:os');
  const target = path.join(PLUGIN, 'engine', 'operations', 'spec-render.js');
  const first = path.join(PLUGIN, 'engine', 'operations', 'spec-lint.js');
  const batchRun = (kind) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lazy-batch-'));
    try {
      fs.copyFileSync(SPEC, path.join(dir, 'app-spec.json'));
      fs.writeFileSync(path.join(dir, 'batch.json'), JSON.stringify([['spec.lint', '--spec', '@app-spec.json'], ['spec.render', '--spec', '@app-spec.json', '--view', 'app']]));
      fs.writeFileSync(path.join(dir, 'plant.js'), [
        "const Module = require('node:module');",
        'globalThis.ran = [];',
        'const realLoad = Module._load;',
        'Module._load = function (request, parent, isMain) {',
        `  if (Module._resolveFilename(request, parent, isMain) === ${JSON.stringify(first)}) {`,
        '    const own = realLoad.apply(this, arguments);',
        '    const run = own.run;',
        "    if (typeof run === 'function' && run.recorded !== true) own.run = Object.assign(function (...given) { globalThis.ran.push('spec.lint'); return run.apply(this, given); }, { recorded: true });",
        '    return own;',
        '  }',
        `  if (Module._resolveFilename(request, parent, isMain) === ${JSON.stringify(target)}) {`,
        `    if (${JSON.stringify(kind)} === 'evaluation') throw Object.assign(new Error('planted load failure of spec-render.js'), { code: 'PLANTED_LOAD_FAILURE' });`,
        `    if (${JSON.stringify(kind)} === 'result') return { ...realLoad.apply(this, arguments), result: undefined };`,
        '  }',
        '  return realLoad.apply(this, arguments);',
        '};',
      ].join('\n'));
      const script = `(async () => {
        let failure = null;
        try { await require(${JSON.stringify(path.join(PLUGIN, 'scripts', 'modelapps.js'))}).main(['--batch', '@batch.json']); } catch (e) { failure = { name: e.name, code: e.code, message: e.message }; }
        require('node:fs').writeFileSync(3, JSON.stringify({ failure, ran: globalThis.ran }));
      })();`;
      const r = spawnSync(process.execPath, ['--require', path.join(dir, 'plant.js'), '-e', script], {
        cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe', 'pipe'], env: { ...process.env, NODE_OPTIONS: '', POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
      });
      return { ...JSON.parse(r.output[3]), stdout: r.stdout };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  const unloadable = batchRun('evaluation');
  assert.deepEqual(unloadable, { failure: { name: 'Error', code: 'PLANTED_LOAD_FAILURE', message: 'planted load failure of spec-render.js' }, ran: [], stdout: '' });
  const refused = batchRun('result');
  assert.match(refused.failure && refused.failure.message, /spec\.render/, JSON.stringify(refused));
  assert.deepEqual([refused.ran, refused.stdout], [[], ''], 'the first line ran');
  const control = batchRun('none');
  assert.equal(control.failure, null, JSON.stringify(control.failure));
  assert.deepEqual(control.ran, ['spec.lint'], 'control: the batch\'s first line runs');
  assert.match(control.stdout, /"op":"spec\.lint"/, 'control: the batch\'s first line prints its envelope');
});

// The batch preflight asks the registry and loads nothing else: with nothing named it loads no engine.
test('the dispatcher\'s preflight of no operation loads no engine', () => {
  const script = `const host = require(${JSON.stringify(path.join(PLUGIN, 'scripts', 'host', 'engine-node-host.js'))}); const before = Object.keys(require.cache).length; host.loadImplementationsOf([]);
    process.stdout.write(JSON.stringify({ added: Object.keys(require.cache).slice(before).map((f) => require('node:path').relative(${JSON.stringify(PLUGIN)}, f).split(require('node:path').sep).join('/')) }));`;
  const r = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '' } });
  assert.equal(r.status, 0, r.stderr);
  const { added } = JSON.parse(r.stdout);
  assert.ok(!added.includes('engine/index.js') && !added.includes('engine/create-with-profile.js'), `the preflight loaded ${added.join(', ')}`);
});
