'use strict'; // @test area=architecture layer=root kind=guard
// THE VENDOR BUILD'S HOSTING STEPS AND ITS GUARDS (scripts/_vendor-build: hosting-steps.js, production-scan.js, compiler-evidence.js).
//
// The vendor build applies the SDK's own hosted-build steps to the core, so it loads with nothing installed and writes no globals;
// optional probes find absent values (engine/tests/bare-core-operation.test.js). Three guards hold a build to that, and each is
// held here to the variants it must refuse, on SYNTHETIC inputs (invented
// factories, packages and modules - never the SDK's own sources, which are not in this repository; the two cases that read them need a
// local SDK checkout named in the environment, and skip without one):
//   - the drift guard: the SDK's inventory pinned by its bytes (an unpinned one refused before any step loads); the steps actually
//     registered, in order, against the pinned list; every import of a redirected package,
//     subpath included, resolved to the SDK's shim (registrationDifferences, redirectDifferences);
//   - the production scan: every free name the minified, production core reads, attributed to its module by the source map
//     (scanCore); an unminified build is refused, since it folds NODE_ENV to the other branch;
//   - the compiler evidence behind a page-compiler identity alias: the raw bytes of the shipped core and Node adapters and the
//     vendored TypeScript compiler's version and bytes; any one of them changed is not equivalent; two actual builds in two folders
//     agree; invalid evidence on either side throws.
// And the committed files are held to what the build recorded: the shipped core's free reads, and the provenance's steps and alias.
//
// The drift guard needs no tool but esbuild for its build cases. The scan and the evidence need esbuild and ESLint, which only the
// vendor build installs (`npm ci` in plugins/model-apps/scripts/_vendor-build): those cases skip without them, except where
// VENDOR_BUILD_TOOLS_REQUIRED=1 (the workflow's vendor-build job sets it after installing them), where their absence fails.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs');
const { LABEL_KEY, SHIPPED_IDENTITY, SHIPPED_PLUGIN_COMMIT } = require('../helpers/shipped-compiler-identity.js');
const { INVENTORY_FILE, inventoryFactories, inventorySha256, INVENTORIES, registrationDifferences, redirectDifferences, BUILD_PLUGINS } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/hosting-steps.js');
const { SDK_FOLDER } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/sdk-package.js');
const { scanCore, productionRefusal, freeReferences, hostCapabilitySeam, resolveRoles, roleModule, ALLOWED_FREE_READS, HOST_CAPABILITY_SEAM, FEATURE_CLIENT } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/production-scan.js');
const { resolvePrivateCopies } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/build-sdk.js');
const ROLES = { HOST_CAPABILITY_SEAM, FEATURE_CLIENT };
const { recordingEsbuild, compilerEvidence, evidenceDifferences, vendoredTypescriptSha256, vendoredTypescript, identityAlias, identityAliasesFrom, EVIDENCE_KEYS } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/compiler-evidence.js');
const { shippedBuilds } = require('../../../../../../plugins/model-apps/scripts/_vendor-build/shipped-builds.js');

const BUILD_DIR = path.join(PLUGIN_ROOT, 'scripts', '_vendor-build');
const VENDOR = path.join(PLUGIN_ROOT, 'scripts', 'vendor');
const provenance = () => JSON.parse(fs.readFileSync(path.join(VENDOR, 'cds-maker-sdk.provenance.json'), 'utf8'));

// esbuild and ESLint from the vendor build's own install, or null.
const tool = (name) => (fs.existsSync(path.join(BUILD_DIR, 'node_modules', name, 'package.json')) ? require(path.join(BUILD_DIR, 'node_modules', name)) : null);
const esbuild = tool('esbuild');
const eslint = tool('eslint');
const REQUIRED = process.env.VENDOR_BUILD_TOOLS_REQUIRED === '1';
const TOOLS = { skip: esbuild && eslint ? false : REQUIRED ? false : 'the vendor build tools are not installed (npm ci in plugins/model-apps/scripts/_vendor-build)' };
const needTools = () => assert.ok(esbuild && eslint, 'VENDOR_BUILD_TOOLS_REQUIRED=1, but the vendor build tools are not installed');

const write = (root, files) => {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
};

// ---- The drift guard --------------------------------------------------------------------------------------------------------

// The inventory is pinned by its bytes (hosting-steps.js INVENTORIES): never parsed, never run. A synthetic inventory text and a
// table that pins it stand in for the SDK's here; the real ones are read from a local SDK checkout where one is named.
const STEP_ORDER = ['hostedRedirectPlugin', 'unbundledSeamPlugin', 'hostGlobalsPlugin', 'loadTimeTimerPlugin', 'designerUuidPlugin'];
const STEP_MODULES = { hostedRedirectPlugin: 'hosted-redirects', unbundledSeamPlugin: 'node-lib', hostGlobalsPlugin: 'hosted-globals', loadTimeTimerPlugin: 'hosted-load-timer', designerUuidPlugin: 'designer-uuid' };
const inventoryText = (order) => [
  "const esbuild = require('esbuild');",
  ...order.map((f) => `const { ${f} } = require('./${STEP_MODULES[f] || 'extra'}');`),
  "module.exports = () => esbuild.build({ globalName: 'Sample', plugins: [",
  ...order.map((f) => `  ${f}(),`),
  '] });',
  '',
].join('\n');
// A table pinning each [text, order, modules] to its order (default: the build's own), each factory from its module.
const pinned = (...entries) => Object.fromEntries(entries.map(([text, order = STEP_ORDER, modules = {}]) => [inventorySha256(text), {
  commit: 'synthetic', factories: order.map((f) => ({ factory: f, module: `./${modules[f] || STEP_MODULES[f] || 'extra'}` })),
}]));
const crlf = (bytes) => Buffer.from(Buffer.from(bytes).toString('latin1').replace(/\n/g, '\r\n'), 'latin1');
const REFUSED = /hosting inventory \(sha256 [0-9a-f]{64}, LF line endings\) is not one this build has been reviewed against/;

// Every edit of `bytes` that is not a line-ending change, generated: at each `stride`-th position a byte inserted (a letter, a space,
// a lone CR), deleted or replaced, and every LF turned into a lone CR. A CR inserted just before an LF, or one deleted from a CRLF,
// is a line-ending change and is not generated.
function* nonEolEdits(bytes, stride = 1) {
  const b = Buffer.from(bytes);
  const at = (i, insert, drop) => Buffer.concat([b.subarray(0, i), Buffer.from(insert, 'latin1'), b.subarray(i + drop)]);
  for (let i = 0; i <= b.length; i += stride) {
    for (const c of ['x', ' ', '\r']) if (!(c === '\r' && b[i] === 0x0a)) yield [`${JSON.stringify(c)} inserted at ${i}`, at(i, c, 0)];
    if (i === b.length) continue;
    if (!(b[i] === 0x0d && b[i + 1] === 0x0a)) yield [`byte ${i} deleted`, at(i, '', 1)];
    const other = b[i] === 0x78 ? 'y' : 'x';
    if (!(b[i] === 0x0d && b[i + 1] === 0x0a)) yield [`byte ${i} replaced`, at(i, other, 1)];
  }
  for (let i = 0; i < b.length; i += 1) if (b[i] === 0x0a && b[i - 1] !== 0x0d) yield [`the LF at ${i} as a lone CR`, at(i, '\r', 1)];
}

test('the drift guard pins the inventory by its bytes: the pinned text, with LF or CRLF line endings, gives its ordered factories; every other edit is refused', () => {
  const text = inventoryText(STEP_ORDER);
  const table = pinned([text]);
  const expected = STEP_ORDER.map((f) => ({ factory: f, module: `./${STEP_MODULES[f]}` }));
  assert.deepEqual(inventoryFactories(Buffer.from(text), table).factories, expected);
  assert.deepEqual(inventoryFactories(crlf(text), table).factories, expected, 'the same script, checked out with CRLF');
  assert.deepEqual(inventoryFactories(text, table).factories, expected, 'a string is its UTF-8 bytes');
  // The answer is a copy: nothing the caller does to it reaches the table.
  inventoryFactories(text, table).factories.push({ factory: 'extraPlugin', module: './extra' });
  assert.deepEqual(inventoryFactories(text, table).factories, expected);
  let count = 0;
  for (const base of [Buffer.from(text), crlf(text)]) {
    for (const [what, edited] of nonEolEdits(base)) {
      assert.throws(() => inventoryFactories(edited, table), REFUSED, what);
      count += 1;
    }
  }
  assert.ok(count > 2000, `only ${count} edits were generated`);
  // Bytes, not decoded text: a byte that is not UTF-8 replaced by another such byte decodes to the same replacement character.
  const odd = Buffer.concat([Buffer.from(`${text}// `), Buffer.from([0xff]), Buffer.from('\n')]);
  assert.deepEqual(inventoryFactories(odd, pinned([odd])).factories, expected);
  assert.throws(() => inventoryFactories(Buffer.concat([odd.subarray(0, odd.length - 2), Buffer.from([0xfe, 0x0a])]), pinned([odd])), REFUSED, '0xff read as 0xfe');
  // Not in the table at all (the real table has never seen this text), and a table that is not a plain own-key lookup.
  assert.throws(() => inventoryFactories(text), REFUSED);
  assert.throws(() => inventoryFactories('', table), REFUSED);
  assert.throws(() => inventoryFactories(text, Object.create(table)), REFUSED, 'an inherited key is not pinned');
});

test('the pinned table holds, for the vendored SDK commit, the factories the provenance recorded, and is frozen', () => {
  const prov = provenance();
  const entries = Object.entries(INVENTORIES);
  assert.ok(entries.length >= 1);
  for (const [sha, entry] of entries) {
    assert.match(sha, /^[0-9a-f]{64}$/);
    assert.match(entry.commit, /^[0-9a-f]{40}$/);
    assert.ok(Object.isFrozen(entry) && Object.isFrozen(entry.factories) && entry.factories.every(Object.isFrozen), sha);
  }
  assert.ok(Object.isFrozen(INVENTORIES));
  const vendored = entries.filter(([, e]) => e.commit === prov.commit);
  assert.equal(vendored.length, 1, 'one pinned inventory for the vendored commit');
  assert.deepEqual(vendored[0][1].factories.map((f) => f.factory), prov.hostingSteps.factories);
});

// The SDK's own inventories are not in this repository. With MAKER_SDK_ROOT naming a local checkout of <sdk-repo>, each pinned one
// is read from its commit (git show, nothing in the checkout changes) at the path the build reads it from (INVENTORY_FILE under the
// SDK package folder). Its bytes hash to the pin and give the pinned factories both as committed (LF) and with every line ending
// turned to CRLF; every generated edit to any other byte is refused.
test('the real pinned inventories, read from their SDK commits, pass with LF and with CRLF; every non-line-ending edit is refused', { skip: process.env.MAKER_SDK_ROOT ? false : 'needs a local SDK checkout (MAKER_SDK_ROOT)' }, () => {
  const { execFileSync } = require('node:child_process');
  let count = 0;
  for (const [sha, entry] of Object.entries(INVENTORIES)) {
    const bytes = execFileSync('git', ['-C', process.env.MAKER_SDK_ROOT, 'show', `${entry.commit}:${SDK_FOLDER}/${INVENTORY_FILE}`], { maxBuffer: 1 << 24 });
    assert.equal(inventorySha256(bytes), sha, entry.commit);
    assert.deepEqual(inventoryFactories(bytes).factories, entry.factories.map((x) => ({ ...x })), `${entry.commit} LF`);
    assert.deepEqual(inventoryFactories(crlf(bytes)).factories, entry.factories.map((x) => ({ ...x })), `${entry.commit} CRLF`);
    for (const base of [bytes, crlf(bytes)]) {
      for (const [what, edited] of nonEolEdits(base, 211)) {
        assert.throws(() => inventoryFactories(edited), REFUSED, `${entry.commit}: ${what}`);
        count += 1;
      }
    }
  }
  assert.ok(count > 5000, `only ${count} edits were generated`);
});

test('the drift guard refuses a step added, omitted, reordered, registered twice, or registered but not listed - and passes the build\'s own plugins around the listed steps', () => {
  const inventory = { factories: [{ factory: 'alphaStep', module: './alpha' }, { factory: 'betaStep', module: './beta-gamma' }, { factory: 'gammaStep', module: './beta-gamma' }] };
  const STEP_NAMES = { alphaStep: 'alpha', betaStep: 'beta', gammaStep: 'gamma' };
  const own = (...steps) => [BUILD_PLUGINS[0], ...steps, BUILD_PLUGINS[1]];
  assert.deepEqual(registrationDifferences(inventory, STEP_NAMES, own('alpha', 'beta', 'gamma')), []);
  // The SDK lists a step this build has no factory for.
  assert.match(registrationDifferences(inventory, { alphaStep: 'alpha', betaStep: 'beta' }, own('alpha', 'beta')).join('\n'), /applies gammaStep, which this build does not apply/);
  // Listed, and made, but not registered.
  assert.match(registrationDifferences(inventory, STEP_NAMES, own('alpha', 'gamma')).join('\n'), /step beta is listed but not registered/);
  assert.match(registrationDifferences(inventory, STEP_NAMES, own('gamma', 'beta', 'alpha')).join('\n'), /registered in the order gamma, beta, alpha; its hosted build lists alpha, beta, gamma/);
  assert.match(registrationDifferences(inventory, STEP_NAMES, own('alpha', 'beta', 'beta', 'gamma')).join('\n'), /step beta is registered 2 times/);
  assert.match(registrationDifferences(inventory, STEP_NAMES, own('alpha', 'beta', 'gamma', 'extra')).join('\n'), /plugin extra is registered, but the SDK's hosted build does not list it/);
});

// What the pinned list says is held to what a build really registers and resolves. A package laid out as the SDK's (scripts/ with its
// inventory and the five step modules, src/ with the stand-in, a shim and an entry; the contents are invented, the module and factory
// names are the ones this build's adapters apply), built by esbuild with the plugins hostingSteps made, in the order the vendor build
// registers them: the plugin objects esbuild was handed (registeredSteps) and the metafile's redirect targets are what is compared.
// Each step module writes a marker when it is loaded, so a refusal is seen to come before any of them runs.
const MARK = "require('node:fs').appendFileSync(require('node:path').join(__dirname, '..', 'loaded'), require('node:path').basename(__filename) + '\\n');\n";
const SAMPLE_PACKAGE = {
  'scripts/hosted-redirects.js': [
    MARK + "const path = require('node:path');",
    "exports.REDIRECTS = { 'shell-telemetry': path.join(__dirname, '..', 'lib', 'shims', 'telemetry.js') };",
    "exports.hostedRedirectPlugin = (redirects) => ({ name: 'hosted-redirect', setup(build) { build.onResolve({ filter: /^shell-telemetry(\\/.*)?$/ }, () => ({ path: redirects['shell-telemetry'] })); } });",
  ].join('\n'),
  'scripts/node-lib.js': MARK + "exports.unbundledSeamPlugin = () => ({ name: 'unbundled-seam', setup() {} });\nexports.hostGlobalsPlugin = () => ({ name: 'host-globals', setup() {} });\n",
  'scripts/hosted-globals.js': MARK + "exports.HOST_GLOBAL_NAMES = ['window'];\nexports.hostGlobalsPlugin = () => ({ name: 'host-globals', setup() {} });\nexports.bindHostGlobals = (js) => js;\n",
  'scripts/hosted-load-timer.js': MARK + "exports.loadTimeTimerPlugin = () => ({ name: 'load-timer', setup() {} });\n",
  'scripts/designer-uuid.js': MARK + "exports.designerUuidPlugin = () => ({ name: 'designer-uuid', setup() {} });\n",
  'scripts/extra.js': MARK + "exports.extraPlugin = () => ({ name: 'extra', setup() {} });\n",
  'src/hosted/hostGlobals.ts': 'export {};\n',
  'src/shims/telemetry.ts': 'export const track = (n: number) => n;\n',
  // The package itself, where an import goes when nothing redirects it.
  'node_modules/shell-telemetry/package.json': '{ "name": "shell-telemetry", "main": "index.js" }\n',
  'node_modules/shell-telemetry/index.js': 'exports.track = (n) => n + 1;\n',
  'node_modules/shell-telemetry/lib/sub.js': 'exports.track = (n) => n + 2;\n',
  'src/entry.ts': "import { track } from 'shell-telemetry';\nimport { track as sub } from 'shell-telemetry/lib/sub';\nexport const both = [track, sub];\n",
};
const packageWith = (inventory, extra = {}) => {
  const pkgDir = makeTempDir('hosting-sample-');
  write(pkgDir, { ...SAMPLE_PACKAGE, ...extra, [INVENTORY_FILE]: inventory });
  return pkgDir;
};
const loadedIn = (pkgDir) => (fs.existsSync(path.join(pkgDir, 'loaded')) ? fs.readFileSync(path.join(pkgDir, 'loaded'), 'utf8').trim().split('\n') : []);

test('an inventory that is not pinned is refused before any of the SDK\'s scripts is loaded', () => {
  const { hostingSteps } = require(path.join(BUILD_DIR, 'hosting-steps.js'));
  const text = inventoryText(STEP_ORDER);
  for (const [what, inventories] of [['the real table', undefined], ['a table pinning another text', pinned([inventoryText(STEP_ORDER.slice(1))])], ['an empty table', {}]]) {
    const pkgDir = packageWith(text);
    assert.throws(() => hostingSteps({ esbuild, pkgDir, inventories }), REFUSED, what);
    assert.deepEqual(loadedIn(pkgDir), [], `${what}: no step module was loaded`);
  }
  // The same package, its inventory pinned, loads them (CRLF on disk as well): the marker is what a refusal is held against.
  for (const inventory of [text, crlf(text)]) {
    const pkgDir = packageWith(inventory);
    hostingSteps({ esbuild, pkgDir, inventories: pinned([text]) });
    assert.ok(loadedIn(pkgDir).includes('hosted-globals.js'), 'a pinned inventory loads its steps');
  }
});

test('the drift guard holds the pinned inventory to the build: each factory from its own module, the plugin objects esbuild was handed, and where each redirected import went', TOOLS, async () => {
  needTools();
  const { hostingSteps, registeredSteps } = require(path.join(BUILD_DIR, 'hosting-steps.js'));
  // The build: the steps in the vendor build's order (build-sdk.js), whatever object stands for each, then the recorder.
  const build = async (pkgDir, steps, { replace = {}, omit = [] } = {}) => {
    let registered = null;
    const record = { name: 'record-registration', setup(b) { registered = registeredSteps(steps, b.initialOptions.plugins); } };
    const plugins = STEP_ORDER.filter((f) => !omit.includes(f)).map((f) => replace[f] || (steps.steps.find((s) => s.factory === f) || {}).plugin).filter(Boolean);
    const result = await esbuild.build({ entryPoints: [path.join(pkgDir, 'src', 'entry.ts')], bundle: true, write: false, metafile: true, logLevel: 'silent', absWorkingDir: pkgDir, plugins: [...plugins, record] });
    return [...registrationDifferences(steps.inventory, steps.stepNames, registered), ...redirectDifferences(result.metafile, steps.redirects, pkgDir)];
  };

  const text = inventoryText(STEP_ORDER);
  const pkgDir = packageWith(text);
  const steps = hostingSteps({ esbuild, pkgDir, inventories: pinned([text]) });
  assert.deepEqual(steps.inventory.factories.map((s) => s.factory), STEP_ORDER);
  // The step objects really are the factories' own, from the modules the inventory names.
  assert.equal(steps.steps.find((s) => s.factory === 'hostGlobalsPlugin').plugin.name, 'host-globals');
  assert.deepEqual(await build(pkgDir, steps), []);
  // Registered as esbuild saw it: a plugin carrying a step's name that is not the object its factory made; a step left out; the
  // redirect step left out, so both imports of the redirected package (one a subpath) resolve elsewhere.
  const impostor = { name: 'host-globals', setup() {} };
  assert.match((await build(pkgDir, steps, { replace: { hostGlobalsPlugin: impostor } })).join('\n'), /plugin host-globals \(not the object its factory made\) is registered, but the SDK's hosted build does not list it/);
  assert.match((await build(pkgDir, steps, { omit: ['loadTimeTimerPlugin'] })).join('\n'), /step load-timer is listed but not registered/);
  const reversed = await build(pkgDir, steps, { replace: Object.fromEntries(STEP_ORDER.map((f, i) => [f, steps.steps.find((s) => s.factory === STEP_ORDER[STEP_ORDER.length - 1 - i]).plugin])) });
  assert.match(reversed.join('\n'), /registered in the order designer-uuid, load-timer, host-globals, unbundled-seam, hosted-redirect; its hosted build lists/);
  const unredirected = (await build(pkgDir, { ...steps, steps: steps.steps.filter((s) => s.factory !== 'hostedRedirectPlugin') }, { omit: ['hostedRedirectPlugin'] })).join('\n');
  assert.match(unredirected, /imports a redirected package, which resolved to node_modules\/shell-telemetry\/index\.js, not the SDK's shim/);
  assert.match(unredirected, /imports a subpath of a redirected package, which resolved to node_modules\/shell-telemetry\/lib\/sub\.js/);

  // An inventory pinned with another list, against the build: a step added, omitted, reordered or substituted, the same factory for
  // every entry, a factory taken from another module; and the pinned inventory edited without being pinned again.
  const reordered = [...STEP_ORDER];
  [reordered[2], reordered[3]] = [reordered[3], reordered[2]];
  const fails = {
    'a step added': [[...STEP_ORDER, 'extraPlugin'], {}, 'build', /applies extraPlugin, which this build does not apply/],
    'a step omitted': [STEP_ORDER.filter((f) => f !== 'designerUuidPlugin'), {}, 'steps', /no longer lists designerUuidPlugin, which this build applies/],
    'the steps reordered': [reordered, {}, 'build', /registered in the order .*; its hosted build lists/],
    'a step substituted': [STEP_ORDER.map((f) => (f === 'loadTimeTimerPlugin' ? 'extraPlugin' : f)), {}, 'steps', /no longer lists loadTimeTimerPlugin/],
    'one factory for every entry': [STEP_ORDER.map(() => 'unbundledSeamPlugin'), {}, 'steps', /no longer lists hostedRedirectPlugin, hostGlobalsPlugin, loadTimeTimerPlugin, designerUuidPlugin/],
    'a factory taken from another module': [STEP_ORDER, { hostGlobalsPlugin: 'node-lib' }, 'steps', /takes hostGlobalsPlugin from \.\/node-lib; this build applies it from \.\/hosted-globals/],
  };
  for (const [what, [order, modules, at, why]] of Object.entries(fails)) {
    const inventory = inventoryText(order);
    const dir = packageWith(inventory);
    const inventories = pinned([inventory, order, modules]);
    if (at === 'steps') {
      assert.throws(() => hostingSteps({ esbuild, pkgDir: dir, inventories }), why, what);
    } else {
      assert.match((await build(dir, hostingSteps({ esbuild, pkgDir: dir, inventories }))).join('\n'), why, what);
    }
  }
  const edited = packageWith(`${text}// one more line\n`);
  assert.throws(() => hostingSteps({ esbuild, pkgDir: edited, inventories: pinned([text]) }), REFUSED);
  assert.deepEqual(loadedIn(edited), []);
});

// esbuild records an import it left external by the specifier as `path`, with no `original`: the guard must read that edge too.
test('the drift guard reads a real esbuild external edge (path, no original): a redirected package left external is refused', TOOLS, async () => {
  needTools();
  const pkgDir = makeTempDir('hosting-external-');
  write(pkgDir, SAMPLE_PACKAGE);
  const redirects = { 'shell-telemetry': path.join(pkgDir, 'lib', 'shims', 'telemetry.js') };
  const result = await esbuild.build({ entryPoints: [path.join(pkgDir, 'src', 'entry.ts')], bundle: true, write: false, metafile: true, logLevel: 'silent', absWorkingDir: pkgDir, external: ['shell-telemetry', 'shell-telemetry/*'] });
  const edges = Object.values(result.metafile.inputs).flatMap((i) => i.imports || []).filter((imp) => imp.external);
  assert.deepEqual(edges.map((imp) => [imp.path, imp.external, 'original' in imp]), [['shell-telemetry', true, false], ['shell-telemetry/lib/sub', true, false]]);
  const differences = redirectDifferences(result.metafile, redirects, pkgDir).join('\n');
  assert.match(differences, /src\/entry\.ts imports a redirected package, which resolved to an external, not the SDK's shim/);
  assert.match(differences, /src\/entry\.ts imports a subpath of a redirected package, which resolved to an external, not the SDK's shim/);
});

test('the drift guard refuses an import of a redirected package, or of a subpath of it, that resolved anywhere but the SDK\'s shim', () => {
  const cwd = path.resolve('/build');
  const redirects = { 'shell-telemetry': path.join(cwd, 'sdk', 'src', 'shims', 'telemetry.ts') };
  const metafile = (resolved, original = 'shell-telemetry', external = false) => ({ inputs: {
    'sdk/src/a.ts': { imports: [{ path: resolved, kind: 'import-statement', original, ...(external ? { external: true } : {}) }, { path: 'node_modules/other/index.js', kind: 'import-statement', original: 'other' }] },
  } });
  assert.deepEqual(redirectDifferences(metafile('sdk/src/shims/telemetry.ts'), redirects, cwd), []);
  assert.deepEqual(redirectDifferences(metafile('sdk/src/shims/telemetry.ts', 'shell-telemetry/lib/index'), redirects, cwd), []);
  assert.match(redirectDifferences(metafile('node_modules/shell-telemetry/index.js'), redirects, cwd).join('\n'), /imports a redirected package, which resolved to node_modules\/shell-telemetry\/index\.js/);
  assert.match(redirectDifferences(metafile('node_modules/shell-telemetry/lib/index.js', 'shell-telemetry/lib/index'), redirects, cwd).join('\n'), /imports a subpath of a redirected package/);
  assert.match(redirectDifferences(metafile('shell-telemetry', 'shell-telemetry', true), redirects, cwd).join('\n'), /resolved to an external/);
  // The shape esbuild writes for an external edge: the specifier as path, no original.
  const external = (spec) => ({ inputs: { 'sdk/src/a.ts': { imports: [{ path: spec, kind: 'import-statement', external: true }] } } });
  assert.match(redirectDifferences(external('shell-telemetry'), redirects, cwd).join('\n'), /imports a redirected package, which resolved to an external/);
  assert.match(redirectDifferences(external('shell-telemetry/lib/index'), redirects, cwd).join('\n'), /imports a subpath of a redirected package, which resolved to an external/);
  assert.deepEqual(redirectDifferences(external('shell-telemetry-extra'), redirects, cwd), []);
  // A package that only starts like a redirected one is not it.
  assert.deepEqual(redirectDifferences(metafile('node_modules/shell-telemetry-extra/index.js', 'shell-telemetry-extra'), redirects, cwd), []);
});

// Where the shim is, is a question about files, not spellings: on a case-sensitive file system SHIM.ts is another file than
// shim.ts, and an import that reached it did not reach the shim; on a case-insensitive one the two spellings name one file.
// The test makes a folder case-sensitive where the platform lets it (Windows: fsutil, on its own temporary folder only), and
// otherwise runs the branch its file system has - so each CI platform proves the half it can.
test('the drift guard compares the resolved shim as a file: another file whose name differs only in case is not the shim', () => {
  const dir = makeTempDir('redirect-case-');
  if (process.platform === 'win32') require('node:child_process').spawnSync('fsutil', ['file', 'setCaseSensitiveInfo', dir, 'enable'], { stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, 'shim.ts'), 'export const shim = 1;\n');
  const caseSensitive = !fs.existsSync(path.join(dir, 'SHIM.ts'));
  const redirects = { 'shell-telemetry': path.join(dir, 'shim.ts') };
  const metafile = (resolved) => ({ inputs: { 'a.ts': { imports: [{ path: resolved, kind: 'import-statement', original: 'shell-telemetry' }] } } });
  assert.deepEqual(redirectDifferences(metafile('shim.ts'), redirects, dir), []);
  if (caseSensitive) {
    fs.writeFileSync(path.join(dir, 'SHIM.ts'), 'export const shim = 2;\n');
    assert.match(redirectDifferences(metafile('SHIM.ts'), redirects, dir).join('\n'), /resolved to SHIM\.ts, not the SDK's shim/);
  } else {
    assert.deepEqual(redirectDifferences(metafile('SHIM.ts'), redirects, dir), [], 'one file, spelled in another case');
    fs.writeFileSync(path.join(dir, 'other.ts'), 'export const shim = 2;\n');
    assert.match(redirectDifferences(metafile('other.ts'), redirects, dir).join('\n'), /resolved to other\.ts, not the SDK's shim/);
  }
});

test('the provenance records the steps the build applied, in the inventory\'s order, and digests of the inventory and the step sources it took them from', () => {
  const { hostingSteps } = provenance();
  assert.deepEqual(hostingSteps.factories, ['hostedRedirectPlugin', 'unbundledSeamPlugin', 'hostGlobalsPlugin', 'loadTimeTimerPlugin', 'designerUuidPlugin']);
  assert.match(hostingSteps.inventorySha256, /^[0-9a-f]{64}$/);
  assert.match(hostingSteps.stepFilesSha256, /^[0-9a-f]{64}$/);
});

// ---- The production scan ----------------------------------------------------------------------------------------------------

const STAND_IN = '<sdk>/packages/sample/src/hosted/hostGlobals.ts';
const ENTRY = '<sdk>/packages/sample/src/entry.ts';
// A package laid out as the SDK's: a stand-in that reads the host's `window` behind a typeof guard, an entry, and a dependency.
function scanFixture(dep) {
  const root = makeTempDir('vendor-scan-');
  write(root, {
    'packages/sample/src/hosted/hostGlobals.ts': 'export const host: any = typeof window !== "undefined" ? window : {};\n',
    'packages/sample/src/entry.ts': 'import { host } from "./hosted/hostGlobals";\nimport { dep } from "dep";\nexport const run = () => [host, dep()];\n',
    'node_modules/dep/index.js': dep,
  });
  return root;
}
async function scanBuild(root, options = {}) {
  const result = await esbuild.build({
    absWorkingDir: root, entryPoints: ['packages/sample/src/entry.ts'], bundle: true, write: false, outfile: path.join(root, 'out', 'core.js'),
    platform: 'browser', format: 'cjs', minify: true, sourcemap: 'external', target: 'es2021', logLevel: 'silent', ...options,
  });
  const text = (ext) => result.outputFiles.find((f) => f.path.endsWith(ext)).text;
  return { code: text('.js'), map: JSON.parse(text('.js.map')), options: { platform: 'browser', minify: true, ...options } };
}
const scan = (built, extra = {}) => scanCore({ ...built, sdkRoots: [], allowed: { self: ['<deps>/dep/index.js'] }, standIn: STAND_IN, entry: ENTRY, eslint, ...extra }).problems;

test('the production scan passes a core whose only host reads are the stand-in\'s and a listed module\'s, and refuses a dependency that reads document, a read only the production branch has, and a read no module is attributed', TOOLS, async () => {
  needTools();
  const clean = await scanBuild(scanFixture('exports.dep = () => typeof self;\n'));
  assert.deepEqual(scan(clean), []);
  assert.ok(freeReferences(clean.code, eslint).some((r) => r.name === 'window'), 'the stand-in\'s window read is in the core');

  const reads = await scanBuild(scanFixture('exports.dep = () => document.title;\n'));
  assert.deepEqual(scan(reads), ['<deps>/dep/index.js reads the free name document, which the core may not read']);

  // esbuild folds NODE_ENV to "production" for a minified browser build, so this read exists only in the shipped bytes.
  const productionOnly = await scanBuild(scanFixture('exports.dep = process.env.NODE_ENV === "production" ? () => document.title : () => 1;\n'));
  assert.deepEqual(scan(productionOnly), ['<deps>/dep/index.js reads the free name document, which the core may not read']);

  // A read added after the build has no mapping: the allowance cannot be met by an unmapped read.
  assert.deepEqual(scan({ ...clean, code: `${clean.code};self;` }), ['the core reads the free name self where the source map attributes it to no module']);

  // A read the allowance lists, in another module than the one it lists.
  assert.deepEqual(scan(clean, { allowed: { self: ['<deps>/other/index.js'] } }), ['<deps>/dep/index.js reads the free name self, which only <deps>/other/index.js may read']);

  // A read allowed to a role is allowed only once the build resolves the role to the module.
  assert.deepEqual(scan(clean, { allowed: { self: [HOST_CAPABILITY_SEAM] } }), [`<deps>/dep/index.js reads the free name self, which only ${HOST_CAPABILITY_SEAM} may read`]);
  assert.deepEqual(scan(clean, { allowed: { self: [HOST_CAPABILITY_SEAM] }, roles: { [HOST_CAPABILITY_SEAM]: '<deps>/dep/index.js' } }), []);
});

test('the host-capability seam is the one SDK module of the build that declares its default host, or the build refuses', () => {
  const map = (...modules) => ({ sources: modules.map(([s]) => s), sourcesContent: modules.map(([, t]) => t) });
  const seam = ['../sdk/packages/sample/src/seam.ts', 'export const DEFAULT_HOST = Object.freeze({});\n'];
  const other = ['../sdk/packages/sample/src/other.ts', 'import { DEFAULT_HOST } from "./seam";\nexport const x = DEFAULT_HOST;\n'];
  const dep = ['../deps/node_modules/dep/index.js', 'export const DEFAULT_HOST = 1;\n'];
  const sdkRoots = [path.resolve('../sdk')];
  assert.equal(hostCapabilitySeam(map(other, seam, dep), { sdkRoots }), '<sdk>/packages/sample/src/seam.ts');
  assert.throws(() => hostCapabilitySeam(map(other, dep), { sdkRoots }), /host-capability seam is not in the core/);
  assert.throws(() => hostCapabilitySeam(map(seam, [seam[0].replace('seam', 'seam2'), seam[1]]), { sdkRoots }), /host-capability seam is ambiguous/);
});

test('every role the allowance names resolves to one SDK module of the build, the feature-flag client included, or the build refuses', () => {
  const map = (...modules) => ({ sources: modules.map(([s]) => s), sourcesContent: modules.map(([, t]) => t) });
  const seam = ['../sdk/packages/sample/src/seam.ts', 'export const DEFAULT_HOST = Object.freeze({});\n'];
  const flags = ['../sdk/packages/flags/src/client.ts', 'export class FeaturesClient { stop() { clearTimeout(this.t); } }\n'];
  const mock = ['../sdk/packages/flags/src/mock.ts', 'export class MockFeaturesClient {}\n'];
  // The source map carries the module as the transform emitted it: the class declared bare, exported by a list at the end.
  const emitted = [flags[0], 'var x = 1;\nclass FeaturesClient {\n  stop() { clearTimeout(this.t); }\n}\nexport {\n  FeaturesClient\n};\n'];
  const mention = ['../sdk/packages/flags/src/use.ts', 'import { FeaturesClient } from "./client";\nexport const c = new FeaturesClient(); // class FeaturesClient is used here\n'];
  const sdkRoots = [path.resolve('../sdk')];
  assert.equal(roleModule(map(seam, mock, mention, emitted), FEATURE_CLIENT, { sdkRoots }), '<sdk>/packages/flags/src/client.ts');
  // No allowance entry names a module by its path inside the SDK package: each is a third-party path or a role.
  for (const [name, modules] of Object.entries(ALLOWED_FREE_READS)) {
    for (const m of modules) assert.ok(m.startsWith('<deps>/') || Object.values(ROLES).includes(m), `${name}: ${m} is a dependency path or a role`);
  }
  assert.deepEqual(ALLOWED_FREE_READS.clearTimeout, [HOST_CAPABILITY_SEAM, FEATURE_CLIENT]);
  assert.deepEqual(resolveRoles(map(seam, mock, flags), { sdkRoots }), {
    [HOST_CAPABILITY_SEAM]: '<sdk>/packages/sample/src/seam.ts', [FEATURE_CLIENT]: '<sdk>/packages/flags/src/client.ts',
  });
  assert.throws(() => resolveRoles(map(seam, mock), { sdkRoots }), /feature-flag client is not in the core/);
  assert.throws(() => resolveRoles(map(seam, flags, [flags[0].replace('client', 'client2'), flags[1]]), { sdkRoots }), /feature-flag client is ambiguous/);
});

test('an adapter private copy is named by its file name and resolved to exactly one module both graphs bundle, or the build refuses', () => {
  const shared = new Set(['errors/index', 'tools/hostLimits', 'workspace/retryTransientIo']);
  assert.deepEqual([...resolvePrivateCopies(['hostLimits'], shared)].sort(), ['tools/hostLimits', 'workspace/retryTransientIo']);
  // The built-in name may match nothing; an operand may not.
  assert.deepEqual([...resolvePrivateCopies([], new Set(['errors/index']))], []);
  assert.throws(() => resolvePrivateCopies(['hostLimit'], shared), /--adapter-private-copy hostLimit names no module the core and the adapters both bundle/);
  // A path is refused, so neither the runbook nor a command line spells the SDK's layout.
  assert.throws(() => resolvePrivateCopies(['tools/hostLimits'], shared), /name a module by its file name, not a path/);
  assert.throws(() => resolvePrivateCopies(['tools\\hostLimits'], shared), /not a path/);
  assert.throws(() => resolvePrivateCopies(['hostLimits'], new Set([...shared, 'other/hostLimits'])), /--adapter-private-copy hostLimits is ambiguous: the core and the adapters share 2 modules/);
  assert.throws(() => resolvePrivateCopies([], new Set(['a/retryTransientIo', 'b/retryTransientIo'])), /retryTransientIo is ambiguous/);
});

test('the production scan refuses a core without the stand-in, and any build that is not the minified production one', TOOLS, async () => {
  needTools();
  const clean = await scanBuild(scanFixture('exports.dep = () => typeof self;\n'));
  assert.ok(scan(clean, { standIn: '<sdk>/packages/sample/src/hosted/missing.ts' }).includes('the core does not contain the host-globals stand-in, so the hosting steps did not bind it'));
  assert.match(productionRefusal({ minify: false, platform: 'browser' }), /only a minified build: an unminified one folds NODE_ENV to development/);
  assert.match(productionRefusal({ minify: true, platform: 'node' }), /not a node build/);
  assert.match(productionRefusal({ minify: true, platform: 'browser', define: { 'process.env.NODE_ENV': '"development"' } }), /defines NODE_ENV as "development"/);
  assert.equal(productionRefusal({ minify: true, platform: 'browser' }), null);
  assert.deepEqual(scan({ ...clean, options: { minify: false, platform: 'browser' } }), ['the production scan reads only a minified build: an unminified one folds NODE_ENV to development']);
});

// The shipped core's free reads, as a multiset. The build attributed each to its module through the source map (which is not shipped);
// here, without the map, the count of each name holds the core to that scan: a module that reads `window` outside the stand-in, or
// a dependency that starts reading `document`, changes it. The stand-in reads each host name twice (a typeof guard and the read).
// The SDK's witnessed timer (SDK commit c46595334094: a data-fix throttle wait guards, sets and clears its own timer in the module the
// allow-list names for both) reads setTimeout twice more and clearTimeout once more than the core it replaced.
// The names the SDK's host-globals step binds, which the stand-in reads from the host.
const HOST_NAMES = ['window', 'navigator', 'process', 'console', 'DOMParser', 'XMLSerializer', 'Node'];
const SHIPPED_FREE_READS = {
  DOMParser: 2, Node: 2, URL: 2, XMLSerializer: 2, clearTimeout: 3, console: 2, define: 3, global: 6, java: 1, module: 1,
  navigator: 2, process: 2, self: 6, setTimeout: 4, structuredClone: 2, window: 2,
};
test('the shipped core reads, as a free name, only what the build\'s production scan allowed: the stand-in\'s host names, the listed probes and module', TOOLS, () => {
  needTools();
  const counts = {};
  for (const ref of freeReferences(fs.readFileSync(path.join(VENDOR, 'cds-maker-sdk.core.cjs'), 'utf8'), eslint)) {
    assert.equal(ref.isWrite, false, `the core writes the free name ${ref.name}`);
    counts[ref.name] = (counts[ref.name] || 0) + 1;
  }
  assert.deepEqual(Object.fromEntries(Object.entries(counts).sort()), Object.fromEntries(Object.entries(SHIPPED_FREE_READS).sort()));
  for (const name of Object.keys(counts)) {
    assert.ok(name === 'module' || Object.prototype.hasOwnProperty.call(ALLOWED_FREE_READS, name) || HOST_NAMES.includes(name), `${name} is allowed or a host name the stand-in reads`);
  }
});
const provenanceHostNames = () => ['window', 'navigator', 'process', 'console', 'DOMParser', 'XMLSerializer', 'Node'];

// ---- The compiler evidence --------------------------------------------------------------------------------------------------

// A small SDK tree the evidence builds below bundle.
const EVIDENCE_TREE = {
  'packages/cds-maker-sdk/tsconfig.json': '{ "compilerOptions": { "target": "es2021" } }\n',
  'packages/cds-maker-sdk/src/pages/compile.ts': 'import { Kind, Holder, PageError } from "./kind";\nimport { pad } from "pad";\nexport const compile = (s: string) => pad(s) + Kind.Page + new Holder().value;\nexport const fail = () => new PageError("no page");\n',
  'packages/cds-maker-sdk/src/pages/kind.ts': 'export enum Kind { Page = 1, Form = 2 }\nexport class Holder { value = Kind.Form; }\nexport class PageError extends Error {}\n',
  'packages/cds-maker-sdk/src/entry.ts': 'export { compile, fail } from "./pages/compile";\nexport const unrelated = 1;\n',
  'packages/cds-maker-sdk/src/node/load.ts': 'import { where } from "./where";\nexport function loadSample() { return where(); }\n',
  'packages/cds-maker-sdk/src/node/where.ts': 'export const where = () => "typescript";\n',
  'packages/cds-maker-sdk/src/node/entry.ts': 'export { loadSample } from "./load";\n',
  'node_modules/pad/index.js': 'exports.pad = (s) => " " + s;\n',
  'node_modules/pad/package.json': '{ "name": "pad", "version": "1.0.0" }\n',
};

// Two modules whose initialisers set the same value, first one wins; the reader reaches both, and an entry that imports one of them
// first makes it initialise first. Identifiers are not renamed, so each module ships the same text either way and only the order of
// the shipped bytes differs - and so does what the core's read returns. Its own tree under its own root (fictional paths).
const INIT_ROOT = 'sample-sdk/src';
const INIT_TREE = {
  [`${INIT_ROOT}/parts/first.ts`]: 'export const first = 1;\n(globalThis as any).winner ??= "first";\n',
  [`${INIT_ROOT}/parts/second.ts`]: 'export const second = 2;\n(globalThis as any).winner ??= "second";\n',
  [`${INIT_ROOT}/parts/reader.ts`]: 'import { first } from "./first";\nimport { second } from "./second";\nexport const read = () => [(globalThis as any).winner, first + second];\n',
  [`${INIT_ROOT}/entry.ts`]: 'export { read } from "./parts/reader";\n',
  [`${INIT_ROOT}/node/entry.ts`]: 'export const where = () => "node";\n',
};
const SECOND_FIRST = { [`${INIT_ROOT}/entry.ts`]: 'import "./parts/second";\nexport { read } from "./parts/reader";\n' };
const runCore = (text) => {
  const sandbox = { module: { exports: {} } };
  sandbox.exports = sandbox.module.exports;
  sandbox.globalThis = sandbox;
  require('node:vm').runInNewContext(text, sandbox);
  // The array comes from the sandbox's realm; copy it into this one so deepEqual compares values.
  return JSON.parse(JSON.stringify(sandbox.module.exports.read()));
};

// One actual build of a tree, in a folder of its own: the core and the Node file as esbuild writes them, as raw bytes.
async function builtBytes(tree) {
  const root = makeTempDir('vendor-evidence-');
  write(root, tree);
  const recorder = recordingEsbuild(esbuild);
  const base = { absWorkingDir: root, bundle: true, logLevel: 'silent', target: 'es2021', format: 'cjs' };
  await recorder.esbuild.build({ ...base, entryPoints: [`${INIT_ROOT}/entry.ts`], outfile: path.join(root, 'out', 'core.cjs'), platform: 'browser', minifyWhitespace: true, minifySyntax: true });
  await recorder.esbuild.build({ ...base, entryPoints: [`${INIT_ROOT}/node/entry.ts`], outfile: path.join(root, 'out', 'node.cjs'), platform: 'node' });
  return { root, core: fs.readFileSync(path.join(root, 'out', 'core.cjs')), node: fs.readFileSync(path.join(root, 'out', 'node.cjs')) };
}
const TS_EVIDENCE = { typescriptVersion: '5.8.3', typescriptSha256: 'a'.repeat(64) };
const IDENTITY = (over = {}) => ({ kind: 'bundled', sdkCoreSha256: 'c'.repeat(64), sdkNodeSha256: 'd'.repeat(64), typescriptVersion: '5.8.3', typescriptSha256: 'e'.repeat(64), ...over });

test('compiler evidence: two actual builds of one tree, in two folders, ship the same bytes and are equivalent; the same modules initialised in the opposite order are not', TOOLS, async () => {
  needTools();
  const a = await builtBytes(INIT_TREE);
  const b = await builtBytes(INIT_TREE);
  assert.notEqual(a.root, b.root);
  assert.ok(a.core.equals(b.core) && a.node.equals(b.node), 'the same bytes from two folders');
  const evidenceA = compilerEvidence({ core: a.core, node: a.node, ...TS_EVIDENCE });
  const evidenceB = compilerEvidence({ core: b.core, node: b.node, ...TS_EVIDENCE });
  assert.equal(identityAlias(IDENTITY(), evidenceA, evidenceB).compileEquivalent, true);
  // The control: the opposite initialiser order is another compile - the shipped core does something else - and other bytes.
  const reversed = await builtBytes({ ...INIT_TREE, ...SECOND_FIRST });
  assert.deepEqual([runCore(a.core.toString('utf8')), runCore(reversed.core.toString('utf8'))], [['first', 3], ['second', 3]]);
  assert.deepEqual(evidenceDifferences(evidenceA, compilerEvidence({ core: reversed.core, node: reversed.node, ...TS_EVIDENCE })), ['coreSha256']);
  assert.equal(identityAlias(IDENTITY(), evidenceA, compilerEvidence({ core: reversed.core, node: reversed.node, ...TS_EVIDENCE })).compileEquivalent, false);
});

// Every way evidence can be invalid: not an object, a value missing, a value of another shape, a key that is not one of the four.
const MALFORMED = (good) => [
  ['null', null], ['an array', []], ['a string', 'x'], ['an object of another class', Object.assign(Object.create({ any: 1 }), good)],
  ...Object.keys(good).flatMap((k) => {
    const { [k]: _gone, ...rest } = good;
    return [
      [`${k} missing`, rest], [`${k} null`, { ...good, [k]: null }], [`${k} a number`, { ...good, [k]: 5 }], [`${k} empty`, { ...good, [k]: '' }],
      // A version must be a package version as npm writes one: whitespace (alone or around it), a `v`, a range or a part missing is not.
      ...(k === 'typescriptVersion' ? [' ', '\t', `${good[k]} `, ` ${good[k]}`, `v${good[k]}`, `^${good[k]}`, good[k].split('.').slice(0, 2).join('.'), `${good[k]}.`, `${good[k]}\n`].map((v) => [`${k} ${JSON.stringify(v)}`, { ...good, [k]: v }])
        : [[`${k} upper-case`, { ...good, [k]: good[k].toUpperCase() }], [`${k} 63 hex`, { ...good, [k]: good[k].slice(1) }], [`${k} 65 hex`, { ...good, [k]: `${good[k]}0` }]]),
    ];
  }),
  ['an extra key', { ...good, options: 'a'.repeat(64) }],
];

test('compiler evidence is the raw shipped core and Node adapters and the vendored TypeScript version and bytes: each changed alone is not equivalent, and invalid evidence on either side throws', () => {
  const committed = { core: fs.readFileSync(path.join(VENDOR, 'cds-maker-sdk.core.cjs')), node: fs.readFileSync(path.join(VENDOR, 'cds-maker-sdk.node.cjs')) };
  const ts = vendoredTypescript(VENDOR);
  const of = (over = {}) => compilerEvidence({ ...committed, typescriptVersion: ts.version, typescriptSha256: ts.sha256, ...over });
  const base = of();
  assert.deepEqual(Object.keys(base).sort(), [...EVIDENCE_KEYS].sort());
  assert.deepEqual(base, provenance().compilerEvidence, 'the recorded evidence is the committed bytes\' and the vendored compiler\'s');
  assert.equal(identityAlias(IDENTITY(), base, of()).compileEquivalent, true);
  // Each artifact changed alone, at its first, a middle and its last byte, by a byte added at either end, by CRLF for LF, and the
  // compiler's version or bytes alone: each is a difference in that value only, and the alias is not equivalent.
  const variants = (bytes) => {
    const flip = (i) => { const out = Buffer.from(bytes); out[i] ^= 1; return out; };
    const lf = bytes.indexOf(0x0a);
    return [flip(0), flip(bytes.length >> 1), flip(bytes.length - 1), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes]), Buffer.concat([bytes, Buffer.from('\n')]),
      ...(lf > -1 ? [Buffer.concat([bytes.subarray(0, lf), Buffer.from('\r\n'), bytes.subarray(lf + 1)])] : [])];
  };
  let generated = 0;
  for (const [part, key] of [['core', 'coreSha256'], ['node', 'nodeSha256']]) {
    for (const bytes of variants(committed[part])) {
      const other = of({ [part]: bytes });
      assert.deepEqual([evidenceDifferences(base, other), evidenceDifferences(other, base)], [[key], [key]]);
      assert.equal(identityAlias(IDENTITY(), other, base).compileEquivalent, false);
      generated += 1;
    }
  }
  for (const [key, value] of [['typescriptVersion', '5.8.4'], ['typescriptVersion', `${ts.version}-dev.1`], ['typescriptSha256', 'b'.repeat(64)]]) {
    assert.deepEqual(evidenceDifferences(base, of({ [key]: value })), [key]);
    assert.equal(identityAlias(IDENTITY(), base, of({ [key]: value })).compileEquivalent, false);
    generated += 1;
  }
  assert.ok(generated >= 15, `generated ${generated}`);
  // Invalid on either side throws, and so does every alias decided from it; nothing falls back to a verdict.
  for (const [what, bad] of MALFORMED(base)) {
    assert.throws(() => evidenceDifferences(bad, base), /prior build has malformed compile evidence/, what);
    assert.throws(() => evidenceDifferences(base, bad), /current build has malformed compile evidence/, what);
    assert.throws(() => identityAlias(IDENTITY(), bad, base), /malformed compile evidence/, what);
    assert.throws(() => identityAlias(IDENTITY(), base, bad), /malformed compile evidence/, what);
    assert.throws(() => identityAliasesFrom([{ identity: IDENTITY({ sdkCoreSha256: '1'.repeat(64) }), evidence: bad }], { identity: IDENTITY(), evidence: base }), /malformed compile evidence/, what);
    assert.throws(() => evidenceDifferences(bad, bad), /malformed compile evidence/, `${what}, on both sides`);
    assert.throws(() => identityAlias(IDENTITY(), bad, bad), /malformed compile evidence/, `${what}, an alias with it on both sides`);
    // A shipped build whose identity is this build's is omitted, never compared: its evidence, and this build's, are still validated first.
    assert.throws(() => identityAliasesFrom([{ identity: IDENTITY(), evidence: bad }], { identity: IDENTITY(), evidence: base }), /malformed compile evidence/, `${what}, on a self-identity`);
    assert.throws(() => identityAliasesFrom([{ identity: IDENTITY(), evidence: base }], { identity: IDENTITY(), evidence: bad }), /malformed compile evidence/, `${what}, on this build beside a self-identity`);
    assert.throws(() => identityAliasesFrom([], { identity: IDENTITY(), evidence: bad }), /malformed compile evidence/, `${what}, on this build with no shipped build`);
  }
  // The evidence is made from bytes; text (which a CRLF checkout or a decoder could have changed) is refused.
  assert.throws(() => compilerEvidence({ ...committed, core: committed.core.toString('latin1'), typescriptVersion: ts.version, typescriptSha256: ts.sha256 }), /raw bytes/);
  assert.throws(() => of({ typescriptSha256: 'x' }), /malformed \(typescriptSha256\)/);
  assert.throws(() => of({ typescriptVersion: ' ' }), /malformed \(typescriptVersion\)/, 'a whitespace-only version is not a version');
  // Missing prior evidence on a self-identity: no evidence key at all, and evidence that is undefined.
  assert.throws(() => identityAliasesFrom([{ identity: IDENTITY() }], { identity: IDENTITY(), evidence: base }), /shipped build 1 has malformed compile evidence \(evidence\)/);
  assert.throws(() => identityAliasesFrom([{ identity: IDENTITY(), evidence: undefined }], { identity: IDENTITY(), evidence: base }), /malformed compile evidence/);
});

// The TypeScript version is a complete SemVer 2.0.0 version (https://semver.org): every invalid form is generated from valid ones, so
// a variant nobody listed - a leading zero in another numeric identifier, an empty identifier elsewhere - is already covered.
test('the TypeScript version in compiler evidence is a complete SemVer 2.0.0 version: generated leading zeroes, empty identifiers, whitespace and missing parts are refused', () => {
  const bytes = { core: Buffer.from('core'), node: Buffer.from('node'), typescriptSha256: 'a'.repeat(64) };
  const evidenceWith = (typescriptVersion) => compilerEvidence({ ...bytes, typescriptVersion });
  // Valid, including the edges the grammar allows: zero itself, a prerelease identifier that is alphanumeric despite a leading
  // zero (`0a`), and build metadata, whose identifiers may have leading zeroes.
  const valid = ['5.8.3', '0.0.0', '10.20.30', '5.8.3-rc.0', '5.8.3-rc.1', '5.9.0-dev.20250101', '5.8.3-0a', '5.8.3-x-y.7', '5.8.3+001', '5.8.3-rc.1+build.01'];
  for (const v of valid) assert.equal(evidenceWith(v).typescriptVersion, v, v);
  const invalid = new Set();
  for (const v of ['5.8.3', '5.8.3-rc.1', '5.8.3-rc.1.2', '5.8.3-1.rc.2+b.1']) {
    const at = v.search(/[-+]/);
    const [core, rest] = at === -1 ? [v, ''] : [v.slice(0, at), v.slice(at)];
    const parts = core.split('.');
    // A leading zero in each numeric identifier of the core.
    parts.forEach((_p, i) => invalid.add([...parts.slice(0, i), `0${parts[i]}`, ...parts.slice(i + 1)].join('.') + rest));
    // A missing or empty part of the core.
    parts.forEach((_p, i) => {
      invalid.add([...parts.slice(0, i), ...parts.slice(i + 1)].join('.') + rest);
      invalid.add([...parts.slice(0, i), '', ...parts.slice(i + 1)].join('.') + rest);
    });
    // A leading zero in each numeric prerelease identifier, and each prerelease or build identifier emptied.
    const pre = rest.startsWith('-') ? rest.slice(1).split('+')[0].split('.') : [];
    const build = rest.includes('+') ? rest.slice(rest.indexOf('+') + 1).split('.') : [];
    const join = (p, b) => core + (p ? `-${p.join('.')}` : '') + (b ? `+${b.join('.')}` : '');
    pre.forEach((id, i) => {
      if (/^\d+$/.test(id)) invalid.add(join([...pre.slice(0, i), `0${id}`, ...pre.slice(i + 1)], build.length ? build : null));
      invalid.add(join([...pre.slice(0, i), '', ...pre.slice(i + 1)], build.length ? build : null));
    });
    build.forEach((_id, i) => invalid.add(join(pre.length ? pre : null, [...build.slice(0, i), '', ...build.slice(i + 1)])));
    // An empty prerelease or build part (a `-` after a prerelease, or in build metadata, is an identifier character, so not here).
    if (!rest) invalid.add(`${v}-`);
    if (!build.length) invalid.add(`${v}+`);
    invalid.add(`${v}.`);
    // Whitespace at every position, and around the whole.
    for (let i = 0; i <= v.length; i += 1) for (const ws of [' ', '\t', '\n']) invalid.add(v.slice(0, i) + ws + v.slice(i));
  }
  // The generation reaches the forms that got through before (`5.8.3-rc.01`) and their siblings in every position.
  for (const v of ['5.8.3-rc.01', '05.8.3', '5.08.3', '5.8.03', '5.8', '5.8.3-.1', '5.8.3-rc.', '5.8.3-rc..2', '5.8.3-01.rc.2+b.1', '5.8.3-1.rc.2+b.', ' 5.8.3', '5.8.3\n']) assert.ok(invalid.has(v), `generated ${JSON.stringify(v)}`);
  // Not SemVer at all: nothing, a `v`, a range.
  for (const v of ['', 'v5.8.3', '^5.8.3', '5.8.x']) invalid.add(v);
  let refused = 0;
  for (const v of invalid) {
    assert.throws(() => evidenceWith(v), /malformed \(typescriptVersion\)/, JSON.stringify(v));
    assert.throws(() => evidenceDifferences({ coreSha256: 'c'.repeat(64), nodeSha256: 'd'.repeat(64), typescriptSha256: 'a'.repeat(64), typescriptVersion: v },
      { coreSha256: 'c'.repeat(64), nodeSha256: 'd'.repeat(64), typescriptSha256: 'a'.repeat(64), typescriptVersion: v }), /malformed compile evidence/, `${JSON.stringify(v)} on both sides`);
    refused += 1;
  }
  assert.ok(refused >= 150, `generated ${refused}`);
});

// The real SDK rebuilt twice, each build in its own scratch folder from the commit the provenance records (build.js --commit ... --out):
// both are the committed bytes, and the comparator says equivalent before the build would omit a self-alias. It needs the SDK checkout
// and the build's third-party packages, which this repository does not hold, so it runs where a maintainer names them:
//   MAKER_SDK_ROOT=<sdk-checkout> MODEL_APPS_SDK_DEPS=<deps-dir> MODEL_APPS_SDK_CODES_TABLE=<table.ts> MODEL_APPS_SDK_CODES_CATALOG=<catalog-dir>
const REAL_SDK = ['MAKER_SDK_ROOT', 'MODEL_APPS_SDK_DEPS', 'MODEL_APPS_SDK_CODES_TABLE', 'MODEL_APPS_SDK_CODES_CATALOG'].every((k) => process.env[k]);
test('the real SDK, rebuilt twice in two folders with no shipped build rebuilt, is the committed core, Node adapters, aliases and constructor table both times, and the two builds are equivalent', { skip: REAL_SDK ? false : 'needs MAKER_SDK_ROOT, MODEL_APPS_SDK_DEPS, MODEL_APPS_SDK_CODES_TABLE and MODEL_APPS_SDK_CODES_CATALOG' }, () => {
  needTools();
  const committed = provenance();
  const rebuilt = [1, 2].map(() => {
    const out = makeTempDir('vendor-rebuild-');
    const run = require('node:child_process').spawnSync(process.execPath, [path.join(BUILD_DIR, 'build.js'), '--sdk', process.env.MAKER_SDK_ROOT, '--from-src',
      '--deps', process.env.MODEL_APPS_SDK_DEPS, '--commit', committed.commit, '--codes-table', process.env.MODEL_APPS_SDK_CODES_TABLE,
      '--codes-catalog', process.env.MODEL_APPS_SDK_CODES_CATALOG, '--adapter-private-copy', 'hostCapabilities', '--out', out], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    return { out, provenance: JSON.parse(fs.readFileSync(path.join(out, 'cds-maker-sdk.provenance.json'), 'utf8')) };
  });
  for (const { out, provenance: built } of rebuilt) {
    for (const name of ['cds-maker-sdk.core.cjs', 'cds-maker-sdk.node.cjs']) {
      assert.ok(fs.readFileSync(path.join(out, name)).equals(fs.readFileSync(path.join(VENDOR, name))), `${name} rebuilt in ${out} is the committed bytes`);
    }
    assert.deepEqual(built.compilerEvidence, committed.compilerEvidence);
    // No shipped build is rebuilt: each is read from its commit (shipped-builds.js), so the aliases, with the released build's full
    // identity and its `false` verdict, and the constructor table this build measured are the committed ones.
    assert.deepEqual(built.identityAliases, committed.identityAliases);
    assert.deepEqual(built.errorConstructorNames, committed.errorConstructorNames);
  }
  assert.equal(identityAlias(IDENTITY(), rebuilt[0].provenance.compilerEvidence, rebuilt[1].provenance.compilerEvidence).compileEquivalent, true);
});

// A vendored TypeScript folder as the plugin ships it: the brotli-compressed minified compiler and the provenance that records it.
function typescriptVendor(text, recorded = text, version = '5.8.3') {
  const zlib = require('node:zlib');
  const dir = makeTempDir('vendor-ts-');
  fs.mkdirSync(path.join(dir, 'typescript'));
  fs.writeFileSync(path.join(dir, 'typescript', 'typescript.min.js.br'), zlib.brotliCompressSync(Buffer.from(text)));
  const hash = require('node:crypto').createHash('sha256').update(recorded).digest('hex');
  fs.writeFileSync(path.join(dir, 'typescript', 'PROVENANCE.json'), JSON.stringify({ version, minified: { sha256: hash, bytes: Buffer.byteLength(recorded) } }));
  return { dir, hash };
}

test('compiler evidence: the TypeScript compiler is read from its bytes, which must be the compiler its provenance records', () => {
  const one = typescriptVendor('var ts = 1;\n');
  const other = typescriptVendor('var ts = 2;\n');
  assert.equal(vendoredTypescriptSha256(one.dir), one.hash);
  assert.notEqual(vendoredTypescriptSha256(one.dir), vendoredTypescriptSha256(other.dir), 'another compiler is another hash');
  // The bytes changed, the provenance did not: reading the provenance alone would take this for the recorded compiler.
  const stale = typescriptVendor('var ts = 2;\n', 'var ts = 1;\n');
  assert.throws(() => vendoredTypescriptSha256(stale.dir), /does not match its provenance/);
  // The version the provenance records must be a package version: one of whitespace only, or none, is refused.
  assert.deepEqual(vendoredTypescript(one.dir), { version: '5.8.3', sha256: one.hash });
  for (const version of [' ', '', 'v5.8.3', null]) assert.throws(() => vendoredTypescript(typescriptVendor('var ts = 1;\n', 'var ts = 1;\n', version).dir), /records no package version/, JSON.stringify(version));
  // The plugin's own vendored compiler is the one its provenance records.
  assert.equal(vendoredTypescriptSha256(VENDOR), JSON.parse(fs.readFileSync(path.join(VENDOR, 'typescript', 'PROVENANCE.json'), 'utf8')).minified.sha256);
});

const H64 = (text) => require('node:crypto').createHash('sha256').update(text).digest('hex');
const EVIDENCE = (over = {}) => ({ coreSha256: H64('core'), nodeSha256: H64('node'), typescriptVersion: '5.8.3', typescriptSha256: H64('t1'), ...over });

test('each shipped build is an alias decided directly against this build, unless its whole identity is this build\'s', () => {
  const mine = EVIDENCE({ coreSha256: H64('mine') });
  const between = EVIDENCE({ coreSha256: H64('between') });
  const newest = { identity: IDENTITY({ sdkCoreSha256: '1'.repeat(64) }), evidence: between };
  // The earliest shipped build ships what this one ships; the newer one did not. Each is compared with this build, never through
  // the build in between, so the earliest build's turns resume.
  const earliest = { identity: IDENTITY({ [LABEL_KEY]: 'v0', sdkCoreSha256: '2'.repeat(64) }), evidence: mine };
  const current = { identity: IDENTITY({ sdkCoreSha256: '3'.repeat(64) }), evidence: mine };
  assert.deepEqual(identityAliasesFrom([newest, earliest], current), [
    { identity: newest.identity, compileEquivalent: false, evidence: { prior: between, current: mine } },
    { identity: earliest.identity, compileEquivalent: true, evidence: { prior: mine, current: mine } },
  ]);
  // A shipped build that is this build (every field of its identity) is not an alias of itself.
  assert.deepEqual(identityAliasesFrom([{ identity: current.identity, evidence: mine }, earliest], current).map((a) => a.identity), [earliest.identity]);
  // Any one field of the identity differing - the compiler's version alone, or a runtime label alone - is another identity: an alias.
  for (const over of [{ typescriptVersion: '5.8.4' }, { [LABEL_KEY]: 'v2' }]) {
    const other = { identity: { ...current.identity, ...over }, evidence: mine };
    assert.deepEqual(identityAliasesFrom([other], current), [{ identity: other.identity, compileEquivalent: true, evidence: { prior: mine, current: mine } }], JSON.stringify(over));
  }
  // An unshipped intermediate build is not given, so it is not listed: the aliases are exactly the shipped builds that are not this one.
  assert.deepEqual(identityAliasesFrom([], current), []);
  // Two shipped builds with one identity (a plugin release that did not change the SDK) are one alias; with different evidence for
  // one identity, the list cannot be decided and the build refuses.
  assert.deepEqual(identityAliasesFrom([newest, { ...newest }, earliest], current), identityAliasesFrom([newest, earliest], current));
  assert.throws(() => identityAliasesFrom([newest, { ...newest, evidence: mine }], current), /two shipped builds have the identity .* but different compile evidence/);
  // Identities that differ in one field only - the compiler's version, or a runtime label - are not duplicates: each is an alias.
  for (const over of [{ typescriptVersion: '5.8.4' }, { [LABEL_KEY]: 'v2' }]) {
    const twin = { identity: { ...newest.identity, ...over }, evidence: mine };
    assert.deepEqual(identityAliasesFrom([newest, twin], current).map((a) => a.identity), [newest.identity, twin.identity], JSON.stringify(over));
  }
});

// The shipped builds the vendored provenance must name (scripts/_vendor-build/shipped-builds.json, newest first): each one whose
// identity is not this build's is an alias, in that order, decided by its own evidence; the released plugin this suite's fixtures
// were recorded from is one of them, with the identity its turns stored.
test('the provenance names every shipped build as an alias, each decided by the four values of both builds, recorded on both sides; today\'s released build is not equivalent', () => {
  const { compilerEvidence: evidence, identityAliases } = provenance();
  const shipped = shippedBuilds();
  assert.ok(shipped.includes(SHIPPED_PLUGIN_COMMIT), 'the released plugin of the fixtures is a shipped build');
  // At most one alias per shipped build: builds that share an identity are one alias, and a build that is this one is none.
  assert.ok(identityAliases.length >= 1 && identityAliases.length <= shipped.length, `${identityAliases.length} aliases for ${shipped.length} shipped builds`);
  assert.equal(new Set(identityAliases.map((a) => JSON.stringify(a.identity))).size, identityAliases.length, 'no identity is listed twice');
  for (const alias of identityAliases) {
    assert.deepEqual(Object.keys(alias).sort(), ['compileEquivalent', 'evidence', 'identity']);
    // This build's side is this build's evidence; the decision is the four values, and nothing else.
    assert.deepEqual(alias.evidence.current, evidence);
    assert.equal(alias.compileEquivalent, evidenceDifferences(alias.evidence.prior, alias.evidence.current).length === 0);
  }
  // The identity a turn paused under the released build stored, field for field (its runtime label included), is listed once. Its
  // shipped core and adapters are other bytes than this build's, so it is not equivalent.
  const released = identityAliases.filter((a) => require('node:util').isDeepStrictEqual(a.identity, SHIPPED_IDENTITY));
  assert.equal(released.length, 1);
  assert.deepEqual(evidenceDifferences(released[0].evidence.prior, released[0].evidence.current), ['coreSha256', 'nodeSha256']);
  assert.equal(released[0].compileEquivalent, false);
  assert.deepEqual([released[0].evidence.prior.coreSha256, released[0].evidence.prior.nodeSha256], [SHIPPED_IDENTITY.sdkCoreSha256, SHIPPED_IDENTITY.sdkNodeSha256]);
});
