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
const { causeChain, serviceCodeOf, RETRY } = require('../../transport/retry-policy.js');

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

// Dataverse's answer to a save on a version the row no longer has (HTTP 412), which the SDK hands back by value. It leaves somebody else's change saved on the view: the table is
// published no more in this run, as by a halt's clean-up.
function holdRefused(barrier, logical, pushed, id) {
  if (pushed && pushed.saved !== true && pushed.error && pushed.error.code === 'VERSION_CONFLICT') barrier.block(logical, `default view ${id} of ${logical}, which was changed while this build was writing it`);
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
 * refused save then stays, and the next build stops at it), plan() (a table that was there before this run: what may be added to its views,
 * default-view-additions.js; absent for one this run made, whose views get the whole set) }. Answers the ids of the views it updated.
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
async function readWaitingView(sdk, logical, id, guard, conflicts, waits = true) {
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
  // The fetch keeps a copy that was edited while the server has not moved. Where nothing waits, that edit is sent along, as ever.
  if (waits) await conflicts.takeViewCopy(id, logical);
  return true;
}

// A host without the port (run-save-conflicts.js) writes no edit down: a copy with one stops the read, or is sent along.
const NO_CONFLICTS = Object.freeze({ isJudged: () => false, defaultView: () => Object.freeze({ isRefused: () => false, check: async ({ goesLive } = {}) => { if (goesLive) throw require('./default-view-additions.js').unpublishedHalt('the default view', goesLive); }, settled: () => {}, gone: () => {} }), takeView: async () => false, takeViewCopy: async () => false, isUnpublished: () => false });
const LEFT = 'a build only adds to this view what is new in the spec. What the view does not have of that edit was dropped';

// What this needs is loaded here and below: the module itself comes along with every build and teardown.
function unreadHalt(logical, id, why) {
  const { BuildHalt } = require('../../transport/halt.js');
  return new BuildHalt(`Run the same command again: the default view ${id} of ${logical} could not be read (${why}), so it is not known whether somebody's unpublished change of it would go live with this build. The view was not changed.`, { phase: 'views', code: 'default-view-held', recoverable: true, retry: RETRY.NEVER });
}
const tableOf = (copy) => String((copy || {}).entityLogicalName).toLowerCase();
const isSet = (columns, cols) => (columns || []).length === cols.length && cols.every((c, at) => String(columns[at].name).toLowerCase() === c.name && Number(columns[at].width) === Number(c.width));

// Two edits of a copy are nobody's, and the server's copy is taken over them before the fetch, which refuses an edited one once the view has changed:
//   - nothing but the table's name: the service answered before it knew the table. Such a copy is never edited or sent, and with another edit in it the build stops, as the SDK's own
//     enrichment does (build/writer/view-defs.js defaultViewStop);
//   - just the columns of the spec at their own widths: what 2.32.0 and older wrote into every copy, whatever was in the view. Sent now, it would set back what people have changed.
async function dropBuildsOwnEdit(sdk, logical, id, cols, warn) {
  const copy = await familiesOf(sdk).session.getArtifact('view', id) || {};
  const { changes } = await familiesOf(sdk).session.diffArtifact('view', id);
  const named = tableOf(copy) === logical;
  if (!named && changes.some((change) => change.pointer !== '/entityLogicalName')) throw Object.assign(new Error(`the local copy of the default view ${id} of '${logical}' names '${copy.entityLogicalName}' and holds a change`), { code: 'DEFAULT_VIEW_COPY_UNSENT_EDITS' });
  if (named && !(changes.every((change) => String(change.pointer).startsWith('/columns')) && isSet(copy.columns, cols))) return;
  await familiesOf(sdk).session.fetchArtifact('view', id, { overwrite: true });
  // A build that stopped before its save: what the view has is all in that set, and the rest is added again.
  const there = ((await familiesOf(sdk).session.getArtifact('view', id)) || {}).columns || [];
  const isMore = there.every((column, at) => at < cols.length && String(column.name).toLowerCase() === cols[at].name && Number(column.width) === Number(cols[at].width));
  if (named && warn && !isMore) warn(`The default view "${copy.name}" of ${logical}: an earlier build had left the columns of the App Spec at their own widths in the local copy, and could not save them. They were dropped: a build only adds to this view what is new in the spec.`);
}
// The columns of the copy just read. One that still names another table, or none, is read once more, then stops.
async function columnsOf(sdk, logical, id) {
  let copy = await familiesOf(sdk).session.getArtifact('view', id) || {};
  if (tableOf(copy) !== logical) {
    await familiesOf(sdk).session.fetchArtifact('view', id, { overwrite: true });
    copy = await familiesOf(sdk).session.getArtifact('view', id) || {};
    if (tableOf(copy) !== logical) throw Object.assign(new Error(`the server answered the default view ${id} of '${logical}' with returnedtypecode '${copy.entityLogicalName}'`), { code: 'DEFAULT_VIEW_TABLE_UNRESOLVED' });
  }
  return copy.columns || [];
}

// The save of ONE default view: one a conflict is waiting for, and every one of a table that was there before this run. The SDK's own enrichment reads, edits and saves in one call, so nothing
// could look at what it is about to save; this makes its edit - `listOf(id, columns)`, over the columns just read - and asks first (engine/features/app/save-conflict.js).
// Answers the record of it, as the SDK's enrichment answers one, or null when the view is gone or holds the columns already (`unpublished`: saved by a build that stopped before its publish). A save whose outcome is not
// known, or that the workspace did not record, holds the table exactly as the enrichment's own does, and leaves the conflict waiting.
async function saveView(sdk, logical, id, { listOf, unpublished, adds, waits, edited, cols, goesLive }, run) {
  const conflicts = run.conflicts || NO_CONFLICTS;
  if (edited) await dropBuildsOwnEdit(sdk, logical, id, cols, run.warn);
  const guard = conflicts.defaultView(id, logical, undefined, adds);
  if (!(await readWaitingView(sdk, logical, id, guard, conflicts, waits))) return null;
  const columns = waits ? (await familiesOf(sdk).session.getArtifact('view', id)).columns || [] : await columnsOf(sdk, logical, id);
  const list = listOf(id, columns);
  if (list !== columns) await sdk.updateElement('view', id, '/columns', list);
  try {
    await guard.check({ goesLive });
  } catch (stop) {
    // Nothing was sent, so this run's edit is no unsaved one: left in the copy, it would be one more the next run is held to.
    if (list !== columns) await sdk.updateElement('view', id, '/columns', columns);
    throw stop;
  }
  // Sent by an earlier build and there already: it may still have to be published.
  let record = unpublished || conflicts.isUnpublished(id) ? { updated: [id], results: [], pendingPublish: [{ artifacts: [{ type: 'view', id }] }] } : null;
  if ((await familiesOf(sdk).session.diffArtifact('view', id)).changes.length) {
    let unsettled = [];
    const inDoubt = (answer) => { if (neverResend(answer) || (answer && answer.saved !== true && mayHaveWritten(answer))) unsettled = [id]; holdViews(run.barrier, logical, unsettled, run.holds, run.conflicts); };
    try {
      const pushed = await sdk.pushArtifact('view', id).catch((error) => { inDoubt({ error }); throw error; });
      holdRefused(run.barrier, logical, pushed, id);
      if (guard.isRefused(pushed && pushed.error)) throw await guard.refused(pushed.error);
      inDoubt(pushed);
      run.requireSuccessfulPush(pushed, `default view ${id} of ${logical}`);
      record = { updated: [id], results: [pushed], pendingPublish: [{ artifacts: [{ type: 'view', id }] }] };
    } catch (error) { throw namingUnsettled(error, unsettled); }
    if (unsettled.length) return record;
  }
  guard.settled(adds ? LEFT : undefined);
  if (run.holds && run.holds.given) run.holds.given(logical, id, cols.map((c) => c.name));
  return record;
}

/** The columns in those of the copies of the views `ids` that hold an edit: what a build meant to give them that stopped there. */
async function columnsOfStoppedSaves(sdk, ids) {
  const edited = (await familiesOf(sdk).session.listArtifacts('view')).filter((copy) => copy.isDirty && ids.includes(String(copy.id).toLowerCase()));
  const copies = [];
  for (const { id } of edited) copies.push(await familiesOf(sdk).session.getArtifact('view', id) || {});
  return copies.flatMap((copy) => (copy.columns || []).map((column) => String(column.name).toLowerCase()));
}

//   GET /RetrieveLocLabels(EntityMoniker=@e,AttributeName=@a,IncludeUnpublished=false)?@e={'@odata.id':'savedqueries(<id>)'}&@a='description'
//     { "Label": { "LocalizedLabels": [{ "Label": "Open items", "LanguageCode": 1033 }] } }      an empty list where none is live
// https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveloclabels
async function liveDescription(sdk, logical, id, saved) {
  const { requestClientOf } = require('../../transport/dataverse-requests.js');
  const { odataGuid } = require('../../contract/odata-guid.js');
  const answer = await requestClientOf(sdk).get(`/RetrieveLocLabels(EntityMoniker=@e,AttributeName=@a,IncludeUnpublished=false)?@e={'@odata.id':'savedqueries(${odataGuid(id)})'}&@a='description'`).catch((error) => ({ why: (error && (error.code || error.message)) || 'no answer' }));
  const labels = answer.status === 200 && answer.body && answer.body.Label && answer.body.Label.LocalizedLabels;
  if (!Array.isArray(labels)) throw unreadHalt(logical, id, `its description: ${answer.why || `HTTP ${answer.status}`}`);
  return labels.some((one) => one && one.Label === saved) ? saved : (labels[0] || {}).Label || null;
}

// What somebody saved on a view and did not publish goes live with the table, whatever a build does to the view itself: `{ name, lines }`, or null where there is nothing of anybody's.
// Not asked for a row that was judged already, by the approval that let a held view go (default-view-release.js).
async function unpublishedChange(sdk, logical, id, cols, conflicts) {
  const { savedRow } = require('../../transport/saved-row.js');
  const columns = ['name', 'description', 'fetchxml', 'layoutxml'];
  const saved = await savedRow(sdk, 'savedqueries', id, columns);
  if (saved.gone || (!saved.why && conflicts.isJudged(id, saved.version))) return null;
  const live = saved.why ? saved : await savedRow(sdk, 'savedqueries', id, columns, { published: true });
  if (live.gone) return null; // never published: it is nobody's view yet
  if (live.why) throw unreadHalt(logical, id, live.why);
  const published = { ...live.row };
  // Live-verified: where the published view has no description, that plain read answers the saved one. So a description that seems to be live is asked for by what is live.
  if (saved.row.description && saved.row.description === live.row.description) published.description = await liveDescription(sdk, logical, id, saved.row.description);
  const lines = require('./default-view-additions.js').changesNotPublished(saved.row, published, cols);
  return lines.length ? { name: saved.row.name, lines } : null;
}

/**
 * A table whose default views this build leaves alone: an edit an earlier build could not save is not made any more, and no record of it has to wait. Says what it was.
 * The table is published all the same, by another step: what somebody saved on the view meanwhile is asked about here, too.
 */
async function leaveDefaultViews(sdk, logical, cols, conflicts) {
  for (const id of conflicts.waitingViews(logical)) {
    const guard = conflicts.defaultView(id, logical);
    if (!(await readWaitingView(sdk, logical, id, guard, conflicts))) continue;
    await guard.check({ goesLive: await unpublishedChange(sdk, logical, id, cols, conflicts) });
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
  let plan = null;
  try { plan = run.plan ? await run.plan() : null; } catch (err) { throw marked(err); }
  const theirs = new Set(authorViewIds.map((id) => String(id).toLowerCase()));
  const planned = plan ? [...plan.whole, ...plan.add.map((view) => view.id), ...plan.pending].filter((id) => !theirs.has(id)) : [];
  // The whole set on a table this run made and on a view nobody has touched. Of any other, what is there comes back as it was read, and the new columns after it.
  const listOf = (id, columns) => {
    if (!plan || plan.whole.includes(id)) return cols;
    const fresh = ((plan.add.find((view) => view.id === id) || {}).columns || []).filter((c) => !columns.some((have) => String(have.name).toLowerCase() === c.name));
    return fresh.length ? [...columns, ...fresh.map((c, at) => ({ name: c.name, width: c.width, order: columns.length + at }))] : columns;
  };
  // The copies with an edit: only those are looked at.
  const edited = planned.length ? new Set((await familiesOf(sdk).session.listArtifacts('view')).filter((copy) => copy.isDirty).map((copy) => String(copy.id).toLowerCase())) : new Set();
  const again = [];
  const saves = [...waiting.map((one) => String(one).toLowerCase()), ...planned];
  // Asked before the first save: what follows publishes the table, and with it the saved change of a view that needs nothing itself.
  const goesLive = new Map();
  // A stop that waits for an answer is no reason to publish what this build owes on the table: that would be the answer.
  const stopped = (err) => {
    if (err && ['save-conflict', 'default-view-held'].includes(err.code)) barrier.block(logical, `a view of ${logical} ${require('../../support/publication-withheld-text.js').WAITS}`);
    return marked(err);
  };
  if (plan && saves.length) {
    try {
      for (const id of plan.unpublished.filter((one) => saves.includes(one) || plan.pair.includes(one))) goesLive.set(id, await unpublishedChange(sdk, logical, id, cols, conflicts || NO_CONFLICTS));
      for (const [id, change] of goesLive) if (change && !saves.includes(id)) await (conflicts || NO_CONFLICTS).defaultView(id, logical, undefined, true).check({ goesLive: change });
    } catch (err) { throw stopped(err); }
  }
  for (const id of saves) {
    let record;
    try { record = await saveView(sdk, logical, id, { listOf, unpublished: !!plan && plan.pending.includes(id), adds: !!plan && !plan.whole.includes(id), waits: !planned.includes(id), edited: planned.includes(id) && edited.has(id), cols, goesLive: goesLive.get(id) || null }, run); } catch (err) { throw stopped(err); }
    if (!record) continue;
    again.push(...record.updated);
    if (defer) recordOwed(logical, record);
  }
  // A view in doubt holds its table for the whole invocation: nothing more is sent for it.
  if (again.length && heldUnsettled(barrier, logical)) return again;
  // Only now: a publish after the first save would put live what the question about the second one is for. And once: the SDK publishes a view's whole table, and reads the view again after it.
  if (!defer && !managed && again.length && barrier.allow(logical, label)) await publishOne('view', again[0], label);
  if (plan) {
    if (run.holds && run.holds.paid) run.holds.paid(logical, cols.map((c) => c.name));
    if (!defer && managed && again.length) await managed();
    return again;
  }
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
      holdRefused(barrier, logical, pushed, pushed && pushed.id);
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

module.exports = { enrichTableDefaultViews, leaveDefaultViews, columnsOfStoppedSaves, holdDefaultViews };
