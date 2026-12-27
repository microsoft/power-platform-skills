'use strict';
// The local leases that keep two builds of ONE app in ONE workspace from writing at the same time.
//
// WHY. A build discovers what an environment has and then creates what is missing: the app's generated icon is looked up by name and created
// when the lookup finds nothing, and so are the app, the authored web resources, the views, the forms and the pages. Two builds of the same app
// that overlap both see "missing" and both create - measured over the real bundle: two lookups, two icon creates, two icons added to the
// solution. Only a lock held around the whole read-then-create stops that; the platform's own uniqueness answers are not a lock.
//
// WHAT IS LOCKED, AND BY WHICH FILE. Every lock is a file in the workspace folder, taken through the snapshot lease's protocol
// (host/apply-snapshot-store.js acquireLease: an exclusive create picks one holder, a `.reclaim` claim lets exactly one of several reclaimers win,
// a release removes only a file that still holds its own token) and stamped and judged by host/process-owner.js: a lock is taken over ONLY from a
// process that is PROVEN gone, never because it is old - a live build can be paused for as long as a laptop sleeps.
//
//   app-build.<sha256 of the lower-cased app unique name>.lock    one whole apply of the app (withAppBuildLease)
//   app-pages.<sha256 of the lower-cased app unique name>.lock    the pages phase, keyed without regard to case
//   pages-<the app unique name, unsafe characters as _>.lock     the pages phase, as every earlier release spells it
//
// The build lock is held for one complete apply: from before the CLI's auth check, through every phase, the automatic re-runs of a transient
// halt and their waits, the settlement of what a halted run owes, the inline verify, the journal and the SDK's cleanup, to the baseline and the
// snapshot the run persists - and let go only when all of that has settled. A second apply of the same app in the same workspace is refused at
// once (`build-locked`), before it opens the SDK's workspace, the journal or the snapshot, or sends any request. The pages files are taken inside
// it, by the pages phase, as before: a build of an earlier release takes no build lock, so the legacy pages file is the only thing that still keeps
// it and a build of this one apart.
//
// The page-publish record already compares app names without regard to case (host/page-publish-records.js), so `Contoso_App` and `contoso_app`
// share one record; the pages lock did not, and on a case-sensitive file system the two spellings took two locks. The hashed name fixes that. It
// is a different name from the legacy one on every file system: a lower-cased `pages-contoso_app.lock` would be the SAME file as
// `pages-Contoso_App.lock` on Windows and on a default macOS volume, and a build would then refuse its own lock. The legacy name is still taken,
// byte for byte, because a build of an earlier release takes only that one: holding it keeps the two releases out of each other's pages phase when
// they spell the app the same way. A different spelling across releases on a case-sensitive file system is not covered (the earlier release cannot
// see the hashed file), and no scan of other spellings can cover it: an old build can start under an unseen spelling right after the scan.
//
// THE WORKSPACE LEASE AT A BUILD'S START. A teardown's --clear-workspace moves the whole folder aside and deletes it, and it does so holding the
// workspace's own lease (apply-snapshot.lock, host/apply-snapshot-store.js clearWorkspace) from its look at the folder's build locks through the
// move. A build of ANOTHER app holds no lock the clear looks for until it has taken its own, so withAppBuildLease takes the workspace lease first,
// then the build lock, and lets the workspace lease go before the build runs: no build can start while a clear holds the folder, and every build
// already running holds its lock where the clear's look sees it. Two builds never hold the workspace lease for longer than their takes. The
// workspace lease's other holders stamp it { pid, at }, and a build's start judges that stamp as they do (takeWorkspaceLease).
//
// Nothing here talks to Dataverse, stores a token, an environment, a spec or a name in a lock, or waits - but for that one take of the workspace
// lease, which other writers of the workspace hold for a few file operations at a time and is therefore tried a bounded number of times: every
// other held lock is refused at once.
const fs = require('node:fs');
const path = require('node:path');
const { sha256 } = require('../../engine/support/hash.js');
const { assertSafeOutputDir, assertPlainFileTarget } = require('./safe-fs.js');
// The workspace lease's path comes through the store's function (leasePath), not its LEASE_FILE constant: a call is what the operations'
// closure measurement sees (tests/op-closure.test.js), and data taken from a module outside engine/ would widen their reach unseen.
const { acquireLease, releaseLease, leasePath } = require('./apply-snapshot-store.js');
const { ownerStamp, ownerState, describeOwner, processAlive } = require('./process-owner.js');
const { BuildHalt } = require('../../engine/transport/halt.js');
const { RETRY } = require('./retry-policy.js');

// The one lower-casing the page-publish record uses for an app's name (page-publish-records.js: `String(name || '').toLowerCase()`), nothing more
// - no trimming, no Unicode normalization - so the lock and the record agree on which spellings are one app. Hashed so that any name, whatever its
// characters, makes a file name that is safe and of one length.
const canonicalAppOf = (rawApp) => String(rawApp || '').toLowerCase();
const appHashOf = (rawApp) => sha256(canonicalAppOf(rawApp));

// The file names, all inside the workspace folder. The legacy one is the earlier releases' exactly (`String(appUnique).replace(...)`): a build
// of one of them and a build of this one must name the same file when they spell the app the same way.
const buildLockName = (rawApp) => `app-build.${appHashOf(rawApp)}.lock`;
const canonicalPagesLockName = (rawApp) => `app-pages.${appHashOf(rawApp)}.lock`;
const legacyPagesLockName = (rawApp) => `pages-${String(rawApp).replace(/[^A-Za-z0-9_-]/g, '_')}.lock`;

// What a refused take-over adds to a refusal: the lock's owner is gone, but the lock could not be taken (another build was taking it over at the
// same moment, or died doing so).
const unreleasedNote = (lease) => (lease.stale ? ` The build that held it is no longer running, but its lock could not be released: ${lease.reason}.` : '');

// What a refusal adds when Windows could not inspect a lock name (takeLockFile): the name it could not inspect, and why that may outlast every build.
// EPERM is what a name being deleted answers, and also what a file this user may not read answers; only the second persists once no build runs,
// and waiting or deleting the lock cannot cure it - so the refusal names THAT file, which may be the claim and not the lock, and says to check it.
const uninspectableNote = (lease) => (lease.uninspectable ? ` Windows could not inspect ${lease.uninspectable} (EPERM): another build may be removing it, or this user may not have access to it. If this refusal persists while no build is running, check that file's access, or remove it.` : '');
// The file a refusal names: the one Windows could not inspect, else the lock that refused.
const blockingName = (lease, lockPath) => lease.uninspectable || lockPath;

// Takes ONE lock file `file` in the folder `dir`. Answers acquireLease's result: { ok: true, path, token, reclaimed?, previous? }, or
// { ok: false, reason, stale?, error? }.
//
// The lock and its claim file are looked at first, with the plugin's one check for a planted link (host/safe-fs.js): a symbolic link, a junction,
// a hard link or a folder at either name is refused, not followed - a reclaim writes the lock and a release deletes it, and either would then land
// on whatever the link points at. A missing name is what a free lock is. These checks are of names, between operations; they are no defense
// against a hostile process that swaps a name for a link in between.
//
// A name that is being deleted is a lock in use, and is refused as one (Windows only; see beingDeleted below): another build is releasing the lock or
// finishing a take-over at this very moment, which is a build that holds it or has just held it. The refusal carries the name (`uninspectable`), and
// the callers name it and say it may be inaccessible instead (uninspectableNote). A create that fails with EPERM is that refusal only while the lock's
// name still answers EPERM; otherwise the whole take - inspections and acquireLease - runs once more (the deletion may have finished in between), and
// a second such failure is the error it is (a folder that cannot be written), as it always was.
function takeLockFile(dir, file, { owner = {}, now = Date.now, stamp, rnd, isStale }) {
  const lockPath = path.join(dir, file);
  const beingRemoved = (name) => ({ ok: false, reason: `Windows could not inspect ${name} (EPERM)`, uninspectable: name });
  for (let attempt = 1; ; attempt += 1) {
    for (const name of [lockPath, `${lockPath}.reclaim`]) {
      if (inspectLockName(name)) return beingRemoved(name);
    }
    const lease = acquireLease(dir, {
      file,
      now,
      rnd,
      stamp: stamp || ownerStamp({ ...owner, now }),
      // Stale only when the process that took the lock is PROVEN gone (process-owner.js): a lock whose owner runs, or cannot be judged - another
      // machine, another pid namespace, a record that is missing or damaged, a lock of a release that recorded only { pid, at } - is never stale,
      // however old it is. The workspace lease, which other writers stamp, brings its own rule (takeWorkspaceLease).
      isStale: isStale || ((held) => ownerState(held, owner).state === 'gone'),
    });
    if (process.platform !== 'win32' || lease.ok || !lease.error || lease.error.code !== 'EPERM') return lease;
    if (beingDeleted(lockPath)) return beingRemoved(lockPath);
    if (attempt >= 2) return lease;
  }
}

// On Windows a file deleted while another process has it open - a build reading the lock to judge its owner, a scanner - keeps its name until that
// handle closes ("delete pending"), unless the delete asks for POSIX semantics, which libuv does only from 1.48 (Node 22): https://github.com/libuv/libuv/issues/3839,
// https://github.com/libuv/libuv/pull/4318. Under an older libuv (Node 20) every lstat and every create of that name meanwhile fails with EPERM
// (STATUS_DELETE_PENDING reaches Node as ERROR_ACCESS_DENIED), and a build that lost a race for the lock used to stop with a file-safety error or a raw
// EPERM instead of the refusal it is. EPERM cannot say WHY the name is refused: a file this user may not even look at answers it too. Either way the
// name exists and cannot be used, so refusing changes nothing but the words; nothing is written or followed. Never true on Linux or macOS, where a
// delete removes the name at once and these paths are as they were.
function beingDeleted(name) {
  if (process.platform !== 'win32') return false;
  try {
    fs.lstatSync(name);
    return false;
  } catch (e) {
    return !!e && e.code === 'EPERM';
  }
}

// The planted-link check of one lock name (assertPlainFileTarget), which answers true when the name could not be inspected because it is being
// deleted (above), and throws what the check throws otherwise: a link, a junction, a hard link or a folder at the name is refused exactly as before.
// The answer is read from the lstat the check itself made - through its `fs` seam - and not from a second look, which could find the deletion
// finished and then let the check's error through after all.
function inspectLockName(name) {
  if (process.platform !== 'win32') {
    assertPlainFileTarget(name);
    return false;
  }
  let firstLook = null;
  const watched = Object.create(fs);
  watched.lstatSync = (...args) => {
    try {
      return fs.lstatSync(...args);
    } catch (e) {
      if (!firstLook) firstLook = e;
      throw e;
    }
  };
  try {
    assertPlainFileTarget(name, { fs: watched });
    return false;
  } catch (e) {
    if (e && e.code === 'UNSAFE_OUTPUT' && e.reason === 'uninspectable' && firstLook && firstLook.code === 'EPERM') return true;
    throw e;
  }
}

// Releases a lock this process holds, and says so when it cannot confirm that it did. Owner-checked: the file is removed only while it still holds
// this holder's exact token, and a lock that holds another token now - a build that took it over after this one was judged gone - is that build's,
// and is left without a word. A removal that cannot be confirmed (the file still holds the token when read back, or cannot be read at all: an
// unreadable lock is not a removed one) is a warning, never an error: the work the lock guarded has already finished, so this must not turn a
// finished build into a failure. A later build takes the lock over once this process is gone. Never throws (sayAfterRelease).
function releaseLockFile(handle, { warn, kind, appUnique }) {
  if (!handle || !handle.path || !handle.token) return;
  let confirmed = false;
  try {
    const held = fs.readFileSync(handle.path, 'utf8');
    if (held !== handle.token) return;
    fs.rmSync(handle.path, { force: true });
    try {
      confirmed = fs.readFileSync(handle.path, 'utf8') !== handle.token;
    } catch (e) {
      confirmed = !!e && e.code === 'ENOENT';
    }
  } catch (e) {
    confirmed = !!e && e.code === 'ENOENT';
  }
  if (!confirmed) {
    sayAfterRelease(warn, `could not confirm removal of the ${kind} lock for '${appUnique}': ${handle.path}. This run has finished; keep the workspace and its recovery records. If a later run still stops here, confirm no build is running before removing only this lock.`);
  }
}

// A warning given while locks are let go, through the caller's `warn`. The release is done by then, and by the rule above it must not change what
// the build answers - so a callback that throws (a logger that is gone, a pipe that closed) is not let out of here either: it would replace the
// build's own result or error, and stop the release of the files still held after this one. The warning is lost; no lock is.
function sayAfterRelease(warn, message) {
  if (typeof warn !== 'function') return;
  try {
    warn(message);
  } catch {
    // Deliberately nothing: see above.
  }
}

// Whose lock a take-over replaced, as one key: the process (pid, machine, kind of system, pid namespace, start), not the moment or the random part
// of its token. The two pages files of one build carry one owner, and a take-over of both is said once.
const ownerKeyOf = (held) => JSON.stringify([held && held.pid, held && held.host, held && held.platform, held && held.ns, held && held.start]);

// The pages refusal, in the words it has always had (a person and the skills read them). `blocking` is the file that refused: the hashed one for two
// builds of this release, the legacy one for a build of an earlier release that spells the app the same way - or, on Windows, the lock name or claim
// name that could not be inspected (uninspectableNote). "Stale" in the sentence means what the
// take-over means by it - the owner is proven gone - and never that the lock is old.
function pagesLocked(appUnique, blocking, lease) {
  // `retry: NEVER`: the lock belongs to a build that is still running, or to one that is gone but whose lock could not be released - running the
  // earlier phases again releases neither - and the message quotes the lock's path, which holds the maker's folder.
  return new BuildHalt(`another build is deploying pages for '${appUnique}' \u2014 refusing a second concurrent pages deploy (would risk duplicate page creation). Retry after it finishes, or delete ${blockingName(lease, blocking)} if it is stale.${unreleasedNote(lease)}${uninspectableNote(lease)}`, { phase: 'pages', code: 'pages-locked', recoverable: true, retry: RETRY.NEVER });
}

// SINGLE-MACHINE advisory lock over the pages phase (design section 9: a courtesy, not a cross-machine guarantee): it stops two LOCAL builds of the same app
// racing to CREATE duplicate pages, while correctness rests on the convergence spine (fail-closed enumeration, create-absent-first, persist after
// each create) that makes any re-run idempotent. Takes, in this order, the hashed pages lock and then the legacy one, and answers { release() },
// which lets go of the legacy one and then the hashed one.
//
// A lock that is held refuses at once (`pages-locked`, the file that refused named), and so does one whose owner is gone but that could not be
// taken over. Nothing is waited for, so taking the two files in a fixed order cannot deadlock a build of this release against an earlier one,
// which takes only the second. When the second file refuses, the first is let go again before the refusal is thrown: a phase never runs on half
// of its locks, and no lock is kept while waiting for another. A create that failed for another reason than the lock being there (a workspace
// that cannot be written) is that error, as it always was.
//
// A build killed outright (SIGKILL, "End task", an agent's timeout, a power cut) cannot release its locks, and used to leave every later build
// stopped on them until a person deleted the file. A later build now takes such a lock over itself when the process that took it is PROVABLY gone
// (host/process-owner.js), and every doubt keeps it: a pid that still runs, a lock made on another machine, platform or pid namespace, one with no
// readable record - none is ever taken by age. The take-over is said through `deps.warn` - once for each build the locks belonged to (one build's
// two files are one owner), and also when the second file then refuses and the first is let go again: the take-over did happen. A `warn` that throws
// while it says so rolls the acquire back like a refusal and its error is thrown; one that throws while the files are let go is not let out
// (sayAfterRelease). Cross-machine or cross-worktree concurrency for the SAME app is UNSUPPORTED. `deps` = seams: now, warn, and owner (the
// process-owner.js seams).
function acquireAppPagesLease(wsDir, appUnique, deps = {}) {
  const now = deps.now || (() => Date.now());
  const owner = deps.owner || {};
  // The folder itself is checked as every place the plugin writes into a folder it was named: a link or a file at its name is refused, a missing
  // one is made. A linked ANCESTOR is the maker's own choice and is followed (host/safe-fs.js).
  assertSafeOutputDir(wsDir, { create: true });
  const stamp = ownerStamp({ ...owner, now });
  const held = [];
  const said = new Set();
  const sayTakenOver = (lease) => {
    if (!lease.reclaimed || typeof deps.warn !== 'function') return;
    const key = ownerKeyOf(lease.previous);
    if (said.has(key)) return;
    said.add(key);
    deps.warn(`released the pages lock for '${appUnique}': the build that held it (${describeOwner(lease.previous)}) is no longer running`);
  };
  const letGo = () => {
    for (const lease of held.splice(0).reverse()) releaseLockFile(lease, { warn: deps.warn, kind: 'pages', appUnique });
  };
  for (const file of [canonicalPagesLockName(appUnique), legacyPagesLockName(appUnique)]) {
    let lease;
    try {
      lease = takeLockFile(wsDir, file, { owner, now, stamp });
    } catch (e) {
      letGo();
      throw e;
    }
    if (!lease.ok) {
      letGo();
      if (lease.error) throw lease.error;
      throw pagesLocked(appUnique, path.join(wsDir, file), lease);
    }
    held.push(lease);
    // The caller's `warn` runs only once the file is in `held`, inside the same rollback as a refusal: a callback that throws lets go of every file
    // this call took - rather than leave them stamped with this process, which is alive, so no later build could take them over - and its error is
    // what the caller gets, as for any acquire that failed.
    try {
      sayTakenOver(lease);
    } catch (e) {
      letGo();
      throw e;
    }
  }
  return { release: letGo };
}

// ---------------------------------------------------------------------------------------------------------------------
// The build lease: one whole apply of one app in one workspace
// ---------------------------------------------------------------------------------------------------------------------

// The workspace an apply leases when its caller named none: the app folder's `.maker-workspace`, as the CLI makes it beside app-spec.json and as
// the pages phase has always found it. Every applying entry resolves it through this one function, so the lease a caller holds and the lease its
// callee looks for name the same folder.
const applyWorkspaceOf = (opts = {}) => opts.workspaceDir || path.join(path.resolve(opts.appDir || '.'), '.maker-workspace');

// The capabilities this process has handed out, each the proof that a lease is held: an empty frozen object that only withAppBuildLease makes,
// recognised by identity here. Not JSON, not a flag, not an environment variable, not a pid - a callee borrows a lease only when its caller hands it
// the very object, so two independent applies in one process still compete like two processes do (sharing a pid is not owning a lease).
const capabilities = new WeakMap();

// `retry: NEVER` for both refusals below: running the build's phases again cannot release another build's lease or make a capability valid, and a
// refusal quotes the lock's path, which holds the maker's folder - the retry rule must never read its words. `recoverable` is the operator's: a
// later run of the same command can proceed once the other build has finished. It never authorizes the build's own automatic re-run.
function buildLocked(appUnique, lockPath, lease) {
  return new BuildHalt(`another build may be applying '${appUnique}' in this workspace \u2014 refusing a second concurrent apply (would risk duplicate creation). Re-run the same command after it finishes. If no build using this workspace is running, inspect ${blockingName(lease, lockPath)} and remove it only if it is abandoned; keep the workspace and its recovery records.${unreleasedNote(lease)}${uninspectableNote(lease)}`, { phase: 'preflight', code: 'build-locked', recoverable: true, retry: RETRY.NEVER });
}
// The workspace lease's refusals, one code for both (`retry: NEVER`, as above: running the phases again takes the lease no sooner, and the refusal
// quotes the lease's path, which holds the maker's folder). A clear in progress: the folder this build would start in is about to be moved and
// deleted, so it is refused at once rather than waited for. Any other holder that has not let go within the bounded wait: the refusal says what
// holds it, in the lease's own words (host/apply-snapshot-store.js acquireLease: whose pid, for how long, or a reclaim in progress).
function workspaceClearing(appUnique, lockPath) {
  return new BuildHalt(`a --clear-workspace of this workspace is in progress \u2014 refusing to start an apply of '${appUnique}' in a folder that is being removed. Re-run the same command once that teardown has finished; if no teardown of this workspace is running, inspect ${lockPath} and ${lockPath}.reclaim and remove them only if they are abandoned.`, { phase: 'preflight', code: 'workspace-busy', recoverable: true, retry: RETRY.NEVER });
}
function workspaceBusy(appUnique, lockPath, lease) {
  const blocking = blockingName(lease, lockPath);
  return new BuildHalt(`the workspace lease ${blocking} is still held by another writer of this workspace after ${WORKSPACE_TAKE_ATTEMPTS} tries (${lease.reason}) \u2014 refusing to start an apply of '${appUnique}'. Re-run the same command; if no build or teardown using this workspace is running, inspect ${blocking} and remove it only if it is abandoned.${uninspectableNote(lease)}`, { phase: 'preflight', code: 'workspace-busy', recoverable: true, retry: RETRY.NEVER });
}
// The wait between two tries of the workspace lease, and their number: ten tries 200 ms apart (under two seconds), the bound the approval's take of
// the same lease has (build-model-app.js withApprovalLease). Its holders hold it for a few file operations, which this outlasts many times over.
const WORKSPACE_TAKE_ATTEMPTS = 10;
const WORKSPACE_TAKE_PAUSE_MS = 200;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// The workspace lease's token draws no random number of its own (host/apply-snapshot-store.js acquireLease `rnd`). A token's `rnd` tells two
// holders apart that share a stamp - a pid and a time - and a build never shares this lease with another holder of its process: it holds it
// for one synchronous turn (the take, the build lock's take and the release, with nothing awaited between them), and another process's token
// differs by its pid. Drawing none leaves the random stream the rest of the build draws from where it was, so a seeded replay of a build
// (scripts/tests/helpers/replay-determinism.js) sends what it sent before the build's start took this lease.
const WORKSPACE_TAKE_RND = 'workspace-take';

// Whether the workspace lease is held by a --clear-workspace. The clear (host/apply-snapshot-store.js clearWorkspace) reserves the lease's claim
// file with the lease's own token before it moves the folder, and holds both until the move; the lease file and its claim then hold the same bytes:
//   apply-snapshot.lock          {"pid":1234,...,"token":"9f2c..."}
//   apply-snapshot.lock.reclaim  {"pid":1234,...,"token":"9f2c..."}
// A take-over of a dead holder's lease looks the same only between writing the lease and removing its claim - a few microseconds - and a build
// that sees it then is refused with the clear's words, which a re-run cures. A file that cannot be read (missing, being deleted) is no match.
function clearInProgress(lockPath) {
  try {
    const lock = fs.readFileSync(lockPath, 'utf8');
    return lock.length > 0 && fs.readFileSync(`${lockPath}.reclaim`, 'utf8') === lock;
  } catch {
    return false;
  }
}
// The workspace lease as a build's start takes it, so both routes that start one take the same file with the same token, judge its holder by the
// same rule and wait the same bound (startUnderWorkspaceLease, below). Answers takeLockFile's last result, with `clearing: true` on a refusal by a
// --clear-workspace in progress (never waited for); a create error is answered, not thrown. When the first try decides, the answer is that result
// itself, not a promise, so the caller takes its build lock next in the same turn; only a wait answers a promise. `wait(ms)` is awaited between two
// tries.
//
// Who holds the lease decides how its holder is judged. Its other holders - the snapshot writers, the approval, the heartbeat, the clear - stamp it
// with acquireLease's own { pid, at }, which process-owner.js cannot judge, and take one another's over by the store's rule: once that pid is not
// running (processAlive, host/apply-snapshot-store.js acquireLease). A build's start judges that stamp by that same rule: otherwise a writer that
// stopped abnormally inside its hold - Ctrl+C during a snapshot write - would refuse every build of the workspace until the maker deleted the file,
// where the next snapshot write heals it. Every other stamp - a build start's own, another machine's, anything with a field a writer never writes -
// is taken over only from an owner PROVEN gone, and an unreadable one never (no age rule). A clear's lease is never taken over by either rule: its
// claim file makes acquireLease refuse before any reclaim, and that refusal is the clear's.
const writerStamp = (held) => !!held && typeof held === 'object' && Object.keys(held).every((k) => k === 'pid' || k === 'at' || k === 'rnd')
  && Number.isInteger(held.pid) && held.pid > 0 && typeof held.at === 'number';
function takeWorkspaceLease(dir, { owner, now, wait }) {
  const isStale = (held) => (writerStamp(held) ? !processAlive(held.pid) : ownerState(held, owner).state === 'gone');
  const lockPath = leasePath(dir);
  const once = () => {
    const held = takeLockFile(dir, path.basename(lockPath), { owner, now: now || Date.now, rnd: WORKSPACE_TAKE_RND, isStale });
    if (held.ok || held.error) return held;
    return clearInProgress(lockPath) ? { ...held, clearing: true } : held;
  };
  const decided = (held) => held.ok || held.error || held.clearing;
  const first = once();
  if (decided(first)) return first;
  return (async () => {
    let held = first;
    for (let attempt = 2; attempt <= WORKSPACE_TAKE_ATTEMPTS && !decided(held); attempt += 1) {
      await wait(WORKSPACE_TAKE_PAUSE_MS);
      held = once();
    }
    return held;
  })();
}
// The start of a build, in its one order, for both routes that start one - withAppBuildLease below and the records adapter's app lease
// (scripts/host/node/records.js): the workspace lease (takeWorkspaceLease), then `takeLock()` - the build lock - under it, and the workspace lease
// let go on every way out of that take (held, refused, thrown), before the caller runs anything. Answers { workspace } - the workspace lease's
// result, and `lock`, what `takeLock` answered, when the lease was held - synchronously when the first try decides, else a promise of it; what
// `takeLock` throws is thrown after the release. `released()` is called after each release (the adapter wakes its waits on the lease).
function startUnderWorkspaceLease(dir, takeLock, { owner, now, wait, released }) {
  const under = (workspace) => {
    if (!workspace.ok) return { workspace };
    try {
      return { workspace, lock: takeLock() };
    } finally {
      // Owner-checked and silent (host/apply-snapshot-store.js releaseLease): a lease another writer took over is left as it is.
      releaseLease(workspace);
      if (typeof released === 'function') released();
    }
  };
  const workspace = takeWorkspaceLease(dir, { owner, now, wait });
  return workspace instanceof Promise ? workspace.then(under) : under(workspace);
}
function buildLeaseInvalid() {
  return new BuildHalt('the supplied build lease is not active for this app and workspace \u2014 refusing to apply without its own lease', { phase: 'preflight', code: 'build-lease-invalid', recoverable: false, retry: RETRY.NEVER });
}

// Runs `operation(buildLease)` while this process holds the build lease of the app `appUniqueName` (the raw name sdk-build.js appUniqueName gives)
// in the workspace `workspaceDir`, and answers what it answered, or throws what it threw - after the lease is let go.
//
// `buildLease` is how a nested apply BORROWS its caller's lease instead of taking one of its own (the CLI hands it to buildModelApp, which hands it to
// every attempt of runSdkBuild; the changed-only flow hands it to its builds): it must be a capability this function made, still active, for the same
// workspace folder (compared as the real path safe-fs resolves it, so two spellings of one folder are one) and the same app (without regard to case). A
// borrower runs the operation and releases nothing. Anything else - a string, a capability already released, one for another app or folder - is
// refused (`build-lease-invalid`): an apply never runs without a lease of its own or a valid borrowed one.
//
// Without a `buildLease` the lease is TAKEN: a held lock refuses at once (`build-locked`); there is no wait, no age limit and no flag that skips it.
// A lock whose owner is PROVEN gone is taken over, and `warn` says so; one whose owner is gone but that could not be taken over adds why. A create
// that failed for another reason than the lock being there (a folder that cannot be written) is that error. The lease is let go only when
// `operation` has settled - every request it awaited has answered - never by a timer, a signal handler or an exit hook that could fire while a
// write is still in flight; a release that cannot confirm the lock is gone says so through `warn` and does not change the result. The release is
// guarded from the moment the lock is ours: a `warn` that throws while it says the take-over lets the lock go, and its error is thrown (the
// operation does not run); one that throws while the lock is let go is not let out (sayAfterRelease).
// `owner` and `now` are the process-owner.js seams, for tests; `sleep` is the wait between two tries of the workspace lease, for tests.
//
// Before the build lock, the workspace's own lease is taken, and it is let go as soon as the build lock is held, before `operation` runs (see the
// header and startUnderWorkspaceLease). LOCK ORDER - who may wait for what. A build's start takes the workspace lease, then its build lock. Other
// holders take them the other way round: the teardown's --clear-workspace, the approval write (build-model-app.js withApprovalLease), the heartbeat
// and the tombstone's release (host/apply-snapshot-store.js) each hold their app's build lock when they take the workspace lease, and some of them
// wait for it, a bounded while. That is safe because no take of an app's build lock ever waits (one try, refused at once), so no holder of the
// workspace lease ever waits for a build lock, and every wait for the workspace lease is bounded: no wait cycle can form, and the order cannot hang
// - a reversed order meets a refusal, never a hang. The workspace lease is tried WORKSPACE_TAKE_ATTEMPTS times, WORKSPACE_TAKE_PAUSE_MS apart: its
// other holders (the snapshot writers of host/apply-snapshot-store.js, the approval of build-model-app.js) hold it for a few file operations, so a build
// must not fail on meeting one, but a holder that keeps it longer is a teardown or a writer that has stopped, and a build start that waited for it
// without end would hang where it should say what holds the folder. A clear in progress is refused at the first sight, without a wait. A workspace
// lease is taken over only from an owner its own kind of stamp proves gone (takeWorkspaceLease) - never on its age: a live writer's lease taken over
// would let two writers into the folder at once.
//
// Two known windows, both harmless. A build's start holds the workspace lease for one turn, and a snapshot write of a build already running (one
// try, host/apply-snapshot-store.js casWriteSnapshot, invalidateSnapshot) that falls in that turn is refused as it is by any other brief holder: it
// fails closed - the next run builds in full, or the fast path stops. And a build that looks while a dead holder's lease is being taken over can be
// refused in the clear's words (clearInProgress); a re-run cures both.
async function withAppBuildLease({ workspaceDir, appUniqueName, buildLease, warn, owner, now, sleep }, operation) {
  // A link or a file at the workspace's name is refused, a missing one is made (host/safe-fs.js), and the answer is the folder's real path: what a
  // borrower's folder is compared with.
  const root = assertSafeOutputDir(workspaceDir, { create: true });
  const app = canonicalAppOf(appUniqueName);
  if (buildLease !== undefined && buildLease !== null) {
    const held = typeof buildLease === 'object' ? capabilities.get(buildLease) : undefined;
    if (!held || !held.active || held.root !== root || held.app !== app) throw buildLeaseInvalid();
    return operation(buildLease);
  }
  // The first try is made before anything is awaited, so a build that starts just before a clear has the workspace lease and its build lock in the
  // same turn - the clear then sees the lock - and does not hand the clear a turn in which to move the folder first.
  const workspaceLease = leasePath(workspaceDir);
  const file = buildLockName(appUniqueName);
  let start = startUnderWorkspaceLease(workspaceDir, () => takeLockFile(workspaceDir, file, { owner, now: now || Date.now }), { owner, now, wait: typeof sleep === 'function' ? sleep : pause });
  if (start instanceof Promise) start = await start;
  const held = start.workspace;
  if (held.error) throw held.error;
  if (held.clearing) throw workspaceClearing(appUniqueName, workspaceLease);
  if (!held.ok) throw workspaceBusy(appUniqueName, workspaceLease, held);
  const lease = start.lock;
  if (!lease.ok) {
    if (lease.error) throw lease.error;
    throw buildLocked(appUniqueName, path.join(workspaceDir, file), lease);
  }
  const capability = Object.freeze({});
  const record = { root, app, active: true };
  capabilities.set(capability, record);
  try {
    // Inside the guard: the caller's `warn` is the first thing outside this module that runs once the lock is ours, and a callback that throws must
    // not leave the lock stamped with this process, which is alive - no later build could take it over.
    if (lease.reclaimed && typeof warn === 'function') {
      warn(`released the build lock for '${appUniqueName}': the build that held it (${describeOwner(lease.previous)}) is no longer running`);
    }
    return await operation(capability);
  } finally {
    record.active = false;
    releaseLockFile(lease, { warn, kind: 'build', appUnique: appUniqueName });
  }
}

// Whether `capability` is a build lease this module made that is still held, for `workspaceDir` and `appUniqueName`: what a record that only the build
// may write (dashboard-create-journal.js) checks before every write, so a dry run, a standalone verify or a capability already let go writes nothing.
function isBuildLeaseActive(capability, workspaceDir, appUniqueName) {
  const held = capability && typeof capability === 'object' ? capabilities.get(capability) : undefined;
  if (!held || !held.active) return false;
  try { return held.root === assertSafeOutputDir(workspaceDir, { create: false }) && held.app === canonicalAppOf(appUniqueName); } catch { return false; }
}

// The SDK's two refusals of an app folder's workspace as a whole, by code, and a halt written out in lines (no phase and no policy: only
// `transient: false`). Here, beside the build's lease of the same folder, because a plan words them too and loads none of the upgrade's own code
// (host/node/workspace-upgrade.js, which re-exports them and says what the formats are).
const WORKSPACE_BASELINE_CORRUPT = 'WORKSPACE_BASELINE_CORRUPT';
const INCOMPATIBLE_WORKSPACE = 'INCOMPATIBLE_WORKSPACE';
function haltOfLines(code, lines, cause) {
  return Object.assign(new Error(lines.join('\n')), { code, transient: false, ...(cause ? { cause } : {}) });
}

// The halt for the SDK's refusal of the folder as a whole, as an --apply meets it when it opens the folder; null for any other error.
//   WORKSPACE_BASELINE_CORRUPT   { type, id, reason }  a sync record the SDK would not read (missing, not JSON, a digest that does not
//                                match): it refuses before its first write, so an upgrade it refuses has not begun.
//   INCOMPATIBLE_WORKSPACE       { workspaceVersion, supportedVersion }  a folder a newer version of the plugin has upgraded.
function workspaceUpgradeError(err, { workspaceDir } = {}) {
  if (!err || typeof err !== 'object') return null;
  if (err.code === WORKSPACE_BASELINE_CORRUPT) {
    const what = err.type && err.id ? `the SDK\u2019s saved record of ${err.type} '${err.id}'` : 'one of the SDK\u2019s saved records';
    return haltOfLines(WORKSPACE_BASELINE_CORRUPT, [
      'the build stopped before writing anything: it could not open its app folder\u2019s workspace,',
      `  ${workspaceDir}`,
      `because ${what} is missing or corrupt${err.reason ? ` (${err.reason})` : ''}. Nothing in the folder was changed.`,
      'Keep the folder: a saved copy that was never pushed lives only there, and so do the page-ownership receipts and the baseline (last-applied.json) a rebuild needs.',
      'Restore the record from a backup of the folder and run again; or build this app in a fresh app folder (copy app-spec.json and the files it names into it), or pass --workspace <a new folder>.',
    ], err);
  }
  if (err.code === INCOMPATIBLE_WORKSPACE) {
    const versions = Number.isInteger(err.workspaceVersion) && Number.isInteger(err.supportedVersion)
      ? ` (format ${err.workspaceVersion}; this version reads format ${err.supportedVersion} and earlier)` : '';
    return haltOfLines(INCOMPATIBLE_WORKSPACE, [
      'the build stopped before reading or writing anything in its app folder\u2019s workspace,',
      `  ${workspaceDir}`,
      `which a newer version of the model-apps plugin has upgraded to a newer format${versions}. Nothing in the folder was changed.`,
      'Update the model-apps plugin and run again; or build this app in a fresh app folder (copy app-spec.json and the files it names into it), or pass --workspace <a new folder>.',
    ], err);
  }
  return null;
}

module.exports = {
  isBuildLeaseActive,
  withAppBuildLease,
  applyWorkspaceOf,
  acquireAppPagesLease,
  buildLockName,
  canonicalPagesLockName,
  legacyPagesLockName,
  // The start of a build as the records adapter's app lease makes it (scripts/host/node/records.js).
  startUnderWorkspaceLease,
  WORKSPACE_TAKE_ATTEMPTS,
  // For tests.
  canonicalAppOf,
  takeLockFile,
  releaseLockFile,
  haltOfLines, workspaceUpgradeError, WORKSPACE_BASELINE_CORRUPT, INCOMPATIBLE_WORKSPACE,
};
