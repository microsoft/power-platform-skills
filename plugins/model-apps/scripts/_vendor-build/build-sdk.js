/* The vendor build's SDK half (build.js): one SDK commit becomes three committed files.
 *
 *   ../vendor/cds-maker-sdk.v2.core.cjs   the HOSTED core: exactly the graph the SDK's own `npm run hosting` evaluates
 *                                         (its hosted bundle entry - the root entry's values and the `./dataverse` exports
 *                                         - with browser export conditions and the package redirects the SDK's hosting guide lists).
 *                                         CommonJS so `require` loads it, but it requires NOTHING: no Node built-in, no
 *                                         package. The same file is meant for the CLI skill, PCF and a hosted service.
 *   ../vendor/cds-maker-sdk.node.cjs      the Node adapters: the package's `./node` entry (the file-system workspace store
 *                                         and `loadNodeTypeScript`). Every class it shares with the core (SdkError and its
 *                                         subclasses) is `require`d from the core file, so there is one runtime identity and
 *                                         `instanceof` holds across the two files; no core module is copied into it.
 *   ../vendor/cds-maker-sdk.d.ts          one self-contained, comment-free declaration file for both (build-dts.js).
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
// The core keeps the name it was vendored under: the committed adapters `require` it by that name (twice, inside their bytes), so
// it changes only when a re-vendor rebuilds the adapters, and the rebuild must name it the same for --check to reproduce them.
const CORE_FILE = 'cds-maker-sdk.v2.core.cjs';
const NODE_FILE = 'cds-maker-sdk.node.cjs';
// The repository's model-apps evaluation tree, beside the plugin rather than in it: a test input, not something an install needs.
const CODES_TABLE = path.resolve(__dirname, '..', '..', '..', '..', 'evals', 'model-apps', 'sdk', 'cds-maker-sdk.codes.json');
const DTS_NAME = path.basename(require('./build-dts.js').DTS_FILE);
const { enumerateSdkCodes, pinnedProjection, pinDifferences, codeTableDifferences } = require('./sdk-codes.js');
const hosting = require('./hosting-steps.js');
const { scanCore } = require('./production-scan.js');
const { holdErrorNames, measureErrorNames, errorNameDifferences, recordOf } = require('./error-names.js');
const { recordingEsbuild, compilerEvidence, evidenceDifferences } = require('./compiler-evidence.js');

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

// The SDK's hosted redirects, and its other hosting steps, are the SDK's own esbuild plugins, applied by hosting-steps.js.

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
 * one): `require(x)`, `<anything>.require(x)`, `import(x)` and static `import`/`export ... from`.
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
 * Vendored build of the Maker SDK (v2). Generated - do not edit by hand;
 * rebuild via scripts/_vendor-build/build.js --v2.
 */`;

// The Node file has the same banner and nothing else before its code: with the SDK's hosting steps the core loads in a bare
// realm, so no host bootstrap is prepended and requiring either file installs nothing on the process.

// A monorepo package's tsconfig.json extends a base config that only exists after the monorepo's own install; esbuild
// warns once per package and falls back to its defaults, which is what every from-source build has done. Everything else
// is printed.
function reportWarnings(label, warnings) {
  const rest = warnings.filter((w) => !/Cannot find base config file/.test(w.text));
  for (const w of rest) console.warn(`[${label}] warning: ${w.text}${w.location ? ` (${w.location.file}:${w.location.line})` : ''}`);
}

// rollup and rollup-plugin-dts do not export their package.json, so read it from the install directly.
const pkgVersion = (name) => JSON.parse(fs.readFileSync(path.join(__dirname, 'node_modules', name, 'package.json'), 'utf8')).version;

// The digest of a list of named texts, one "<name>\t<sha256>" line each: what the provenance records of the SDK's step scripts.
const sha256 = (text) => require('node:crypto').createHash('sha256').update(text).digest('hex');
const digestOf = (entries) => sha256(entries.map(([name, text]) => `${name}\t${sha256(text.replace(/\r\n/g, '\n'))}`).join('\n'));

/**
 * Builds the core and the Node adapters, and holds them to every build-time guard before anything is written:
 *   - the SDK's hosting steps are registered, all of them, in its inventory's order (hosting-steps.js registrationDifferences),
 *     a redirected package resolves only to the SDK's shim, and the steps ran on this folder's pinned ESLint;
 *   - no bundled input comes from this folder's own tool install;
 *   - every SDK error constructor keeps the spelling the previous core gave it (error-names.js), measured in a bare realm;
 *   - the shipped core reads no free name but the allowed ones (production-scan.js);
 *   - the core loads nothing, and the adapters carry no second copy of a core module.
 * The core's source map is made for these checks and held in memory; it is never written.
 * @param {{ errorNames: object }} options errorNames: the recorded spellings ({ digest -> { spelling, ... } }, the provenance's
 *   errorConstructorNames)
 * @returns {{ coreFile, nodeFile, coreMeta, nodeMeta, coreMap, hostingSteps: object, errorNames: object, evidence: object }}
 */
async function buildSdk({ esbuild, sdkRoot, depsDir, fromSrc, stubPlugin, workspaceSourcePlugin, nostub, sdkPackage, adapterPrivateCopies = [], outDir = VENDOR, errorNames }) {
  if (!fromSrc) throw new Error('the hosting steps apply to a from-source build (--from-src): they answer the SDK\'s built files with its sources');
  const ts = require('typescript');
  const pkgDir = sdkPackage.dir;
  const srcDir = path.join(pkgDir, 'src');
  const ext = '.ts';
  const sdkRoots = [sdkRoot];
  const common = {
    bundle: true,
    format: 'cjs',
    minify: true,
    legalComments: 'none',
    logLevel: 'silent',
    metafile: true,
    nodePaths: depsDir ? [path.resolve(depsDir, 'node_modules')] : [],
  };
  const wsPlugins = [workspaceSourcePlugin(sdkRoot)];
  const steps = hosting.hostingSteps({ esbuild, ts, pkgDir });
  const step = (factory) => (steps.steps.find((s) => s.factory === factory) || {}).plugin;
  // What esbuild was actually handed, read from inside the build rather than from the array below.
  let registered = null;
  const recordRegistration = { name: 'record-registration', setup(build) { registered = build.initialOptions.plugins.map((p) => p.name); } };
  // The SDK's redirect first, so its shim wins over the generic stub for the redirected package; the source adapter before the
  // host-globals step, so a TypeScript module is bound by the step's own binder; the steps in the inventory's order.
  const corePlugins = [
    refuseNodeBuiltins(), step('hostedRedirectPlugin'), lodashWithoutNodeUtil(), ...(nostub ? [] : [stubPlugin]), ...wsPlugins,
    step('unbundledSeamPlugin'), steps.source, step('hostGlobalsPlugin'), step('loadTimeTimerPlugin'), step('designerUuidPlugin'),
    recordRegistration,
  ].filter(Boolean);
  const recording = recordingEsbuild(esbuild, { write: false, sourcemap: 'external' });

  const core = await recording.esbuild.build({
    ...common,
    stdin: { contents: "export * from './hosted/bundleEntry';\n", resolveDir: srcDir, sourcefile: 'vendor-core-entry.js', loader: 'ts' },
    // The shape the SDK's hosted build measures: browser platform and export conditions, ES2021.
    platform: 'browser',
    conditions: ['browser'],
    target: 'es2021',
    outfile: path.join(outDir, CORE_FILE),
    loader: { '.css': 'empty', '.scss': 'empty', '.svg': 'empty', '.png': 'empty', '.gif': 'empty' },
    plugins: corePlugins,
    banner: { js: COPYRIGHT },
  });

  const node = await recording.esbuild.build({
    ...common,
    stdin: { contents: "export * from './node/index';\n", resolveDir: srcDir, sourcefile: 'vendor-node-entry.js', loader: 'ts' },
    platform: 'node',
    target: 'node18',
    outfile: path.join(outDir, NODE_FILE),
    // `loadNodeTypeScript` imports the compiler lazily; the plugin supplies its own, so it stays a runtime require.
    external: ['typescript'],
    plugins: [shareWithCore(srcDir, ext), ...wsPlugins],
    banner: { js: COPYRIGHT },
  });

  reportWarnings('core', core.warnings);
  reportWarnings('node adapters', node.warnings);
  const output = (result, name) => {
    const file = result.outputFiles.find((f) => path.basename(f.path) === name);
    if (!file) throw new Error(`the build wrote no ${name}`);
    return file.text;
  };
  const problems = [
    ...hosting.registrationDifferences(steps.inventory, steps.stepNames, registered || []),
    ...hosting.redirectDifferences(core.metafile, steps.redirects, process.cwd()),
    ...hosting.toolProblems(),
    ...[...hosting.toolInputs(core.metafile, process.cwd()), ...hosting.toolInputs(node.metafile, process.cwd())]
      .map((input) => `${input} was bundled from this build's own tool install, not from --deps`),
  ];
  if (problems.length) throw new Error(`the SDK's hosting steps are not applied as its hosted build applies them:\n  ${problems.join('\n  ')}`);

  const coreMap = JSON.parse(output(core, `${CORE_FILE}.map`));
  if (!errorNames || !Object.keys(errorNames).length) {
    throw new Error('no recorded error constructor spellings: build with --prior <a checkout of the build being replaced>, or from a provenance that records them');
  }
  const held = holdErrorNames(ts, output(core, CORE_FILE), coreMap, errorNames, { sdkRoots });
  if (held.refusals.length) throw new Error(`the SDK's error constructors cannot keep their recorded spellings:\n  ${held.refusals.join('\n  ')}`);
  // Measured in a bare realm: a core built with the hosting steps needs nothing to load.
  const measured = measureErrorNames(ts, held.code, coreMap, { sdkRoots, mapped: held.mapped, realmGlobals: {} });
  if (measured.refusals.length) throw new Error(`the SDK's error constructors cannot be measured:\n  ${measured.refusals.join('\n  ')}`);
  const nameDiffs = errorNameDifferences(errorNames, measured.names);
  if (nameDiffs.length) throw new Error(`an SDK error constructor's name differs from the recorded one:\n  ${nameDiffs.join('\n  ')}`);

  const scan = scanCore({ code: held.code, map: coreMap, options: recording.builds[0].options, sdkRoots, mapped: held.mapped });
  if (scan.problems.length) throw new Error(`the shipped core reads a free name it may not:\n  ${scan.problems.join('\n  ')}`);

  const coreLoads = moduleLoads(ts, held.code);
  if (coreLoads.length) {
    throw new Error(`the hosted core must load nothing, but it has: ${coreLoads.map((l) => `${l.kind} '${l.specifier}'`).join(', ')}`);
  }
  const coreModules = relInputs(core.metafile, srcDir);
  const privateCopies = new Set([...ADAPTER_PRIVATE_COPIES, ...adapterPrivateCopies]);
  const duplicated = [...relInputs(node.metafile, srcDir)]
    .filter((m) => coreModules.has(m) && !privateCopies.has(m));
  if (duplicated.length) {
    throw new Error(`the Node adapters would carry a second copy of core module(s): ${duplicated.join(', ')} - serve them from the core (SHARED_WITH_CORE), or, for a stateless module with no exported identity, name it with --adapter-private-copy`);
  }
  const evidence = compilerEvidence({
    esbuild, core: recording.builds[0], node: recording.builds[1], cwd: process.cwd(), sdkRoots, typescriptSha256: vendoredTypescriptSha256(VENDOR),
  });

  fs.writeFileSync(path.join(outDir, CORE_FILE), held.code);
  fs.writeFileSync(path.join(outDir, NODE_FILE), output(node, NODE_FILE));
  return {
    coreFile: path.join(outDir, CORE_FILE),
    nodeFile: path.join(outDir, NODE_FILE),
    coreMeta: core.metafile,
    nodeMeta: node.metafile,
    coreMap,
    hostingSteps: {
      factories: steps.inventory.factories.map((f) => f.factory),
      inventorySha256: digestOf([['inventory', steps.inventoryText]]),
      stepFilesSha256: digestOf(steps.stepFiles),
    },
    errorNames: recordOf(measured.names),
    evidence,
  };
}

// The TypeScript compiler the plugin vendors, by the hash its provenance records: the adapters load it to compile a page.
const vendoredTypescriptSha256 = (vendorDir) => JSON.parse(fs.readFileSync(path.join(vendorDir, 'typescript', 'PROVENANCE.json'), 'utf8')).minified.sha256;

// Hash the LF-normalised bytes, so the recorded value is the same on every platform.
function fileRecord(file) {
  return textRecord(fs.readFileSync(file, 'utf8'));
}

function textRecord(text) {
  const normalised = Buffer.from(text.replace(/\r\n/g, '\n'), 'utf8');
  return { sha256: require('node:crypto').createHash('sha256').update(normalised).digest('hex'), bytes: normalised.length };
}

// The record of a file without its leading `/*! ... */` banner (COPYRIGHT above), so a check can tell a rebuild that differs only in the
// banner - whose wording this repository changes without a rebuild - from one whose code differs. A plain `/* ... */` is not a banner.
function bodyRecord(text) {
  return textRecord(text.replace(/\r\n/g, '\n').replace(/^\/\*![\s\S]*?\*\/\n?/, ''));
}

/**
 * Every way a rebuild differs from what is committed, one line each: the commit, each file (and whether it is the same past its banner),
 * then each code-table difference (sdk-codes.js codeTableDifferences). Empty when the rebuild reproduces the committed files.
 * @param {{ provenance: { commit: string, files: object }, bodies: object, codes: object, onDisk?: object }} recorded the committed
 *   cds-maker-sdk.provenance.json, the bodyRecord of each committed file, the committed code table, and (optional) the fileRecord of each committed
 *   file, held to its PROVENANCE record: a vendored file edited without a rebuild is a difference even when the rebuild matches the record
 * @param {{ provenance: object, bodies: object, codes: object }} built the same three for the rebuild
 */
function checkDifferences(recorded, built) {
  const out = [];
  if (recorded.provenance.commit !== built.provenance.commit) out.push(`commit: recorded ${recorded.provenance.commit}, built ${built.provenance.commit}`);
  const a = recorded.provenance.files || {};
  const b = built.provenance.files || {};
  const show = (r) => (r ? `${r.sha256} (${r.bytes} bytes)` : 'nothing');
  if (recorded.onDisk) {
    for (const name of Object.keys(a).sort()) {
      const disk = recorded.onDisk[name];
      if (!disk || disk.sha256 !== a[name].sha256 || disk.bytes !== a[name].bytes) {
        out.push(`${name}: the committed file is ${show(disk)}, cds-maker-sdk.provenance.json records ${show(a[name])}`);
      }
    }
  }
  for (const name of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    if (a[name] && b[name] && a[name].sha256 === b[name].sha256 && a[name].bytes === b[name].bytes) continue;
    const ra = recorded.bodies[name];
    const rb = built.bodies[name];
    const past = ra && rb && ra.sha256 === rb.sha256 ? 'the same without the leading banner comment' : 'it differs past the leading banner comment too';
    out.push(`${name}: recorded ${show(a[name])}, built ${show(b[name])}; ${past}`);
  }
  // What the build records beside the files (digests only): its hosting steps, its compile evidence, its error constructors'
  // spellings and its identity aliases. A rebuild whose steps or compile differ is not the committed build even if bytes agree.
  for (const field of RECORDED_FIELDS) {
    if (stableJson(recorded.provenance[field]) !== stableJson(built.provenance[field])) out.push(`${field}: the rebuild records another value than cds-maker-sdk.provenance.json`);
  }
  return [...out, ...codeTableDifferences(recorded.codes, built.codes).map((d) => `codes: ${d}`)];
}

const RECORDED_FIELDS = ['hostingSteps', 'compilerEvidence', 'errorConstructorNames', 'identityAliases'];
const stableJson = (value) => JSON.stringify(value, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));

const bodiesOf = (dir, names) => Object.fromEntries(names.filter((n) => fs.existsSync(path.join(dir, n)))
  .map((n) => [n, bodyRecord(fs.readFileSync(path.join(dir, n), 'utf8'))]));

/**
 * Builds the three files, their cds-maker-sdk.provenance.json and the code table. By default into vendor/ and CODES_TABLE; with `outDir`, all of
 * them into that folder instead (`codesFile` beside them), and nothing in the repository changes. With `check`, the result is then
 * compared with the committed files (checkDifferences) and returned as `differences`.
 */
async function run(options) {
  const { prov, allowUnreproducible, provenancePath, outDir = VENDOR, codesFile = CODES_TABLE, check = false, prior: priorCheckout = null } = options;
  // Read before anything is written: a commit whose table and catalog disagree refuses with the vendored files untouched.
  const codeList = enumerateCodes(options.codesTable, options.codesCatalog);
  // A build that replaces the vendored files changes the page compiler's identity, so it must say what it replaces: the build's
  // error constructors keep that build's spellings, and its identity is recorded as an alias (prior-build.js).
  if (!priorCheckout && path.resolve(outDir) === path.resolve(VENDOR)) {
    throw new Error('a build that writes vendor/ needs --prior <a checkout of the build it replaces, with its _vendor-build install>');
  }
  const committedPath = path.join(VENDOR, 'cds-maker-sdk.provenance.json');
  const committed = fs.existsSync(committedPath) ? JSON.parse(fs.readFileSync(committedPath, 'utf8')) : {};
  let prior = null;
  if (priorCheckout) {
    prior = await require('./prior-build.js').buildPrior({ ...options, checkout: priorCheckout, outDir: options.priorOutDir });
    console.log(`prior build reproduced from ${priorCheckout}: core ${prior.identity.sdkCoreSha256}`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const errorNames = prior ? recordOf(prior.errorNames) : committed.errorConstructorNames;
  const built = await buildSdk({ ...options, outDir, errorNames });
  const dtsFile = await require('./build-dts.js').buildDts({
    sdkRoot: options.sdkRoot, depsDir: options.depsDir, sdkName: options.sdkPackage.name, outFile: path.join(outDir, DTS_NAME),
  });
  const files = {
    [CORE_FILE]: fileRecord(built.coreFile),
    [NODE_FILE]: fileRecord(built.nodeFile),
    [path.basename(dtsFile)]: fileRecord(dtsFile),
  };
  let identityAliases = committed.identityAliases || [];
  if (prior) {
    const sameFiles = prior.identity.sdkCoreSha256 === files[CORE_FILE].sha256 && prior.identity.sdkNodeSha256 === files[NODE_FILE].sha256;
    const differs = evidenceDifferences(prior.evidence, built.evidence);
    const equivalent = differs.length === 0;
    console.log(`  page compile vs the prior build: ${equivalent ? 'equivalent' : `NOT equivalent (${differs.join(', ')})`}`);
    // An alias of an alias is equivalent only when both steps are.
    identityAliases = sameFiles ? prior.identityAliases : [
      { ...prior.identity, equivalent, evidence: prior.evidence },
      ...prior.identityAliases.map((alias) => ({ ...alias, equivalent: alias.equivalent === true && equivalent })),
    ];
  }
  const provenance = {
    ...prov,
    allowUnreproducible: allowUnreproducible || undefined,
    typescriptVersion: pkgVersion('typescript'),
    rollupVersion: pkgVersion('rollup'),
    rollupPluginDtsVersion: pkgVersion('rollup-plugin-dts'),
    eslintVersion: pkgVersion('eslint'),
    hostingSteps: built.hostingSteps,
    compilerEvidence: built.evidence,
    errorConstructorNames: built.errorNames,
    identityAliases,
    files,
  };
  fs.writeFileSync(provenancePath, `${JSON.stringify(provenance, null, 2)}\n`);
  fs.mkdirSync(path.dirname(codesFile), { recursive: true });
  fs.writeFileSync(codesFile, codeListText(prov.commit, codeList));
  for (const [name, rec] of Object.entries(files)) console.log(`${name.padEnd(28)} ${String(rec.bytes).padStart(9)} bytes  ${rec.sha256}`);
  console.log(`  sdk commit : ${prov.commit || '(not a git checkout)'}`);
  console.log(`  provenance -> ${provenancePath}`);
  reportPinDifferences(codeList);
  if (!check) return { differences: null };
  const names = Object.keys(files);
  const differences = checkDifferences({
    provenance: JSON.parse(fs.readFileSync(path.join(VENDOR, 'cds-maker-sdk.provenance.json'), 'utf8')),
    bodies: bodiesOf(VENDOR, names),
    codes: JSON.parse(fs.readFileSync(CODES_TABLE, 'utf8')),
    onDisk: Object.fromEntries(names.filter((n) => fs.existsSync(path.join(VENDOR, n))).map((n) => [n, fileRecord(path.join(VENDOR, n))])),
  }, { provenance, bodies: bodiesOf(outDir, names), codes: { sdkCommit: prov.commit, codes: codeList } });
  console.log(`check against the committed files: ${differences.length ? `${differences.length} difference(s)` : 'identical'}`);
  for (const d of differences) console.log(`  ${d}`);
  return { differences };
}

// The SDK's error-code table, read from the SOURCE of the commit being vendored (sdk-codes.js), so the engine's pinned copy and the
// bundle's `toSafeError` can be checked against every code the SDK has, not only the ones the plugin already knew. Where the table
// and its catalog sit in the checkout is the caller's to say (build.js --codes-table, --codes-catalog).
function enumerateCodes(tableFile, catalogDir) {
  if (!tableFile || !catalogDir) {
    throw new Error('the build needs --codes-table <the SDK\'s generated safe-error table .ts> and --codes-catalog <its error catalog folder>, so the code table is rebuilt with the bundle');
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

// The engine's pin is refreshed as its own reviewed change (`node sdk-codes.js --table ... --catalog ... --pin ...` lists what to change),
// not by the build: a changed message or a new thrown code changes what a safe envelope says. So the build only names the differences.
function reportPinDifferences(codes) {
  const pinFile = path.resolve(__dirname, '..', '..', 'engine', 'sdk-safe-codes.json');
  const diffs = pinDifferences(pinnedProjection(codes), JSON.parse(fs.readFileSync(pinFile, 'utf8')));
  console.log(`  ${path.basename(CODES_TABLE)}: ${Object.keys(codes).length} codes; engine/sdk-safe-codes.json ${diffs.length ? `differs in ${diffs.length}:` : 'matches'}`);
  for (const d of diffs) console.log(`    ${d}`);
}

module.exports = { run, buildSdk, moduleLoads, isBuiltin, checkDifferences, bodyRecord, CORE_FILE, NODE_FILE, CODES_TABLE, codeListText };
