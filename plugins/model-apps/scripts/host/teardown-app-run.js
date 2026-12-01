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
// The caller's `deps` and `opts` are read here once, before the run; the run's steps are scripts/lib/sdk-teardown.js runTeardown, the
// handler table its tests stand handlers in for.
//
// The Node modules behind both ports are the entry's own (`node` below: teardown-model-app.js requires them and hands them here), so a
// test that answers one of the entry's requires with a stand-in is heard by the run, as it was when the run was the entry's.

const path = require('node:path');
const { createNodeEngine, rethrow } = require('./engine-node-core.js');

// A version the contract compares by its digits is handed on as that (comparablePluginVersion), never as this.
const VERSION_NEVER_COMPARED = '0.0.0';

// The highest folder on the way to `dir` that does not exist yet (`dir` itself when only it is missing), or null when `dir` exists: what
// the build lease's mkdir is about to create, so a clean teardown can remove it again (apply-snapshot-store.js removeCreatedDir).
function topmostMissingDir(dir, existsSync) {
  let missing = null;
  for (let d = path.resolve(dir); !existsSync(d); d = path.dirname(d)) {
    missing = d;
    if (path.dirname(d) === d) break;
  }
  return missing;
}

// The spec as the engine's plain-data input takes it: the command line's is parsed JSON already, and so is its copy; a caller handing its
// own object has the members JSON would keep read (a member set to undefined left out, as reading it is the same). Anything JSON cannot
// copy (a cycle) is handed on as it is, for the engine to refuse.
function plainSpec(spec) {
  if (spec === null || typeof spec !== 'object') return spec;
  try { return JSON.parse(JSON.stringify(spec)); } catch { return spec; }
}

// The workspace's journal on this machine. Each store is read at the call, so a test that stands a store method in is heard.
const journalOf = ({ existsSync, snapStore, assertTeardownClear, withAppBuildLease }) => Object.freeze({
  missingTop: (dir) => topmostMissingDir(dir, existsSync),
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
  const { log: givenLog, warn: givenWarn, emit: givenEmit, sdk, underLease } = deps;
  const log = givenLog || (() => undefined);
  const warn = givenWarn || ((message) => log(`⚠ teardown warning: ${message}`));
  let held = opts;
  return {
    runTeardown: (_spec, run, { emit, warn: told }) => runTeardown(spec, {
      apply: run.apply, workspaceDir: run.workspaceDir, env: run.env,
      ...(held.publicationBarrier ? { publicationBarrier: held.publicationBarrier } : {}),
      ...(held.managedFenceError ? { managedFenceError: held.managedFenceError } : {}),
      ...(ending !== null ? { pageReaders: held.pageReaders } : {}),
    }, { sdk, emit, warn: told }),
    rereadFence: () => { held = rereadManagedFence(held, spec, openStandaloneManagedFence); },
    log,
    warn,
    emit: (event) => givenEmit(event),
    underLease: async (result, info) => { if (typeof underLease === 'function') await underLease(result, info); },
    endFenced: ending === null ? (ran) => ran : (ran, tombstoned) => ending.fenced(ran, tombstoned),
    endLeased: ending === null ? (work) => work : (work) => ending.leased(work),
    endWarned: ending === null ? (told) => told : (told) => ending.warned(told),
    printsItself: Boolean(givenEmit),
  };
}

/**
 * The teardown's Node host over the entry's own modules.
 * @param {{ existsSync: Function, snapStore: object, assertTeardownClear: Function, withAppBuildLease: Function, runTeardown: Function,
 *   openStandaloneManagedFence: Function, rereadManagedFence: Function, validateAppSpec: Function, usablePluginVersion: Function,
 *   comparablePluginVersion: Function }} node
 */
function teardownHostOver(node) {
  const { validateAppSpec, usablePluginVersion, comparablePluginVersion } = node;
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
    // A caller that hands no options or no deps was answered on an invalid spec before either was read, and threw on a valid one.
    if (opts === null || opts === undefined || deps === null || deps === undefined) {
      const v = validateAppSpec(spec, { profile: 'structural' });
      if (!v.ok) return { ok: false, errors: v.errors };
    }
    // The engine's 'facts' service needs a version it can compare. When this plugin's own is not one (usablePluginVersion), the spec is
    // validated here as the command line always did, a refusal answered in its words; one that passes runs with the version as the
    // contract compared it, or — unknown, so the spec declares no minimum — with the lowest version, never compared.
    let pluginVersion;
    if (usablePluginVersion() === null) {
      const v = validateAppSpec(spec, { profile: 'structural' });
      if (!v.ok) return { ok: false, errors: v.errors };
      pluginVersion = comparablePluginVersion() || VERSION_NEVER_COMPARED;
    }
    const { printsItself, ...environment } = environmentOf(spec, opts, deps, ending, node);
    // The engine takes plain data only (engine/snapshot.js): an option the caller left undefined is left out, as reading it is the same.
    const options = Object.fromEntries(Object.entries({
      apply: opts.apply, allowDestructive: opts.allowDestructive, workspaceDir: opts.workspaceDir, env: opts.env,
      engineRoute: ending !== null, tally: !printsItself,
    }).filter(([, value]) => value !== undefined));
    const engine = createNodeEngine({ env: process.env, capabilities: ['environment', 'journal'], environment, journal, pluginVersion });
    const envelope = await engine.run({ op: 'app.teardown', input: { spec: plainSpec(spec), options } });
    if (!envelope.ok) rethrow(envelope);
    return envelope.result;
  }
  return { runTeardownOnEngine, journal };
}

module.exports = { teardownHostOver, topmostMissingDir };
