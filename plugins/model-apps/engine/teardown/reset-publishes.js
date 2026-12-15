'use strict';
// The default-view resets' deferred publish (scripts/host/sdk-teardown.js KIND_HANDLERS.resetDefaultViews and runTeardown), apart from the runner
// so the runner keeps to its size: each reset records the publish it owes on the run's context, and settleDeferredResetPublishes pays
// those debts once, before the first relationship delete. The runner calls the settle only through its run guard
// (engine/teardown/run-guard.js): after the teardown stopped at a survivor, nothing is published and warnStoppedResetPublishes says what
// stays saved.
const { unsettledEnrichmentOf } = require('../support/push-facts.js');

// Extract a readable error message from an SDK error or exception.
function errMsg(err) {
  if (err && err.message) return err.message;
  if (typeof err === 'string') return err;
  return String(err);
}

function canBatchResetDefaultViewPublishes(sdk) {
  return typeof (sdk && sdk.publishArtifacts) === 'function'
    && typeof (sdk && sdk.publishArtifact) === 'function'
    && typeof (sdk && sdk.enrichDefaultViews) === 'function';
}

// A reset whose record (or the receipt on its error) names a view it cannot vouch for — the newer SDK's "reconciliation required", or a
// write that may stand unconfirmed (engine/support/push-facts.js unsettledEnrichmentOf) — owes no publish: the table's entry is replaced by a hold, which
// the settle reports instead of publishing, because a publish would put a state nobody has reviewed live. It also stops the run (`ctx.stop`, the
// run guard's, engine/teardown/run-guard.js) at that table, before any relationship delete: the stop rule ends a teardown at the first owned row
// whose state it cannot read, and the table's deletes would remove the view with it unreviewed. A record without those facts (the vendored
// bundle) names none, and the first pending artifact of each table is queued exactly as before.
function recordDeferredResetPublish(ctx, logical, record) {
  if (!ctx || !record) return;
  const unsettled = unsettledEnrichmentOf(record);
  if (unsettled.length) {
    if (typeof ctx.stop === 'function') ctx.stop(unsettled.map((id) => ({ step: `default-view reset of ${logical}`, id, outcome: 'unresolved', cause: 'write-unrecorded' })));
    const held = ctx.owedByTable.get(logical);
    const ids = held && held.unsettled ? [...new Set([...held.unsettled, ...unsettled])] : unsettled;
    ctx.owedByTable.set(logical, { table: logical, unsettled: ids });
    return;
  }
  for (const pending of record.pendingPublish || []) {
    const first = (pending.artifacts || [])[0];
    if (!first || !first.id || ctx.owedByTable.has(logical)) continue;
    ctx.owedByTable.set(logical, { table: logical, type: first.type || 'view', id: first.id });
  }
}

function warnDeferredResetPublishFailure(ctx, table, err) {
  if (!ctx) return;
  const message = `default-view reset for ${table} is saved but may still be unpublished: ${errMsg(err)} — `
    + 'the next relationship delete may still report the lookup as still referenced until that table publishes';
  ctx.warnings.push(message);
  if (typeof ctx.warn === 'function') ctx.warn(message);
}

// A reset whose table publish the managed fence withholds (host/managed-standalone-fence.js): a build of this app left a managed change on that table
// unproved, or a publication of it that may have been sent and is not confirmed, and a publish now would put that saved state live. The reset stays
// saved; the relationship delete that follows may then report the lookup as still referenced, which is the failure a re-run can finish.
function warnWithheldResetPublish(ctx, table, why) {
  const message = `default-view reset for ${table} is saved and was not published: ${why} — `
    + 'the next relationship delete may still report the lookup as still referenced; build the app again to settle the managed change, then rerun the teardown';
  ctx.warnings.push(message);
  if (typeof ctx.warn === 'function') ctx.warn(message);
}

function warnUnsettledReset(ctx, target) {
  const message = `default-view reset for ${target.table} was not published: view ${target.unsettled.join(', ')} may hold a write the workspace did not record — `
    + 'fetch it with overwrite and review it before its table is published; the next relationship delete may still report the lookup as still referenced';
  ctx.warnings.push(message);
  if (typeof ctx.warn === 'function') ctx.warn(message);
}

const TEARDOWN_RESET_PUBLISH = 'the teardown publish of default-view resets';

function publishFailure(outcome) {
  return outcome && outcome.publish && outcome.publish.kind === 'failed'
    ? (outcome.publish.error || new Error('publish failed'))
    : null;
}

// The reset step exists only so relationship deletes stop seeing those lookups on the built-in
// default views. Saving the reset is not enough: until Dataverse publishes the table, the
// relationship delete can still report the lookup as referenced. So every reset defers its publish
// and this barrier pays that debt ONCE, after the last reset and before the first relationship
// delete. One target still uses publishArtifact (request-for-request unchanged); several use the
// SDK's publishArtifacts envelope and retry each failed target on its own, which the SDK README
// prescribes because a shared failure can still have published some scopes.
async function settleDeferredResetPublishes(sdk, ctx) {
  if (!ctx || ctx.flushing || !ctx.owedByTable.size || typeof (sdk && sdk.publishArtifact) !== 'function') return;
  ctx.flushing = true;
  try {
    const owed = [];
    for (const target of ctx.owedByTable.values()) {
      if (target.unsettled) warnUnsettledReset(ctx, target);
      else if (ctx.managedFenceError) warnWithheldResetPublish(ctx, target.table, `the app's managed binding store could not be read (${errMsg(ctx.managedFenceError)})`);
      else if (ctx.barrier && !ctx.barrier.allow(target.table, TEARDOWN_RESET_PUBLISH)) warnWithheldResetPublish(ctx, target.table, 'a managed change of this table, made by a build, is not yet proved or may have been sent and is not confirmed');
      else owed.push(target);
    }
    ctx.owedByTable.clear();
    if (!owed.length) return;
    const publishOne = async (target) => {
      try {
        const failed = publishFailure(await sdk.publishArtifact(target.type, target.id));
        if (failed) warnDeferredResetPublishFailure(ctx, target.table, failed);
      } catch (err) {
        warnDeferredResetPublishFailure(ctx, target.table, err);
      }
    };
    if (owed.length === 1 || typeof (sdk && sdk.publishArtifacts) !== 'function') {
      for (const target of owed) await publishOne(target);
      return;
    }
    let outcomes = null;
    try {
      outcomes = await sdk.publishArtifacts(owed.map((target) => ({ type: target.type, id: target.id })));
    } catch {
      outcomes = null;
    }
    const retry = [];
    if (Array.isArray(outcomes) && outcomes.length === owed.length) {
      outcomes.forEach((outcome, i) => {
        if (outcome && outcome.publish && outcome.publish.kind === 'failed') retry.push(owed[i]);
      });
    } else {
      retry.push(...owed);
    }
    for (const target of retry) await publishOne(target);
  } finally {
    ctx.flushing = false;
  }
}
// A run the stop rule ended (engine/teardown/delete-outcomes.js) publishes nothing more: the resets it saved and still owed a publish for
// stay saved, and are said so.
function warnStoppedResetPublishes(ctx) {
  if (!ctx || !ctx.owedByTable.size) return;
  for (const target of ctx.owedByTable.values()) {
    if (target.unsettled) warnUnsettledReset(ctx, target);
    else warnWithheldResetPublish(ctx, target.table, 'the teardown stopped at a row it keeps, so nothing more was sent');
  }
  ctx.owedByTable.clear();
}

module.exports = { canBatchResetDefaultViewPublishes, recordDeferredResetPublish, settleDeferredResetPublishes, warnStoppedResetPublishes };
