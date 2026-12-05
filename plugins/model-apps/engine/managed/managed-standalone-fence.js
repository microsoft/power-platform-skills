'use strict';
// The managed fence of a publishing or app-writing invocation that is not a build: `genpage.js add-to-app` and
// `remove-from-app`, the placing `genpage-upload.js`, and `teardown-model-app.js`. Each runs against an app whose build may
// have left managed debt in its workspace's binding store (engine/managed/managed-bindings.js): an attempt not yet proved (a hold),
// or a publication that may have been sent and is not confirmed (a quarantine). A build discovers that debt through
// openManagedContext before its first publish; these entries must discover it the same way, or a page edit's app publish
// or a teardown's table publish would put live the saved state the build withheld.
//
// Read-only, as openManagedContext's discovery is: nothing is created, and a missing store installs nothing. The barrier it
// fills is the one the invocation's transport is gated by (publicationBarrier.gateRequest) and the one its app write asks
// (checkAppWrite), so the same rules a build follows apply.
//
// Which store: a store file is named by the environment, the app's unique name and the solution's unique name
// (managed-bindings.js storeFileName). A build passes its spec; a standalone page edit reads the app folder's
// `app-spec.json`, the spec the build of that workspace ran from. Fail-closed: a workspace that holds a store file while the
// names cannot be read refuses (`managed-binding-store-unreadable`), because debt this run cannot see must never read as none.
//
// What the fence reads through the host that makes it (makeStandaloneFence):
//   bindings  { PREFIX, CODES, openManagedContext(opts), isStoreEnvironment(environment) }
//             the managed binding store's API as engine/managed/managed-bindings.js createManagedBindings answers it: the store
//             file's name prefix, the store's error codes (CODES.unreadable), the discovery into a barrier, and whether an
//             environment can hold a store at all
//   barriers  { createPublicationBarrier(), createWithholdAllBarrier(reason) }
//             the barrier constructors engine/gates/publication-barrier.js makePublicationBarriers answers
//   leases    { workspaceOf(opts) }   the workspace an app folder or a named workspace is (engine/ports/leases.js)
//   files     { readdir(dir), readText(file), join(...parts), resolve(...parts), dirname(p) }
//             the state `files` port: a folder's names, a file's text as Node's fs.readFileSync(file, 'utf8') answers it, and the
//             path rules; a missing folder throws coded ENOENT, a folder that is a file (or under one) ENOTDIR or ENOENT
// Each group is read from the host once, the first time an operation needs it, and each operation takes exactly the members its path
// uses (engine/support/required-ports.js takePorts), checked and bound once, before it fills a barrier or asks the workspace: a read
// takes the discovery's members as soon as the environment can hold a store, the spec's reading members only when no spec is handed.
// A host that hands one wrongly is refused then, typed PORT_MISSING (`<group>.<member>`), with nothing of that read done.
const { describeWithheldApp } = require('../gates/publication-barrier.js');
const { appUniqueName } = require('../contract/app-unique-name.js');
const { takePorts, PORT_MISSING } = require('../support/required-ports.js');

// The code of an app write a standalone entry refused because managed debt withholds a table or dashboard it may put live.
const APP_WRITE_WITHHELD = 'publication-withheld';
// The reason a teardown withholds every table and dashboard: its app's store could not be read, so no table's saved layer can be
// shown safe to put live. One string for both reads (the entry's, host/teardown-apply.js teardownBarrier; the leased one below).
const UNREADABLE_STORE = 'the app\'s managed binding store could not be read';

function fenceError(code, message, extra) {
  return Object.assign(new Error(message), { code }, extra || {});
}

const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';

// The names the build gave the store (engine/build openBuildBindingGroups): the app's by the build's own rule
// (engine/contract/app-unique-name.js — `app.uniqueName` is optional, an authored spec derives it from the publisher prefix and the display
// name) and the solution's unique name. { app, solution }; `app` is null when the spec gives neither form, `solution` null when
// it names none. Never a guess: a part the spec cannot give is null, and the caller decides whether that fails closed.
function namesOf(spec) {
  if (!spec || typeof spec !== 'object') return { app: null, solution: null };
  const solution = spec.solution && nonEmpty(spec.solution.uniqueName) ? spec.solution.uniqueName : null;
  const app = spec.app && typeof spec.app === 'object' ? spec.app : null;
  let name = null;
  if (app && nonEmpty(app.uniqueName)) name = appUniqueName(spec);
  else if (app && nonEmpty(app.name) && spec.solution && nonEmpty(spec.solution.publisherPrefix)) name = appUniqueName(spec) || null;
  return { app: name, solution };
}

// What each operation takes of the host, by group (see the head of this file). The two values of `bindings` are read with its methods,
// each by a reader that answers the value to hold, or undefined to refuse it (a read that throws is refused by the caller). CODES is
// held as the one code the fence uses, read once: a missing, array or unreadable CODES is refused before the workspace is asked,
// rather than failing at the refusal it would have coded.
const VALUES = Object.freeze({
  PREFIX: (v) => (typeof v === 'string' ? v : undefined),
  CODES: (v) => {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return undefined;
    const unreadable = v.unreadable;
    return typeof unreadable === 'string' && unreadable !== '' ? Object.freeze({ unreadable }) : undefined;
  },
});

/**
 * The standalone fence over a host's managed binding store, barriers, leases and files (see the head of this file).
 * @param {{ bindings: object, barriers: object, leases: object, files: object }} host
 * @returns {Readonly<{ openStandaloneManagedFence: Function, assertStandaloneAppWrite: Function, openStandaloneAppWriteFence: Function,
 *   rereadManagedFence: Function, createUnreadableStoreBarrier: Function, APP_WRITE_WITHHELD: string }>}
 */
function makeStandaloneFence(host) {
  // Each group held once (a read that throws holds it as absent), and each member checked and bound once, the first time an operation
  // names it: the same thing answered ever after.
  const groups = new Map();
  const groupOf = (name) => {
    if (!groups.has(name)) {
      let group;
      try { group = host === null || host === undefined ? undefined : host[name]; } catch { group = undefined; }
      groups.set(name, group);
    }
    return groups.get(name);
  };
  const taken = new Map();
  const take = (where, spec) => {
    const missing = [];
    const values = [];
    const methods = {};
    const ports = {};
    for (const [group, members] of Object.entries(spec)) {
      const wanted = members.filter((member) => !taken.has(`${group}.${member}`));
      // A group none of whose members this read still needs is not read: a later operation that needs it reads it then.
      if (wanted.length === 0) continue;
      const holder = groupOf(group);
      for (const member of wanted) {
        const key = `${group}.${member}`;
        if (Object.hasOwn(VALUES, member) && group === 'bindings') {
          let value;
          try { value = holder === null || (typeof holder !== 'object' && typeof holder !== 'function') ? undefined : VALUES[member](holder[member]); } catch { value = undefined; }
          if (value === undefined) missing.push(key);
          else values.push([key, value]);
          continue;
        }
        (methods[group] = methods[group] || []).push(member);
        ports[group] = holder;
      }
    }
    let got = null;
    if (Object.keys(methods).length > 0) {
      try {
        got = takePorts(where, ports, methods);
      } catch (error) {
        if (!error || error.code !== PORT_MISSING) throw error;
        missing.push(...error.ports);
      }
    }
    if (missing.length > 0) {
      const order = Object.entries(spec).flatMap(([group, members]) => members.map((m) => `${group}.${m}`)).filter((k) => missing.includes(k));
      throw Object.assign(new TypeError(`${where}: the host must supply ${order.join(', ')}`), { code: PORT_MISSING, ports: Object.freeze(order) });
    }
    // Held only once every member this read asked for is good: a refused read holds nothing of it.
    for (const [key, value] of values) taken.set(key, value);
    if (got) for (const [group, members] of Object.entries(methods)) for (const member of members) taken.set(`${group}.${member}`, got[group][member]);
    const out = {};
    for (const [group, members] of Object.entries(spec)) for (const member of members) out[member] = taken.get(`${group}.${member}`);
    return out;
  };

  // The store file's name: the prefix, a 64-hex digest, `.json` (managed-bindings.js storeFileName). Made once, at the first listing.
  let storeFile = null;
  const storeFilePattern = (prefix) => {
    if (storeFile === null) storeFile = new RegExp(`^${prefix.replace(/\./g, '\\.')}[0-9a-f]{64}\\.json$`, 'i');
    return storeFile;
  };

  function storeFilesIn(workspaceDir, { readdir, PREFIX, CODES }) {
    let names;
    try {
      names = readdir(workspaceDir);
    } catch (e) {
      // No folder at that path: ENOENT when it is missing, ENOTDIR when it names a file or lies under one. Windows answers ENOENT
      // for a path under a file where POSIX answers ENOTDIR, and a path that IS a file answers ENOTDIR on both. A store can be
      // in neither, so both read as "no store", the same on every platform; the caller's own folder check (host/safe-fs.js
      // assertSafeOutputDir) refuses a write there. Any other error stays unreadable: debt this run cannot see is not none.
      if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return [];
      throw fenceError(CODES.unreadable, `the workspace ${workspaceDir} could not be listed for a managed binding store (${(e && e.code) || e})`);
    }
    const pattern = storeFilePattern(PREFIX);
    return names.filter((n) => pattern.test(n));
  }

  function readSpecNames(appDir, { join, readText }) {
    try {
      return namesOf(JSON.parse(readText(join(appDir, 'app-spec.json'))));
    } catch {
      return { app: null, solution: null };
    }
  }

  /**
   * Discover the managed debt of one app's workspace into a publication barrier.
   * opts: { environment, appDir?, workspaceDir?, spec?, barrier?, appUniqueName? } — `spec` names the app and solution (else the
   * app folder's app-spec.json); `appUniqueName` is the app's name as the service gives it (the pages lease is keyed by it,
   * host/standalone-page-lease.js), discovered beside the spec's own name when the two differ; `barrier` is filled (a new one
   * when omitted). Answers { barrier, absent, debt }. Throws `managed-binding-store-unreadable` for a store it cannot trust or
   * a workspace with a store whose app or solution cannot be named.
   */
  function openStandaloneManagedFence({ environment, appDir, workspaceDir, spec, barrier, appUniqueName: leased } = {}) {
    const where = 'openStandaloneManagedFence';
    const { isStoreEnvironment, createPublicationBarrier } = take(where, { bindings: ['isStoreEnvironment'], barriers: barrier ? [] : ['createPublicationBarrier'] });
    const gate = barrier || createPublicationBarrier();
    const none = { barrier: gate, absent: true, debt: [] };
    if (!isStoreEnvironment(environment)) return none;
    const reading = spec ? [] : ['resolve', ...(appDir ? [] : ['dirname']), 'join', 'readText'];
    const ports = take(where, { bindings: ['PREFIX', 'CODES', 'openManagedContext'], leases: ['workspaceOf'], files: ['readdir', ...reading] });
    const ws = ports.workspaceOf({ workspaceDir, appDir });
    if (!storeFilesIn(ws, ports).length) return none;
    const names = spec ? namesOf(spec) : readSpecNames(appDir ? ports.resolve(appDir) : ports.dirname(ports.resolve(ws)), ports);
    const apps = [...new Set([names.app, nonEmpty(leased) ? leased : null].filter(Boolean))];
    if (!names.solution || !apps.length) {
      throw fenceError(ports.CODES.unreadable, `the workspace ${ws} holds a managed binding store, and the app and solution it belongs to could not be read from the app's app-spec.json — nothing was changed; run from the app folder (or name it with --app-dir) so the build's withheld publications are seen`);
    }
    let absent = true;
    const debt = [];
    for (const app of apps) {
      const ctx = ports.openManagedContext({ workspaceDir: ws, environment, appUniqueName: app, solutionUniqueName: names.solution, barrier: gate });
      absent = absent && ctx.absent;
      debt.push(...ctx.debt);
    }
    return { barrier: gate, absent, debt };
  }

  /**
   * Refuse an app write of an existing app while the fence withholds anything: the app's holdings are not read by a standalone
   * entry, so, as checkAppWrite does for holdings it could not read, any withheld table or dashboard refuses. Throws a coded
   * error (`publication-withheld`, outcome 'nothing') before anything is written; returns quietly otherwise.
   */
  function assertStandaloneAppWrite(fence, extra) {
    if (!fence || !fence.barrier) return;
    const verdict = fence.barrier.checkAppWrite({ existingApp: true });
    if (verdict.ok) return;
    throw fenceError(APP_WRITE_WITHHELD, describeWithheldApp(verdict), { outcome: 'nothing', ...(extra || {}) });
  }

  /**
   * The fence of a standalone app write made under the app's build and pages leases (genpage.js add-to-app / remove-from-app, the placing
   * genpage-upload.js). Two reads, and only the second one decides:
   *   - now, before the backend exists: an early refusal (thrown, as assertStandaloneAppWrite) that saves building a backend for
   *     an edit that cannot run. Its barrier is thrown away;
   *   - `underLease({ appUniqueName })`, inside the app's build and pages leases (host/standalone-page-lease.js) and before the
   *     edit's first read or write: the store is discovered again into `barrier`, by the spec's app name and by the name the
   *     leases are keyed by, and the app write is refused if anything is withheld. A build holds the build lease for its whole
   *     apply, so debt it left after the first read — while this entry read the app's name, before it took the leases — is
   *     seen here; once the leases are held no build of this workspace can add more.
   * `barrier` is what the backend's transport is gated by. It exists whenever the environment can hold a store, even with no
   * store yet: one may appear before the lease is taken, and the transport must screen by what the leased read discovers. An
   * empty barrier passes every request through as it is (publication-barrier.js gateRequest), so no store changes nothing.
   */
  function openStandaloneAppWriteFence({ environment, appDir, workspaceDir, appId } = {}) {
    const { isStoreEnvironment, createPublicationBarrier } = take('openStandaloneAppWriteFence', { bindings: ['isStoreEnvironment'], barriers: ['createPublicationBarrier'] });
    assertStandaloneAppWrite(openStandaloneManagedFence({ environment, appDir, workspaceDir }), { appId });
    const barrier = isStoreEnvironment(environment) ? createPublicationBarrier() : null;
    return {
      barrier,
      underLease({ appUniqueName } = {}) {
        if (!barrier) return;
        assertStandaloneAppWrite(openStandaloneManagedFence({ environment, appDir, workspaceDir, barrier, appUniqueName }), { appId });
      },
    };
  }

  const createUnreadableStoreBarrier = () => take('createUnreadableStoreBarrier', { barriers: ['createWithholdAllBarrier'] }).createWithholdAllBarrier(UNREADABLE_STORE);

  /**
   * The read of the managed debt that decides, made under the app's build lease before the first publish the root could send
   * (teardown-model-app.js runTeardownApp). The entry's first read (runEntry) only gates the transport from its first request: a build
   * of this app could record a hold after it and let its lease go before the teardown took the lease. Once the lease is held no build
   * of this workspace can add debt, so the store is discovered again into the barrier the transport is already bound to — the second
   * read a standalone page write makes under its leases (openStandaloneAppWriteFence). A store that cannot be read now widens
   * that barrier to withhold every table and dashboard (the transport cannot be handed another), and the failure is named on the
   * answer so the resets' publish is withheld with it (host/sdk-teardown.js).
   * It lives with the fence rather than in host/teardown-apply.js: the teardown's command-line route runs this read too, and requiring
   * the host module for it would load the engine route's socket and transport into that route (the app.teardown closure ratchet).
   * @param {object} opts the teardown's options: `publicationBarrier` or `managedFenceError` as the entry read them, `env`, `workspaceDir`
   * @param {Function} [openFence] the entry's own openStandaloneManagedFence (this fence's by default), so the read is the entry's
   * @returns {object} `opts`, or a copy of it carrying the failure of this read
   */
  function rereadManagedFence(opts, spec, openFence = openStandaloneManagedFence) {
    const barrier = opts.publicationBarrier;
    if (!barrier || opts.managedFenceError || !opts.workspaceDir) return opts;
    try {
      openFence({ environment: opts.env, workspaceDir: opts.workspaceDir, spec, barrier });
      return opts;
    } catch (error) {
      // A host that lacks a member is refused as it is, with the barrier untouched: a missing port is not an unreadable store.
      if (error && error.code === PORT_MISSING) throw error;
      barrier.withholdAll(UNREADABLE_STORE);
      return { ...opts, managedFenceError: error };
    }
  }

  return Object.freeze({ openStandaloneManagedFence, assertStandaloneAppWrite, openStandaloneAppWriteFence, rereadManagedFence, createUnreadableStoreBarrier, APP_WRITE_WITHHELD });
}

module.exports = { makeStandaloneFence, APP_WRITE_WITHHELD };
