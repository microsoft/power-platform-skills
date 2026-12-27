'use strict';
// The `storage` port for a Node host (engine/ports/storage.js defines it): the SDK's own workspace store over folders on this
// machine, made by the code that makes them today.
//
// A TESTED PROTOTYPE, NOT A CONFORMING ADAPTER. Production makes it in one place (../node-command-run.js hostPorts), for two command lines: the download's read
// (app-read-download.js) opens the one scratch workspace app.read's session root asks for, and the teardown preview (app-teardown-plan.js) offers it to app.teardown.plan - each in the local profile, for one invocation of a short-lived
// process. Its tests are scripts/tests/host-node-storage.test.js. It must not be wired into another path until what it still
// does not show is shown:
//   - work the SDK starts that its session does not count as a call under way (and so does not refuse disposal for) is not
//     visible to the drain (see withStorageSession below): the drain is the SDK's own refusal, asked again a bounded number of
//     times, and is shown with the real SDK only for calls the session counts;
//   - the byte budget is a budget on text, never a disk quota (see LIMITS);
//   - for a long-lived host, host/temp-workspace.js's process-lifetime registry, its orphan sweep and persistent opens across
//     independently made adapters are qualified. (A temporary folder is made strictly - in the plugin's own temp folder and
//     recorded, or not at all - and is forgotten by that registry only once it is gone: see ROLE x PURPOSE and RELEASE.)// The Node host as a whole has more gates before it serves the hosting mode (see the top of http.js): physical records and
// authority - real leases on the volume and the service's own scoped, single-use claim with a fenced sender, not the in-memory
// fakes the contracts are tested against - and closing the http adapter to new sends at the invocation boundary.
//
//   const storage = createNodeStorage({ profile: 'local', workspaceDir });
//   const { storage: workspace, release } = await storage.port.open({ role: 'provision', purpose: 'apply' });
//
// ROLE x PURPOSE.
//   apply            served only under the local profile and only when the caller names its workspace folder (`workspaceDir`,
//                    an absolute path): that folder itself, through the SDK's own store (createNodeWorkspaceStorage), so the
//                    files on disk are exactly the files today's build writes there. Only the provision role opens it, and
//                    only once at a time in one adapter: a second open while the first is live is refused, never a second
//                    writer of one folder. Its release leaves the folder as it is - it is the caller's durable workspace.
//   preview, isolated-read, scratch
//                    each open is a FRESH, temporary folder, under either role: made by host/temp-workspace.js strictly - in the
//                    plugin's own folder of the OS temp directory with its owner record written before the folder exists, or
//                    not at all and the open is refused (never the plain temp folder, which no sweep looks in) - swept by a
//                    later run when this process is provably gone, removed at the end of this process if nothing removed it
//                    before, and removed by its release (removeTempWorkspace: the record last, and forgotten only once the
//                    folder is gone). It is never inside the persistent folder: a `workspaceDir` that is, holds, or sits inside
//                    the temporary root is refused when the adapter is made, by real path, and each folder made is checked again.// Under the hosting profile, or with no workspace folder, the port serves only the temporary purposes and says so in `purposes`,
// so an operation that needs apply is refused at admission.
//
// LIMITS of the temporary opens: at most `maxTemporary` folders made by this adapter and not yet removed - live opens and
// folders a release or failed open could not remove alike (each open retries removing those first); a further open is refused
// before any folder is made. And at most `maxTemporaryBytes` UTF-8 bytes of text written through writeTextAtomic held in one
// workspace (a write that would pass it is refused before it is made). That is the whole of what is counted: not folders, empty
// entries, the store's own temporary files, anything the SDK's store writes by other means, or the volume's allocation - a
// budget on that text, not a disk quota, and never claimed as one. Its invariant is that the count is never below the bytes
// of that text on the disk:
//   - counted by key as the SDK names it, the key copied when the call is made and refused unless each segment is canonical
//     (not empty, '.', '..', and holding no separator or NUL), so no two keys the budget tells apart are joined by the store into
//     one another's file or out of the folder: a rewrite replaces the bytes it counted, and a deletion - by key or by prefix -
//     frees them only when nothing else is under way on the key AND the key's file is then seen gone from the disk (an lstat
//     that answers ENOENT or ENOTDIR): the SDK's store answers a deletion it did not make (its lstat failed), so an answer is
//     not proof, and any doubt keeps the charge;
//   - a write still under way holds its bytes as well as the ones it replaces, until it ends; a write that fails counts the
//     larger of the old text and the new (either may be what is left);
//   - calls on one key that overlap (two writes, a write and a deletion, a write and a prefix deletion covering it) keep the
//     larger count until the key is quiet: the store does not say which landed last; a deletion that overlapped a write frees
//     nothing;
//   - two keys that are one file on the volume (a case-folding one) are counted twice.
//// RELEASE. Once: every call on the storage it handed out is refused from the moment release begins; release then waits for the
// calls already under way to settle (engine/transport/workspace-storage-guard.js), and only then removes a temporary folder - so no write
// that was in flight can put the folder back after it went. It never rejects: a temporary folder that cannot be removed (Windows
// can keep a handle open) is counted in state().leftover, retried by the next open, and otherwise left to the end of the
// process and the next run's sweep, which know it by its owner record. A folder a session over it was not CONFIRMED disposed on
// is not one of those leftovers (UNDRAINED, below).
// An open that fails after it made its folder tries to remove that folder before it rejects (a failure to is a leftover). So does
// one whose strict make threw leaving things its rollback could not remove (`partial`, host/temp-workspace.js: exactly what is on
// the disk - the folder, its record or the file beside it, a staged copy of either): this adapter made them, so EACH counts
// against maxTemporary until a later open confirms it gone (removePartialWorkspace, which answers what is still there).
//
// withStorageSession(port, request, { make, dispose?, cancel?, drain? }, run) is the order of a session over the storage: what an
// SDK instance is to its workspace. It opens the storage, makes the owner session with `make(storage)`, and runs `run(session,
// { child })`; `child(makeChild)` makes a child session over the SAME storage - a child gets nothing to release with. A
// cancellation that lands while the storage is being opened makes no session and runs nothing; one after that refuses new
// children. Whichever way the run ends - a value, an error, a cancellation - the clean-ups are each attempted, each protected
// from the others: unsubscribe, the wait for the storage calls under way, the children's disposal newest first, then the
// owner's, then the release. A clean-up that fails (a refused disposal included) is never reported as success. A cancellation
// closes the storage at once (for this adapter's opens; another port's storage closes at its release), but nothing is disposed
// while the run still holds the session: the SDK refuses to dispose a session with a call under way, and a session disposed
// under its own call would claim storage that is gone. A run that ignores cancellation is therefore waited for; its storage
// calls are refused meanwhile.
// THE DRAIN is the SDK's own. A call the run started and did not wait for keeps the session in use after the run ends; the SDK
// then refuses dispose() with SESSION_IN_USE and, from that first refusal, admits no new call. Such a refusal is asked again
// after the storage calls under way settle and a pause (`drain`: attempts and waitMs), so the disposal lands once that call
// ends, and only then is the folder removed. A session that still refuses after the last attempt is a failure; any other
// refusal is final for the drain at once. Neither is a disposal.
// UNDRAINED. A session the drain did not see disposed - the attempts ran out, or the disposal was refused another way - may
// still be at work over its folder, and an expired drain proves nothing about the call under way. So its folder is neither
// removed nor reused, and is not an ordinary leftover: it keeps its slot against maxTemporary (and an apply session keeps the
// one apply open taken), and each later open asks the sessions not yet disposed again, children newest first, then the owner.
// Only once every one of them is disposed is the folder an ordinary leftover, removed by that open. A process that ends ends
// the sessions with it: the end of the process removes the folder (it is still registered), or a later run's sweep once this
// process is provably gone (its owner record is still there) - never a later open of this process on a guess.
//// What this adapter does NOT show: cross-process exclusion of the persistent folder (that is the records port's leases, not
// storage); durability past a power loss (it writes as the SDK's store does: a write to a temporary file, then a rename); and
// the prototype gates above.
const fs = require('node:fs');
const path = require('node:path');
const { STORAGE_PURPOSES, takeStorage, takeStorageRequest, takeStorageOpened } = require('../../../engine/ports/storage.js');
const { takeCancel } = require('../../../engine/ports/cancel.js');
const { guardWorkspaceStorage } = require('../../../engine/transport/workspace-storage-guard.js');
const { makeTempWorkspace, removeTempWorkspace, removePartialWorkspace, workspaceParent } = require('../temp-workspace.js');
// How a session is ended when the caller names no `dispose`: the SDK's own dispose(), called so that a refusal THROWS. (The
// plugin's engine/transport/sdk-lifetime.js disposeSdk swallows a refusal by design, for clean-ups that must not fail a finished run; here a
// refused disposal is a failure the caller is told of - see endAll.) An object without dispose() has nothing to end.
function disposeSession(made) {
  if (made && typeof made.dispose === 'function') made.dispose();
}

const PROFILES = Object.freeze(['local', 'hosting']);
const TEMPORARY_PURPOSES = Object.freeze(STORAGE_PURPOSES.filter((purpose) => purpose !== 'apply'));
// What a temporary folder's name starts with, so a folder left behind says whose it was (host/temp-workspace.js names it
// `<prefix><pid>-<random>`).
const TEMPORARY_PREFIX = 'model-app-storage-';
const DEFAULT_MAX_TEMPORARY = 16;
// The SDK keeps the artifacts it fetched in its workspace: a large app's forms, views and pages are a few megabytes. The default
// leaves room for that many times over and still stops a runaway writer long before a disk fills.
const DEFAULT_MAX_TEMPORARY_BYTES = 256 * 1024 * 1024;
// The guard closing a storage this adapter handed out, the wait for its calls under way, and `quarantine(retire)` - the folder this
// release must not remove until `retire()` answers true (a session over it is not yet disposed: see UNDRAINED and endAll): kept off
// the object the port answers (the contract's { storage, release } has nothing else) so only withStorageSession reaches them.
const GUARDS = new WeakMap();
// The SDK refuses to dispose a session while one of its calls is under way, with this code, and from the first refused attempt
// it admits no new call (it answers SESSION_DISPOSED), so a refusal of this kind ends by itself once that call settles: the
// drain asks again, a bounded number of times. Any other refusal is final at once.
const IN_USE = 'SESSION_IN_USE';
const DEFAULT_DRAIN = Object.freeze({ attempts: 20, waitMs: 50 });
const sleepFor = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

const isWholeAtLeastOne = (n) => Number.isSafeInteger(n) && n >= 1;
const keyId = (key) => JSON.stringify(key);
const startsWith = (key, prefix) => prefix.length <= key.length && prefix.every((segment, i) => key[i] === segment);
// The SDK names its files by safe ids (it refuses '..' itself), so a canonical segment refuses nothing it writes today.
const isSegment = (segment) => typeof segment === 'string' && segment !== '' && segment !== '.' && segment !== '..' && !/[\\/\0]/.test(segment);
const isKey = (key) => Array.isArray(key) && key.length > 0 && key.every(isSegment);
const KEY_RULE = 'the key is an array of one or more segments, none empty, \'.\' or \'..\', and none holding a separator or NUL';

// The byte budget of one temporary workspace, around the SDK's store (see LIMITS at the top of this file): `{ storage, counted }`,
// the store to hand out and the bytes it counts now. Every other method is the store's own, called on it.
// Each key is copied when the call is made, and only the copy is handed on and counted: a caller that changes its array while
// the call is under way changes neither what is written or deleted nor what the budget forgets.
const ownKey = (key) => (isKey(key) ? Object.freeze([...key]) : key);
// `confirm.absent(key)` answers whether the key's file is gone from the disk now; only a deletion it confirms frees bytes.
function budgeted(inner, maxBytes, confirm) {
  if (!confirm || typeof confirm.absent !== 'function') throw new TypeError('budgeted: confirm.absent(key) is a function');
  const isAbsent = async (key) => { try { return (await confirm.absent(key)) === true; } catch { return false; } };
  // key id -> { key, bytes, writes, deletes, overlap }: `bytes` is what the key is counted for; `writes` and `deletes` the calls
  // on it under way; `overlap` that, since the key was last quiet, two of those calls (or one and a prefix deletion covering
  // it) were under way at once - the store does not say which landed last, so the key keeps the larger count.
  const keys = new Map();
  const prefixes = new Set(); // the prefix deletions under way, each its own frozen key
  const state = { used: 0, pending: 0 };
  const entryOf = (key) => {
    const id = keyId(key);
    if (!keys.has(id)) keys.set(id, { key, bytes: 0, writes: 0, deletes: 0, overlap: false });
    return keys.get(id);
  };
  const covered = (entry) => [...prefixes].some((prefix) => startsWith(entry.key, prefix));
  const busy = (entry) => entry.writes + entry.deletes > 0 || covered(entry);
  const count = (entry, bytes) => { state.used += bytes - entry.bytes; entry.bytes = bytes; };
  // Quiet again: no call on the key is under way. The doubt ends with it; a key counted for nothing is forgotten.
  const settle = (entry) => {
    if (busy(entry)) return;
    entry.overlap = false;
    if (entry.bytes === 0) keys.delete(keyId(entry.key));
  };
  const start = (entry, kind) => {
    if (busy(entry)) entry.overlap = true;
    entry[kind] += 1;
  };
  const out = {
    async readText(key) { return inner.readText(ownKey(key)); },
    async writeTextAtomic(given, text) {
      const key = ownKey(given);
      if (!isKey(key)) throw new TypeError(`storage.writeTextAtomic: ${KEY_RULE}`);
      if (typeof text !== 'string') throw new TypeError('storage.writeTextAtomic: the text written is a string');
      const bytes = Buffer.byteLength(text, 'utf8');
      const entry = entryOf(key);
      // What the write replaces is freed only when nothing else is under way on the key: otherwise either may be what is left.
      const replaced = busy(entry) ? 0 : entry.bytes;
      if (state.used - replaced + state.pending + bytes > maxBytes) {
        settle(entry);
        throw new Error(`storage.writeTextAtomic: the write would pass this temporary workspace's byte budget (${maxBytes} bytes); nothing was written`);
      }
      start(entry, 'writes');
      state.pending += bytes;
      let ok = false;
      try {
        await inner.writeTextAtomic(key, text);
        ok = true;
      } finally {
        state.pending -= bytes;
        entry.writes -= 1;
        // A write that failed may have left the old text or the new: the larger. One that overlapped another call on the key
        // keeps the larger of what is counted and what it wrote.
        const landed = ok ? bytes : Math.max(entry.bytes, bytes);
        count(entry, entry.overlap ? Math.max(entry.bytes, landed) : landed);
        settle(entry);
      }
    },
    async deleteFile(given) {
      const key = ownKey(given);
      if (!isKey(key)) throw new TypeError(`storage.deleteFile: ${KEY_RULE}`);
      const entry = entryOf(key);
      start(entry, 'deletes');
      let gone = false;
      try {
        await inner.deleteFile(key);
        // Asked while the deletion is still counted as under way, so a write that starts meanwhile is an overlap.
        gone = await isAbsent(key);
      } finally {
        entry.deletes -= 1;
        // Freed only by a deletion that answered, whose file is then seen gone, with nothing else under way on the key: a write
        // that overlapped it may have landed after it.
        if (gone && !entry.overlap) count(entry, 0);
        settle(entry);
      }
      return undefined;
    },
    async deleteByPrefix(given) {
      const prefix = ownKey(given);
      if (!isKey(prefix)) throw new TypeError(`storage.deleteByPrefix: ${KEY_RULE}`);
      for (const entry of keys.values()) if (startsWith(entry.key, prefix) && busy(entry)) entry.overlap = true;
      prefixes.add(prefix);
      const gone = new Set();
      try {
        await inner.deleteByPrefix(prefix);
        for (const entry of [...keys.values()]) if (startsWith(entry.key, prefix) && await isAbsent(entry.key)) gone.add(entry);
      } finally {
        prefixes.delete(prefix);
        for (const entry of [...keys.values()]) {
          if (!startsWith(entry.key, prefix)) continue;
          if (gone.has(entry) && !entry.overlap && entry.writes === 0) count(entry, 0);
          settle(entry);
        }
      }
      return undefined;
    },
  };
  // The two optional methods only where the store has them: the SDK tests for their presence.
  if (typeof inner.ensureContainer === 'function') out.ensureContainer = async (prefix) => inner.ensureContainer(ownKey(prefix));
  if (typeof inner.exists === 'function') out.exists = async (key) => inner.exists(ownKey(key));
  return { storage: out, counted: () => state.used + state.pending };
}

// Whether a key's file is gone from a workspace folder: only ENOENT or ENOTDIR says so; any other answer (a denied lstat) is doubt.
async function absentFrom(dir, key) {
  try {
    await fs.promises.lstat(path.join(dir, ...key));
    return false;
  } catch (error) {
    return !!error && (error.code === 'ENOENT' || error.code === 'ENOTDIR');
  }
}

// Whether `inner` is `outer` or inside it, by real path where the folder exists (a link or a junction is followed), and ignoring
// letter case on Windows, whose volumes fold it by default.
function realOrResolved(dir) {
  try { return fs.realpathSync.native(dir); } catch { return path.resolve(dir); }
}
function within(inner, outer) {
  const fold = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const a = fold(realOrResolved(inner));
  const b = fold(realOrResolved(outer));
  const rel = path.relative(b, a);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * @param {object} [options]
 * @param {'local' | 'hosting'} [options.profile] 'local' by default
 * @param {string} [options.workspaceDir] the persistent workspace folder (absolute); apply is served only with it, under 'local'
 * @param {number} [options.maxTemporary] how many temporary workspaces may be open at once
 * @param {number} [options.maxTemporaryBytes] the UTF-8 bytes of text one temporary workspace may hold
 * @param {object} [options.deps] test seams: makeTempWorkspace(prefix) -> folder, createWorkspaceStorage(folder) -> WorkspaceStorage, rmSync, removePartialWorkspace(partial)
 */
function createNodeStorage({ profile = 'local', workspaceDir, maxTemporary = DEFAULT_MAX_TEMPORARY, maxTemporaryBytes = DEFAULT_MAX_TEMPORARY_BYTES, deps = {} } = {}) {
  if (!PROFILES.includes(profile)) throw new TypeError(`createNodeStorage: profile is one of ${PROFILES.join(', ')}`);
  if (workspaceDir !== undefined && (typeof workspaceDir !== 'string' || !path.isAbsolute(workspaceDir))) {
    throw new TypeError('createNodeStorage: workspaceDir is an absolute folder path');
  }
  if (!isWholeAtLeastOne(maxTemporary)) throw new TypeError('createNodeStorage: maxTemporary is a whole number, 1 or more');
  if (!isWholeAtLeastOne(maxTemporaryBytes)) throw new TypeError('createNodeStorage: maxTemporaryBytes is a whole number, 1 or more');
  // Strict: a temporary folder is made in the plugin's own temp folder, recorded before it exists, or not at all - never the
  // plain-temp fallback, which no later run's sweep would find (host/temp-workspace.js, STRICT ALLOCATION).
  const makeFolder = deps.makeTempWorkspace || ((prefix) => makeTempWorkspace(prefix, { strict: true }));
  // The SDK's store, loaded on the first open: host/maker-sdk.js loads the whole bundle, which a port that is never opened should
  // not pay for.
  const createWorkspaceStorage = deps.createWorkspaceStorage || ((dir) => require('../maker-sdk.js').createNodeWorkspaceStorage(dir));
  // removeTempWorkspace takes the owner record LAST and forgets the folder (for the end of the process) only once it is gone, so
  // a removal that fails leaves a folder the end of the process and a later sweep still know as this run's.
  const removeFolder = deps.rmSync ? (dir) => deps.rmSync(dir, { recursive: true, force: true }) : (dir) => removeTempWorkspace(dir);
  const servesApply = profile === 'local' && workspaceDir !== undefined;
  // The persistent folder and the temporary ones are kept apart by their REAL roots, checked here, before any folder is made:
  // a persistent folder that is, or holds, the OS temp folder or the plugin's folder in it would receive every temporary
  // open (and a sweep's removals); one inside the plugin's temp folder could be taken by a sweep. Each folder made is checked
  // again after it is made (a link can move a root later).
  if (servesApply) {
    // The OS temp folder is the plugin's folder's parent (host/temp-workspace.js joins its name onto it), so it is read from there:
    // every temp root this adapter uses comes from the one maker of workspace folders, which no script bypasses.
    const parent = workspaceParent();
    const tempRoots = [path.dirname(parent), parent];
    if (tempRoots.some((root) => within(root, workspaceDir)) || within(workspaceDir, parent)) {
      throw new TypeError('createNodeStorage: workspaceDir must be apart from the temporary folder root (neither one inside the other)');
    }
  }
  const purposes = Object.freeze(servesApply ? [...STORAGE_PURPOSES] : [...TEMPORARY_PURPOSES]);

  const counts = { refused: 0 };
  const live = new Set(); // every open not yet released: { purpose, dir? }
  const temporary = new Map(); // the folder of each live temporary open -> the bytes its budget counts now, in the order made
  // Folders a release or a failed open could not remove -> how to remove each, and how many things on the disk it is (1 for a folder;
  // a failed make's `partial`: what removePartialWorkspace last answered is still there). They count against maxTemporary until a
  // later open removes them: the bound is on what this adapter has made and not removed, not only on the live opens.
  const leftovers = new Map();
  const removePartial = deps.removePartialWorkspace || ((partial) => removePartialWorkspace(partial));
  const tryRemove = (key, remove = () => removeFolder(key), count = 1) => {
    try { remove(); leftovers.delete(key); } catch (error) {
      leftovers.set(key, { remove, count: Array.isArray(error && error.partial) && error.partial.length > 0 ? error.partial.length : count });
    }
  };
  const leftoverCount = () => [...leftovers.values()].reduce((sum, { count }) => sum + count, 0);
  // UNDRAINED: the folder of each released open whose sessions are not all shown disposed -> { retire, apply }. `retire()` asks them
  // again and answers true only once every one is disposed; anything else (false, a throw) is "not yet" - never "gone".
  const undrained = new Map();
  let applyOpen = false;
  const retireUndrained = () => {
    for (const [dir, { retire, apply }] of [...undrained]) {
      let disposed = false;
      try { disposed = retire() === true; } catch { disposed = false; }
      if (!disposed) continue;
      undrained.delete(dir);
      if (apply) applyOpen = false;
      else leftovers.set(dir, { remove: () => removeFolder(dir), count: 1 });
    }
  };
  const undrainedTemporary = () => [...undrained.values()].filter((entry) => !entry.apply).length;
  const refuse = (message) => { counts.refused += 1; return Promise.reject(new TypeError(message)); };

  function handOut(inner, entry, onRelease) {
    const guard = guardWorkspaceStorage(inner, () => {
      counts.refused += 1;
      return new Error(`storage (${entry.purpose}): this workspace was released; nothing more is read or written through it`);
    });
    live.add(entry);
    let releasing = null;
    let retire = null;
    const release = () => {
      if (releasing === null) {
        releasing = (async () => {
          guard.close();
          await guard.settled();
          try {
            onRelease(retire);
          } finally {
            live.delete(entry);
          }
        })();
      }
      return releasing;
    };
    const opened = { storage: guard.storage, release };
    GUARDS.set(opened, { guard, quarantine: (fn) => { retire = fn; } });
    return opened;
  }

  async function open(request) {
    const taken = takeStorageRequest(request);
    if (taken.problems.length) return refuse('storage.open: { role, purpose } (apply is the provision role only)');
    const { purpose } = taken.value;
    if (!purposes.includes(purpose)) return refuse(`storage.open: the purpose ${purpose} is not one this host serves (${purposes.join(', ')})`);
    retireUndrained();
    if (purpose === 'apply') {
      if (undrained.has(workspaceDir)) throw new Error('storage.open: a session over the apply workspace is not yet disposed; it is not opened again until it is');
      if (applyOpen) throw new Error('storage.open: the apply workspace is already open; release it first');
      const inner = createWorkspaceStorage(workspaceDir);
      applyOpen = true;
      // An apply session not shown disposed keeps the one apply open taken (UNDRAINED): no second writer of the folder meanwhile.
      return handOut(inner, { purpose }, (retire) => {
        if (retire) undrained.set(workspaceDir, { retire, apply: true });
        else applyOpen = false;
      });
    }
    // The command may be asking Windows who its user is (host/windows-folder-acl.js ASKED EARLY). Waited for before the count below, which holds for the folder made right after it.
    const asked = require('../windows-folder-acl.js').userAnswer();
    if (asked !== null) await asked;
    for (const [key, { remove, count }] of [...leftovers]) tryRemove(key, remove, count);
    if (temporary.size + leftoverCount() + undrainedTemporary() >= maxTemporary) {
      throw new Error(`storage.open: at most ${maxTemporary} temporary workspaces are open at once; release one first`);
    }
    let dir;
    try {
      dir = makeFolder(TEMPORARY_PREFIX);
    } catch (error) {
      const { partial } = error || {};
      if (Array.isArray(partial) && partial.length > 0) tryRemove(partial[0].path, () => removePartial(partial), partial.length);
      throw error;
    }
    let budget;
    try {
      if (servesApply && within(dir, workspaceDir)) throw new Error('storage.open: a temporary workspace was made inside the persistent one; it is not used');
      budget = budgeted(createWorkspaceStorage(dir), maxTemporaryBytes, { absent: (key) => absentFrom(dir, key) });
    } catch (error) {
      tryRemove(dir);
      throw error;
    }
    temporary.set(dir, budget.counted);
    return handOut(budget.storage, { purpose, dir }, (retire) => {
      temporary.delete(dir);
      // A folder a session over it may still be using (not shown disposed) is not removed by this release, and is not a leftover
      // yet: it keeps its slot, and later opens ask its sessions again (UNDRAINED). Its calls through this storage are refused
      // already, but a call the SDK started before may still be at work over the folder.
      // A folder that cannot be removed (Windows can keep a handle open) is retried by the next open, and left for the end of
      // the process and the next run's sweep (host/temp-workspace.js), which know it by its owner record.
      if (retire) undrained.set(dir, { retire, apply: false });
      else tryRemove(dir);
    });
  }

  return Object.freeze({
    port: Object.freeze({ open, purposes }),
    // What the adapter holds now: `allocated` temporary folders of live opens, `live` opens of any purpose, `refused` calls
    // refused as misuse (a bad request, a purpose not served, a call after release), `leftover` folders a release or failed open
    // could not remove and no later open has removed yet, `undrained` folders (apply's included) whose sessions are not yet shown
    // disposed (UNDRAINED), and the live temporary `folders`, in the order they were made.
    state: () => Object.freeze({ allocated: temporary.size, live: live.size, refused: counts.refused, leftover: leftoverCount(), undrained: undrained.size, folders: Object.freeze([...temporary.keys()]) }),
    // The bytes the budgets of the live temporary opens count now (LIMITS), for the tests of the budget's invariant.
    counted: () => [...temporary.values()].reduce((sum, counted) => sum + counted(), 0),
  });
}

function cancelledError() {
  const error = new Error('the session was cancelled');
  error.name = 'CancelledError';
  error.code = 'CANCELLED';
  return error;
}

/**
 * Open storage, run a session over it, and end everything in order (see the top of this file).
 * @param {object} port a storage port
 * @param {{ role: string, purpose: string }} request
 * @param {{ make: (storage: object) => object, dispose?: (session: object) => void, cancel?: object, drain?: { attempts?: number, waitMs?: number, sleep?: (ms: number) => Promise<void> } }} options
 *   `drain`: how often a disposal refused with SESSION_IN_USE is asked again (`attempts`, 20 by default), and the pause before
 *   each (`waitMs`, 50 by default; `sleep` is a test seam)
 * @param {(session: object, tools: { child: (makeChild: (owner: object, storage: object) => object) => object }) => Promise<unknown>} run
 */
async function withStorageSession(port, request, options, run) {
  const taken = takeStorage(port);
  if (taken.problems.length) throw new TypeError('withStorageSession: a storage port is needed');
  if (!options || typeof options.make !== 'function') throw new TypeError('withStorageSession: options.make is a function');
  if (typeof run !== 'function') throw new TypeError('withStorageSession: run is a function');
  const dispose = options.dispose || disposeSession;
  const drain = { ...DEFAULT_DRAIN, sleep: sleepFor, ...(options.drain || {}) };
  if (!Number.isSafeInteger(drain.attempts) || drain.attempts < 0) throw new TypeError('withStorageSession: options.drain.attempts is a whole number, 0 or more');
  if (!Number.isSafeInteger(drain.waitMs) || drain.waitMs < 0) throw new TypeError('withStorageSession: options.drain.waitMs is a whole number of milliseconds');
  if (typeof drain.sleep !== 'function') throw new TypeError('withStorageSession: options.drain.sleep is a function');
  const cancel = options.cancel === undefined ? null : takeCancel(options.cancel);
  if (cancel && cancel.problems.length) throw new TypeError('withStorageSession: options.cancel is a cancel port');
  if (cancel && cancel.port.isCancelled()) throw cancelledError();

  const raw = await taken.port.open(request);
  const opened = takeStorageOpened(raw);
  if (opened.problems.length) throw new TypeError('withStorageSession: the storage port answered an open that is not { storage, release }');
  const control = GUARDS.get(raw) || null;
  const guard = control && control.guard;
  const children = [];
  const state = { ended: false, cancelled: false };
  const isCancelled = () => state.cancelled || (cancel !== null && cancel.port.isCancelled());
  let unsubscribe = null;
  let session;
  let primary = null;
  try {
    // Cancelled while the storage was being opened: no session is made and nothing runs; the storage is released below.
    if (isCancelled()) throw cancelledError();
    if (cancel) {
      unsubscribe = cancel.port.subscribe(() => {
        state.cancelled = true;
        if (guard) guard.close();
      });
    }
    session = options.make(opened.value.storage);
    if (isCancelled()) throw cancelledError();
    const child = (makeChild) => {
      if (state.ended) throw new Error('withStorageSession: the session has ended; no child is made over released storage');
      if (isCancelled()) throw cancelledError();
      const made = makeChild(session, opened.value.storage);
      children.push(made);
      return made;
    };
    let outcome;
    try {
      outcome = { value: await run(session, Object.freeze({ child })) };
    } catch (error) {
      outcome = { error };
    }
    if (isCancelled()) throw cancelledError();
    if ('error' in outcome) throw outcome.error;
    return await endAll(outcome.value);
  } catch (error) {
    primary = { error };
    await endAll(undefined);
    throw error;
  }

  // Every clean-up runs, each protected from the others: unsubscribing, the drain, each disposal (children newest first, then the
  // owner) and the release. A clean-up that fails - an unsubscribe that throws, a session that refuses to be disposed - never
  // skips the next, and never lets the session read as a success: after a run that succeeded it rejects with an AggregateError
  // of them; after a run that failed the run's own failure is kept. Runs once.
  // The drain is the SDK's own: a disposal it refuses because one of the session's calls is still under way (SESSION_IN_USE - a
  // call the run started and did not wait for) is asked again after the storage calls under way settle and a pause, up to
  // `drain.attempts` times. A session that still refuses after that, or refuses another way, is a failure and is NOT disposed:
  // its folder is quarantined (UNDRAINED) - the release neither removes it nor frees its slot, and later opens ask the sessions
  // not yet disposed again, in the same order. The storage is released either way: its guard already refuses every further call.
  async function endAll(value) {
    if (state.ended) return value;
    state.ended = true;
    const failures = [];
    const undisposed = [];
    const attempt = async (step) => { try { await step(); } catch (error) { failures.push(error); } };
    const disposeDrained = async (made) => {
      // Anything that ends this before a disposal is seen - a refusal, the attempts run out, or the wait between two asks itself
      // failing - leaves the session undisposed: a failed wait is not a disposal.
      try {
        for (let asked = 0; ; asked += 1) {
          try {
            dispose(made);
            return;
          } catch (error) {
            const busy = !!error && error.code === IN_USE;
            if (!busy || asked >= drain.attempts) throw error;
          }
          if (guard) await guard.settled();
          await drain.sleep(drain.waitMs);
        }
      } catch (error) {
        undisposed.push(made);
        throw error;
      }
    };
    if (unsubscribe !== null) await attempt(() => { unsubscribe(); });
    if (guard) await attempt(() => guard.settled());
    for (const made of children.reverse()) await attempt(() => disposeDrained(made));
    if (session !== undefined) await attempt(() => disposeDrained(session));
    // Asked again by a later open, in the order they were refused (children newest first, the owner last); true only once every
    // one has been disposed - a refusal stops there, so an owner is never disposed before its children.
    if (undisposed.length && control) {
      control.quarantine(() => {
        while (undisposed.length) {
          dispose(undisposed[0]);
          undisposed.shift();
        }
        return true;
      });
    }
    await attempt(() => opened.value.release());
    if (failures.length && primary === null) throw new AggregateError(failures, 'withStorageSession: the session could not be ended cleanly');
    return value;
  }
}

// `budgeted` is exported for its own tests: the accounting under calls that overlap, which the port's cases cannot reach.
module.exports = { createNodeStorage, withStorageSession, budgeted, TEMPORARY_PREFIX };
