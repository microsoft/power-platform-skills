/* Dev-only bundler: the Maker SDK (the package an SDK checkout holds) -> self-contained CJS the plugin vendors.
 * Run: node plugins/model-apps/scripts/_vendor-build/build.js --sdk <path-to-sdk-repo> --codes-table <file> --codes-catalog <dir>
 *      (or set MAKER_SDK_ROOT=<path-to-sdk-repo> instead of --sdk; from source, add --from-src --deps <dir>); see build-sdk.js.
 *      --v2 is still accepted and changes nothing (the committed adapters' banner names it; see below).
 *      For a given commit, or a check that the committed files come from one: add --commit <sha>, --out <dir>, --check (below)
 * Not shipped. Re-run only when the SDK source changes.
 *
 * After rebuilding, run the vendored-SDK contract tests against the new bundle:
 *   scripts/tests/{sdk-surface-contract,sdk-async-surface,hardening2-real-bundle,vendor-sdk-smoke}.test.js
 * sdk-async-surface is the one to read first: it pins which SDK methods are asynchronous, and an
 * upstream change to that set is both silent and corrupting (see that file's header).
 *
 * esbuild is pinned to an EXACT version in package.json (no `^`) on purpose. The stub plugin below
 * depends on esbuild's *internal* import-interop codegen (`__toESM` / `__copyProps`) - an
 * implementation detail with no compatibility guarantee, not a public API. That codegen does change
 * across releases: 0.24.2 -> 0.28.1 rewrote the CJS module wrapper to re-throw init errors on every
 * require. Because this build's output is a COMMITTED artifact (the SDK files under ../vendor), a
 * caret range would let the same SDK source produce a different bundle on someone else's machine -
 * and caret drift is not hypothetical here: the previous `^0.24.0` was already resolving to 0.24.2.
 * Bump deliberately, then re-run the vendored-SDK contract tests (scripts/tests/
 * {sdk-surface-contract,hardening2-real-bundle,vendor-sdk-smoke}.test.js) against the new bundle. */
const path = require('node:path');
const fs = require('node:fs');
const { makeWritesBlocking } = require('../host/output-redaction.js');
const { readSdkPackage, stubFilter, rushFolders, checkStubRules } = require('./sdk-package.js');

const argSdk = (() => {
  const i = process.argv.indexOf('--sdk');
  if (i > -1) return process.argv[i + 1];
  return process.env.MAKER_SDK_ROOT;
})();
if (!argSdk) {
  console.error('Usage: node plugins/model-apps/scripts/_vendor-build/build.js --sdk <path-to-sdk-repo> --codes-table <file> --codes-catalog <dir>');
  console.error('   or: set MAKER_SDK_ROOT=<path-to-sdk-repo> instead of --sdk (see build-sdk.js for the other flags)');
  process.exit(2);
}
// The build writes the SDK's hosted core, its Node adapters and one declaration file (build-sdk.js). `--v2` once chose those over
// a single-file bundle that is no longer vendored, and was then required; it is still accepted, and ignored, because the committed
// adapters' banner (bytes the provenance pins, so not edited by hand) tells a maintainer to rebuild with `build.js --v2`.
// `--from-src` bundles the SDK's TypeScript sources (and its workspace dependencies' sources) directly, for a checkout
// whose `lib/` folders were never built. The monorepo's own build needs its private package feed; esbuild strips types
// file by file (every package compiles with `isolatedModules`), so the emitted JavaScript matches what the package's own
// compiler would produce for the same source. Third-party packages come from `--deps <dir>` (a plain npm install).
const FROM_SRC = process.argv.includes('--from-src');
const argDeps = (() => {
  const i = process.argv.indexOf('--deps');
  return i > -1 ? process.argv[i + 1] : null;
})();
// Every value given for a flag that may repeat: `--adapter-private-copy a --adapter-private-copy b` -> ['a', 'b'].
const argValues = (flag) => process.argv.flatMap((a, i) => (a === flag && i + 1 < process.argv.length ? [process.argv[i + 1]] : []));
// Inputs that depend on how one SDK commit lays out its source, named by the maintainer who runs the build rather than
// written into this repository (build-sdk.js says what each is for):
//   --codes-table <file>             the SDK's generated safe-error table (a .ts file)       required
//   --codes-catalog <dir>            the folder of the SDK's error catalog area files        required
//   --adapter-private-copy <module>  a further stateless core module the Node adapters may carry a copy of (repeatable)
const argCodesTable = argValues('--codes-table')[0] || null;
const argCodesCatalog = argValues('--codes-catalog')[0] || null;
const argAdapterPrivateCopies = argValues('--adapter-private-copy');
// Rebuilding a GIVEN commit, and checking a rebuild against what is committed:
//   --commit <commit>  build the commit's own sources, taken out of git into a scratch folder (sdk-at-commit.js), whatever the
//                      checkout is on; the checkout is only read. Needs --from-src: a commit holds sources, not a built lib/.
//   --out <dir>        copy the three files, cds-maker-sdk.provenance.json and the code table there instead of writing vendor/ and the evals tree
//                      (a folder holding committed SDK artifacts, or a link to one of them, is refused: out-folder.js)
//   --check            compare the build with the committed files (build-sdk.js checkDifferences): exit 0 when they are reproduced, 1
//                      when anything differs; nothing in the repository is written
//   --prior <checkout> a checkout of the build being replaced (with its own _vendor-build install), rebuilt first so this build keeps
//                      its error constructors' spellings and records its compiler identity as an alias (prior-build.js). Required
//                      for a build that writes vendor/.
// With either, the build runs in a private scratch folder; a check compares from there, and --out receives a copy only afterwards.
const CHECK = process.argv.includes('--check');
const argOut = argValues('--out')[0] || null;
const argCommit = argValues('--commit')[0] || null;
const argPrior = argValues('--prior')[0] || null;
// An --out that holds committed artifacts (the plugin's vendor folder, the evals tree's code table, the PCF copies), under any alias,
// or a link to one of their files, is refused here, before the SDK is read: a check that wrote over its references would compare a
// drifted bundle with itself, and a plain --out would overwrite a tracked file. The copy rechecks (out-folder.js publishOut).
if (argOut) {
  const refusal = require('./out-folder.js').outRefusal(path.resolve(argOut));
  if (refusal) {
    makeWritesBlocking(process.stdout, process.stderr);
    console.error(`REFUSING: ${refusal}.`);
    process.exit(2);
  }
}
if (argCommit && !FROM_SRC) {
  makeWritesBlocking(process.stdout, process.stderr);
  console.error('REFUSING: --commit builds from the commit\'s sources; add --from-src.');
  process.exit(2);
}
// Scratch folders (the materialised commit, a check's output, the prior build) are removed when the process ends, however it ends.
// They live in this folder's gitignored .work/, not the system temp folder: the SDK's own hosting steps resolve their lint tool
// from the package folder upwards (hosting-steps.js), and from here that walk reaches this folder's locked install and no other.
const scratchDirs = [];
const scratch = (prefix) => {
  const work = path.join(__dirname, '.work');
  fs.mkdirSync(work, { recursive: true });
  const dir = fs.mkdtempSync(path.join(work, prefix));
  scratchDirs.push(dir);
  return dir;
};
process.on('exit', () => { for (const dir of scratchDirs) fs.rmSync(dir, { recursive: true, force: true }); });
let atCommit = null;
if (argCommit) {
  try {
    atCommit = require('./sdk-at-commit.js').materialiseSdk({ root: argSdk, rev: argCommit, dest: scratch('maker-sdk-at-') });
  } catch (error) {
    makeWritesBlocking(process.stdout, process.stderr);
    console.error(`REFUSING: ${error.message}.`);
    process.exit(2);
  }
  console.log(`sdk commit ${atCommit.commit}: ${atCommit.projects.size} workspace project(s) taken out of git`);
}
// The folder the build reads: the checkout, or the commit taken out of it.
const sdkRoot = atCommit ? atCommit.dest : argSdk;
// With --commit, --codes-table and --codes-catalog name paths IN THE CHECKOUT (relative to its root, or absolute inside it), and are
// read from the commit taken out of it; the checkout's own copies may be of another commit.
const atCommitPath = (p) => {
  if (!p || !atCommit) return p;
  const rel = require('./sdk-at-commit.js').pathInside(argSdk, p);
  if (rel === null) {
    makeWritesBlocking(process.stdout, process.stderr);
    console.error(`REFUSING: with --commit, ${p} must be a path in the checkout.`);
    process.exit(2);
  }
  return path.join(sdkRoot, rel);
};
const codesTable = atCommitPath(argCodesTable);
const codesCatalog = atCommitPath(argCodesCatalog);
// The build's own folder: never --out itself, so nothing is written there before the comparison (or at all, on a failure).
const OUT_DIR = argOut || CHECK ? scratch('maker-sdk-build-') : null;
const LIB_OR_SRC = FROM_SRC ? 'src' : 'lib';
const ENTRY_EXT = FROM_SRC ? '.ts' : '.js';
const SDK_ENTRY = path.join(sdkRoot, `packages/cds-maker-sdk/${LIB_OR_SRC}/index${ENTRY_EXT}`);
/**
 * The optional filesystem adapter, a SEPARATE entry point since the SDK made injected storage
 * mandatory (the package's `./node` entry). The plugin needs a real workspace on disk, so a
 * checkout without it is refused here, by name, before anything is bundled.
 */
const SDK_NODE_ENTRY = path.join(sdkRoot, `packages/cds-maker-sdk/${LIB_OR_SRC}/node/index${ENTRY_EXT}`);
const PROVENANCE = OUT_DIR ? path.join(OUT_DIR, 'cds-maker-sdk.provenance.json') : path.resolve(__dirname, '../vendor/cds-maker-sdk.provenance.json');

if (!fs.existsSync(SDK_ENTRY)) {
  makeWritesBlocking(process.stdout, process.stderr);
  console.error('SDK entry not found:', SDK_ENTRY);
  process.exit(2);
}
if (!fs.existsSync(SDK_NODE_ENTRY)) {
  makeWritesBlocking(process.stdout, process.stderr);
  console.error('SDK /node adapter entry not found:', SDK_NODE_ENTRY);
  console.error('The SDK requires an injected workspaceStorage; the plugin builds one from this.');
  process.exit(2);
}
// The SDK package's name, and so the scope of the sibling packages the bundle stubs, comes from the checkout (sdk-package.js): this
// repository is public and does not write another repository's package names down. Read before anything is bundled, so a checkout
// that does not say is refused here. esbuild is loaded only now, so a wrong path gets its own message above even where this
// folder's packages were never installed.
let sdkPackage;
try {
  sdkPackage = readSdkPackage(sdkRoot);
  // One stub is a rule over a name, not a name: refuse a checkout where it would catch more than the one package it stands for.
  checkStubRules(sdkPackage.scope, rushFolders(sdkRoot).keys());
} catch (error) {
  makeWritesBlocking(process.stdout, process.stderr);
  console.error(`REFUSING: ${error.message}.`);
  process.exit(2);
}
const esbuild = require('esbuild');

/* Record WHICH upstream source produced the committed bundle.
 *
 * Without this the artifact is unreproducible in practice, and that is not hypothetical: the bundle
 * committed before this was built from a stale, gitignored `lib/` several commits behind its
 * nominal source, and nothing in the repo could reveal that. "Built from master" is not provenance -
 * master moves, and `lib/` is a build output that can be arbitrarily old relative to `src/`.
 *
 * So capture the resolved SHA, and flag a dirty or stale checkout rather than silently baking it in.
 * The `git` calls here are best-effort and record null on failure; the CALLER below decides what
 * that means, and it REFUSES unless --allow-unreproducible is passed, because a source that cannot
 * be identified cannot be audited.
 */

function sdkProvenance(root) {
  const git = (args) => {
    try {
      return require('../host/process-runner.js')
        .runSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
        .trim();
    } catch {
      return null;
    }
  };
  const commit = git(['rev-parse', 'HEAD']);
  // `--porcelain` limited to the SDK package: unrelated dirt elsewhere in a large monorepo must not
  // be reported as "this bundle came from modified SDK sources".
  //
  // `null` means the git call FAILED (not a checkout, git missing, permissions) and is kept
  // distinct from `0`. Conflating "unknown" with "clean" is what makes a provenance record lie, so
  // the two are recorded differently and treated differently below.
  const dirtyRaw = git(['status', '--porcelain', '--', FROM_SRC ? 'packages' : 'packages/cds-maker-sdk']);
  const entryMtime = fs.statSync(SDK_ENTRY).mtime.toISOString();
  // A `lib/` older than the newest `src/` file means tsc was not re-run - the exact stale-build trap.
  //
  // LIMIT, stated because it is not obvious: mtime is a heuristic, not proof. A fresh clone or a
  // `git checkout` rewrites source mtimes to NOW, so an already-correct `lib/` will look stale and
  // the build will refuse until the SDK is rebuilt. That is the SAFE direction - it costs one
  // rebuild and never ships an unverified artifact - but it does mean the check is conservative
  // rather than exact. It also cannot see a `lib/` that was copied in with a fresh mtime, so it
  // catches the accident (forgot to rebuild), not a determined mistake.
  let newestSrc = null;
  const srcDir = path.join(root, 'packages/cds-maker-sdk/src');
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (e.name.endsWith('.ts')) {
        const m = fs.statSync(f).mtime;
        if (!newestSrc || m > newestSrc) newestSrc = m;
      }
    }
  };
  try { walk(srcDir); } catch { /* no src tree: an export-based build, nothing to compare */ }
  // The record has no commit subject, on purpose: the SHA is what identifies the source. The subject of the commit the build ran on is
  // normally the monorepo's HEAD, a change that is usually not about the SDK at all, so in a public file it names unrelated work and
  // tells a reader nothing.
  return {
    commit,
    // null = could not determine (see above); a number = that many modified paths.
    dirtySdkPackage: dirtyRaw === null ? null : dirtyRaw.split('\n').filter(Boolean).length,
    libBuiltAt: entryMtime,
    newestSrcAt: newestSrc ? newestSrc.toISOString() : null,
    // Built from the sources themselves there is no `lib/` to be stale.
    libIsStale: !FROM_SRC && !!(newestSrc && newestSrc > fs.statSync(SDK_ENTRY).mtime),
    fromSrc: FROM_SRC || undefined,
    // NOSTUB materially changes the OUTPUT (it disables the stub plugin, pulling the real shell/UI
    // packages into the bundle), so a record that omitted it could not explain a hash difference.
    nostub: !!process.env.NOSTUB,
    esbuildVersion: require('esbuild/package.json').version,
    nodeVersion: process.version,
    builtAt: new Date().toISOString(),
    // A from-source build takes its third-party packages from a plain npm install, so their resolved versions are part
    // of what produced the bundle.
    thirdPartyPackages: argDeps ? thirdPartyVersions(argDeps) : undefined,
  };
}

function thirdPartyVersions(dir) {
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8'));
    return Object.fromEntries(Object.entries(lock.packages || {})
      .filter(([k]) => k.startsWith('node_modules/'))
      .map(([k, v]) => [k.slice('node_modules/'.length), v.version])
      .sort(([a], [b]) => a.localeCompare(b)));
  } catch {
    return null;
  }
}

// A commit taken out of git is that commit exactly: it has no working tree to be dirty, and is not a checkout git could ask.
const prov = atCommit ? { ...sdkProvenance(sdkRoot), commit: atCommit.commit, dirtySdkPackage: 0 } : sdkProvenance(sdkRoot);
if (prov.libIsStale) {
  makeWritesBlocking(process.stdout, process.stderr);
  console.error(`REFUSING: ${SDK_ENTRY} is OLDER than the newest .ts under packages/cds-maker-sdk/src`);
  console.error(`  lib built  : ${prov.libBuiltAt}`);
  console.error(`  newest src : ${prov.newestSrcAt}`);
  console.error('  Rebuild the SDK (its own `build` script) before vendoring, or the bundle will not');
  console.error('  match the source it claims to come from. This exact trap shipped once already.');
  process.exit(3);
}
// A bundle whose inputs cannot be identified is not reproducible, and a reviewer has no way to tell
// that from one that is. So these FAIL rather than warn - `--allow-unreproducible` exists for the
// legitimate "I am iterating locally" case and records the fact in the provenance file.
const ALLOW_UNREPRODUCIBLE = process.argv.includes('--allow-unreproducible');
if (prov.commit === null && !ALLOW_UNREPRODUCIBLE) {
  console.error('REFUSING: could not read a commit from the SDK source tree.');
  console.error('  Without a commit the bundle cannot be reproduced or audited.');
  console.error('  Vendor from a git checkout, or pass --allow-unreproducible for a local experiment.');
  process.exit(4);
}
if (prov.dirtySdkPackage !== 0 && !ALLOW_UNREPRODUCIBLE) {
  const what = prov.dirtySdkPackage === null
    ? 'could not determine whether packages/cds-maker-sdk is clean'
    : `packages/cds-maker-sdk has ${prov.dirtySdkPackage} uncommitted change(s)`;
  console.error(`REFUSING: ${what}.`);
  console.error(`  The bundle would NOT be reproducible from commit ${prov.commit || '(unknown)'}.`);
  console.error('  Commit the SDK changes first, or pass --allow-unreproducible for a local experiment.');
  process.exit(5);
}
if (ALLOW_UNREPRODUCIBLE) {
  console.warn('WARNING: --allow-unreproducible \u2014 this bundle must NOT be committed.');
}

// Transitive deps that are pulled in by the SDK's designer packages (which the headless SDK DOES
// use for form/app/command serialization) but that are themselves pure UI / routing / telemetry /
// localization infra never executed on our headless serialize/push path. They read browser globals
// at import, bloat the bundle by ~10x, and some embed ownership metadata that must not ship in a
// public repo. Stub them to chainable no-ops (same mechanism the shell-auth stub always used). The
// SDK's designer and API packages and the third-party libraries it calls (graphql, lodash, axios,
// uuid, crypto-js, xmldom) are deliberately NOT stubbed - the headless path genuinely uses them.
// Which packages: sdk-package.js, which joins the stubbed names to the scope the checkout's SDK package has.
const STUB_RE = stubFilter(sdkPackage.scope);
const stubPlugin = {
  name: 'stub-shell-auth',
  setup(build) {
    build.onResolve({ filter: STUB_RE }, (a) => ({ path: a.path, namespace: 'stub' }));
    build.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
      // A chainable no-op that satisfies EVERY import interop esbuild emits for a stubbed module:
      //   const x = require('pkg'); x.foo; x(); new x();            (CJS require + property access)
      //   import x from 'pkg'; new x.default();                     (esbuild __toESM default interop)
      //   import { named } from 'pkg';                              (esbuild __copyProps named interop)
      // `chain` is a callable+constructable Proxy that returns itself for any property. The module's
      // export is a *function* whose [[Prototype]] is `chain`, so (a) it is itself callable/
      // constructable and (b) any property access - including on __toESM's prototype-inheriting
      // target - resolves through `chain`. `.default` (= the module export) stays constructable, so
      // `new x.default()` no longer throws "not a constructor".
      contents: `
        var chain = new Proxy(function () { return chain; }, {
          get: function (_t, k) { if (k === '__esModule') return false; if (k === Symbol.toPrimitive) return function () { return ''; }; return chain; },
          apply: function () { return chain; },
          construct: function () { return {}; }
        });
        var mod = function () { return chain; };
        Object.setPrototypeOf(mod, chain);
        module.exports = mod;
      `,
      loader: 'js',
    }));
  },
};

// Resolves the monorepo's own packages to their TypeScript sources (`--from-src`). The package graph is read from the
// monorepo's project list, so a package is found by name wherever it lives; its built entry (`lib/x.js`, `lib-cjs/x.js`,
// a root `index.js`) maps to the matching file under `src/`. A package that is not checked out fails the build by name
// rather than being silently skipped.
function workspaceSourcePlugin(root) {
  const rushText = fs.readFileSync(path.join(root, 'rush.json'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const folders = new Map(JSON.parse(rushText).projects.map((p) => [p.packageName, p.projectFolder]));
  const first = (candidates) => candidates.find((c) => fs.existsSync(c) && fs.statSync(c).isFile());
  return {
    name: 'workspace-src',
    setup(build) {
      build.onResolve({ filter: /^@[^/]+\/[^/]+/ }, (args) => {
        const m = /^(@[^/]+\/[^/]+)(?:\/(.*))?$/.exec(args.path);
        const folder = m && folders.get(m[1]);
        if (!folder) return undefined;
        const pkgDir = path.join(root, folder);
        if (!fs.existsSync(path.join(pkgDir, 'package.json'))) {
          return { errors: [{ text: `workspace package ${m[1]} is not checked out (${folder})` }] };
        }
        let sub = m[2];
        if (!sub) sub = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).main || 'index.js';
        sub = sub.replace(/^\.\//, '').replace(/\/$/, '').replace(/\.js$/, '');
        sub = /^(lib|lib-cjs)(\/|$)/.test(sub) ? sub.replace(/^(lib|lib-cjs)/, 'src') : `src/${sub}`;
        const base = path.join(pkgDir, sub);
        const hit = first([`${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx'), `${base}.js`]);
        if (!hit) return { errors: [{ text: `no source for ${args.path} under ${folder}` }] };
        return { path: hit };
      });
    },
  };
}

// The SDK is vendored as a hosted core plus Node adapters (and their declarations); see build-sdk.js.
require('./build-sdk.js')
  .run({
    esbuild, sdkRoot, depsDir: argDeps, fromSrc: FROM_SRC, stubPlugin, workspaceSourcePlugin,
    nostub: !!process.env.NOSTUB, prov, allowUnreproducible: ALLOW_UNREPRODUCIBLE, provenancePath: PROVENANCE, sdkPackage,
    codesTable, codesCatalog, adapterPrivateCopies: argAdapterPrivateCopies,
    prior: argPrior ? path.resolve(argPrior) : null, priorOutDir: argPrior ? scratch('maker-sdk-prior-') : undefined,
    outDir: OUT_DIR || undefined, codesFile: OUT_DIR ? path.join(OUT_DIR, path.basename(require('./build-sdk.js').CODES_TABLE)) : undefined, check: CHECK,
  })
  .then(({ differences }) => {
    if (differences) process.exitCode = differences.length ? 1 : 0;
    if (argOut) {
      const written = require('./out-folder.js').publishOut(OUT_DIR, path.resolve(argOut));
      console.log(`copied ${written.length} file(s) -> ${path.resolve(argOut)}`);
    }
  })
  .catch((err) => {
    console.error('BUNDLE FAILED:', err && err.message ? err.message : err);
    // exitCode rather than exit(): the message (which may list many hygiene problems) is flushed before Node ends.
    process.exitCode = 1;
  });
