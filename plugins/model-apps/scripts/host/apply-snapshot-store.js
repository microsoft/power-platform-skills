'use strict';
// Impure persistence for the apply-snapshot envelope (changed-only deliverable #3, part 2).
//
// The DECISION logic lives in apply-snapshot.js (pure); this module is the I/O boundary: an atomic
// snapshot write, a build-wide WORKSPACE lease, a generation-CAS write, and the invalidate / claim /
// tombstone / delete primitives the build and teardown flows call. Correctness rests on TWO mechanisms:
//   - Atomic write (temp->fsync->rename) so a crash never leaves a truncated, half-trusted snapshot.
//   - Generation CAS so a concurrent build that re-wrote the snapshot between our read and our write is
//     detected and the loser's write is REFUSED (never a lost update).
// The lease is an OPTIMIZATION that reduces contention around the read-modify-write. It MAY reclaim a
// stale holder, and so may the pages lock of sdk-build.js (acquireAppPagesLease), which is taken through
// acquireLease too, on a file of its own and by a stricter rule for "stale" (`deps.isStale`): duplicate
// CREATE isn't CAS-guarded, so that lock is taken only from a holder PROVEN gone (host/process-owner.js),
// never by age and never on a doubt. Reclaiming is only as safe as the lease is exclusive in
// practice, because every write here - the CAS write included - compares and then writes as two steps
// under it: a holder paused past LEASE_STALE_MS between them can still overwrite. So reclaim is limited
// to a holder that is dead or past LEASE_STALE_MS (minutes, against writes of milliseconds), a token
// caught mid-write is aged by its file rather than presumed abandoned, and a lock released meanwhile is
// re-taken exclusively (acquireLease).

const fs = require('node:fs');
const path = require('node:path');
const {
  parseEnvelope, serializeEnvelope, makeEnvelope, markIneligible, tombstone, generationMatches, newGeneration, bumpGeneration,
} = require('./apply-snapshot.js');
// The one liveness check, shared with the pages lock and the temporary workspaces (host/process-owner.js); re-exported below as it always was.
const { processAlive } = require('./process-owner.js');
// The one writer of the snapshot, the baseline (`last-applied.json`) and the page ownership and publish records is `writeFileAtomic`, and the text it writes has the access tokens the process obtained taken out first
// (host/output-redaction.js: a text cleaned as a text, bytes masked as the bytes the file gets). The leases, claims and markers this module writes hold process ids, times and random ids, and a reason built from a file
// system's own words.
const { redactFileData } = require('./output-redaction.js');
// The one rename that outlasts a brief Windows file lock (host/rename-retry.js).
const { renameWithRetry, renameWhileStill, folderId, heldFolderId, removeOwn } = require('./rename-retry.js');


const SNAPSHOT_FILE = 'apply-snapshot.json';
const LEASE_FILE = 'apply-snapshot.lock';
// A lease whose token is older than this is presumed abandoned by a crashed build. 5 min comfortably
// exceeds any real snapshot read-modify-write (which is milliseconds) while still self-healing quickly.
const LEASE_STALE_MS = 5 * 60 * 1000;


function snapshotPath(workspaceDir) { return path.join(workspaceDir, SNAPSHOT_FILE); }
function leasePath(workspaceDir) { return path.join(workspaceDir, LEASE_FILE); }

// Read + parse the persisted snapshot. null when absent, unreadable, or a foreign/malformed schema
// (parseEnvelope is fail-closed) - the caller treats null as "no usable snapshot" => full build.
function readSnapshot(workspaceDir) {
  try { return parseEnvelope(fs.readFileSync(snapshotPath(workspaceDir), 'utf8')); }
  catch { return null; }
}

// Is there provably NO snapshot file? readSnapshot answers null for an absent file and for one it could not read or
// parse alike, and a caller that must not trust a snapshot it cannot see (distrustWorkspace) needs the difference: only
// ENOENT (or ENOTDIR, a workspace path that is not a folder) proves absence; any other outcome, the file present
// included, does not.
function snapshotAbsent(workspaceDir) {
  try { fs.lstatSync(snapshotPath(workspaceDir)); return false; } catch (e) {
    return !!(e && (e.code === 'ENOENT' || e.code === 'ENOTDIR'));
  }
}

// Atomic write of `text` to `target`. The temp file MUST be in the same directory as the target -
// rename() is only atomic within a single filesystem, and a temp beside the target guarantees that. fsync
// the fd before rename so the bytes are durable, not just in the page cache. A crash leaves EITHER the
// prior file or the new one, never a partial write. The temp name carries pid+timestamp so two racing
// writers don't collide on the temp path itself (the rename still yields one final winner; for the
// snapshot, the CAS decides which SHOULD win). writeFileSync on the descriptor writes the whole text: one
// writeSync may write only part of it (see createExclusive), and a short write fsynced and renamed into
// place is exactly the partial file this exists to prevent. A write that fails at any step removes its
// temp and leaves the target as it was. The sitemap baseline (deployed-baseline.js) is written through it too.
// `opts.retryLock === false` makes the rename a single attempt, exactly as before host/rename-retry.js (see below). `opts.rnd` replaces the draw of Math.random, as acquireLease's does: for a target one process writes at a time, which is to leave the draws after it (the SDK names the parts of a form by them).
function writeFileAtomic(target, text, opts) {
  const tmp = `${target}.${process.pid}.${Date.now()}.${(opts && opts.rnd) || Math.random().toString(36).slice(2)}.tmp`;
  try {
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeFileSync(fd, redactFileData(text));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    // A rename that Windows refuses for a moment (a scanner or an indexer holding the file) is repeated by default, and why
    // that is safe: it is the same rename of this call's own file (`tmp` has the pid, the time and a random part in its
    // name), and a refused rename moves nothing, so atomicity is unchanged. It is safe for the targets whose writers are
    // serialised by a lease and by the re-read and compare-and-set around the write: the apply snapshot, the managed
    // bindings, and the page, dashboard and web-resource records. Only a program that edits such a file by hand while the
    // rename is refused could be overwritten, and that edit is outside what the plugin supports (the same overwrite
    // happens if it lands just before the first attempt). It is NOT safe for a target that an unleased writer can also
    // write, because an older write that was refused could then land after a newer one: such a target passes
    // `{ retryLock: false }` and renames once (the deployed baseline, which the download writes without the build lease).
    // The wait is bounded per call and per process: see host/rename-retry.js.
    if (opts && opts.retryLock === false) fs.renameSync(tmp, target);
    else renameWithRetry(fs, tmp, target);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* best-effort cleanup of the orphaned temp */ }
    throw e;
  }
}

function writeSnapshotAtomic(workspaceDir, envelope) {
  fs.mkdirSync(workspaceDir, { recursive: true });
  writeFileAtomic(snapshotPath(workspaceDir), serializeEnvelope(envelope));
}

// Create a CLAIM `file` holding `text` exclusively ('wx' - one writer wins), and remove it again when the write
// itself fails. writeFileSync with 'wx' creates the file BEFORE it writes, so a write that failed (ENOSPC) left an
// empty claim behind - and a claim is removed only by its creator (acquireLease), so every later attempt refused.
// Rolling back is safe for a claim precisely because nobody else ever removes or reclaims one. It is NOT used for
// the lease lock: an empty lock ages into a reclaimable one, and deleting it after another writer had reclaimed it
// let a third take the path fresh - two holders. writeFileSync on the descriptor writes the whole text (a single
// writeSync may write only part of it). The final close is part of the write: one that reports an error (EIO) threw
// past the rollback, and the claim stayed behind with every later attempt refused. Throws what open, write or close
// threw; EEXIST means another writer holds it.
function createExclusive(file, text) {
  const fd = fs.openSync(file, 'wx');
  let open = true;
  try {
    fs.writeFileSync(fd, text);
    // Counted as closed BEFORE the call: a close that throws has still released the descriptor (Linux, Windows),
    // and closing it again could close another file that has reused the number meanwhile.
    open = false;
    fs.closeSync(fd);
  } catch (e) {
    if (open) { try { fs.closeSync(fd); } catch { /* best-effort */ } }
    try { fs.rmSync(file, { force: true }); } catch { /* best-effort: it is empty, and names itself (acquireLease) */ }
    throw e;
  }
}

// Acquire a lease on a workspace: by default the snapshot lease (`apply-snapshot.lock`). Exclusive create ('wx')
// picks one winner atomically. If the lease is already held, reclaim it ONLY when stale - its holder's pid is dead,
// or, for a lock with no readable token, the lock file is older than staleMs; a live holder blocks (returns
// { ok:false }), however old. Returns a handle whose token is written into the lock so release is OWNER-CHECKED
// (never remove a lock a different build now holds). `deps` seams now()/pid/alive for tests.
//
// `deps` also lets another lock use this one protocol - the pages lock (sdk-build.js acquireAppPagesLease) is one - with
// everything that makes it safe (the exclusive create, the claim file, the read-back) kept in one place:
//   file     the lock's file name in the workspace, instead of `apply-snapshot.lock`
//   stamp    what the token holds, instead of { pid, at }: the owner record of host/process-owner.js, which says who may
//            be proven gone later (the token always gets a `rnd` of its own besides)
//   rnd      that `rnd`, instead of a draw of Math.random: for a holder that cannot share the lock with another holder of
//            its own process, and must not move the random stream (host/app-operation-lease.js, the workspace lease at a build's start)
//   passDeadClaims  true: a reclaim goes past the claim of a writer that is gone (host/lease-claims.js). For a lock whose folder nothing else
//            reads by name: the next claims in line are files, `<lock>.reclaim.1` ... (the data fix's lease asks for it, host/node/ports/operations.js)
//   publishWhole, unreadableByAge  true: the lock and its claims are made holding their token (host/lease-claims.js publishWhole); a lock with no token is still judged by age
//   isStale  (held, heldRaw) => boolean, the caller's own rule for "abandoned", instead of the one above. `held` is what the
//            lock holds as JSON (null when it is not), `heldRaw` its text. A rule that answers true only for a holder it can
//            PROVE is gone also stops the age rule above: a lock with no readable token is never old enough.
// A result that is not ok because the create failed for another reason than the lock being there carries that `error`;
// one that is not ok after the lock was judged stale - the reclaim lost a race or failed - says `stale: true`; a reclaim
// that succeeded carries the lock it replaced as `previous` (what `held` was).
function acquireLease(workspaceDir, deps = {}) {
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const pid = deps.pid != null ? deps.pid : process.pid;
  const isAlive = typeof deps.processAlive === 'function' ? deps.processAlive : processAlive;
  const staleMs = deps.staleMs != null ? deps.staleMs : LEASE_STALE_MS;
  fs.mkdirSync(workspaceDir, { recursive: true });
  const lp = deps.file ? path.join(workspaceDir, deps.file) : leasePath(workspaceDir);
  const token = JSON.stringify({ ...(deps.stamp || { pid, at: now() }), rnd: typeof deps.rnd === 'string' && deps.rnd ? deps.rnd : Math.random().toString(36).slice(2) });
  const tryCreate = () => {
    // Not createExclusive: a write that fails after the create leaves a tokenless lock, which ages into a
    // reclaimable one (below) - removing it instead could delete a lock another writer has since reclaimed.
    // A caller that asks for it (`deps.publishWhole`) gets a lock that holds its token from the moment it has its name (host/lease-claims.js publishWhole), where the file system can do that.
    try {
      if (deps.publishWhole !== true || !require('./lease-claims.js').publishWhole(lp, token)) fs.writeFileSync(lp, token, { flag: 'wx' });
      return { ok: true, path: lp, token };
    }
    catch (e) { return { ok: false, code: e && e.code, error: e }; }
  };
  let r = tryCreate();
  if (r.ok) return r;
  if (r.code !== 'EEXIST') return { ok: false, reason: `lease create failed: ${r.error && r.error.message}`, error: r.error };
  // Held - decide staleness. The raw content is kept: a reclaim replaces the lock only while it still holds
  // exactly what was judged stale here.
  let held = null;
  let heldRaw = null;
  let gone = false;
  try { heldRaw = fs.readFileSync(lp, 'utf8'); } catch (e) { gone = !!e && e.code === 'ENOENT'; }
  if (heldRaw !== null) { try { held = JSON.parse(heldRaw); } catch { held = null; } }
  const heldToken = held && typeof held.at === 'number' ? held : null;
  let age = 0;
  if (heldToken) {
    age = now() - heldToken.at;
  } else if (!gone) {
    // No complete token. The 'wx' create makes the file BEFORE it writes the token, so an empty file is
    // usually a holder caught mid-write - and presuming it abandoned let two writers hold the lease at
    // once. Age it by the file itself; with no pid to test, only that age can make it stale. Any other
    // stat failure leaves it held (age 0): fail-closed.
    try { age = Date.now() - fs.statSync(lp).mtimeMs; } catch (e) { gone = !!e && e.code === 'ENOENT'; }
  }
  if (gone) {
    // Released between our create and our look. Free - but free for everyone, so it is taken the same
    // exclusive way as a fresh lock. Overwriting it let a writer that created it meanwhile hold it too.
    r = tryCreate();
    if (r.ok) return r;
    return { ok: false, reason: r.code === 'EEXIST' ? 'lease taken by another writer just now' : `lease create failed: ${r.error && r.error.message}`, ...(r.code === 'EEXIST' ? {} : { error: r.error }) };
  }
  // A lease that names its holder is stale only when that holder is DEAD, however old it is. A live holder
  // may be paused mid-write - a machine asleep, a debugger - and reclaiming from under it let it resume and
  // commit its stale view straight over the generation fence, a tombstone included; a release by that
  // holder could also land inside the reclaim and let a fresh writer hold the lease beside this one. Age
  // alone is kept for a lock with no readable token (a holder caught between creating the file and writing
  // it, or one that crashed there): with no pid to test, only age can say it was abandoned. The cost is a
  // holder that crashed and whose pid a live process now has: its lock is never reclaimed and every write
  // fails closed, so an old one says which file to delete.
  //
  // A caller with a rule of its own (`deps.isStale`) replaces all of that, the age rule too: the pages lock is
  // reclaimed only from a holder proven gone, and a token that cannot be read proves nothing however old it is.
  // `deps.unreadableByAge`: with a rule of the caller's own, a lock that holds NO token at all is still judged by its age, as the rule above judges it (the data fix's lease asks for it: a lock
  // of an earlier version, or one made where a lock cannot be published whole, can be left empty by a writer that was stopped, and no rule can say whose it was).
  const stale = typeof deps.isStale === 'function'
    ? !!deps.isStale(held, heldRaw) || (deps.unreadableByAge === true && held === null && age > staleMs)
    : (heldToken !== null ? !isAlive(heldToken.pid) : age > staleMs);
  if (!stale) {
    const old = age > staleMs ? ` \u2014 held for ${Math.round(age / 60000)} min; if no build or teardown of this workspace is running, delete ${lp} and re-run` : '';
    return { ok: false, reason: `lease held by pid ${held && held.pid} (age ${age}ms)${old}`, heldBy: held };
  }
  // Reclaim EXCLUSIVELY. Only the writer that creates the claim file - the same exclusive create as the
  // lock itself - may replace the stale lock, and only while the lock still holds exactly what it judged
  // stale. Overwriting and reading back alone let two reclaimers each read their own token back before the
  // other's write landed, and both held the lease.
  // A claim another writer holds refuses this one - unless its maker is gone and the caller asked to go past such a claim (host/lease-claims.js,
  // loaded here, when a stale lock is taken over, and not with the store: what the makers of the Node ports load when they are made is this store).
  const { takeClaim, removePassedClaims, publishWhole, stageToken } = require('./lease-claims.js');
  const createClaim = deps.publishWhole === true ? (file, text) => { if (!publishWhole(file, text)) createExclusive(file, text); } : createExclusive;
  const claimed = takeClaim(`${lp}.reclaim`, token, { createExclusive: createClaim, isAlive, staleMs, isStale: deps.isStale, passDead: deps.passDeadClaims === true });
  if (claimed.refusal) return claimed.refusal;
  try {
    let nowRaw = null;
    try { nowRaw = fs.readFileSync(lp, 'utf8'); } catch (e) { if (!(e && e.code === 'ENOENT')) throw e; }
    if (nowRaw !== heldRaw) return { ok: false, reason: 'lease changed while it was being reclaimed', stale: true };
    // A caller that asks for whole locks gets the new token by a rename of a staged file (host/lease-claims.js stageToken): the lock is never without an owner record.
    if (deps.publishWhole === true) {
      const staged = stageToken(lp, token);
      try { renameWithRetry(fs, staged, lp); } catch (e) { try { fs.rmSync(staged, { force: true }); } catch { /* best-effort */ } throw e; }
    } else fs.writeFileSync(lp, token);
    // Read back as well: a writer that ignored the claim protocol still cannot make two holders silently.
    if (fs.readFileSync(lp, 'utf8') !== token) return { ok: false, reason: 'lease reclaimed by another writer just now', stale: true };
    // The lock is this writer's: its own claim goes, and then the dead writers' claims it went past, from the last in line down (host/lease-claims.js removePassedClaims says why in that order).
    try { fs.rmSync(claimed.own, { force: true }); claimed.own = null; } catch { /* best-effort: the `finally` below tries again */ }
    removePassedClaims(claimed.passed);
    return { ok: true, path: lp, token, reclaimed: true, previous: held };
  } catch (e) {
    // The write may have landed before what failed (the read-back, say). A lock left holding OUR token is one
    // no other writer would reclaim - its pid is alive: ours - so it is released here, owner-checked; if even
    // that fails, it frees once this process exits.
    try { if (fs.readFileSync(lp, 'utf8') === token) fs.rmSync(lp, { force: true }); } catch { /* best-effort */ }
    return { ok: false, reason: `stale lease reclaim failed: ${e.message}`, stale: true };
  } finally {
    // Ours: only the writer that created a claim removes it. One left behind names itself as the file to delete (above).
    try { if (claimed.own) fs.rmSync(claimed.own, { force: true }); } catch { /* best-effort */ }
  }
}

// Owner-checked release: remove the lock ONLY if it still holds OUR exact token (a build that reclaimed our
// stale lease must not have its lock deleted by our late release). Best-effort.
function releaseLease(handle) {
  if (!handle || !handle.path || !handle.token) return;
  try { if (fs.readFileSync(handle.path, 'utf8') === handle.token) fs.rmSync(handle.path, { force: true }); }
  catch { /* gone/unreadable - best-effort */ }
}

// CAS write. Refuse to overwrite when the on-disk generation no longer matches what the caller last read -
// a concurrent build won the race. expectedGeneration === null means "I expected NO prior snapshot" (first
// write); if one appeared meanwhile, refuse. Returns { ok, reason }.
//
// Takes the workspace lease ITSELF. The compare and the write are two steps, and the lease is what
// serializes a teardown tombstone against every other snapshot write: without it, a tombstone written
// between this read and this write was silently overwritten by a pre-teardown view (#587 item 1). No
// caller held the lease across this call, whatever this comment used to ask of them. A held lease means
// another writer is mid-update, so the write is refused (fail-closed: the next run full-builds).
function casWriteSnapshot(workspaceDir, envelope, expectedGeneration, deps = {}) {
  const lease = acquireLease(workspaceDir, deps);
  if (!lease.ok) return { ok: false, reason: `snapshot lease unavailable (${lease.reason})` };
  try {
    const disk = readSnapshot(workspaceDir);
    if (expectedGeneration == null) {
      if (disk) return { ok: false, reason: 'expected no prior snapshot but one exists (concurrent create)' };
    } else if (!disk) {
      return { ok: false, reason: 'expected snapshot vanished (concurrent delete/teardown)' };
    } else if (!generationMatches(disk, expectedGeneration)) {
      return { ok: false, reason: 'generation CAS failed (concurrent snapshot write)' };
    }
    writeSnapshotAtomic(workspaceDir, envelope);
    return { ok: true };
  } finally {
    releaseLease(lease);
  }
}

// INVALIDATE-before-write: force eligible:false and persist, under the lease, ROTATING the generation so a
// concurrent reader that captured the pre-invalidate generation can no longer win the re-bless CAS -
// fencing: invalidate/apply/re-bless without a long-held lease. Returns { ok, generation } where
// `generation` is the new post-invalidate token the caller must pass as the CAS `expected` on its re-bless.
// Fail-closed callers (the fast-path apply) MUST abort if this returns { ok:false }. A missing snapshot is
// already-safe (nothing can fast-path) => ok:true with generation:null.
//
// `options.expectedGeneration` FENCES the invalidate to the snapshot the caller's decision was based on
// (#587 item 1). Rotating the generation only protects a reader who is later compared against it, and
// without this the invalidate itself was never compared: a run that read an eligible snapshot, then lost
// the race to a teardown tombstone, invalidated the TOMBSTONED copy, got a fresh generation back, and
// re-blessed its stale view over the tombstone. With the key present the invalidate refuses unless the
// disk still holds that very generation - so a snapshot that was tombstoned, rewritten, or deleted since
// it was read stops the run before it mutates. Absent the key (a plain `--apply`, which decided nothing
// from a read), behavior is unchanged. The remaining keys are the lease test seams (see acquireLease).
// `options.expectAbsent` (a caller that observed NO snapshot: engine/build/apply-run.js) must still be provably absent (snapshotAbsent). `options.expectObserved` ({ state,
// generation }: changed-only/classification.js observationOf) fences to the state decided on: `absent` still provably absent, `readable` that generation (null when none), `unreadable` always refused.
function invalidateSnapshot(workspaceDir, options = {}) {
  const lease = acquireLease(workspaceDir, options);
  if (!lease.ok) return { ok: false, reason: lease.reason };
  try {
    const observed = options.expectObserved, state = observed && observed.state, none = { ok: true, reason: 'no snapshot to invalidate', generation: null };
    if (observed && state !== 'absent' && state !== 'readable') return { ok: false, reason: 'the snapshot could not be read when this run looked at it, so it is not invalidated on the strength of that \u2014 re-run, or delete it to re-baseline' };
    if (options.expectAbsent === true || state === 'absent') return snapshotAbsent(workspaceDir) ? none : { ok: false, reason: 'a snapshot appeared, or could not be read, since this run found none (a concurrent teardown or build?) \u2014 re-run' };
    const disk = readSnapshot(workspaceDir), expected = observed ? observed.generation : options.expectedGeneration;
    const fenced = !!observed || Object.prototype.hasOwnProperty.call(options, 'expectedGeneration');
    if (fenced && (!disk || (disk.generation || null) !== (expected || null))) return { ok: false, reason: disk ? 'the snapshot changed since this run read it (a concurrent teardown or build) \u2014 re-run' : 'the snapshot this run read has since been deleted (a concurrent teardown?) \u2014 re-run' };
    if (!disk) return none;
    markIneligible(disk);
    const gen = newGeneration();
    bumpGeneration(disk, gen);
    writeSnapshotAtomic(workspaceDir, disk);
    return { ok: true, generation: gen };
  } catch (e) {
    return { ok: false, reason: `invalidate failed: ${e.message}` };
  } finally {
    releaseLease(lease);
  }
}

// TOMBSTONE-before-delete: mark a teardown-in-progress (eligible:false + teardown debt) and persist, BEFORE
// any live delete. A partial/crashed teardown then leaves the tombstone so a surviving artifact can never be
// rebaselined. Under the lease.
//
// It also ROTATES the generation, which is what makes it a fence rather than a label (#587 item 1): every
// in-flight changed-only run holds the generation it read, and its invalidate and re-bless both compare
// against it, so a tombstone that kept the old token let such a run erase it. The teardown caller refuses
// to delete anything when this returns { ok:false } (#587 item 2).
//
// NO snapshot is fenced as well, with a fresh tombstone. A first changed-only build has no snapshot until
// it finishes, and this used to answer "nothing to fence" there - so that build went on to write an
// eligible baseline for the app this teardown had just deleted. The fresh tombstone refuses such a build's
// claim (claimBaselineSnapshot) if it has not claimed yet; a placeholder it already claimed is tombstoned
// like any snapshot, which rotates the generation its baseline write expects. An unreadable file is
// replaced the same way: parseEnvelope answers null for it, and a build would overwrite it just the same.
//
// That needs the workspace folder, so a missing one is created and reported as `createdDir` (the first
// folder mkdir made), for the caller to remove after a clean teardown (removeCreatedDir). A folder that
// CANNOT be created is one no build can use either - it keeps its SDK state there, and a claim or a
// baseline write needs the same mkdir - so that one case still answers ok without writing.
const CANNOT_CREATE = new Set(['EACCES', 'EPERM', 'EROFS', 'ENOTDIR', 'EEXIST', 'ENOENT', 'EINVAL', 'ENAMETOOLONG']);
const MKDIR_ATTEMPTS = 5;

// The teardowns in flight, as a tombstone lists them (see releaseTombstone). A running teardown refreshes its
// entry's `beat` every TEARDOWN_BEAT_MS (beatTeardown), and an entry counts only while its process is alive
// AND it was seen within TEARDOWN_STALE_MS. A pid alone was not enough: a teardown that was KILLED never
// drops its entry, its pid can be reused - or come from another machine sharing the workspace - and the
// entry then kept every --changed-only build refused, and every later clean teardown "left", for a day.
const TEARDOWN_BEAT_MS = 60 * 1000;
const TEARDOWN_STALE_MS = 5 * 60 * 1000;
const lastSeen = (t) => (typeof t.beat === 'number' ? t.beat : t.at);
function liveTeardowns(disk, deps = {}) {
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const isAlive = typeof deps.processAlive === 'function' ? deps.processAlive : processAlive;
  const list = disk && Array.isArray(disk.teardowns) ? disk.teardowns : [];
  return list.filter((t) => t && typeof t.id === 'string' && typeof t.at === 'number' && now() - lastSeen(t) < TEARDOWN_STALE_MS && isAlive(t.pid));
}
// The teardowns a snapshot says are still running - what a changed-only build waits for (engine/build/changed-only/flow.js).
function teardownsInFlight(envelope) { return liveTeardowns(envelope); }

// Refresh a running teardown's entry (see liveTeardowns). Best-effort and quiet: one attempt at the lease, and
// a busy lease or a vanished entry just skips this beat - the next one tries again. It never rotates the
// generation: a beat moves no fence.
function beatTeardown(workspaceDir, teardownId, deps = {}) {
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  let lease = null;
  try {
    if (!fs.existsSync(snapshotPath(workspaceDir))) return { ok: false, reason: 'no snapshot' };
    lease = acquireLease(workspaceDir, deps);
    if (!lease.ok) return { ok: false, reason: lease.reason };
    const disk = readSnapshot(workspaceDir);
    const mine = disk && Array.isArray(disk.teardowns) ? disk.teardowns.find((t) => t && t.id === teardownId) : null;
    if (!mine) return { ok: false, reason: 'no entry for this teardown' };
    mine.beat = now();
    writeSnapshotAtomic(workspaceDir, disk);
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: `beat failed: ${e.message}` };
  } finally {
    if (lease && lease.ok) releaseLease(lease);
  }
}

// A Windows NAMESPACED path in its plain form: `\\?\C:\x` -> `C:\x`, `\\?\UNC\server\share\x` ->
// `\\server\share\x`; anything else unchanged. Node 22 on Windows returns the folder a recursive mkdirSync
// created in the namespaced form (Node 20 returns it plain), and every path it is compared with is plain -
// so the teardown never recognised the folder it had created, and left it behind.
function plainPath(p) {
  if (typeof p !== 'string') return p;
  if (/^\\\\\?\\UNC\\/i.test(p)) return `\\\\${p.slice(8)}`;
  if (p.startsWith('\\\\?\\')) return p.slice(4);
  return p;
}

function tombstoneSnapshot(workspaceDir, deps = {}) {
  const mkdir = typeof deps.mkdirSync === 'function' ? deps.mkdirSync : fs.mkdirSync;
  let createdDir;
  try {
    // Returns the first folder it created, or undefined when the whole path already existed - namespaced
    // on Node 22 for Windows (see plainPath).
    //
    // An ENOENT is retried. A folder moved away between mkdir's own steps - a --clear-workspace renaming it
    // aside (clearWorkspace) - surfaces as ENOENT from a folder that existed a moment before, and read as "no
    // workspace can exist here": the teardown then ran with no fence while a build could recreate the folder
    // and bless a baseline. A race resolves on the next attempt, which makes a fresh folder; a path that truly
    // cannot exist, on a drive that is not there, fails the same way every time.
    for (let attempt = 1; ; attempt += 1) {
      try {
        createdDir = plainPath(mkdir(workspaceDir, { recursive: true })) || null;
        break;
      } catch (e) {
        if (!(e && e.code === 'ENOENT')) throw e;
        // Retries only buy time: a folder that kept vanishing is no proof that none can exist, so running out of
        // them fails closed - a teardown with no fence while a build recreates the folder is what they exist to stop.
        if (attempt >= MKDIR_ATTEMPTS) return { ok: false, reason: `tombstone failed: the workspace at ${workspaceDir} kept vanishing while it was being prepared (ENOENT) \u2014 another teardown may be clearing it, or the path cannot exist; re-run, or pass another --workspace` };
      }
    }
  } catch (e) {
    // Any other code (EBUSY, EMFILE, ENOSPC, EIO, ...) is transient: a build could still get the folder, so
    // the teardown fails closed rather than proceed unfenced.
    // ...but only when the workspace really is not there. mkdir over an EXISTING folder succeeds, so these codes
    // mean the folder is absent - unless a platform refuses it anyway (a folder it cannot write, say): then
    // a snapshot may sit there unfenced, and that fails closed like any other failure.
    if (e && CANNOT_CREATE.has(e.code)) {
      let absent;
      try { absent = !fs.statSync(workspaceDir).isDirectory(); } catch (se) { absent = !!se && (se.code === 'ENOENT' || se.code === 'ENOTDIR'); }
      if (absent) return { ok: true, reason: `no workspace can exist at ${workspaceDir} (${e.code}), so there is no snapshot to fence` };
      return { ok: false, reason: `tombstone failed: the workspace at ${workspaceDir} is there but could not be prepared (${e.code}), so its snapshot cannot be fenced` };
    }
    return { ok: false, reason: `tombstone failed: ${e && e.message}` };
  }
  let lease;
  try { lease = acquireLease(workspaceDir, deps); } catch (e) { return { ok: false, reason: `tombstone failed: ${e.message}` }; }
  if (!lease.ok) return { ok: false, reason: lease.reason };
  try {
    const disk = readSnapshot(workspaceDir) || makeEnvelope({});
    tombstone(disk);
    // Every teardown in flight is listed, so one that finishes first leaves the fence standing for the
    // others (releaseTombstone). The id names this one - the generation cannot, since any later write
    // rotates it.
    const teardownId = newGeneration();
    const now = typeof deps.now === 'function' ? deps.now : Date.now;
    disk.teardowns = [...liveTeardowns(disk, deps), { id: teardownId, pid: deps.pid != null ? deps.pid : process.pid, at: now() }];
    bumpGeneration(disk, newGeneration());
    writeSnapshotAtomic(workspaceDir, disk);
    return { ok: true, createdDir, generation: disk.generation, teardownId };
  } catch (e) {
    return { ok: false, reason: `tombstone failed: ${e.message}` };
  } finally {
    releaseLease(lease);
  }
}

// CLAIM the workspace for a FIRST changed-only baseline - the no-snapshot twin of the fenced invalidate.
//
// A run that read no snapshot had nothing to be fenced by: its baseline write expects "no snapshot"
// (casWriteSnapshot with expected null), and a concurrent teardown that found none either never changed
// that. The claim gives the run a generation of its own. Under the lease, and only while there is still no
// snapshot, it writes a placeholder whose generation the run passes as its baseline CAS `expected`: a
// teardown that lands after the claim tombstones the placeholder (rotating that generation), so the write
// is refused; one that landed since the run's read left a tombstone, so the claim is refused and the run
// stops before it builds anything.
//
// The placeholder is ineligible with no priorSpec - exactly "no baseline yet" - and carries NO debt on
// purpose: a later run that reads it (this one crashed) passes it as the `prior` of its own baseline, which
// inherits prior debt, and a debt here would keep that app ineligible for good. `identity` is the live
// identity the run resolved, so a later read reports "not eligible" rather than an identity mismatch.
// Returns { ok, generation } or { ok:false, reason }. `deps.requireAbsent` claims only over a proven absence (snapshotAbsent), not a null parse.
function claimBaselineSnapshot(workspaceDir, identity, deps = {}) {
  let lease;
  try { lease = acquireLease(workspaceDir, deps); } catch (e) { return { ok: false, reason: `claim failed: ${e.message}` }; }
  if (!lease.ok) return { ok: false, reason: `snapshot lease unavailable (${lease.reason})` };
  try {
    if (deps.requireAbsent === true && !snapshotAbsent(workspaceDir)) return { ok: false, reason: 'a snapshot file is present (it appeared since this run found none, or it cannot be read) \u2014 re-run, or delete it to re-baseline' };
    if (readSnapshot(workspaceDir)) return { ok: false, reason: 'a snapshot appeared since this run found none (a concurrent teardown or build) \u2014 re-run' };
    const env = makeEnvelope(identity || {});
    writeSnapshotAtomic(workspaceDir, env);
    return { ok: true, generation: env.generation };
  } catch (e) {
    return { ok: false, reason: `claim failed: ${e.message}` };
  } finally {
    releaseLease(lease);
  }
}

// Undo claimBaselineSnapshot for a run that writes no baseline over its placeholder (the changed-only
// no-identity fallback, which claims one only to have a generation to compare after its build). Deletes the
// placeholder under the lease, and only while it is still the one this run claimed: anything else there now -
// a teardown's tombstone, another build's baseline - belongs to someone else and stays. Best-effort: a
// placeholder left behind is ineligible and debt-free, exactly "no baseline yet". Returns { ok, reason? }.
function dropBaselineClaim(workspaceDir, generation, deps = {}) {
  let lease;
  try { lease = acquireLease(workspaceDir, deps); } catch (e) { return { ok: false, reason: `drop failed: ${e.message}` }; }
  if (!lease.ok) return { ok: false, reason: `snapshot lease unavailable (${lease.reason})` };
  try {
    const disk = readSnapshot(workspaceDir);
    if (!disk || disk.generation !== generation) return { ok: false, reason: 'the snapshot is no longer the placeholder this run claimed' };
    fs.rmSync(snapshotPath(workspaceDir), { force: true });
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: `drop failed: ${e.message}` };
  } finally {
    releaseLease(lease);
  }
}

// Undo tombstoneSnapshot's folder creation after a clean teardown: remove the folders it created, deepest
// first, up to and including `createdDir`. rmdir - never a recursive rm - so a folder that is no longer
// empty (a build started meanwhile and wrote into it) is left alone, and so is every folder above it. A
// teardown from a folder that never had a workspace then leaves none behind. Best-effort.
function removeCreatedDir(workspaceDir, createdDir) {
  if (!createdDir) return;
  const top = path.resolve(plainPath(createdDir));
  // Deepest first. The walk ends when it steps above `top` - or at once, for a caller passing an unrelated
  // pair - so nothing outside what mkdir created is ever touched.
  for (let dir = path.resolve(workspaceDir); ; dir = path.dirname(dir)) {
    const rel = path.relative(top, dir);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return;
    try { fs.rmdirSync(dir); } catch { return; }
  }
}

// Delete the snapshot file - ONLY after a teardown has verified live absence (the caller's responsibility).
// Best-effort; a missing file is success.
function deleteSnapshot(workspaceDir) {
  try { fs.rmSync(snapshotPath(workspaceDir), { force: true }); return { ok: true }; }
  catch (e) { return { ok: false, reason: `delete failed: ${e.message}` }; }
}

// A run that found the workspace changed under it and could not invalidate the snapshot there (every attempt refused,
// the lease held by a live writer: distrustWorkspace, engine/build/changed-only/flow.js) records that HERE, beside the snapshot and
// outside the lease. The lease is exactly what it could not get, and whatever that writer puts in the snapshot next,
// an eligible baseline say, certifies a state this run may since have changed. The next --changed-only run finds a
// marker and builds in full, however eligible the snapshot reads (decideChangedOnly); a full build that lands its own
// baseline deletes the markers it found when it started (clearDistrust), and the last teardown deletes them all with
// the snapshot (releaseTombstone).
//
// One file per refusal, `apply-snapshot.distrust.<id>.json`, never a shared one: a marker is then only ever created or
// deleted, never moved, rewritten or put back. A single shared marker had to be moved aside to be cleared safely, and
// while it was aside a concurrent run saw no marker at all (and saw none for good if putting it back failed); putting
// back an older marker over a newer one also let an earlier run clear the newer refusal. Written temp then rename, so a
// reader sees a whole marker or none: the temp name ends `.tmp`, and a reader lists `.json` names only.
const DISTRUST_PREFIX = 'apply-snapshot.distrust.';
const DISTRUST_SUFFIX = '.json';
const isDistrustMarker = (name) => typeof name === 'string' && name.startsWith(DISTRUST_PREFIX) && name.endsWith(DISTRUST_SUFFIX)
  && !/[\\/]/.test(name);
// Returns { ok, reason? }.
function markDistrusted(workspaceDir, { reason } = {}) {
  const id = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  const target = path.join(workspaceDir, `${DISTRUST_PREFIX}${id}${DISTRUST_SUFFIX}`);
  const tmp = `${target}.tmp`;
  try {
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify({ id, reason: reason || null, pid: process.pid, at: new Date().toISOString() }));
    // Why repeating the rename is safe here: `tmp` is this call's own file (its name holds this marker's unique id), a
    // refused rename moves nothing, and a marker is only ever created under a name nobody else uses, so a repeat cannot
    // replace another writer's file. The wait is bounded per call and per process: see host/rename-retry.js.
    renameWithRetry(fs, tmp, target);
    return { ok: true };
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best-effort cleanup of the temp */ }
    return { ok: false, reason: e.message };
  }
}

// The workspace's distrust markers as { names, reason }, or null when there are none. `names` is what this run will
// clear, and only that (clearDistrust). A marker that cannot be read or parsed still counts (fail closed): a marker
// nobody can read has not said the workspace is trusted again. A folder that cannot be listed counts too, with no
// names, so nothing is cleared.
function readDistrust(workspaceDir) {
  let names;
  try { names = fs.readdirSync(workspaceDir).filter(isDistrustMarker).sort(); } catch (e) {
    if (e && e.code === 'ENOENT') return null;
    return { names: [], reason: `the workspace could not be listed for distrust markers (${(e && e.code) || e})` };
  }
  if (!names.length) return null;
  let reason = null;
  for (const name of names) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(workspaceDir, name), 'utf8'));
      if (m && typeof m.reason === 'string' && m.reason) { reason = m.reason; break; }
    } catch { /* unreadable: it still counts */ }
  }
  return { names, reason: reason || 'no readable reason recorded' };
}

// Delete the markers a run found when it started (`names`, from readDistrust), and only those: a marker written since
// is another run's, which found the workspace changed under IT, and this run's baseline cannot vouch for what that run
// did. Each is deleted by its own name, so no other marker is ever out of place. Returns { ok, cleared, reason? }; a
// marker that cannot be deleted stays, and the next run builds in full again.
function clearDistrust(workspaceDir, names) {
  let cleared = 0;
  const failed = [];
  for (const name of Array.isArray(names) ? names : []) {
    if (!isDistrustMarker(name)) continue;
    try { fs.rmSync(path.join(workspaceDir, name), { force: true }); cleared += 1; } catch (e) { failed.push(`${name} (${(e && e.code) || e})`); }
  }
  return failed.length ? { ok: false, cleared, reason: `could not delete ${failed.join(', ')}` } : { ok: true, cleared };
}

// End a teardown's hold on the snapshot. tombstoneSnapshot lists every teardown in flight, and every
// teardown that has FINISHED drops its entry here, under the lease - a finished teardown is no longer in
// flight, and an entry left behind read as one still running whenever its pid was alive (reused, slow to
// exit, or the very process a caller runs teardowns in), so a later clean teardown kept the fence for up to
// a day. Then:
//   - `deps.keep` (the teardown failed or threw) -> the tombstone stays whatever else is running - a
//     surviving artifact must not be rebaselined - with its generation rotated. -> { kept: true, left }
//   - other teardowns of this workspace are still running -> the tombstone stays, with the generation
//     rotated, and goes on fencing their deletes. Deleting it when the first of two overlapping teardowns
//     finished - in either order - let a first changed-only build claim and bless a baseline for an app
//     the other was still deleting. -> { left: true }
//   - this was the last -> the snapshot is deleted, WHATEVER it now is: this tombstone, or anything a
//     writer put in its place - a snapshot is never left behind once the app is gone. -> { deleted: true }
//   - there is no snapshot (or no workspace at all) -> nothing to release, and the folder is not recreated
//     for it. -> { gone: true }
// A lease another writer holds for a moment (a build persisting its snapshot) is retried briefly, for the
// same reason: giving up at once left the entry behind.
const RELEASE_ATTEMPTS = 5;
const RELEASE_WAIT_MS = 200;
// A synchronous pause: the store is synchronous throughout, and a teardown waiting 200 ms blocks nothing
// else in its own process.
function sleepSync(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function releaseTombstone(workspaceDir, teardownId, deps = {}) {
  if (!fs.existsSync(snapshotPath(workspaceDir))) return { ok: true, deleted: false, gone: true };
  const attempts = deps.attempts != null ? deps.attempts : RELEASE_ATTEMPTS;
  const sleep = typeof deps.sleep === 'function' ? deps.sleep : sleepSync;
  let lease;
  for (let attempt = 1; ; attempt += 1) {
    try { lease = acquireLease(workspaceDir, deps); } catch (e) { return { ok: false, deleted: false, reason: `release failed: ${e.message}` }; }
    if (lease.ok || attempt >= attempts) break;
    sleep(RELEASE_WAIT_MS);
  }
  if (!lease.ok) return { ok: false, deleted: false, reason: `snapshot lease unavailable (${lease.reason})` };
  try {
    if (!fs.existsSync(snapshotPath(workspaceDir))) return { ok: true, deleted: false, gone: true };
    // An unreadable file is replaced like tombstoneSnapshot replaces it; a clean last release deletes it.
    const disk = readSnapshot(workspaceDir) || makeEnvelope({});
    const others = liveTeardowns(disk, deps).filter((t) => t.id !== teardownId);
    if (others.length || deps.keep) {
      disk.teardowns = others;
      tombstone(disk);
      bumpGeneration(disk, newGeneration());
      writeSnapshotAtomic(workspaceDir, disk);
      if (deps.keep) return { ok: true, deleted: false, kept: true, left: others.length > 0 };
      // `others`: the entries that kept it, and `staleMs` how long after its last beat one stops counting - for a caller that names
      // them (engine/teardown/apply-end.js keptSnapshot).
      return { ok: true, deleted: false, left: true, reason: `${others.length} other teardown(s) of this workspace are still running`, others: others.map((t) => ({ pid: t.pid })), staleMs: TEARDOWN_STALE_MS };
    }
    fs.rmSync(snapshotPath(workspaceDir), { force: true });
    // Distrust markers go with it: they say a snapshot here cannot be trusted, and the app it described is gone.
    for (const name of fs.readdirSync(workspaceDir).filter(isDistrustMarker)) fs.rmSync(path.join(workspaceDir, name), { force: true });
    return { ok: true, deleted: true };
  } catch (e) {
    return { ok: false, deleted: false, reason: `release failed: ${e.message}` };
  } finally {
    releaseLease(lease);
  }
}

// Whether `dir` is the folder clearWorkspace locked (`id`, bound to its lock by heldFolderId), still holding this clear's own
// lock and claim, with no snapshot put in it since (a sync client can restore one and change nothing else).
function holdsFolder(dir, id, lease, claim) {
  const own = (p) => fs.readFileSync(path.join(dir, path.basename(p)), 'utf8') === lease.token;
  try { return id !== null && folderId(fs, dir) === id && own(lease.path) && own(claim) && snapshotAbsent(dir); } catch { return false; }
}

// --clear-workspace, after a clean teardown: remove the workspace folder - only while holding its lease, and
// only when no snapshot is in it. This teardown's release already deleted its own, so one there now was
// written since: another teardown's tombstone or a build's first baseline, and deleting the folder deleted
// that fence. The folder is RENAMED aside under the lease and only then deleted. A recursive delete is many
// steps, and removing the folder in place, after the release - as the CLI used to - left a window in which a
// second teardown's fresh tombstone went with it; a rename is one step, and afterwards the path is simply
// absent, for whoever comes next to start afresh (the lock went with the folder). A rename refused past the wait
// below - a file held open on Windows, say - clears nothing. `target` is the folder checkWorkspaceClearable approved;
// `deps.beforeRename` is an optional guard/test seam under the lease; `deps.beforeRemove` checks
// the atomically isolated contents before removal. A refused post-isolation guard retains the folder. Returns
// { ok, reason?, leftover? }.
function clearWorkspace(target, deps = {}) {
  // Read before the lease and bound to it once taken (heldFolderId): the folder every later step must still find, or null.
  const before = folderId(fs, target);
  let lease;
  try { lease = acquireLease(target, deps); } catch (e) { return { ok: false, reason: `the workspace lease could not be taken (${e.message})` }; }
  if (!lease.ok) return { ok: false, reason: `the workspace is in use (${lease.reason})` };
  const id = heldFolderId(fs, target, before, lease.path, lease.token);
  const code = (e) => (e && e.code) || (e && e.message) || e;
  let [aside, candidate, move, reserved] = [null, null, null, false];
  const claim = `${leasePath(target)}.reclaim`;
  try {
    if (fs.existsSync(snapshotPath(target))) {
      return { ok: false, reason: 'a changed-only snapshot was written to it after this teardown finished \u2014 another teardown or build of it is running' };
    }
    // The reclaim claim is reserved too, the way a reclaimer takes it (acquireLease): a reclaim in progress
    // refuses the clear, and none can start while the folder is moved. A claim that moved WITH the folder was
    // later deleted by its reclaimer by path - in a folder recreated there, another writer's live claim. Ours
    // moves with the folder and goes with it.
    try { createExclusive(claim, lease.token); } catch (e) {
      return { ok: false, reason: e && e.code === 'EEXIST' ? `a reclaim of its lease is in progress \u2014 if no build or teardown of this workspace is running, delete ${claim} and re-run` : `its lease could not be reserved (${(e && e.code) || e})` };
    }
    reserved = true;
    if (typeof deps.beforeRename === 'function') deps.beforeRename();
    candidate = `${target}.cleared-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
    // On Windows a scanner or indexer holding any file in the folder open refuses its rename for milliseconds, so the move is
    // waited out (host/rename-retry.js), but each attempt after the first only while the path is still the folder this clear
    // locked, and a move made after a refusal is checked where it landed; else the first refusal stands. A folder that could
    // not be bound to its lock (id null) is not waited on: one attempt, as before. deps.beforeRename is not repeated.
    move = renameWhileStill(fs, target, candidate, (at) => holdsFolder(at, id, lease, claim), id === null ? { budgetMs: 0 } : undefined);
    if (!move.moved) throw move.refused;
    aside = candidate;
  } catch (e) {
    const left = move && move.left ? `\nthe folder found at '${target}' after the wait was moved to '${move.left}' and could not be put back; it is there, whole` : '';
    return { ok: false, reason: `it could not be moved aside (${code(e)})${left}` };
  } finally {
    // Once moved, the lock and the claim went with the folder. A clear that did not wait releases them as it always did; one that
    // waited, only in the folder it locked (at the path, or where a move left it) and only while each holds its token (removeOwn).
    if (!aside && !(move && move.waited)) {
      if (reserved) { try { fs.rmSync(claim, { force: true }); } catch { /* best-effort: it names itself (acquireLease) */ } }
      releaseLease(lease);
    } else if (!aside) {
      const home = [target, candidate].find((d) => folderId(fs, d) === id);
      for (const own of home ? [reserved && claim, lease.path].filter(Boolean) : []) removeOwn(fs, path.join(home, path.basename(own)), lease.token);
    }
  }
  try {
    if (typeof deps.beforeRemove === 'function') deps.beforeRemove(aside);
  } catch (e) {
    // Unlike a folder about to be deleted, this retained one must be immediately usable.
    // The lock/claim moved with it; release only our tokens at their new paths.
    const movedLease = { ...lease, path: path.join(aside, path.basename(lease.path)) };
    const movedClaim = path.join(aside, path.basename(claim));
    let cleanupNote = '';
    try {
      if (fs.readFileSync(movedClaim, 'utf8') === lease.token) fs.rmSync(movedClaim, { force: true });
    } catch (ce) {
      if (ce.code !== 'ENOENT') cleanupNote = `; its clear claim could not be released (${ce.message})`;
    } finally {
      releaseLease(movedLease);
    }
    return { ok: false, leftover: aside, reason: `the workspace was isolated at '${aside}' but retained (${(e && e.message) || e})${cleanupNote}; resume with --workspace '${aside}' in the relevant original app/environment before clearing it` };
  }
  // After a wait, the folder moved aside is deleted (no force) only while it is still the one locked, read right before: one replaced
  // or gone is the first refusal, never a clear. Check and delete are still two steps by path; a swap between them is not excluded.
  const refusedNow = () => ({ ok: false, reason: `it could not be moved aside (${code(move.refused)})` });
  if (move.waited && folderId(fs, aside) !== id) return refusedNow();
  try {
    fs.rmSync(aside, move.waited ? { recursive: true } : { recursive: true, force: true });
  } catch (e) {
    if (move.waited && e && e.code === 'ENOENT' && folderId(fs, aside) === null) return refusedNow();
    return { ok: true, leftover: aside, reason: `its contents were moved to ${aside}, which could not be deleted (${(e && e.code) || e}); delete it by hand` };
  }
  return { ok: true };
}

module.exports = {
  SNAPSHOT_FILE,
  LEASE_FILE,
  DISTRUST_PREFIX,
  DISTRUST_SUFFIX,
  LEASE_STALE_MS,
  snapshotPath,
  leasePath,
  readSnapshot,
  snapshotAbsent,
  writeFileAtomic,
  writeSnapshotAtomic,
  processAlive,
  createExclusive,
  acquireLease,
  releaseLease,
  casWriteSnapshot,
  invalidateSnapshot,
  tombstoneSnapshot,
  claimBaselineSnapshot,
  dropBaselineClaim,
  removeCreatedDir,
  plainPath,
  deleteSnapshot,
  markDistrusted,
  readDistrust,
  clearDistrust,
  releaseTombstone,
  clearWorkspace,
  teardownsInFlight,
  beatTeardown,
  TEARDOWN_BEAT_MS,
  TEARDOWN_STALE_MS,
  RELEASE_ATTEMPTS,
};
