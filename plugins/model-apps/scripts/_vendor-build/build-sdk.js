/* The vendor build's SDK half (build.js): one SDK commit becomes three committed files and their third-party notices.
 *
 *   ../vendor/cds-maker-sdk.core.cjs   the HOSTED core: exactly the graph the SDK's own `npm run hosting` evaluates
 *                                         (its hosted bundle entry - the root entry's values and the `./dataverse` exports
 *                                         - with browser export conditions and the package redirects the SDK's hosting guide lists).
 *                                         CommonJS so `require` loads it, but it requires NOTHING: no Node built-in, no
 *                                         package. The same file is meant for the CLI skill, PCF and a hosted service.
 *   ../vendor/cds-maker-sdk.node.cjs      the Node adapters: the package's `./node` entry (the file-system workspace store
 *                                         and `loadNodeTypeScript`). Every class it shares with the core (SdkError and its
 *                                         subclasses) is `require`d from the core file, so there is one runtime identity and
 *                                         `instanceof` holds across the two files; no core module is copied into it.
 *   ../vendor/cds-maker-sdk.d.ts          one self-contained, comment-free declaration file for both (build-dts.js).
 *   ../vendor/cds-maker-sdk.notices.txt   the license text of every third-party package bundled into them (notices.js).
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
const CORE_FILE = 'cds-maker-sdk.core.cjs';
const NODE_FILE = 'cds-maker-sdk.node.cjs';
const NOTICES_FILE = 'cds-maker-sdk.notices.txt';
// The repository's model-apps evaluation tree, beside the plugin rather than in it: a test input, not something an install needs.
const CODES_TABLE = path.resolve(__dirname, '..', '..', '..', '..', 'evals', 'model-apps', 'sdk', 'cds-maker-sdk.codes.json');
const DTS_NAME = path.basename(require('./build-dts.js').DTS_FILE);
const { enumerateSdkCodes, pinnedProjection, pinDifferences, codeTableDifferences } = require('./sdk-codes.js');
const hosting = require('./hosting-steps.js');
const { scanCore, resolveRoles } = require('./production-scan.js');
const { holdErrorNames, measureErrorNames, errorNameDifferences, recordOf } = require('./error-names.js');
const { bundledPackages, noticesText, noticesRecord } = require('./notices.js');
const { recordingEsbuild, compilerEvidence, evidenceDifferences, vendoredTypescript, identityAliasesFrom } = require('./compiler-evidence.js');
// The PCF plugin's byte copies of the core, its notices and its provenance (scripts/validate-plugin-copies.js holds them to these): written by the
// same build, so one command refreshes every copy, and a check names a copy that is not the build's.
const PCF_VENDOR = path.resolve(__dirname, '..', '..', '..', 'pcf', 'scripts', 'vendor');
const PCF_COPIES = [CORE_FILE, NOTICES_FILE, 'cds-maker-sdk.provenance.json'];
// The engine's pin of the SDK's safe codes (sdk-codes.js pinnedProjection of the code table), refreshed by the same build.
const PIN_FILE = path.resolve(__dirname, '..', '..', 'engine', 'sdk-safe-codes.json');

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
// two graphs share fails the build: the adapters may privately copy only explicitly allowed modules; shared runtime identities
// come from the core. A later SDK commit's adapters may reach a further such module; the maintainer who has read it names it
// with `--adapter-private-copy <module>` (build.js) for that build. Both name a module by its file name alone, never a path, so
// neither this file nor the runbook carries one commit's module layout, and resolvePrivateCopies finds each in the build's inputs.
// The built-in name may match nothing (an SDK commit whose adapters do not reach it); an operand must match exactly one module.
const ADAPTER_PRIVATE_COPIES = ['retryTransientIo'];

/**
 * The modules the adapters may privately copy, resolved from the build's own inputs: each name to the one module the core and the
 * adapters both bundle under that file name (`hostCapabilities` -> the shared module whose file is `hostCapabilities.ts`).
 * Refused: a name that is a path, and a name that matches more than one shared module; an operand (not the built-in list) that
 * matches none. An operand that allowed nothing, or a module other than the one the maintainer read, would make the guard below
 * pass on a guess.
 * @param {string[]} operands the --adapter-private-copy values
 * @param {Set<string>} shared the modules both graphs bundle, relative to the package's source folder without extension
 * @returns {Set<string>}
 */
function resolvePrivateCopies(operands, shared, builtIn = ADAPTER_PRIVATE_COPIES) {
  const out = new Set();
  const problems = [];
  const resolve = (name, required) => {
    if (typeof name !== 'string' || !/^[A-Za-z0-9_.-]+$/.test(name)) {
      problems.push(`--adapter-private-copy ${JSON.stringify(name)}: name a module by its file name, not a path`);
      return;
    }
    const matches = [...shared].filter((m) => m.split('/').pop() === name).sort();
    if (matches.length > 1) problems.push(`--adapter-private-copy ${name} is ambiguous: the core and the adapters share ${matches.length} modules of that name (${matches.join(', ')})`);
    else if (matches.length === 1) out.add(matches[0]);
    else if (required) problems.push(`--adapter-private-copy ${name} names no module the core and the adapters both bundle`);
  };
  for (const name of builtIn) resolve(name, false);
  for (const name of operands) resolve(name, true);
  if (problems.length) throw new Error(`the adapters' private copies cannot be resolved:\n  ${problems.join('\n  ')}`);
  return out;
}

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
 * Vendored build of the Maker SDK. Generated - do not edit by hand;
 * rebuild via scripts/_vendor-build/build.js.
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
 *   - the core loads nothing, and the adapters may privately copy only explicitly allowed modules; shared runtime identities come from the core.
 * The core's source map is made for these checks and held in memory; it is never written.
 * @param {{ errorNames: object }} options errorNames: the newest shipped build's error-constructor record ({ digest -> { spelling,
 *   instanceName, instanceConstructorName } }, shipped-builds.js), which this build's measured names must equal
 * @returns {{ coreFile, nodeFile, noticesFile, bundledPackages: object, coreMeta, nodeMeta, coreMap, hostingSteps: object, errorNames: object, evidence: object }}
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
  const steps = hosting.hostingSteps({ esbuild, pkgDir });
  const step = (factory) => (steps.steps.find((s) => s.factory === factory) || {}).plugin;
  // What esbuild was actually handed, read from inside the build rather than from the array below.
  let registered = null;
  const recordRegistration = { name: 'record-registration', setup(build) { registered = hosting.registeredSteps(steps, build.initialOptions.plugins.map((p) => recording.pluginOf(p))); } };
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
    throw new Error('no recorded error constructor spellings: the newest shipped build\'s record (shipped-builds.js) gives them');
  }
  const held = holdErrorNames(ts, output(core, CORE_FILE), coreMap, errorNames, { sdkRoots });
  if (held.refusals.length) throw new Error(`the SDK's error constructors cannot keep their recorded spellings:\n  ${held.refusals.join('\n  ')}`);
  // Measured in a bare realm: a core built with the hosting steps needs nothing to load.
  const measured = measureErrorNames(ts, held.code, coreMap, { sdkRoots, mapped: held.mapped, realmGlobals: {} });
  if (measured.refusals.length) throw new Error(`the SDK's error constructors cannot be measured:\n  ${measured.refusals.join('\n  ')}`);
  const nameDiffs = errorNameDifferences(errorNames, measured.names);
  if (nameDiffs.length) throw new Error(`an SDK error constructor's name differs from the recorded one:\n  ${nameDiffs.join('\n  ')}`);

  const roles = resolveRoles(coreMap, { sdkRoots });
  const scan = scanCore({ code: held.code, map: coreMap, options: recording.builds[0].options, sdkRoots, mapped: held.mapped, roles });
  if (scan.problems.length) throw new Error(`the shipped core reads a free name it may not:\n  ${scan.problems.join('\n  ')}`);

  const coreLoads = moduleLoads(ts, held.code);
  if (coreLoads.length) {
    throw new Error(`the hosted core must load nothing, but it has: ${coreLoads.map((l) => `${l.kind} '${l.specifier}'`).join(', ')}`);
  }
  const coreModules = relInputs(core.metafile, srcDir);
  const shared = new Set([...relInputs(node.metafile, srcDir)].filter((m) => coreModules.has(m)));
  const privateCopies = resolvePrivateCopies(adapterPrivateCopies, shared);
  const duplicated = [...shared].filter((m) => !privateCopies.has(m));
  if (duplicated.length) {
    throw new Error(`the Node adapters would carry their own copy of core module(s): ${duplicated.join(', ')} - the adapters may privately copy only explicitly allowed modules; shared runtime identities come from the core. Serve them from the core (SHARED_WITH_CORE), or, for a stateless module with no exported identity, name it by its file name with --adapter-private-copy <name>`);
  }
  const packages = bundledPackages([core.metafile, node.metafile], process.cwd());
  const { version: typescriptVersion, sha256: typescriptSha256 } = vendoredTypescript(VENDOR);
  fs.writeFileSync(path.join(outDir, CORE_FILE), held.code);
  fs.writeFileSync(path.join(outDir, NODE_FILE), output(node, NODE_FILE));
  fs.writeFileSync(path.join(outDir, NOTICES_FILE), noticesText(packages));
  // The evidence is the raw bytes of the files exactly as written (read back, so nothing between the write and the hash can differ).
  const evidence = compilerEvidence({
    core: fs.readFileSync(path.join(outDir, CORE_FILE)), node: fs.readFileSync(path.join(outDir, NODE_FILE)), typescriptSha256, typescriptVersion,
  });
  return {
    coreFile: path.join(outDir, CORE_FILE),
    nodeFile: path.join(outDir, NODE_FILE),
    noticesFile: path.join(outDir, NOTICES_FILE),
    bundledPackages: noticesRecord(packages),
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
    typescriptSha256,
  };
}

// The committed files the build hashes as TEXT, with CRLF folded to LF: only the git-text JSON it writes, which a Windows checkout
// (core.autocrlf) rewrites to CRLF, so the same commit must record the same value on every platform. Every other file it records or
// compares - the vendored SDK files, which vendor/.gitattributes marks `-text` (git stores and checks them out verbatim), and
// the PCF plugin's copy of the core - is hashed by its RAW bytes: a CRLF conversion, a byte-order mark or a lost final newline is a
// different file, and a check that folded line endings would accept it. The default is raw, so a file added later is byte-exact
// unless it is named here.
const LF_TEXT = new Set(['cds-maker-sdk.provenance.json']);
const sha256Of = (bytes) => require('node:crypto').createHash('sha256').update(bytes).digest('hex');

function fileRecord(file) {
  const bytes = fs.readFileSync(file);
  return LF_TEXT.has(path.basename(file)) ? textRecord(bytes.toString('utf8')) : { sha256: sha256Of(bytes), bytes: bytes.length };
}

function textRecord(text) {
  const normalised = Buffer.from(text.replace(/\r\n/g, '\n'), 'utf8');
  return { sha256: sha256Of(normalised), bytes: normalised.length };
}

// The record of a byte-exact file without its leading `/*! ... */` banner (COPYRIGHT above), so a check can tell a rebuild that
// differs only in the banner - whose wording this repository changes without a rebuild - from one whose code differs. A plain
// `/* ... */` is not a banner. The rest is hashed raw, as fileRecord hashes the whole file (latin1 maps each byte to one character and
// back, so no byte is changed by the round trip).
function bodyRecord(content) {
  const raw = Buffer.isBuffer(content) ? content.toString('latin1') : Buffer.from(content, 'utf8').toString('latin1');
  const body = Buffer.from(raw.replace(/^\/\*![\s\S]*?\*\/(?:\r?\n)?/, ''), 'latin1');
  return { sha256: sha256Of(body), bytes: body.length };
}

/**
 * Every way a rebuild differs from what is committed, one line each. Fail closed: every committed artifact the build owns is compared,
 * and one that is missing, unreadable, not JSON or of the wrong shape is a difference, never a skipped comparison.
 *   - the provenance: every field, as the rebuild records it, except `builtAt` (the time of the run, which only has to be a time); the
 *     `files` table file by file (and whether each differs past its banner);
 *   - the committed vendored files, each held to the record the committed provenance keeps for it;
 *   - the PCF plugin's copies (PCF_COPIES), each held to the vendored file it copies;
 *   - the engine's pin (PIN_FILE) and the code table (CODES_TABLE), each held to the TEXT the rebuild writes for it, with the
 *     per-code lines (sdk-codes.js pinDifferences, codeTableDifferences) when the committed file is a JSON table.
 * @param {{ provenance: object|null, bodies: object, codesText: string|null, onDisk: object, pcf: object, pinText: string|null }} recorded
 *   the committed cds-maker-sdk.provenance.json (null when missing or not JSON), the bodyRecord of each committed file, the committed code
 *   table's text, the fileRecord of each committed vendored file (a missing file is absent), the fileRecord of each PCF copy (likewise),
 *   and the committed pin's text (null when missing)
 * @param {{ provenance: object, bodies: object, codes: object, pcf: object, pin: object }} built the same for the rebuild (codes: the
 *   table as written; pcf: the fileRecord of each vendored file a copy copies; pin: the pinnedProjection of its code table)
 */
function checkDifferences(recorded, built) {
  const out = [];
  const show = (r) => (isFileRecord(r) ? `${r.sha256} (${r.bytes} bytes)` : 'nothing');
  const same = (r1, r2) => isFileRecord(r1) && isFileRecord(r2) && r1.sha256 === r2.sha256 && r1.bytes === r2.bytes;
  const committed = isTable(recorded.provenance) ? recorded.provenance : null;
  if (!committed) out.push('cds-maker-sdk.provenance.json: the committed record is missing or not a JSON object');
  const rp = committed || {};
  if (rp.commit !== built.provenance.commit) out.push(`commit: recorded ${rp.commit}, built ${built.provenance.commit}`);
  const a = isTable(rp.files) ? rp.files : {};
  const b = built.provenance.files;
  const names = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  const disk = isTable(recorded.onDisk) ? recorded.onDisk : {};
  for (const name of names) {
    if (!same(disk[name], a[name])) out.push(`${name}: the committed file is ${show(disk[name])}, cds-maker-sdk.provenance.json records ${show(a[name])}`);
  }
  for (const name of names) {
    if (same(a[name], b[name])) continue;
    const [ra, rb] = [recorded.bodies[name], built.bodies[name]];
    const past = same(ra, rb) ? 'the same without the leading banner comment' : 'it differs past the leading banner comment too';
    out.push(`${name}: recorded ${show(a[name])}, built ${show(b[name])}; ${past}`);
  }
  // Every other field the build records (its tool versions, its SDK package's state, its hosting steps, its compile evidence, its error
  // constructors' spellings, its identity aliases): a rebuild that records another value is not the committed build even if bytes agree.
  for (const field of [...new Set([...Object.keys(rp), ...Object.keys(built.provenance)])].sort()) {
    if (field === 'commit' || field === 'files') continue;
    if (field === 'builtAt') {
      if (typeof rp.builtAt !== 'string' || Number.isNaN(Date.parse(rp.builtAt))) out.push('builtAt: cds-maker-sdk.provenance.json records no time');
      continue;
    }
    if (stableJson(rp[field]) !== stableJson(built.provenance[field])) out.push(`${field}: the rebuild records another value than cds-maker-sdk.provenance.json`);
  }
  // The PCF plugin's copies: each held to the vendored file it copies (whose own bytes and provenance are held to the rebuild above): a
  // provenance's `builtAt` is the build's time, so a copy can never equal a fresh rebuild's provenance byte for byte.
  const pcf = isTable(recorded.pcf) ? recorded.pcf : {};
  for (const name of [...new Set([...PCF_COPIES, ...Object.keys(pcf), ...Object.keys(built.pcf)])].sort()) {
    if (!same(pcf[name], built.pcf[name])) out.push(`pcf ${name}: the committed copy is ${show(pcf[name])}, the vendored file is ${show(built.pcf[name])}`);
  }
  out.push(...textDifferences('pin', recorded.pinText, pinText(built.pin), (pinned) => pinDifferences(built.pin, pinned)));
  out.push(...textDifferences('codes', recorded.codesText, codeListText(built.codes.sdkCommit, built.codes.codes), (table) => (isTable(table.codes)
    ? codeTableDifferences(table, built.codes) : ['the committed code table has no table of codes'])));
  return out;
}

// A committed JSON file the build writes, held to the text the rebuild writes for it (line endings aside): when they differ, the
// per-entry lines `detail` gives for a committed JSON table, or one line saying the file is missing, not JSON or not a table, or
// (when it is the same table) that only its text differs.
function textDifferences(label, committedText, builtText, detail) {
  if (typeof committedText === 'string' && committedText.replace(/\r\n/g, '\n') === builtText) return [];
  let parsed;
  try { parsed = typeof committedText === 'string' ? JSON.parse(committedText) : undefined; } catch { parsed = undefined; }
  if (!isTable(parsed)) return [`${label}: the committed file is ${committedText == null ? 'missing' : 'not a JSON table'}`];
  const lines = detail(parsed);
  return (lines.length ? lines : ['the committed file is not the text the build writes']).map((d) => `${label}: ${d}`);
}

const isTable = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isFileRecord = (r) => isTable(r) && typeof r.sha256 === 'string' && Number.isInteger(r.bytes);
const stableJson = (value) => JSON.stringify(value, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v)
  ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));

/**
 * What a check compares with: the committed vendor files, provenance, code table, PCF copies and pin, as checkDifferences reads them.
 * Each is read as it is on disk; a missing or unreadable one is absent (or null), which checkDifferences reports, rather than an error
 * that would end the check before it names the rest. `dirs` defaults to the repository's own paths; a test points them elsewhere.
 */
function committedState(names, dirs = {}) {
  const { vendor = VENDOR, pcfVendor = PCF_VENDOR, codesFile = CODES_TABLE, pinFile = PIN_FILE } = dirs;
  const text = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return null; } };
  const records = (dir, list) => Object.fromEntries(list.filter((n) => fs.existsSync(path.join(dir, n))).map((n) => [n, fileRecord(path.join(dir, n))]));
  let provenance = null;
  try { provenance = JSON.parse(text(path.join(vendor, 'cds-maker-sdk.provenance.json'))); } catch { provenance = null; }
  return {
    provenance,
    bodies: bodiesOf(vendor, names),
    codesText: text(codesFile),
    onDisk: records(vendor, names),
    pcf: records(pcfVendor, PCF_COPIES),
    pinText: text(pinFile),
  };
}

const bodiesOf = (dir, names) => Object.fromEntries(names.filter((n) => fs.existsSync(path.join(dir, n)))
  .map((n) => [n, bodyRecord(fs.readFileSync(path.join(dir, n)))]));

/**
 * Builds the three files, their notices, their cds-maker-sdk.provenance.json and the code table. By default into vendor/ and CODES_TABLE, and with
 * them every copy the build owns: the PCF plugin's copies (PCF_COPIES) and the engine's pin of the safe codes (PIN_FILE), so a
 * re-vendor is one command and its git diff is the review. With `outDir`, all of them into that folder instead (`codesFile` beside
 * them), and nothing in the repository changes. With `check`, the result is then compared with the committed files, copies and pin
 * included (checkDifferences), and returned as `differences`.
 *
 * The shipped builds (shipped-builds.json, newest first) are read from their commits and held to their pins (shipped-builds.js): each
 * one's identity is recorded as an alias decided against this build (identityAliasesFrom), and the newest one's error-constructor record
 * gives the spellings this build keeps and the names it must measure. Both are computed here, from those commits, every time, and never
 * read from the provenance being replaced or checked. `shipped` replaces that reading (a test's own list).
 */
async function run(options) {
  const { prov, allowUnreproducible, provenancePath, outDir = VENDOR, codesFile = CODES_TABLE, check = false } = options;
  // Read before anything is written: a commit whose table and catalog disagree refuses with the vendored files untouched.
  const codeList = enumerateCodes(options.codesTable, options.codesCatalog);
  const writesVendor = path.resolve(outDir) === path.resolve(VENDOR);
  const priors = options.shipped || require('./shipped-builds.js').shippedBuildsRead();
  for (const prior of priors) console.log(`shipped build ${prior.pluginCommit} read from its commit: core ${prior.identity.sdkCoreSha256}`);
  fs.mkdirSync(outDir, { recursive: true });
  // The error constructors keep the spellings of the newest shipped build (the one a maker's installed plugin has now): its pinned
  // record, never this build's own measurement or a provenance's.
  const errorNames = recordOf(priors[0].errorNames);
  const built = await buildSdk({ ...options, outDir, errorNames });
  const dtsFile = await require('./build-dts.js').buildDts({
    sdkRoot: options.sdkRoot, depsDir: options.depsDir, sdkName: options.sdkPackage.name, outFile: path.join(outDir, DTS_NAME),
  });
  const files = {
    [CORE_FILE]: fileRecord(built.coreFile),
    [NODE_FILE]: fileRecord(built.nodeFile),
    [path.basename(dtsFile)]: fileRecord(dtsFile),
    [NOTICES_FILE]: fileRecord(built.noticesFile),
  };
  // This build's identity as a new turn will store it: the plugin's own code (scripts/host/genpage-compiler-identity.js) over the files
  // just built and the vendored TypeScript compiler, so an alias equal to it field for field is this build and is not listed.
  const current = {
    identity: JSON.parse(JSON.stringify(require('../host/genpage-compiler-identity.js').vendoredCompiler((name) => (name === 'cds-maker-sdk.provenance.json'
      ? { files } : JSON.parse(fs.readFileSync(path.join(VENDOR, ...name.split('/')), 'utf8')))).bundledCompilerIdentity())),
    evidence: built.evidence,
  };
  for (const prior of priors) {
    const differs = evidenceDifferences(prior.evidence, built.evidence);
    console.log(`  shipped bytes vs the shipped build ${prior.identity.sdkCoreSha256}: ${differs.length ? `NOT equivalent (${differs.join(', ')})` : 'equivalent'}`);
  }
  const identityAliases = identityAliasesFrom(priors, current);
  const provenance = {
    ...prov,
    bundledPackages: built.bundledPackages,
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
  const pin = pinnedProjection(codeList);
  for (const [name, rec] of Object.entries(files)) console.log(`${name.padEnd(28)} ${String(rec.bytes).padStart(9)} bytes  ${rec.sha256}`);
  console.log(`  sdk commit : ${prov.commit || '(not a git checkout)'}`);
  console.log(`  provenance -> ${provenancePath}`);
  if (writesVendor) {
    // The PCF copies are the vendored files themselves, byte for byte; the pin is the code table's projection. A changed pin line is
    // a changed safe envelope: it shows in the git diff of this one command, and the engine's tests read it.
    fs.mkdirSync(PCF_VENDOR, { recursive: true });
    for (const name of PCF_COPIES) fs.copyFileSync(path.join(VENDOR, name), path.join(PCF_VENDOR, name));
    fs.writeFileSync(PIN_FILE, pinText(pin));
    console.log(`  copies -> ${PCF_VENDOR} (${PCF_COPIES.join(', ')}); pin -> ${PIN_FILE}`);
  }
  if (!check) return { differences: null };
  const names = Object.keys(files);
  const differences = checkDifferences(committedState(names), {
    provenance, bodies: bodiesOf(outDir, names), codes: { sdkCommit: prov.commit, codes: codeList },
    pcf: Object.fromEntries(PCF_COPIES.filter((n) => fs.existsSync(path.join(VENDOR, n))).map((n) => [n, fileRecord(path.join(VENDOR, n))])), pin,
  });
  console.log(`check against the committed files: ${differences.length ? `${differences.length} difference(s)` : 'identical'}`);
  for (const d of differences) console.log(`  ${d}`);
  return { differences };
}

// The engine's pin as the file holds it: the projection, two-space JSON, one trailing newline.
function pinText(pin) {
  return `${JSON.stringify(pin, null, 2)}\n`;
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

module.exports = { run, pinText, buildSdk, resolvePrivateCopies, moduleLoads, isBuiltin, checkDifferences, committedState, bodyRecord, fileRecord, LF_TEXT, CORE_FILE, NODE_FILE, NOTICES_FILE, CODES_TABLE, codeListText,
  VENDOR, PCF_VENDOR, PCF_COPIES, PIN_FILE };
