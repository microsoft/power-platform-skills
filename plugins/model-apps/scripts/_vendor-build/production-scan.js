'use strict';
/* The free names the SHIPPED core reads, and where each one comes from.
 *
 * Why. With the SDK's hosting steps the core reads no host name the steps bind (`window`, `navigator`, `process`, `console`,
 * `DOMParser`, `XMLSerializer`, `Node`) except through the steps' stand-in, so it loads bare in a V8 realm. This scan holds the
 * build to that: every identifier the core reads that no scope in it declares, other than the language's own globals, must be
 * one this file lists for the module it comes from. A new free read - a dependency upgrade that reads `document` at load, a
 * module the steps did not bind - fails the build, naming the module.
 *
 * What is scanned. The exact bytes the build ships: the minified, production core (`minify: true`, platform `browser`, so
 * esbuild folds `process.env.NODE_ENV` to "production"). A read inside an `if` on `process.env.NODE_ENV` being "production" exists only
 * there, and an unminified build folds the other branch, so `scanCore` refuses options that are not that build's. Each read is
 * attributed to its module through the build's source map (held in memory; never shipped); a read the map does not attribute
 * fails, so the allowance below cannot be met by an unmapped read.
 *
 * What it does not cover. A member read on a global object (`globalThis.Buffer`, lodash's `root.Buffer`) or a computed one is
 * not a free identifier, so this scan does not see it; nor a name the steps add to the host-globals list. Those are covered by
 * the bare-operation test (a realm with nothing but the language's globals, and no global written) and the Node-entry tests
 * (the process's globals are not added to or changed), on the paths they exercise.
 *
 * The scope analysis is ESLint's (this folder's pinned install), through a rule that reads the program scope's unresolved
 * references; the language's globals (ES2021, the core's target) are declared to it, so `Object` or `Promise` resolve. */
const { sourceMapLookup, normalisedSource } = require('./source-map.js');

/**
 * Each free name the core may read, and the modules (normalised source paths, `<deps>/` or `<sdk>/`) it may read it in.
 * The reason for each is the module's own: an environment probe guarded by `typeof`, or a host capability the SDK reads
 * through its own seam.
 */
// SDK modules named by their role, not their path: resolveRoles finds each one from the build's inputs, so this file does not carry
// one commit's module layout. Until a role is resolved (scanCore's `roles`), it matches no module and its reads fail.
const HOST_CAPABILITY_SEAM = '<host-capability-seam>';
const FEATURE_CLIENT = '<feature-flag-client>';
// What each role's module, and only it, declares, in the text the source map carries: the module as the build's transform emitted it,
// where a class declaration may have lost its `export` to an `export { ... }` list at the end (`class FeaturesClient {`).
const ROLE_DECLARATIONS = Object.freeze({
  [HOST_CAPABILITY_SEAM]: { declaration: /\bexport\s+const\s+DEFAULT_HOST\b/, what: "the SDK package's host-capability seam", declares: 'its default host' },
  [FEATURE_CLIENT]: { declaration: /^[ \t]*(?:export\s+)?class\s+FeaturesClient\b/m, what: "the SDK's feature-flag client", declares: 'the feature-flag client class' },
});

const ALLOWED_FREE_READS = Object.freeze({
  // url-parse and lodash probe for a global object with `typeof self` / `typeof global`.
  self: ['<deps>/url-parse/index.js', '<deps>/lodash/_root.js', '<deps>/lodash/lodash.js'],
  global: ['<deps>/lodash/_freeGlobal.js', '<deps>/lodash/lodash.js', '<deps>/url-parse/index.js'],
  // compare-versions' UMD header checks for an AMD loader.
  define: ['<deps>/compare-versions/index.js'],
  // xmldom's SAX bridge reads `java` only in the branch for a Rhino host's character arrays (never for a JavaScript string).
  java: ['<deps>/@xmldom/xmldom/lib/dom-parser.js'],
  // The SDK package's host-capability seam reads the timer and URL functions a host provides (the SDK's hosting guide's minimum).
  setTimeout: [HOST_CAPABILITY_SEAM],
  // The feature client clears the timer it set through the stand-in's `window.setTimeout`: read only on that call path, after a
  // host timer was used, never at load.
  clearTimeout: [HOST_CAPABILITY_SEAM, FEATURE_CLIENT],
  URL: [HOST_CAPABILITY_SEAM],
  // The seam's clone function probes `typeof structuredClone` and takes the caller's copy where the host has none (a bare realm).
  // SDK commit 934f038c5ae5 moved the probe there from the schema family, so the family no longer reads it.
  structuredClone: [HOST_CAPABILITY_SEAM],
});

/**
 * The module a role is, resolved from the build's own inputs (the core's source map, which carries each module's text): the one
 * SDK module that makes the role's declaration (the seam: `export const DEFAULT_HOST`; the feature-flag client: its class
 * declaration). Not one, or more than one, is refused: the allowance would otherwise name a module the build did not take, or the
 * wrong one.
 */
function roleModule(map, role, { sdkRoots = [] } = {}) {
  const { declaration, what, declares } = ROLE_DECLARATIONS[role];
  const sources = map.sources || [];
  const contents = map.sourcesContent || [];
  const found = sources.map((s, i) => [normalisedSource(s, { sdkRoots }), contents[i]])
    .filter(([mod, text]) => mod.startsWith('<sdk>/') && typeof text === 'string' && declaration.test(text))
    .map(([mod]) => mod);
  if (found.length !== 1) throw new Error(`${what} is ${found.length ? `ambiguous (${found.join(', ')})` : 'not in the core'}: one module must declare ${declares}`);
  return found[0];
}
const hostCapabilitySeam = (map, options) => roleModule(map, HOST_CAPABILITY_SEAM, options);
// Every role the allowance names, each resolved to its one module.
const resolveRoles = (map, options) => Object.fromEntries(Object.keys(ROLE_DECLARATIONS).map((role) => [role, roleModule(map, role, options)]));

// The host-globals stand-in is where the bound names are read, with `typeof` guards, live from the host: any free read in it is
// its job. It is matched by its path in the SDK package.
const STAND_IN = '<sdk>/packages/cds-maker-sdk/src/hosted/hostGlobals.ts';
// The build's entry (esbuild's stdin, named by its `sourcefile`): the map attributes esbuild's CommonJS export wrapper
// (`module.exports = ...`) to it, the one place the core reads `module`.
const ENTRY = '<sdk>/packages/cds-maker-sdk/src/vendor-core-entry.js';
const UNATTRIBUTED = '(no module)';

/**
 * Whether `options` (the core's esbuild options) produce the shipped production bytes: minified, for the browser platform, with no
 * define that changes NODE_ENV. Returns the refusal, or null.
 */
function productionRefusal(options) {
  if (options.minify !== true) return 'the production scan reads only a minified build: an unminified one folds NODE_ENV to development';
  if (options.platform !== 'browser') return `the production scan reads the browser-platform core, not a ${options.platform} build`;
  const env = options.define && options.define['process.env.NODE_ENV'];
  if (env !== undefined && env !== '"production"') return `the build defines NODE_ENV as ${env}, not "production"`;
  return null;
}

// Every unresolved reference of the program, as { name, offset }: ESLint's scope manager, through a one-rule Linter run.
function freeReferences(code, { Linter } = require('eslint')) {
  const linter = new Linter();
  const refs = [];
  linter.defineRule('free-references', {
    create(context) {
      return {
        'Program:exit'(node) {
          const scope = context.sourceCode ? context.sourceCode.getScope(node) : context.getScope();
          for (const ref of scope.through) refs.push({ name: ref.identifier.name, offset: ref.identifier.range[0], isWrite: ref.isWrite() });
        },
      };
    },
  });
  const messages = linter.verify(code, {
    env: { es2021: true },
    parserOptions: { ecmaVersion: 2022, sourceType: 'script' },
    rules: { 'free-references': 'error' },
  });
  const fatal = messages.filter((m) => m.fatal);
  if (fatal.length) throw new Error(`the production scan could not parse the core: ${fatal[0].message} (line ${fatal[0].line})`);
  return refs;
}

/**
 * The free reads of a core that are not allowed, one line each; empty when every one is.
 * @param {{ code: string, map: object, options: object, sdkRoots?: string[], mapped?: object, allowed?: object, standIn?: string }} input
 *   `mapped`: the text the map was written for and an offset translator, when the scanned bytes were patched after the build
 *   (error-names.js holdErrorNames); `roles`: the module each role in the allowance is (HOST_CAPABILITY_SEAM: hostCapabilitySeam)
 */
function scanCore({ code, map, options, sdkRoots = [], mapped = null, allowed = ALLOWED_FREE_READS, standIn = STAND_IN, entry = ENTRY, roles = {}, eslint }) {
  const refusal = productionRefusal(options);
  if (refusal) return { problems: [refusal], reads: [] };
  const lookup = sourceMapLookup(mapped ? mapped.code : code, map);
  const toOriginal = mapped ? mapped.toOriginal : (o) => o;
  const sources = new Set((map.sources || []).map((s) => normalisedSource(s, { sdkRoots })));
  const problems = [];
  if (!sources.has(standIn)) problems.push('the core does not contain the host-globals stand-in, so the hosting steps did not bind it');
  const reads = [];
  for (const ref of freeReferences(code, eslint)) {
    const segment = lookup.at(toOriginal(ref.offset));
    // A read with no mapping is esbuild's own code, not a module's. The CommonJS wrapper (`module.exports = ...`) is the only
    // such read it emits, so an unmapped read of any other name is a problem, whatever the allowance lists.
    const module = segment && segment.source ? normalisedSource(segment.source, { sdkRoots }) : UNATTRIBUTED;
    reads.push({ name: ref.name, module, write: ref.isWrite });
    if (module === standIn) continue;
    if (ref.name === 'module' && !ref.isWrite && (module === entry || module === UNATTRIBUTED)) continue;
    const where = Object.prototype.hasOwnProperty.call(allowed, ref.name) ? allowed[ref.name].map((m) => (Object.prototype.hasOwnProperty.call(roles, m) ? roles[m] : m)) : null;
    if (module === UNATTRIBUTED) problems.push(`the core reads the free name ${ref.name} where the source map attributes it to no module`);
    else if (ref.isWrite) problems.push(`${module} writes the free name ${ref.name}`);
    else if (!where) problems.push(`${module} reads the free name ${ref.name}, which the core may not read`);
    else if (!where.includes(module)) problems.push(`${module} reads the free name ${ref.name}, which only ${where.length ? where.join(', ') : 'no module'} may read`);
  }
  return { problems: [...new Set(problems)].sort(), reads };
}

module.exports = { scanCore, productionRefusal, freeReferences, hostCapabilitySeam, resolveRoles, roleModule, ALLOWED_FREE_READS, HOST_CAPABILITY_SEAM, FEATURE_CLIENT, STAND_IN, ENTRY };
