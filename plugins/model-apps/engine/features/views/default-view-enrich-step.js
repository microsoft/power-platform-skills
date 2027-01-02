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
const { familiesOf } = require('../../support/sdk-families.js');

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

// The views of a table that was there before this run (default-view-additions.js): the whole set to those nobody touched, by the SDK as on a new table, and to the others the new columns
// alone, added to the copy just read, so that what is there - its columns, their order and widths - is sent as it came. `owe` is told of each save as it is made.
// The copy of a default view to edit, by a plain fetch: one with an edit nobody has sent is kept by the SDK while the view is as it was read, and stops the build once it has changed
// (LOCAL_EDITS_WOULD_BE_LOST). Nothing tells whose such an edit is. A copy that names another table, or none, is never edited or sent; what to do with it is as in the SDK's own enrichment:
// where nothing but that name differs it is read anew, and that is looked at before the fetch, which would refuse it once the view has changed. Any other edit in it stops the build
// (build/writer/view-defs.js defaultViewStop). `edited`: the ids of the copies that hold an edit; only those are looked at.
async function copyToEdit(sdk, logical, id, edited) {
  const tableOf = (copy) => String((copy || {}).entityLogicalName).toLowerCase();
  // Whether the copy is to be read anew for its table's name alone.
  const misnamed = async (copy) => {
    if (tableOf(copy) === logical) return false;
    const { changes } = await familiesOf(sdk).session.diffArtifact('view', id);
    if (changes.every((change) => change.pointer === '/entityLogicalName')) return true;
    throw Object.assign(new Error(`the local copy of the default view ${id} of '${logical}' names '${copy.entityLogicalName}' and holds a change`), { code: 'DEFAULT_VIEW_COPY_UNSENT_EDITS' });
  };
  let anew = edited.has(id) && await misnamed(await familiesOf(sdk).session.getArtifact('view', id));
  for (;;) {
    await familiesOf(sdk).session.fetchArtifact('view', id, ...(anew ? [{ overwrite: true }] : []));
    const copy = await familiesOf(sdk).session.getArtifact('view', id) || {};
    if (!await misnamed(copy)) {
      if (anew) edited.delete(id); // that name was the edit
      return copy.columns || [];
    }
    if (anew) throw Object.assign(new Error(`the server answered the default view ${id} of '${logical}' with returnedtypecode '${copy.entityLogicalName}'`), { code: 'DEFAULT_VIEW_TABLE_UNRESOLVED' });
    anew = true;
  }
}

async function addToDefaultViews(sdk, logical, cols, plan, { authorViewIds, owe, settled }) {
  const updated = [];
  const saved = (id) => { updated.push(id); owe({ pendingPublish: [{ artifacts: [{ type: 'view', id }] }] }); };
  if (plan.whole.length) {
    const others = [...plan.add.map((view) => view.id), ...plan.untouched];
    const record = await sdk.enrichDefaultViews(logical, cols, { excludeViewIds: [...authorViewIds, ...others], publish: false });
    owe(record);
    for (const pushed of record.results || []) settled(pushed, pushed && pushed.id);
    updated.push(...record.updated);
  }
  const edited = plan.add.length || plan.pending.length ? new Set((await familiesOf(sdk).session.listArtifacts('view')).filter((copy) => copy.isDirty).map((copy) => String(copy.id).toLowerCase())) : new Set();
  for (const { id, columns } of plan.add) {
    const shown = await copyToEdit(sdk, logical, id, edited);
    const add = columns.filter((c) => !shown.some((have) => String(have.name).toLowerCase() === c.name));
    if (!add.length && !edited.has(id)) continue;
    if (add.length) await sdk.updateElement('view', id, '/columns', [...shown, ...add.map((c, at) => ({ name: c.name, width: c.width, order: shown.length + at }))]);
    // A save in doubt holds the table, as the SDK's own record of an enrichment does: answered as one, or thrown (a lost answer, or one the workspace could not record). Only a failure that
    // says nothing was written (push-facts.js mayHaveWritten), a refusal, holds nothing. A connection that broke does not say it: the save is sent on a condition, and may still be made.
    const pushed = await sdk.pushArtifact('view', id).catch((error) => { owe({ results: [{ type: 'view', id, saved: false, error }] }); throw error; });
    owe({ results: [pushed] });
    settled(pushed, id); // after a refusal the copy keeps this step's edit, and perhaps one another session made during the save: nothing takes the server's over it
    saved(id);
  }
  for (const id of plan.pending) { // saved by a build that stopped before its publish
    await copyToEdit(sdk, logical, id, edited); // the publish needs a copy in the workspace
    saved(id);
  }
  return { updated, pendingPublish: updated.length ? [{ artifacts: [{ type: 'view', id: updated[0] }] }] : [] };
}

/**
 * Enrich `logical`'s default views. `run` carries the phase's context: { authorViewIds, barrier, defer, typed (the SDK answers typed
 * outcomes: engine/transport/push-result.js typedOutcomesOf, which a feature module does not require), recordOwed(logical, record),
 * marked(err) (the build's stop for a default view), managed() (null unless the table is routed: its managed publication),
 * publishOne(type, id, label) (the build's table publication of one artifact), requireSuccessfulPush (host/push-outcome.js, the build's
 * stop for a push refused by value - handed in, as an engine module takes nothing from scripts/lib), holds (null, or the workspace's
 * record of held tables: { record(logical, ids) }, typed SDK only), plan() (a table that was there before this run: what may be added to its
 * views, default-view-additions.js; absent for one this run made, whose views get the whole set) }. Answers the ids of the views it updated.
 */
async function enrichTableDefaultViews(sdk, logical, cols, run) {
  const { authorViewIds, barrier, defer, typed, recordOwed, marked, managed, publishOne, requireSuccessfulPush } = run;
  if (heldUnsettled(barrier, logical)) return [];
  const label = `default views of ${logical}`;
  const plan = run.plan ? await run.plan() : null;
  // A save the service refused (a concurrent edit's 412) leaves somebody else's change saved on the view: its table is published no more in this run, as by a halt's clean-up.
  const settled = (pushed, id) => {
    try { requireSuccessfulPush(pushed, `default view ${id} of ${logical}`); } catch (error) {
      if (error.code === 'version-conflict') barrier.block(logical, `default view ${id} of ${logical}, which was changed while this build was writing it`);
      throw error;
    }
  };
  if (!defer && !typed && !plan) {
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
  const inDoubt = [];
  const owe = (record) => {
    inDoubt.push(...unsettledEnrichmentOf(record));
    holdUnsettled(barrier, logical, record, run.holds);
    if (defer) recordOwed(logical, record);
  };
  let record;
  try {
    record = plan ? await addToDefaultViews(sdk, logical, cols, plan, { authorViewIds, owe, settled }) : await sdk.enrichDefaultViews(logical, cols, { excludeViewIds: authorViewIds, publish: false });
    if (!plan) owe(record);
    // A view whose push was REFUSED - the SDK answers a concurrent edit's 412 by value, not with a throw - saved nothing, so it
    // fails the step as any other refused push does, rather than leave the table looking enriched. That is also what lets the CLI
    // treat a completed publish phase as paying an earlier attempt's debt (`owedPaid`): an attempt that gets past this step has
    // saved each table's default views again, or found them saved and not published (`plan.pending`), so it owes, and publishes, the same tables.
    for (const pushed of record.results || []) settled(pushed, pushed && pushed.id);
  } catch (err) {
    const partial = partialEnrichment(err);
    owe(partial);
    throw marked(namingUnsettled(err, plan ? [...new Set(inDoubt)] : unsettledEnrichmentOf(partial)));
  }
  if (!defer) {
    // The publish the eager form would have made: a routed table by the managed publisher, any other one artifact per envelope
    // (the SDK publishes a view's whole table envelope), and none for a table the barrier holds.
    if (plan && !record.updated.length) return [];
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
