'use strict'; // @test area=engine-core layer=unit kind=guard
// An operation's implementation loads on the operation's first run, not when the engine is created. The registry's descriptors (id,
// calls, input and result schemas: what admission, the profiles and `--describe` read) stay eager; the modules an operation needs
// only to RUN are listed per operation in engine/operations/index.js IMPLEMENTATIONS, which helpers/operations-catalog.js generates
// from the requires each operation file makes inside a function. Every command line constructs the engine and most run one
// operation, so an eager registry made each of them load every operation's code (and hold it in the heap for the whole run).
//
// Each case runs in a fresh child process, so require.cache shows exactly what that process loaded. The checks count modules; none
// of them measures time.
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { implementationRequires } = require('./helpers/operations-catalog.js');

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
    const r = spawnSync(process.execPath, ['--require', path.join(__dirname, 'helpers', 'fake-power-platform-preload.js'), '--require', hook,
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

const { tokenize, resolveRelative } = require('./helpers/architecture.js');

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
const isOperationFile = (m) => /^engine\/operations\/[^/]+\.js$/.test(m) && !['engine/operations/index.js', 'engine/operations/registry.js'].includes(m);

test('creating the engine and --describe evaluate no module of an operation\'s run-body closure, read from the operation sources', async () => {
  const operations = operationFiles().map(runRoots);
  assert.equal(operations.length, 37, `${operations.length} operation files were read`);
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
