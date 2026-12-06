'use strict'; // @test area=hosts layer=entry kind=guard
// The engine bundler (scripts/host/bundle-engine.js): one script a host with no module system evaluates to get the entry's
// exports. These tests pin what the bundle IS — deterministic text, Node's CommonJS semantics for the cases the engine relies
// on — and every load the bundler must refuse, with the file and line it names. What the bundle may READ is the strict check's
// business (strict-bundle.test.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const { bundleEngine } = require('../../../../../plugins/model-apps/scripts/host/bundle-engine.js');

const plant = require('./helpers/plant-engine.js').planter(test);

const evaluate = (code) => vm.runInContext(code, vm.createContext({}), { filename: 'engine.bundle.js' });
const plain = (value) => JSON.parse(JSON.stringify(value));

test('the real engine bundles to the same bytes every time, with LF line ends and the hash it reports', () => {
  const first = bundleEngine();
  const second = bundleEngine();
  assert.strictEqual(first.code, second.code);
  assert.strictEqual(first.sha256, crypto.createHash('sha256').update(first.code, 'utf8').digest('hex'));
  assert.strictEqual(first.sha256, second.sha256);
  assert.ok(!first.code.includes('\r'), 'no CR in the bundle');
  const ids = first.modules.map((m) => m.path);
  assert.deepStrictEqual(ids, [...ids].sort(), 'modules are in path order');
  assert.ok(ids.includes('index.js') && ids.every((p) => !p.startsWith('tests/')), 'the entry is in, the tests are not');
});

test('the bundle evaluates to the same exports as require(engine/index.js), with no global written', () => {
  const { code } = bundleEngine();
  const context = vm.createContext({});
  const before = vm.runInContext('Object.getOwnPropertyNames(globalThis).sort().join()', context);
  const bundled = vm.runInContext(code, context, { filename: 'engine.bundle.js' });
  assert.strictEqual(vm.runInContext('Object.getOwnPropertyNames(globalThis).sort().join()', context), before);
  assert.deepStrictEqual(Object.keys(context), []);
  const node = require('../../../../../plugins/model-apps/engine/index.js');
  assert.deepStrictEqual(Object.keys(bundled).sort(), Object.keys(node).sort());
  assert.deepStrictEqual(plain(bundled.CODES), plain(node.CODES));
  assert.deepStrictEqual(plain(bundled.PROFILES), plain(node.PROFILES));
  assert.deepStrictEqual(plain(bundled.createEngine({}, { profile: 'local' }).describe()), plain(node.createEngine({}, { profile: 'local' }).describe()));
});

test('Node CommonJS semantics: one identity per module, cycles, JSON, index.js folders, this, and a failed load', () => {
  const root = plant({
    'index.js': [
      "'use strict';",
      "const a = require('./a.js');",
      "const again = require('./a');",
      "const data = require('./data.json');",
      "const lib = require('./lib');",
      'let failures = 0;',
      "for (let i = 0; i < 2; i += 1) { try { require('./throws.js'); } catch (e) { failures += 1; } }",
      'module.exports = { same: a === again, cycle: a.seenFromB, data, lib: lib.name, thisIsExports: lib.thisIsExports, failures, loads: require(\'./counter.js\').loads() };',
    ].join('\r\n'),
    'a.js': "\uFEFFexports.early = 'early';\nconst b = require('./b.js');\nexports.seenFromB = b.sawEarly;\nrequire('./counter.js').count();\n",
    'b.js': "const a = require('./a.js');\nexports.sawEarly = a.early;\n",
    'data.json': '{ "__proto__": { "polluted": true }, "n": 1 }',
    'lib/index.js': "exports.name = 'lib';\nexports.thisIsExports = this === exports;\n",
    'throws.js': "require('./counter.js').count();\nthrow new Error('load failed');\n",
    'counter.js': 'let n = 0;\nexports.count = () => { n += 1; };\nexports.loads = () => n;\n',
  });
  const node = plain(require(path.join(root, 'index.js')));
  const bundled = plain(evaluate(bundleEngine({ root }).code));
  assert.deepStrictEqual(bundled, node);
  // Pinned outright too, so a Node change cannot move both sides at once unnoticed.
  assert.deepStrictEqual(bundled, { same: true, cycle: 'early', data: { ['__proto__']: { polluted: true }, n: 1 }, lib: 'lib', thisIsExports: true, failures: 2, loads: 3 });
});

test('a bundle with another entry, and its module list with sizes and dependencies', () => {
  const root = plant({ 'index.js': "module.exports = 'index';\n", 'tool/entry.js': "module.exports = require('../shared.js');\n", 'shared.js': "module.exports = 'shared';\n" });
  const bundle = bundleEngine({ root, entry: 'tool/entry.js' });
  assert.strictEqual(evaluate(bundle.code), 'shared');
  assert.deepStrictEqual(bundle.modules.map(({ path: p, requires }) => ({ path: p, requires })), [
    { path: 'shared.js', requires: [] },
    { path: 'tool/entry.js', requires: ['shared.js'] },
  ]);
  assert.ok(bundle.modules.every((m) => Number.isInteger(m.bytes) && Number.isInteger(m.line)));
});

test('several named entries are one module graph: a module two of them require is one copy, and each entry is checked as one', () => {
  const root = plant({
    'index.js': "module.exports = 'index';\n",
    'a.js': "const shared = require('./shared.js');\nmodule.exports = { mark: shared.mark, of: 'a' };\n",
    'b/entry.js': "const shared = require('../shared.js');\nmodule.exports = { mark: shared.mark, of: 'b' };\n",
    'shared.js': 'exports.mark = {};\n',
  });
  const both = evaluate(bundleEngine({ root, entries: { a: 'a.js', b: 'b/entry.js' } }).code);
  assert.deepStrictEqual(Object.keys(both), ['a', 'b']);
  assert.deepStrictEqual([both.a.of, both.b.of], ['a', 'b']);
  assert.strictEqual(both.a.mark, both.b.mark, 'one copy of the module both require');
  const apart = [evaluate(bundleEngine({ root, entry: 'a.js' }).code), evaluate(bundleEngine({ root, entry: 'b/entry.js' }).code)];
  assert.notStrictEqual(apart[0].mark, apart[1].mark, 'two bundles hold two copies');
  assert.throws(() => bundleEngine({ root, entries: {} }), /at least one entry/);
  assert.throws(() => bundleEngine({ root, entries: { a: 'a.js', up: '../a.js' } }), /\.\.\/a\.js/);
});

// Each refusal: the fixture file that holds it, the source, and what the message must say (file:line and the reason).
const REFUSALS = [
  ['a non-literal require', "const name = './a.js';\nrequire(name);\n", /index\.js:2: .*require of a computed name/],
  ['a require with two arguments', "require('./a.js', 1);\n", /index\.js:1: .*require of a computed name/],
  ['a bare specifier', "\nrequire('lodash');\n", /index\.js:2: .*the package 'lodash'/],
  ['a Node built-in', "require('node:fs');\n", /index\.js:1: .*the Node built-in 'node:fs'/],
  ['a Node built-in without the prefix', "require('fs');\n", /index\.js:1: .*the package 'fs'/],
  ['a path that leaves the root', "require('../outside.js');\n", /index\.js:1: .*'\.\.\/outside\.js' leaves the engine folder/],
  ['an absolute path', "require('/etc/x.js');\n", /index\.js:1: .*'\/etc\/x\.js' is an absolute path/],
  ['a file that does not exist', "require('./missing.js');\n", /index\.js:1: .*'\.\/missing\.js' does not exist/],
  ['a file of another type', "require('./a.cjs');\n", /index\.js:1: .*only \.js and \.json/],
  ['a test file', "require('./tests/helper.js');\n", /index\.js:1: .*engine\/tests\//],
  ['the vendored SDK', "require('../scripts/vendor/cds-maker-sdk.v2.core.cjs');\n", /index\.js:1: .*the vendored SDK is not bundled.*composition root/],
  ['__dirname', 'module.exports = __dirname;\n', /index\.js:1: .*__dirname/],
  ['__filename', '\n\nmodule.exports = __filename;\n', /index\.js:3: .*__filename/],
  ['module.parent', 'module.exports = module.parent;\n', /index\.js:1: .*module\.parent/],
  ['module read as a value', 'const m = module;\n', /index\.js:1: .*'module' read other than as module\.exports/],
  ['require.resolve', "module.exports = require.resolve('./a.js');\n", /index\.js:1: .*require\.resolve/],
  ['require read as a value', 'const r = require;\n', /index\.js:1: .*require read as a value/],
  ['a dynamic import', "module.exports = import('./a.js');\n", /index\.js:1: .*import\(\)/],
  ['import.meta', 'module.exports = import.meta;\n', /index\.js:1: .*import\.meta/],
];

for (const [what, source, message] of REFUSALS) {
  test(`the bundler refuses ${what}, naming the file and line`, () => {
    const root = plant({ 'index.js': source, ...(source.includes('a.cjs') ? { 'a.cjs': '' } : {}) });
    assert.throws(() => bundleEngine({ root }), message);
  });
}

test('the bundler refuses a require that differs in case from the file on disk (it would fail on Linux)', () => {
  const root = plant({ 'index.js': "require('./Other.js');\n", 'other.js': '' });
  assert.throws(() => bundleEngine({ root }), /index\.js:1: .*'\.\/Other\.js' (does not exist|differs in case from other\.js)/);
});

test('the bundler refuses a folder that would load through package.json, and an unreadable JSON module', () => {
  assert.throws(() => bundleEngine({ root: plant({ 'index.js': "require('./pkg');\n", 'pkg/package.json': '{"main":"x.js"}', 'pkg/x.js': '' }) }),
    /index\.js:1: .*'\.\/pkg' is a folder with a package\.json/);
  assert.throws(() => bundleEngine({ root: plant({ 'index.js': "require('./bad.json');\n", 'bad.json': '{ nope' }) }), /bad\.json: .*not valid JSON/);
});

test('text that only looks like a load is not one: comments, strings, templates and regular expressions', () => {
  const root = plant({
    'index.js': [
      '// require(name) and __dirname in a comment',
      "/* import('x') */ const s = 'require(\"fs\")' + \"__filename\";",
      'const t = `module.parent ${ { a: `require(x)` }.a } import(y)`;',
      "const re = /require\\(['\"]fs['\"]\\)[/]__dirname/g;",
      'const o = { require: 1, module: 2, import: 3 };',
      'module.exports = [s, t, re.source, o.require + o.module + o.import, 4 / 2 / 1];',
    ].join('\n'),
  });
  assert.deepStrictEqual(plain(evaluate(bundleEngine({ root }).code)), plain(require(path.join(root, 'index.js'))));
});

// Loads a scanner that reads tokens rather than the syntax tree gets wrong: a division after an object literal read as a
// regular expression, a U+2028 line terminator ending a comment, an escaped identifier, and the wrapper's own argument list.
const LS = '\u2028';
const HIDDEN_LOADS = [
  ['an import() after an object literal divided', 'const name = "./a.js";\nconst t = {} / import(name) / 2;\n', /index\.js:2: .*import\(\)/],
  ['an import() after a U+2028 that ends a comment', `// inert${LS}exports.x = (name) => import(name);\n`, /index\.js:2: .*import\(\)/],
  ['the wrapper\'s argument list (arguments[1] is the loader)', "module.exports = arguments[1]('./a.js');\n", /index\.js:1: .*arguments/],
  ['arguments in a top-level arrow', "module.exports = (() => arguments.length)();\n", /index\.js:1: .*arguments/],
  // A computed key is evaluated in the scope AROUND the method, accessor or class member, not in its own parameter scope.
  ['the wrapper\'s arguments in a computed method key', "module.exports = Object.keys({ [arguments[1]('./a.js')]() {} });\n", /index\.js:1: .*arguments/],
  ['the wrapper\'s arguments in a computed accessor key', "module.exports = { get [arguments[1]('./a.js')]() { return 1; } };\n", /index\.js:1: .*arguments/],
  ['the wrapper\'s arguments in a class member key', "module.exports = class { [arguments[1]('./a.js')]() {} };\n", /index\.js:1: .*arguments/],
  ['the wrapper\'s arguments in a static field key', 'module.exports = class { static [arguments.length] = 1; };\n', /index\.js:1: .*arguments/],
  ['the wrapper\'s arguments in an arrow inside a method key', "module.exports = { [(() => arguments[1])()('./a.js')]() {} };\n", /index\.js:1: .*arguments/],
  ['a parenthesized require', "module.exports = (require)('./a.js');\n", /index\.js:1: .*require read as a value/],
  ['an optional call of require', "module.exports = require?.('./a.js');\n", /index\.js:1: .*require/],
  ['require called with new', "module.exports = new require('./a.js');\n", /index\.js:1: .*require read as a value/],
  ['a template literal for a name', 'module.exports = require(`./a.js`);\n', /index\.js:1: .*require of a computed name/],
  ['require passed on', 'module.exports = [require].length;\n', /index\.js:1: .*require read as a value/],
  ['require in shorthand', 'module.exports = { require };\n', /index\.js:1: .*require read as a value/],
  ['a local binding named require', "const require = (x) => x;\nmodule.exports = require('./a.js');\n", /index\.js:1: .*declares 'require'/],
  ['a local binding named module', 'function f(module) { return module.parent; }\nmodule.exports = f;\n', /index\.js:1: .*declares 'module'/],
  ['module.require', "module.exports = module.require('./a.js');\n", /index\.js:1: .*module\.require/],
  ['module.children', 'module.exports = module.children;\n', /index\.js:1: .*module\.children/],
  ['a computed member of module', "module['exports'] = 1;\n", /index\.js:1: .*'module' read other than as module\.exports/],
  ['eval', "module.exports = eval('1');\n", /index\.js:1: .*eval/],
  ['ES module syntax', 'export const x = 1;\n', /index\.js:1: .*ES module/],
  ['a module that does not parse', 'module.exports = (;\n', /index\.js:1: .*does not parse/],
  ['a specifier with a backslash', "require('./dir\\\\a.js');\n", /index\.js:1: .*'\.\/dir\\a\.js' .*forward slashes/],
  ['a specifier with a trailing slash', "require('./lib/');\n", /index\.js:1: .*'\.\/lib\/' .*trailing/],
  ['a specifier ending in /..', "require('./lib/..');\n", /index\.js:1: .*'\.\/lib\/\.\.' .*trailing/],
];

for (const [what, source, message] of HIDDEN_LOADS) {
  test(`the bundler refuses ${what}`, () => {
    const root = plant({ 'index.js': source }); // every case is refused before a file is looked for
    assert.throws(() => bundleEngine({ root }), message);
  });
}

// The TypeScript parser reads type annotations in a .js file without an error of its own; V8 does not. Each wrapped module is
// compiled as JavaScript (never run) after the bundle is built, and a failure is mapped to the module's file and line.
test('the bundler refuses source the parser tolerates but JavaScript does not, and a with statement', () => {
  assert.throws(() => bundleEngine({ root: plant({ 'index.js': 'const x: number = 1;\nmodule.exports = x;\n' }) }), /index\.js:1: not JavaScript: /);
  assert.throws(() => bundleEngine({ root: plant({ 'index.js': "module.exports = require('./a.js');\n", 'a.js': "'use strict';\nfunction f() {\n  let y: string = '';\n  return y;\n}\nmodule.exports = f;\n" }) }),
    (error) => /^a\.js:3: not JavaScript: /.test(error.message));
  assert.throws(() => bundleEngine({ root: plant({ 'index.js': 'const o = {};\nwith (o) { module.exports = 1; }\n' }) }), /index\.js:2: .*with statement/);
});

test('the entry is spelled as a path inside the folder: no absolute, drive, network, trailing-slash or dot-segment form', () => {
  const root = plant({ 'a.js': "module.exports = 'a';\n", 'lib/b.js': "module.exports = 'b';\n" });
  for (const entry of ['/a.js', 'C:/a.js', 'C:a.js', 'a.js/', '//server/share/../../a.js', '//?/C:/a.js', 'lib//b.js', 'lib/./b.js', 'lib/../a.js', '']) {
    assert.throws(() => bundleEngine({ root, entry }), /the entry .*is not a path inside the engine folder/, JSON.stringify(entry));
  }
  assert.strictEqual(evaluate(bundleEngine({ root, entry: 'a.js' }).code), 'a');
  assert.strictEqual(evaluate(bundleEngine({ root, entry: './lib/b.js' }).code), 'b');
});

test('a require the syntax tree sees is bundled, however it is spelled: an escaped name, or after a U+2028 in a comment', () => {
  const root = plant({
    'index.js': `const a = requ\\u0069re('./a.js');\n// a comment${LS}const b = require('./b.js');\nmodule.exports = [a, b];\n`,
    'a.js': "module.exports = 'a';\n",
    'b.js': "module.exports = 'b';\n",
  });
  const bundle = bundleEngine({ root });
  assert.deepStrictEqual(bundle.modules.map((m) => m.path), ['a.js', 'b.js', 'index.js']);
  assert.deepStrictEqual(plain(evaluate(bundle.code)), ['a', 'b']);
});

test('text that is not a load stays out: a regular expression in a template or after if (…), and a method named require', () => {
  const root = plant({
    'index.js': [
      'const t = `${ /require(fake)/.source }`;',
      "let r = 0; if (true) /require(fake)/.test('') ? r = 1 : r = 2;",
      "const o = { require() { return 'method'; } };",
      "const s = { require: (x) => x }.require('./not-a-module');",
      'module.exports = [t, r, o.require(), s];',
    ].join('\n'),
  });
  assert.deepStrictEqual(plain(evaluate(bundleEngine({ root }).code)), plain(require(path.join(root, 'index.js'))));
});

test('a file whose name starts with two dots is inside the folder, not above it', () => {
  const root = plant({ 'index.js': "module.exports = require('./..ok');\n", '..ok.js': "module.exports = 'ok';\n" });
  assert.strictEqual(evaluate(bundleEngine({ root }).code), 'ok');
});

test('the entry passes the same checks as a dependency: a file inside the folder, .js or .json, not under tests/', () => {
  const root = plant({ 'index.js': '', 'tests/helper.js': "module.exports = 'test';\n", 'x.txt': "module.exports = 'text';\n" });
  assert.throws(() => bundleEngine({ root, entry: 'tests/helper.js' }), /tests\/helper\.js: .*engine\/tests\//);
  assert.throws(() => bundleEngine({ root, entry: 'x.txt' }), /x\.txt: .*only \.js and \.json/);
  assert.throws(() => bundleEngine({ root, entry: '../index.js' }), /is not a path inside the engine folder/);
  assert.throws(() => bundleEngine({ root, entry: 'missing.js' }), /missing\.js: .*does not exist/);
});

// A link anywhere below the root is refused rather than followed: it could lead outside the folder, into tests/, or give one
// file two spellings (two modules where Node has one). Windows makes a junction without elevation; elsewhere a symlink.
const link = (target, at) => fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');

test('the bundler refuses a link below the root: as the entry, out of the folder, into tests/, or as a second spelling', () => {
  const outside = plant({ 'mod.js': "module.exports = 'outside';\n" });
  const root = plant({
    'index.js': "module.exports = require('./testsAlias/helper');\n",
    'two.js': "module.exports = [require('./real/a.js'), require('./alias/a.js')];\n",
    'tests/helper.js': "module.exports = 'test';\n",
    'real/a.js': "module.exports = 'a';\n",
  });
  link(outside, path.join(root, 'outside'));
  link(path.join(root, 'tests'), path.join(root, 'testsAlias'));
  link(path.join(root, 'real'), path.join(root, 'alias'));
  assert.throws(() => bundleEngine({ root, entry: 'outside/mod.js' }), /outside\/mod\.js: .*'outside' is a link/);
  assert.throws(() => bundleEngine({ root }), /index\.js:1: .*'testsAlias' is a link/);
  assert.throws(() => bundleEngine({ root, entry: 'two.js' }), /two\.js:1: .*'alias' is a link/);
});

test('the command line writes the bundle where it is told and prints its hash and size', () => {
  const { execFileSync } = require('node:child_process');
  const root = plant({ 'index.js': "module.exports = 42;\n" });
  const out = path.join(root, 'out', 'engine.bundle.js');
  const printed = execFileSync(process.execPath, [require.resolve('../../../../../plugins/model-apps/scripts/host/bundle-engine.js'), '--root', root, '--out', out], { encoding: 'utf8' });
  const code = fs.readFileSync(out, 'utf8');
  assert.strictEqual(evaluate(code), 42);
  const sha = crypto.createHash('sha256').update(code, 'utf8').digest('hex');
  assert.match(printed, new RegExp(`sha256 ${sha}`));
  assert.match(printed, new RegExp(`${Buffer.byteLength(code)} bytes`));
  assert.match(printed, /1 module\b/);
});
