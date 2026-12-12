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
const { unsettledEnrichmentOf } = require('../../support/push-facts.js');
const { partialEnrichment } = require('./default-view-enrichment.js');

// The hold is the barrier's own block under this label, so it lives exactly as long as the invocation's barrier
// (host/publication-barrier.js) and is read back from it (withheld()): an engine module keeps no table of its own between callers.
const holdLabel = (logical) => `the default-view enrichment of ${logical} (`;

function holdDefaultViews(barrier, logical, ids) {
  if (ids.length) barrier.block(logical, `${holdLabel(logical)}view ${ids.join(', ')} may hold a write the workspace did not record \u2014 fetch it with overwrite and review it, then remove its entry from the workspace's default-view-holds.json)`);
}

// The hold is also kept beyond the invocation, through the `holds` port (host/default-view-holds.js: the workspace's record, which the next
// build loads into its barrier and the next teardown stops on); blocked first, so a record that cannot be written still holds this invocation.
function holdUnsettled(barrier, logical, record, holds) {
  const ids = unsettledEnrichmentOf(record);
  if (!ids.length) return;
  holdDefaultViews(barrier, logical, ids);
  if (holds) holds.record(logical, ids);
}

const heldUnsettled = (barrier, logical) => barrier.withheld().some((w) => (w.blockedBy || []).some((l) => l.startsWith(holdLabel(logical))));

// A failed enrichment whose receipt leaves views in doubt stops naming them: the SDK's own stop (e.g. WORKSPACE_MANIFEST_NOT_RECORDED,
// "enrichDefaultViews changed workspace files, but their manifest update could not be confirmed") names no view, and a maker cannot
// tell which ones to review. The SDK's error is never changed (it may be frozen, or held elsewhere): it is the cause of a stop with
// the same code, its words and the views', and `transient: false` (host/retry-policy.js reads it), so the write in doubt is never
// sent again. With no view in doubt (always, on a bundle without the facts) the error is answered as it was.
function namingUnsettled(err, ids) {
  if (!ids.length) return err;
  const words = err && typeof err.message === 'string' ? err.message : String(err);
  const stop = new Error(`${words} \u2014 view ${ids.join(', ')} may hold a write the workspace did not record: fetch it with overwrite and review it`);
  return Object.assign(stop, { code: err && err.code, cause: err, transient: false });
}

/**
 * Enrich `logical`'s default views. `run` carries the phase's context: { authorViewIds, barrier, defer, typed (the SDK answers typed
 * outcomes: engine/transport/push-result.js typedOutcomesOf, which a feature module does not require), recordOwed(logical, record),
 * marked(err) (the build's stop for a default view), managed() (null unless the table is routed: its managed publication),
 * publishOne(type, id, label) (the build's table publication of one artifact), requireSuccessfulPush (host/push-outcome.js, the build's
 * stop for a push refused by value - handed in, as an engine module takes nothing from scripts/lib), holds (null, or the workspace's
 * record of held tables: { record(logical, ids) }, typed SDK only) }. Answers the ids of the views it updated.
 */
async function enrichTableDefaultViews(sdk, logical, cols, run) {
  const { authorViewIds, barrier, defer, typed, recordOwed, marked, managed, publishOne, requireSuccessfulPush } = run;
  if (heldUnsettled(barrier, logical)) return [];
  const label = `default views of ${logical}`;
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
    return updated;
  }
  const owe = (record) => {
    holdUnsettled(barrier, logical, record, run.holds);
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
    for (const pushed of record.results || []) requireSuccessfulPush(pushed, `default view ${pushed && pushed.id} of ${logical}`);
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
  return record.updated;
}

module.exports = { enrichTableDefaultViews, holdDefaultViews };
