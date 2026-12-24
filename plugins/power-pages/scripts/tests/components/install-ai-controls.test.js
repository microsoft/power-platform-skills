'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const lib = require('../../lib/install-ai-controls');

// Small catalog shaped like a fetched one (see lib/oob-catalog.js).
const CATALOG = path.join(__dirname, '..', 'fixtures', 'oob-catalog');

// ---------------------------------------------------------------------------
// Fixtures: a fake built monorepo root + a fake scaffolded project.
// ---------------------------------------------------------------------------

function mkdtemp(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `ai-ctrls-${label}-`));
}

function writeFile(p, content) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content);
}

function makeFakeRoot() {
  const root = mkdtemp('root');
  const pcf = path.join(root, 'packages', 'powerpages-pcf-controls', 'lib');
  writeFile(path.join(pcf, 'sophia', 'NLSearchBar.js'), 'export const NLSearchBarWrapped = 1;\n');
  writeFile(path.join(pcf, 'sophia', 'SummaryControl.js'), 'export const SummaryControl = 1;\n');
  writeFile(
    path.join(pcf, 'sophia', 'constants', 'Icon.js'),
    [
      "import React from 'react';",
      'const Icon = () => (React.createElement("svg", { fill: "none" },',
      '  React.createElement("path", { d: "M0 0", fill: "#424242" }),',
      '  React.createElement("defs", null,',
      '    React.createElement("linearGradient", { id: "gradient9" },',
      '      React.createElement("stop", { "stop-color": "#335CCC" }),',
      "      React.createElement('stop', { style: { stopColor: '#8330E9' } }))),",
      '  React.createElement("circle", { fill: "#FFFFFF" })));',
      'export default Icon;',
      '',
    ].join('\n')
  );
  writeFile(path.join(pcf, 'sophia', 'utils', 'Util.js'), 'export const x = 1;\n');
  writeFile(path.join(pcf, 'sophia', 'NLSearchBar.d.ts'), 'export const NLSearchBarWrapped: any;\n'); // must be ignored (only .js copied)
  writeFile(path.join(pcf, 'useTranslation.js'), 'export default 1;\n');

  const cu = path.join(root, 'packages', 'powerpages-component-utils');
  writeFile(path.join(cu, 'lib', 'index.js'), 'module.exports = {};\n');
  writeFile(path.join(cu, 'package.json'), JSON.stringify({ name: '@microsoft/powerpages-component-utils', dependencies: { axios: '1.11.0' } }));

  const i18 = path.join(root, 'packages', 'powerpages-i18next');
  writeFile(path.join(i18, 'lib', 'useInstanceTranslation.js'), 'export default 1;\n');
  writeFile(path.join(i18, 'package.json'), JSON.stringify({ name: '@microsoft/powerpages-i18next', dependencies: { i18next: '23.6.0' } }));

  return root;
}

function makeFakeProject(viteOutDir) {
  const proj = mkdtemp('proj');
  writeFile(
    path.join(proj, 'package.json'),
    JSON.stringify({
      name: 'site',
      dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0', 'lucide-react': '^1.0.0' },
      devDependencies: { '@types/react': '^19.0.0', vite: '^6.0.0' },
    })
  );
  const build = viteOutDir ? `\n  build: { outDir: '${viteOutDir}' },` : '';
  writeFile(
    path.join(proj, 'vite.config.ts'),
    `import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\nexport default defineConfig({\n  plugins: [react()],\n  resolve: { alias: { '@': '/src' } },${build}\n});\n`
  );
  return proj;
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

test('resolveNativeControlsRoot throws when neither opt nor env is set', () => {
  const saved = process.env.POWERPAGES_NATIVE_CONTROLS_ROOT;
  delete process.env.POWERPAGES_NATIVE_CONTROLS_ROOT;
  try {
    assert.throws(() => lib.resolveNativeControlsRoot({}), /POWERPAGES_NATIVE_CONTROLS_ROOT/);
  } finally {
    if (saved !== undefined) process.env.POWERPAGES_NATIVE_CONTROLS_ROOT = saved;
  }
});

test('resolveNativeControlsRoot prefers the explicit option', () => {
  const got = lib.resolveNativeControlsRoot({ nativeControlsRoot: 'C:/x/y' });
  assert.equal(got, path.resolve('C:/x/y'));
});

test('validateNativeControlsRoot passes for a complete root and throws on missing dirs', () => {
  const root = makeFakeRoot();
  assert.equal(lib.validateNativeControlsRoot(root), true);
  assert.throws(() => lib.validateNativeControlsRoot(mkdtemp('empty')), /missing built outputs/);
});

test('validateNativeControlsRoot rejects runtime workspace:* deps in a file: package', () => {
  const root = makeFakeRoot();
  const cuPkg = path.join(root, 'packages', 'powerpages-component-utils', 'package.json');
  writeFile(cuPkg, JSON.stringify({ name: '@microsoft/powerpages-component-utils', dependencies: { '@microsoft/powerpages-scripts': 'workspace:*' } }));
  assert.throws(() => lib.validateNativeControlsRoot(root), /workspace:\*/);
});

test('toFileSpec emits a forward-slash file: specifier', () => {
  const spec = lib.toFileSpec('C:\\a\\b', path.join('packages', 'powerpages-i18next'));
  assert.ok(spec.startsWith('file:'));
  assert.ok(!spec.includes('\\'), 'no backslashes');
  assert.match(spec, /packages\/powerpages-i18next$/);
});

test('mergePackageJson pins React 18 everywhere, adds file: + leaf deps + overrides, and is pure', () => {
  const input = { dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0', 'lucide-react': '^1.0.0' }, devDependencies: { '@types/react': '^19.0.0' } };
  const frozenInput = JSON.stringify(input);
  const out = lib.mergePackageJson(input, 'C:/mono');

  assert.equal(out.dependencies.react, '18.3.1');
  assert.equal(out.dependencies['react-dom'], '18.3.1');
  assert.equal(out.dependencies['lucide-react'], '^1.0.0', 'preserves existing deps');
  assert.equal(out.dependencies['@fluentui/react-icons'], '2.0.330');
  assert.equal(out.dependencies['react-i18next'], '13.3.1');
  assert.match(out.dependencies['@microsoft/powerpages-component-utils'], /^file:C:\/mono\/packages\/powerpages-component-utils$/);
  assert.match(out.dependencies['@microsoft/powerpages-i18next'], /^file:/);
  assert.equal(out.devDependencies['@types/react'], '18.3.12');
  assert.equal(out.devDependencies['@types/react-dom'], '18.3.1');
  assert.equal(out.overrides.react, '18.3.1');
  assert.equal(out.overrides['react-dom'], '18.3.1');
  assert.equal(JSON.stringify(input), frozenInput, 'input not mutated');
});

test('discoverOutDir extracts outDir or defaults to dist', () => {
  assert.equal(lib.discoverOutDir("build: { outDir: 'out' }"), 'out');
  assert.equal(lib.discoverOutDir('no outdir here'), 'dist');
  assert.equal(lib.discoverOutDir(undefined), 'dist');
});

test('buildViteConfig contains the full verified recipe and the preserved outDir', () => {
  const cfg = lib.buildViteConfig('build');
  assert.match(cfg, /@vitejs\/plugin-react/);
  assert.match(cfg, /preserveSymlinks:\s*true/);
  assert.match(cfg, /dedupe:\s*\['react',\s*'react-dom'\]/);
  assert.match(cfg, /LOCALES_PATH:\s*JSON\.stringify\(''\)/);
  assert.match(cfg, /'@maker-studio\/power-card-renderer':/);
  assert.match(cfg, /node_modules\/react'\)/);
  assert.match(cfg, /outDir:\s*"build"/);
  assert.match(cfg, /commonjsOptions/);
});

// ---------------------------------------------------------------------------
// Filesystem operations + end-to-end (skipNpmInstall)
// ---------------------------------------------------------------------------

test('placeVendorAndAssets copies the .js tree + useTranslation + stub + .d.ts shims', () => {
  const root = makeFakeRoot();
  const proj = mkdtemp('proj');
  const written = lib.placeVendorAndAssets({ projectRoot: proj, nativeControlsRoot: root, catalogRoot: CATALOG });

  const must = [
    'src/vendor/sophia/NLSearchBar.js',
    'src/vendor/sophia/SummaryControl.js',
    'src/vendor/sophia/constants/Icon.js',
    'src/vendor/sophia/utils/Util.js',
    'src/vendor/useTranslation.js',
    'src/stubs/power-card-renderer.ts',
    'src/vendor/ai-theme.ts',
    'src/vendor/sophia/NLSearchBar.d.ts',
    'src/vendor/sophia/SummaryControl.d.ts',
    'src/components/oob/NLSearchBar.tsx',
    'src/components/oob/SummaryControl.tsx',
  ].map((p) => p.split('/').join(path.sep));
  for (const rel of must) {
    assert.ok(fs.existsSync(path.join(proj, rel)), `expected ${rel}`);
  }
  // Only .js are vendored from the monorepo — the source .d.ts must NOT be copied verbatim
  // (we ship our own shim instead). Verify the shim came from the catalog, not the fake root.
  assert.match(fs.readFileSync(path.join(proj, 'src/vendor/sophia/NLSearchBar.d.ts'.split('/').join(path.sep)), 'utf8'), /Type shim/);
  assert.ok(written.length >= 6);
});

test('placeVendorAndAssets is idempotent (second run writes nothing new)', () => {
  const root = makeFakeRoot();
  const proj = mkdtemp('proj');
  lib.placeVendorAndAssets({ projectRoot: proj, nativeControlsRoot: root, catalogRoot: CATALOG });
  const second = lib.placeVendorAndAssets({ projectRoot: proj, nativeControlsRoot: root, catalogRoot: CATALOG });
  assert.equal(second.length, 0, 'second run is a no-op');
});

test('placeVendorAndAssets recolors icon constants and preserves non-themable colors + other files', () => {
  const root = makeFakeRoot();
  const proj = mkdtemp('proj');
  lib.placeVendorAndAssets({ projectRoot: proj, nativeControlsRoot: root, catalogRoot: CATALOG });
  const icon = fs.readFileSync(
    path.join(proj, 'src/vendor/sophia/constants/Icon.js'.split('/').join(path.sep)),
    'utf8'
  );
  // all three color encodings rewritten to var(--ai-icon-*, <orig-hex>)
  assert.match(icon, /fill:\s*"var\(--ai-icon-glyph, #424242\)"/);
  assert.match(icon, /"stop-color":\s*"var\(--ai-icon-grad-from, #335CCC\)"/);
  assert.match(icon, /stopColor:\s*'var\(--ai-icon-grad-to, #8330E9\)'/);
  // non-themable colors untouched
  assert.match(icon, /fill:\s*"none"/);
  assert.match(icon, /fill:\s*"#FFFFFF"/);
  assert.doesNotMatch(icon, /var\(--ai-icon[^)]*#FFFFFF/);
  // a non-constants vendored .js is an untouched byte copy
  const util = fs.readFileSync(
    path.join(proj, 'src/vendor/sophia/utils/Util.js'.split('/').join(path.sep)),
    'utf8'
  );
  assert.equal(util, 'export const x = 1;\n');
});

test('isIconConstantsFile matches only constants/*.js', () => {
  assert.equal(lib.isIconConstantsFile(path.join('constants', 'Icon.js')), true);
  assert.equal(lib.isIconConstantsFile(path.join('sub', 'constants', 'Icon.js')), true);
  assert.equal(lib.isIconConstantsFile(path.join('utils', 'Util.js')), false);
  assert.equal(lib.isIconConstantsFile('NLSearchBar.js'), false);
});

test('findRemainingIconHardcodes returns [] when every themable color is rewritten', () => {
  const root = makeFakeRoot();
  const sophiaSrc = path.join(root, 'packages', 'powerpages-pcf-controls', 'lib', 'sophia');
  assert.deepEqual(lib.findRemainingIconHardcodes(sophiaSrc), []);
});

test('writeProjectConfig merges package.json and replaces vite.config preserving outDir', () => {
  const root = makeFakeRoot();
  const proj = makeFakeProject('out');
  const res = lib.writeProjectConfig({ projectRoot: proj, nativeControlsRoot: root });
  assert.equal(res.outDir, 'out');

  const pkg = JSON.parse(fs.readFileSync(path.join(proj, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies.react, '18.3.1');
  assert.equal(pkg.overrides.react, '18.3.1');
  assert.match(pkg.dependencies['@microsoft/powerpages-i18next'], /^file:/);

  const vite = fs.readFileSync(path.join(proj, 'vite.config.ts'), 'utf8');
  assert.match(vite, /preserveSymlinks:\s*true/);
  assert.match(vite, /outDir:\s*"out"/);
});

test('installAiControls end-to-end (skipNpmInstall) is idempotent', () => {
  const root = makeFakeRoot();
  const proj = makeFakeProject();
  const first = lib.installAiControls({ projectRoot: proj, nativeControlsRoot: root, catalogRoot: CATALOG, skipNpmInstall: true });
  assert.ok(first.vendoredCount >= 6);
  assert.equal(first.npmInstall.skipped, true);
  assert.equal(first.config.outDir, 'dist');

  const second = lib.installAiControls({ projectRoot: proj, nativeControlsRoot: root, catalogRoot: CATALOG, skipNpmInstall: true });
  assert.equal(second.vendoredCount, 0, 'vendor copy is a no-op on re-run');

  // package.json stays pinned to React 18 after a second merge
  const pkg = JSON.parse(fs.readFileSync(path.join(proj, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies.react, '18.3.1');
});

test('installAiControls throws a clear error when the root is incomplete', () => {
  const proj = makeFakeProject();
  assert.throws(
    () => lib.installAiControls({ projectRoot: proj, nativeControlsRoot: mkdtemp('empty'), catalogRoot: CATALOG, skipNpmInstall: true }),
    /missing built outputs/
  );
});

test('placeVendorAndAssets copies only the picked AI wrapper composites', () => {
  const root = makeFakeRoot();
  const proj = mkdtemp('proj');
  lib.placeVendorAndAssets({ projectRoot: proj, nativeControlsRoot: root, catalogRoot: CATALOG, composites: ['NLSearchBar'] });
  assert.ok(fs.existsSync(path.join(proj, 'src', 'components', 'oob', 'NLSearchBar.tsx')));
  assert.equal(fs.existsSync(path.join(proj, 'src', 'components', 'oob', 'SummaryControl.tsx')), false);
});

test('installAiControls rejects composites that are not AI controls', () => {
  const root = makeFakeRoot();
  const proj = makeFakeProject();
  assert.throws(
    () => lib.installAiControls({ projectRoot: proj, nativeControlsRoot: root, catalogRoot: CATALOG, composites: ['Form'], skipNpmInstall: true }),
    /Not an AI composite: Form/
  );
});

test('placeVendorAndAssets fails clearly without an OOB catalog', () => {
  const root = makeFakeRoot();
  const proj = mkdtemp('proj');
  assert.throws(
    () => lib.placeVendorAndAssets({ projectRoot: proj, nativeControlsRoot: root, env: {} }),
    /--catalog <OOB_CATALOG_ROOT>/
  );
});
