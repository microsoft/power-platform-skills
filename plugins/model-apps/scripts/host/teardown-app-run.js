'use strict';
// The Node host of the engine's teardown apply (engine/operations/app-teardown.js): the command line's `--apply`, and the exported
// teardownModelApp a caller hands its own SDK to, both run the operation through the engine, over the ports made here.
//
//   environment — this run's side of the environment, as the caller handed it: its SDK, printer and options (the managed fence it
//                 opened, the engine route's page-ownership readers), and the engine route's end under the lease (`ending`,
//                 engine/teardown/apply-end.js leaseSettlement; null for a caller handing its own SDK, whose run ends as it always did);
//   journal     — the workspace's durable state on this machine: the build lease (lib/app-operation-lease.js), the changed-only
//                 tombstone and its heartbeat (lib/apply-snapshot-store.js), the configuration create evidence
//                 (lib/configuration-create-guard.js), and the folders a lease makes.
//
// The caller's `deps` and `opts` are read here once, as the command line's own run read them: nothing of either before the spec is
// validated, the SDK only when the steps start, and the caller's under-lease work only when it is due; the run's steps are scripts/lib/sdk-teardown.js runTeardown, the
// handler table its tests stand handlers in for.
//
// The Node modules behind both ports, and the Node engine itself (host/engine-node-core.js), are the entry's own (`node` below:
// teardown-model-app.js requires them and hands them here), so a test that answers one of the entry's requires with a stand-in is heard
// by the run, as it was when the run was the entry's, and this module reaches no Node built-in of its own.

// What the operation is handed of the caller's spec: every member but its sample rows. The rows are the one member a spec can make
// wide (a table's sample records, row by row), and the engine copies its request object by object (host/engine-node-core.js
// encodeRequest, then the request snapshot), so a row-heavy spec copied whole exhausts a heap the command line's run fit in. No part of
// the teardown the operation runs reads them: the authorization's plan (engine/teardown/apply.js planTeardown, op-diff), the kept
// configuration and field security notes, the app's unique name and the summary read the app, the solution, the tables and what the
// app holds — a table's delete takes its rows with it —, and the steps themselves run here, over the caller's own spec (environmentOf).
// The caller's own spec was validated whole above, as the command line's run did, rows and all; the operation validates what it is
// handed again, and a spec without its rows is held to fewer rules, never more, so it answers alike. The members are copied as own
// data properties in the caller's order (an own `__proto__` key stays a key, as JSON.parse made it); a spec without rows is handed as it is.
function withoutSampleRows(spec) {
  if (!Object.prototype.hasOwnProperty.call(spec, 'sampleData')) return spec;
  const handed = {};
  for (const key of Object.keys(spec)) {
    if (key !== 'sampleData') Object.defineProperty(handed, key, { value: spec[key], enumerable: true, writable: true, configurable: true });
  }
  return handed;
}

// A version the contract compares by its digits is handed on as that (comparablePluginVersion), never as this.
const VERSION_NEVER_COMPARED = '0.0.0';

// The workspace's journal on this machine. Each store is read at the call, so a test that stands a store method in is heard.
const journalOf = ({ topmostMissingDir, snapStore, assertTeardownClear, withAppBuildLease }) => Object.freeze({
  missingTop: (dir) => topmostMissingDir(dir),
  unresolved: (dir) => assertTeardownClear(dir),
  withLease: (options, work) => withAppBuildLease(options, work),
  tombstone: (dir) => snapStore.tombstoneSnapshot(dir),
  // The tombstone's heartbeat: unref'd, so it never keeps the process alive; stopped the moment the teardown ends.
  beat(dir, teardownId) {
    const heartbeat = setInterval(() => snapStore.beatTeardown(dir, teardownId), snapStore.TEARDOWN_BEAT_MS);
    if (typeof heartbeat.unref === 'function') heartbeat.unref();
    return () => clearInterval(heartbeat);
  },
  release: (dir, teardownId, options) => snapStore.releaseTombstone(dir, teardownId, options),
  removeCreatedDir: (dir, createdDir) => snapStore.removeCreatedDir(dir, createdDir),
});

// The environment port of one run. `held` is the caller's options, replaced by the managed fence's reread under the lease
// (lib/managed-standalone-fence.js rereadManagedFence); the run's steps read the barrier, the fence's failure and the page readers from it.
// The steps are handed the caller's own spec object (the operation's is the engine's copy of it), as they always were.
function environmentOf(spec, opts, deps, ending, { runTeardown, openStandaloneManagedFence, rereadManagedFence }) {
  // In the order the command line's run read them: its printer first. The SDK and the under-lease work are read when they are used, so a
  // refusal (a teardown not authorized, a held lease) never reads them.
  const log = deps.log || (() => undefined);
  const warn = deps.warn || ((message) => log(`⚠ teardown warning: ${message}`));
  const givenEmit = deps.emit;
  let held = opts;
  return {
    // The caller's `apply` as it stands now, from the options the fence reread left (as the command line's run read `opts.apply`).
    applying: () => held.apply,
    runTeardown: (_spec, run, { emit, warn: told }) => runTeardown(spec, {
      apply: run.apply, workspaceDir: run.workspaceDir, env: run.env,
      ...(held.publicationBarrier ? { publicationBarrier: held.publicationBarrier } : {}),
      ...(held.managedFenceError ? { managedFenceError: held.managedFenceError } : {}),
      ...(ending !== null ? { pageReaders: held.pageReaders } : {}),
    }, { sdk: deps.sdk, emit, warn: told }),
    rereadFence: () => { held = rereadManagedFence(held, spec, openStandaloneManagedFence); },
    log,
    warn,
    emit: (event) => givenEmit(event),
    underLease: async (result, info) => { if (typeof deps.underLease === 'function') await deps.underLease(result, info); },
    endFenced: ending === null ? (ran) => ran : (ran, tombstoned) => ending.fenced(ran, tombstoned),
    endLeased: ending === null ? (work) => work : (work) => ending.leased(work),
    endWarned: ending === null ? (told) => told : (told) => ending.warned(told),
    printsItself: Boolean(givenEmit),
  };
}

/**
 * The teardown's Node host over the entry's own modules.
 * @param {{ topmostMissingDir: Function, createNodeEngine: Function, rethrow: Function, snapStore: object, assertTeardownClear: Function, withAppBuildLease: Function, runTeardown: Function,
 *   openStandaloneManagedFence: Function, rereadManagedFence: Function, validateAppSpec: Function, usablePluginVersion: Function,
 *   comparablePluginVersion: Function }} node
 */
function teardownHostOver(node) {
  const { validateAppSpec, usablePluginVersion, comparablePluginVersion, createNodeEngine, rethrow } = node;
  const journal = journalOf(node);
  /**
   * One teardown through the engine's app.teardown: its result as runTeardownApp answered it, or the run's own throw.
   * @param {object} spec the App Spec, as the caller read it
   * @param {{ apply?: boolean, allowDestructive?: boolean, workspaceDir?: string, env?: string, publicationBarrier?: object,
   *   managedFenceError?: Error, pageReaders?: object }} opts
   * @param {{ sdk: object, log?: Function, warn?: Function, emit?: Function, underLease?: Function }} deps
   * @param {object | null} ending the engine route's end under the lease, or null
   */
  async function runTeardownOnEngine(spec, opts, deps, ending) {
    // The caller's own spec object is validated here first, as the command line's run did, before any option or dep is read: a refusal
    // is answered without touching either (a caller's SDK getter, a missing `deps`), and a spec that is not an object is answered in
    // the contract's words. The operation validates the engine's copy of it again; the copy holds the same values (no JSON round-trip:
    // a `1e400` the file wrote reads as Infinity in both), so both answer alike.
    const v = validateAppSpec(spec, { profile: 'structural' });
    if (!v.ok) return { ok: false, errors: v.errors };
    // The engine's 'facts' service needs a version it can compare. When this plugin's own is not one (usablePluginVersion), the spec runs
    // with the version as the contract compared it above, or — unknown, so the spec declares no minimum — with the lowest version, never
    // compared.
    let pluginVersion;
    if (usablePluginVersion() === null) pluginVersion = comparablePluginVersion() || VERSION_NEVER_COMPARED;
    const { printsItself, ...environment } = environmentOf(spec, opts, deps, ending, node);
    // The engine takes plain data only (engine/snapshot.js): an option the caller left undefined is left out, as reading it is the same.
    const options = Object.fromEntries(Object.entries({
      apply: opts.apply, allowDestructive: opts.allowDestructive, workspaceDir: opts.workspaceDir, env: opts.env,
      engineRoute: ending !== null, tally: !printsItself,
    }).filter(([, value]) => value !== undefined));
    const engine = createNodeEngine({ env: process.env, capabilities: ['environment', 'journal'], environment, journal, pluginVersion });
    // The spec is handed on as the caller's object, its sample rows left out (withoutSampleRows): the engine copies it once
    // (host/engine-node-core.js encodeRequest), sharing its strings, so a large inline asset is never held twice. A spec the engine cannot take as plain data (a cycle, an accessor — never
    // one the command line read from a file) is answered as a refusal, never thrown, as an invalid spec is.
    const envelope = await engine.run({ op: 'app.teardown', input: { spec: withoutSampleRows(spec), options } });
    if (!envelope.ok && envelope.error && envelope.error.code === 'INVALID_INPUT') return { ok: false, errors: [envelope.error.message] };
    if (!envelope.ok) rethrow(envelope);
    return envelope.result;
  }
  return { runTeardownOnEngine, journal };
}

module.exports = { teardownHostOver };
