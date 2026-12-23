'use strict';

/**
 * Power Pages OOB — scaffold-prereqs installer.
 *
 * Makes a freshly-scaffolded React + Vite project compatible with the
 * Power Pages OOB component catalog by:
 *
 *   1. Computing the union of:
 *        - BASE_DEPS (the always-needed shadcn + form/validation runtime), and
 *        - every npm package imported by any *.tsx in the catalog
 *          (shadcn_components/*.tsx + oob_components/*.tsx), or by an
 *          on-demand runtime hook.
 *      Then shelling out to `npm install`.
 *
 *   2. Copying the always-needed files from `components/react/_runtime/`
 *      into the project at canonical locations:
 *        - tailwind.config.js, postcss.config.js, components.json at root
 *        - lib/utils.ts            → src/lib/utils.ts
 *        - globals.css             → src/styles/globals.css
 *      Hooks are installed on demand with their OOB dependency closure.
 *
 *   3. Patching tsconfig.json (and tsconfig.app.json if present) with the
 *      `@/*` → `src/*` path alias.
 *
 *   4. Patching vite.config.ts with the matching `resolve.alias['@']` entry.
 *
 *   5. Injecting `import "./styles/globals.css";` at the top of src/main.tsx.
 *
 * Every patch is idempotent — re-running the installer against an already-
 * patched project is a no-op.
 *
 * Consumed by:
 *   - scripts/components/install-scaffold-deps.js (CLI)
 *   - skills/create-site/SKILL.md Phase 2.1.b
 *   - scripts/tests/components/install-scaffold-deps.test.js
 */

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

/**
 * Base runtime dependencies. Mirrors the always-needed set from
 * the standalone reference PoC's `static_files/code/package.json` (no longer in this repo).
 *
 * `prod` are runtime deps; `dev` are build-time / tooling deps. The catalog
 * scanner below adds any additional npm packages that the catalog .tsx files
 * actually import (e.g. specific @radix-ui/* packages, lucide-react, recharts,
 * framer-motion, sonner, etc.), so this list intentionally stays minimal.
 */
const BASE_DEPS = Object.freeze({
  prod: [
    'class-variance-authority',
    'clsx',
    'tailwind-merge',
    'lucide-react',
    'react-hook-form',
    '@hookform/resolvers',
    'zod',
    'date-fns',
  ],
  dev: [
    // Pin tailwindcss to v3.x: the _runtime/ files copied into every
    // scaffolded site (globals.css `@tailwind base/components/utilities`
    // directives, tailwind.config.js `content`/`safelist`/`plugins` shape,
    // postcss.config.js using `tailwindcss` directly as a PostCSS plugin)
    // are all v3 syntax. Tailwind v4 moved the PostCSS plugin to a separate
    // `@tailwindcss/postcss` package and dropped the classic config file,
    // so an unpinned install would break `npm run dev` immediately.
    'tailwindcss@^3.4',
    'postcss',
    'autoprefixer',
    'tailwindcss-animate',
    '@tailwindcss/typography',
  ],
});

/**
 * Major-version pins for packages whose latest major breaks the catalog
 * (verified against React 19 + strict `tsc -b`). Unpinned installs pull
 * recharts 3, react-day-picker 10, react-resizable-panels 4 and
 * @tanstack/react-table 9, whose APIs the catalog .tsx files don't use; some
 * registries also surface pre-releases (react-hook-form 8 beta,
 * @radix-ui/react-select 3 rc) as `latest`. Applied by `collectNpmDeps`.
 */
const VERSION_PINS = Object.freeze({
  '@radix-ui/react-select': '^2',
  '@tanstack/react-table': '^8',
  'react-day-picker': '^9',
  'react-hook-form': '^7',
  'react-resizable-panels': '^2',
  recharts: '^2',
});

/** Append the VERSION_PINS range to a bare package name, if one is defined. */
function withVersionPin(pkg) {
  return VERSION_PINS[pkg] ? `${pkg}@${VERSION_PINS[pkg]}` : pkg;
}

/** Files copied from _runtime/ into the project, with their target paths. */
const RUNTIME_FILE_MAP = Object.freeze([
  { src: 'tailwind.config.js', dest: 'tailwind.config.js' },
  { src: 'postcss.config.js', dest: 'postcss.config.js' },
  { src: 'components.json', dest: 'components.json' },
  { src: path.join('lib', 'utils.ts'), dest: path.join('src', 'lib', 'utils.ts') },
  { src: 'globals.css', dest: path.join('src', 'styles', 'globals.css') },
]);

const PATH_ALIAS_KEY = '@/*';
const PATH_ALIAS_VALUE = ['src/*'];
const VITE_ALIAS_MARKER = "'@': path.resolve(__dirname, './src')";
const MAIN_IMPORT_LINE = "import './styles/globals.css';";

/**
 * Captures static side-effect imports, import-from declarations, and export-from
 * declarations. The binding alternatives are deliberately syntax-shaped so a
 * malformed/non-import statement cannot be scanned through to a later `from`.
 * Horizontal whitespace at the end avoids consuming the next statement's newline.
 */
const IMPORT_SPECIFIER_RE = /^[ \t]*(?:import[ \t]*(?:['"`]([^'"`\r\n]+)['"`]|(?:type[ \t]+)?(?:\{[^}]*\}|\*(?:[ \t]+as[ \t]+[$\w]+)?|[$\w]+(?:[ \t]*,[ \t\r\n]*(?:\{[^}]*\}|\*[ \t]+as[ \t]+[$\w]+))?)[ \t\r\n]+from[ \t\r\n]+['"`]([^'"`\r\n]+)['"`])|export[ \t]+(?:type[ \t]+)?(?:\{[^}]*\}|\*(?:[ \t]+as[ \t]+[$\w]+)?)[ \t\r\n]+from[ \t\r\n]+['"`]([^'"`\r\n]+)['"`])[ \t]*;?/gm;

/**
 * Walk a directory tree and yield every *.tsx / *.ts file path.
 */
function* walkSources(rootDir) {
  if (!fs.existsSync(rootDir)) return;
  const stack = [rootDir];
  while (stack.length) {
    const cur = stack.pop();
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const abs = path.join(cur, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue;
        stack.push(abs);
      } else if (entry.isFile() && /\.(tsx?|jsx?)$/.test(entry.name)) {
        yield abs;
      }
    }
  }
}

/**
 * Given an import specifier, return the npm package name (the part you'd
 * pass to `npm install`), or null if the specifier is not an npm package
 * (relative path, alias like `@/...`, or builtin like `node:fs`).
 */
function specifierToPackageName(spec) {
  if (!spec) return null;
  if (spec.startsWith('.')) return null;            // relative
  if (spec.startsWith('/')) return null;            // absolute
  if (spec.startsWith('@/')) return null;           // ts path alias
  if (spec.startsWith('node:')) return null;        // node builtin

  if (spec.startsWith('@')) {
    // scoped package: @scope/name(/subpath)
    const [scope, name] = spec.split('/');
    if (!name) return null;
    return `${scope}/${name}`;
  }
  // unscoped: name(/subpath)
  return spec.split('/')[0];
}

/**
 * Scan every .tsx/.ts under the two component tiers and the on-demand runtime
 * hooks, then return the set of npm package specifiers they import.
 *
 * Exported so the tests can exercise it in isolation against fixtures.
 */
function scanCatalogNpmPackages(componentsRoot) {
  const pkgs = new Set();
  const reactRoot = path.join(componentsRoot, 'react');
  const sourceRoots = [
    path.join(reactRoot, 'shadcn_components'),
    path.join(reactRoot, 'oob_components'),
    path.join(reactRoot, '_runtime', 'hooks'),
  ];
  for (const sourceRoot of sourceRoots) {
    for (const file of walkSources(sourceRoot)) {
      const src = fs.readFileSync(file, 'utf8');
      let m;
      IMPORT_SPECIFIER_RE.lastIndex = 0;
      while ((m = IMPORT_SPECIFIER_RE.exec(src)) !== null) {
        const pkg = specifierToPackageName(m[1] || m[2] || m[3]);
        if (pkg) pkgs.add(pkg);
      }
    }
  }
  return pkgs;
}

/**
 * Compute the final {prod, dev} npm dep lists by unioning BASE_DEPS with
 * everything scanned from the catalog. Returns sorted arrays.
 *
 * Scanned packages are added to `prod` unless they appear in BASE_DEPS.dev
 * (e.g. typing packages). Packages the site template already declares
 * (react, react-dom, react-router-dom) are filtered out so their template
 * ranges are kept. VERSION_PINS ranges are appended to the returned names.
 */
const PRESCAFFOLDED = new Set(['react', 'react-dom', 'react-router-dom']);

function collectNpmDeps(componentsRoot) {
  const prod = new Set(BASE_DEPS.prod);
  const dev = new Set(BASE_DEPS.dev);

  let scanned = new Set();
  try {
    scanned = scanCatalogNpmPackages(componentsRoot);
  } catch (err) {
    throw new Error(`Failed to scan catalog at ${componentsRoot}: ${err.message}`);
  }

  for (const pkg of scanned) {
    if (PRESCAFFOLDED.has(pkg)) continue;
    if (dev.has(pkg)) continue;
    prod.add(pkg);
  }

  return {
    prod: [...prod].sort().map(withVersionPin),
    dev: [...dev].sort().map(withVersionPin),
    scannedCount: scanned.size,
  };
}

/** Copy the runtime tree from componentsRoot/react/_runtime into projectRoot. */
function copyRuntimeFiles(componentsRoot, projectRoot) {
  const runtimeRoot = path.join(componentsRoot, 'react', '_runtime');
  if (!fs.existsSync(runtimeRoot)) {
    throw new Error(`Runtime root not found at ${runtimeRoot}`);
  }
  const written = [];
  const skipped = [];
  for (const { src, dest } of RUNTIME_FILE_MAP) {
    const srcAbs = path.join(runtimeRoot, src);
    if (!fs.existsSync(srcAbs)) {
      throw new Error(`Expected runtime file missing: ${srcAbs}`);
    }
    const destAbs = path.join(projectRoot, dest);
    fs.mkdirSync(path.dirname(destAbs), { recursive: true });
    const content = fs.readFileSync(srcAbs);
    if (fs.existsSync(destAbs) && fs.readFileSync(destAbs).equals(content)) {
      skipped.push(dest);
      continue;
    }
    fs.writeFileSync(destAbs, content);
    written.push(dest);
  }
  return { written, skipped };
}

/**
 * Parse a `tsconfig.json`-style file that may contain // and /* * / comments
 * and trailing commas.
 */
function readTsconfig(filePath) {
  const original = fs.readFileSync(filePath, 'utf8');
  const stripped = original
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/,(\s*[}\]])/g, '$1');
  return { original, parsed: JSON.parse(stripped) };
}

/**
 * Add `baseUrl: "."` and `paths["@/*"] = ["src/*"]` to a tsconfig file.
 * Idempotent. Returns { patched, alreadyPresent }.
 */
function patchTsconfig(filePath) {
  if (!fs.existsSync(filePath)) {
    return { patched: false, alreadyPresent: false, reason: 'not-found' };
  }
  const { parsed } = readTsconfig(filePath);
  parsed.compilerOptions = parsed.compilerOptions || {};
  parsed.compilerOptions.paths = parsed.compilerOptions.paths || {};

  const existingPaths = parsed.compilerOptions.paths[PATH_ALIAS_KEY];
  const baseUrlAlreadySet = parsed.compilerOptions.baseUrl === '.';
  const pathsAlreadySet =
    Array.isArray(existingPaths) &&
    existingPaths.length === PATH_ALIAS_VALUE.length &&
    existingPaths.every((v, i) => v === PATH_ALIAS_VALUE[i]);

  if (baseUrlAlreadySet && pathsAlreadySet) {
    return { patched: false, alreadyPresent: true };
  }

  parsed.compilerOptions.baseUrl = '.';
  parsed.compilerOptions.paths[PATH_ALIAS_KEY] = [...PATH_ALIAS_VALUE];
  fs.writeFileSync(filePath, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
  return { patched: true, alreadyPresent: false };
}

/**
 * Add the `'@': path.resolve(__dirname, './src')` alias to vite.config.ts.
 * Idempotent.
 */
function patchViteConfig(filePath) {
  if (!fs.existsSync(filePath)) {
    return { patched: false, alreadyPresent: false, reason: 'not-found' };
  }
  let source = fs.readFileSync(filePath, 'utf8');
  const original = source;

  const hasPathImport = /from\s+['"](?:node:)?path['"]/m.test(source);
  if (!hasPathImport) {
    source = `import path from 'node:path';\n` + source;
  }

  if (source.includes(VITE_ALIAS_MARKER)) {
    if (source === original) return { patched: false, alreadyPresent: true };
  } else {
    const defineConfigMatch = source.match(/defineConfig\s*\(\s*\{/);
    if (!defineConfigMatch) {
      throw new Error(
        `Cannot patch ${filePath}: no defineConfig({...}) call found.`
      );
    }
    const insertAt = defineConfigMatch.index + defineConfigMatch[0].length;
    const aliasBlock =
      `\n  resolve: {\n    alias: {\n      ${VITE_ALIAS_MARKER},\n    },\n  },`;
    source = source.slice(0, insertAt) + aliasBlock + source.slice(insertAt);
  }

  if (source === original) {
    return { patched: false, alreadyPresent: true };
  }
  fs.writeFileSync(filePath, source, 'utf8');
  return { patched: true, alreadyPresent: false };
}

/**
 * Inject `import './styles/globals.css';` at the top of src/main.tsx.
 * Idempotent.
 */
function patchMainTsx(filePath) {
  if (!fs.existsSync(filePath)) {
    return { patched: false, alreadyPresent: false, reason: 'not-found' };
  }
  const source = fs.readFileSync(filePath, 'utf8');
  if (source.includes(MAIN_IMPORT_LINE)) {
    return { patched: false, alreadyPresent: true };
  }
  const importMatch = source.match(/^\s*import\b/m);
  let next;
  if (!importMatch) {
    next = `${MAIN_IMPORT_LINE}\n${source}`;
  } else {
    next =
      source.slice(0, importMatch.index) +
      `${MAIN_IMPORT_LINE}\n` +
      source.slice(importMatch.index);
  }
  fs.writeFileSync(filePath, next, 'utf8');
  return { patched: true, alreadyPresent: false };
}

/** Run `npm install` in projectRoot. */
function runNpmInstall({ projectRoot, deps, dev, runner }) {
  if (!deps.length) return { skipped: true };
  const args = dev ? ['install', '-D', ...deps] : ['install', ...deps];
  const exec = runner || spawnSync;
  const result = exec('npm', args, {
    cwd: projectRoot,
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0) {
    const stderr = (result.stderr || '').trim();
    throw new Error(
      `npm ${args.join(' ')} failed (status ${result.status}): ${stderr || '(no stderr)'}`
    );
  }
  return result;
}

/**
 * Top-level entry. Performs all steps end-to-end.
 */
function installScaffoldDeps({ projectRoot, componentsRoot, skipNpmInstall = false, runner }) {
  if (!projectRoot || !fs.existsSync(projectRoot)) {
    throw new Error(`projectRoot not found: ${projectRoot}`);
  }
  if (!componentsRoot || !fs.existsSync(componentsRoot)) {
    throw new Error(`componentsRoot not found: ${componentsRoot}`);
  }

  const deps = collectNpmDeps(componentsRoot);

  const npm = { prod: { skipped: true }, dev: { skipped: true } };
  if (!skipNpmInstall) {
    npm.dev = runNpmInstall({ projectRoot, deps: deps.dev, dev: true, runner });
    npm.prod = runNpmInstall({ projectRoot, deps: deps.prod, dev: false, runner });
  }

  const runtime = copyRuntimeFiles(componentsRoot, projectRoot);

  const tsconfigPrimary = patchTsconfig(path.join(projectRoot, 'tsconfig.json'));
  const tsconfigApp = patchTsconfig(path.join(projectRoot, 'tsconfig.app.json'));

  let vitePatch = { patched: false, alreadyPresent: false, reason: 'not-found' };
  for (const candidate of ['vite.config.ts', 'vite.config.js']) {
    const candidateAbs = path.join(projectRoot, candidate);
    if (fs.existsSync(candidateAbs)) {
      vitePatch = patchViteConfig(candidateAbs);
      vitePatch.file = candidate;
      break;
    }
  }

  let mainPatch = { patched: false, alreadyPresent: false, reason: 'not-found' };
  for (const candidate of [
    path.join('src', 'main.tsx'),
    path.join('src', 'main.jsx'),
  ]) {
    const candidateAbs = path.join(projectRoot, candidate);
    if (fs.existsSync(candidateAbs)) {
      mainPatch = patchMainTsx(candidateAbs);
      mainPatch.file = candidate;
      break;
    }
  }

  return {
    deps,
    runtime,
    npmInstall: skipNpmInstall ? { skipped: true } : npm,
    edits: {
      tsconfig: tsconfigPrimary,
      tsconfigApp,
      viteConfig: vitePatch,
      mainTsx: mainPatch,
    },
  };
}

module.exports = {
  BASE_DEPS,
  VERSION_PINS,
  withVersionPin,
  RUNTIME_FILE_MAP,
  PATH_ALIAS_KEY,
  PATH_ALIAS_VALUE,
  VITE_ALIAS_MARKER,
  MAIN_IMPORT_LINE,
  IMPORT_SPECIFIER_RE,
  specifierToPackageName,
  scanCatalogNpmPackages,
  collectNpmDeps,
  copyRuntimeFiles,
  patchTsconfig,
  patchViteConfig,
  patchMainTsx,
  runNpmInstall,
  installScaffoldDeps,
};
