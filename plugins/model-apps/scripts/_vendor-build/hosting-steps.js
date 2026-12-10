'use strict';
/* The SDK's own hosted-build steps, applied to the vendored core (build-sdk.js).
 *
 * Why. The SDK's hosted build (`scripts/hosting-inventory.js` in its package) is what makes its core load in a plain V8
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
 * The drift guard (registrationDifferences, redirectDifferences) holds the build to the inventory: the factories actually
 * registered, in order, and every import of a redirected package (or a subpath of it) resolved to the SDK's shim. A step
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

/**
 * The ordered factories of the SDK's hosted build, read from the syntax tree of its inventory script: the `plugins` array of
 * the options object that names a `globalName`, each element a call of a factory the script `require`s by destructuring:
 *   const { hostedRedirectPlugin } = require('./hosted-redirects');
 *   ... { globalName: 'X', ..., plugins: [hostedRedirectPlugin(), unbundledSeamPlugin(), ...] }
 * @returns {{ factories: { factory: string, module: string }[] }}
 */
function readInventory(ts, text, file = 'hosting-inventory.js') {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const requires = new Map();
  const lists = [];
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isCallExpression(node.initializer)
      && ts.isIdentifier(node.initializer.expression) && node.initializer.expression.text === 'require'
      && ts.isObjectBindingPattern(node.name) && node.initializer.arguments.length === 1 && ts.isStringLiteral(node.initializer.arguments[0])) {
      for (const el of node.name.elements) requires.set((el.propertyName || el.name).text, node.initializer.arguments[0].text);
    }
    if (ts.isObjectLiteralExpression(node)) {
      const props = new Map(node.properties.filter(ts.isPropertyAssignment).map((p) => [p.name.getText(sf), p.initializer]));
      if (props.has('globalName') && props.has('plugins')) lists.push(props.get('plugins'));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (lists.length !== 1 || !ts.isArrayLiteralExpression(lists[0])) {
    throw new Error(`${file}: expected one hosted-build options object with a literal plugins list, found ${lists.length}`);
  }
  const factories = lists[0].elements.map((e) => {
    if (!ts.isCallExpression(e) || !ts.isIdentifier(e.expression)) throw new Error(`${file}: a hosted-build plugin is not a call of a named factory (${e.getText(sf).slice(0, 60)})`);
    const factory = e.expression.text;
    if (!requires.has(factory)) throw new Error(`${file}: the hosted-build factory ${factory} is not required from a module`);
    return { factory, module: requires.get(factory) };
  });
  return { factories };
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
 * for it. `redirects` maps the package name to the shim the source build must reach (absolute); the metafile's import
 * records carry the specifier as written (`original`) and what it resolved to (`path`, relative to `cwd`):
 *   inputs['<importer>'].imports = [{ path: '<resolved>', kind: 'import-statement', original: '<pkg>/sub', external?: bool }]
 * A redirected package that no input imports is not a difference: the guard is about where an import goes.
 */
function redirectDifferences(metafile, redirects, cwd) {
  const out = [];
  const names = Object.keys(redirects);
  for (const [importer, input] of Object.entries(metafile.inputs)) {
    for (const imp of input.imports || []) {
      const spec = imp.original;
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
function hostingSteps({ esbuild, ts, pkgDir }) {
  const scripts = path.join(pkgDir, 'scripts');
  const inventoryFile = path.join(scripts, 'hosting-inventory.js');
  const inventory = readInventory(ts, fs.readFileSync(inventoryFile, 'utf8'));
  const load = (m) => require(path.join(scripts, m));
  const hostGlobals = load('hosted-globals');
  const standIn = path.join(pkgDir, 'src', 'hosted', 'hostGlobals.ts');
  if (!fs.existsSync(standIn)) throw new Error('the SDK package has no host-globals stand-in source (src/hosted/hostGlobals.ts)');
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
  const factories = {
    hostedRedirectPlugin: () => sourceMode(load('hosted-redirects').hostedRedirectPlugin(built), pkgDir),
    unbundledSeamPlugin: () => load('node-lib').unbundledSeamPlugin(),
    hostGlobalsPlugin: () => hostGlobals.hostGlobalsPlugin({ packageDir: pkgDir, file: standIn }),
    loadTimeTimerPlugin: () => load('hosted-load-timer').loadTimeTimerPlugin(),
    designerUuidPlugin: () => sourceMode(load('designer-uuid').designerUuidPlugin({ packageDir: pkgDir }), pkgDir),
  };
  const steps = [];
  const stepNames = {};
  for (const { factory } of inventory.factories) {
    if (!factories[factory]) continue;
    const plugin = factories[factory]();
    steps.push({ factory, plugin });
    stepNames[factory] = plugin.name;
  }
  const stepFiles = [...new Set(inventory.factories.map((f) => f.module))].sort().map((m) => {
    // An inventory module is named without its extension (`./hosted-redirects`), as a require names it.
    const file = [m, `${m}.js`].map((name) => path.join(scripts, name)).find((f) => { const s = fs.statSync(f, { throwIfNoEntry: false }); return s && s.isFile(); });
    if (!file) throw new Error(`the hosting inventory names a module that is not there: ${m}`);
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

module.exports = { hostingSteps, readInventory, registrationDifferences, redirectDifferences, toolInputs, toolProblems, nearestTsconfig, jsonc, BUILD_PLUGINS };
