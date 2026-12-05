'use strict'; // @test area=architecture layer=unit kind=guard
// Strict check (a): the engine bundle alone, with nothing but the ECMAScript language around it.
//   - statically, the shipped bundle (engine/index.js) has no free identifier outside the allow-list, no clock, no randomness,
//     no guarded host probe and no top-level `this`; every other engine file is held to the same rule, against a committed,
//     shrink-only baseline (strict-scan-baseline.json) whose every entry says why it is there;
//   - at run time, the bundle evaluated in a realm that has ONLY the allowed globals and throws on any other read, on a clock
//     or randomness call and on a global write (helpers/strict-realm.js), answers every call exactly as the same engine does
//     under Node through `require` — and the realm records nothing;
//   - planted faults (a host global, the clock, a computed require, a path out of the folder, a global write) are each caught,
//     by the stage that should catch them, with the right message.
// What this does not prove: anything about a particular embedding engine or service (a `vm` context is Node's V8), or about a
// path the calls below do not drive. spec.validate, spec.lint and spec.render (app, form and doc views) run entirely in the
// realm: the only things the host hands over are the engine services (its URL parser, as JSON text, and the plugin version)
// and, for the steps that exercise them, a files port and a throwing plan the driver itself defines.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { bundleEngine, ENGINE_ROOT } = require('../../scripts/host/bundle-engine.js');
const { ALLOWED_GLOBALS, scanBundle, scanModuleText, createStrictRealm, judgeBaseline } = require('./helpers/strict-realm.js');
const { compareWithNode } = require('./helpers/strict-driver.js');
const plant = require('./helpers/plant-engine.js').planter(test);

const BASELINE = path.join(__dirname, 'fixtures', 'strict-scan-baseline.json');
const engineBundle = bundleEngine();
const contractBundle = bundleEngine({ entry: 'contract/index.js' });
const describeFinding = (f) => `${f.file}:${f.line} ${f.kind} ${f.detail}`;

test('the strict realm holds exactly the allowed globals and cannot make code from text', () => {
  const realm = createStrictRealm();
  const names = vm.runInContext('Object.getOwnPropertyNames(this).sort()', realm.context);
  const present = ALLOWED_GLOBALS.filter((name) => name in globalThis).sort();
  assert.deepStrictEqual([...names], present);
  // Every function's `constructor` is a trap, so code from text is refused AND recorded even where a catch swallows the error;
  // the realm's own refusal (code generation off) stands behind it.
  assert.throws(() => vm.runInContext('(function () {}).constructor("return 1")', realm.context), /a reach for code from text through 'Function'/);
  vm.runInContext('try { (async function () {}).constructor("return 1"); } catch (e) {}', realm.context);
  assert.deepStrictEqual(realm.events.map((e) => `${e.kind} ${e.name}`), ['codegen Function', 'codegen AsyncFunction']);
  assert.throws(() => vm.runInContext('eval("1")', realm.context), /a read of the global 'eval'/);
  realm.events.length = 0;
  assert.throws(() => vm.runInContext('console', realm.context), /a read of the global 'console'/);
  assert.throws(() => vm.runInContext('Math.random()', realm.context), /a call of 'Math.random'/);
  assert.throws(() => vm.runInContext('new (new Date(0).constructor)()', realm.context), /a call of 'new Date\(\)'/);
  assert.strictEqual(vm.runInContext('new Date(0).toISOString() + typeof Date.UTC(2020, 0)', realm.context), '1970-01-01T00:00:00.000Znumber');
});

test('the shipped bundle, and the contract bundle a host may load on its own, have no static finding', () => {
  assert.deepStrictEqual(scanBundle(engineBundle).map(describeFinding), []);
  assert.deepStrictEqual(scanBundle(contractBundle).map(describeFinding), []);
});

// The read (readModelApp, app.read) is in the engine (engine/read/), and the download takes it and the helpers it reports with from
// there. Every engine module the download requires, and every module of engine/read/, is held here to the bundle's rule: each bundles
// on its own (so nothing it pulls in is outside engine/), its bundle has no static finding, and it loads in the strict realm with
// nothing recorded, exporting what `require` exports. The list is read from the download's own requires and the folder, so a module
// added to either is held without an edit here. readModelApp run in the realm, over the recorded downloads, is
// scripts/tests/strict-read-model-app.test.js.
test('every engine module the download reads with bundles alone, scans clean and loads in the strict realm', () => {
  const download = fs.readFileSync(path.join(ENGINE_ROOT, '..', 'scripts', 'download-model-app.js'), 'utf8');
  const required = [...download.matchAll(/require\('\.\.\/engine\/([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(required.includes('read/model-app.js'), 'the download does not take readModelApp from engine/read/model-app.js');
  const read = fs.readdirSync(path.join(ENGINE_ROOT, 'read')).filter((name) => name.endsWith('.js')).map((name) => `read/${name}`);
  const entries = [...new Set([...required, ...read])].sort();
  for (const entry of entries) {
    const bundle = bundleEngine({ entry });
    assert.deepStrictEqual(scanBundle(bundle).map(describeFinding), [], entry);
    const realm = createStrictRealm({ mode: 'throw' });
    const loaded = realm.evaluate(bundle.code, { filename: `${entry}.bundle.js`, owner: 'engine', modules: bundle.modules });
    assert.deepStrictEqual(realm.events, [], entry);
    assert.deepStrictEqual(Object.keys(loaded).sort(), Object.keys(require(path.join(ENGINE_ROOT, entry))).sort(), entry);
  }
});

// The shared contract core the seven not-yet-native operations (app.plan/build/verify/teardown.plan/teardown, data.plan/add) run
// moved here from scripts/lib before any of those operations is itself hosted. Nothing calls these through the bundle yet, so each
// is held to the bundle's rule on its own now: a later edit that reaches for Node, the clock or a file outside engine/ fails here,
// not in the unit that first routes an operation through the engine.
const SHARED_CORE = [
  'contract/ai-app-settings.js',
  'contract/command-state-contract.js',
  'contract/configuration-artifacts.js',
  'contract/dataverse-origin.js',
  'contract/form-page-embeds.js',
  'contract/solution-component-types.js',
  'features/app/app-publication-policy.js',
  'features/app/app-roles.js',
  'features/app/app-sitemap-dangling.js',
  'features/app/op-diff.js',
  'features/app/persona-role-spec.js',
  'features/charts/visualization-support.js',
  'features/commands/command-state-read.js',
  'features/commands/command-state-run.js',
  'features/commands/command-state-transport.js',
  'features/commands/commands-by-entity.js',
  'features/dashboards/dashboard-lookup.js',
  'features/forms/form-lookup.js',
  'features/process-flows/bpf-def.js',
  'features/process-flows/business-rule-filter.js',
  'features/process-flows/workflow-reclaim-workspace.js',
  'features/security/role-lookup.js',
  'features/tables/filter-labels.js',
  'features/tables/language-code.js',
  'features/tables/status-reason-targets.js',
  'features/tables/status-reasons-keys.js',
  'features/views/default-view-enrichment.js',
  'features/views/view-def.js',
  'managed/dashboard-retained-draft.js',
  'ports/languages.js',
  'ports/promotion-codec.js',
  'ports/sdk-errors.js',
  'support/publication-withheld-text.js',
  'support/refusal.js',
  'support/sdk-errors.js',
  'support/stages.js',
  // Moved from scripts/lib for verify, teardown and sample data (scripts/tests/fold-moves/U09b.json).
  'teardown/apply-end.js',
  'teardown/guarded.js',
  // Moved from scripts/lib for teardown, the data fix, verify's translation export and the build's push preview
  // (scripts/tests/fold-moves/U09b2.json).
  'teardown/apply.js',
  'data/fix-runner.js',
  'verify/translation-labels.js',
  'build/push-preview.js',
  'transport/halt.js',
  'transport/insert-outcome.js',
  'transport/unanswered-create.js',
  // Folded from the last logic files of scripts/lib: the managed creates' checked-run registry (its one instance is the host's).
  'managed/checked-run.js',
  'gates/deferred-workflow-gate.js',
  'features/pages/prepare-genpage.js',
];

test('every shared-core engine module the operations run bundles alone, scans clean and loads in the strict realm', () => {
  for (const entry of SHARED_CORE) {
    const bundle = bundleEngine({ entry });
    assert.deepStrictEqual(scanBundle(bundle).map(describeFinding), [], entry);
    const realm = createStrictRealm({ mode: 'throw' });
    const loaded = realm.evaluate(bundle.code, { filename: `${entry}.bundle.js`, owner: 'engine', modules: bundle.modules });
    assert.deepStrictEqual(realm.events, [], entry);
    assert.deepStrictEqual(Object.keys(loaded).sort(), Object.keys(require(path.join(ENGINE_ROOT, entry))).sort(), entry);
  }
});

test('every engine file outside the tests scans clean except what the committed baseline names, and the baseline holds nothing stale', () => {
  const found = [];
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(ENGINE_ROOT, full).split(path.sep).join('/');
      if (entry.isDirectory()) { if (rel !== 'tests') walk(full); continue; }
      if (rel.endsWith('.js')) found.push(...scanModuleText(fs.readFileSync(full, 'utf8'), rel));
    }
  })(ENGINE_ROOT);
  const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8')).findings;
  for (const entry of baseline) assert.ok(typeof entry.reason === 'string' && entry.reason.length > 20, `baseline entry ${entry.file} ${entry.detail} must say why`);
  const { unwaived, stale } = judgeBaseline(found, baseline);
  assert.deepStrictEqual(unwaived.map(describeFinding), [], 'new findings: fix them, do not add them to the baseline');
  assert.deepStrictEqual(stale.map((f) => `${f.file} ${f.kind} ${f.detail} at: ${f.site}`), [], 'stale baseline entries: the baseline only shrinks — delete them');
});

test('the scanner resolves scopes as the language does and reports exactly the host reads', () => {
  const source = [
    "'use strict';",
    'const a = process.env.HOME;', // 2: a host global, with its member chain
    "if (typeof window !== 'undefined') a.x = 1;", // 3: a guarded probe
    'const b = globalThis.fetch;', // 4: globalThis is not allowed
    'const c = [Date.now(), new Date(), Date(), Math.random(), Date["now"]];', // 5: four clock reads and a computed member
    'const { now } = Date;', // 6: destructuring the clock
    'const d = [new Date(0), Date.UTC(1), Math.max(1, 2), JSON.stringify({}), undefined, NaN];', // 7: allowed
    'this.leak = 1;', // 8: top-level this
    'function f(process, { console }) { return [process.env, console, arguments]; }', // 9: shadowed by parameters
    'try { g(); } catch (window) { window.x = 1; }', // 10: hoisted g, catch binding
    'function g() { var h = 1; { let i = h; } return typeof i; }', // 11: `i` is out of its block: a free, guarded name
    'const k = function self() { return self; }; class K { m() { return this.n + K.name; } static p = this; }', // 12: names, class this
    'label: for (const [x, { y: z }] of []) { if (x || z) break label; }', // 13: labels and patterns
    'const o = { setTimeout: 1, URL }; o.setTimeout = 2;', // 14: keys and members are not reads; the shorthand `URL` is
    'module.exports = { f, k, K, b, c, d, now, o };',
  ].join('\n');
  assert.deepStrictEqual(scanModuleText(source, 'fixture.js').map((f) => `${f.line} ${f.kind} ${f.detail}`), [
    '2 free process.env.HOME (a global outside the allow-list)',
    '3 guarded typeof window (a guarded read of a host global)',
    '4 free globalThis.fetch (a global outside the allow-list)',
    "5 clock Date() (the current time, as text)",
    '5 clock Date.now',
    '5 clock Date[…] (a computed member of Date)',
    '5 clock Math.random',
    '5 clock new Date() (the current time)',
    '6 clock destructuring Date',
    '8 this this at the top level of a module (module.exports)',
    '11 guarded typeof i (a guarded read of a host global)',
    '14 free URL (a global outside the allow-list)',
  ]);
  assert.deepStrictEqual(scanModuleText('module.exports = 1;', 'sloppy.js').map((f) => f.kind), ['sloppy']);
});

const scanLines = (lines) => scanModuleText(["'use strict';", ...lines].join('\n'), 'fixture.js').map((f) => `${f.line} ${f.kind} ${f.detail}`);

test('a parameter initializer does not see the body\'s var: `typeof process` there is the global one', () => {
  assert.deepStrictEqual(scanLines(['function f(x = typeof process) { var process; return x; }', 'module.exports = f;']), [
    '2 guarded typeof process (a guarded read of a host global)',
  ]);
  assert.deepStrictEqual(scanLines(['function f(process, x = typeof process) { return x; }', 'module.exports = f;']), []);
});

test('a computed key of a method, an accessor or a class member is read in the scope around it, not its own', () => {
  assert.deepStrictEqual(scanLines([
    'const o = { [process.env.flag](process) { return process; } };', // 2: the parameter does not cover the key
    'const p = { get [process.a]() { return 1; }, set [process.b](process) {} };', // 3
    'class C { [process.c](process) {} static [process.d] = 1; static { var process = 1; } }', // 4
    'class K { [K.name]() {} }', // 5: the class's own name is in scope for its keys
    'module.exports = { o, p, C, K };',
  ]), [
    '2 free process.env.flag (a global outside the allow-list)',
    '3 free process.a (a global outside the allow-list)',
    '3 free process.b (a global outside the allow-list)',
    '4 free process.c (a global outside the allow-list)',
    '4 free process.d (a global outside the allow-list)',
  ]);
});

test('Date and Math are allowed only in their pure forms; any other reference is a finding, used or not', () => {
  assert.deepStrictEqual(scanLines([
    'const ok = [new Date(0), new Date("2020-01-01T00:00:00Z"), Date.UTC(2020, 0), Date.parse("2020-01-01T00:00:00Z"),',
    '  Math.max(1, 2), Math.floor(1.5), Math.PI, Math.SQRT2, Math.trunc(-1.5)];',
    'module.exports = ok;',
  ]), []);
  assert.deepStrictEqual(scanLines([
    'const D = Date;', // 2: an alias, on a path nothing calls
    'const later = () => new D();', // (the alias is the finding, not this line)
    'function pass(f) { return f; } pass(Date);', // 4
    'const { UTC } = Date;', // 5
    "const r = Reflect.get(Date, 'now');", // 6
    'const b = Date.bind(null);', // 7
    "const c = Date['UTC'](1);", // 8
    'const m = Math; const n = Math.max;', // 9: an alias of Math, and a pure function not called
    "const q = Math['max'](1); Math.abs = 1;", // 10
    'const p = [Date.parse(), new Date(2020, 0, 1)];', // 11: no argument; year and month read as LOCAL time
    'module.exports = { later, r, b, c, m, n, q, p, UTC };',
  ]), [
    '2 ambient Date (a reference outside new Date(x), Date.UTC(…) and Date.parse(x): an alias reaches the clock and the time zone)',
    '4 ambient Date (a reference outside new Date(x), Date.UTC(…) and Date.parse(x): an alias reaches the clock and the time zone)',
    '5 clock destructuring Date',
    '6 ambient Date (a reference outside new Date(x), Date.UTC(…) and Date.parse(x): an alias reaches the clock and the time zone)',
    '7 ambient Date.bind (a member of Date outside UTC and parse)',
    '8 clock Date[…] (a computed member of Date)',
    '9 ambient Math (a reference outside Math.<pure function>(…) and Math.<constant>)',
    '9 ambient Math.max (a reference outside Math.<pure function>(…) and Math.<constant>)',
    '10 ambient Math.abs (a reference outside Math.<pure function>(…) and Math.<constant>)',
    '10 clock Math[…] (a computed member of Math)',
    '11 ambient Date.parse() (no argument)',
    '11 ambient new Date(y, m, …) (fields read as local time)',
  ]);
});

test('members that reach the time zone, the locale or another realm\'s Function are findings on any object', () => {
  assert.deepStrictEqual(scanLines([
    'const z = new Date(0).getTimezoneOffset();', // 2
    'const l = (1234.5).toLocaleString();', // 3
    "const s = ['b', 'a'].sort((x, y) => x.localeCompare(y));", // 4
    'const h = [new Date(0).getHours(), new Date(0).getUTCHours(), new Date(0).setMonth(1), new Date(0).toDateString()];', // 5
    "const g = [].constructor.constructor('return process.env.flag');", // 6
    "const k = ({})['constructor']; const { constructor: C } = k;", // 7
    'class Own { constructor() { this.ok = 1; } }', // a class's own constructor is not a member read
    'module.exports = { z, l, s, h, g, C, Own };',
  ]), [
    '2 ambient .getTimezoneOffset (the host time zone)',
    '3 ambient .toLocaleString (the host locale)',
    '4 ambient .localeCompare (the host locale)',
    '5 ambient .getHours (local time: the host time zone)',
    '5 ambient .setMonth (local time: the host time zone)',
    '5 ambient .toDateString (local time: the host time zone)',
    '6 codegen .constructor (reaches Function, which makes code from text, possibly another realm\'s)',
    '6 codegen .constructor (reaches Function, which makes code from text, possibly another realm\'s)',
    '7 codegen .constructor (reaches Function, which makes code from text, possibly another realm\'s)',
    '7 codegen .constructor (reaches Function, which makes code from text, possibly another realm\'s)',
  ]);
  // A destructuring with a constant computed key names the member as plainly as `.constructor` does.
  assert.deepStrictEqual(scanLines([
    "const { ['constructor']: c } = {};", // 2
    'let d; ({ [`constructor`]: d } = {});', // 3
    'module.exports = { c, d };',
  ]), [
    '2 codegen .constructor (reaches Function, which makes code from text, possibly another realm\'s)',
    '3 codegen .constructor (reaches Function, which makes code from text, possibly another realm\'s)',
  ]);
});

test('the baseline is a multiset of sites: one waiver covers one occurrence, so a second one in the same file is new', () => {
  const rel = 'engine/pages/typescript-script.js';
  const file = 'pages/typescript-script.js';
  const text = fs.readFileSync(path.join(ENGINE_ROOT, 'pages', 'typescript-script.js'), 'utf8');
  const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8')).findings;
  assert.deepStrictEqual(judgeBaseline(scanModuleText(text, file), baseline.filter((f) => f.file === rel)), { unwaived: [], stale: [] });
  // The same call written a second time, word for word, in another function of the same file: the one waiver must not cover it.
  const planted = text.replace(/\n$/, '') + '\nmodule.exports.again = function again(wrapped) {\n  return Function(`return ${wrapped}`)();\n};\n';
  const { unwaived, stale } = judgeBaseline(scanModuleText(planted, file), baseline.filter((f) => f.file === rel));
  assert.deepStrictEqual(unwaived.map((f) => `${f.file} ${f.kind} ${f.name}`), [`${rel} free Function`]);
  assert.deepStrictEqual(stale, []);
});

// ── the runtime half: the same calls, in the realm and under Node (helpers/strict-driver.js) ──

test('in the strict realm the bundled engine answers every call as the engine under Node does, and touches nothing', async () => {
  const realm = createStrictRealm({ mode: 'throw' });
  const engineApi = realm.evaluate(engineBundle.code, { filename: 'engine.bundle.js', owner: 'engine', modules: engineBundle.modules });
  const { total, differ, kinds, missingKinds } = await compareWithNode(realm, { engineApi });
  assert.deepStrictEqual(await realm.drain(), [], 'work still running after the driver settled touched the host');
  assert.deepStrictEqual(realm.leaks(), [], 'the realm trapped a read, a call or a write');
  assert.deepStrictEqual(differ.slice(0, 3), [], `${differ.length} of ${total} answers differ`);
  // The comparison proves something only if the calls reached real answers of every kind.
  assert.deepStrictEqual(missingKinds, [], `answer kinds never reached (saw: ${[...kinds].join(', ')})`);
});

// ── planted faults: each caught, by the right stage, with the right message ──

// The three stages a host-bound engine passes: the bundler (what it loads), the scan (what it names), the realm (what it does).
function stages(root, call) {
  let bundle;
  try { bundle = bundleEngine({ root }); } catch (error) { return { bundler: error.message }; }
  const scan = scanBundle(bundle).map((f) => `${f.file}:${f.line} ${f.detail}`);
  const realm = createStrictRealm({ mode: 'throw' });
  let thrown = null;
  try {
    const exports = realm.evaluate(bundle.code, { filename: 'fixture.bundle.js', owner: 'engine', modules: bundle.modules });
    if (call) exports[call]();
  } catch (error) { thrown = error.message; }
  return { scan, thrown, leaks: realm.leaks() };
}

test('planted: a read of process.env is named by the scan and trapped by the realm, at its file and line', () => {
  const root = plant({
    'index.js': "'use strict';\nconst env = require('./lib/env.js');\nexports.home = () => env.home();\n",
    'lib/env.js': "'use strict';\n\nexports.home = function home() {\n  return process.env.HOME;\n};\n",
  });
  const got = stages(root, 'home');
  assert.deepStrictEqual(got.scan, ['engine/lib/env.js:4 process.env.HOME (a global outside the allow-list)']);
  assert.strictEqual(got.thrown, "strict realm: a read of the global 'process' at engine/lib/env.js:4");
  assert.deepStrictEqual(got.leaks, ['read process at engine/lib/env.js:4 (engine)']);
});

test('planted: Date.now() is named by the scan and trapped by the realm; so is an alias of Date, by both', () => {
  const direct = stages(plant({ 'index.js': "'use strict';\nexports.stamp = () => Date.now();\n" }), 'stamp');
  assert.deepStrictEqual(direct.scan, ['engine/index.js:2 Date.now']);
  assert.strictEqual(direct.thrown, "strict realm: a call of 'Date.now' at engine/index.js:2");
  const alias = stages(plant({ 'index.js': "'use strict';\nconst D = Date;\nexports.stamp = () => new D();\n" }), 'stamp');
  assert.deepStrictEqual(alias.scan, ['engine/index.js:2 Date (a reference outside new Date(x), Date.UTC(…) and Date.parse(x): an alias reaches the clock and the time zone)']);
  assert.strictEqual(alias.thrown, "strict realm: a call of 'new Date()' at engine/index.js:3");
});

test('planted: a computed require and a require out of the folder are refused by the bundler, naming the file and line', () => {
  const computed = stages(plant({ 'index.js': "'use strict';\nconst name = 'a';\nmodule.exports = require('./' + name);\n", 'a.js': '' }));
  assert.match(computed.bundler, /^index\.js:3: a require of a computed name/);
  const outside = stages(plant({ 'index.js': "'use strict';\n\nmodule.exports = require('../outside.js');\n" }));
  assert.match(outside.bundler, /^index\.js:3: .*'\.\.\/outside\.js' leaves the engine folder/);
});

test('planted: a global write is named by the scan and trapped by the realm, whether it sets, defines or deletes', () => {
  const strict = stages(plant({ 'index.js': "'use strict';\nexports.leak = () => { leaked = 1; };\n" }), 'leak');
  assert.deepStrictEqual(strict.scan, ['engine/index.js:2 leaked (a global outside the allow-list)']);
  assert.strictEqual(strict.thrown, "strict realm: a write of the global 'leaked' at engine/index.js:2");
  // A sloppy module reaches the global object as a plain call's `this`. A DEFINITION on it never reaches the global's
  // prototype, and one deleted again leaves no new global behind; the realm traps it where it is made.
  const sloppy = stages(plant({ 'index.js': "exports.leak = function () {\n  const g = (function () { return this; })();\n  Object.defineProperty(g, 'later', { value: 42, configurable: true });\n  const v = g.later;\n  delete g.later;\n  return v;\n};\n" }), 'leak');
  assert.deepStrictEqual(sloppy.scan, ["engine/index.js:1 a module not in strict mode (a plain call's `this` is the global object, a stray assignment makes a global)"]);
  assert.strictEqual(sloppy.thrown, "strict realm: a write of the global 'later' at engine/index.js:3");
  assert.deepStrictEqual(sloppy.leaks, ['write later at engine/index.js:3 (engine)']);
  // An allowed global is written too: every host shares the standard built-ins, so the engine must not replace one.
  const replaced = stages(plant({ 'index.js': "'use strict';\nexports.swap = () => { Map = Set; };\n" }), 'swap');
  assert.deepStrictEqual(replaced.scan, ['engine/index.js:2 Map (a write of a global: every host shares the standard built-ins)']);
  assert.strictEqual(replaced.thrown, "strict realm: a write of the global 'Map' at engine/index.js:2");
});

// The realm stage once more, judged only after the event loop has drained (realm.drain), so work the engine detaches from a
// call — a promise chain nobody awaits — is judged too. `early` is what a check that stops when the call returns would see.
async function settled(root, call, ...args) {
  const bundle = bundleEngine({ root });
  const realm = createStrictRealm({ mode: 'throw' });
  let thrown = null;
  let value;
  try {
    value = await realm.evaluate(bundle.code, { filename: 'fixture.bundle.js', owner: 'engine', modules: bundle.modules })[call](...args);
  } catch (error) { thrown = error.message; }
  const early = realm.leaks();
  const late = await realm.drain();
  return { scan: scanBundle(bundle).map((f) => `${f.file}:${f.line} ${f.detail}`), value, thrown, early, late, leaks: realm.leaks() };
}

test('planted: work the engine detaches from a call is judged after the event loop drains, not when the call returns', async () => {
  const root = plant({
    'index.js': "'use strict';\nconst D = Date;\nexports.go = () => {\n  (async () => {\n    for (let i = 0; i < 32; i += 1) await 0;\n    try { D.now(); } catch (error) { /* swallowed */ }\n  })();\n  return 42;\n};\n",
  });
  const got = await settled(root, 'go');
  assert.strictEqual(got.value, 42);
  assert.strictEqual(got.thrown, null);
  assert.deepStrictEqual(got.early, [], 'when the call returns the detached loop has not reached Date.now yet');
  assert.deepStrictEqual(got.late, ['clock Date.now at engine/index.js:6 (engine)']);
  assert.deepStrictEqual(got.leaks, got.late);
});

test('planted: the time zone and the locale, reached by names no scan can read, are trapped when they run', async () => {
  const root = plant({
    'index.js': [
      "'use strict';",
      'const name = (a, b) => a + b;',
      "exports.zone = () => new Date(0)[name('getTimezone', 'Offset')]();",
      "exports.money = () => (1234.5)[name('toLocale', 'String')]();",
      "exports.order = () => 'a'[name('locale', 'Compare')]('b');",
      'exports.text = () => String(new Date(0));',
      "exports.fields = () => new (Object.getPrototypeOf(new Date(0))[name('constr', 'uctor')])(2020, 0).valueOf();",
      "exports.local = () => new Date(['2020-01-01', 'T00:00:00'].join('')).valueOf();",
      "exports.utc = () => [new Date('2020-01-01T00:00:00Z').valueOf(), Date.parse('2020-01-01T00:00Z'), new Date(0).getUTCHours()].join();",
      '',
    ].join('\n'),
  });
  const expected = {
    zone: "a call of 'Date.prototype.getTimezoneOffset' at engine/index.js:3",
    money: "a call of 'Number.prototype.toLocaleString' at engine/index.js:4",
    order: "a call of 'String.prototype.localeCompare' at engine/index.js:5",
    text: "a call of 'Date.prototype.toString' at engine/index.js:6",
    fields: "a call of 'new Date(y, m, …)' at engine/index.js:7",
    local: "a call of 'new Date(text without a UTC offset)' at engine/index.js:8",
  };
  for (const [call, message] of Object.entries(expected)) {
    const got = await settled(root, call);
    assert.deepStrictEqual(got.scan, [], 'none of these is visible to the scan');
    assert.strictEqual(got.thrown, `strict realm: ${message}`, call);
  }
  const utc = await settled(root, 'utc');
  assert.deepStrictEqual([utc.thrown, utc.value, utc.leaks], [null, '1577836800000,1577836800000,0', []], 'the UTC forms stay usable');
});

// What the realm's Date accepts, for construction and for Date.parse: a number, a Date, or text in the ECMA-262 date-time
// form WITH a UTC designator or offset. Anything else is refused before any conversion runs — an object's valueOf or
// toString would otherwise supply local-time text after the check (or a different text to the check and to the parse).
test('the realm\'s Date takes a number, a Date or UTC text only, and converts nothing it was not given as one', () => {
  const realm = createStrictRealm({ mode: 'throw' });
  const run = (code) => { try { return vm.runInContext(`{ ${code} }`, realm.context); } catch (error) { return `refused: ${error.message.replace(/ at .*/, '')}`; } };
  const other = "strict realm: a call of 'new Date(a value other than a number, a Date or text with a UTC offset)'";
  const text = "strict realm: a call of 'new Date(text without a UTC offset)'";
  const parseOther = "strict realm: a call of 'Date.parse(a value other than text with a UTC offset)'";
  const parseText = "strict realm: a call of 'Date.parse(text without a UTC offset)'";
  const refused = {
    "let n = 0; new Date({ valueOf: () => (n += 1, '2020-01-01T00:00') }); n": `refused: ${other}`,
    "let n = 0; Date.parse({ toString: () => (n += 1) > 1 ? '2020-01-01T00:00' : '2020-01-01T00:00Z' })": `refused: ${parseOther}`,
    "new Date('2020-01-01T00:00:00.1Z')": `refused: ${text}`, // ECMA-262's fraction is exactly three digits
    "new Date('2020-01-01')": `refused: ${text}`, // UTC by ECMA-262's rule, but no designator says so
    "new Date('Wed, 01 Jan 2020 00:00:00 GMT')": `refused: ${text}`, // implementation-defined formats
    'new Date(undefined)': `refused: ${other}`,
    'new Date(null)': `refused: ${other}`,
    'new Date(true)': `refused: ${other}`,
    'new Date(1n)': `refused: ${other}`,
    "Date.parse('2020-01-01T00:00')": `refused: ${parseText}`,
    'Date.parse(0)': `refused: ${parseOther}`,
    'Date.parse()': "refused: strict realm: a call of 'Date.parse() (no argument)'",
  };
  for (const [code, answer] of Object.entries(refused)) assert.strictEqual(run(code), answer, code);
  assert.deepStrictEqual(run("[0, NaN, 1.5].map((n) => new Date(n).valueOf()).join()"), '0,NaN,1');
  assert.strictEqual(run('new Date(new Date(5)).valueOf()'), 5);
  assert.strictEqual(run('(d) => new Date(d).valueOf()')(new Date(7)), 7, 'a Date of another realm is a Date');
  assert.strictEqual(run("[new Date('2020-01-01T00:00:00.123Z'), new Date('2020-01-01T01:00+01:00'), new Date('+002020-01-01T00:00Z')].map((d) => d.valueOf()).join()"),
    '1577836800123,1577836800000,1577836800000');
  assert.strictEqual(run("Date.parse('2020-01-01T00:00:00-08:00')"), 1577865600000);
  assert.deepStrictEqual(realm.events.map((e) => e.name), Object.values(refused).map((m) => m.replace(/^refused: strict realm: a call of '(.*)'$/, '$1')));
  assert.strictEqual(run('let n = 0; try { new Date({ valueOf() { n += 1; return 0; } }); } catch (e) {} n'), 0, 'valueOf ran: a conversion was attempted');
});

test('the scan flags a date literal without a UTC offset given to new Date or Date.parse', () => {
  assert.deepStrictEqual(scanLines([
    "const a = new Date('2020-01-01T00:00');", // 2
    "const b = Date.parse('2020-01-01');", // 3
    'const c = new Date(`2020-01-01T00:00:00.1Z`);', // 4: a short fraction is not the ECMA-262 form
    "const ok = [new Date('2020-01-01T00:00:00Z'), Date.parse('2020-01-01T00:00:00.000+01:00'), new Date(0)];",
    "const d = new Date(('2020-01-01T00:00'));", // 6: parentheses around the literal are the same argument
    "const e = Date.parse(((`2020-01-01`)));", // 7
    'module.exports = { a, b, c, d, e, ok };',
  ]), [
    '2 ambient new Date(text without a UTC offset)',
    '3 ambient Date.parse(text without a UTC offset)',
    '4 ambient new Date(text without a UTC offset)',
    '6 ambient new Date(text without a UTC offset)',
    '7 ambient Date.parse(text without a UTC offset)',
  ]);
});

test('planted: replacing the global object\'s prototype — the trap itself — is found when the realm drains', async () => {
  const root = plant({ 'index.js': "exports.probe = function () {\n  Object.setPrototypeOf((function () { return this; })(), Object.prototype);\n  return typeof process;\n};\n" });
  const got = await settled(root, 'probe');
  assert.deepStrictEqual([got.thrown, got.value, got.early], [null, 'undefined', []], 'with the trap gone, the probe reads as absent and nothing records it');
  assert.deepStrictEqual(got.late, ['changed the prototype of the global object']);
});
