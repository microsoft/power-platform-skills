'use strict';
/* Whether two vendor builds compile a page the same way: the evidence behind an identity alias (build-sdk.js, `--prior`).
 *
 * Why. A page turn binds the compiler that compiled it (engine/features/pages/compiler-identity.js): the vendored SDK core's and
 * Node adapters' hashes, and the TypeScript compiler's. A rebuild changes those hashes even when nothing a page compile runs has
 * changed, and a turn paused before the rebuild would then be another request. The build records the previous build's identity
 * as an ALIAS of the new one, marked equivalent only when this evidence shows the compile is the same: the engine resumes a
 * paused turn under an equivalent alias, and refuses one under a non-equivalent alias with the incomplete-record advice.
 *
 * What is compared, for each of the two esbuild builds (the core and the Node adapters), as digests of normalised text:
 *   code          every module in the compile closure, as the build emitted it: the text its loader (a plugin's onLoad, or the
 *                 file) handed esbuild, transformed with the build's target, NODE_ENV and the module's tsconfig - so an enum the
 *                 TypeScript transform generates differently is a difference even when the source is the same;
 *   dependencies  each third-party file in the closure: package, path and content hash;
 *   resolution    each import edge of the closure: importer, specifier as written, and the module it resolved to;
 *   options       the build options that change emitted code (platform, target, format, minify, NODE_ENV, conditions,
 *                 external, loaders, and the registered plugins in order);
 *   typescript    the TypeScript compiler the plugin vendors (its recorded minified hash), which the adapters load to compile.
 * The closure of the core is rooted at the SDK's page compile adapter, that of the Node adapters at the module that loads the
 * TypeScript compiler. Paths are normalised (`<sdk>/`, `<deps>/`), so two scratch folders of one commit give one digest.
 * Two builds are equivalent only when every digest is equal. */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { normalisedSource } = require('./source-map.js');
const { nearestTsconfig, jsonc } = require('./hosting-steps.js');

const sha = (text) => crypto.createHash('sha256').update(text).digest('hex');

// The roots, as paths in the SDK package (normalised): the page compile adapter, and the module that loads TypeScript for it.
const CORE_ROOT = '<sdk>/packages/cds-maker-sdk/src/adapters/GenPageAdapter.ts';
const NODE_ROOT_PATTERN = /\bfunction\s+loadNodeTypeScript\b/;

/**
 * An esbuild whose `build` records what each build loaded, for compilerEvidence. Each plugin's onLoad callbacks are wrapped:
 * esbuild calls them in registration order and takes the first that returns contents, so the first recorded result per path
 * is what the build used. A module no plugin loaded is read from its file.
 * @returns {{ esbuild: object, builds: object[] }} builds: one { options, metafile, loaded: Map<absPath, {contents, loader}> } per build
 */
function recordingEsbuild(esbuild, extra = {}) {
  const builds = [];
  const wrap = (plugin, loaded) => ({
    name: plugin.name,
    setup(build) {
      const proxy = Object.create(build);
      proxy.onLoad = (opts, cb) => build.onLoad(opts, async (args) => {
        const result = await cb(args);
        if (result && result.contents !== undefined && !loaded.has(args.path)) {
          loaded.set(args.path, { contents: String(result.contents), loader: result.loader || null });
        }
        return result;
      });
      return plugin.setup(proxy);
    },
  });
  // The module's members are getters (esbuild's CJS export shape), so a copy with `build` replaced, not an object inheriting them.
  const recording = { ...esbuild };
  recording.build = async (options) => {
    const loaded = new Map();
    const record = { options, loaded, metafile: null };
    builds.push(record);
    const result = await esbuild.build({ ...options, ...extra, metafile: true, plugins: (options.plugins || []).map((p) => wrap(p, loaded)) });
    record.metafile = result.metafile;
    return result;
  };
  return { esbuild: recording, builds };
}

const LOADER_OF = { '.ts': 'ts', '.tsx': 'tsx', '.js': 'js', '.mjs': 'js', '.cjs': 'js', '.jsx': 'jsx', '.json': 'json' };

// The text esbuild folds `process.env.NODE_ENV` to (https://esbuild.github.io/api/#platform): a define, else for the browser
// platform "production" when minifying and "development" otherwise; on node it is not folded.
const nodeEnvOf = (o) => (o.define && o.define['process.env.NODE_ENV'] !== undefined ? o.define['process.env.NODE_ENV']
  : o.platform === 'browser' ? JSON.stringify(o.minify ? 'production' : 'development') : null);

/**
 * The evidence for one recorded build (one entry of recordingEsbuild's `builds`).
 * @param {{ esbuild: object, record: object, cwd: string, sdkRoots: string[], roots?: string[], rootPattern?: RegExp }} input
 */
function buildEvidence({ esbuild, record, cwd, sdkRoots, roots, rootPattern }) {
  const norm = (p) => normalisedSource(path.resolve(cwd, p), { sdkRoots });
  const inputs = new Map(Object.entries(record.metafile.inputs).map(([k, v]) => [norm(k), { abs: path.resolve(cwd, k), imports: v.imports || [] }]));
  const loadedOf = new Map([...record.loaded].map(([k, v]) => [norm(k), v]));
  const textOf = (mod) => (loadedOf.has(mod) ? loadedOf.get(mod).contents : fs.readFileSync(inputs.get(mod).abs, 'utf8'));
  let starts = roots || [];
  // The entry is esbuild's stdin, named in the metafile by its `sourcefile` but not a file: it is never a root.
  if (rootPattern) starts = [...inputs.keys()].filter((m) => m.startsWith('<sdk>/') && (loadedOf.has(m) || fs.existsSync(inputs.get(m).abs)) && rootPattern.test(textOf(m)));
  const missing = starts.filter((m) => !inputs.has(m));
  if (!starts.length || missing.length) throw new Error(`the compile closure has no root in this build (${missing.join(', ') || 'none matched'})`);
  const closure = new Set();
  const stack = [...starts];
  while (stack.length) {
    const mod = stack.pop();
    if (closure.has(mod) || !inputs.has(mod)) continue;
    closure.add(mod);
    for (const imp of inputs.get(mod).imports) if (!imp.external) stack.push(norm(imp.path));
  }
  const o = record.options;
  const nodeEnv = nodeEnvOf(o);
  const code = [];
  const dependencies = [];
  const resolution = [];
  for (const mod of [...closure].sort()) {
    const text = textOf(mod);
    const ext = path.extname(inputs.get(mod).abs);
    const loader = (loadedOf.get(mod) && loadedOf.get(mod).loader) || LOADER_OF[ext] || 'js';
    let emitted = text;
    if (['ts', 'tsx', 'js', 'jsx'].includes(loader)) {
      const tsconfig = /^tsx?$/.test(loader) ? nearestTsconfig(inputs.get(mod).abs) : null;
      let compilerOptions = {};
      if (tsconfig) { try { compilerOptions = jsonc(fs.readFileSync(tsconfig, 'utf8')).compilerOptions || {}; } catch { compilerOptions = {}; } }
      emitted = esbuild.transformSync(text, {
        loader, format: 'esm', target: o.target, sourcefile: 'module', tsconfigRaw: { compilerOptions },
        define: nodeEnv ? { 'process.env.NODE_ENV': nodeEnv } : {},
      }).code;
    }
    code.push(`${mod}\t${sha(emitted)}`);
    const pkg = /^<deps>\/((?:@[^/]+\/)?[^/]+)\//.exec(mod);
    if (pkg) dependencies.push(`${pkg[1]}\t${mod}\t${sha(text)}`);
    for (const imp of inputs.get(mod).imports) resolution.push(`${mod}\t${imp.kind}\t${imp.original || ''}\t${imp.external ? `external:${imp.path}` : norm(imp.path)}`);
  }
  const options = JSON.stringify({
    platform: o.platform || null, target: o.target || null, format: o.format || null, minify: !!o.minify, nodeEnv,
    conditions: o.conditions || null, mainFields: o.mainFields || null, external: o.external || null, loader: o.loader || null,
    plugins: (o.plugins || []).map((p) => p.name),
  });
  return { modules: closure.size, code: sha(code.join('\n')), dependencies: sha(dependencies.join('\n')), resolution: sha(resolution.join('\n')), options: sha(options) };
}

/**
 * The evidence for a vendor build: the core's and the Node adapters' closures, and the TypeScript compiler.
 * @param {{ esbuild, core: object, node: object, cwd: string, sdkRoots: string[], typescriptSha256: string }} input core/node: recorded builds
 */
function compilerEvidence({ esbuild, core, node, cwd, sdkRoots, typescriptSha256 }) {
  return {
    core: buildEvidence({ esbuild, record: core, cwd, sdkRoots, roots: [CORE_ROOT] }),
    node: buildEvidence({ esbuild, record: node, cwd, sdkRoots, rootPattern: NODE_ROOT_PATTERN }),
    typescript: sha(String(typescriptSha256)),
  };
}

/** Each digest two pieces of evidence differ in, as `core.code`, `node.options`, `typescript`; empty when they are equivalent. */
function evidenceDifferences(a, b) {
  const out = [];
  for (const part of ['core', 'node']) {
    for (const key of ['code', 'dependencies', 'resolution', 'options']) {
      if (!a || !b || !a[part] || !b[part] || a[part][key] !== b[part][key]) out.push(`${part}.${key}`);
    }
  }
  if (!a || !b || a.typescript !== b.typescript) out.push('typescript');
  return out;
}

module.exports = { recordingEsbuild, buildEvidence, compilerEvidence, evidenceDifferences, CORE_ROOT, NODE_ROOT_PATTERN };
