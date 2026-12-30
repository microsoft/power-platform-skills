'use strict';
// The owner of a teardown's apply on the engine route (teardown-model-app.js main): from the client's construction to the result
// the command line emits. It ends the process's run - the entry's `emitResult` and the process it writes to - so it is host code;
// what it decides with (the end under the lease, an unclean end's result, the --clear-workspace step, the snapshot's words) is the
// engine's: engine/teardown/apply-end.js, the module this part was cut from, body unchanged.

const { workspaceClear, keptSnapshot, said, leaseSettlement, unsettledResult } = require('../../engine/teardown/apply-end.js');

// A teardown's apply on the engine route (teardown-model-app.js main, and runOnEngine): ONE owner from the client's construction to the
// emitted result. The teardown root (host/teardown-apply.js, engine/gates/teardown-root.js) connects its one Dataverse role and
// hands this owner the run's client alone; the SDK is made over that client and initialised inside the owner, so its first
// request is already the run's. Under the lease every exit ends the run before the lease is let go (leaseSettlement); a teardown
// that returns before the lease is ended by `own`. The SDK's throwaway folder is retired last, whatever happened (`finally`).
// The run's FIRST failure is the primary - a step's result, or what was thrown, kept by presence - and is what is emitted; every
// later failure (a step of the end, the folder) is written beside it, never in its place, and fails the run (exit 1).
// `parts`: the entry's collaborators - openTeardownApply, sdkOver(client, keep), runTeardownApp, clearParts, emitResult,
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
  if (proc.stderr.writableLength) await require('./drain-writes.js').drainWrites(proc.stderr); // the teardown's own lines, still queued when a reader is behind
  makeWritesBlocking(proc.stdout, proc.stderr);
  for (const s of secondary) proc.stderr.write(`\u26a0 ${s.what}: ${said(s.error)}\n`);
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

module.exports = { workspaceClear, applyOnEngine, keptSnapshot };
