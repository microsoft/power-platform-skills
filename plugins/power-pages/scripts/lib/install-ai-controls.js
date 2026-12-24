'use strict';

/**
 * Power Pages OOB — AI Fluent controls installer (pick-gated).
 *
 * Makes a scaffolded React + Vite site able to build & render the two prebuilt
 * search + summary controls that the create-site catalog exposes as the OOB
 * composites `NLSearchBar` and `SummaryControl`. PoC scope, no AI backend.
 *
 * It is PICK-GATED: only run when one of those composites is actually picked
 * (so normal scaffolds are never touched). It:
 *   1. Validates the native-controls monorepo root (env POWERPAGES_NATIVE_CONTROLS_ROOT).
 *   2. Vendors the compiled `lib/sophia/**` + `lib/useTranslation.js` into
 *      `<site>/src/vendor/sophia/`, plus the @maker-studio no-op stub and the
 *      two .d.ts shims (from the fetched OOB catalog's _ai_controls/), and the
 *      picked wrapper composites into `src/components/oob/`. Icons
 *      under `sophia/constants/` have their hardcoded colors rewritten to
 *      `var(--ai-icon-*, <orig-hex>)` (see recolor-ai-icons.js) so they re-skin
 *      with the site theme; all other vendored files are byte-identical copies.
 *   3. Merges package.json: file: deps for component-utils + i18next, the public
 *      Fluent/i18next/markdown leaf deps, PINS React 18.3.1 (the controls use
 *      ReactDOM.render via ReactAdapterProvider — removed in React 19), and adds
 *      npm `overrides` to force a single React 18.
 *   4. REPLACES vite.config.ts with a deterministic known-good config (preserving
 *      the discovered build.outDir) — preserveSymlinks, react alias/dedupe,
 *      LOCALES_PATH define, @maker-studio alias, commonjsOptions.
 *   5. Runs `npm install` (CLI only; skippable in tests).
 *
 * All steps are idempotent. Pure helpers are exported for unit testing.
 *
 * Consumed by:
 *   - scripts/components/install-ai-controls.js (CLI)
 *   - skills/create-site/SKILL.md Phase 5.2 (conditional step)
 *   - scripts/tests/components/install-ai-controls.test.js
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { recolorIconSource, findRemainingHardcoded } = require('./recolor-ai-icons');
const { describeCatalog, resolveCatalogRoot } = require('./oob-catalog');

/** OOB composite names this installer backs. */
const AI_COMPOSITES = Object.freeze(['NLSearchBar', 'SummaryControl']);

/** Public npm prod deps the two controls actually import (verified). React pinned 18. */
const PROD_DEPS = Object.freeze({
  react: '18.3.1',
  'react-dom': '18.3.1',
  '@fluentui/react': '8.112.4',
  '@fluentui/react-components': '9.37.0',
  '@fluentui/react-icons': '2.0.330',
  'react-markdown': '8.0.7',
  'remark-gfm': '3.0.1',
  i18next: '23.6.0',
  'i18next-browser-languagedetector': '7.1.0',
  'i18next-http-backend': '2.3.1',
  'react-cookie': '7.2.2',
  'react-i18next': '13.3.1',
  axios: '1.11.0',
  uuid: '9.0.1',
  scheduler: '0.20.0',
});

const DEV_DEPS = Object.freeze({
  '@types/react': '18.3.12',
  '@types/react-dom': '18.3.1',
  '@types/uuid': '9.0.8',
});

const OVERRIDES = Object.freeze({ react: '18.3.1', 'react-dom': '18.3.1' });

/** Unpublished workspace packages — installed via file: from the monorepo. */
const FILE_PACKAGES = Object.freeze({
  '@microsoft/powerpages-component-utils': path.join('packages', 'powerpages-component-utils'),
  '@microsoft/powerpages-i18next': path.join('packages', 'powerpages-i18next'),
});

const SOPHIA_LIB_REL = path.join('packages', 'powerpages-pcf-controls', 'lib');

/** Resolve the native-controls monorepo root from an explicit option or the env var. */
function resolveNativeControlsRoot(opts = {}) {
  const root = opts.nativeControlsRoot || process.env.POWERPAGES_NATIVE_CONTROLS_ROOT;
  if (!root) {
    throw new Error(
      'POWERPAGES_NATIVE_CONTROLS_ROOT is not set. Point it at the built ' +
        'powerpages-native-controls monorepo (the dir containing packages/*/lib).'
    );
  }
  return path.resolve(root);
}

/**
 * Validate the monorepo root has the built outputs we need, and that the two
 * file: packages do not declare runtime `workspace:*` deps (npm cannot resolve
 * those outside the workspace).
 */
function validateNativeControlsRoot(root) {
  const need = [
    path.join(root, SOPHIA_LIB_REL, 'sophia'),
    path.join(root, SOPHIA_LIB_REL, 'useTranslation.js'),
    path.join(root, FILE_PACKAGES['@microsoft/powerpages-component-utils'], 'lib'),
    path.join(root, FILE_PACKAGES['@microsoft/powerpages-i18next'], 'lib'),
  ];
  const missing = need.filter((p) => !fs.existsSync(p));
  if (missing.length) {
    throw new Error(
      `native-controls root '${root}' is missing built outputs:\n  - ${missing.join('\n  - ')}\n` +
        'Build the monorepo (e.g. `rush build`) so packages/*/lib exist.'
    );
  }
  for (const rel of Object.values(FILE_PACKAGES)) {
    const pkgPath = path.join(root, rel, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    const badProd = Object.entries(pkg.dependencies || {}).filter(([, v]) =>
      String(v).startsWith('workspace:')
    );
    if (badProd.length) {
      throw new Error(
        `${pkg.name} declares runtime workspace:* deps that npm cannot resolve via file:: ` +
          badProd.map(([k]) => k).join(', ')
      );
    }
  }
  return true;
}

/** `file:` specifier (forward slashes) for a monorepo package. */
function toFileSpec(root, rel) {
  return 'file:' + path.join(root, rel).replace(/\\/g, '/');
}

/**
 * Merge the AI-control deps into a parsed package.json object. Pure — returns a
 * new object. Pins React 18 across dependencies + overrides; keeps everything else.
 */
function mergePackageJson(pkg, root) {
  const next = JSON.parse(JSON.stringify(pkg || {}));
  next.dependencies = next.dependencies || {};
  next.devDependencies = next.devDependencies || {};
  next.overrides = next.overrides || {};

  for (const [name, version] of Object.entries(PROD_DEPS)) next.dependencies[name] = version;
  for (const [name, rel] of Object.entries(FILE_PACKAGES)) next.dependencies[name] = toFileSpec(root, rel);
  for (const [name, version] of Object.entries(DEV_DEPS)) next.devDependencies[name] = version;
  for (const [name, version] of Object.entries(OVERRIDES)) next.overrides[name] = version;

  return next;
}

/** Extract `build.outDir` from a vite.config source, defaulting to 'dist'. */
function discoverOutDir(viteSource) {
  if (typeof viteSource !== 'string') return 'dist';
  const m = /outDir\s*:\s*['"]([^'"]+)['"]/.exec(viteSource);
  return m ? m[1] : 'dist';
}

/** Build the deterministic, known-good vite.config.ts content. Pure. */
function buildViteConfig(outDir) {
  const od = JSON.stringify(outDir || 'dist');
  return `import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Generated by install-ai-controls.js — lets the vendored Microsoft Fluent (Sophia)
// controls under src/vendor/sophia build and render. Do not hand-edit; re-run the
// installer to regenerate.
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      // Force a single React 18 (the controls use ReactDOM.render, removed in React 19).
      react: path.resolve(__dirname, 'node_modules/react'),
      'react-dom': path.resolve(__dirname, 'node_modules/react-dom'),
      // Private Adaptive Cards renderer → local no-op stub (no AI backend in the PoC).
      '@maker-studio/power-card-renderer': path.resolve(__dirname, './src/stubs/power-card-renderer.ts'),
    },
    dedupe: ['react', 'react-dom'],
    // The file: powerpages-* deps are symlinked to the monorepo; resolve their
    // bare imports from THIS project's node_modules.
    preserveSymlinks: true,
  },
  define: {
    // The compiled useTranslation module references this free global.
    LOCALES_PATH: JSON.stringify(''),
  },
  build: {
    outDir: ${od},
    commonjsOptions: {
      include: [/node_modules/, /powerpages-i18next/, /powerpages-component-utils/],
      transformMixedEsModules: true,
    },
  },
});
`;
}

function copyFileEnsuringDir(srcAbs, destAbs, transform) {
  fs.mkdirSync(path.dirname(destAbs), { recursive: true });
  const content = transform
    ? Buffer.from(transform(fs.readFileSync(srcAbs, 'utf8')), 'utf8')
    : fs.readFileSync(srcAbs);
  if (fs.existsSync(destAbs) && fs.readFileSync(destAbs).equals(content)) return 'skipped';
  fs.writeFileSync(destAbs, content);
  return 'written';
}

/**
 * Recursively copy every *.js under srcDir into destDir, preserving structure.
 * `transformFor(rel)` may return a `(src:string)=>string` to rewrite a file's
 * text before writing; idempotency is compared against the TRANSFORMED bytes.
 */
function copyJsTree(srcDir, destDir, transformFor) {
  const written = [];
  const stack = [srcDir];
  while (stack.length) {
    const cur = stack.pop();
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const abs = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        stack.push(abs);
      } else if (entry.isFile() && entry.name.endsWith('.js')) {
        const rel = path.relative(srcDir, abs);
        const transform = transformFor ? transformFor(rel) : undefined;
        if (copyFileEnsuringDir(abs, path.join(destDir, rel), transform) === 'written') written.push(rel);
      }
    }
  }
  return written;
}

/** True for a compiled icon file under `sophia/constants/`. */
function isIconConstantsFile(rel) {
  return /(^|[\\/])constants[\\/][^\\/]+\.js$/i.test(rel);
}

/**
 * Scan the monorepo's `sophia/constants/*.js`, apply the recolor, and report any
 * themable color that survived OUTSIDE a `var()` fallback (i.e. a rule missed,
 * e.g. after a monorepo recompile changed formatting). Used for a NON-FATAL warning.
 */
function findRemainingIconHardcodes(sophiaSrcDir) {
  const constantsDir = path.join(sophiaSrcDir, 'constants');
  if (!fs.existsSync(constantsDir)) return [];
  const findings = [];
  for (const name of fs.readdirSync(constantsDir)) {
    if (!name.endsWith('.js')) continue;
    const transformed = recolorIconSource(fs.readFileSync(path.join(constantsDir, name), 'utf8'));
    for (const r of findRemainingHardcoded(transformed)) {
      findings.push({ file: path.join('constants', name), ...r });
    }
  }
  return findings;
}

/**
 * Where the stub + .d.ts shims (`assetsRoot`) and the wrapper composites
 * (`compositesRoot`) live: explicit options win, else the fetched OOB catalog
 * (`catalogRoot` option or POWERPAGES_OOB_CATALOG).
 */
function resolveAiAssets(opts = {}) {
  if (opts.assetsRoot) return { assetsRoot: opts.assetsRoot, compositesRoot: opts.compositesRoot || null };
  const catalog = describeCatalog(resolveCatalogRoot(opts.catalogRoot, opts.env));
  if (!catalog.aiControls) throw new Error(`The OOB catalog at ${catalog.root} has no AI-control assets`);
  return { assetsRoot: catalog.aiControls, compositesRoot: catalog.composites };
}

/** Validate the requested wrapper names; defaults to both AI composites. */
function normalizeComposites(composites) {
  const list = composites && composites.length ? [...new Set(composites)] : [...AI_COMPOSITES];
  const unknown = list.filter((name) => !AI_COMPOSITES.includes(name));
  if (unknown.length) {
    throw new Error(`Not an AI composite: ${unknown.join(', ')} (expected ${AI_COMPOSITES.join(' or ')})`);
  }
  return list;
}

/**
 * Vendor the compiled controls + assets into the site. Pure-ish (filesystem I/O
 * only). Returns the list of written destination paths (relative to projectRoot).
 */
function placeVendorAndAssets({ projectRoot, nativeControlsRoot, assetsRoot, compositesRoot, composites, catalogRoot, env }) {
  const resolved = resolveAiAssets({ assetsRoot, compositesRoot, catalogRoot, env });
  const assets = resolved.assetsRoot;
  const sophiaSrc = path.join(nativeControlsRoot, SOPHIA_LIB_REL, 'sophia');
  const vendorDest = path.join(projectRoot, 'src', 'vendor', 'sophia');

  const written = [];
  // Recolor only the icon files under constants/; everything else is a byte copy.
  const transformFor = (rel) => (isIconConstantsFile(rel) ? recolorIconSource : undefined);
  for (const rel of copyJsTree(sophiaSrc, vendorDest, transformFor)) {
    written.push(path.join('src', 'vendor', 'sophia', rel));
  }

  // Non-fatal guard: if a monorepo recompile changed the icon formatting so a
  // recolor rule silently missed, warn (don't fail) — the icon still renders with
  // its original color; the fix is to update recolor-ai-icons.js's rules.
  const unthemed = findRemainingIconHardcodes(sophiaSrc);
  if (unthemed.length) {
    const detail = unthemed.map((r) => `${r.file} (${r.remaining}×${r.hex})`).join(', ');
    // eslint-disable-next-line no-console
    console.warn(
      `[install-ai-controls] WARNING: ${unthemed.length} icon color(s) could not be themed ` +
        `(monorepo formatting may have changed): ${detail}. Update scripts/lib/recolor-ai-icons.js.`
    );
  }

  // useTranslation.js sits one level up from sophia/ in the monorepo (lib/useTranslation.js)
  // and is imported as `../useTranslation`, so it must land at src/vendor/useTranslation.js
  // (a sibling of the sophia/ folder), not inside it.
  if (
    copyFileEnsuringDir(
      path.join(nativeControlsRoot, SOPHIA_LIB_REL, 'useTranslation.js'),
      path.join(projectRoot, 'src', 'vendor', 'useTranslation.js')
    ) === 'written'
  ) {
    written.push(path.join('src', 'vendor', 'useTranslation.js'));
  }

  // @maker-studio stub
  if (
    copyFileEnsuringDir(
      path.join(assets, 'power-card-renderer-stub.ts'),
      path.join(projectRoot, 'src', 'stubs', 'power-card-renderer.ts')
    ) === 'written'
  ) {
    written.push(path.join('src', 'stubs', 'power-card-renderer.ts'));
  }

  // Shared theming helper (imported by both wrappers as @/vendor/ai-theme).
  if (
    copyFileEnsuringDir(
      path.join(assets, 'ai-theme.ts'),
      path.join(projectRoot, 'src', 'vendor', 'ai-theme.ts')
    ) === 'written'
  ) {
    written.push(path.join('src', 'vendor', 'ai-theme.ts'));
  }

  // .d.ts shims next to the vendored entry modules
  for (const name of AI_COMPOSITES) {
    if (
      copyFileEnsuringDir(
        path.join(assets, 'vendor-types', `${name}.d.ts`),
        path.join(vendorDest, `${name}.d.ts`)
      ) === 'written'
    ) {
      written.push(path.join('src', 'vendor', 'sophia', `${name}.d.ts`));
    }
  }

  // The picked wrapper composites (not registry items, so `powerpages-oob add` skips them).
  if (resolved.compositesRoot) {
    for (const name of normalizeComposites(composites)) {
      if (
        copyFileEnsuringDir(
          path.join(resolved.compositesRoot, `${name}.tsx`),
          path.join(projectRoot, 'src', 'components', 'oob', `${name}.tsx`)
        ) === 'written'
      ) {
        written.push(path.join('src', 'components', 'oob', `${name}.tsx`));
      }
    }
  }

  return written;
}

/** Write the merged package.json + deterministic vite.config.ts. Returns edits made. */
function writeProjectConfig({ projectRoot, nativeControlsRoot }) {
  const pkgPath = path.join(projectRoot, 'package.json');
  if (!fs.existsSync(pkgPath)) throw new Error(`package.json not found at ${pkgPath}`);
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const merged = mergePackageJson(pkg, nativeControlsRoot);
  fs.writeFileSync(pkgPath, JSON.stringify(merged, null, 2) + '\n');

  let outDir = 'dist';
  const viteCandidates = ['vite.config.ts', 'vite.config.js'];
  let viteFile = viteCandidates.find((f) => fs.existsSync(path.join(projectRoot, f))) || 'vite.config.ts';
  if (fs.existsSync(path.join(projectRoot, viteFile))) {
    outDir = discoverOutDir(fs.readFileSync(path.join(projectRoot, viteFile), 'utf8'));
  }
  fs.writeFileSync(path.join(projectRoot, viteFile), buildViteConfig(outDir));

  return { packageJson: 'merged', viteConfig: viteFile, outDir };
}

function runNpmInstall({ projectRoot, runner }) {
  const exec = runner || spawnSync;
  const result = exec('npm', ['install'], {
    cwd: projectRoot,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    throw new Error(`npm install failed (status ${result.status}): ${(result.stderr || '').trim()}`);
  }
  return result;
}

/**
 * Top-level entry. Idempotent.
 * @param {object} opts
 * @param {string} opts.projectRoot - scaffolded site root.
 * @param {string} [opts.nativeControlsRoot] - monorepo root (else env).
 * @param {string} [opts.catalogRoot] - fetched OOB catalog root (else POWERPAGES_OOB_CATALOG).
 * @param {string[]} [opts.composites] - picked AI composites whose wrappers to copy (default: both).
 * @param {string} [opts.assetsRoot] - _ai_controls dir override (skips the catalog; tests).
 * @param {string} [opts.compositesRoot] - wrapper .tsx dir override (used with assetsRoot).
 * @param {boolean} [opts.skipNpmInstall]
 * @param {function} [opts.runner] - spawnSync replacement (tests).
 */
function installAiControls(opts = {}) {
  const { projectRoot } = opts;
  if (!projectRoot || !fs.existsSync(projectRoot)) {
    throw new Error(`projectRoot not found: ${projectRoot}`);
  }
  normalizeComposites(opts.composites);
  const nativeControlsRoot = resolveNativeControlsRoot(opts);
  validateNativeControlsRoot(nativeControlsRoot);

  const vendored = placeVendorAndAssets({
    projectRoot,
    nativeControlsRoot,
    assetsRoot: opts.assetsRoot,
    compositesRoot: opts.compositesRoot,
    composites: opts.composites,
    catalogRoot: opts.catalogRoot,
    env: opts.env,
  });
  const config = writeProjectConfig({ projectRoot, nativeControlsRoot });

  const npm = opts.skipNpmInstall ? { skipped: true } : runNpmInstall({ projectRoot, runner: opts.runner });

  return {
    nativeControlsRoot,
    vendoredCount: vendored.length,
    vendored,
    config,
    npmInstall: opts.skipNpmInstall ? { skipped: true } : { status: npm.status === undefined ? 0 : npm.status },
  };
}

module.exports = {
  AI_COMPOSITES,
  PROD_DEPS,
  DEV_DEPS,
  OVERRIDES,
  FILE_PACKAGES,
  resolveNativeControlsRoot,
  validateNativeControlsRoot,
  toFileSpec,
  mergePackageJson,
  discoverOutDir,
  buildViteConfig,
  copyJsTree,
  isIconConstantsFile,
  findRemainingIconHardcodes,
  placeVendorAndAssets,
  writeProjectConfig,
  runNpmInstall,
  installAiControls,
  resolveAiAssets,
  normalizeComposites,
};
