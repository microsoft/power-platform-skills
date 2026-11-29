/* The v2 half of the vendor build (build.js --v2): one SDK commit becomes three committed files.
 *
 *   ../vendor/cds-maker-sdk.v2.core.cjs   the HOSTED core: exactly the graph the SDK's own `npm run hosting` evaluates
 *                                         (its hosted bundle entry — the root entry's values and the `./dataverse` exports
 *                                         — with browser export conditions and the package redirects the SDK's hosting guide lists).
 *                                         CommonJS so `require` loads it, but it requires NOTHING: no Node built-in, no
 *                                         package. The same file is meant for the CLI skill, PCF and a hosted service.
 *   ../vendor/cds-maker-sdk.v2.node.cjs   the Node adapters: the package's `./node` entry (the file-system workspace store
 *                                         and `loadNodeTypeScript`). Every class it shares with the core (SdkError and its
 *                                         subclasses) is `require`d from the core file, so there is one runtime identity and
 *                                         `instanceof` holds across the two files; no core module is copied into it.
 *   ../vendor/cds-maker-sdk.v2.d.ts       one self-contained, comment-free declaration file for both (build-dts.js).
 * and, OUTSIDE the installed plugin (CODES_TABLE), the SDK's error-code table at the same commit, read from its source
 * (sdk-codes.js): what the engine's pinned safe codes and the bundle's own table and `toSafeError` are tested against. Nothing
 * the plugin runs reads it, so it is kept out of the folder every marketplace install copies.
 *
 * Why the core may not require a Node built-in at all: a host engine without Node (an embedded V8, a bare `vm` context)
 * evaluates this file with only the bootstrap the SDK's hosting guide documents. The SDK's own hosted build leaves `fs`/`path`/`os`
 * external "because a hosted engine has none"; this build REFUSES them instead, so a regression that reaches for one fails
 * here, naming the importer, rather than in a host at load or first call.
 */
'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { builtinModules } = require('node:module');

const VENDOR = path.resolve(__dirname, '../vendor');
const CORE_FILE = 'cds-maker-sdk.v2.core.cjs';
const NODE_FILE = 'cds-maker-sdk.v2.node.cjs';
// The repository's model-apps evaluation tree, beside the plugin rather than in it: a test input, not something an install needs.
const CODES_TABLE = path.resolve(__dirname, '..', '..', '..', '..', 'evals', 'model-apps', 'sdk', 'cds-maker-sdk.v2.codes.json');
const { enumerateSdkCodes, pinnedProjection, pinDifferences } = require('./sdk-codes.js');
const { hostedRedirectFilter } = require('./sdk-package.js');

// Every spelling of a Node built-in an import may use: `fs`, `node:fs`, `fs/promises`.
const BUILTINS = new Set(builtinModules.flatMap((m) => [m, `node:${m}`]));
const isBuiltin = (spec) => BUILTINS.has(spec) || BUILTINS.has(spec.split('/')[0]) || spec.startsWith('node:');

function refuseNodeBuiltins() {
  return {
    name: 'refuse-node-builtins',
    setup(build) {
      build.onResolve({ filter: /.*/ }, (args) => (isBuiltin(args.path)
        ? { errors: [{ text: `the hosted core may not import the Node built-in '${args.path}' (from ${args.importer})` }] }
        : undefined));
    },
  };
}

// The SDK's hosted redirects (the ones its own hosted build applies): browser-shell packages whose behaviour is inert in a host
// are replaced with the SDK's own shims. The shim is the package's SOURCE when building from source. The redirected package is
// of the SDK's own scope, which the checkout names (sdk-package.js), so it is matched under that scope rather than written out.
function hostedRedirects(sdkPackageDir, fromSrc, scope) {
  const shim = fromSrc
    ? path.join(sdkPackageDir, 'src', 'hosted', 'shellTelemetryShim.ts')
    : path.join(sdkPackageDir, 'lib', 'hosted', 'shellTelemetryShim.js');
  return {
    name: 'sdk-hosted-redirects',
    setup(build) {
      build.onResolve({ filter: hostedRedirectFilter(scope) }, () => ({ path: shim }));
    },
  };
}

// The adapters' imports that land in a module the core already exports are served by the core file. `errors` is the one
// such module today: NodeFileSystemStorage throws PathTraversalError, and a second copy of that class would make
// `err instanceof core.SdkError` false for an error the adapter throws.
const SHARED_WITH_CORE = ['errors/index'];
// Core modules the adapters may carry a private copy of: stateless functions with no exported identity. Anything else the
// two graphs share fails the build, so the adapters never grow a second copy of the core. A later SDK commit's adapters may
// reach a further such module; the maintainer who has read it names it with `--adapter-private-copy <module>` (build.js) for
// that build, so this file does not carry any one commit's module layout. A name no graph reaches changes nothing.
const ADAPTER_PRIVATE_COPIES = ['workspace/retryTransientIo'];

function shareWithCore(srcDir, ext) {
  const shared = new Set(SHARED_WITH_CORE.map((m) => path.join(srcDir, m)));
  return {
    name: 'share-with-core',
    setup(build) {
      build.onResolve({ filter: /^\.\.?\// }, (args) => {
        const target = path.resolve(args.resolveDir, args.path);
        const asIndex = path.join(target, 'index');
        if (shared.has(target) || shared.has(asIndex) || shared.has(target.replace(new RegExp(`\\${ext}$`), ''))) {
          return { path: `./${CORE_FILE}`, external: true };
        }
        return undefined;
      });
    },
  };
}

const relInputs = (metafile, srcDir) => new Set(Object.keys(metafile.inputs)
  .map((f) => path.resolve(f))
  .filter((f) => f.startsWith(srcDir + path.sep))
  .map((f) => path.relative(srcDir, f).replace(/\\/g, '/').replace(/\.(ts|tsx|js)$/, '')));

// lodash's `_nodeUtil` asks the CommonJS `module` object for Node's `util` (`freeModule.require('util')`, then
// `process.binding('util')`), inside a try, to take a faster typed-array check:
//   var t = freeModule && freeModule.require && freeModule.require('util').types; return t || ... binding('util')
// Under Node that loads a built-in from inside the core; in a host it finds nothing and lodash falls back to its plain
// JavaScript check. The core takes the host behaviour everywhere, so the same file does the same thing on every host.
function lodashWithoutNodeUtil() {
  return {
    name: 'lodash-without-node-util',
    setup(build) {
      build.onLoad({ filter: /[\\/]lodash[\\/]_nodeUtil\.js$/ }, () => ({ contents: 'module.exports = undefined;\n', loader: 'js' }));
    },
  };
}

/**
 * Every module load a CommonJS file performs, found from its syntax tree (so text inside a string is never mistaken for
 * one): `require(x)`, `<anything>.require(x)`, `import(x)` and static `import`/`export … from`.
 * @returns {{ kind: string, specifier: string }[]} specifier is the literal text, or '(computed)'
 */
function moduleLoads(ts, text) {
  const sf = ts.createSourceFile('bundle.js', text, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const loads = [];
  const spec = (node) => (node && ts.isStringLiteralLike(node) ? node.text : '(computed)');
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee) && callee.text === 'require') loads.push({ kind: 'require', specifier: spec(node.arguments[0]) });
      else if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'require') loads.push({ kind: 'member require', specifier: spec(node.arguments[0]) });
      else if (callee.kind === ts.SyntaxKind.ImportKeyword) loads.push({ kind: 'import()', specifier: spec(node.arguments[0]) });
    } else if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      loads.push({ kind: 'static import', specifier: spec(node.moduleSpecifier) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return loads;
}

const COPYRIGHT = `/*!
 * Copyright (C) Microsoft Corporation. All rights reserved.
 * Vendored build of the Maker SDK (v2). Generated — do not edit by hand;
 * rebuild via scripts/_vendor-build/build.js --v2.
 */`;

// The Node host's half of the documented bootstrap. The SDK's hosting guide names three LOAD obligations — setTimeout, window and
// process — and Node supplies two. This installs a headless `window` (and the `navigator`/`document`/`self` aliases the
// bundled shell packages read) before the adapters file requires the core, so `require(NODE_FILE)` first is the Node way
// to load the pair. It is NOT in the core: a non-Node host installs its own before evaluating the core.
const NODE_HOST_BOOTSTRAP = `(function(){
  var noop=function(){};
  if(typeof globalThis.window==="undefined"){
    globalThis.window={
      addEventListener:noop,removeEventListener:noop,dispatchEvent:noop,
      location:{href:"https://localhost/",origin:"https://localhost",protocol:"https:",host:"localhost",hostname:"localhost",pathname:"/",search:"",hash:""},
      navigator:{userAgent:"node",language:"en-US",languages:["en-US"]},
      localStorage:{getItem:function(){return null;},setItem:noop,removeItem:noop,clear:noop,key:function(){return null;},length:0},
      sessionStorage:{getItem:function(){return null;},setItem:noop,removeItem:noop,clear:noop,key:function(){return null;},length:0},
      matchMedia:function(){return {matches:false,addEventListener:noop,removeEventListener:noop,addListener:noop,removeListener:noop};},
      requestAnimationFrame:function(cb){return setTimeout(cb,0);},cancelAnimationFrame:function(id){clearTimeout(id);},
      setTimeout:setTimeout,clearTimeout:clearTimeout,setInterval:setInterval,clearInterval:clearInterval,console:console
    };
  }
  globalThis.self=globalThis.self||globalThis.window;
  globalThis.navigator=globalThis.navigator||globalThis.window.navigator;
  var elStub={style:{},setAttribute:noop,getAttribute:function(){return null;},removeAttribute:noop,appendChild:noop,removeChild:noop,addEventListener:noop,removeEventListener:noop,classList:{add:noop,remove:noop,toggle:noop,contains:function(){return false;}}};
  if(typeof globalThis.window.document==="undefined"){
    globalThis.window.document={addEventListener:noop,removeEventListener:noop,createElement:function(){return Object.assign({},elStub);},documentElement:elStub,head:elStub,body:elStub,getElementsByTagName:function(){return [];},getElementById:function(){return null;},querySelector:function(){return null;},querySelectorAll:function(){return [];},cookie:""};
  }
  globalThis.document=globalThis.document||globalThis.window.document;
})();`;

// A monorepo package's tsconfig.json extends a base config that only exists after the monorepo's own install; esbuild
// warns once per package and falls back to its defaults, which is what every from-source build has done. Everything else
// is printed.
function reportWarnings(label, warnings) {
  const rest = warnings.filter((w) => !/Cannot find base config file/.test(w.text));
  for (const w of rest) console.warn(`[${label}] warning: ${w.text}${w.location ? ` (${w.location.file}:${w.location.line})` : ''}`);
}

// rollup and rollup-plugin-dts do not export their package.json, so read it from the install directly.
const pkgVersion = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, 'node_modules', name, 'package.json'), 'utf8')).version;

async function buildV2({ esbuild, sdkRoot, depsDir, fromSrc, stubPlugin, workspaceSourcePlugin, nostub, sdkPackage, adapterPrivateCopies = [] }) {
  const pkgDir = sdkPackage.dir;
  const srcDir = path.join(pkgDir, fromSrc ? 'src' : 'lib');
  const ext = fromSrc ? '.ts' : '.js';
  const common = {
    bundle: true,
    format: 'cjs',
    minify: true,
    legalComments: 'none',
    logLevel: 'silent',
    metafile: true,
    nodePaths: depsDir ? [path.resolve(depsDir, 'node_modules')] : [],
  };
  const wsPlugins = fromSrc ? [workspaceSourcePlugin(sdkRoot)] : [];

  const core = await esbuild.build({
    ...common,
    stdin: { contents: "export * from './hosted/bundleEntry';\n", resolveDir: srcDir, sourcefile: 'vendor-core-entry.js', loader: fromSrc ? 'ts' : 'js' },
    // The shape `npm run hosting` measures: browser platform and export conditions, ES2021.
    platform: 'browser',
    conditions: ['browser'],
    target: 'es2021',
    outfile: path.join(VENDOR, CORE_FILE),
    loader: { '.css': 'empty', '.scss': 'empty', '.svg': 'empty', '.png': 'empty', '.gif': 'empty' },
    // Redirect first, so the SDK's own shell-telemetry shim wins over the generic stub for that one package.
    plugins: [refuseNodeBuiltins(), hostedRedirects(pkgDir, fromSrc, sdkPackage.scope), lodashWithoutNodeUtil(), ...(nostub ? [] : [stubPlugin]), ...wsPlugins],
    banner: { js: COPYRIGHT },
  });

  const node = await esbuild.build({
    ...common,
    stdin: { contents: "export * from './node/index';\n", resolveDir: srcDir, sourcefile: 'vendor-node-entry.js', loader: fromSrc ? 'ts' : 'js' },
    platform: 'node',
    target: 'node18',
    outfile: path.join(VENDOR, NODE_FILE),
    // `loadNodeTypeScript` imports the compiler lazily; the plugin supplies its own, so it stays a runtime require.
    external: ['typescript'],
    plugins: [shareWithCore(srcDir, ext), ...wsPlugins],
    banner: { js: `${COPYRIGHT}\n${NODE_HOST_BOOTSTRAP}` },
  });

  reportWarnings('core', core.warnings);
  reportWarnings('node adapters', node.warnings);
  const coreLoads = moduleLoads(require('typescript'), fs.readFileSync(path.join(VENDOR, CORE_FILE), 'utf8'));
  if (coreLoads.length) {
    throw new Error(`the hosted core must load nothing, but it has: ${coreLoads.map((l) => `${l.kind} '${l.specifier}'`).join(', ')}`);
  }
  const coreModules = relInputs(core.metafile, srcDir);
  const privateCopies = new Set([...ADAPTER_PRIVATE_COPIES, ...adapterPrivateCopies]);
  const duplicated = [...relInputs(node.metafile, srcDir)]
    .filter((m) => coreModules.has(m) && !privateCopies.has(m));
  if (duplicated.length) {
    throw new Error(`the Node adapters would carry a second copy of core module(s): ${duplicated.join(', ')} — serve them from the core (SHARED_WITH_CORE), or, for a stateless module with no exported identity, name it with --adapter-private-copy`);
  }
  return { coreFile: path.join(VENDOR, CORE_FILE), nodeFile: path.join(VENDOR, NODE_FILE), coreMeta: core.metafile, nodeMeta: node.metafile };
}

// Hash the LF-normalised bytes, as build.js does for v1, so the recorded value is the same on every platform.
function fileRecord(file) {
  const normalised = Buffer.from(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'), 'utf8');
  return { sha256: require('node:crypto').createHash('sha256').update(normalised).digest('hex'), bytes: normalised.length };
}

async function run(options) {
  const { prov, allowUnreproducible, provenancePath } = options;
  // Read before anything is written: a commit whose table and catalog disagree refuses with the vendored files untouched.
  const codeList = enumerateCodes(options.codesTable, options.codesCatalog);
  const built = await buildV2(options);
  const dtsFile = await require('./build-dts.js').buildDts({ sdkRoot: options.sdkRoot, depsDir: options.depsDir, sdkName: options.sdkPackage.name });
  const files = {
    [CORE_FILE]: fileRecord(built.coreFile),
    [NODE_FILE]: fileRecord(built.nodeFile),
    [path.basename(dtsFile)]: fileRecord(dtsFile),
  };
  fs.writeFileSync(provenancePath, `${JSON.stringify({
    ...prov,
    allowUnreproducible: allowUnreproducible || undefined,
    typescriptVersion: pkgVersion('typescript'),
    rollupVersion: pkgVersion('rollup'),
    rollupPluginDtsVersion: pkgVersion('rollup-plugin-dts'),
    files,
  }, null, 2)}\n`);
  fs.mkdirSync(path.dirname(CODES_TABLE), { recursive: true });
  fs.writeFileSync(CODES_TABLE, codeListText(prov.commit, codeList));
  for (const [name, rec] of Object.entries(files)) console.log(`${name.padEnd(28)} ${String(rec.bytes).padStart(9)} bytes  ${rec.sha256}`);
  console.log(`  sdk commit : ${prov.commit || '(not a git checkout)'}`);
  console.log(`  provenance -> ${provenancePath}`);
  reportPinDifferences(codeList);
}

// The SDK's error-code table, read from the SOURCE of the commit being vendored (sdk-codes.js), so the engine's pinned copy and the
// bundle's `toSafeError` can be checked against every code the SDK has, not only the ones the plugin already knew. Where the table
// and its catalog sit in the checkout is the caller's to say (build.js --codes-table, --codes-catalog).
function enumerateCodes(tableFile, catalogDir) {
  if (!tableFile || !catalogDir) {
    throw new Error('--v2 needs --codes-table <the SDK\'s generated safe-error table .ts> and --codes-catalog <its error catalog folder>, so the code table is rebuilt with the bundle');
  }
  const { codes, findings } = enumerateSdkCodes({ tableFile, catalogDir, ts: require('typescript') });
  if (findings.length) {
    throw new Error(`the SDK's generated safe-error table and its catalog disagree, so which table this commit ships is not clear: ${
      findings.map((f) => `${f.code} (${f.finding})`).join(', ')}`);
  }
  return codes;
}

function codeListText(commit, codes) {
  return `${JSON.stringify({ sdkCommit: commit, codes }, null, 2)}\n`;
}

// The engine's pin is refreshed as its own reviewed change (`node sdk-codes.js --table … --catalog … --pin …` lists what to change),
// not by the build: a changed message or a new thrown code changes what a safe envelope says. So the build only names the differences.
function reportPinDifferences(codes) {
  const pinFile = path.resolve(__dirname, '..', '..', 'engine', 'sdk-safe-codes.json');
  const diffs = pinDifferences(pinnedProjection(codes), JSON.parse(fs.readFileSync(pinFile, 'utf8')));
  console.log(`  ${path.basename(CODES_TABLE)}: ${Object.keys(codes).length} codes; engine/sdk-safe-codes.json ${diffs.length ? `differs in ${diffs.length}:` : 'matches'}`);
  for (const d of diffs) console.log(`    ${d}`);
}

module.exports = { run, buildV2, moduleLoads, isBuiltin, CORE_FILE, NODE_FILE, CODES_TABLE, codeListText };
