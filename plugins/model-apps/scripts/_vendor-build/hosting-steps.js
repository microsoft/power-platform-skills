'use strict';
/* The SDK's own hosted-build steps, applied to the vendored core (build-sdk.js).
 *
 * Why. The SDK's hosted build (the SDK package's hosting inventory script) is what makes its core load in a plain V8
 * realm: it binds the browser names its dependencies read (`window`, `navigator`, `process`, `console`) and the XML names
 * every module constructs (`DOMParser`, `XMLSerializer`, `Node`) to a module-local stand-in that reads the host's binding
 * live and falls back to its own; it defers one dependency's load-time timer; it routes the business-rule designer's
 * `uuid` to the SDK's id source; and it redirects the browser-shell telemetry package to the SDK's shim. A vendor build
 * without those steps produced a core that read `window` at load, so the Node entry installed a headless `window` /
 * `self` / `navigator` / `document` on the process and the first XML parse wrote `DOMParser` / `XMLSerializer` / `Node`
 * onto it. With them, nothing is installed and the core loads bare.
 *
 * How. The steps are the SDK's own esbuild plugins, taken from the SDK commit being vendored (`<pkg>/scripts/*.js`) and
 * registered in the order its inventory lists them; nothing here re-implements one. Two adapters fit them to this build,
 * which bundles TypeScript sources where the SDK's build bundles its compiled `lib/`:
 *   - sourceMode: a step that resolves to a built `lib/<x>.js` is answered with the matching `src/<x>.ts(x)`;
 *   - sourceHostGlobals: the host-globals step binds names in the `.js` modules it loads, so a TypeScript module of the SDK
 *     or its workspace packages that mentions a bound name is compiled to JavaScript here (esbuild, the module's tsconfig)
 *     and handed to the SDK's own `bindHostGlobals`. The stand-in itself is compiled to CommonJS, as the SDK's `lib/` is:
 *     as an ES module it forms an import cycle with the XML library and captures it half-initialised, so the first XML
 *     parse fails (`DOMParser is not a constructor`) - a variant the bare-operation test is red against.
 *
 * The drift guard (registeredSteps, registrationDifferences, redirectDifferences) holds the build to the inventory: the plugin
 * objects the inventory's factories made, actually registered, in order, and every import of a redirected package (or a subpath of it) resolved to the SDK's shim. A step
 * the SDK adds, drops or reorders, or one this build registers that the SDK does not list, fails the build by name.
 *
 * Tooling. The host-globals step parses with ESLint, which it resolves from the SDK's private build-tool package beside the
 * package (`require.resolve('eslint', { paths: [<pkg>/node_modules/<tool package>] })`). The commit is taken out of git
 * into this folder's git-ignored `.work/` (build.js), so that ordinary resolution walks up to this folder's own pinned
 * install (package.json: eslint, with acorn held to the SDK lock's version). No loader is patched; toolProblems checks
 * that the ESLint and acorn the steps loaded are this folder's, at the locked versions. */
const fs = require('node:fs');
const path = require('node:path');

const OWN_NODE_MODULES = path.join(__dirname, 'node_modules');

// The plugins this build registers itself around the SDK's steps; any other plugin name in the core build is a step the
// inventory must list.
const BUILD_PLUGINS = Object.freeze(['refuse-node-builtins', 'lodash-without-node-util', 'stub-shell-auth', 'workspace-src', 'vendor-source-host-globals', 'record-registration']);

// Where the SDK hosting inventory sits, relative to the SDK package's folder (forward slashes: also the path inside a commit).
const INVENTORY_FILE = 'scripts/hosting-inventory.js';

/** The SDK hosting inventory of the package at `pkgDir`. */
const inventoryFileOf = (pkgDir) => path.join(pkgDir, ...INVENTORY_FILE.split('/'));

/**
 * The hosting inventories this build has been reviewed against: the SHA-256 of the SDK hosting inventory (INVENTORY_FILE), its line
 * endings normalised to LF (and nothing else), to the factories its hosted build applies, in order, each with the module the script
 * requires it from (as a require from the scripts folder names it). The script is never parsed and never run (it loads the SDK's
 * private build tools): a maintainer reads it once, at the commit being vendored, and pins its hash here with the list it applies.
 * Any other byte - a step added, dropped, reordered, taken from another module, or an edit that changes nothing at all - is an
 * inventory nobody has reviewed, and hostingSteps refuses it before any of the SDK's scripts is loaded. That is the stated cost: an
 * upstream edit to the inventory stops the vendor build until its new hash is pinned (AGENTS.md, "The SDK's hosting steps").
 * What the pinned list says is then held to what the build really does: hostingSteps takes each factory from the module the entry
 * names, and buildSdk compares the plugin objects esbuild was handed with the ones those factories made (registeredSteps,
 * registrationDifferences) and every redirected import with the SDK's shim (redirectDifferences).
 */
const INVENTORIES = Object.freeze({
  // SDK commit 4e3a1001250e121cacee3325c9691cbe65245804: the plugins as a literal list of factory calls.
  '70ab8a86ef4c4b0c2c024229821ea381c685b3ad4d695b5cedcbbde1ef2d987f': Object.freeze({
    commit: '4e3a1001250e121cacee3325c9691cbe65245804',
    factories: Object.freeze([
      Object.freeze({ factory: 'hostedRedirectPlugin', module: './hosted-redirects' }),
      Object.freeze({ factory: 'unbundledSeamPlugin', module: './node-lib' }),
      Object.freeze({ factory: 'hostGlobalsPlugin', module: './hosted-globals' }),
      Object.freeze({ factory: 'loadTimeTimerPlugin', module: './hosted-load-timer' }),
      Object.freeze({ factory: 'designerUuidPlugin', module: './designer-uuid' }),
    ]),
  }),
  // SDK commit c46595334094935b9b01d8e4a4f223f4eea621c1: the plugins mapped from a declared HOSTED_BUILD_STEPS list.
  'af8624ce2fc4aa485f97ecf0463d77f90789e118b1358eaa39cc08f83deff8d3': Object.freeze({
    commit: 'c46595334094935b9b01d8e4a4f223f4eea621c1',
    factories: Object.freeze([
      Object.freeze({ factory: 'hostedRedirectPlugin', module: './hosted-redirects' }),
      Object.freeze({ factory: 'unbundledSeamPlugin', module: './node-lib' }),
      Object.freeze({ factory: 'hostGlobalsPlugin', module: './hosted-globals' }),
      Object.freeze({ factory: 'loadTimeTimerPlugin', module: './hosted-load-timer' }),
      Object.freeze({ factory: 'designerUuidPlugin', module: './designer-uuid' }),
    ]),
  }),
  // SDK commit 506b020700f9611adfdb8c45d3a96052df5722cd, unchanged since 49ea472bb2626ceda10de0094d0ad38d578b72b0: the same steps; only the text it writes about
  // ConnectionError messages changed.
  'a2293f17cf4667e2cdac226b311041256e901a7cc391304a967bff47e9f776ba': Object.freeze({
    commit: '506b020700f9611adfdb8c45d3a96052df5722cd',
    factories: Object.freeze([
      Object.freeze({ factory: 'hostedRedirectPlugin', module: './hosted-redirects' }),
      Object.freeze({ factory: 'unbundledSeamPlugin', module: './node-lib' }),
      Object.freeze({ factory: 'hostGlobalsPlugin', module: './hosted-globals' }),
      Object.freeze({ factory: 'loadTimeTimerPlugin', module: './hosted-load-timer' }),
      Object.freeze({ factory: 'designerUuidPlugin', module: './designer-uuid' }),
    ]),
  }),
  // SDK commit 57be9b01b122c8ff301b4bfb2d0074eb36193e88: the same ordered steps.
  'f42863b693c67036388a92364744349e13679ed13851842ec3f5e6c203d9e8b1': Object.freeze({
    commit: '57be9b01b122c8ff301b4bfb2d0074eb36193e88',
    factories: Object.freeze([
      Object.freeze({ factory: 'hostedRedirectPlugin', module: './hosted-redirects' }),
      Object.freeze({ factory: 'unbundledSeamPlugin', module: './node-lib' }),
      Object.freeze({ factory: 'hostGlobalsPlugin', module: './hosted-globals' }),
      Object.freeze({ factory: 'loadTimeTimerPlugin', module: './hosted-load-timer' }),
      Object.freeze({ factory: 'designerUuidPlugin', module: './designer-uuid' }),
    ]),
  }),
});

// The SHA-256 of an inventory's bytes with each CRLF read as LF: a checkout with Windows line endings is the same script, and no
// other difference is. The bytes are compared as bytes (latin1 maps each byte to one code unit), never decoded as UTF-8, so an
// invalid or unusual byte cannot be folded into another.
const inventorySha256 = (bytes) => require('node:crypto').createHash('sha256')
  .update(Buffer.from((Buffer.isBuffer(bytes) ? bytes : Buffer.from(String(bytes), 'utf8')).toString('latin1').replace(/\r\n/g, '\n'), 'latin1'))
  .digest('hex');

/**
 * The ordered factories of the inventory whose bytes are `bytes`, from the pinned table; an inventory not in it is refused.
 * @returns {{ factories: { factory: string, module: string }[] }}
 */
function inventoryFactories(bytes, inventories = INVENTORIES) {
  const sha = inventorySha256(bytes);
  if (!Object.prototype.hasOwnProperty.call(inventories, sha)) {
    throw new Error(`the SDK's hosting inventory (sha256 ${sha}, LF line endings) is not one this build has been reviewed against: read its diff from a pinned one, and pin its hash with the factories it applies in INVENTORIES (scripts/_vendor-build/hosting-steps.js)`);
  }
  return { factories: inventories[sha].factories.map(({ factory, module }) => ({ factory, module })) };
}

/**
 * Every way the plugins the core build actually registered differ from the inventory: `registered` is the build's
 * `initialOptions.plugins` names in order, `stepNames` the plugin name each inventory factory produced (factory -> name).
 * Empty when the SDK's steps are registered, all of them, once each, in the inventory's order, and nothing else is.
 */
function registrationDifferences({ factories }, stepNames, registered, buildPlugins = BUILD_PLUGINS) {
  const out = [];
  const listed = factories.map(({ factory }) => {
    if (!stepNames[factory]) out.push(`the SDK's hosted build applies ${factory}, which this build does not apply`);
    return stepNames[factory];
  }).filter(Boolean);
  const ownSet = new Set(buildPlugins);
  const listedSet = new Set(listed);
  for (const name of registered) {
    if (!ownSet.has(name) && !listedSet.has(name)) out.push(`the plugin ${name} is registered, but the SDK's hosted build does not list it`);
  }
  const steps = registered.filter((name) => listedSet.has(name));
  for (const name of listed) {
    const n = steps.filter((s) => s === name).length;
    if (n === 0) out.push(`the SDK's step ${name} is listed but not registered`);
    else if (n > 1) out.push(`the SDK's step ${name} is registered ${n} times`);
  }
  if (!out.length && steps.join('\n') !== listed.join('\n')) {
    out.push(`the SDK's steps are registered in the order ${steps.join(', ')}; its hosted build lists ${listed.join(', ')}`);
  }
  return out;
}

/**
 * The names registrationDifferences compares, read from the plugin objects esbuild was handed (`build.initialOptions.plugins`): a
 * step counts as registered only when the object is the very one its inventory factory made (hostingSteps), so a plugin that only
 * carries a step's name - another object, made by anything else - is named as an unlisted plugin and fails the build.
 */
function registeredSteps({ steps, stepNames }, plugins) {
  const made = new Map(steps.map(({ factory, plugin }) => [plugin, stepNames[factory]]));
  const stepNameSet = new Set(Object.values(stepNames));
  return plugins.map((p) => (made.has(p) ? made.get(p) : stepNameSet.has(p && p.name) ? `${p.name} (not the object its factory made)` : p && p.name));
}

/**
 * Whether two absolute paths name one file. The same spelling does; otherwise only the file system can say: lower-casing both
 * would take `SHIM.ts` for `shim.ts` where the file system is case-sensitive (Linux, a case-sensitive NTFS folder), and they are
 * two files there. So two spellings are one file only when both exist with the same device and inode (NTFS answers the file id).
 */
function sameFile(a, b) {
  if (a === b) return true;
  try {
    const x = fs.statSync(a, { bigint: true });
    const y = fs.statSync(b, { bigint: true });
    return x.ino !== 0n && x.dev === y.dev && x.ino === y.ino;
  } catch {
    return false;
  }
}

/**
 * Every import in a build's metafile of a redirected package, or a subpath of it, that did not resolve to the SDK's shim
 * for it. `redirects` maps the package name to the shim the source build must reach (absolute). esbuild writes an import it
 * resolved to a file with the specifier as written (`original`) and the file (`path`, relative to `cwd`), and an import it left
 * external with the specifier as `path` and no `original` at all:
 *   inputs['<importer>'].imports = [{ path: 'node_modules/<pkg>/index.js', kind: 'import-statement', original: '<pkg>' },
 *                                   { path: '<pkg>/sub', kind: 'import-statement', external: true }]
 * So each edge's specifier is `original ?? (external ? path : null)`: an external edge is read by its path, and never skipped. An
 * edge with neither resolved a path written as a file, which names no package. A redirected package that no input imports is not
 * a difference: the guard is about where an import goes.
 */
function redirectDifferences(metafile, redirects, cwd) {
  const out = [];
  const names = Object.keys(redirects);
  for (const [importer, input] of Object.entries(metafile.inputs)) {
    for (const imp of input.imports || []) {
      const spec = imp.original ?? (imp.external ? imp.path : null);
      if (typeof spec !== 'string') continue;
      const name = names.find((n) => spec === n || spec.startsWith(`${n}/`));
      if (!name) continue;
      const resolved = imp.external ? null : path.resolve(cwd, imp.path);
      if (!resolved || !sameFile(resolved, path.resolve(redirects[name]))) {
        out.push(`${importer} imports ${spec === name ? 'a redirected package' : 'a subpath of a redirected package'}, which resolved to ${imp.external ? 'an external' : imp.path}, not the SDK's shim`);
      }
    }
  }
  return out;
}

/** Inputs of a build that came from this folder's own tool install: a package the walk up from `.work/` found before `--deps`. */
function toolInputs(metafile, cwd) {
  const own = OWN_NODE_MODULES.toLowerCase() + path.sep;
  return Object.keys(metafile.inputs).filter((k) => path.resolve(cwd, k).toLowerCase().startsWith(own));
}

// The version the lock pins for a package of this folder (package-lock.json `packages["node_modules/<name>"]`).
const lockedVersion = (name) => {
  const lock = JSON.parse(fs.readFileSync(path.join(__dirname, 'package-lock.json'), 'utf8'));
  const entry = lock.packages && lock.packages[`node_modules/${name}`];
  return entry ? entry.version : null;
};

/**
 * The files loaded beneath `from`: the module tree its own requires made, each module's `children` being the modules
 * it was the first to load. The steps are loaded by this module (hostingSteps' `load`) and the host-globals step loads
 * ESLint from inside one of them, so this tree holds what they really loaded. (The module cache and the resolver are
 * not read: the repository's loader guards - helpers/architecture.js, checkBuildRouteEdges - refuse both.)
 */
function loadedBeneath(from = module) {
  const seen = new Set();
  const walk = (m) => {
    for (const child of m.children) {
      if (seen.has(child.filename)) continue;
      seen.add(child.filename);
      walk(child);
    }
  };
  walk(from);
  return [...seen];
}

/**
 * Whether the ESLint (and acorn, its parser) the steps loaded are this folder's own, at the locked versions. Read from
 * `loaded` (loadedBeneath), since the step resolves ESLint itself: a different ESLint found first on the walk up
 * would parse - and bind - with another parser.
 */
function toolProblems(loaded = loadedBeneath()) {
  const out = [];
  for (const name of ['eslint', 'acorn']) {
    const marker = `${path.sep}node_modules${path.sep}${name}${path.sep}`;
    const roots = [...new Set(loaded.filter((f) => f.includes(marker)).map((f) => f.slice(0, f.indexOf(marker) + marker.length - 1)))];
    if (roots.length === 0) { out.push(`the hosting steps loaded no ${name}`); continue; }
    for (const root of roots) {
      if (path.dirname(root).toLowerCase() !== OWN_NODE_MODULES.toLowerCase()) out.push(`the hosting steps loaded ${name} from outside this build's install`);
      else {
        const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
        if (version !== lockedVersion(name)) out.push(`the hosting steps loaded ${name} ${version}; the lock pins ${lockedVersion(name)}`);
      }
    }
  }
  return out;
}

// lib/<x>.js of the SDK package -> src/<x>.ts(x): a step that resolves to a built file is answered with its source.
function sourceMode(plugin, pkgDir) {
  const lib = path.join(pkgDir, 'lib') + path.sep;
  const toSrc = (p) => {
    if (!p || !p.startsWith(lib) || !p.endsWith('.js')) return p;
    const base = path.join(pkgDir, 'src', p.slice(lib.length, -3));
    const hit = [`${base}.ts`, `${base}.tsx`].find((c) => fs.existsSync(c));
    if (!hit) throw new Error(`a hosting step resolves to ${path.relative(pkgDir, p)}, which has no source`);
    return hit;
  };
  return {
    name: plugin.name,
    setup(build) {
      const proxy = Object.create(build);
      proxy.onResolve = (opts, cb) => build.onResolve(opts, async (args) => {
        const r = await cb(args);
        return r && r.path ? { ...r, path: toSrc(r.path) } : r;
      });
      return plugin.setup(proxy);
    },
  };
}

function nearestTsconfig(file) {
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    const f = path.join(dir, 'tsconfig.json');
    if (fs.existsSync(f)) return f;
    if (path.dirname(dir) === dir) return null;
  }
}

// tsconfig.json is JSON with comments and trailing commas.
const jsonc = (t) => JSON.parse(t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1'));

function sourceHostGlobals({ esbuild, hostGlobals, pkgDir, standIn }) {
  const ownRoot = path.join(pkgDir, 'src') + path.sep;
  const mentions = new RegExp(`\\b(?:${hostGlobals.HOST_GLOBAL_NAMES.join('|')})\\b`);
  const domShim = path.join(pkgDir, 'src', 'platform', 'domShim.ts');
  return {
    name: 'vendor-source-host-globals',
    setup(build) {
      // The text esbuild folds `process.env.NODE_ENV` to, as the SDK's step computes it: a define, else for the browser
      // platform "production" when minifying (https://esbuild.github.io/api/#platform). The core is always minified, so
      // the production branch is the one bound and shipped.
      const { define = {}, minify, platform } = build.initialOptions;
      const nodeEnv = define['process.env.NODE_ENV'] ?? (platform === 'browser' ? JSON.stringify(minify ? 'production' : 'development') : undefined);
      // The SDK step's own DOM-shim stub (its onLoad answers the package's built lib/platform/domShim.js without reading it).
      let shimLoad;
      hostGlobals.hostGlobalsPlugin({ packageDir: pkgDir, file: standIn }).setup({
        initialOptions: build.initialOptions,
        onResolve() {},
        onLoad(_o, cb) { shimLoad = cb; },
      });
      if (!shimLoad) throw new Error('the SDK\'s host-globals step registered no load for its DOM shim');
      build.onLoad({ filter: /\.tsx?$/ }, (args) => {
        const file = path.resolve(args.path);
        if (file === path.resolve(standIn)) {
          const code = esbuild.transformSync(fs.readFileSync(file, 'utf8'), { loader: 'ts', format: 'cjs', target: build.initialOptions.target, sourcefile: file }).code;
          return { contents: code, loader: 'js', resolveDir: path.dirname(file) };
        }
        const own = file.startsWith(ownRoot) && !file.includes(`${path.sep}node_modules${path.sep}`);
        if (own && file === domShim) {
          return { ...shimLoad({ path: path.join(pkgDir, 'lib', 'platform', 'domShim.js') }), resolveDir: path.dirname(file) };
        }
        const source = fs.readFileSync(file, 'utf8');
        if (!mentions.test(source)) return undefined;
        const tsconfig = nearestTsconfig(file);
        let compilerOptions = {};
        // As esbuild itself: a tsconfig it cannot read is no tsconfig.
        if (tsconfig) { try { compilerOptions = jsonc(fs.readFileSync(tsconfig, 'utf8')).compilerOptions || {}; } catch { compilerOptions = {}; } }
        const js = esbuild.transformSync(source, { loader: file.endsWith('.tsx') ? 'tsx' : 'ts', format: 'esm', target: build.initialOptions.target, sourcefile: file, tsconfigRaw: { compilerOptions } }).code;
        const bound = hostGlobals.bindHostGlobals(js, file, { own, nodeEnv });
        if (bound === js) return undefined;
        return { contents: bound, loader: 'js', resolveDir: path.dirname(file) };
      });
    },
  };
}

/**
 * The SDK's hosting steps for the package at `pkgDir` (a commit taken out of git under `.work/`), ready to register.
 * @returns {{ inventory, steps: { factory: string, plugin: object }[], stepNames: object, source: object, redirects: object, hostGlobalNames: string[] }}
 */
function hostingSteps({ esbuild, pkgDir, inventories = INVENTORIES }) {
  const scripts = path.join(pkgDir, 'scripts');
  const inventoryFile = inventoryFileOf(pkgDir);
  // First, before any of the SDK's scripts is loaded: an inventory nobody has reviewed runs none of its steps.
  const inventory = inventoryFactories(fs.readFileSync(inventoryFile), inventories);
  const load = (m) => require(path.join(scripts, m));
  const hostGlobals = load('hosted-globals');
  const standIn = path.join(pkgDir, 'src', 'hosted', 'hostGlobals.ts');
  if (!fs.existsSync(standIn)) throw new Error('the SDK package has no host-globals stand-in source, which the host-globals step binds');
  // The redirect map names built shims under the step's own package; this build reaches their sources.
  const libOf = path.join(path.dirname(scripts), 'lib') + path.sep;
  const { REDIRECTS } = load('hosted-redirects');
  const built = Object.fromEntries(Object.entries(REDIRECTS).map(([k, v]) => [k, v.startsWith(libOf) ? path.join(pkgDir, 'lib', v.slice(libOf.length)) : v]));
  const redirects = Object.fromEntries(Object.entries(built).map(([k, v]) => {
    const base = v.replace(/\.js$/, '').replace(path.join(pkgDir, 'lib'), path.join(pkgDir, 'src'));
    const hit = [`${base}.ts`, `${base}.tsx`].find((c) => fs.existsSync(c));
    if (!hit) throw new Error('a hosted redirect names a shim that has no source');
    return [k, hit];
  }));
  // An inventory module is named as a require from the scripts folder names it, with or without its `.js`.
  const moduleFile = (m) => {
    const file = [m, `${m}.js`].map((name) => path.join(scripts, name)).find((f) => { const s = fs.statSync(f, { throwIfNoEntry: false }); return s && s.isFile(); });
    if (!file) throw new Error(`the hosting inventory names a module that is not there: ${m}`);
    return file;
  };
  // How this build calls each factory it knows, and the module its adapter was written for. The factory itself is taken from the
  // module the inventory requires it from, which must be that module: an inventory that takes a factory from another file is not
  // the build these adapters fit, and fails here rather than applying a function the hosted build does not.
  const adapters = {
    hostedRedirectPlugin: { module: 'hosted-redirects', make: (fn) => sourceMode(fn(built), pkgDir) },
    unbundledSeamPlugin: { module: 'node-lib', make: (fn) => fn() },
    hostGlobalsPlugin: { module: 'hosted-globals', make: (fn) => fn({ packageDir: pkgDir, file: standIn }) },
    loadTimeTimerPlugin: { module: 'hosted-load-timer', make: (fn) => fn() },
    designerUuidPlugin: { module: 'designer-uuid', make: (fn) => sourceMode(fn({ packageDir: pkgDir }), pkgDir) },
  };
  const steps = [];
  const stepNames = {};
  for (const { factory, module: from } of inventory.factories) {
    const adapter = adapters[factory];
    if (!adapter) continue;
    const file = moduleFile(from);
    if (!sameFile(file, moduleFile(adapter.module))) throw new Error(`the hosting inventory takes ${factory} from ${from}; this build applies it from ./${adapter.module}`);
    const fn = require(file)[factory];
    if (typeof fn !== 'function') throw new Error(`the hosting inventory's module ${from} exports no function ${factory}`);
    const plugin = adapter.make(fn);
    steps.push({ factory, plugin });
    stepNames[factory] = plugin.name;
  }
  // A step the SDK dropped fails by name; one it added fails in registrationDifferences (no adapter, so nothing registers it).
  const dropped = Object.keys(adapters).filter((f) => !inventory.factories.some((x) => x.factory === f));
  if (dropped.length) throw new Error(`the SDK's hosted build no longer lists ${dropped.join(', ')}, which this build applies`);
  const stepFiles = [...new Set(inventory.factories.map((f) => f.module))].sort().map((m) => {
    const file = moduleFile(m);
    return [path.basename(file), fs.readFileSync(file, 'utf8')];
  });
  stepFiles.push(['host-globals stand-in', fs.readFileSync(standIn, 'utf8')]);
  return {
    inventory,
    inventoryText: fs.readFileSync(inventoryFile, 'utf8'),
    steps,
    stepNames,
    stepFiles,
    source: sourceHostGlobals({ esbuild, hostGlobals, pkgDir, standIn }),
    redirects,
    standIn,
    hostGlobalNames: [...hostGlobals.HOST_GLOBAL_NAMES],
  };
}

module.exports = { hostingSteps, INVENTORY_FILE, inventoryFileOf, inventoryFactories, inventorySha256, INVENTORIES, registeredSteps, registrationDifferences, redirectDifferences, toolInputs, toolProblems, nearestTsconfig, jsonc, BUILD_PLUGINS };
