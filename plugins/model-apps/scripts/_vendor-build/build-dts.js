'use strict';
// Builds the vendored v2 SDK's type declarations (vendor/cds-maker-sdk.v2.d.ts) from the same SDK checkout as the
// bundles, in three steps that all run here so the file is reproducible from this repository's build script alone:
//   1. tsc (the exact version pinned in this folder's package.json) emits declarations only, from the SDK package's own
//      tsconfig, with every monorepo package resolved to its checked-out source (the same map esbuild uses, from
//      rush.json) and `@types/node` from this folder. The SDK package is found in that map by the name its own package.json
//      gives (sdk-package.js), which the caller passes: this repository does not write the name down;
//   2. rollup-plugin-dts bundles them into ONE file, inlining every monorepo package so no specifier leaves the file;
//   3. dts-hygiene.js strips every comment (the SDK's doc comments cite documents outside this repository) and refuses
//      the output if any comment, external specifier, triple-slash directive or source map survives.
// The emit goes to a scratch folder under the system temp folder, removed afterwards, so two builds never share it; the only
// file written elsewhere is vendor/'s d.ts (or the outFile a caller names instead: build.js --out and --check).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { stripComments, dtsProblems, exportedNames } = require('./dts-hygiene.js');
const { rushFolders } = require('./sdk-package.js');
const { loadVendoredTypeScript } = require('../host/typescript-compiler.js');

const DTS_FILE = path.resolve(__dirname, '..', 'vendor', 'cds-maker-sdk.v2.d.ts');
// The SDK entries whose exports the vendored files carry: the root entry, its ./dataverse and ./node subpaths, and the
// hosted bundle entry the core file is built from.
const ENTRIES = ['index', 'dataverse/index', 'node/index', 'hosted/bundleEntry'];


// TS18003 "No inputs were found in config file": the tsconfig's own include/files are not used (the build names its entries).
const NO_INPUTS = 18003;

/**
 * The SDK package's tsconfig, parsed with the chain it extends. A tsconfig that does not parse whole is refused: an `extends` that
 * cannot be resolved (TS5083, TS6053: a checkout whose packages are not installed) leaves every inherited option out — among them
 * strictNullChecks, which changes the emitted types (`x?: T` loses its `| undefined`) without any other sign.
 * @param host the compiler's ts.sys by default; the plugin's vendored compiler has none, so its test passes one
 * @throws {Error} naming the file and each diagnostic
 */
function readSdkTsconfig(ts, file, host = ts.sys) {
  const fail = (diagnostics) => new Error(`REFUSING the SDK's tsconfig ${file}: ${diagnostics
    .map((d) => `TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`).join('; ')} — install the checkout's packages, or build with --commit, which writes the chain it extends`);
  const parsed = ts.getParsedCommandLineOfConfigFile(file, {}, {
    ...host, onUnRecoverableConfigFileDiagnostic: (d) => { throw fail([d]); },
  });
  const errors = parsed.errors.filter((d) => d.code !== NO_INPUTS);
  if (errors.length) throw fail(errors);
  return parsed;
}

function emitDeclarations(ts, sdkRoot, depsDir, folders, sdkName, OUT_DIR) {
  const sdkDir = path.join(sdkRoot, folders.get(sdkName));
  // The package's own tsconfig (and the base it extends) supplies lib, jsx, strictness and interop flags; the
  // overrides below only turn it into a single declaration-only emit over the whole monorepo, without maps.
  const parsed = readSdkTsconfig(ts, path.join(sdkDir, 'tsconfig.json'));
  // Each monorepo package resolves to its source: `<pkg>` to src/index, `<pkg>/lib/x` and `<pkg>/x` to src/x.
  const paths = {};
  for (const [name, folder] of folders) {
    paths[name] = [`${folder}/src/index.ts`];
    paths[`${name}/lib/*`] = [`${folder}/src/*`];
    paths[`${name}/*`] = [`${folder}/src/*`];
  }
  // A third-party package whose types the declarations name: the SDK's build installs it into the deps folder.
  if (depsDir) paths['@xmldom/xmldom'] = [path.join(depsDir, 'node_modules', '@xmldom', 'xmldom').replace(/\\/g, '/')];
  const options = {
    ...parsed.options,
    declaration: true, emitDeclarationOnly: true, noEmitOnError: false, removeComments: false,
    composite: false, incremental: false, declarationMap: false, sourceMap: false, inlineSourceMap: false, tsBuildInfoFile: undefined,
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019,
    rootDir: sdkRoot, baseUrl: sdkRoot, outDir: OUT_DIR, paths,
    typeRoots: [path.join(__dirname, 'node_modules', '@types')], types: ['node'],
  };
  const program = ts.createProgram({ rootNames: ENTRIES.map((e) => path.join(sdkDir, 'src', `${e}.ts`)), options });
  const result = program.emit();
  // The emit runs with noEmitOnError false (some monorepo sources do not type-check in isolation), so a diagnostic is
  // reported, not fatal; anything that matters to the vendored file is caught by the bundling and hygiene steps.
  const diagnostics = [...ts.getPreEmitDiagnostics(program), ...result.diagnostics];
  return { diagnostics: diagnostics.length, outFolder: (pkgName) => path.join(OUT_DIR, folders.get(pkgName), 'src') };
}

async function bundleDeclarations(sdkRoot, folders, outFolder, sdkName, OUT_DIR) {
  const { rollup } = require('rollup');
  const dts = require('rollup-plugin-dts').default;
  const sdkOut = outFolder(sdkName);
  const rel = (e) => `./${path.relative(OUT_DIR, path.join(sdkOut, e)).replace(/\\/g, '/')}`;
  const entry = path.join(OUT_DIR, 'vendor-entry.d.ts');
  // The hosted entry first: the core's runtime exports, then the root entry, ./dataverse and ./node.
  fs.writeFileSync(entry, ['hosted/bundleEntry', 'index', 'dataverse/index', 'node/index'].map((e) => `export * from '${rel(e)}';\n`).join(''));
  const file = (p) => [`${p}.d.ts`, path.join(p, 'index.d.ts')].find((c) => fs.existsSync(c));
  const monorepo = {
    name: 'monorepo-dts',
    resolveId(id) {
      const m = /^(@[^/]+\/[^/]+)(?:\/(.*))?$/.exec(id);
      if (!m || !folders.has(m[1])) return null;
      const sub = (m[2] || '').replace(/^lib(\/|$)/, '');
      return file(sub ? path.join(outFolder(m[1]), sub) : path.join(outFolder(m[1]), 'index')) || null;
    },
  };
  // The ./dataverse option types may differ from the root types of the same name, and a name two star re-exports both
  // provide is dropped from the bundle. The runtime values are the ./dataverse families, so their types win: a first
  // pass collects the conflicting names and the entry re-exports them from ./dataverse explicitly.
  const conflicts = [];
  const warnings = [];
  const onwarn = (w) => {
    const m = /re-exports "([^"]+)"/.exec(w.message);
    if (w.code === 'NAMESPACE_CONFLICT' && m) conflicts.push(m[1]); else warnings.push(`${w.code}: ${w.message.slice(0, 200)}`);
  };
  const first = await rollup({ input: entry, plugins: [monorepo, dts()], onwarn });
  await first.close();
  if (conflicts.length) fs.appendFileSync(entry, `export { ${[...new Set(conflicts)].join(', ')} } from '${rel('dataverse/index')}';\n`);
  warnings.length = 0;
  const bundle = await rollup({ input: entry, plugins: [monorepo, dts()], onwarn: (w) => warnings.push(`${w.code}: ${w.message.slice(0, 200)}`) });
  const { output } = await bundle.generate({ format: 'es' });
  await bundle.close();
  return { code: output[0].code, conflicts: [...new Set(conflicts)], warnings };
}

async function buildDts({ sdkRoot, depsDir, sdkName, outFile = DTS_FILE }) {
  const ts = require('typescript');
  const folders = rushFolders(sdkRoot);
  // The name is the key into the monorepo's project list; one the list does not have would otherwise fail as a path error.
  if (!folders.has(sdkName)) throw new Error(`the SDK checkout's rush.json has no project named as its SDK package is (${sdkName})`);
  const OUT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'maker-sdk-dts-'));
  try {
    const emitted = emitDeclarations(ts, sdkRoot, depsDir, folders, sdkName, OUT_DIR);
    const bundled = await bundleDeclarations(sdkRoot, folders, emitted.outFolder, sdkName, OUT_DIR);
    for (const w of bundled.warnings) console.warn(`  d.ts warning ${w}`);
    // The hygiene check uses the compiler vendored with the plugin, the same one its test uses.
    const vts = loadVendoredTypeScript();
    const text = stripComments(vts, bundled.code);
    const problems = dtsProblems(vts, text);
    if (problems.length) throw new Error(`REFUSING the declarations: ${problems.length} hygiene problem(s):\n  ${problems.slice(0, 20).join('\n  ')}`);
    fs.writeFileSync(outFile, text);
    console.log(`d.ts: tsc ${ts.version} (${emitted.diagnostics} diagnostic(s), not fatal), ${bundled.conflicts.length} name(s) taken from ./dataverse, ${exportedNames(vts, text).length} exported names`);
    return outFile;
  } finally {
    fs.rmSync(OUT_DIR, { recursive: true, force: true });
  }
}

module.exports = { buildDts, readSdkTsconfig, DTS_FILE };
