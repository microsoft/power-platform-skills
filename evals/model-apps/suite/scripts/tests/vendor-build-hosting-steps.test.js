'use strict'; // @test area=architecture layer=root kind=guard
// THE VENDOR BUILD'S HOSTING STEPS AND ITS GUARDS (scripts/_vendor-build: hosting-steps.js, production-scan.js, compiler-evidence.js).
//
// The vendor build applies the SDK's own hosted-build steps to the core, so it loads in a plain V8 realm with nothing installed on the
// process. Three guards hold a build to that, and each is held here to the variants it must refuse, on SYNTHETIC inputs (invented
// factories, packages and modules - never the SDK's own sources, which are not in this repository):
//   - the drift guard: the steps actually registered, in order, against the SDK's inventory; every import of a redirected package,
//     subpath included, resolved to the SDK's shim (registrationDifferences, redirectDifferences);
//   - the production scan: every free name the minified, production core reads, attributed to its module by the source map
//     (scanCore); an unminified build is refused, since it folds NODE_ENV to the other branch;
//   - the compiler evidence behind a page-compiler identity alias: a change to compiled code, a dependency, a resolution edge, an
//     option, the TypeScript transform or the Node loader breaks equivalence; two scratch folders of one tree agree.
// And the committed files are held to what the build recorded: the shipped core's free reads, and the provenance's steps and alias;
// and a build that held its error constructors' spellings can be the next build's prior (build.js --prior).
//
// The drift guard needs only the TypeScript the plugin vendors. The scan and the evidence need esbuild and ESLint, which only the
// vendor build installs (`npm ci` in plugins/model-apps/scripts/_vendor-build): those cases skip without them, except where
// VENDOR_BUILD_TOOLS_REQUIRED=1 (the workflow's vendor-build job sets it after installing them), where their absence fails.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_ROOT } = require('./helpers/plugin-root.js');
const { makeTempDir } = require('./helpers/temp-dirs');
const { loadVendoredTypeScript } = require('../../../../../plugins/model-apps/scripts/host/typescript-compiler.js');
const { readInventory, registrationDifferences, redirectDifferences, BUILD_PLUGINS } = require('../../../../../plugins/model-apps/scripts/_vendor-build/hosting-steps.js');
const { scanCore, productionRefusal, freeReferences, ALLOWED_FREE_READS } = require('../../../../../plugins/model-apps/scripts/_vendor-build/production-scan.js');
const { recordingEsbuild, compilerEvidence, evidenceDifferences, vendoredTypescriptSha256, identityAliasesAfter } = require('../../../../../plugins/model-apps/scripts/_vendor-build/compiler-evidence.js');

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

// An inventory in the shape of the SDK's: factories required by destructuring, one options object with a globalName and a literal
// plugins list of factory calls. The names are invented.
const INVENTORY = [
  "const { alphaStep } = require('./alpha');",
  "const { betaStep, gammaStep } = require('./beta-gamma');",
  'module.exports = (esbuild) => esbuild.build({',
  "  globalName: 'Sample', format: 'iife',",
  '  plugins: [alphaStep(), betaStep(), gammaStep()],',
  '});',
].join('\n');
const STEP_NAMES = { alphaStep: 'alpha', betaStep: 'beta', gammaStep: 'gamma' };

test('the drift guard reads the inventory\'s factories in order, with the module each comes from, and refuses an inventory it cannot read', () => {
  const ts = loadVendoredTypeScript();
  assert.deepEqual(readInventory(ts, INVENTORY).factories, [
    { factory: 'alphaStep', module: './alpha' }, { factory: 'betaStep', module: './beta-gamma' }, { factory: 'gammaStep', module: './beta-gamma' },
  ]);
  assert.throws(() => readInventory(ts, INVENTORY.replace('plugins: [alphaStep(), betaStep(), gammaStep()]', 'plugins: steps')), /literal plugins list/);
  assert.throws(() => readInventory(ts, INVENTORY.replace('gammaStep()]', 'deltaStep()]')), /deltaStep is not required from a module/);
  assert.throws(() => readInventory(ts, INVENTORY.replace('gammaStep()]', 'gammaStep, alphaStep()]')), /not a call of a named factory/);
});

test('the drift guard refuses a step added, omitted, reordered, registered twice, or registered but not listed - and passes the build\'s own plugins around the listed steps', () => {
  const inventory = readInventory(loadVendoredTypeScript(), INVENTORY);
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
// The names the SDK's host-globals step binds, which the stand-in reads from the host.
const HOST_NAMES = ['window', 'navigator', 'process', 'console', 'DOMParser', 'XMLSerializer', 'Node'];
const SHIPPED_FREE_READS = {
  DOMParser: 2, Node: 2, URL: 2, XMLSerializer: 2, clearTimeout: 2, console: 2, define: 3, global: 6, java: 1, module: 1,
  navigator: 2, process: 2, self: 6, setTimeout: 2, structuredClone: 2, window: 2,
};
test('the shipped core reads, as a free name, only what the build\'s production scan allowed: the stand-in\'s host names, the listed probes and module', TOOLS, () => {
  needTools();
  const counts = {};
  for (const ref of freeReferences(fs.readFileSync(path.join(VENDOR, 'cds-maker-sdk.v2.core.cjs'), 'utf8'), eslint)) {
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

// A tree with the two compile roots the evidence is rooted at: the page compile adapter (core) and the module that loads TypeScript
// (Node adapters). The adapter's closure holds a TypeScript enum, a module under its own tsconfig, and a dependency.
const EVIDENCE_TREE = {
  'packages/cds-maker-sdk/tsconfig.json': '{ "compilerOptions": { "target": "es2021" } }\n',
  'packages/cds-maker-sdk/src/adapters/GenPageAdapter.ts': 'import { Kind } from "./kind";\nimport { pad } from "pad";\nexport const compile = (s: string) => pad(s) + Kind.Page;\n',
  'packages/cds-maker-sdk/src/adapters/kind.ts': 'export enum Kind { Page = 1, Form = 2 }\nexport class Holder { value = Kind.Form; }\n',
  'packages/cds-maker-sdk/src/entry.ts': 'export { compile } from "./adapters/GenPageAdapter";\nexport const unrelated = 1;\n',
  'packages/cds-maker-sdk/src/node/load.ts': 'import { where } from "./where";\nexport function loadNodeTypeScript() { return where(); }\n',
  'packages/cds-maker-sdk/src/node/where.ts': 'export const where = () => "typescript";\n',
  'packages/cds-maker-sdk/src/node/entry.ts': 'export { loadNodeTypeScript } from "./load";\n',
  'node_modules/pad/index.js': 'exports.pad = (s) => " " + s;\n',
  'node_modules/pad-copy/index.js': 'exports.pad = (s) => " " + s;\n',
};
async function evidenceOf(files, { core = {}, node = {}, typescriptSha256 = 'a'.repeat(64), transform = null } = {}) {
  const root = makeTempDir('vendor-evidence-');
  write(root, { ...EVIDENCE_TREE, ...files });
  const recorder = recordingEsbuild(esbuild);
  const base = { absWorkingDir: root, bundle: true, write: false, logLevel: 'silent', target: 'es2021' };
  await recorder.esbuild.build({ ...base, entryPoints: ['packages/cds-maker-sdk/src/entry.ts'], outfile: path.join(root, 'out', 'core.js'), platform: 'browser', format: 'cjs', minify: true, ...core });
  await recorder.esbuild.build({ ...base, entryPoints: ['packages/cds-maker-sdk/src/node/entry.ts'], outfile: path.join(root, 'out', 'node.js'), platform: 'node', format: 'cjs', ...node });
  const [coreBuild, nodeBuild] = recorder.builds;
  const tools = transform ? { ...esbuild, transformSync: transform } : esbuild;
  return compilerEvidence({ esbuild: tools, core: coreBuild, node: nodeBuild, cwd: root, sdkRoots: [root], typescriptSha256 });
}

test('compiler evidence: two scratch folders of one tree agree, and code outside the compile closure is not evidence', TOOLS, async () => {
  needTools();
  const a = await evidenceOf({});
  const b = await evidenceOf({});
  assert.deepEqual(evidenceDifferences(a, b), []);
  assert.equal(a.core.modules, 3, 'the adapter, its enum module and the dependency');
  assert.equal(a.node.modules, 2);
  const outside = await evidenceOf({ 'packages/cds-maker-sdk/src/entry.ts': 'export { compile } from "./adapters/GenPageAdapter";\nexport const unrelated = 2;\n' });
  assert.deepEqual(evidenceDifferences(a, outside), []);
});

test('compiler evidence: a change to compiled code, a dependency, a resolution edge, an option, the TypeScript transform, the TypeScript compiler or the Node loader breaks equivalence', TOOLS, async () => {
  needTools();
  const a = await evidenceOf({});
  const differs = async (variant, expected) => assert.deepEqual(evidenceDifferences(a, await variant()), expected);
  await differs(() => evidenceOf({ 'packages/cds-maker-sdk/src/adapters/kind.ts': 'export enum Kind { Page = 3, Form = 2 }\nexport class Holder { value = Kind.Form; }\n' }), ['core.code']);
  await differs(() => evidenceOf({ 'node_modules/pad/index.js': 'exports.pad = (s) => "  " + s;\n' }), ['core.code', 'core.dependencies']);
  // The same bytes reached through another package: only where the import resolved differs.
  const redirect = { name: 'pad-elsewhere', setup(b) { b.onResolve({ filter: /^pad$/ }, () => ({ path: path.join(b.initialOptions.absWorkingDir, 'node_modules', 'pad-copy', 'index.js') })); } };
  await differs(() => evidenceOf({}, { core: { plugins: [redirect] } }), ['core.code', 'core.dependencies', 'core.resolution', 'core.options']);
  await differs(() => evidenceOf({}, { core: { target: 'es2019' } }), ['core.options']);
  // A build step that rewrites a module as it loads (as a hosting step does): the evidence is what the build loaded, not the file.
  const rewrite = { name: 'rewrite-kind', setup(b) { b.onLoad({ filter: /kind\.ts$/ }, (args) => ({ contents: fs.readFileSync(args.path, 'utf8').replace('Page = 1', 'Page = 3'), loader: 'ts' })); } };
  await differs(() => evidenceOf({}, { core: { plugins: [rewrite] } }), ['core.code', 'core.options']);
  // The same sources through a TypeScript transform that generates enums differently (a mutated enum generator): only the
  // emitted code shows it.
  const mutated = (text, options) => {
    const out = esbuild.transformSync(text, options);
    return /enum\s+Kind/.test(text) ? { ...out, code: out.code.replace(/(\w+)\[\1\["Page"\] = 1\] = "Page"/, '$1["Page"] = 1') } : out;
  };
  const viaMutated = await evidenceOf({}, { transform: mutated });
  assert.notEqual(esbuild.transformSync(EVIDENCE_TREE['packages/cds-maker-sdk/src/adapters/kind.ts'], { loader: 'ts' }).code, mutated(EVIDENCE_TREE['packages/cds-maker-sdk/src/adapters/kind.ts'], { loader: 'ts' }).code, 'the mutation applies');
  assert.deepEqual(evidenceDifferences(a, viaMutated), ['core.code']);
  // A tsconfig option that changes what the TypeScript transform emits for the closure's modules (a class field defined, not assigned;
  // the build reads the tsconfig too, and the helper it then emits for the field is one more import of the module).
  await differs(() => evidenceOf({ 'packages/cds-maker-sdk/tsconfig.json': '{ "compilerOptions": { "target": "es2021", "useDefineForClassFields": true } }\n' }), ['core.code', 'core.resolution']);
  await differs(() => evidenceOf({}, { typescriptSha256: 'b'.repeat(64) }), ['typescript']);
  await differs(() => evidenceOf({ 'packages/cds-maker-sdk/src/node/where.ts': 'export const where = () => "typescript.js";\n' }), ['node.code']);
});

test('compiler evidence: every option the build was handed is evidence - a define other than NODE_ENV, a banner, a charset - and a folder that only says where the build ran is not', TOOLS, async () => {
  needTools();
  const a = await evidenceOf({});
  const differs = async (variant, expected) => assert.deepEqual(evidenceDifferences(a, await variant()), expected);
  await differs(() => evidenceOf({}, { core: { define: { __PAGE_KIND__: '"form"' } } }), ['core.options']);
  await differs(() => evidenceOf({}, { node: { define: { __PAGE_KIND__: '"form"' } } }), ['node.options']);
  await differs(() => evidenceOf({}, { core: { banner: { js: '/* another */' } } }), ['core.options']);
  await differs(() => evidenceOf({}, { core: { charset: 'utf8' } }), ['core.options']);
  // The output's folder, the working folder and the dependency folder are where a build ran (two scratch folders of one tree);
  // the output file's name is part of what it emits (its map comment).
  await differs(() => evidenceOf({}, { core: { outfile: path.join(makeTempDir('vendor-evidence-out-'), 'core.js') } }), []);
  await differs(() => evidenceOf({}, { core: { outfile: path.join(makeTempDir('vendor-evidence-out-'), 'other.js') } }), ['core.options']);
});

test('compiler evidence: only path-valued options are normalised - a banner or footer that reads like a path is source text, compared as written', TOOLS, async () => {
  needTools();
  // Each text starts with '/' and names a folder under /packages/, so it reads as an absolute path - but it is code the build emits.
  const banner = (value) => ({ banner: { js: `/**/globalThis.x=${JSON.stringify(value)};/* /packages/cds-maker-sdk/src */` } });
  const footer = (value) => ({ footer: { js: `/**/globalThis.y=${JSON.stringify(value)};/* /packages/cds-maker-sdk/src */` } });
  const a = await evidenceOf({}, { core: banner('xA'), node: footer('yA') });
  assert.deepEqual(evidenceDifferences(a, await evidenceOf({}, { core: banner('xA'), node: footer('yA') })), []);
  const b = await evidenceOf({}, { core: banner('xB'), node: footer('yA') });
  assert.deepEqual(evidenceDifferences(a, b), ['core.options']);
  assert.deepEqual(evidenceDifferences(a, await evidenceOf({}, { core: banner('xA'), node: footer('yB') })), ['node.options']);
  const identity = { sdkCoreSha256: 'c'.repeat(64), sdkNodeSha256: 'd'.repeat(64), typescriptVersion: '5.0.0', typescriptSha256: 'a'.repeat(64) };
  const aliases = identityAliasesAfter({ identity, evidence: a, identityAliases: [] }, { ...identity, sdkCoreSha256: 'e'.repeat(64), evidence: b });
  assert.equal(aliases[0].equivalent, false);
});

test('compiler evidence refuses an option it cannot record (a function other than a plugin), rather than leave it out', TOOLS, async () => {
  needTools();
  const root = makeTempDir('vendor-evidence-');
  write(root, EVIDENCE_TREE);
  const recorder = recordingEsbuild(esbuild);
  const base = { absWorkingDir: root, bundle: true, write: false, logLevel: 'silent', target: 'es2021', format: 'cjs' };
  await recorder.esbuild.build({ ...base, entryPoints: ['packages/cds-maker-sdk/src/entry.ts'], outfile: path.join(root, 'core.js'), platform: 'browser' });
  await recorder.esbuild.build({ ...base, entryPoints: ['packages/cds-maker-sdk/src/node/entry.ts'], outfile: path.join(root, 'node.js'), platform: 'node' });
  const [core, node] = recorder.builds;
  const withFunction = { ...core, options: { ...core.options, banner: { js: () => '/* computed */' } } };
  assert.throws(() => compilerEvidence({ esbuild, core: withFunction, node, cwd: root, sdkRoots: [root], typescriptSha256: 'a'.repeat(64) }), /banner\.js/);
});

// A vendored TypeScript folder as the plugin ships it: the brotli-compressed minified compiler and the provenance that records it.
function typescriptVendor(text, recorded = text) {
  const zlib = require('node:zlib');
  const dir = makeTempDir('vendor-ts-');
  fs.mkdirSync(path.join(dir, 'typescript'));
  fs.writeFileSync(path.join(dir, 'typescript', 'typescript.min.js.br'), zlib.brotliCompressSync(Buffer.from(text)));
  const hash = require('node:crypto').createHash('sha256').update(recorded).digest('hex');
  fs.writeFileSync(path.join(dir, 'typescript', 'PROVENANCE.json'), JSON.stringify({ version: '5.8.3', minified: { sha256: hash, bytes: Buffer.byteLength(recorded) } }));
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
  // The plugin's own vendored compiler is the one its provenance records.
  assert.equal(vendoredTypescriptSha256(VENDOR), JSON.parse(fs.readFileSync(path.join(VENDOR, 'typescript', 'PROVENANCE.json'), 'utf8')).minified.sha256);
});

test('a rebuild keeps the replaced build\'s aliases only when it reproduces its whole identity: another TypeScript compiler alone is a new alias', () => {
  const evidence = { core: { code: 'c' }, node: { code: 'n' }, typescript: 't1' };
  const prior = {
    identity: { sdkCoreSha256: 'c'.repeat(64), sdkNodeSha256: 'd'.repeat(64), typescriptVersion: '5.8.3', typescriptSha256: 'e'.repeat(64) },
    evidence, identityAliases: [{ sdkCoreSha256: '1'.repeat(64), equivalent: true }],
  };
  const same = { sdkCoreSha256: 'c'.repeat(64), sdkNodeSha256: 'd'.repeat(64), typescriptSha256: 'e'.repeat(64), evidence };
  assert.deepEqual(identityAliasesAfter(prior, same), prior.identityAliases);
  const otherCompiler = { ...same, typescriptSha256: 'f'.repeat(64), evidence: { ...evidence, typescript: 't2' } };
  assert.deepEqual(identityAliasesAfter(prior, otherCompiler), [
    { ...prior.identity, equivalent: false, evidence },
    { sdkCoreSha256: '1'.repeat(64), equivalent: false },
  ]);
});

test('the provenance records the replaced build\'s identity as an alias, not equivalent, with evidence that differs from this build\'s exactly where the two builds differ', () => {
  const { compilerEvidence: evidence, identityAliases } = provenance();
  assert.equal(identityAliases.length, 1);
  const [alias] = identityAliases;
  for (const key of ['sdkCoreSha256', 'sdkNodeSha256', 'typescriptSha256']) assert.match(alias[key], /^[0-9a-f]{64}$/, key);
  assert.equal(alias.equivalent, false);
  // The two builds differ in their options alone - the steps registered for the core, and the Node file's banner, which carried the
  // replaced build's host bootstrap: the compiled code, its dependencies and its resolution are the same, which is why `equivalent`
  // is decided by every digest and not by the code alone.
  assert.deepEqual(evidenceDifferences(alias.evidence, evidence), ['core.options', 'node.options']);
});

// ---- This build as the next build's prior ---------------------------------------------------------------------------------------

// A build that holds its error constructors' spellings (error-names.js holdErrorNames) ships a core whose offsets no longer match
// the map esbuild wrote for it, so the build after it (build.js --prior <this checkout>) can attribute that core's constructors only
// through the translation the hold returned. A synthetic checkout in the shape prior-build.js reads, whose build-sdk.js holds its
// core's spellings with the real holdErrorNames and returns what this build's build-sdk.js returns (the map, and `coreMapped`).
const PRIOR_SDK = {
  ...EVIDENCE_TREE,
  'packages/cds-maker-sdk/src/errors.ts': [
    'export class SampleError extends Error { constructor(message?: string) { super(message); this.name = new.target.name; } }',
    'export class MissingError extends SampleError { readonly status = 404; }',
    'export class RefusedError extends SampleError { readonly status = 403; }',
    '',
  ].join('\n'),
  'packages/cds-maker-sdk/src/entry.ts': 'export { compile } from "./adapters/GenPageAdapter";\nexport * from "./errors";\n',
};
const priorBuildSdk = () => `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const ts = require(${JSON.stringify(path.join(BUILD_DIR, 'node_modules', 'typescript'))});
const { holdErrorNames } = require(${JSON.stringify(path.join(BUILD_DIR, 'error-names.js'))});
const CORE_FILE = 'core.cjs';
const NODE_FILE = 'node.cjs';
async function buildSdk({ esbuild, sdkRoot, outDir, errorNames }) {
  const common = { bundle: true, write: false, logLevel: 'silent', format: 'cjs', minify: true, metafile: true, sourcemap: 'external' };
  const core = await esbuild.build({ ...common, entryPoints: [path.join(sdkRoot, 'packages/cds-maker-sdk/src/entry.ts')], outfile: path.join(outDir, CORE_FILE), platform: 'browser', target: 'es2021' });
  const node = await esbuild.build({ ...common, entryPoints: [path.join(sdkRoot, 'packages/cds-maker-sdk/src/node/entry.ts')], outfile: path.join(outDir, NODE_FILE), platform: 'node', target: 'node18' });
  const text = (result, name) => result.outputFiles.find((f) => path.basename(f.path) === name).text;
  const coreMap = JSON.parse(text(core, CORE_FILE + '.map'));
  const held = errorNames ? holdErrorNames(ts, text(core, CORE_FILE), coreMap, errorNames, { sdkRoots: [sdkRoot] }) : { code: text(core, CORE_FILE), refusals: [] };
  if (held.refusals.length) throw new Error(held.refusals.join('; '));
  fs.writeFileSync(path.join(outDir, CORE_FILE), held.code);
  fs.writeFileSync(path.join(outDir, NODE_FILE), text(node, NODE_FILE));
  return { coreFile: path.join(outDir, CORE_FILE), nodeFile: path.join(outDir, NODE_FILE), coreMap, coreMapped: held.mapped };
}
module.exports = { CORE_FILE, NODE_FILE, buildSdk };
`;

test('this build, used as the next build\'s prior, gives its error constructors\' held spellings: every one attributed, none refused', TOOLS, async () => {
  needTools();
  const ts = require(path.join(BUILD_DIR, 'node_modules', 'typescript'));
  const { errorConstructors, errorNameDifferences } = require(path.join(BUILD_DIR, 'error-names.js'));
  const { buildPrior } = require(path.join(BUILD_DIR, 'prior-build.js'));
  const sdkRoot = makeTempDir('prior-sdk-');
  write(sdkRoot, PRIOR_SDK);
  const checkout = makeTempDir('prior-checkout-');
  const buildDir = path.join(checkout, 'plugins', 'model-apps', 'scripts', '_vendor-build');
  const vendorDir = path.join(checkout, 'plugins', 'model-apps', 'scripts', 'vendor');
  write(buildDir, { 'build-sdk.js': priorBuildSdk() });
  const stub = require(path.join(buildDir, 'build-sdk.js'));

  // The minifier's spellings, then a recorded spelling for each that differs from it, so the hold renames every constructor.
  const plain = await stub.buildSdk({ esbuild, sdkRoot, outDir: makeTempDir('prior-plain-'), errorNames: null });
  const found = errorConstructors(ts, fs.readFileSync(plain.coreFile, 'utf8'), plain.coreMap, { sdkRoots: [sdkRoot] });
  assert.deepEqual(found.refusals, []);
  assert.equal(found.constructors.length, 3, 'the three error classes');
  const recorded = Object.fromEntries(found.constructors.map((c, i) => {
    const spelling = `Held${i}`;
    assert.notEqual(spelling, c.spelling);
    return [c.digest, { spelling, instanceName: spelling, instanceConstructorName: spelling }];
  }));

  // The checkout's committed build: the held core, and the provenance recording it.
  const shipped = await stub.buildSdk({ esbuild, sdkRoot, outDir: makeTempDir('prior-shipped-'), errorNames: recorded });
  const record = (file) => {
    const text = fs.readFileSync(file, 'utf8');
    return { sha256: require('node:crypto').createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text) };
  };
  const tsVendor = typescriptVendor('var ts = 1;\n');
  fs.mkdirSync(vendorDir, { recursive: true });
  fs.cpSync(path.join(tsVendor.dir, 'typescript'), path.join(vendorDir, 'typescript'), { recursive: true });
  fs.writeFileSync(path.join(vendorDir, 'cds-maker-sdk.provenance.json'), JSON.stringify({
    esbuildVersion: require(path.join(BUILD_DIR, 'node_modules', 'esbuild', 'package.json')).version,
    files: { [stub.CORE_FILE]: record(shipped.coreFile), [stub.NODE_FILE]: record(shipped.nodeFile) },
    errorConstructorNames: recorded,
    identityAliases: [],
  }));

  const prior = await buildPrior({ checkout, esbuild, sdkRoot, outDir: makeTempDir('prior-out-') });
  assert.equal(Object.keys(prior.errorNames).length, 3);
  assert.deepEqual(errorNameDifferences(recorded, prior.errorNames), []);
});
