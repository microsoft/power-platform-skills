'use strict'; // @test area=architecture layer=unit kind=guard
// Proves on small fixture trees that each architecture rule in helpers/architecture.js bites: the reader
// tells a require from a string that looks like one, Tarjan finds a cycle, hard I/O propagates through
// requires, a measurement above its baseline fails, one below it asks for --lower, and --lower never raises.
const { makeTempDir } = require('./helpers/temp-dirs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const arch = require('./helpers/architecture');

/** Writes { 'scripts/lib/a.js': 'source' } under a new temp plugin root. */
function tree(files) {
  const root = makeTempDir('arch-fixture-');
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
  return root;
}

/** A baseline folder holding the measurements of `root` today. */
function baselinesOf(root) {
  const dir = makeTempDir('arch-baselines-');
  for (const name of Object.keys(arch.measures)) {
    fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ groups: arch.measures[name](root).groups }));
  }
  return dir;
}

const lines = (n) => `${Array.from({ length: n }, (_, i) => `// ${i}`).join('\n')}\n`;

test('the reader finds requires in code and ignores them in comments, strings, templates and regexes', () => {
  const src = [
    "const fs = require('node:fs');",
    "// require('child_process')",
    "const s = \"require('os')\";",
    'const t = `require(\'http\') ${require(\'./a\')}`;',
    "const re = /require\\('net'\\)['\"]/;",
    "const lazy = () => require(`./b`);",
    'const dyn = require(name);',
    'const m = obj.require("./not-a-require");',
    "const spread = { ...require('./c') };",
  ].join('\n');
  const facts = arch.scanSource(src);
  assert.deepEqual(facts.requires.map((r) => r.spec), ['node:fs', './a', './b', './c']);
  assert.deepEqual(facts.dynamicRequires, [7]);
});

test('the reader finds process, AsyncLocalStorage, clocks, randomness and top-level let/var', () => {
  const facts = arch.scanSource([
    'let counter = 0;',
    'var legacy;',
    'const env = process.env.X;',
    'const o = { process: 1 };',
    'function f() { let local = Date.now(); return Math.random() + local; }',
    "const { AsyncLocalStorage } = require('node:async_hooks');",
  ].join('\n'));
  assert.deepEqual(facts.topLevelMutable.map((m) => m.kind), ['let', 'var']);
  assert.deepEqual(facts.processRefs.map((p) => [p.line, p.member]), [[3, true]]);
  assert.deepEqual(facts.clockOrRandom.map((c) => c.what), ['Date.now()', 'Math.random()']);
  assert.equal(facts.asyncLocalStorage.length, 1);
});

test('Tarjan counts one cycle group per strongly connected component, lazy requires included', () => {
  const root = tree({
    'scripts/lib/a.js': "require('./b');",
    'scripts/lib/b.js': "function later() { return require('./c'); }",
    'scripts/lib/c.js': "require('./a');",
    'scripts/lib/d.js': "require('./d');",
    'scripts/lib/e.js': "require('./a');",
  });
  const stats = arch.cycleStats(arch.buildGraph(root));
  assert.equal(stats.cycleGroups, 2);
  assert.deepEqual(stats.groups, [['scripts/lib/a.js', 'scripts/lib/b.js', 'scripts/lib/c.js'], ['scripts/lib/d.js']]);
  assert.equal(stats.modulesInCycles, 4);
  assert.equal(stats.edgesInCycles, 4);
});

test('hard I/O propagates through requires and through the vendored SDK, and the route is named', () => {
  const root = tree({
    'scripts/lib/pure.js': "const path = require('node:path'); module.exports = path.sep;",
    'scripts/lib/reader.js': "require('fs');",
    'scripts/lib/uses-reader.js': "require('./reader');",
    'scripts/lib/uses-sdk.js': "require('../vendor/cds-maker-sdk.v2.core.cjs');",
    'scripts/vendor/cds-maker-sdk.v2.core.cjs': "var a=require(\"fs\");var b=require('crypto');",
  });
  const nodes = arch.buildGraph(root);
  assert.deepEqual(arch.hardIoOf(nodes, 'scripts/lib/pure.js'), []);
  assert.deepEqual(arch.hardIoOf(nodes, 'scripts/lib/uses-reader.js'), ['fs']);
  assert.deepEqual(arch.hardIoOf(nodes, 'scripts/lib/uses-sdk.js'), ['fs']);
  assert.deepEqual(arch.pathToBuiltin(nodes, 'scripts/lib/uses-reader.js', 'fs'), ['scripts/lib/uses-reader.js', 'scripts/lib/reader.js']);
});

test('import-graph ratchet: a new cycle and a module that starts reaching I/O fail, naming the route', () => {
  const root = tree({ 'scripts/lib/a.js': "require('./b');", 'scripts/lib/b.js': '', 'scripts/lib/io.js': "require('fs');" });
  const baselineDir = baselinesOf(root);
  assert.equal(arch.ratchetFailure('import-graph', { root, baselineDir }), null);
  fs.writeFileSync(path.join(root, 'scripts', 'lib', 'b.js'), "require('./a'); require('./io');");
  const failure = arch.ratchetFailure('import-graph', { root, baselineDir });
  assert.match(failure, /cycles › modulesInCycles: 0 -> 2/);
  assert.match(failure, /cycles › largestCycle: 0 -> 2/);
  assert.match(failure, /hardIoKinds › scripts\/lib\/a\.js: 0 -> 1 .*fs via scripts\/lib\/a\.js -> scripts\/lib\/b\.js -> scripts\/lib\/io\.js/);
});

test('ambient-use ratchet: a library module that newly reads process, fs or async_hooks fails', () => {
  const root = tree({ 'scripts/lib/a.js': "module.exports = 1;", 'scripts/lib/old.js': 'process.exitCode = 1;' });
  const baselineDir = baselinesOf(root);
  fs.writeFileSync(path.join(root, 'scripts', 'lib', 'a.js'), "require('node:fs'); require('async_hooks'); module.exports = process.env.A;");
  const failure = arch.ratchetFailure('ambient-use', { root, baselineDir });
  for (const group of ['async_hooks', 'process', 'fs']) assert.match(failure, new RegExp(`${group} › scripts/lib/a\\.js`));
  assert.doesNotMatch(failure, /old\.js/);
});

test('ambient-use ratchet: node:async_hooks loaded any way, or AsyncLocalStorage named, in any product file is a new ambient carrier', () => {
  const root = tree({ 'scripts/lib/a.js': 'module.exports = 1;' });
  const baselineDir = baselinesOf(root);
  const planted = {
    'scripts/lib/esm.mjs': "import { AsyncLocalStorage } from 'node:async_hooks';\nexport default AsyncLocalStorage;\n",
    'scripts/lib/dynamic.js': "module.exports = () => import('node:async_hooks');",
    'scripts/host/builtin.js': "module.exports = process.getBuiltinModule('node:async_hooks');",
    'engine/context/template.cjs': 'module.exports = require(`async_hooks`);',
    'engine/context/named.js': 'module.exports = (hooks) => new hooks.AsyncLocalStorage();',
    'hooks/module-require.js': "module.exports = module.require('async_hooks');",
  };
  for (const [rel, text] of Object.entries(planted)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), text);
  }
  // A string that only mentions the module is not a load: the literal must be the whole specifier.
  fs.writeFileSync(path.join(root, 'scripts', 'lib', 'a.js'), "module.exports = 'see node:async_hooks for why';");
  const failure = arch.ratchetFailure('ambient-use', { root, baselineDir });
  for (const rel of Object.keys(planted)) assert.match(failure, new RegExp(`async_hooks › ${rel.replace(/\./g, '\\.')}`), rel);
  assert.doesNotMatch(failure, /scripts\/lib\/a\.js/);
});

test('size-budget ratchet: growth past the tolerance fails, growth within it passes, a new large file fails', () => {
  const root = tree({ 'scripts/lib/big.js': lines(700), 'scripts/lib/small.js': lines(10) });
  const baselineDir = baselinesOf(root);
  fs.writeFileSync(path.join(root, 'scripts', 'lib', 'big.js'), lines(700 + arch.SIZE_TOLERANCE));
  assert.equal(arch.ratchetFailure('size-budget', { root, baselineDir }), null);
  fs.writeFileSync(path.join(root, 'scripts', 'lib', 'big.js'), lines(700 + arch.SIZE_TOLERANCE + 1));
  assert.match(arch.ratchetFailure('size-budget', { root, baselineDir }), /big\.js: 700 -> 726 \(\+26\)/);
  fs.writeFileSync(path.join(root, 'scripts', 'lib', 'big.js'), lines(700));
  fs.writeFileSync(path.join(root, 'scripts', 'lib', 'small.js'), lines(arch.SIZE_BUDGET_LINES + 1));
  assert.match(arch.ratchetFailure('size-budget', { root, baselineDir }), /small\.js: 601 — a file over the 600-line budget/);
});

test('entry-scripts ratchet: an entry that grows fails, a new short entry is recorded, a new long entry fails', () => {
  const root = tree({ 'scripts/run.js': lines(40), 'scripts/lib/x.js': '' });
  const baselineDir = baselinesOf(root);
  fs.writeFileSync(path.join(root, 'scripts', 'run.js'), lines(41));
  assert.match(arch.ratchetFailure('entry-scripts', { root, baselineDir }), /scripts\/run\.js: 40 -> 41 \(\+1\)/);
  fs.writeFileSync(path.join(root, 'scripts', 'run.js'), lines(40));
  fs.writeFileSync(path.join(root, 'scripts', 'tiny.js'), lines(5));
  assert.match(arch.ratchetFailure('entry-scripts', { root, baselineDir }), /improved[\s\S]*tiny\.js: 5 \(not in the baseline yet\)/);
  fs.writeFileSync(path.join(root, 'scripts', 'tiny.js'), lines(arch.NEW_ENTRY_LIMIT + 1));
  assert.match(arch.ratchetFailure('entry-scripts', { root, baselineDir }), /got worse[\s\S]*tiny\.js: 101 — a new entry script over 100 lines/);
});

test('skill-coupling ratchet: a document that names one more entry script fails; library names do not count', () => {
  const root = tree({
    'scripts/build.js': '',
    'scripts/verify.js': '',
    'scripts/lib/verify.js': '',
    'skills/s/SKILL.md': 'Run `node "${PLUGIN_ROOT}/scripts/build.js"`.',
  });
  const baselineDir = baselinesOf(root);
  fs.writeFileSync(path.join(root, 'skills', 's', 'SKILL.md'), 'Run scripts/build.js, then read lib/verify.js.');
  assert.equal(arch.ratchetFailure('skill-coupling', { root, baselineDir }), null);
  fs.writeFileSync(path.join(root, 'skills', 's', 'SKILL.md'), 'Run scripts/build.js, then verify.js.');
  assert.match(arch.ratchetFailure('skill-coupling', { root, baselineDir }), /skills\/s\/SKILL\.md: 1 -> 2/);
  fs.writeFileSync(path.join(root, 'skills', 's', 'new.md'), 'build.js');
  assert.match(arch.ratchetFailure('skill-coupling', { root, baselineDir }), /skills\/s\/new\.md: 1 — a new skill, reference or agent document/);
});

test('an improvement fails until --lower records it, and --lower never raises a baseline', () => {
  const root = tree({ 'scripts/run.js': lines(50), 'scripts/lib/big.js': lines(800), 'scripts/lib/a.js': '' });
  const baselineDir = baselinesOf(root);
  fs.writeFileSync(path.join(root, 'scripts', 'run.js'), lines(30));
  fs.writeFileSync(path.join(root, 'scripts', 'lib', 'big.js'), lines(900));
  const failure = arch.ratchetFailure('entry-scripts', { root, baselineDir });
  assert.match(failure, /improved[\s\S]*run\.js: 50 -> 30[\s\S]*--lower/);

  const report = arch.lowerBaselines({ root, baselineDir });
  assert.ok(report.includes('entry-scripts: entryLines › scripts/run.js lowered 50 -> 30'), report.join('\n'));
  assert.ok(report.some((r) => /size-budget: .*big\.js NOT raised \(800 -> 900\)/.test(r)), report.join('\n'));
  assert.equal(arch.readBaseline('size-budget', baselineDir).groups.linesOverBudget['scripts/lib/big.js'], 800);
  assert.equal(arch.ratchetFailure('entry-scripts', { root, baselineDir }), null);
  assert.match(arch.ratchetFailure('size-budget', { root, baselineDir }), /got worse/);
});
test('builtin-socket ratchet: a new place that sends on the built-in socket fails; one handed a socket, a definition or an import does not', () => {
  assert.deepEqual(arch.builtinSocketSites([
    "const { makeRequest, dataverseRequest } = require('./host/dataverse-auth');",
    'function makeRequest(opts) {}',
    'module.exports = { makeRequest, x: 1 };',
    "// createAzHttpClient(env) in a comment, and 'dataverseRequest(env)' in a string",
    'createAzHttpClient(env, nodeTransport(env));',
    '(deps.make || createAzHttpClient)(env, clientDeps);',
    "dataverseRequest(env, 'GET', 'WhoAmI', null, { ...transport, timeout: 1 });",
    "readOrgLanguageCode(env, read);",
  ].join('\n')), {});
  assert.deepEqual(arch.builtinSocketSites([
    'const send = deps.request || makeRequest;',
    'function gate(request = makeRequest) {}',
    'async function read(env, request = dataverseRequest) {}',
    '(deps.make || createAzHttpClient)(env);',
    "auth.dataverseRequest(origin, 'GET', 'WhoAmI', null, { token, timeout: deps.timeoutMs });",
    'readProvisionedLanguages(env);',
  ].join('\n')), { makeRequest: 2, dataverseRequest: 2, createAzHttpClient: 1, readProvisionedLanguages: 1 });

  const root = tree({ 'scripts/old.js': 'createAzHttpClient(env);', 'scripts/ok.js': 'createAzHttpClient(env, nodeTransport(env));' });
  const baselineDir = makeTempDir('arch-baselines-');
  const write = (why) => fs.writeFileSync(path.join(baselineDir, 'builtin-socket.json'), JSON.stringify({ why, groups: { sites: { 'scripts/old.js -> createAzHttpClient': 1 } } }));
  write({ 'scripts/old.js -> createAzHttpClient': 'a recorded reason' });
  assert.equal(arch.ratchetFailure('builtin-socket', { root, baselineDir }), null);
  fs.writeFileSync(path.join(root, 'scripts', 'new.js'), "dataverseRequest(env, 'GET', 'WhoAmI');");
  assert.match(arch.ratchetFailure('builtin-socket', { root, baselineDir }), /got worse[\s\S]*scripts\/new\.js -> dataverseRequest: 1 — a new place that constructs a client on the built-in socket/);
  fs.rmSync(path.join(root, 'scripts', 'new.js'));
  write({});
  assert.match(arch.ratchetFailure('builtin-socket', { root, baselineDir }), /why › scripts\/old\.js -> createAzHttpClient: no reason/);
  write({ 'scripts/old.js -> createAzHttpClient': 'a recorded reason' });
  fs.writeFileSync(path.join(root, 'scripts', 'old.js'), 'createAzHttpClient(env, nodeTransport(env));');
  assert.match(arch.ratchetFailure('builtin-socket', { root, baselineDir }), /improved[\s\S]*scripts\/old\.js -> createAzHttpClient: gone[\s\S]*why › scripts\/old\.js -> createAzHttpClient: the site is gone/);
});

test('a new call out of the engine from an operation fails the crossings ratchet, however it is spelled; one that goes asks for --lower', () => {
  const op = (body) => [
    '// A header may name ports.environment.readAppAccess: a comment is not a call.',
    "module.exports = { id: 'x.op', legacy: ['planBuild'], async run({ input, ports, copy }) {",
    `  const said = 'ports.files.notACall';`,
    `  ${body}`,
    '} };',
    '',
  ].join('\n');
  const root = tree({ 'scripts/run.js': '', 'engine/operations/x-op.js': op('return ports.files.appSourceFileErrors(copy(input.spec));') });
  const baselineDir = baselinesOf(root);
  const crossings = arch.readBaseline('engine-crossings', baselineDir).groups.crossings;
  assert.deepEqual(Object.keys(crossings).sort(), ['engine/operations/x-op.js files.appSourceFileErrors', 'engine/operations/x-op.js legacy.planBuild']);
  // A recorded crossing says why it stays.
  assert.match(arch.ratchetFailure('engine-crossings', { root, baselineDir }), /why › engine\/operations\/x-op\.js files\.appSourceFileErrors: no reason/);
  const why = Object.fromEntries(Object.keys(crossings).map((k) => [k, 'a fixture seam']));
  fs.writeFileSync(path.join(baselineDir, 'engine-crossings.json'), JSON.stringify({ why, groups: { crossings } }));
  assert.equal(arch.ratchetFailure('engine-crossings', { root, baselineDir }), null);

  // The port and the run context may be written in three forms only (measureEngineCrossings); every other reference is a form
  // failure that no baseline entry can record. One planted shape per rejected category, each beside the one allowed call.
  const formFailure = /form › engine\/operations\/x-op\.js:\d+ [^\n]*no baseline entry can record it/;
  const planted = {
    'a new port method': ['ports.files.appSourceFileErrors(input); return ports.environment.readAppAccess(input);', /environment\.readAppAccess: 1 — a new call out of the engine/],
    'a repeated call': ['ports.files.appSourceFileErrors(input); return ports.files.appSourceFileErrors(copy(input.spec));', /got worse[\s\S]*x-op\.js files\.appSourceFileErrors: 1 -> 2/],
    'a computed method': ['ports.files.appSourceFileErrors(input); return ports.files[input.name]();', formFailure],
    'a computed port': ["ports.files.appSourceFileErrors(input); return ports['files'].appSourceFileErrors(input);", formFailure],
    'a destructured port': ['ports.files.appSourceFileErrors(input); const { environment } = ports; return environment;', formFailure],
    'a quoted-key alias in the body': ["const { 'files': alias } = ports; alias.appSourceFileErrors(input); return alias.appSourceFileErrors(input);", formFailure],
    'ports handed on whole': ['ports.files.appSourceFileErrors(input); return helper(ports);', formFailure],
    'ports returned': ['ports.files.appSourceFileErrors(input); return ports;', formFailure],
    'ports assigned': ['ports.files.appSourceFileErrors(input); let p; p = ports; return p;', formFailure],
    'ports spread': ['ports.files.appSourceFileErrors(input); return { ...ports };', formFailure],
    'ports in a shorthand property': ['ports.files.appSourceFileErrors(input); const context = { ports, input }; return context;', formFailure],
    'ports as a property value': ['ports.files.appSourceFileErrors(input); return helper({ p: ports });', formFailure],
    'a port handed on': ['ports.files.appSourceFileErrors(input); return helper(ports.files);', formFailure],
    'a bound method': ['ports.files.appSourceFileErrors(input); const check = ports.files.appSourceFileErrors.bind(null); return check(input);', formFailure],
    'a method called through .call': ['return ports.files.appSourceFileErrors.call(null, input);', formFailure],
    'a method handed on': ['ports.files.appSourceFileErrors(input); return helper(ports.files.appSourceFileErrors);', formFailure],
    'a closure that holds the port': ['ports.files.appSourceFileErrors(input); const later = () => ports.files; return later().appSourceFileErrors(input);', formFailure],
    'an optional call': ['return ports.files.appSourceFileErrors?.(input);', formFailure],
    'an optional member': ['return ports?.files.appSourceFileErrors(input);', formFailure],
    'a constructed call': ['return new ports.files.appSourceFileErrors(input);', formFailure],
    'Object on the port': ['ports.files.appSourceFileErrors(input); return Object.keys(ports);', formFailure],
    'Reflect on the port': ["ports.files.appSourceFileErrors(input); return Reflect.get(ports, 'files');", formFailure],
    'with': ['ports.files.appSourceFileErrors(input); with (ports) { return files; }', formFailure],
    'a shadowing parameter': ['ports.files.appSourceFileErrors(input); const inner = async ({ ports }) => 0; return inner;', formFailure],
    'eval': ["ports.files.appSourceFileErrors(input); return eval('arguments');", formFailure],
    'a frame read through a function': ['ports.files.appSourceFileErrors(input); function f() { return f.caller; } return f();', formFailure],
  };
  for (const [label, [body, says]] of Object.entries(planted)) {
    fs.writeFileSync(path.join(root, 'engine', 'operations', 'x-op.js'), op(body));
    assert.match(arch.ratchetFailure('engine-crossings', { root, baselineDir }) || '', says, label);
  }
  // The run itself, written other than as `async run({ <plain view names> }) {` in the export: each reaches the context (and so
  // `ports`) under a name the scan cannot follow, or defines a second run the scan does not see.
  const contextOp = (signature, body, tail = '') => [
    `module.exports = { id: 'x.op', legacy: ['planBuild'], ${signature} {`,
    '  ports.files.appSourceFileErrors(input);',
    `  ${body}`,
    `}${tail} };`,
    '',
  ].join('\n');
  const reached = {
    'a quoted-key alias': ["async run({ input, ports, copy, 'ports': { files: alias } })", 'return alias.appSourceFileErrors(input);'],
    'a renamed view': ['async run({ input, ports: p, copy })', 'return p.files.appSourceFileErrors(input);'],
    'a computed-key alias': ["async run({ input, ports, ['ports']: p })", 'return p;'],
    'a template-key alias': ['async run({ input, ports, [`ports`]: p })', 'return p;'],
    'a nested pattern': ['async run({ input, ports: { files } })', 'return files;'],
    'a view that is not one': ['async run({ input, ports, context })', 'return context;'],
    'a computed default': ['async run({ input, ports, copy = (x) => x })', 'return copy;'],
    'arguments[0]': ['async run({ input, ports, copy })', 'const { files: alias } = arguments[0].ports; return alias.appSourceFileErrors(input);'],
    'arguments in an inner function': ['async run({ input, ports, copy })', 'return (function () { return arguments; }(input));'],
    'this': ['async run({ input, ports, copy })', 'return this;'],
    'a renamed context': ['async run(ctx, { input, ports } = ctx)', 'return ctx.ports.files.appSourceFileErrors(input);'],
    'a rest element': ['async run({ input, ports, ...rest })', 'return rest;'],
    'rest parameters': ['async run(...all)', 'const [{ input, ports }] = all; return ports;'],
    'an arrow taking the context': ['run: async (ctx) =>', 'const { input, ports } = ctx; return ports;'],
    'a function property': ['run: async function named({ input, ports })', ''],
    'a run written elsewhere': ['run: impl, other()', 'const input = 0;'],
    'a quoted run': ["'run'({ input, ports })", ''],
    'a computed run': ["['run']({ input, ports })", ''],
    'a second run': ['async run({ input, ports })', '', ', async run(ctx) { return ctx; }'],
    'an accessor': ['get run()', 'return 0;'],
    'a spread into the export': ['...base, async run({ input, ports })', ''],
  };
  for (const [label, [signature, body, tail]] of Object.entries(reached)) {
    fs.writeFileSync(path.join(root, 'engine', 'operations', 'x-op.js'), contextOp(signature, body, tail));
    assert.match(arch.ratchetFailure('engine-crossings', { root, baselineDir }) || '', formFailure, label);
  }
  // The export written past the one literal: a run assigned onto it, or a second export.
  for (const [label, extra] of Object.entries({
    'a run assigned later': 'module.exports.run = async (ctx) => ctx;',
    'exports named': 'exports.extra = 1;',
  })) {
    fs.writeFileSync(path.join(root, 'engine', 'operations', 'x-op.js'), `${op('return ports.files.appSourceFileErrors(input);')}${extra}\n`);
    assert.match(arch.ratchetFailure('engine-crossings', { root, baselineDir }) || '', formFailure, label);
  }
  // The allowed forms together: literal defaults, a trailing comma, and a closure whose body is the direct call (one call site).
  fs.writeFileSync(path.join(root, 'engine', 'operations', 'x-op.js'), [
    "module.exports = { id: 'x.op', legacy: ['planBuild'], async run({ input, ports, copy, safe = false, }) {",
    '  const check = input.appDir !== undefined ? (spec) => ports.files.appSourceFileErrors(spec) : undefined;',
    '  return check && check(copy(input.spec));',
    '} };',
    '',
  ].join('\n'));
  assert.equal(arch.ratchetFailure('engine-crossings', { root, baselineDir }), null);
  // A crossing that goes is an improvement the baseline must follow, its reason with it.
  fs.writeFileSync(path.join(root, 'engine', 'operations', 'x-op.js'), op('return copy(input.spec);'));
  assert.match(arch.ratchetFailure('engine-crossings', { root, baselineDir }), /improved[\s\S]*files\.appSourceFileErrors: gone[\s\S]*why › .*files\.appSourceFileErrors: the crossing is gone/);
  arch.lowerBaselines({ root, baselineDir });
  assert.deepEqual(arch.readBaseline('engine-crossings', baselineDir).why, { 'engine/operations/x-op.js legacy.planBuild': 'a fixture seam' });
  assert.equal(arch.ratchetFailure('engine-crossings', { root, baselineDir }), null);
});

test('a native operation\'s crossings are its declared views: an undeclared call or an unused view fails, a new view is a hand edit, one that goes asks for --lower', () => {
  const op = (views, body) => [
    `module.exports = { id: 'x.read', native: true, views: [${views.map((v) => `'${v}'`).join(', ')}], async run({ input, ports }) {`,
    `  ${body}`,
    '} };',
    '',
  ].join('\n');
  const root = tree({ 'scripts/run.js': '', 'engine/operations/x-read.js': op(['prior.capture', 'session.read'], 'await ports.prior.capture(); return ports.session.read(input);') });
  const baselineDir = baselinesOf(root);
  const fail = () => arch.ratchetFailure('engine-crossings', { root, baselineDir });
  const write = (views, body) => fs.writeFileSync(path.join(root, 'engine', 'operations', 'x-read.js'), op(views, body));
  const recorded = arch.readBaseline('engine-crossings', baselineDir).groups;
  // Its calls are its declaration, not crossings counted again.
  assert.deepEqual(recorded.crossings, {});
  assert.deepEqual(Object.keys(recorded.declared).sort(), ['engine/operations/x-read.js prior.capture', 'engine/operations/x-read.js session.read']);
  assert.match(fail(), /why › engine\/operations\/x-read\.js prior\.capture: no reason/);
  const why = Object.fromEntries(Object.keys(recorded.declared).map((k) => [k, 'a fixture view']));
  fs.writeFileSync(path.join(baselineDir, 'engine-crossings.json'), JSON.stringify({ why, groups: recorded }));
  assert.equal(fail(), null);
  // A call its declaration does not name fails as a form, whatever the baseline holds.
  write(['prior.capture', 'session.read'], 'await ports.prior.capture(); await ports.staging.open(); return ports.session.read(input);');
  assert.match(fail() || '', /form › engine\/operations\/x-read\.js:\d+ calls ports\.staging\.open, a view its `views` do not declare[^\n]*no baseline entry can record it/);
  // So does a view it declares and never calls.
  write(['prior.capture', 'session.read', 'staging.open'], 'await ports.prior.capture(); return ports.session.read(input);');
  assert.match(fail() || '', /form › engine\/operations\/x-read\.js:\d+ declares the view staging\.open, which no call names/);
  // A new view, declared and called: the operation can reach more, which is a hand edit.
  write(['prior.capture', 'session.read', 'staging.open'], 'await ports.prior.capture(); await ports.staging.open(); return ports.session.read(input);');
  assert.match(fail() || '', /got worse[\s\S]*declared › engine\/operations\/x-read\.js staging\.open: 1 — a new view a native operation declares/);
  // A declared view called twice is still the one view.
  write(['prior.capture', 'session.read'], 'await ports.prior.capture(); await ports.prior.capture(); return ports.session.read(input);');
  assert.equal(fail(), null);
  // A view that goes is an improvement the baseline must follow, its reason with it.
  write(['session.read'], 'return ports.session.read(input);');
  assert.match(fail() || '', /improved[\s\S]*declared › engine\/operations\/x-read\.js prior\.capture: gone[\s\S]*why › .*prior\.capture: the crossing is gone/);
  arch.lowerBaselines({ root, baselineDir });
  assert.deepEqual(arch.readBaseline('engine-crossings', baselineDir).why, { 'engine/operations/x-read.js session.read': 'a fixture view' });
  assert.equal(fail(), null);
});
test('every registered operation is written in the allowed forms, and destructures only views its context can hold', () => {
  const OPERATIONS = require('../../../../../plugins/model-apps/engine/operations/registry.js').allOperations();
  const { operationContext } = require('../../../../../plugins/model-apps/engine/bindings.js');
  // The registry takes its list of operation files from the generated index (helpers/operations-catalog.js).
  const registry = fs.readFileSync(path.join(arch.PLUGIN_ROOT, 'engine', 'operations', 'index.js'), 'utf8');
  const files = [...registry.matchAll(/require\('\.\/([\w-]+\.js)'\)/g)].map((m) => m[1]);
  assert.equal(files.length, OPERATIONS.length);
  files.forEach((file, i) => {
    const scan = arch.scanOperationModule(fs.readFileSync(path.join(arch.PLUGIN_ROOT, 'engine', 'operations', file), 'utf8'), { operation: true });
    assert.deepEqual(scan.violations, [], file);
    // Every view a run names is one this operation's frozen context can hold (all views offered, tokens and the stock plan bit included).
    const views = { ...Object.fromEntries(['input', 'copy', 'ports', 'facts', 'tokens', 'warn', 'failure', 'CODES', 'safe'].map((v) => [v, {}])), stockBuildCliPlan: true };
    const holds = Object.keys(operationContext(OPERATIONS[i], views));
    assert.deepEqual(scan.params.filter((p) => !holds.includes(p)), [], `${file}: run names views its context never holds`);
  });
});
