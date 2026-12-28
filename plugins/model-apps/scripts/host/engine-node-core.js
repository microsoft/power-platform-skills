'use strict';
// The Node host of the model-apps engine (engine/index.js) over the ports its caller injects: what the engine may not reach for
// itself - the legacy implementations the operations still delegate to, the capabilities a machine with the plugin installed has,
// and the rollout flags read from this plugin's own switches - and the engine services (Node's URL parser and this plugin's
// version). The engine stays free of Node; this file is where Node meets it.
//
// A CLI shim calls createNodeEngine({ env, legacy, environment }) with the functions it ALREADY holds (its own module-scope
// bindings), and never has them re-required here: several tests load a CLI with stubbed requires (tests/helpers/cli-harness.js
// loadCli), and a port fetched from the real module would bypass those stubs. `env` is passed in for the same reason - the sandbox
// replaces `process`, and this file must not read the real one behind it.
//
// This module names none of the command-line scripts and none of the build: a shim that injects its own ports (verify among them)
// loads only what it injects. The one-process dispatcher's default ports, which load the scripts on first use, are wired by
// host/engine-node-host.js over this module; only a caller that wants those defaults requires it.

// The engine and what only creating one needs are required by the function that uses them, not here: a CLI requires this module at
// its top, and its `--help`, its usage and its argument refusals never create an engine, so they must not pay for loading one (the
// engine and every operation descriptor are some 140 modules). A module that fails to load throws the same error, at the first creation.

// The capabilities a machine with the plugin installed has. In this first cut the legacy implementations still do their own file,
// network and process work, so these objects say only THAT the host can - they are not yet the conduit the work goes through,
// except where a port adds a method (environment.readAppAccess, environment.verifyDeployment).
const NODE_CAPABILITIES = Object.freeze({
  // 'files' also carries the one method an engine operation calls on it: spec.lint asks which page and web resource source files
  // the spec names are missing from the app folder (content-hash.js, the check the build runs). Loaded on the call, so a command
  // that never lints an app folder never loads the hashing module.
  files: Object.freeze({ kind: 'node-fs', appSourceFileErrors: (spec, appDir) => require('./content-hash.js').appSourceFileErrors(spec, appDir) }),
  environment: Object.freeze({ kind: 'az-cli' }),
  external: Object.freeze({ kind: 'pac-az' }),
  browser: Object.freeze({ kind: 'playwright' }),
  compiler: Object.freeze({ kind: 'vendored-typescript' }),
  journal: Object.freeze({ kind: 'workspace-files' }),
});

// The command line's own deployment check, as this host's fixed wrapper beside its page-file check: verify-model-app.js
// verifyDeployment (verify-spec.js reads the spec to compare it with what is deployed), which reads the spec it is handed and
// writes nothing into it, so the engine hands it the admitted (frozen) spec without a copy. It is not on NODE_CAPABILITIES, so
// no other host gains an environment method it did not have.
//
// verify-model-app.js hands its check to ownVerifyCheck once, while Node is still evaluating it as the process's main module, and
// keeps what it gets back in a binding of its own, which it hands to createNodeVerifyEngine. ownVerifyCheck wraps the check only
// then: when the module it is handed IS require.main, is verify-model-app.js, and has not finished loading - so it is the real
// command, `node verify-model-app.js`, and nothing but that module's own first evaluation (and what it requires as it does) can
// be running. The wrapper holds the check it was handed and calls only that: nothing here reads the module's public export
// `verifyDeployment`, to recognise the check or to call it, so what the export holds later - another function, a non-function,
// a getter, nothing - changes no verify. Asked at any other time, by any other module, or by the same script's source evaluated
// some other way (an in-process test harness compiles it with requires of its own, and is not the command line), it hands the
// check back as it is, and that check, as any caller's, is handed a copy of its own - as every verify was before this host had a
// copy-free path. It wraps once per process: a second call, even one that meets every condition, gets its check back as it is.
// It reads require.main and not require(): the engine calls the port while that module's first turn is still running, and a
// require() of a module still loading hands back its exports marked as a circular dependency, and the build route's edge check
// allows no require of an entry script's loader state (require.cache).
// This file lives in scripts/host, so its folder minus 'host' is scripts/ with the platform's own separator kept (no path built-in).
const VERIFY_ENTRY = __dirname.slice(0, -'host'.length) + 'verify-model-app.js';
const STOCK_VERIFY_CHECKS = new WeakSet();
let verifyCheckWrapped = false;
function ownVerifyCheck(entry, check) {
  const main = require.main;
  if (verifyCheckWrapped || typeof check !== 'function' || !main || entry !== main || main.loaded !== false || main.filename !== VERIFY_ENTRY) return check;
  verifyCheckWrapped = true;
  const stock = (args, context) => check(args, context);
  STOCK_VERIFY_CHECKS.add(stock);
  return stock;
}
// With no check at all, the verify host refuses: there is nothing it could verify with.
const NO_VERIFY_CHECK = () => { throw new Error('the command line\'s own deployment check runs only in verify-model-app.js'); };

// The build command line's own dry run (build-model-app.js main, then planThroughEngine), told apart from every other caller of
// this module by a private token, never by an option, a flag, a port or anything else a caller can hand in. build-model-app.js asks
// ownPlanEntry once, while Node is still evaluating it as the process's main module and before its first await, and keeps the token
// in a binding of its own; a token is minted only then, by the test ownVerifyCheck and command-line-build.js ownBuildEntry make
// (the module handed in IS require.main, is build-model-app.js and has not finished loading), and only with main()'s own builder of
// its files ports, kept with the token. Any other time or caller gets null.
//
// The token is spent by runStockBuildCliPlanInternal, once: it builds the files ports with main()'s builder, composes one engine of
// its own over them and runs the one request it is handed, so no caller's ports, options or engine ever hold the grant. The grant:
//   stock validation  app.plan validates its spec copy with the stock build CLI's validator (engine/contract/app-spec.js
//                     validateStockBuildCliPlanCopyInternal): the copy is reached only by the ports main() built itself, for every
//                     dry run main() makes, whatever its flags;
//   the parsed spec   for the ordinary offline plan alone (ownedPlanSpecArg), the spec file is read and parsed HERE, by
//                     readOwnedPlanSpec, and a plain schemaVersion 2 root is handed to the engine once as it is, rather than copied
//                     by the encoding below and copied again for the plan: nothing but this process's own JSON.parse made it, main()
//                     only reads it, and the engine freezes it in place in the bounded walk it makes of every input (snapshot.js
//                     adopt). A large spec is then held once, not three times (a 220,000-row sample table is ~13 MiB per copy).
// Any other spec - one migrateAppSpec replaced, a file that does not parse to such a root, a command line outside the grammar -
// takes the copies every plan always took. This is trusted internal composition, kept to these call sites by the repository's
// import and call-site checks (evals/model-apps/suite/scripts/tests/plan-owned-parse.test.js), not authenticated at run time; the
// exported constructor, whatever it is handed, composes an ordinary engine, as createNodeEngine does: a caller's ports are handed
// copies of their own and the general validator checks the spec.
const BUILD_ENTRY = __dirname.slice(0, -'host'.length) + 'build-model-app.js';
const PLAN_ENTRIES = new WeakMap();
let planEntryMinted = false;
function ownPlanEntry(entry, argv, buildFiles) {
  const main = require.main;
  if (planEntryMinted || !main || entry !== main || main.loaded !== false || main.filename !== BUILD_ENTRY || typeof buildFiles !== 'function') return null;
  planEntryMinted = true;
  const token = Object.freeze(Object.create(null));
  PLAN_ENTRIES.set(token, { spec: Array.isArray(argv) ? ownedPlanSpecArg(argv) : null, root: undefined, read: false, files: buildFiles });
  return token;
}

// The ordinary offline plan's command line, and the only one whose spec file this module reads: exactly `--env VALUE`,
// `--spec VALUE` and `--no-live-plan`, with at most one `--workspace VALUE` and one `--non-interactive`, in any order. A value is
// the next token, non-blank and not starting with '-'; a flag takes no value. Anything else - a flag twice, a `--name=value`, a
// positional, any other flag - answers null and the command reads its spec as it always did. So does a spec value that looks like
// inline JSON (`{...}`, `[...]`, with or without '@'): build-model-app.js reads it as a file name all the same, and its error, if
// any, is the one it has always printed. Answers the --spec value. One function, so every route that asks agrees on what it is.
const PLAN_FLAGS = Object.freeze({ env: true, spec: true, workspace: true, 'no-live-plan': false, 'non-interactive': false });
function ownedPlanSpecArg(argv) {
  const seen = Object.create(null);
  for (let at = 0; at < argv.length; at += 1) {
    const token = argv[at];
    const name = typeof token === 'string' && token.startsWith('--') ? token.slice(2) : null;
    if (name === null || !Object.prototype.hasOwnProperty.call(PLAN_FLAGS, name) || name in seen) return null;
    if (!PLAN_FLAGS[name]) {
      seen[name] = true;
      continue;
    }
    const value = argv[at + 1];
    if (typeof value !== 'string' || value.trim() === '' || value.startsWith('-')) return null;
    seen[name] = value;
    at += 1;
  }
  if (!seen.env || !seen.spec || !seen['no-live-plan']) return null;
  return /^@?\s*[[{]/.test(seen.spec) ? null : seen.spec;
}

// The spec file of the ordinary offline plan, read and parsed as dataverse-auth.js readJsonArg reads `--spec @<file>` for
// build-model-app.js (the path resolved as main() resolves it, then one readFileSync of it as UTF-8 and one JSON.parse), so a
// missing, unreadable or malformed file throws the very error it always did, with nothing read twice. Answers { value } for
// main() to use in place of its own read, or null when the token is not a minted one, was asked already, or its command line is
// outside the grammar (main() then reads the file itself). Only a plain object with an own schemaVersion of 2 - which
// migrateAppSpec hands back as it is - is kept as the root the engine may take as it is; a file is never opened or examined
// beyond that one read to decide it.
function readOwnedPlanSpec(token) {
  const state = token !== null && typeof token === 'object' ? PLAN_ENTRIES.get(token) : undefined;
  if (state === undefined || state.read || state.spec === null) return null;
  state.read = true;
  const file = require('node:path').resolve(state.spec.startsWith('@') ? state.spec.slice(1) : state.spec);
  const value = JSON.parse(require('node:fs').readFileSync(file, 'utf8'));
  const plain = value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
  if (plain && Object.getOwnPropertyDescriptor(value, 'schemaVersion')?.value === 2) state.root = value;
  return { value };
}

// The port methods of `ports` that are this host's own stock implementations, which only read the spec they are handed, by
// identity with the fixed wrappers above, which this module alone makes (the command's check only through ownVerifyCheck). Nothing this module exports adds to
// them: a function a caller hands in - whatever it is called, whatever it wraps - is never one of them, so it is handed a copy of
// its own, as it always was. scripts/tests/spec-read-only.test.js runs the page-file check on deeply frozen specs, and pins that
// a caller's writing delegate is handed a writable copy however it is passed in; the recorders run the command line's lint and
// verify through both with the engine's frozen snapshot.
function readOnlyPorts(ports) {
  const names = [];
  if (ports.files && ports.files.appSourceFileErrors === NODE_CAPABILITIES.files.appSourceFileErrors) names.push('files.appSourceFileErrors');
  if (ports.environment && STOCK_VERIFY_CHECKS.has(ports.environment.verifyDeployment)) names.push('environment.verifyDeployment');
  return names;
}

// This plugin's own version: the one fact per process that host/app-spec.js reads too (host/plugin-version.js pluginVersionOnce), so a
// run reads the manifest once whichever asks first. Read there rather than through host/app-spec.js: loading the App Spec contract only
// to read a manifest cost an engine that runs no spec operation ~35 modules it never calls.
const hostPluginVersion = () => require('./plugin-version.js').pluginVersionOnce();

/**
 * The rollout flags, as data: the GenPage flags (feature-flags.js: env var, then the committed file, then off) and the declared
 * feature switches (declared-features.js), the latter under `declared:<name>` - the names engine/contract/spec-features.js uses.
 * @param {Record<string, string | undefined>} env
 */
function rolloutFlags(env) {
  const featureFlags = require('./feature-flags.js');
  const { DECLARED_FEATURES } = require('../../engine/contract/declared-features.js');
  const flags = {};
  for (const name of featureFlags.KNOWN_FLAGS) flags[name] = featureFlags.isEnabled(name, { env });
  for (const [name, on] of Object.entries(DECLARED_FEATURES)) flags[`declared:${name}`] = on === true;
  return flags;
}

// A CLI passes `process.env`. A test sandbox may stand in a `process` that has none; that reads as "no overrides" (the committed
// flag values), never as the real environment behind the sandbox.
const hostEnv = (options) => (options.env && typeof options.env === 'object' ? options.env : {});

// The engine admits plain data only (engine/snapshot.js: no undefined, no Set or Map, no class instance), and a CLI's request is
// not quite that: build-model-app.js passes its approvals as Sets, its deployment bindings as Maps, and leaves an option it was not
// given as `undefined`. This turns such a request into the plain data it stands for, the way JSON would carry it:
//   { input: { options: { authorizedDestructive: new Set(['x']), sampleData: undefined,
//                         configurationBindings: { environmentVariables: new Map([['k', { value: 'v' }]]) } } } }
//   ->  { input: { options: { authorizedDestructive: ['x'], configurationBindings: { environmentVariables: [['k', { value: 'v' }]] } } } }
// An undefined property is left out (an absent key reads the same). A Set becomes the list of its members and a Map the list of
// its [key, value] entries ONLY at ENCODED_POSITIONS, the plan options that engine/operations/app-plan.js PLAN_OPTIONS rebuilds;
// there, a value that is not that collection or a list (an object, even one with a "length"; a collection of the other kind; a
// proxy) is passed on unchanged, so the engine refuses it by its type rather than the encoder guessing a list from the position.
// A Set or a Map anywhere else is passed as it is, for the engine to refuse, as is anything that is not plain data: an object with
// an accessor, a symbol or a hidden key, a custom prototype, a list with an accessor entry. A list is copied by index, 0 to its
// length, as JSON carries one: a named key on it is left out (migrateAppSpec on a spec that is a list, [], sets schemaVersion on the
// list, and the command line has always handed the engine just the entries), and a hole stays undefined, for the engine to refuse.
// A cycle is kept as a cycle.
//
// Each object's own properties are read once, as descriptors (no getter runs), and copied by DEFINING own keys - never by
// assignment, which for a key "__proto__" would set the copy's prototype instead (JSON.parse makes "__proto__" an own data key).
// The walk is iterative, so any depth a parsed file has is copied without overflowing the stack.
const ENCODED_POSITIONS = Object.freeze([
  ...['authorizedDestructive', 'authorizedAdoption', 'authorizedOverwrite', 'authorizedWebResourceAdoption', 'authorizedWebResourceOverwrite',
    'publicationRisk', 'configurationApprovals', 'configurationRetirements', 'authorizedRoleGrants'].map((name) => ({ path: ['input', 'options', name], kind: 'set' })),
  ...['rows', 'tables'].map((name) => ({ path: ['input', 'options', 'commandStateApprovals', name], kind: 'set' })),
  ...['environmentVariables', 'connectionReferences'].map((name) => ({ path: ['input', 'options', 'configurationBindings', name], kind: 'map' })),
].map((p) => Object.freeze({ path: Object.freeze(p.path), kind: p.kind })));
const POSITION_DEPTH = Math.max(...ENCODED_POSITIONS.map((p) => p.path.length));
const KIND_AT = new Map(ENCODED_POSITIONS.map((p) => [JSON.stringify(p.path), p.kind]));

// A request this plugin's own command line hands over (lint-app-spec.js, verify-model-app.js): heldRequest(request) keeps it in a holder
// this module makes and alone opens, so no frame of the command's holds the spec it parsed, only the holder. Handed to `run` as the
// request itself, the holder is opened while the request is encoded, at the call: its request is encoded in its place and the holder
// is emptied, so the parsed spec is let go of before the engine starts - it runs much of an operation within the call, and a caller's
// frames, still on the stack there, would otherwise hold a second copy beside the engine's (~18 MiB at 220,000 sample rows). It is
// opened at the root, which every encoding visits, so a request the encoder passes on as it is (one made in another realm, say) still
// reaches the engine whole, to be copied as any such request is. A holder is recognised by identity only (no trap or getter runs):
// anywhere else, once opened, or made by anything but this module, it is what it looks like, an empty object. Nothing of the caller's
// is read twice or changed: the encoder reads it once, as always.
const HELD_REQUESTS = new WeakMap();
function heldRequest(request) {
  const holder = Object.freeze(Object.create(null));
  HELD_REQUESTS.set(holder, { request });
  return holder;
}
// The operation a request names: its own DATA property `op`, when that is a string - read as a descriptor, so no getter runs, and
// off the request a holder keeps without opening the holder. Anything else (no request, no name, a name behind an accessor, a
// proxy that refuses the look) names none here, and the engine answers it as it always did.
function namedOperation(request) {
  const slot = request !== null && typeof request === 'object' ? HELD_REQUESTS.get(request) : undefined;
  const header = slot ? slot.request : request;
  if (header === null || typeof header !== 'object') return undefined;
  try {
    const held = Reflect.getOwnPropertyDescriptor(header, 'op');
    return held && 'value' in held && typeof held.value === 'string' ? held.value : undefined;
  } catch {
    return undefined;
  }
}
function openHeldRequest(value, path) {
  const slot = path && path.length === 0 && HELD_REQUESTS.get(value);
  if (!slot) return value;
  HELD_REQUESTS.delete(value);
  return slot.request;
}
// The own entries of a plain object, as [key, value] pairs, or of a list, as its values by index ({ list: true }); or null when the
// value is to be passed as it is. Every own property is read once, as a descriptor (no getter runs), in the order and with the
// proxy traps Object.getOwnPropertyDescriptors uses: the own keys, then each key's descriptor.
//
// A list is read key by key rather than through Object.getOwnPropertyDescriptors, which for a list of n entries builds an object
// of n descriptors beside it (a 128,000-row sample table made ~16 MiB of them at once); only the values by index are kept here.
// An index key is the canonical text of a whole number below 2^32 - 1 ('7', never '07' or '7.0'), what a list's own index is.
function plainEntries(value) {
  try {
    // Array.isArray throws on a revoked proxy, as the reads below may on any proxy: such a value is passed as it is.
    const list = Array.isArray(value);
    const proto = Object.getPrototypeOf(value);
    return list ? listEntries(value) : objectEntries(value, proto);
  } catch {
    return null;
  }
}

function listEntries(value) {
  const values = [];
  let length = 0;
  let firstAccessor = Infinity;
  for (const key of Reflect.ownKeys(value)) {
    const d = Reflect.getOwnPropertyDescriptor(value, key);
    if (d === undefined || typeof key !== 'string') continue;
    if (key === 'length') {
      length = d.value;
      continue;
    }
    const index = Number(key);
    if (!Number.isInteger(index) || index < 0 || index >= 4294967295 || String(index) !== key) continue;
    if ('value' in d) values[index] = d.value;
    else firstAccessor = Math.min(firstAccessor, index);
  }
  // An accessor entry within the list's length: the list is passed as it is. A hole (an index with no own property) is undefined.
  if (firstAccessor < length) return null;
  for (let i = 0; i < length; i += 1) if (!Object.prototype.hasOwnProperty.call(values, i)) values[i] = undefined;
  values.length = length;
  return { list: true, values };
}

function objectEntries(value, proto) {
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (proto !== Object.prototype && proto !== null) return null;
  const entries = [];
  for (const key of Reflect.ownKeys(descriptors)) {
    const d = descriptors[key];
    if (typeof key !== 'string' || !('value' in d) || !d.enumerable) return null;
    if (d.value !== undefined) entries.push([key, d.value]);
  }
  return { list: false, nullProto: proto === null, entries };
}

// The members of a real Set, or the [key, value] entries of a real Map, as a list's values, or null for anything else. The
// iterators are the built-in ones, called on the value itself (a brand check, no proxy trap, no overridden Symbol.iterator), so this
// runs no caller code; a value that is not that collection throws on the call and is passed on as it is.
function collectionEntries(kind, value) {
  try {
    const iterator = kind === 'set' ? Set.prototype.values.call(value) : Map.prototype.entries.call(value);
    const values = [];
    for (let step = iterator.next(); !step.done; step = iterator.next()) values.push(kind === 'set' ? step.value : [...step.value]);
    return { list: true, values };
  } catch {
    return null;
  }
}

// The encoded request, and whether every object and list in it is one this walk made: `owned` turns false as soon as any object
// or function is passed on as it is (anything that is not plain data here) or a cycle is kept as one. Only an owned encoding is
// handed to the engine to freeze in place (createNodeEngine): nothing of the caller's is in it, so the caller cannot change it
// afterwards, and every object and list in it is a fresh one of this realm, which the engine's own copy would accept as it is.
// `kept` is the parsed spec root of the build command line's ordinary offline plan (readOwnedPlanSpec), or null: found at the
// request's input.spec, it is passed on as it is - not walked and not copied - and the encoding still counts as owned, since this
// module made it from the file it read and nothing else holds it but main(), which only reads it.
function encode(request, kept = null) {
  const ancestors = new Map();
  const stack = [];
  let owned = true;
  // The encoded form of `value` at `path` (null past the deepest position): a value now, or a copy whose frame is filled below.
  const enter = (value, path) => {
    if (kept !== null && value === kept && path && path.length === 2 && path[0] === 'input' && path[1] === 'spec') return value;
    value = openHeldRequest(value, path);
    if (typeof value === 'function') owned = false;
    if (value === null || typeof value !== 'object') return value;
    if (ancestors.has(value)) {
      owned = false;
      return ancestors.get(value);
    }
    const kind = path ? KIND_AT.get(JSON.stringify(path)) : undefined;
    // At a plan option's position, only the collection itself or a real list is converted; anything else there (an object, even
    // one with a "length", a collection of the other kind, a proxy) is passed on unchanged, for the engine to refuse by its type.
    const collected = kind ? collectionEntries(kind, value) : null;
    const entries = collected || plainEntries(value);
    if (!entries || (kind && !collected && !entries.list)) {
      owned = false;
      return value;
    }
    const copy = entries.list ? [] : entries.nullProto ? Object.create(null) : {};
    ancestors.set(value, copy);
    stack.push({ value, copy, entries, next: 0, path });
    return copy;
  };
  const root = enter(request, []);
  while (stack.length) {
    const frame = stack[stack.length - 1];
    const { list, values, entries } = frame.entries;
    if (frame.next === (list ? values.length : entries.length)) {
      ancestors.delete(frame.value);
      stack.pop();
      continue;
    }
    const at = frame.next;
    frame.next += 1;
    const key = list ? at : entries[at][0];
    const child = list ? values[at] : entries[at][1];
    const path = frame.path && frame.path.length < POSITION_DEPTH ? [...frame.path, key] : null;
    Object.defineProperty(frame.copy, key, { value: enter(child, path), enumerable: true, writable: true, configurable: true });
  }
  return { value: root, owned };
}

function encodeRequest(request) {
  return encode(request).value;
}

/**
 * @param {object} options
 * @param {Record<string, string | undefined>} [options.env] the environment variables rollout flags are read from (pass process.env)
 * @param {object} [options.legacy] the legacy implementations the requested operations delegate to
 * @param {object} [options.environment] methods of the environment port (readAppAccess, verifyDeployment)
 * @param {object} [options.files] methods of the files port (appSourceFileErrors), in place of this host's own
 * @param {object} [options.journal] methods of the journal port (app.teardown's lease, fence and workspace evidence)
 * @param {object} [options.tokens] a token source for the engine (engine/tokens.js); with one, each run's own tokens are scrubbed from
 *   its envelope
 * @param {string} [options.profile] 'local', the default and the only one - this host is the command line
 * @param {string[]} [options.capabilities] which capabilities to supply (default: all a Node host has)
 * @param {string} [options.pluginVersion] the version the engine's 'facts' service is given in place of this plugin's own
 * @param {boolean} [options.defaults] fill the ports the caller did not give from `fill` (only host/engine-node-host.js passes one)
 * @param {{ legacy: () => object, environment: () => object, tokens: (env: object) => object }} [fill] the default ports, as factories:
 *   each is called only at the point that needs it, so a capability that is not supplied never has its default made or its port read.
 *   `environment` and `files` are told whether the caller left every port to them (no `legacy`, `environment`, `files` or `journal` of
 *   its own): only then are app.build's defaults the stock composition (host/build-apply-node.js), whose root may hold a write permission
 */
function createNodeEngine(options, fill = null) {
  return composeNodeEngine(options, fill, null);
}

/**
 * The command line's verify host (verify-model-app.js): createNodeEngine's, with `check` as the environment's verifyDeployment.
 * verify-model-app.js hands the check ownVerifyCheck gave it: this host's own wrapper, which is handed the frozen snapshot without
 * a copy, when it is the real command; its plain check, handed a copy of its own, when it is not. Any other function is installed
 * as it is and is handed a copy of its own, as any caller's method is. With no function, a check that refuses. A verifyDeployment
 * the caller gives in `options.environment` takes the place of either, and is handed a copy of its own as before.
 * @param {object} options as createNodeEngine's
 * @param {Function} [check] the command's deployment check, as ownVerifyCheck handed it back
 */
function createNodeVerifyEngine(options, check) {
  return composeNodeEngine(options, null, { verifyDeployment: typeof check === 'function' ? check : NO_VERIFY_CHECK });
}

/**
 * The engine build-model-app.js's dry run falls back to when it holds no token (main() was not the process's main module): exactly
 * createNodeEngine's engine, over whatever options it is handed. It never grants stock validation or the parsed spec, whatever
 * else it is handed (extra arguments are ignored): a caller's ports are handed copies of their own and the general validator checks
 * the spec, as with any other engine (the dispatcher's, an embedding host's through the public entry). The grant is
 * runStockBuildCliPlanInternal's alone.
 * @param {object} options as createNodeEngine's
 */
function createStockBuildCliPlanEngineInternal(options) {
  return composeNodeEngine(options, null, null);
}

/**
 * Only for build-model-app.js's dry run (planThroughEngine), with the token ownPlanEntry minted for it: the token is taken first,
 * before the request is looked at, any port is built or anything yields, so a token runs at most one request. With a minted token,
 * the files ports are built once with main()'s own builder, one engine is composed over them that tells app.plan the spec copy it
 * validates is reached by no caller's port, reader, plan host or delegate, so validation may build each sample table's choice
 * index once per traversal (engine/contract/app-spec.js validateStockBuildCliPlanCopyInternal), and, for the ordinary offline plan,
 * hands app.plan the spec main() parsed (see ownPlanEntry); its one run is answered. Answers null, having built and run nothing,
 * for anything but a token not yet taken: the caller then composes an ordinary engine.
 * @param {object} entry the token ownPlanEntry handed build-model-app.js
 * @param {object} request the request to run, as engine.run takes it
 */
function runStockBuildCliPlanInternal(entry, request) {
  const plan = entry !== null && typeof entry === 'object' ? PLAN_ENTRIES.get(entry) : undefined;
  if (plan === undefined) return null;
  PLAN_ENTRIES.delete(entry);
  const buildFiles = plan.files;
  plan.files = null;
  return composeNodeEngine({ env: process.env, files: buildFiles() }, null, null, plan).run(request);
}

function composeNodeEngine(options, fill, stockEnvironment, plan = null) {
  // `options` is read property by property, by name, in this order - never copied or spread - so an inherited profile or capability
  // list counts and an own property this function does not name is never evaluated (a getter included).
  const { legacy: ownLegacy, environment: ownEnvironment, files: ownFiles, journal: ownJournal, defaults = false, profile = 'local' } = options;
  const [legacy, environment, files, journal] = [ownLegacy, ownEnvironment, ownFiles, ownJournal].map((own) => (own === undefined ? {} : own));
  // This host is the command line: its ports are this machine's files, `az` and browser, and its diagnostics are full. A service
  // builds its own host with its own ports under `hosting`; it never borrows this one. The name is checked before any default is
  // made, so a refused profile constructs nothing.
  if (profile !== 'local') throw new TypeError(`createNodeEngine: the Node host is the command line and runs the 'local' profile only (got ${JSON.stringify(profile)})`);
  const filled = defaults && fill ? fill : null;
  // Whether every port is this host's own default: a caller's port, even an empty one, is not the stock composition.
  const stock = filled !== null && [ownLegacy, ownEnvironment, ownFiles, ownJournal].every((own) => own === undefined);
  const env = hostEnv(options);
  const supplied = options.capabilities || Object.keys(NODE_CAPABILITIES);
  const ports = { legacy: { ...(filled && filled.legacy ? filled.legacy() : {}), ...legacy } };
  for (const name of supplied) if (Object.prototype.hasOwnProperty.call(NODE_CAPABILITIES, name)) ports[name] = NODE_CAPABILITIES[name];
  if (ports.environment) ports.environment = { ...ports.environment, ...stockEnvironment, ...(filled ? filled.environment(stock) : {}), ...environment };
  if (ports.files) ports.files = { ...ports.files, ...(filled && filled.files ? filled.files(stock) : {}), ...files };
  if (ports.journal) ports.journal = { ...ports.journal, ...journal };
  // The dispatcher's engine reads each token once per identity and environment for the whole batch, and scrubs each run's own tokens
  // from that run's envelope (engine/tokens.js, engine/redaction.js). A CLI shim is given neither: it is a process per step, and keeps
  // dataverse-auth.js's per-process memo and output-redaction.js's process-wide guard exactly as they are.
  const tokens = options.tokens || (filled ? filled.tokens(env) : null);
  if (tokens) {
    ports.tokens = tokens;
    ports.redact = require('./output-redaction.js').redactTokens;
  }
  // 'full': this host runs on the maker's own machine and prints a failure's own text, as the command line did before the engine;
  // an engine in a service keeps the default ('safe') and answers a throw with the engine's projection instead.
  // The engine services: Node's WHATWG URL parser, for the App Spec contract's URL rules, and this plugin's own version, read from
  // its manifest once, here. Null when it cannot be read: the engine then has no 'facts' service and refuses the operations that
  // need it by name (SERVICE_UNAVAILABLE) - an unreadable running version is not a finding about the spec. `options.pluginVersion`
  // is a caller's version in its place: app-teardown-plan.js, which has shown the version is never compared, and verify-model-app.js,
  // which hands the version as the engine compares it ('0' when the manifest's is unusable) and puts a refusal back in its own words.
  const version = options.pluginVersion !== undefined ? options.pluginVersion : hostPluginVersion();
  const url = require('./node/url.js').createNodeUrl();
  // The input of each request this host encodes entirely of its own fresh objects (encode: `owned`) is handed over to the engine
  // to freeze in place rather than copy again: no one else holds it, so the copy would only double the memory a large spec takes
  // (a 220,000-row sample table is ~13 MiB per copy). A request with anything passed on as it is is copied by the engine as before.
  // The set is a LocalInputs (engine/support/local-inputs.js), which also hands the engine what only this host gives it: Node's own UTF-8
  // decoder, for the earlier spec a download decodes whole, and the names of the port methods that are this host's own stock
  // implementations and only read the spec they are handed, recognised by identity - the plugin's own functions, never a
  // caller's (readOnlyPorts) - so a run hands those the admitted spec itself and any other a copy of its own.
  const { LocalInputs } = require('../../engine/support/local-inputs.js');
  const ownedInputs = new LocalInputs({ decodeReplace: require('./node/ports/utf8.js').utf8Port().decodeReplace, readOnlyPorts: readOnlyPorts(ports) });
  // The engine is handed ONE capability object (engine/index.js): the ports bound above are its members, so which capabilities this
  // host has is read off the bindings themselves (one source: the names and the ports cannot disagree), and the engine takes each
  // member once, here. A run still checks, once a request is admitted, that each method it needs is bound.
  // The capability object is taken as the public entry takes it (engine/capability-object.js), and the engine is made by the internal
  // factory, because this host hands one thing the public entry does not accept: the command line's own reading of what a run hands
  // back (command-line-redaction.js says why it is not the reading an embedding host gets). This module is the only one outside the
  // engine that requires the factory, and the only one that hands a reading (scripts/tests/architecture-engine-layers.test.js).
  const taken = require('../../engine/capability-object.js').takeCapabilities({
    profile, diagnostics: 'full', rollout: rolloutFlags(env), url, pluginVersion: version, ...ports, inputs: ownedInputs,
  });
  // The token's grant (runStockBuildCliPlanInternal), asked by the engine once, as it admits an app.plan request, with the input it
  // is about to snapshot (create-with-profile.js): 'owned' when that is the input this engine's first run encoded for app.plan and
  // that input's spec is the root readOwnedPlanSpec parsed, passed on as it is; 'stock' when it is that input otherwise; null for
  // any other value, and from the second asking on (the asking is spent before the identity is compared). A function, not a flag:
  // no Boolean, own or inherited, grants either.
  let planInput;
  let handOff = false;
  const planGrant = plan === null ? null : (offered) => {
    const asked = planInput;
    planInput = null;
    return asked !== undefined && asked !== null && offered === asked ? (handOff ? 'owned' : 'stock') : null;
  };
  const engine = require('../../engine/create-with-profile.js').createEngineWithProfile(taken.ports, taken.profile, taken.options, {
    redaction: require('./command-line-redaction.js').openCommandLineReading,
    ...(planGrant !== null ? { stockBuildCliPlan: planGrant } : {}),
  });
  const run = (request, hooks) => {
    // The token binds this engine's FIRST run only, and only an app.plan one: the right to it is spent here, before anything below
    // can throw or reject, so a run that fails before encoding leaves no grant behind; the parsed root is passed on at most once.
    const first = plan !== null && planInput === undefined;
    if (first) planInput = null;
    // The operation the request names is loaded, and its descriptor checked, BEFORE the request's input is looked at (the encoding
    // below walks all of it). While every descriptor was loaded as the engine was made, an operation whose file could not be loaded
    // was the answer before any request existed; it is still the answer before anything of the request but its name is read. This
    // host's diagnostics are full (below), under which the engine rejects with the module's own error: so does this.
    const named = namedOperation(request);
    if (named !== undefined) {
      try { require('../../engine/operations/registry.js').findOperation(named); } catch (error) { return Promise.reject(error); }
    }
    const kept = first && named === 'app.plan' && plan.root !== undefined ? plan.root : null;
    const { value, owned } = encode(request, kept);
    const input = owned && value !== null && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'input') ? value.input : null;
    if (input !== null && typeof input === 'object') ownedInputs.add(input);
    if (first) {
      planInput = named === 'app.plan' && input !== null && typeof input === 'object' ? input : null;
      handOff = planInput !== null && kept !== null && planInput.spec === kept;
    }
    // The request is read now, at the call (a caller that changes its object afterwards changes nothing), and the engine starts
    // within the call: it snapshots the input and reads the identity, the hooks and the ports before it first yields
    // (engine/tokens.js), and a host serving several callers names the next one as soon as the call returns.
    return engine.run(value, hooks);
  };
  return Object.freeze({ describe: engine.describe, run });
}

/**
 * What a CLI shim does with an envelope that is not ok and that it has no printing of its own for: the implementation's own error
 * is thrown again, so it reaches the handler that printed it before the engine existed (the script's `main().catch`, or Node's own
 * uncaught-error report); a refusal becomes an Error carrying the engine's code.
 */
function rethrow(envelope) {
  const { error } = envelope;
  if (error && error.cause !== undefined) throw error.cause;
  const failure = new Error(error ? `${error.code}: ${error.message}` : 'the engine returned no result');
  if (error) failure.code = error.code;
  throw failure;
}

/**
 * What a preview shim does with a `spec.render` envelope that is not ok: a SPEC_INVALID answer has the validator's errors printed one
 * to a line and the process exit 1, so the maker is told what to fix rather than shown a stack; any other is rethrown (above).
 */
function rethrowOrExitOnInvalidSpec(envelope) {
  if (!envelope.error || envelope.error.code !== 'SPEC_INVALID') rethrow(envelope);
  require('./output-redaction.js').makeWritesBlocking(process.stdout, process.stderr);
  process.stderr.write(`Invalid App Spec:\n${envelope.error.details.errors.map((e) => `  - ${e}`).join('\n')}\n`);
  process.exit(1);
}

module.exports = { createNodeEngine, createNodeVerifyEngine, createStockBuildCliPlanEngineInternal, runStockBuildCliPlanInternal, ownVerifyCheck, ownPlanEntry, readOwnedPlanSpec, encodeRequest, ENCODED_POSITIONS, heldRequest, rolloutFlags, rethrow, rethrowOrExitOnInvalidSpec, NODE_CAPABILITIES };