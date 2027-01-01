'use strict'; // @test area=cli layer=unit kind=guard
// engine/support/lazy-functions.js hands a file forwarders to a heavy module's functions, loading the module at the first call, and
// passes an entry's re-exported library function on through a getter. This guard pins both against what the destructuring
// `require` they replace did:
// - a forwarder captures each function once (at the first call of its group) and calls it bare, so a module whose export is
//   replaced later is not re-read and the module is never `this`;
// - every name taken through it is a plain function of its module (a constant or a class would silently become a forwarder);
// - the entry scripts and the operation descriptors write no hand-made `(...) => require(m).name(...)` forwarder (it re-reads the
//   export at every call and calls it as a method of the module): they take the name through `lazyFunctions`;
// - a group's prepare (`[PREPARE]`) loads the module ahead of the first call, once, so a read that is acquired before it runs does no
//   loading while it runs.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { lazyFunctions, lazyExport, PREPARE } = require('../../../../../../plugins/model-apps/engine/support/lazy-functions.js');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const HELPER = require.resolve('../../../../../../plugins/model-apps/engine/support/lazy-functions.js');

function productFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) { if (entry.name !== 'tests' && entry.name !== 'node_modules') out.push(...productFiles(full)); } else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

// The shapes taken through the helper, e.g.
//   const { verifySpec, readerFor } = lazyFunctions(() => require('./host/verify-spec.js'));
//   assertDashboardRecordsClear: lazyFunctions(() => require('./host/dashboard-create-journal.js')).assertDashboardRecordsClear,
const GROUP = /const \{([^}]+)\} = (?:require\('[^']+'\)\.)?lazyFunctions\(\(\) => require\('([^']+)'\)\)/g;
const MEMBER = /lazyFunctions\(\(\) => require\('([^']+)'\)\)\.(\w+)/g;
// A hand-made forwarder, whatever its parameters, e.g.
//   const lintReport = (...args) => require('../engine/features/app/lint-report.js').lintReport(...args);
//   const normalizeLanguageCode = (raw) => require('./app-spec.js').normalizeLanguageCode(raw);
//   assertDashboardRecordsClear: (...args) => require('./host/dashboard-create-journal.js').assertDashboardRecordsClear(...args),
const HAND_MADE = /(?:const (\w+) = |(\w+): )\([^)]*\) => require\('[^']+'\)\.(\w+)\(/g;

function uses() {
  const found = [];
  // The helper's own comment shows the shape with a placeholder module, so it is not a use.
  for (const file of productFiles(PLUGIN).filter((f) => f !== HELPER)) {
    const text = fs.readFileSync(file, 'utf8');
    // `[PREPARE]: loadX` takes the group's prepare, not a function of the module.
    for (const m of text.matchAll(GROUP)) for (const name of m[1].split(',').map((s) => s.trim()).filter((s) => s && !/^\[PREPARE\]\s*:/.test(s))) found.push({ file, spec: m[2], name });
    for (const m of text.matchAll(MEMBER)) found.push({ file, spec: m[1], name: m[2] });
  }
  return found;
}

test('every name taken lazily is a plain function of its module', () => {
  const found = uses();
  assert.ok(found.length >= 80, `the scan finds the entries' and descriptors' lazy names (${found.length})`);
  assert.ok(found.some((u) => u.file.includes(`${path.sep}operations${path.sep}`)), 'the operation descriptors are scanned');
  const wrong = [];
  for (const { file, spec, name } of found) {
    const value = require(path.resolve(path.dirname(file), spec))[name];
    const plain = typeof value === 'function' && !/^class\b/.test(Function.prototype.toString.call(value));
    if (!plain) wrong.push(`${path.relative(PLUGIN, file)}: ${name} from ${spec} is ${typeof value === 'function' ? 'a class' : typeof value}`);
  }
  assert.deepEqual(wrong, []);
});

test('entry scripts and operation descriptors take a lazy function through lazyFunctions, not a hand-made forwarder', () => {
  const scoped = [
    ...fs.readdirSync(path.join(PLUGIN_ROOT, 'scripts')).filter((f) => f.endsWith('.js')).map((f) => path.join(PLUGIN_ROOT, 'scripts', f)),
    ...fs.readdirSync(path.join(PLUGIN, 'engine', 'operations')).filter((f) => f.endsWith('.js')).map((f) => path.join(PLUGIN, 'engine', 'operations', f)),
    path.join(PLUGIN, 'scripts', 'host', 'dataverse-auth.js'),
  ];
  const handMade = [];
  for (const file of scoped) {
    for (const m of fs.readFileSync(file, 'utf8').matchAll(HAND_MADE)) {
      // Only a forwarder that stands in for the export of the same name is a destructured require in disguise; a function that
      // computes something else from a module (`(dir) => require(m).assertClear(dir)` named for its own purpose) is not one.
      if ((m[1] || m[2]) === m[3]) handMade.push(`${path.relative(PLUGIN, file)}: ${m[0]}`);
    }
  }
  assert.deepEqual(handMade, [], 'write `const { name } = lazyFunctions(() => require(module))` (engine/support/lazy-functions.js) instead');
});

function probeModule(dir, body) {
  const file = path.join(dir, `probe-${Math.random().toString(36).slice(2)}.js`);
  fs.writeFileSync(file, `'use strict'; globalThis.__lazyProbeLoads = (globalThis.__lazyProbeLoads || 0) + 1;\n${body}\n`);
  return file;
}

test('a forwarder loads nothing until its first call, then calls the captured export bare with the same arguments, result and error', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lazy-functions-'));
  try {
    const file = probeModule(dir, "module.exports = { add(a, b) { return [this, a + b]; }, fail() { throw Object.assign(new Error('probe'), { code: 'PROBE' }); } };");
    const { add, fail } = lazyFunctions(() => require(file));
    assert.equal(globalThis.__lazyProbeLoads, undefined, 'reading the names loads nothing');
    assert.equal(add.name, 'add');
    assert.deepEqual(add(2, 3), [undefined, 5], 'a bare call: no `this`, the export\'s own result');
    assert.equal(globalThis.__lazyProbeLoads, 1);
    assert.throws(() => fail(), { message: 'probe', code: 'PROBE' });
    assert.equal(globalThis.__lazyProbeLoads, 1, 'loaded once');
    const one = lazyFunctions(() => require(file));
    assert.equal(one.add, one.add, 'the same forwarder each time a name is read');
  } finally {
    delete globalThis.__lazyProbeLoads;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the function is captured once: an export replaced after the first call is not re-read (as a destructured require)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lazy-functions-'));
  try {
    // Each stub answers with its own letter and how it was called: `plain` with no `this`, `exports` when called as a method.
    const file = probeModule(dir, 'module.exports = {};');
    const stub = (letter) => function () { return `${letter}/${this === undefined ? 'plain' : this === require(file) ? 'exports' : 'other'}`; };
    require(file).f = stub('A');
    const destructured = (() => { const { f } = require(file); return f; })();
    const { f } = lazyFunctions(() => require(file));
    const before = [destructured()];
    const now = [f()];
    require(file).f = stub('B');
    before.push(destructured());
    now.push(f());
    assert.deepEqual(before, ['A/plain', 'A/plain']);
    assert.deepEqual(now, before);
  } finally {
    delete globalThis.__lazyProbeLoads;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an operation descriptor calls its implementation as the destructured require did: captured once, bare', () => {
  // In a fresh process, so the descriptor's forwarders have captured nothing: stub A is in place before the first run, B replaces it
  // between the two runs. A destructured require (the descriptor before it loaded lazily) answered `A/plain` both times.
  const script = `'use strict';
    const impl = require(${JSON.stringify(path.join(PLUGIN, 'engine', 'features', 'app', 'app-list.js'))});
    const stub = (letter) => async function () { return letter + '/' + (this === undefined ? 'plain' : this === impl ? 'exports' : 'other'); };
    impl.listApps = stub('A');
    const op = require(${JSON.stringify(path.join(PLUGIN, 'engine', 'operations', 'app-list.js'))});
    (async () => {
      const ports = { environment: {} };
      const first = await op.run({ input: {}, ports });
      impl.listApps = stub('B');
      const second = await op.run({ input: {}, ports });
      process.stdout.write(JSON.stringify([first, second]));
    })();`;
  const r = require('node:child_process').spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), ['A/plain', 'A/plain']);
});

test('a group prepared ahead loads its module once, before any call, and captures every name taken; its calls then load nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lazy-functions-'));
  try {
    const file = probeModule(dir, 'module.exports = { add(a, b) { return a + b; }, sub(a, b) { return a - b; } };');
    let loads = 0;
    const group = lazyFunctions(() => { loads += 1; return require(file); });
    const { add, sub, [PREPARE]: prepare } = group;
    assert.equal(typeof prepare, 'function');
    assert.equal(group[PREPARE], prepare, 'one prepare per group');
    assert.equal(loads, 0, 'taking the prepare loads nothing');
    assert.equal(globalThis.__lazyProbeLoads, undefined);
    assert.equal(prepare(), undefined);
    prepare();
    assert.equal(loads, 1, 'prepared once, however often it is asked');
    // Captured at the prepare, as at a first call: an export replaced afterwards is not re-read.
    require(file).add = () => 'replaced';
    assert.deepEqual([add(2, 3), sub(5, 3)], [5, 2]);
    assert.equal(loads, 1, 'a call after the prepare loads nothing');
    const other = lazyFunctions(() => { loads += 1; return require(file); });
    assert.notEqual(other[PREPARE], prepare, 'each group has its own prepare');
    assert.equal(loads, 1, 'preparing one group loads no other');
  } finally {
    delete globalThis.__lazyProbeLoads;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a prepare whose module fails to load throws its own error and captures nothing, so the next prepare or call tries again', () => {
  let attempts = 0;
  const { f, [PREPARE]: prepare } = lazyFunctions(() => {
    attempts += 1;
    if (attempts < 3) throw Object.assign(new Error('Cannot find module'), { code: 'MODULE_NOT_FOUND' });
    return { f: () => 'loaded' };
  });
  assert.throws(() => prepare(), { code: 'MODULE_NOT_FOUND' });
  assert.throws(() => prepare(), { code: 'MODULE_NOT_FOUND' });
  assert.equal(f(), 'loaded');
  prepare();
  assert.equal(attempts, 3);
});

test('a module that fails to load throws its own error at each call and captures nothing', () => {
  let attempts = 0;
  const { f } = lazyFunctions(() => { attempts += 1; throw Object.assign(new Error('Cannot find module'), { code: 'MODULE_NOT_FOUND' }); });
  assert.throws(() => f(), { code: 'MODULE_NOT_FOUND' });
  assert.throws(() => f(), { code: 'MODULE_NOT_FOUND' });
  assert.equal(attempts, 2);
});

test('an export passed on lazily is the library function itself and loads at its first read', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lazy-functions-'));
  try {
    const file = probeModule(dir, 'module.exports = { planFor: function planFor(a, b) { return a + b; } };');
    const exported = { a: 1, planFor: undefined, b: 2 };
    lazyExport(exported, 'planFor', () => require(file).planFor);
    assert.deepEqual(Object.keys(exported), ['a', 'planFor', 'b'], 'the key keeps its place');
    assert.equal(globalThis.__lazyProbeLoads, undefined, 'nothing loads before the export is read');
    assert.equal(exported.planFor, require(file).planFor, 'the same function');
    assert.equal(exported.planFor.length, 2);
    exported.planFor = 'replaced';
    assert.equal(exported.planFor, 'replaced', 'assigning the export replaces it, as for a plain export');
  } finally {
    delete globalThis.__lazyProbeLoads;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A consumer that read the export once keeps that function, as with a plain export: replacing the library's export afterwards (a
// test double, a Node caller patching the library) does not change what the entry exports. Each entry is required in a fresh child.
test('an entry export passed on lazily is captured at its first read: replacing the library export later does not change it', () => {
  const { spawnSync } = require('node:child_process');
  for (const [entry, lib, name] of [
    ['./scripts/write-app-spec-doc.js', './engine/features/app/design-gaps.js', 'designGaps'],
    ['./scripts/build-model-app.js', './scripts/host/sdk-build.js', 'planFor'],
  ]) {
    const probe = `const e = require(${JSON.stringify(entry)}); const lib = require(${JSON.stringify(lib)});
      const A = e[${JSON.stringify(name)}]; const same = A === lib[${JSON.stringify(name)}];
      lib[${JSON.stringify(name)}] = function B() {};
      process.stdout.write(JSON.stringify([same, e[${JSON.stringify(name)}] === A]));`;
    const r = spawnSync(process.execPath, ['-e', probe], { cwd: PLUGIN, encoding: 'utf8', env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' } });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), [true, true], `${entry} ${name}: the library function at the first read, and still it after the library export is replaced`);
  }
});
