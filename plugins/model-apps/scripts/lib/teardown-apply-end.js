'use strict';

// How a teardown's apply ends (teardown-model-app.js): the --clear-workspace step run under the app's build lease, and — on the
// engine route, the command line's only one (`applyOnEngine`) — the one owner of the run from the client's construction
// to the emitted result, and the end of the run (engine/gates/teardown-root.js `settle`) awaited under the lease.
// Every collaborator that touches the disk, the process or the network is the entry's, handed in.

const { survivorClearRefusal } = require('../../engine/teardown/delete-outcomes.js');

// What a failure says, whatever was thrown: a throw of nothing, a primitive, a frozen object or a proxy whose traps throw.
function said(error) {
  if (error === undefined || error === null || error === '') return 'it failed without giving a reason';
  try {
    return error !== null && typeof error === 'object' && typeof error.message === 'string' && error.message ? error.message : String(error);
  } catch {
    return 'a failure that could not be read';
  }
}

// Why the end of the run was not clean: its failure first, then every other step of the end that failed (a cut send and a signal
// that could not be left, say), each distinct failure said once — none is dropped because another came first.
function endReasons(outcome) {
  const errors = outcome.error !== null && outcome.error !== undefined ? [outcome.error] : [];
  for (const c of Array.isArray(outcome.cleanup) ? outcome.cleanup : []) if (!errors.includes(c.error)) errors.push(c.error);
  const words = [...new Set(errors.map(said))];
  return words.length ? words.join('; ') : 'the run did not end cleanly';
}

// What to do next, after an end that was not clean. A local tombstone fences the changed-only snapshot, not the service: a write
// cut with no answer (the end's `maybeApplied` entry) may still take effect, so the advice is to check before running again, never
// a plain re-run. A result that already says it must not be retried as it is (a refusal's `retry: 'never'`, with its `nextStep`)
// keeps that: no advice is added to it (a refusal comes before any delete, so no write of the run can be cut there).
function nextAfter(r, outcome) {
  let never = false;
  try { never = r !== null && typeof r === 'object' && r.retry === 'never'; } catch { never = false; }
  if (never) return null;
  const cut = Array.isArray(outcome.cleanup) && outcome.cleanup.some((c) => c !== null && typeof c === 'object' && c.maybeApplied === true);
  return cut ? 'a write may have been applied: check the environment before you re-run the teardown' : 're-run the teardown';
}

// A result the end of the run did not leave clean: failed, with the end's reasons added to its errors. One already failed (a
// refusal under the lease, a failed step) keeps its own errors first, so the reason a maker reads first is still its own; both
// are kept. `tombstoned`: this run wrote the changed-only tombstone, which an unclean end keeps — said only when it did.
function unsettledResult(r, outcome, log, tombstoned) {
  const tail = [tombstoned ? 'the changed-only snapshot stays tombstoned' : null, nextAfter(r, outcome)].filter((t) => t !== null);
  const msg = `the teardown's requests did not all end cleanly (${endReasons(outcome)})${tail.length ? ` — ${tail.join('; ')}` : ''}`;
  log(`\n✗ ${msg}`);
  try {
    const base = r !== null && typeof r === 'object' ? r : {};
    return { ...base, ok: false, errors: [...(Array.isArray(base.errors) ? base.errors : []), msg] };
  } catch {
    return { ok: false, errors: [msg] };
  }
}

// The engine route's end under the build lease (teardownModelApp's `ending`). The run is ended (`settle`: revoke, close, drain
// every send in flight, read the failure the run kept) BEFORE anything reads whether it was clean and before the lease is let go:
//   fenced(ran, tombstoned)  a run that reached its deletes, ended before its tombstone is released: an unclean end keeps it;
//   leased(work)             every other exit under the lease — a configuration refusal, a tombstone that could not be written, a
//                            throw before the deletes started, the clear — ended there too, inside the lease;
//   told()                   whether the end's outcome was already put on the result, so the owner does not tell it twice;
//   warned(warn)             the lease's own warning (lib/app-operation-lease.js: a lock whose owner is gone, taken over) as the
//                            lease is handed it. The lease says it once the lock is ours but BEFORE the work, and lets the lock go
//                            if it throws — before the run could be ended. So until the work starts it is held, and said as the
//                            work's first step, where a throw ends the run inside the lease like any other; nothing is said
//                            between the two, so it is said where it always was. Once the work has started it is said at once.
// A run that threw keeps its own error: the end is told of it (`{ thrown }`, whatever was thrown — a failure is told by its
// presence) and never replaces it; the end is claimed once (teardown-root.js `settle`), so a second ask answers the first end.
function leaseSettlement(settle, log) {
  let told = false;
  let early = [];
  const warned = (warn) => (message) => { if (early === null) warn(message); else early.push(() => warn(message)); };
  const end = async (ran, tombstoned) => {
    told = true;
    let r;
    try {
      r = await ran;
    } catch (error) {
      // The end's own failure, if it has one, is read again by the owner (teardown-root.js `own`); the thrown error stays first.
      try { await settle({ thrown: error }); } catch { /* read by own */ }
      throw error;
    }
    const outcome = await settle();
    return outcome.status === 'ok' ? r : unsettledResult(r, outcome, log, tombstoned);
  };
  const leased = (work) => async () => {
    let r;
    try {
      const held = early;
      early = null;
      for (const say of held) say();
      r = await work();
    } catch (error) {
      if (!told) {
        told = true;
        try { await settle({ thrown: error }); } catch { /* read by own */ }
      }
      throw error;
    }
    return told ? r : end(r, false);
  };
  return Object.freeze({ fenced: end, leased, warned, told: () => told });
}

// A teardown's apply on the engine route (teardown-model-app.js main, and runOnEngine): ONE owner from the client's construction to the
// emitted result. The teardown root (host/teardown-apply.js, engine/gates/teardown-root.js) connects its one Dataverse role and
// hands this owner the run's client alone; the SDK is made over that client and initialised inside the owner, so its first
// request is already the run's. Under the lease every exit ends the run before the lease is let go (leaseSettlement); a teardown
// that returns before the lease is ended by `own`. The SDK's throwaway folder is retired last, whatever happened (`finally`).
// The run's FIRST failure is the primary — a step's result, or what was thrown, kept by presence — and is what is emitted; every
// later failure (a step of the end, the folder) is written beside it, never in its place, and fails the run (exit 1).
// `parts`: the entry's collaborators — openTeardownApply, sdkOver(client, keep), runTeardownApp, clearParts, emitResult,
// makeWritesBlocking and the process (`proc`) it writes to.
async function applyOnEngine({ env, spec, opts, managed, flags, workspaceDir, host }, parts) {
  const { openTeardownApply, sdkOver, runTeardownApp, clearParts, emitResult, makeWritesBlocking, proc } = parts;
  const log = (m) => proc.stderr.write(m + '\n');
  const root = openTeardownApply({ env, managed, host });
  const clear = workspaceClear({ apply: true, flags, workspaceDir }, { ...clearParts, makeWritesBlocking, proc });
  let workspace = null;
  let started = false;
  let ending = null;
  let primary = null;
  const secondary = [];
  let r;
  try {
    const owned = await root.own(async ({ client, settle }) => {
      ending = leaseSettlement(settle, log);
      const sdk = sdkOver(client, (w) => (workspace = w));
      await sdk.initWorkspace();
      started = true;
      return runTeardownApp(spec, opts, { log, sdk, underLease: clear.underLease }, ending);
    });
    if (owned.failed) {
      primary = { error: owned.error };
      for (const c of owned.outcome.cleanup) if (c.error !== owned.error) secondary.push({ what: `the teardown's end also failed (${c.step})`, error: c.error });
    } else {
      r = owned.value;
      // An end not yet told: a teardown that returned before the lease (a refusal, an invalid spec), ended by own.
      if (owned.outcome.status !== 'ok' && !(ending !== null && ending.told())) r = unsettledResult(r, owned.outcome, log, false);
      // The clear's outcome lines come after the teardown's result is settled: a failure to write them is a later failure, kept
      // beside the result rather than in its place.
      try { clear.report(); } catch (error) { secondary.push({ what: 'the --clear-workspace outcome could not be written', error, late: true }); }
    }
  } catch (error) {
    primary = { error };
  } finally {
    // Quietly when the SDK never started, as makeSdk does: the startup error is the one a maker can act on.
    if (workspace !== null) {
      try { workspace.cleanup(started ? {} : { quietly: true }); } catch (error) { secondary.push({ what: 'the teardown\'s temporary SDK folder could not be removed', error, late: true }); }
    }
  }
  makeWritesBlocking(proc.stdout, proc.stderr);
  for (const s of secondary) proc.stderr.write(`⚠ ${s.what}: ${said(s.error)}\n`);
  if (primary !== null) return emitResult(false, primary.error);
  const late = secondary.find((s) => s.late);
  if (late) return emitResult(false, failedWith(r, said(late.error)));
  return emitResult(r.ok, r);
}

// The run's result, failed by a later step whose reason is `why`: its own fields and errors kept, never replaced. A result that
// cannot be copied (not an object, or one whose copy throws) is answered by the reason alone, still failed.
function failedWith(r, why) {
  if (r !== null && typeof r === 'object') {
    try { return { ...r, ok: false, cleanupError: why }; } catch { /* below */ }
  }
  return { ok: false, cleanupError: why };
}

// The --clear-workspace part of an apply: `underLease` is teardownModelApp's `deps.underLease`, and
// `report()` writes its outcome once the teardown has returned. What it checks and clears with, the writes it makes blocking and
// the process it writes to are the entry's own (teardown-model-app.js), handed in: a test that stands in for one of the entry's
// modules, or loads the entry with a process of its own, has this step use it too. The flag is read from the entry's parsed
// `flags` only here, under the lease, at the points and as often as the entry always read it.
function workspaceClear({ apply, flags, workspaceDir }, { snapStore, assertTeardownClear, checkWorkspaceClearable, checkPageOwnershipClearable, assertDashboardRecordsClear, assertOrdinaryViewsClear, makeWritesBlocking, proc }) {
  // Clear the local workspace only after a clean apply — stale metadata there would make a subsequent rebuild skip tables that no longer exist.
  // Filesystem-local, opt-in. A run that kept rows it owns as protected or unresolved (result.survivors) keeps the workspace a re-run needs to find them, and says so.
  //
  // #807: the clear runs while the teardown still holds the app's build lease (teardownModelApp `deps.underLease`), so no build of the
  // app can start in the workspace between the deletes and the clear and then have its folder, lock and all, moved and deleted under it.
  // Its outcome is only written after the teardown returns: those are the run's last writes (below).
  let clearOutcome = null;
  const underLease = async (result, { workspaceCreated }) => {
    if (apply && flags['clear-workspace'] && result && result.survivors) { clearOutcome = { cleared: { ok: false, reason: survivorClearRefusal(result.survivors) } }; return; }
    if (!(apply && flags['clear-workspace'] && result && result.ok && !result.dryRun)) return;
    // A workspace folder this teardown made itself (none was there) holds nothing but the lease's lock: the teardown removes it once the
    // lock is let go, as it always did, and the clear then finds nothing to clear (said below).
    if (workspaceCreated) { clearOutcome = { deferred: true }; return; }
    // VALIDATE BEFORE DELETING. `--workspace` is caller-supplied and this runs immediately
    // after a SUCCESSFUL teardown — the moment an operator is least expecting data loss — so an
    // unguarded `rmSync(dir, { recursive: true, force: true })` on a mistyped path, or on a
    // shell variable that expanded to a repo root, destroyed real work. Refusal is a WARNING,
    // not a failure: the teardown itself already succeeded, and the cost of refusing is only a
    // stale cache directory the operator can remove by hand.
    //
    // A workspace whose changed-only snapshot is still tombstoned — another teardown of it is running,
    // or the release failed — is left whole: deleting it deletes the fence that teardown depends on.
    const clearable = result.snapshotKept
      ? { ok: false, reason: `the workspace still holds the changed-only fence (${result.snapshotKept}); clear it once that is done` }
      : checkWorkspaceClearable(workspaceDir);
    //
    // The clear itself runs under the workspace's lease, and only while no snapshot has appeared since this
    // teardown's release — another teardown's tombstone, say, which removing the folder in place after the
    // release deleted (apply-snapshot-store.js clearWorkspace).
    // The path guard proves this is a cache directory; it cannot decide whether its ownership
    // records are disposable. Retain all unconsumed records, including foreign scopes.
    // Check under the clear lease and again after atomic isolation, before recursive removal:
    // another app can finish a receipt between the first check and the directory rename.
    // #807: the configuration create receipt is checked the same way, against the target and then the isolated folder: a workspace
    // holding an open or deferred unit, an unreadable receipt, a quarantine or its archive is never disposable.
    const requireDisposable = (dir) => {
      const ownership = checkPageOwnershipClearable(dir);
      if (!ownership.ok) throw new Error(ownership.reason);
      assertTeardownClear(dir);
      assertDashboardRecordsClear(dir);
      assertOrdinaryViewsClear(dir);
    };
    const cleared = clearable.ok ? snapStore.clearWorkspace(clearable.target, {
      beforeRename: () => requireDisposable(clearable.target),
      beforeRemove: requireDisposable,
    }) : clearable;
    clearOutcome = { clearable, cleared };
  };
  const report = () => {
    if (!clearOutcome) return;
    // The folder the teardown made is removed by now, so this reports what it reported before: nothing to clear. One still there was
    // written into after the lease was let go — a build that started in it — and is that build's to keep.
    let { clearable, cleared } = clearOutcome;
    if (clearOutcome.deferred) {
      clearable = checkWorkspaceClearable(workspaceDir);
      cleared = clearable.ok ? { ok: false, reason: 'a build of the app started in the workspace after this teardown made it; it is that build\'s to keep' } : clearable;
    }
    // The run's last writes: these lines, then the result and the exit, with no turn of the event loop between them — made blocking (lib/output-redaction.js).
    makeWritesBlocking(proc.stdout, proc.stderr);
    if (cleared.ok) {
      proc.stderr.write(`\ncleared workspace ${clearable.target}${cleared.leftover ? ` (${cleared.reason})` : ''}\n`);
    } else {
      proc.stderr.write(`\nskipped --clear-workspace: ${cleared.reason}\n`);
    }
  };
  return { underLease, report };
}

// What a clean teardown says when its release kept the changed-only snapshot (teardown-model-app.js, the release), and the
// `snapshotKept` it puts on the result, so main() leaves the workspace alone (--clear-workspace would delete the fence). The
// shared body run with a caller's own SDK (teardownModelApp, no engine end) keeps the words it always printed (`onEngine` false). On the engine route a snapshot kept because the tombstone
// still lists another teardown says only what was seen: the release keeps an entry whose process id is in use and that was
// seen within `staleMs` (lib/apply-snapshot-store.js liveTeardowns), and an entry records no more of its process than the id,
// so a teardown that was killed reads as running while another process has its id. Nothing here promises that another run
// will remove the snapshot; the maker is told to re-run this teardown once no other is running, whose own release removes it.
function keptSnapshot(r, rel, onEngine) {
  const others = rel.left && Array.isArray(rel.others) ? rel.others : null;
  if (!onEngine || others === null || !others.length) {
    r.snapshotKept = rel.reason;
    return `the changed-only snapshot stays tombstoned: ${rel.reason}.${rel.left ? ' The last of them to finish removes it.' : ' A --changed-only build full-builds until a clean teardown removes it.'}`;
  }
  const minutes = Math.round(rel.staleMs / 60000);
  r.snapshotKept = `it still lists ${others.length} other teardown(s) of this workspace (pid ${others.map((t) => t.pid).join(', ')}) whose process id is in use, `
    + 'and this run cannot tell whether that is a teardown still running or another process that now has its id. '
    + `Once no other teardown of this app is running, re-run this teardown to remove the snapshot (an entry stops counting ${minutes} minutes after it was last seen).`;
  return `the changed-only snapshot stays tombstoned: ${r.snapshotKept}`;
}

module.exports = { workspaceClear, applyOnEngine, keptSnapshot };
