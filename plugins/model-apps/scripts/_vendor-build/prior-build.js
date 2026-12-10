'use strict';
/* The build being replaced, rebuilt from its own checkout (build.js --prior <checkout>), so this build can record against it:
 *   - the spelling its core gave each SDK error constructor (error-names.js), which this build must keep;
 *   - its page-compile evidence (compiler-evidence.js), which decides whether its compiler identity is an EQUIVALENT alias of
 *     this build's (a turn paused under it resumes) or not (a turn paused under it is refused with the incomplete-record advice);
 *   - its identity (the core's and adapters' hashes, and the TypeScript compiler's), which the alias names.
 *
 * The prior checkout's own build-sdk.js builds the same SDK commit folder and deps with this folder's esbuild. Its result is held
 * to the prior's committed provenance before anything is derived from it: a rebuild that does not reproduce the committed core and
 * adapters byte for byte is not that build, so the evidence would describe something nobody shipped, and the build refuses.
 * The prior checkout needs its own `_vendor-build` install (`npm ci` there), as any build does. Nothing is written in it. */
const fs = require('node:fs');
const path = require('node:path');
const { measureErrorNames } = require('./error-names.js');
const { recordingEsbuild, compilerEvidence, vendoredTypescriptSha256 } = require('./compiler-evidence.js');

const PRIOR_BUILD = path.join('plugins', 'model-apps', 'scripts', '_vendor-build');
const PRIOR_VENDOR = path.join('plugins', 'model-apps', 'scripts', 'vendor');

/**
 * The host bootstrap a prior build prepended to its Node file (its build-sdk.js `NODE_HOST_BOOTSTRAP`, a template literal with no
 * substitutions), read from its syntax tree; '' when it has none (a prior whose core loads bare). Its core needs it to load, so its
 * error constructors are measured after it, in a realm with the timers it reads.
 */
function priorBootstrap(ts, text) {
  const sf = ts.createSourceFile('build-sdk.js', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let found = '';
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'NODE_HOST_BOOTSTRAP'
      && node.initializer && ts.isNoSubstitutionTemplateLiteral(node.initializer)) found = node.initializer.text;
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

// The realm the prior core is measured in: what its bootstrap and its load read. Not the host's own objects - a copy of the
// timer functions, a console, and an empty environment.
const priorRealm = () => ({ setTimeout, clearTimeout, setInterval, clearInterval, console, process: { env: {} } });

/**
 * @param {{ checkout: string, esbuild, sdkRoot, depsDir, stubPlugin, workspaceSourcePlugin, nostub, sdkPackage, adapterPrivateCopies,
 *   outDir: string }} options outDir: a scratch folder for the prior's files
 * @returns {Promise<{ files: object, errorNames: object, evidence: object, identity: object, identityAliases: object[] }>}
 */
async function buildPrior(options) {
  const ts = require('typescript');
  const { checkout, esbuild, sdkRoot, outDir } = options;
  const buildDir = path.join(checkout, PRIOR_BUILD);
  const vendorDir = path.join(checkout, PRIOR_VENDOR);
  const provenance = JSON.parse(fs.readFileSync(path.join(vendorDir, 'cds-maker-sdk.provenance.json'), 'utf8'));
  const { CORE_FILE, NODE_FILE, buildSdk } = require(path.join(buildDir, 'build-sdk.js'));
  if (provenance.esbuildVersion !== require('esbuild/package.json').version) {
    throw new Error(`the prior build was made with esbuild ${provenance.esbuildVersion}; this build has ${require('esbuild/package.json').version}, so it cannot reproduce it`);
  }
  const recording = recordingEsbuild(esbuild, { sourcemap: 'external' });
  fs.mkdirSync(outDir, { recursive: true });
  const built = await buildSdk({
    ...options, esbuild: recording.esbuild, fromSrc: true, outDir, errorNames: provenance.errorConstructorNames,
  });
  const record = (file) => {
    const text = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    return { sha256: require('node:crypto').createHash('sha256').update(text).digest('hex'), bytes: Buffer.byteLength(text) };
  };
  for (const [name, file] of [[CORE_FILE, built.coreFile], [NODE_FILE, built.nodeFile]]) {
    const want = provenance.files && provenance.files[name];
    const got = record(file);
    if (!want || want.sha256 !== got.sha256 || want.bytes !== got.bytes) {
      throw new Error(`the prior checkout's build does not reproduce its committed ${name} (committed ${want ? want.sha256 : 'nothing'}, rebuilt ${got.sha256}); check out the commit that built it, with its _vendor-build install`);
    }
  }
  // A prior that holds its own map in memory returns it; an earlier one wrote it beside its core (sourcemap: 'external').
  const coreMap = built.coreMap || JSON.parse(fs.readFileSync(`${built.coreFile}.map`, 'utf8'));
  // A prior that held its error constructors' spellings shipped a core longer than the text that map was written for: it returns
  // that text and the offset translation (`coreMapped`), without which its constructors after the first held one are not attributed.
  // An earlier prior did not hold any, so its map is its core's own.
  const mapped = built.coreMapped || null;
  const prelude = priorBootstrap(ts, fs.readFileSync(path.join(buildDir, 'build-sdk.js'), 'utf8'));
  const measured = measureErrorNames(ts, fs.readFileSync(built.coreFile, 'utf8'), coreMap, { sdkRoots: [sdkRoot], mapped, realmGlobals: priorRealm(), prelude });
  if (measured.refusals.length) throw new Error(`the prior core's error constructors cannot be measured:\n  ${measured.refusals.join('\n  ')}`);
  const tsProvenance = JSON.parse(fs.readFileSync(path.join(vendorDir, 'typescript', 'PROVENANCE.json'), 'utf8'));
  // Its compiler, from its bytes, held to its provenance: the hash its turns were bound under.
  const typescriptSha256 = vendoredTypescriptSha256(vendorDir);
  const evidence = compilerEvidence({
    esbuild, core: recording.builds[0], node: recording.builds[1], cwd: process.cwd(), sdkRoots: [sdkRoot], typescriptSha256,
  });
  return {
    files: provenance.files,
    errorNames: measured.names,
    evidence,
    identity: {
      sdkCoreSha256: provenance.files[CORE_FILE].sha256,
      sdkNodeSha256: provenance.files[NODE_FILE].sha256,
      typescriptVersion: tsProvenance.version,
      typescriptSha256,
    },
    identityAliases: provenance.identityAliases || [],
  };
}

module.exports = { buildPrior, priorBootstrap };
