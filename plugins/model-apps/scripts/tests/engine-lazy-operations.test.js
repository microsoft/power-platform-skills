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
const fs = require('node:fs');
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
  'engine/features/commands/command-list.js': 'app.commandStates: BARS names the bars in the input and result schemas (listCommands, its run, comes with it)',
  'engine/managed/app-components.js': 'app.commandStates: TABLE_NAME checks the entity on admission (the build loads the module anyway)',
  'engine/read/prior-snapshot.js': 'app.read: PRIOR_SPEC_PATH names the file in the result schema',
  'engine/read/prior-spec.js': 'app.read: loaded with the engine core anyway',
  'engine/read/genpage-view.js': 'app.read and page.sharedCheck: GUID_RE checks page and app ids on admission',
  'engine/read/staging-publish.js': 'app.read: failureOutcome names the outcome of a refusal answered before the run',
  'engine/support/utf8.js': 'app.read and spec.writeDoc: loaded with the engine core anyway',
  'engine/features/app/connector-request.js': 'connector.describe: FORMS, SOURCES, CONNECTION_ID and plainValue check the input on admission and name the result',
  'engine/support/token-scrub.js': 'dataverse.request: the token marker and the scrub every answer goes through',
  'engine/support/readonly-operations.js': 'promotion.plan: publicError shapes the refusal of an unreadable input',
  'engine/features/pages/solution.js': 'solution.addPage: the page component names and paths its request is built from',
  'engine/features/tables/lookup-tables.js': 'table.lookupMetadata: TABLE_LOGICAL_NAME checks the input on admission',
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

// The modules a process loaded: created the engine, or ran `modelapps.js --describe` (what a host reads to learn the operations).
const LOADED = `const path = require('node:path'); const PLUGIN = ${JSON.stringify(PLUGIN)};
const loaded = () => Object.keys(require.cache).filter((f) => f.startsWith(PLUGIN + path.sep)).map((f) => path.relative(PLUGIN, f).split(path.sep).join('/'));`;
function loadedBy(script) {
  const r = spawnSync(process.execPath, ['-e', `${LOADED}\n${script}`], {
    cwd: PLUGIN, encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
  });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.slice(r.stdout.lastIndexOf('\n', r.stdout.length - 2) + 1));
}

test('creating the engine and --describe load no module of any operation\'s implementation, as read from the operation files', async () => {
  const created = new Set(loadedBy(`require(path.join(PLUGIN, 'scripts', 'host', 'engine-node-core.js')).createNodeEngine({ env: {} });
    process.stdout.write('\\n' + JSON.stringify(loaded()));`));
  const described = new Set(loadedBy(`require(path.join(PLUGIN, 'scripts', 'modelapps.js')).main(['--describe'])
    .then(() => process.stdout.write('\\n' + JSON.stringify(loaded())));`));
  const operations = operationRequires().filter(({ lazy }) => lazy.length);
  assert.ok(operations.length >= 12, `only ${operations.length} operations load anything lazily`);
  // Each operation's implementation closure, measured: the modules a process that has created the engine loads when it requires
  // what the operation's file requires inside its functions. None of them may be loaded by creating the engine or by --describe,
  // except data (engine/contract/), which every layer shares and a descriptor may load itself.
  const { spawn } = require('node:child_process');
  const closureOf = ({ lazy }) => new Promise((resolve, reject) => {
    const script = `${LOADED}
      require(path.join(PLUGIN, 'scripts', 'host', 'engine-node-core.js')).createNodeEngine({ env: {} });
      const before = new Set(loaded());
      for (const target of ${JSON.stringify(lazy.map(({ target }) => target))}) require(path.join(PLUGIN, target));
      process.stdout.write(JSON.stringify(loaded().filter((f) => !before.has(f))));`;
    const c = spawn(process.execPath, ['-e', script], { cwd: PLUGIN, env: { ...process.env, NODE_OPTIONS: '', POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
    let out = ''; let err = '';
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
    c.on('error', reject);
    c.on('close', (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(err))));
  });
  const closures = [];
  for (let i = 0; i < operations.length; i += 8) closures.push(...await Promise.all(operations.slice(i, i + 8).map(closureOf)));
  operations.forEach(({ file, lazy }, i) => {
    for (const { target, line } of lazy) {
      assert.ok(!created.has(target), `${target} (${file}:${line}, required on the operation's run) is loaded when the engine is created`);
    }
    for (const module of [...closures[i], ...lazy.map(({ target }) => target)].filter((m) => !m.startsWith('engine/contract/'))) {
      assert.ok(!described.has(module), `${module}, part of ${file}'s implementation, is loaded by modelapps.js --describe`);
    }
  });
});