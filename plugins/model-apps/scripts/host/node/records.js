'use strict';
// The `records` port for a Node host (engine/ports/records.js defines it): the records of ONE workspace folder on this machine, in today's files, through today's lock and write helpers.
//
// WIRED FOR READS ONLY. ./records-reader.js makes it with no unguarded grant and calls only `read` and `list`: the teardown preview (../app-teardown-plan.js) and
// the teardown apply's page readers (../teardown-records.js) read the page-ownership receipts through it. No production path takes a lease or writes through it (its tests, scripts/tests/host-node-records*.test.js, do): it is meant to
// take over the record keeping of host/apply-snapshot-store.js, host/record-lease.js and host/app-operation-lease.js once each caller's cut-over gates are met; until then those modules are what runs, and this adapter only reuses their helpers.
//
//   const { port } = createNodeRecords({ root: '/abs/app/.maker-workspace', clock: createNodeClock() });
//   await port.withLease('apply-snapshot.json', { family: 'snapshot' }, (lease) => port.replaceUnderLease(lease, name, bytes));
//
// THE ROOT is an existing plain folder (host/safe-fs.js assertSafeOutputDir), anchored by its (device, inode) when the adapter is made and checked again
// before every operation: a folder that was replaced or moved rejects the call. LIMIT: (device, inode) is the whole identity - no handle is held (Node opens
// by path only, so a held one would not confine a read) - and a folder deleted and made again under a REUSED inode is not told apart (./records-reader.js).
//
// NAMES. A logical name keeps its separators; ./records-names.js spells it as a file name in the flat folder (every name
// today's scripts write is its own spelling, so one record is one file to both) and proves the spelling has no aliases.
//
// WHAT IS DECLARED: persistent; coordination 'workspace' (every process on this machine that uses the folder through these
// helpers is excluded; another machine on a shared folder is not judged - its owners are 'unknown', never dead);
// writes 'under-lease'; families { record: 'upsert', snapshot: 'upsert', app: 'none', pages: 'none' }; unguarded, by default
// every action the namespace names - { 'distrust-marker': ['create', 'retire'], 'page-ownership': ['create-if-absent',
// 'retire'], 'page-published': ['replace'], 'deployed-baseline': ['replace'] } - or the narrower grant `options.unguarded`
// gives (today's writers write those without a lock of their own); the owner service. NOT advertised: 'cas' (a version is the
// SHA-256 of the bytes, so it repeats when the same bytes are written again, and the folder has no compare-and-swap).
//
// THE LEASES are today's lock files, taken by today's code: the record family by acquireLease with an owner stamp and the
// proven-gone rule (host/record-lease.js: LEASE_ATTEMPTS tries, LEASE_WAIT_MS apart), the app and pages families by takeLockFile
// (one stamp for both pages locks, canonical then legacy, released in reverse by releaseLockFile), the snapshot family by
// acquireLease with today's { pid, at } token and its rule (a numeric time: the pid's liveness here, whichever machine wrote the
// token; no readable token: the lock's age past LEASE_STALE_MS - on this adapter's clock, which is Date.now in production).
// Every lease is advisory and local, with the two weaknesses the port states (`description.leases`). Only the WAIT between two record-family
// attempts changed: it is asynchronous (clock.sleep), and an in-process release of the same lock wakes it at once, so a holder
// in this process can release while another task waits. Every file operation of a call is synchronous, with no await between
// a check and the action it guards: two tasks in one process are competitors for the same lock file, as two processes are
// (this process's own stamp is alive, so the second is busy or waits) - never reentrant and never interleaved inside a step.
// A borrow is of an active handle this adapter gave, of the same family and the same ordered lock files (an identical name, or
// a name the volume answers with the same file), and the holder releases only after every borrow it lent settled.
//
// WRITES, their commit point and what an outcome means. Every `done` is what a read then finds, with no other writer between:
// the bytes on disk and their version (a removal or a retirement: absent). Bytes on disk over `maxRecordBytes` (which a read
// answers 'too-large') are refused as misuse before anything is written.
//   replaceUnderLease  writeFileAtomic (a temporary file beside the record, fsynced, renamed over it). Committed at the
//                      rename. A failure before it rejects (nothing changed); a rename that fails answers `uncertain` (a
//                      network volume may have applied it); `done` carries the SHA-256 of the bytes on disk.
//   removeUnderLease   unlink (retire: the same; absent is done). After a failure a name gone is done and a file still there
//                      is `uncertain`: no lstat can prove it is the file the unlink failed on, untouched (an id is reused).
//   createExclusive    writeFileSafe { exclusive } (a hard link that refuses a taken name): committed at the link; a taken
//                      name is conflict; a failure with the name now present is `uncertain`, absent rejects; published with its
//                      staging name left beside it (two names: a read answers 'unsafe') is `uncertain`, and said. Not fsynced
//                      (today's helper is not): durable across a process restart, not a power loss. A file system without hard
//                      links (FAT, exFAT, some shares) rejects every exclusive create. The snapshot record and a distrust
//                      marker are never created exclusively (the namespace's `exclusive`): misuse. A quarantine marker or
//                      archive whose name is taken and whose other name is the staged name of its own install (one cut
//                      between its link and that name's removal) has that staged name removed first, as today's
//                      continuation does (./records-install.js releaseOwnStaged); the answer is still conflict.
//   publish, retire    unguarded, each as today's writer of that kind writes it (./records-unguarded.js), the page kinds only
//                      under a live lease this adapter lent of the family their row names. A staging name is today's,
//                      shared by every writer of that name: one publication at a time per name is the caller's
//                      precondition (the port's), and two at once are outside the contract.
// After a restart a record reads back as its last committed write; a `.tmp` left behind is staging, never a record nor listed.
//
// READS. A record is read only when it is a regular file with one link (lstat) whose open descriptor is that same file (dev, ino),
// with exactly one link before and after the read and within the size bound before anything is allocated - else 'not-a-file',
// 'unsafe', 'denied' (EACCES, EPERM, EBUSY) or, past `maxRecordBytes`, 'too-large' - and the folder is checked again after. An
// OPENED record whose link count is not one refuses the whole listing ('unsafe'): its entry vanishing next proves no absence.
// LISTINGS. A listing is one state as far as this process's writes go (each call's file work is synchronous); against other writers
// it is revalidated, not a snapshot (the port's `complete: true`): two enumerations, with every matching entry's identity, size and
// modification time, agree around the reads (up to three tries, then 'unsafe'); a writer replacing a file and its times within one
// tick of the volume's clock is not seen. A name that spells no record but may be one under the prefix on a folding volume is listed
// 'unknown', never hidden (the receipt prefix, or any with `receiptNames`, by the receipts' one classifier, which lists no backup).
// Past `listMax` matches, `maxScan` folder entries or `maxListBytes` of reads, it is overflow (naming which, with `overflowBounds`).
//
// What is not shown: confinement against a process that swaps the folder's entries for links between checks (the checks are
// of names, as today's); hosting (a hosted store needs a shared coordination this folder does not give); the parent-app
// nesting check the in-memory host can make (the caller's obligation, proven by each operation's tests).

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const {
  takeRecords, takeLeaseOptions, leaseCovers, leaseNameProblem, lockNames, exclusiveCreateProblem, recordRule,
} = require('../../../engine/ports/records.js');
const { readableBytes } = require('../../../engine/ports/shape.js');
const { ownedCopy } = require('../../../engine/support/bytes.js');
const { acquireLease, releaseLease, writeFileAtomic, LEASE_STALE_MS, LEASE_FILE } = require('../apply-snapshot-store.js');
const { takeLockFile, releaseLockFile, startUnderWorkspaceLease } = require('../app-operation-lease.js');
const { ownerStamp, ownerState, processAlive } = require('../process-owner.js');
// The lease's bounds are the engine lease's own constants: the library binding (host/record-lease.js) only re-exports them, and makes a
// Node lease this adapter does not use.
const { LEASE_ATTEMPTS, LEASE_WAIT_MS } = require('../../../engine/state/record-lease.js');
const { assertSafeOutputDir, writeFileSafe } = require('../safe-fs.js');
const { redactFileData, redactOutput } = require('../output-redaction.js');
const { physicalOf, entryClassifier } = require('./records-names.js');
const { createNodeOwner } = require('./records-owner.js');
const { installStaged, releaseOwnStaged } = require('./records-install.js');
const { createUnguarded, frozenGrant } = require('./records-unguarded.js');

const isWin = process.platform === 'win32';
const DEFAULT_LIMITS = Object.freeze({ listMax: 256, maxScan: 4096, maxRecordBytes: 32 * 1024 * 1024, maxListBytes: 64 * 1024 * 1024 });
// The longest the record family's lease is waited for: the pauses between its LEASE_ATTEMPTS tries.
const RECORD_WAIT_MS = (LEASE_ATTEMPTS - 1) * LEASE_WAIT_MS;
const DENIED = new Set(['EACCES', 'EPERM', 'EBUSY']);
const ABSENT = new Set(['ENOENT', 'ENOTDIR']);
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

/**
 * @param {{ root: string, clock: { now: () => number, sleep: Function }, limits?: object, warn?: (message: string) => void,
 *   unguarded?: object, overflowBounds?: boolean, receiptNames?: boolean }} options `unguarded`: a narrower grant than every action
 *   the namespace names (copied when made); `overflowBounds: true`: an overflowing listing names its bound, `{ overflow: true, bound }` - 'matches'
 *   (`listMax`), 'scanned' (`maxScan`) or 'bytes' (`maxListBytes`) - for a caller that takes it (engine/ports/records.js `bounds`);
 *   `receiptNames: true`: EVERY listing classifies names as the receipts' one classifier does (./records-names.js entryClassifier)
 */
function createNodeRecords(options) {
  const { root, clock, limits = {}, warn } = options || {};
  const reportBounds = (options || {}).overflowBounds === true;
  const entryOf = entryClassifier((options || {}).receiptNames === true);
  const grant = frozenGrant((options || {}).unguarded);
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw new TypeError('createNodeRecords: root is an absolute folder path');
  if (!clock || typeof clock.now !== 'function' || typeof clock.sleep !== 'function') throw new TypeError('createNodeRecords: clock is a clock port');
  const bounds = { ...DEFAULT_LIMITS };
  for (const [key, value] of Object.entries(limits)) {
    if (!own(DEFAULT_LIMITS, key) || !(Number.isSafeInteger(value) && value > 0)) throw new TypeError(`createNodeRecords: limits.${key} is a positive integer bound`);
    bounds[key] = value;
  }
  assertSafeOutputDir(root);
  const anchor = fs.statSync(root, { bigint: true });
  if (!anchor.isDirectory()) throw new TypeError('createNodeRecords: root is a folder');
  const say = (message) => { if (typeof warn === 'function') { try { warn(message); } catch { /* a warning never fails a release */ } } };

  const counts = { refused: 0 };
  const live = new Set(); // engine leases held now
  const waits = new Set(); // lease waits not yet settled: the record family's, and the app family's for the workspace lease
  const handles = new WeakMap(); // handle -> lease
  const wakers = new Map(); // folded lock name -> wakes of record-family waits on it (a false wake only costs a try)
  const misuse = (message) => { counts.refused += 1; return Promise.reject(new TypeError(message)); };
  const misuseNow = (message) => { counts.refused += 1; throw new TypeError(message); };
  const validName = (name) => typeof name === 'string' && name.length > 0;
  const fileOf = (physical) => path.join(root, physical);

  // The folder is the one the adapter was made for: a folder, of the same identity.
  function checkRoot() {
    let st;
    try { st = fs.lstatSync(root, { bigint: true }); } catch (cause) { throw Object.assign(new Error('records: the workspace folder cannot be inspected', { cause }), { code: 'RECORDS_ROOT' }); }
    if (!st.isDirectory() || st.dev !== anchor.dev || st.ino !== anchor.ino) throw Object.assign(new Error('records: the workspace folder was replaced or moved'), { code: 'RECORDS_ROOT' });
  }
  // A READ's answer stands only for the folder checked before it: an entry missing because its folder went (or was swapped) is
  // not "no record", so read and list check the folder again after their file work. ENOTDIR at an entry of this flat folder means
  // the folder is not a folder at that moment, never absence: refused with the folder's error, whose message has no path.
  const notAFolder = (cause) => Object.assign(new Error('records: the workspace folder is not a folder', { cause }), { code: 'RECORDS_ROOT' });
  // Each method runs its file work synchronously; a throw becomes the promise's rejection.
  const settle = (work) => { try { return Promise.resolve(work()); } catch (error) { return Promise.reject(error); } };

  // ---- reading -------------------------------------------------------------------------------------------------------------
  // What is at a record's name: { absent } | { unreadable } | { st } (lstat, bigint). `forRead`: ENOTDIR is not absence (above).
  function inspect(physical, forRead = false) {
    let st;
    try { st = fs.lstatSync(fileOf(physical), { bigint: true }); } catch (error) {
      if (forRead && error && error.code === 'ENOTDIR') throw notAFolder(error);
      if (ABSENT.has(error && error.code)) return { absent: true };
      if (DENIED.has(error && error.code)) return { unreadable: 'denied' };
      throw error;
    }
    if (!st.isFile()) return { unreadable: st.isSymbolicLink() ? 'unsafe' : 'not-a-file' };
    if (st.nlink > 1n) return { unreadable: 'unsafe' };
    if (st.size > BigInt(bounds.maxRecordBytes)) return { unreadable: 'too-large' };
    return { st };
  }
  // At most `size` + 1 bytes from the descriptor: one byte more than its fstat said shows it grew, and the caller's size check
  // then refuses it - a file that keeps growing is never read to its end into memory.
  function readBounded(fd, size) {
    const buffer = Buffer.alloc(size + 1);
    let total = 0;
    for (let got = -1; got !== 0 && total < buffer.length; total += got) got = fs.readSync(fd, buffer, total, buffer.length - total, null);
    return buffer.subarray(0, total);
  }
  // The record's bytes: null when absent, { unreadable } or { bytes, version, st }. The descriptor must be the file the lstat saw
  // and still that size after the read; a rename landing in between is looked at again, a few times. `forRead` as for inspect.
  function readRecord(physical, forRead = false) {
    for (let attempt = 1; ; attempt += 1) {
      const seen = inspect(physical, forRead);
      if (seen.absent) return null;
      if (seen.unreadable) return seen;
      let fd;
      try { fd = fs.openSync(fileOf(physical), 'r'); } catch (error) {
        if (forRead && error && error.code === 'ENOTDIR') throw notAFolder(error);
        if (ABSENT.has(error && error.code) && attempt < 3) continue;
        if (ABSENT.has(error && error.code)) return null;
        if (DENIED.has(error && error.code)) return { unreadable: 'denied' };
        throw error;
      }
      try {
        const before = fs.fstatSync(fd, { bigint: true });
        // ino only: on Windows lstat can report dev 0 while fstat reports the volume serial, and both name one entry of this folder.
        if (before.ino !== seen.st.ino) { if (attempt < 3) continue; return { unreadable: 'unsafe' }; }
        // The lstat above judged the NAME; a second name, an unlink or growth can land between it and the open, so the descriptor is
        // judged before a byte is allocated: exactly one link (none: deleted, not what the name holds now; two: a second name), at most
        // `maxRecordBytes`, never read past it, and its link judged again after. A link refusal (`links`) is terminal for a listing.
        if (before.nlink !== 1n) return { unreadable: 'unsafe', links: true };
        if (before.size > BigInt(bounds.maxRecordBytes)) return { unreadable: 'too-large' };
        const data = readBounded(fd, Number(before.size));
        const after = fs.fstatSync(fd, { bigint: true });
        if (after.nlink !== 1n) return { unreadable: 'unsafe', links: true };
        if (BigInt(data.length) !== after.size || after.size !== before.size) { if (attempt < 3) continue; return { unreadable: 'unsafe' }; }
        return { bytes: new Uint8Array(data), version: sha256(data), st: before };
      } catch (error) {
        if (DENIED.has(error && error.code)) return { unreadable: 'denied' };
        throw error;
      } finally {
        fs.closeSync(fd);
      }
    }
  }

  function read(name) {
    if (!validName(name)) return misuse('records.read: name is non-empty text');
    return settle(() => {
      checkRoot();
      const physical = physicalOf(name);
      if (physical === null) return { unreadable: 'unsafe' };
      const got = readRecord(physical, true);
      checkRoot();
      if (got === null || got.unreadable) return got && { unreadable: got.unreadable };
      return { bytes: got.bytes, version: got.version };
    });
  }

  function probe(name) {
    if (!validName(name)) return misuse('records.probe: name is non-empty text');
    return settle(() => {
      checkRoot();
      const physical = physicalOf(name);
      if (physical === null) return { unreadable: 'unsafe' };
      const seen = inspect(physical);
      if (seen.absent) return { present: false };
      if (seen.unreadable) return { unreadable: seen.unreadable };
      // Opened and closed, so a file this user may not read answers 'denied' as a read would.
      try { fs.closeSync(fs.openSync(fileOf(physical), 'r')); } catch (error) {
        if (ABSENT.has(error && error.code)) return { present: false };
        if (DENIED.has(error && error.code)) return { unreadable: 'denied' };
        throw error;
      }
      return { present: true };
    });
  }

  // ---- listing -------------------------------------------------------------------------------------------------------------
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  // One enumeration of the folder: the entries under `prefix` as [{ physical, name, unknown? }], or the bound it went past. Only a
  // caller that asked (`overflowBounds`) is told the bound: every other caller still sees the port contract's bare overflow.
  const overflow = (bound) => (reportBounds ? { overflow: true, bound } : { overflow: true });
  function enumerate(prefix) {
    const dir = fs.opendirSync(root, { encoding: 'buffer' });
    const matched = [];
    let scanned = 0;
    try {
      for (let entry = dir.readSync(); entry !== null; entry = dir.readSync()) {
        scanned += 1;
        if (scanned > bounds.maxScan) return 'scanned';
        const hit = entryOf(decoder.decode(entry.name), prefix);
        if (hit) matched.push(hit);
        if (matched.length > bounds.listMax) return 'matches';
      }
    } finally {
      dir.closeSync();
    }
    return matched.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }
  const witnessOf = (st) => (st ? `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}` : 'gone');
  function statWitness(physical) {
    try { return witnessOf(fs.lstatSync(fileOf(physical), { bigint: true })); } catch (error) {
      if (ABSENT.has(error && error.code)) return 'gone';
      if (DENIED.has(error && error.code)) return 'denied';
      throw error;
    }
  }

  function list(prefix) {
    if (typeof prefix !== 'string') return misuse('records.list: prefix is text');
    return settle(() => {
      checkRoot();
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const first = enumerate(prefix);
        if (typeof first === 'string') return overflow(first);
        const names = new Set();
        const entries = [];
        const witness = [];
        let readBytes = 0;
        for (const item of first) {
          if (names.has(item.name)) return { unreadable: 'unsafe' };
          names.add(item.name);
          witness.push(`${item.physical}=${statWitness(item.physical)}`);
          if (item.unknown) { entries.push({ name: item.name, problem: 'unknown' }); continue; }
          const got = readRecord(item.physical, true);
          if (got === null) continue;
          if (got.unreadable) { if (got.links) return { unreadable: 'unsafe' }; entries.push({ name: item.name, problem: got.unreadable }); continue; }
          readBytes += got.bytes.length;
          if (readBytes > bounds.maxListBytes) return overflow('bytes');
          entries.push({ name: item.name, version: got.version });
        }
        const second = enumerate(prefix);
        if (typeof second === 'string') return overflow(second);
        const again = second.map((item) => `${item.physical}=${statWitness(item.physical)}`);
        if (again.length === witness.length && again.every((w, i) => w === witness[i])) { checkRoot(); return { entries, complete: true }; }
      }
      return { unreadable: 'unsafe' };
    });
  }

  // ---- leases --------------------------------------------------------------------------------------------------------------
  // Today's snapshot rule (apply-snapshot-store.js acquireLease's default), on this adapter's clock: a token with a numeric time
  // is stale exactly when its pid is no live process (a token with no pid is none); one with no readable token, once the lock
  // is older than LEASE_STALE_MS. A lock that cannot be looked at is not stale (fail-closed).
  function snapshotStale(held) {
    if (held && typeof held.at === 'number') return !processAlive(held.pid);
    try { return clock.now() - fs.statSync(fileOf('apply-snapshot.lock')).mtimeMs > LEASE_STALE_MS; } catch { return false; }
  }
  // One take of every lock of the lease, in order, synchronously: { ok: true } or { refused: 'busy' | 'unreadable' } or
  // { error } (a create that failed for another reason). A refusal gives back what was taken, in reverse.
  function takeOnce(lease) {
    const stamp = lease.family === 'snapshot' ? undefined : ownerStamp({ now: clock.now });
    const taken = [];
    const giveBack = () => { for (const handle of taken.splice(0).reverse()) letGo(lease, handle); };
    for (const lock of lease.locks) {
      let result;
      try {
        if (lease.family === 'record') result = acquireLease(root, { file: lock, stamp, isStale: (held) => ownerState(held).state === 'gone' });
        else if (lease.family === 'snapshot') result = acquireLease(root, { now: clock.now, isStale: snapshotStale });
        else result = takeLockFile(root, lock, { now: clock.now, stamp });
      } catch (error) {
        giveBack();
        throw error;
      }
      if (result.ok) { taken.push(result); continue; }
      giveBack();
      if (result.uninspectable) return { refused: 'busy' };
      if (result.error) return { error: result.error };
      // A token that cannot be read proves nothing (the record, app and pages families); the snapshot family holds a fresh one.
      if (own(result, 'heldBy') && result.heldBy === null && lease.family !== 'snapshot') return { refused: 'unreadable' };
      return { refused: 'busy' };
    }
    lease.held = taken;
    return { ok: true };
  }
  function letGo(lease, handle) {
    if (lease.family === 'record' || lease.family === 'snapshot') releaseLease(handle);
    else releaseLockFile(handle, { warn: say, kind: lease.family, appUnique: lease.name });
  }
  const wakeKey = (lock) => lock.toLowerCase();
  function wake(lock) {
    const set = wakers.get(wakeKey(lock));
    if (set) for (const fn of [...set]) fn();
  }
  // A pause between two record-family tries, ended early by a release of that lock in this process.
  async function pause(lock, ms) {
    const key = wakeKey(lock);
    const subscribers = new Set();
    const state = { woken: false };
    const fn = () => { if (state.woken) return; state.woken = true; for (const s of [...subscribers]) s(); };
    if (!wakers.has(key)) wakers.set(key, new Set());
    wakers.get(key).add(fn);
    const cancel = Object.freeze({
      isCancelled: () => state.woken,
      subscribe: (s) => { if (state.woken) { s(); return () => {}; } subscribers.add(s); return () => { subscribers.delete(s); }; },
    });
    try { await clock.sleep(ms, { cancel }); } finally {
      wakers.get(key).delete(fn);
      if (wakers.get(key).size === 0) wakers.delete(key);
    }
  }

  async function runLease(lease, fn) {
    live.add(lease);
    try {
      const value = await fn(lease.handle);
      return { kind: 'held', value };
    } finally {
      // Joined, not revoked: every borrow lent settles first, a detached one included; none begins once `closing` is set.
      lease.closing = true;
      while (lease.borrows.size) await Promise.allSettled([...lease.borrows]);
      lease.active = false;
      live.delete(lease);
      for (const handle of lease.held.splice(0).reverse()) letGo(lease, handle);
      for (const lock of lease.locks) wake(lock);
    }
  }
  async function waitAndRun(lease, fn) {
    const wait = {};
    waits.add(wait);
    let last;
    try {
      for (let attempt = 1; ; attempt += 1) {
        last = takeOnce(lease);
        if (last.ok || attempt >= LEASE_ATTEMPTS) break;
        await pause(lease.locks[0], LEASE_WAIT_MS);
        checkRoot();
      }
    } finally {
      waits.delete(wait);
    }
    if (last.ok) return runLease(lease, fn);
    // Today's record lease tries every refusal again, errors included. A create Windows still refuses with EPERM after the
    // bound is a name being deleted - a lock in use - and answers busy; any other error is the folder's, and rejects.
    if (last.error) { if (isWin && last.error.code === 'EPERM') return { kind: 'busy' }; throw last.error; }
    return { kind: last.refused };
  }
  // The app family starts as a build's start does, in its one order (host/app-operation-lease.js startUnderWorkspaceLease): the workspace lease
  // first - the same bound, its waits woken by a release here - then the build lock under it, the workspace lease let go before the callback.
  // A --clear-workspace holds that lease while it moves the folder. Every refusal of the workspace lease is busy, as it is one code today.
  async function startApp(lease, fn) {
    const wait = {};
    waits.add(wait);
    let start;
    try {
      start = startUnderWorkspaceLease(root, () => takeOnce(lease), { now: clock.now, wait: async (ms) => { await pause(LEASE_FILE, ms); checkRoot(); }, released: () => wake(LEASE_FILE) });
      if (start instanceof Promise) start = await start;
      if (start.workspace.error) throw start.workspace.error;
    } catch (error) { lease.active = false; throw error; } finally { waits.delete(wait); }
    const once = start.lock || { refused: 'busy' };
    if (once.ok) return runLease(lease, fn);
    lease.active = false;
    if (once.error) throw once.error;
    return { kind: once.refused };
  }
  // The same file, as the volume answers: an identical name, or two names whose lstat give one (dev, ino).
  function sameLock(a, b) {
    if (a === b) return true;
    try {
      const x = fs.lstatSync(fileOf(a), { bigint: true });
      const y = fs.lstatSync(fileOf(b), { bigint: true });
      return x.ino !== 0n && x.dev === y.dev && x.ino === y.ino;
    } catch { return false; }
  }

  function withLease(name, leaseOptions, fn) {
    if (!validName(name)) return misuse('records.withLease: name is non-empty text');
    const takenOptions = takeLeaseOptions(leaseOptions);
    if (takenOptions.problems.length) return misuse('records.withLease: options are { family, borrow? }');
    if (typeof fn !== 'function') return misuse('records.withLease: the callback is a function');
    const { family, borrow } = takenOptions.value;
    if (!own(families, family)) return misuse(`records.withLease: the family ${family} is not one this store gives`);
    const misplaced = leaseNameProblem(family, name);
    if (misplaced) return misuse(`records.withLease: ${misplaced}`);
    let locks;
    if (family === 'record') {
      const physical = physicalOf(name);
      if (physical === null) return Promise.resolve({ kind: 'unreadable' });
      locks = [`${physical}.lock`];
    } else locks = [...lockNames(family, name)];
    if (borrow !== undefined) {
      const lent = handles.get(borrow);
      const same = lent !== undefined && lent.family === family && lent.locks.length === locks.length && lent.locks.every((lock, i) => sameLock(lock, locks[i]));
      if (!lent || !lent.active || lent.closing || !same) {
        return misuse('records.withLease: only an active handle on the same resource may be borrowed, before its holder\'s callback settles');
      }
      const running = Promise.resolve().then(() => fn(borrow));
      const settled = running.then(() => {}, () => {});
      lent.borrows.add(settled);
      settled.then(() => { lent.borrows.delete(settled); });
      return running.then((value) => ({ kind: 'held', value }));
    }
    const lease = { name, family, locks, held: [], handle: Object.freeze({}), active: true, closing: false, borrows: new Set() };
    handles.set(lease.handle, lease);
    try {
      checkRoot();
      if (family === 'record') return waitAndRun(lease, fn);
      if (family === 'app') return startApp(lease, fn);
      const once = takeOnce(lease);
      if (!once.ok) {
        lease.active = false;
        return once.error ? Promise.reject(once.error) : Promise.resolve({ kind: once.refused });
      }
      return runLease(lease, fn);
    } catch (error) {
      lease.active = false;
      return Promise.reject(error);
    }
  }

  // ---- writes --------------------------------------------------------------------------------------------------------------
  const families = Object.freeze({ record: 'upsert', snapshot: 'upsert', app: 'none', pages: 'none' });
  function unauthorized(lease, name, action) {
    const held = lease !== null && typeof lease === 'object' ? handles.get(lease) : undefined;
    if (held === undefined || !held.active) return 'the lease is not an active lease this store gave';
    if (families[held.family] === 'none') return `a ${held.family} lease authorizes no write here`;
    if (!leaseCovers(held.family, held.name, name, action)) return `a ${held.family} lease on ${held.name} does not cover ${action} of ${name}`;
    return null;
  }
  // The bytes as the file gets them: tokens this process obtained are masked (host/output-redaction.js), and the version is of those.
  // Today's writers hand writeFileAtomic a TEXT, redacted as text (a token folded over lines or spelled with JSON escapes too); bytes
  // are masked only where they spell it as it is. So UTF-8 bytes are redacted as their text: one with no token is the same bytes.
  const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const onDisk = (bytes) => {
    const raw = Buffer.from(ownedCopy(bytes));
    let text;
    try { text = UTF8.decode(raw); } catch { return Buffer.from(redactFileData(raw)); }
    const redacted = redactOutput(text);
    return redacted === text ? raw : Buffer.from(redacted, 'utf8');
  };
  const bounded = (data, call) => (data.length > bounds.maxRecordBytes ? misuseNow(`records.${call}: ${data.length} bytes, over maxRecordBytes`) : data);
  const renameFailed = (error) => !!error && error.syscall === 'rename';

  function replaceUnderLease(lease, name, bytes) {
    if (!validName(name) || !readableBytes(bytes)) return misuse('records.replaceUnderLease: (lease, name, bytes)');
    const refused = unauthorized(lease, name, 'replace');
    if (refused) return misuse(`records.replaceUnderLease: ${refused}`);
    const held = handles.get(lease);
    const creates = families[held.family] === 'upsert' && leaseCovers(held.family, held.name, name, 'create');
    return settle(() => {
      checkRoot();
      const data = bounded(onDisk(bytes), 'replaceUnderLease');
      const physical = physicalOf(name);
      if (physical === null) return { kind: 'unreadable', unreadable: 'unsafe' };
      const seen = inspect(physical);
      if (seen.unreadable) return { kind: 'unreadable', unreadable: seen.unreadable };
      if (seen.absent && !creates) return { kind: 'conflict' };
      try { writeFileAtomic(fileOf(physical), data); } catch (error) {
        if (renameFailed(error)) return { kind: 'uncertain' };
        throw error;
      }
      return { kind: 'done', version: sha256(data) };
    });
  }

  function removeUnderLease(lease, name) {
    if (!validName(name)) return misuse('records.removeUnderLease: (lease, name)');
    const refused = unauthorized(lease, name, 'remove');
    if (refused) return misuse(`records.removeUnderLease: ${refused}`);
    return settle(() => {
      checkRoot();
      const physical = physicalOf(name);
      if (physical === null) return { kind: 'unreadable', unreadable: 'unsafe' };
      const seen = inspect(physical);
      if (seen.absent) return { kind: 'conflict' };
      if (seen.unreadable && seen.unreadable !== 'too-large') return { kind: 'unreadable', unreadable: seen.unreadable };
      return unlinkRecord(physical);
    });
  }
  // An absent name is done before anything is tried. After a failed unlink a name that is gone is done (this removal or
  // another won); a file still under it is `uncertain`, never a rejection: an equal (dev, ino) from two lstats does not prove
  // the file was untouched - it may have been removed and another made that reuses the id - so continuity is unproven.
  function unlinkRecord(physical) {
    const file = fileOf(physical);
    try { fs.lstatSync(file); } catch (error) {
      if (ABSENT.has(error && error.code)) return { kind: 'done' };
      throw error;
    }
    try { fs.unlinkSync(file); } catch {
      try { fs.lstatSync(file); } catch (again) { if (ABSENT.has(again && again.code)) return { kind: 'done' }; }
      return { kind: 'uncertain' };
    }
    return { kind: 'done' };
  }

  function createExclusive(name, bytes) {
    if (!validName(name) || !readableBytes(bytes)) return misuse('records.createExclusive: (name, bytes)');
    const ineligible = exclusiveCreateProblem(name);
    if (ineligible) return misuse(`records.createExclusive: ${ineligible}`);
    // A quarantine marker or archive is installed as today's quarantine installs it, an archive's bytes unmasked (./records-install.js).
    const { kind } = recordRule(name);
    const archive = kind === 'quarantine-archive';
    return settle(() => {
      checkRoot();
      const data = bounded(archive ? Buffer.from(ownedCopy(bytes)) : onDisk(bytes), 'createExclusive');
      // A taken name is conflict, whatever is there: an input masking would change is refused, so that answer never depends on
      // the tokens this process noted (engine/ports/records.js, "Canonical bytes").
      if (!archive && !data.equals(Buffer.from(ownedCopy(bytes)))) misuseNow(`records.createExclusive: masking changes the bytes of ${name}`);
      const physical = physicalOf(name);
      if (physical === null) return { kind: 'unreadable', unreadable: 'unsafe' };
      let twoNames = false;
      try {
        const installed = archive || kind === 'quarantine-marker' ? installStaged(fileOf(physical), data, { verbatim: archive }) : null;
        if (installed === 'exists') {
          // The name is taken: conflict. A quarantine file whose other name is the staged name of its own install, cut between the
          // link and that name's removal, has the staged name removed first, as today's continuation removes it (./records-install.js).
          try { releaseOwnStaged(fileOf(physical)); } catch { return { kind: 'uncertain' }; }
          return { kind: 'conflict' };
        }
        if (installed === 'staged-kept') { twoNames = true; say(`records.createExclusive: the staged name of ${name} could not be removed`); }
        if (installed === null) writeFileSafe(fileOf(physical), data, {
          exclusive: true,
          // A staging name it could not remove is a second name for the file (a read answers 'unsafe'): said, and `uncertain`.
          onWarning: (sentence) => { twoNames = true; say(`records.createExclusive: ${sentence}`); },
        });
      } catch (error) {
        if (error && error.reason === 'exists') return { kind: 'conflict' };
        if (!inspect(physical).absent) return { kind: 'uncertain' };
        throw error;
      }
      return twoNames ? { kind: 'uncertain' } : { kind: 'done', version: sha256(data) };
    });
  }

  const unguarded = createUnguarded(grant, {
    handles, checkRoot, physicalOf, fileOf, readRecord, inspect, unlinkRecord, onDisk, bounded, misuse, misuseNow, settle, renameFailed, sha256,
  });
  const mints = !!grant && Array.isArray(grant['distrust-marker']) && grant['distrust-marker'].includes('create');
  const owner = createNodeOwner({ clock, misuseNow, mints });

  const port = Object.freeze({
    persistent: true,
    coordination: 'workspace',
    writes: 'under-lease',
    families,
    unguarded: grant,
    read, probe, list, withLease, createExclusive, replaceUnderLease, removeUnderLease, ...unguarded, owner,
  });
  const problems = takeRecords(port).problems;
  if (problems.length) throw new TypeError(`createNodeRecords: the port does not meet its contract: ${problems.map((p) => `${p.code} ${p.at}`).join(', ')}`);
  return Object.freeze({
    port,
    description: Object.freeze({
      recordWaitMs: RECORD_WAIT_MS, limits: Object.freeze({ ...bounds }), hosting: false,
      leases: 'advisory: local lock files exclude cooperating writers on this machine only; a snapshot lock can be reclaimed by age '
        + 'while its creator pauses before writing its token, and a snapshot token whose pid is absent here is reclaimed',
    }),
    // `refused` calls refused as misuse, `leases` held now, `waits` lease waits not yet settled.
    state: () => Object.freeze({ refused: counts.refused, leases: live.size, waits: waits.size }),
  });
}

module.exports = { createNodeRecords, RECORD_WAIT_MS };
