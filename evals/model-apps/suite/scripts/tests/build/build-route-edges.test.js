'use strict'; // @test area=build layer=entry kind=guard
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The build route's three lazy entry edges, held two ways. The engine build host (scripts/host/engine-build-host.js) is loaded only by
// the `engine` callback the build command hands buildHostOf, and the root's production parts and the build root only by the host's
// own `make`; nothing reads an environment variable or any other knob to choose the route.
//
// STATICALLY (helpers/architecture.js checkBuildRouteEdges): each planted variant of a copy of the four real files must fail the lock,
// and the unchanged copy must pass it. A reading of the sources cannot follow every computed path, so:
// AT RUN TIME (helpers/engine-edge-witness-preload.js, judged by helpers/engine-edges.js edgeProblems): a real build command line in a
// child of its own records the stack at each target's compile, whichever way it was loaded; each planted way of loading one outside
// its edge must be seen and judged a problem, and an unplanted apply must load the host once, through its edge.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const { checkBuildRouteEdges } = require('../helpers/architecture.js');
const { PLUGIN, TARGETS, edgeProblems } = require('../helpers/engine-edges.js');

const ENTRY = 'scripts/build-model-app.js';
const SELECTOR = 'engine/build/host-select.js';
const COPIED = [ENTRY, SELECTOR, TARGETS.host, TARGETS.parts, TARGETS.root, 'scripts/host/build-apply-node.js'];
const SEL = '  const host = buildHostOf(input, {';
// Where runBuildCommand hands an apply to the engine (engine/build/apply-run.js): the plants of a use of the host go just above it.
const APPLY = '  return runApplyCommand(';

function scratch(t, prefix) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

// A plugin root holding copies of the real entry, selector, host, parts and root, plus a test helper for a planted test import to
// resolve to (scripts/tests is never read as production), with `plant` applied: { file: text } adds a file, { file: (text) => text }
// rewrites a copy.
function plugin(t, plant = {}) {
  const root = scratch(t, 'build-route-lock-');
  for (const rel of COPIED) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.copyFileSync(path.join(PLUGIN, rel), path.join(root, rel));
  }
  fs.mkdirSync(path.join(root, 'scripts', 'tests', 'helpers'), { recursive: true });
  fs.writeFileSync(path.join(root, 'scripts', 'tests', 'helpers', 'test-helper.js'), 'module.exports = {};\n');
  for (const [rel, change] of Object.entries(plant)) {
    const at = path.join(root, rel);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, typeof change === 'function' ? change(fs.readFileSync(at, 'utf8')) : change);
  }
  return root;
}

const once = (text, from, to) => {
  assert.equal(text.split(from).length, 2, `the plant's anchor ${JSON.stringify(from)} occurs once`);
  return text.replace(from, to);
};

test('the lock passes the real sources and an unchanged copy of them', (t) => {
  assert.deepEqual(checkBuildRouteEdges().failures, []);
  assert.deepEqual(checkBuildRouteEdges(plugin(t)).failures, []);
  // Ordinary uses that load nothing: a parameter that happens to be called `require`, the main-module test, a literal import.
  const ordinary = plugin(t, { 'scripts/ordinary.js': [
    "function written(plan, { require = false } = {}) { if (require) return plan; return null; }",
    'if (require.main === module) written({});',
    "const typescript = () => import('typescript');",
    // An option called `eval`, a global lookup by a literal Function body and a guarded load of a built-in through a free module's
    // require, as the vendored SDK bundle writes it.
    'const options = { eval: null }; options.eval = 1;',
    "const global = Function('return this')();",
    "const types = (free) => free && free.require && free.require('util').types;",
    "module.exports = { written, typescript, options, global, types, label: 'the build-root sdks' };",
  ].join('\n') });
  assert.deepEqual(checkBuildRouteEdges(ordinary).failures, []);
});

const HOST_PARTS = "['./host/engine', 'build-host.js'].join('-')";
const STATIC_PLANTS = [
  ['an alias of require', { 'scripts/plant.js': `const load = require;\nmodule.exports = () => load(${HOST_PARTS});\n` }, /scripts\/plant\.js:1 .*require.*not called/],
  ['module.require kept as a value', { 'scripts/plant.js': `const load = module.require;\nmodule.exports = () => load.call(module, ${HOST_PARTS});\n` }, /scripts\/plant\.js:1 .*require.*not called/],
  ['createRequire', { 'scripts/plant.js': `const { createRequire } = require('node:module');\nmodule.exports = () => createRequire(__filename)(${HOST_PARTS});\n` }, /scripts\/plant\.js:1 .*createRequire/],
  ['a dynamic import()', { 'scripts/plant.js': `module.exports = () => import(${HOST_PARTS});\n` }, /scripts\/plant\.js:1 .*import\(\) of a computed specifier/],
  ['require.resolve', { 'scripts/plant.js': `module.exports = () => require(require.resolve(${HOST_PARTS}));\n` }, /scripts\/plant\.js:1 .*require\.resolve/],
  ['a reload through require.cache', { 'scripts/plant.js': `module.exports = (k) => { delete require.cache[k]; };\n` }, /scripts\/plant\.js:1 .*require\.cache/],
  ['a loader internal', { 'scripts/plant.js': `const Module = require('node:module');\nmodule.exports = () => Module._load(${HOST_PARTS}, module);\n` }, /scripts\/plant\.js:2 .*_load/],
  // The vendor build once redirected the SDK's imports with a resolve hook; it applies the SDK's own hosting steps now (hosting-steps.js),
  // and a hook planted back in the build's folder is refused like one anywhere else.
  ['a resolve hook in the vendor build', { 'scripts/_vendor-build/plant.js': "const Module = require('node:module');\nconst real = Module._resolveFilename;\nModule._resolveFilename = function (request, ...rest) { return real.call(this, request, ...rest); };\n" }, /scripts\/_vendor-build\/plant\.js:\d+ .*_resolveFilename/],
  ['a path built from the target\'s name', { 'scripts/plant.js': `const path = require('node:path');\nmodule.exports = () => require(path.join(__dirname, 'host', 'engine-build-host.js'));\n` }, /scripts\/plant\.js:2 .*names scripts\/host\/engine-build-host\.js/],
  ['a template naming the root', { 'scripts/plant.js': 'module.exports = (dir) => require(`${dir}/build-root.js`);\n' }, /scripts\/plant\.js:1 .*names scripts\/host\/build-root\.js/],
  ['an eager require of the host', { [ENTRY]: (text) => once(text, '#!/usr/bin/env node', "#!/usr/bin/env node\nconst eager = require('./host/engine-build-host.js');") }, /scripts\/build-model-app\.js:\d+ requires scripts\/host\/engine-build-host\.js .* outside its one sanctioned site/],
  ['the Node engine host\'s apply loading the host eagerly', { 'scripts/host/build-apply-node.js': (text) => once(text, "const engineMake = (made) => require('./engine-build-host.js').engineBuildHost.make(made);", "const { engineBuildHost } = require('./engine-build-host.js');\nconst engineMake = (made) => engineBuildHost.make(made);") }, /scripts\/host\/build-apply-node\.js:\d+ requires scripts\/host\/engine-build-host\.js .* outside its one sanctioned site/],
  ['a read of a build-route variable', { 'scripts/plant.js': 'module.exports = () => process.env.POWER_PLATFORM_SKILLS_MODEL_APPS_BUILD_ROUTE;\n' }, /scripts\/plant\.js:1 .*build-route variable/],
  ['a build-route variable by its quoted name', { 'scripts/plant.js': "module.exports = () => process.env['POWER_PLATFORM_SKILLS_MODEL_APPS_BUILD_ROUTE'];\n" }, /scripts\/plant\.js:1 .*build-route variable/],
  ['a knob read by the selector', { [SELECTOR]: (text) => once(text, "  if (Object.prototype.hasOwnProperty.call(input, 'host'))", "  if (process.env.LEGACY) return plan();\n  if (Object.prototype.hasOwnProperty.call(input, 'host'))") }, /engine\/build\/host-select\.js:\d+ buildHostOf reads process/],
  ['a widened eligibility', { [SELECTOR]: (text) => once(text, 'opts.previewPush !== true;', 'opts.previewPush !== true && !opts.legacy;') }, /isEngineApply is not exactly/],
  ['a production import of a test helper', { 'scripts/plant.js': "module.exports = () => require('./tests/helpers/test-helper.js');\n" }, /scripts\/plant\.js:1 .*test code/],
  ['a host handed to the selection by the build command itself', { [ENTRY]: (text) => once(text, SEL, `  if (process.env.LEGACY_BUILD) input = { ...input, host: legacyHost };\n${SEL}`) }, /build-model-app\.js:\d+ runBuildCommand does more than read its input before the host is chosen/],
  ['an apply turned into a preview before the selection', { [ENTRY]: (text) => once(text, SEL, `  if (process.env.LEGACY_BUILD) opts.previewPush = true;\n${SEL}`) }, /build-model-app\.js:\d+ runBuildCommand does more than read its input before the host is chosen/],
  ['a host in the input main builds', { [ENTRY]: (text) => once(text, 'runBuildCommand({ ...command, opts:', 'runBuildCommand({ ...command, ...(process.env.LEGACY_BUILD ? { host: legacyHost } : {}), opts:') }, /build-model-app\.js:\d+ the build command's input carries a host/],
  ['a host in the command main builds', { [ENTRY]: (text) => once(text, 'const command = { env,', 'const command = { host: process.env.LEGACY_BUILD && undefined, env,') }, /build-model-app\.js:\d+ the build command's input carries a host/],
  ['a require member of the module constructor', { 'scripts/plant.js': `module.exports = () => module.constructor.prototype.require.call(module, ${HOST_PARTS});\n` }, /scripts\/plant\.js:1 .*uses a \.require member/],
  ['the require of the parent module', { 'scripts/plant.js': `module.exports = () => module.parent.require(${HOST_PARTS});\n` }, /scripts\/plant\.js:1 .*uses a \.require member/],
  ['eval', { 'scripts/plant.js': `module.exports = () => eval('requ' + 'ire')(${HOST_PARTS});\n` }, /scripts\/plant\.js:1 .*uses eval/],
  ['the Function constructor', { 'scripts/plant.js': "module.exports = (p) => new Function('m', 'p', 'return m.require(p)')(module, p);\n" }, /scripts\/plant\.js:1 .*Function constructor/],
  ['the module loader from getBuiltinModule', { 'scripts/plant.js': `module.exports = () => process.getBuiltinModule('module')['_lo' + 'ad'](${HOST_PARTS}, module);\n` }, /scripts\/plant\.js:1 .*getBuiltinModule/],
  ['a computed member of the module loader', { 'scripts/plant.js': `const Loader = require('node:module');\nmodule.exports = () => Loader['_lo' + 'ad'](${HOST_PARTS}, module);\n` }, /scripts\/plant\.js:2 .*computed member of the module loader/],
  ['a computed member of module.constructor', { 'scripts/plant.js': `module.exports = () => module.constructor['_lo' + 'ad'](${HOST_PARTS}, module);\n` }, /scripts\/plant\.js:1 .*computed member of the module loader/],
  ['a build-route variable name built from parts', { 'scripts/plant.js': "module.exports = () => process.env[['POWER_PLATFORM_SKILLS_MODEL_APPS', 'BUILD', 'ROUTE'].join('_')];\n" }, /scripts\/plant\.js:1 .*build-route variable/],
  ['the old route\'s host named in production', { 'scripts/plant.js': "module.exports = (seam) => seam.ambientBuildHost;\n" }, /scripts\/plant\.js:1 names ambientBuildHost: the old route's host is test code/],
  // The chosen host is used only as `host.make(…)`: a hook on it (a flag the entry branches on, as the removed test seam's
  // `host.testSeam` was) or the host handed on whole is a way to a second construction.
  ['a seam check on the host', { [ENTRY]: (text) => once(text, APPLY, `  if (host.testSeam === true) return null;\n${APPLY}`) }, /build-model-app\.js:\d+ runBuildCommand uses its host other than host\.make/],
  ['a new hook on the host', { [ENTRY]: (text) => once(text, APPLY, `  const hooked = host.applyHook;\n${APPLY}`) }, /build-model-app\.js:\d+ runBuildCommand uses its host other than/],
  ['the host handed on whole', { [ENTRY]: (text) => once(text, APPLY, `  const handed = [host];\n${APPLY}`) }, /build-model-app\.js:\d+ runBuildCommand uses its host other than/],
  ['the old route\'s host maker named in production', { [ENTRY]: (text) => once(text, SEL, `  const made = input.makeAmbientBuild;\n${SEL}`) }, /build-model-app\.js:\d+ names makeAmbientBuild: the old route's host is test code/],
];

for (const [name, plant, expected] of STATIC_PLANTS) {
  test(`the lock refuses ${name}`, (t) => {
    const { failures } = checkBuildRouteEdges(plugin(t, plant));
    assert.ok(failures.some((f) => expected.test(f)), `${name}: ${JSON.stringify(failures)}`);
  });
}

// One build command line in a child of its own (its own temporary folder and home, a PATH with nothing on it, telemetry opted out),
// shut off from every service (helpers/no-service-preload.js), so an apply stops at its sign-in check; the edge witness is loaded
// before `plants`, which are preloads a test wrote: a string is CommonJS, given with --require; { esm } is a module given with --import,
// whose top-level await Node finishes before the command line starts. Answers the witness's records.
function run(t, args, plants = []) {
  const root = scratch(t, 'build-route-edges-');
  const dir = (name) => { const at = path.join(root, name); fs.mkdirSync(at, { recursive: true }); return at; };
  const [app, home, temp, bin] = ['app', 'home', 'temp', 'bin'].map(dir);
  fs.writeFileSync(path.join(app, 'app-spec.json'), `${JSON.stringify({
    schemaVersion: 2,
    solution: { uniqueName: 'contoso', publisherPrefix: 'contoso' },
    app: { name: 'Edge Probe' },
    entities: [{ schemaName: 'contoso_order', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Main', subAreas: [] }] }] },
  }, null, 2)}\n`);
  const log = path.join(root, 'edges.json');
  const preloads = plants.flatMap((plant, i) => {
    const esm = typeof plant === 'object';
    const at = path.join(root, `plant-${i}.${esm ? 'mjs' : 'js'}`);
    fs.writeFileSync(at, esm ? plant.esm : plant);
    return esm ? ['--import', pathToFileURL(at).href] : ['--require', at];
  });
  const env = {};
  for (const key of ['SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'ComSpec', 'COMSPEC', 'PATHEXT']) if (process.env[key] !== undefined) env[key] = process.env[key];
  Object.assign(env, {
    PATH: bin, TEMP: temp, TMP: temp, TMPDIR: temp, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, XDG_CONFIG_HOME: home,
    NO_SERVICE_LOG: path.join(root, 'no-service.json'), ENGINE_EDGE_LOG: log, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1',
  });
  const requires = [...[path.join(SORTED_TESTS_DIR, 'helpers', 'no-service-preload.js'), path.join(SORTED_TESTS_DIR, 'helpers', 'engine-edge-witness-preload.js')].flatMap((p) => ['--require', p]), ...preloads];
  const argv = [...requires, path.join(PLUGIN, ENTRY), '--env', 'https://contoso.crm.dynamics.com', '--spec', '@app-spec.json', '--non-interactive', ...args];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, argv, { cwd: app, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stderr = '';
    let error;
    let timedOut = false;
    child.stdout.resume();
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => { timedOut = child.kill(); }, 30000);
    child.on('error', (err) => { error = err; });
    child.on('close', (status, signal) => {
      clearTimeout(timer);
      if (error) return reject(error);
      if (timedOut) return reject(new Error(`the route child exceeded 30 s (${args.join(' ') || 'plan'}): ${stderr}`));
      if (!fs.existsSync(log)) return reject(new Error(`the child left no edge record (exit ${status}, signal ${signal}): ${stderr}`));
      try { resolve(JSON.parse(fs.readFileSync(log, 'utf8'))); } catch (err) { reject(err); }
    });
  });
}

test('at run time an apply loads the engine host once, through its edge, and a plan loads none of the three', async (t) => {
  // Each child reads and compiles the same plugin. Running them at once
  // adds startup contention without testing any shared state between them.
  const applied = await run(t, ['--apply']);
  const planned = await run(t, []);
  assert.deepEqual(applied.map((r) => r.target), ['host'], JSON.stringify(applied));
  assert.deepEqual(edgeProblems(applied), []);
  assert.deepEqual(planned, []);
});

const HOST = JSON.stringify(path.join(PLUGIN, TARGETS.host));
const ROOT = JSON.stringify(path.join(PLUGIN, TARGETS.root));
const RUNTIME_PLANTS = [
  ['an alias of require', `const load = require; load(${HOST});`, /was loaded by .*not the build command's engine callback/],
  ['createRequire', `require('node:module').createRequire(__filename)(${HOST});`, /was loaded by .*not the build command's engine callback/],
  ['a dynamic import()', { esm: `await import(${JSON.stringify(pathToFileURL(path.join(PLUGIN, TARGETS.host)).href)});` }, /was loaded by .*not the build command's engine callback/],
  ['require.resolve', `require(require.resolve(${HOST}));`, /was loaded by .*not the build command's engine callback/],
  ['the root before the host', `require(${ROOT});`, /build-root\.js was loaded before the engine host/],
  ['a reload after the edge', [
    "const Module = require('node:module');",
    'const load = Module._load;',
    `const host = ${HOST}.toLowerCase();`,
    'Module._load = function reload(request, parent) {',
    '  const out = load.apply(this, arguments);',
    '  let at = null; try { at = Module._resolveFilename(request, parent); } catch {}',
    '  if (at && at.toLowerCase() === host && !reload.done) { reload.done = true; delete require.cache[at]; load.apply(this, arguments); }',
    '  return out;',
    '};',
  ].join('\n'), /engine-build-host\.js was loaded 2 times/],
];

test('at run time every planted load of a target outside its edge is seen and judged', async (t) => {
  for (const [name, source, expected] of RUNTIME_PLANTS) {
    const seen = await run(t, ['--apply'], [source]);
    const problems = edgeProblems(seen);
    assert.ok(problems.some((p) => expected.test(p)), `${name}: ${JSON.stringify(problems)} from ${JSON.stringify(seen)}`);
  }
});
