'use strict';
// One table's default-view enrichment in the build's views phase (host/sdk-build.js defaultViewEnrichmentPhase): the SDK call, how
// its answer is read, and who publishes what it saved.
//
// Two routes, chosen per call:
//   - deferred and inspected: `enrichDefaultViews(..., { publish: false })` answers a record ({ updated, results, pendingPublish })
//     the build reads. It is taken when phase 8 publishes (`defer`: the record's saved views are owed to it, recordOwed) and, on an
//     SDK that answers typed outcomes (engine/transport/push-result.js typedOutcomesOf), on EVERY route: the eager form answers only
//     `{ updated }` and a thrown transport error, so a view whose write was lost read as a plain connection failure the build ran
//     again - sending the write again. Without phase 8 the build then publishes what the record saved itself, as the SDK's eager
//     form would have (a routed table by the managed publisher).
//   - eager: today's bundle without --publish - the SDK saves and publishes in one call and reports nothing per view; unchanged.
//
// A view the record (or the receipt on its error) cannot vouch for - "reconciliation required", or a write that may stand
// unconfirmed (engine/support/push-facts.js unsettledEnrichmentOf) - withholds the WHOLE table's publish for the invocation (the
// barrier outlives the attempt, so a retry and the settle after a halt withhold it too) until the view is fetched again and
// reviewed; its save stays saved and the run incomplete. The table is then never enriched again by the invocation: a later attempt
// sends nothing for it, because the write in doubt may stand and is never to be sent again. A record without the facts (today's
// bundle) names none, and the table is owed and enriched exactly as before.
const { unsettledEnrichmentOf, mayHaveWritten, neverResend } = require('../../support/push-facts.js');
const { partialEnrichment } = require('./default-view-enrichment.js');
const { familiesOf } = require('../../support/sdk-families.js');
const { causeChain, serviceCodeOf } = require('../../transport/retry-policy.js');

// The hold is the barrier's own block under this label, so it lives exactly as long as the invocation's barrier
// (host/publication-barrier.js) and is read back from it (withheld()): an engine module keeps no table of its own between callers.
const holdLabel = (logical) => `the default-view enrichment of ${logical} (`;

function holdDefaultViews(barrier, logical, ids) {
  if (ids.length) barrier.block(logical, `${holdLabel(logical)}view ${ids.join(', ')} may hold a write the workspace did not record \u2014 run the same command again: it reads the view first)`);
}

// The hold is also kept beyond the invocation, through the `holds` port (host/default-view-holds.js: the workspace's record, which the next
// build loads into its barrier and the next teardown stops on); blocked first, so a record that cannot be written still holds this invocation.
// `conflicts` says what each view was sent (run-save-conflicts.js sentOf), by which a later build lets the hold go (default-view-release.js).
function holdUnsettled(barrier, logical, record, holds, conflicts) {
  holdViews(barrier, logical, unsettledEnrichmentOf(record), holds, conflicts);
}
function holdViews(barrier, logical, ids, holds, conflicts) {
  if (!ids.length) return;
  holdDefaultViews(barrier, logical, ids);
  if (holds) holds.record(logical, ids, conflicts ? conflicts.sentOf : () => null);
}

const heldUnsettled = (barrier, logical) => barrier.withheld().some((w) => (w.blockedBy || []).some((l) => l.startsWith(holdLabel(logical))));

// A failed enrichment whose receipt leaves views in doubt stops naming them: the SDK's own stop (e.g. WORKSPACE_MANIFEST_NOT_RECORDED,
// "enrichDefaultViews changed workspace files, but their manifest update could not be confirmed") names no view, and a maker cannot
// tell which ones to review. The SDK's error is never changed (it may be frozen, or held elsewhere): it is the cause of a stop with
// the same code, its words and the views', and `transient: false` (host/retry-policy.js reads it), so the write in doubt is never
// sent again. With no view in doubt (always, on a bundle without the facts) the error is answered as it was.
function namingUnsettled(err, ids) {
  if (!ids.length) return err;
  const words = err && err.code === 'PUSH_OUTCOME_UNKNOWN' ? 'a write was sent and its answer was lost or ambiguous, so whether it was applied is not known. It is not sent again.' : err && typeof err.message === 'string' ? err.message : String(err);
  const stop = new Error(`Run the same command again: it reads the view from the environment, and goes on when it holds what was sent. Default view ${ids.join(', ')} may hold a write the workspace did not record: ${words}`);
  return Object.assign(stop, { code: err && err.code, cause: err, transient: false });
}

/**
 * Enrich `logical`'s default views. `run` carries the phase's context: { authorViewIds, barrier, defer, typed (the SDK answers typed
 * outcomes: engine/transport/push-result.js typedOutcomesOf, which a feature module does not require), recordOwed(logical, record),
 * marked(err) (the build's stop for a default view), managed() (null unless the table is routed: its managed publication),
 * publishOne(type, id, label) (the build's table publication of one artifact), requireSuccessfulPush (host/push-outcome.js, the build's
 * stop for a push refused by value - handed in, as an engine module takes nothing from scripts/lib), holds (null, or the workspace's
 * record of held tables: { record(logical, ids, sentOf) }, typed SDK only), conflicts (engine/build/writer/run-save-conflicts.js, or none: the copy of a
 * refused save then stays, and the next build stops at it) }. Answers the ids of the views it updated.
 */
async function enrichTableDefaultViews(sdk, logical, cols, run) {
  if (!run.conflicts) return enrichOnce(sdk, logical, cols, run);
  // A view's copy an earlier run left with an edit it never sent stops the SDK's read of it. Each such view is put aside once, and the table's
  // enrichment is run again: what it saved before that view is saved again with the same columns.
  const seen = new Set();
  for (;;) {
    try {
      return await enrichOnce(sdk, logical, cols, run);
    } catch (error) {
      // The enrichment's own error carries the code only; the one it came from names the view.
      const kept = causeChain(error).find((one) => one && one.code === 'LOCAL_EDITS_WOULD_BE_LOST' && one.id);
      if (!kept || seen.has(kept.id) || !(await run.conflicts.takeView(kept, logical))) throw error;
      seen.add(kept.id);
    }
  }
}

// The server's copy of a default view a conflict is waiting for, with an edit an earlier run left in the workspace written down first: this run replaces the whole list of
// columns. Also where there is no copy: a run that ended after it had moved one away left none. Answers false when the view is gone.
async function readWaitingView(sdk, logical, id, guard, conflicts) {
  try {
    await familiesOf(sdk).session.fetchArtifact('view', id);
  } catch (error) {
    if (await conflicts.takeView(error, logical)) return true;
    // Dataverse's own "does not exist" only: HTTP 404 with { "error": { "code": "0x80040217", "message": "savedquery With Id = ... Does Not Exist" } }.
    // https://learn.microsoft.com/power-apps/developer/data-platform/reference/web-service-error-codes
    if (!error || error.statusCode !== 404 || serviceCodeOf(error) !== '0x80040217') throw error;
    guard.gone();
    return false;
  }
  // The fetch keeps a copy that was edited while the server has not moved.
  await conflicts.takeViewCopy(id, logical);
  return true;
}

// The save of ONE default view a conflict is waiting for. The SDK's own enrichment reads, edits and saves in one call, so nothing could look at what
// it is about to save; this makes the same edit (the whole list of columns, as that call does) and asks first (engine/features/app/save-conflict.js).
// Answers the record of it, as the SDK's enrichment answers one, or null when the view is gone or holds the columns already. A save whose outcome is not
// known, or that the workspace did not record, holds the table exactly as the enrichment's own does, and leaves the conflict waiting.
async function saveWaitingView(sdk, logical, id, cols, run) {
  const guard = run.conflicts.defaultView(id, logical, cols);
  if (!(await readWaitingView(sdk, logical, id, guard, run.conflicts))) return null;
  const { columns } = await familiesOf(sdk).session.getArtifact('view', id);
  await sdk.updateElement('view', id, '/columns', cols);
  try {
    await guard.check();
  } catch (stop) {
    // Nothing was sent, so this run's edit is no unsaved one: left in the copy, it would be one more the next run is held to.
    await sdk.updateElement('view', id, '/columns', columns);
    throw stop;
  }
  // Sent by an earlier build and there already: it may still have to be published.
  let record = run.conflicts.isUnpublished(id) ? { updated: [id], results: [], pendingPublish: [{ artifacts: [{ type: 'view', id }] }] } : null;
  if ((await familiesOf(sdk).session.diffArtifact('view', id)).changes.length) {
    let unsettled = [];
    const inDoubt = (answer) => { if (neverResend(answer) || (answer && answer.saved !== true && mayHaveWritten(answer))) unsettled = [id]; holdViews(run.barrier, logical, unsettled, run.holds, run.conflicts); };
    try {
      const pushed = await sdk.pushArtifact('view', id).catch((error) => { inDoubt({ error }); throw error; });
      if (guard.isRefused(pushed && pushed.error)) throw await guard.refused(pushed.error);
      inDoubt(pushed);
      run.requireSuccessfulPush(pushed, `default view ${id} of ${logical}`);
      record = { updated: [id], results: [pushed], pendingPublish: [{ artifacts: [{ type: 'view', id }] }] };
    } catch (error) { throw namingUnsettled(error, unsettled); }
    if (unsettled.length) return record;
  }
  guard.settled();
  return record;
}

/**
 * A table whose default views this build leaves alone: an edit an earlier build could not save is not made any more, and no record of it has to wait. Says what it was.
 */
async function leaveDefaultViews(sdk, logical, conflicts) {
  for (const id of conflicts.waitingViews(logical)) {
    const guard = conflicts.defaultView(id, logical);
    if (!(await readWaitingView(sdk, logical, id, guard, conflicts))) continue;
    await guard.check();
    guard.settled();
  }
}

async function enrichOnce(sdk, logical, cols, run) {
  const { barrier, defer, typed, recordOwed, marked, managed, publishOne, requireSuccessfulPush, conflicts } = run;
  if (heldUnsettled(barrier, logical)) return [];
  const label = `default views of ${logical}`;
  // One the spec has is that one's own step to settle, and one it had once and that still waits is left alone.
  const waiting = conflicts ? conflicts.waitingViews(logical).filter((id) => !run.authorViewIds.includes(id)) : [];
  const authorViewIds = [...run.authorViewIds, ...waiting, ...(conflicts ? conflicts.heldViews(logical) : [])];
  const again = [];
  for (const id of waiting) {
    let record;
    try { record = await saveWaitingView(sdk, logical, id, cols, run); } catch (err) { throw marked(err); }
    if (!record) continue;
    again.push(...record.updated);
    if (defer) recordOwed(logical, record);
    else if (!managed && barrier.allow(logical, label)) await publishOne('view', id, label);
  }
  // A view in doubt holds its table for the whole invocation: nothing more is sent for it.
  if (waiting.length && heldUnsettled(barrier, logical)) return again;
  if (!defer && !typed) {
    // A table the barrier holds (a routed one among them) is saved without the SDK's publish; the managed publisher publishes a routed one.
    const enrichOpts = barrier.allow(logical, label) ? { excludeViewIds: authorViewIds } : { excludeViewIds: authorViewIds, publish: false };
    let updated;
    try {
      ({ updated } = await sdk.enrichDefaultViews(logical, cols, enrichOpts));
    } catch (err) {
      throw marked(err);
    }
    if (managed) await managed();
    return [...again, ...(updated || [])];
  }
  const owe = (record) => {
    holdUnsettled(barrier, logical, record, run.holds, conflicts);
    if (defer) recordOwed(logical, record);
  };
  let record;
  try {
    record = await sdk.enrichDefaultViews(logical, cols, { excludeViewIds: authorViewIds, publish: false });
    owe(record);
    // A view whose push was REFUSED - the SDK answers a concurrent edit's 412 by value, not with a throw - saved nothing, so it
    // fails the step as any other refused push does, rather than leave the table looking enriched. That is also what lets the CLI
    // treat a completed publish phase as paying an earlier attempt's debt (`owedPaid`): every attempt that gets past this step has
    // saved each table's default views again, so it owes, and publishes, the same tables.
    for (const pushed of record.results || []) {
      const guard = conflicts && pushed ? conflicts.defaultView(pushed.id, logical, cols) : null;
      if (guard && guard.isRefused(pushed.error)) throw await guard.refused(pushed.error);
      requireSuccessfulPush(pushed, `default view ${pushed && pushed.id} of ${logical}`);
    }
  } catch (err) {
    const partial = partialEnrichment(err);
    owe(partial);
    throw marked(namingUnsettled(err, unsettledEnrichmentOf(partial)));
  }
  if (!defer) {
    // The publish the eager form would have made: a routed table by the managed publisher, any other one artifact per envelope
    // (the SDK publishes a view's whole table envelope), and none for a table the barrier holds.
    if (managed) await managed();
    else if (barrier.allow(logical, label)) {
      for (const pending of record.pendingPublish || []) {
        const first = (pending.artifacts || [])[0];
        if (first && first.id) await publishOne(first.type || 'view', first.id, label);
      }
    }
  }
  return again.length ? [...again, ...(record.updated || [])] : record.updated;
}

module.exports = { enrichTableDefaultViews, leaveDefaultViews, holdDefaultViews };
