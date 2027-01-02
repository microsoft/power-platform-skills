'use strict';
// What a halted attempt still owes, put on its error once per attempt. Its own module so the step driver and the
// attempt both reach it without a require cycle. Moved from host/sdk-build.js unchanged.

const { RETRY } = require('../../transport/retry-policy.js');
const { BuildHalt } = require('./common.js');

// Puts on a halt what its attempt still owes (see runSdkBuildAttempt), once per attempt: the first call decides, a later one keeps that.
// Whether it has been settled is the attempt's own ledger's (owed.debtsSettled, made false with the ledger), not the error's: a retried
// build can halt again on the very error object an earlier attempt halted on (an SDK that rejects with one instance twice), and that attempt
// owes its own debts. A frozen error, which cannot carry them, has its ledger settled once all the same. A ledger that cannot record it
// (a frozen one) is settled without throwing, at each call: the attempt's own ledger (run.js) is a plain object that records it, and
// the writer keeps no latch of its own (module state would be shared by every caller of one engine).
// It is not a pure read: the barrier's allow records a path it withholds and can mark a routed publish wanted, so it runs exactly once,
// at the point the answer is final. Settling earlier - at the first SDK rejection inside a step - would be wrong: a step swallows a
// bulk rejection to fall back, and a worker's rejection can come before a sibling's save that is owed too.
function settleHaltDebts(err, owed) {
  if (!owed || !err || typeof err !== 'object' || owed.debtsSettled === true) return;
  Reflect.set(owed, 'debtsSettled', true);
  // For the caller's last settle, which also pays what earlier attempts owed, and asks only then (holdWaitingTables).
  if (owed.tablesWaiting) try { Object.defineProperty(err, 'tablesWaiting', { value: Object.assign(() => owed.tablesWaiting(), { heldBack: owed.heldBack.size > 0 }), enumerable: false, configurable: true, writable: true }); } catch { /* as below */ }
  if (owed.tables.size > 0 || owed.paid) {
    try {
      // Not enumerable: they ride along for the caller, never into a serialized error or the journal.
      Object.defineProperty(err, 'owedPublishes', { value: [...owed.tables].filter(([logical]) => owed.barrier.allow(logical, 'settle after a halt')).map(([, target]) => target), enumerable: false, configurable: true, writable: true });
      Object.defineProperty(err, 'owedPaid', { value: owed.paid, enumerable: false, configurable: true, writable: true });
    } catch { /* a frozen error carries nothing; the re-run saves the views again and owes their publish */ }
  }
  // Also when nothing is owed any more but an attempt was handed a debt: the empty list is how the caller learns it was paid.
  if (owed.lengths.size > 0 || owed.carriedIn > 0) {
    try {
      Object.defineProperty(err, 'owedLengths', { value: [...owed.lengths.values()], enumerable: false, configurable: true, writable: true });
    } catch { /* a frozen error carries nothing; a run that finds the table leaves its name column as it is, which the warning said */ }
  }
}

/**
 * Before a build that stopped for good publishes what its attempts owed: a table one of whose views or forms, or a dashboard that shows it, waits to be settled is withheld, and named with everything else that was. Not
 * sooner: an attempt that is run again settles it and publishes the table. `owes`: whether an attempt owes a publish; with none owed and none held back there is nothing to withhold.
 */
function holdWaitingTables(barrier, { tablesWaiting }, owes) {
  if (!owes && !tablesWaiting.heldBack) return;
  const { waitsLabel } = require('../../support/publication-withheld-text.js');
  for (const waiting of tablesWaiting()) barrier.block(waiting.table, waitsLabel(waiting));
}

// The halt of an app whose component pin stayed unconfirmed (run-publish-app.js pinUnconfirmedHalt), finished where the steps stop. Only the
// step runner's wrapper (entity-provision.js makeRunner) of that very error is changed: the signal is the error object this attempt's writer
// threw, kept on its own `run`, so no other failure - one that merely shares the code included - is read or touched. The wrapper object itself is
// kept, because the step driver has already put on it what the attempt owes (halt-debts.js settleHaltDebts) and the pages phase what its disposal
// left (keep-primary.js); only the words and the policy the runner gave it by default are replaced: the pin's phase and code, recoverable (a full
// re-run finishes it), never retried by this run (the change set may have committed, so sending it again is no repair), and the run's incomplete
// work, earlier entries included, as the end-of-build halt carries it. `stopsServiceWrites` makes the settlement after the halt send nothing
// (apply-body.js), so no deferred table publish or name column length is written after the build stopped short of the app's publish.
function finishPinHalt(run, err) {
  const signal = run.pinHaltSignal;
  if (!signal || !(err instanceof BuildHalt) || err.cause !== signal) return;
  err.phase = 'app-shell';
  err.code = signal.code;
  err.message = signal.message;
  err.recoverable = true;
  err.retry = RETRY.NEVER;
  err.transient = false;
  // Not enumerable, like owedPublishes: they ride along for the caller, never into a serialized error or the journal.
  Object.defineProperty(err, 'incomplete', { value: run.incomplete, enumerable: false, configurable: true, writable: true });
  Object.defineProperty(err, 'stopsServiceWrites', { value: true, enumerable: false, configurable: true });
}

module.exports = { settleHaltDebts, holdWaitingTables, finishPinHalt };
