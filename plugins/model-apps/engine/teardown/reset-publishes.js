'use strict';
// The default-view resets' deferred publish (scripts/host/sdk-teardown.js KIND_HANDLERS.resetDefaultViews and runTeardown), apart from the runner
// so the runner keeps to its size: each reset records the publish it owes on the run's context, and settleDeferredResetPublishes pays
// those debts once, before the first relationship delete. The runner calls the settle only through its run guard
// (engine/teardown/run-guard.js): after the teardown stopped at a survivor, nothing is published and warnStoppedResetPublishes says what
// stays saved.
const { unsettledEnrichmentOf } = require('../support/push-facts.js');

// A readable error message from an SDK error or exception (engine/support/err-msg.js: a URL it quotes is quoted without its query).
const { errMsg } = require('../support/err-msg.js');

function canBatchResetDefaultViewPublishes(sdk) {
  return typeof (sdk && sdk.publishArtifacts) === 'function'
    && typeof (sdk && sdk.publishArtifact) === 'function'
    && typeof (sdk && sdk.enrichDefaultViews) === 'function';
}

// A reset whose record (or the receipt on its error) names a view it cannot vouch for - the newer SDK's "reconciliation required", or a
// write that may stand unconfirmed (engine/support/push-facts.js unsettledEnrichmentOf) - owes no publish: the table's entry is replaced by a hold, which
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
    if (!first || !first.id) continue;
    // One artifact stands for the table in the publish; every view the reset saved there is kept, since a publish whose answer was lost
    // is settled only when each of them reads published as saved (settleDeferredResetPublishes).
    const views = (pending.artifacts || []).filter((a) => a && a.id && (a.type || 'view') === 'view').map((a) => a.id);
    const target = ctx.owedByTable.get(logical);
    if (target) { if (target.views) target.views = [...new Set([...target.views, ...views])]; continue; }
    ctx.owedByTable.set(logical, { table: logical, type: first.type || 'view', id: first.id, views });
  }
}

// The definition each reset saved, as its own write carried it: the reset is made with this tap (engine/teardown/apply.js), and while it runs
// the session hands it every write its own client is handed (engine/transport/sdk-session.js watching). A view write of the bundled SDK, e.g.
//   PATCH https://<org>/api/data/v9.0/savedqueries(<id>)?$select=savedqueryid
//   { "name": "Active Projects", "description": "", "fetchxml": "<fetch ...>", "layoutxml": "<grid ...>", "returnedtypecode": "contoso_project" }
// keeps its definition by view id (in any case). A view written twice with different definitions, or by a body that is not one, keeps none
// (`null`): what it should read is unknown, and a lost publish of it stays owed (proveResetPublished). A session that does not hear the
// reset (an SDK of another kind, or a view of the public `withTransport`) leaves none either.
const WRITE_TAP = Symbol.for('power-platform-skills.model-apps.write-recorder');
const VIEW_WRITE = /\/savedqueries\(([0-9a-fA-F-]{36})\)(?:\?[^/]*)?$/;
const definitionOf = (body) => {
  let parsed = body;
  if (typeof parsed === 'string') { try { parsed = JSON.parse(parsed); } catch { return null; } }
  if (parsed === null || typeof parsed !== 'object' || !['name', 'fetchxml', 'layoutxml'].every((f) => typeof parsed[f] === 'string')) return null;
  if (parsed.description != null && typeof parsed.description !== 'string') return null;
  return { name: parsed.name, fetchxml: parsed.fetchxml, layoutxml: parsed.layoutxml, ...('description' in parsed ? { description: parsed.description || null } : {}) };
};
function resetTap(ctx) {
  if (!ctx) return undefined;
  const saved = ctx.resetSaved || (ctx.resetSaved = new Map());
  const hear = (_exact, verb, args) => {
    const m = ['patch', 'patchRaw', 'put'].includes(verb) && Array.isArray(args) ? VIEW_WRITE.exec(String(args[0])) : null;
    if (!m) return;
    const id = m[1].toLowerCase();
    const definition = definitionOf(args[1]);
    saved.set(id, saved.has(id) && JSON.stringify(saved.get(id)) !== JSON.stringify(definition) ? null : definition);
  };
  return Object.freeze({ [WRITE_TAP]: () => hear });
}
// Whether a layer row reads as the reset saved the view: each field its write carried, a description of "" read as none.
const readsAsSaved = (row, definition) => Object.entries(definition).every(([field, value]) => (field === 'description' ? (row.description || null) === value : row[field] === value));

function warnDeferredResetPublishFailure(ctx, table, err) {
  if (!ctx) return;
  const message = `default-view reset for ${table} is saved but may still be unpublished: ${errMsg(err)} \u2014 `
    + 'the next relationship delete may still report the lookup as still referenced until that table publishes';
  ctx.warnings.push(message);
  if (typeof ctx.warn === 'function') ctx.warn(message);
}

// A reset whose table publish the managed fence withholds (host/managed-standalone-fence.js): a build of this app left a managed change on that table
// unproved, or a publication of it that may have been sent and is not confirmed, and a publish now would put that saved state live. The reset stays
// saved; the relationship delete that follows may then report the lookup as still referenced, which is the failure a re-run can finish.
function warnWithheldResetPublish(ctx, table, why) {
  const message = `default-view reset for ${table} is saved and was not published: ${why} \u2014 `
    + 'the next relationship delete may still report the lookup as still referenced; build the app again to settle the managed change, then rerun the teardown';
  ctx.warnings.push(message);
  if (typeof ctx.warn === 'function') ctx.warn(message);
}

function warnUnsettledReset(ctx, target) {
  const message = `default-view reset for ${target.table} was not published: view ${target.unsettled.join(', ')} may hold a write the workspace did not record \u2014 `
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

// Whether an answer proves its publish (managed/publish-answer.js, loaded only for one that is not an ordinary success). One that is neither a
// proof nor a refusal - `{ shipped: false, publish: { kind: 'unknown' } }`, a kind that says no request was made, no answer - shows nothing
// published, so its table is read before anything that depends on it is deleted.
const publishProved = (outcome) => ['submitted', 'verified'].includes(((outcome || {}).publish || {}).kind) || require('../managed/publish-answer.js').publishAnswerProvesPublication(outcome);
const publishUnproved = (outcome) => publishFailure(outcome) === null && !publishProved(outcome);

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
    // Each publish is made with a write recorder's tap (transport/retry-policy.js witnessPublish), and one that was sent and failed by an
    // answer that does not prove nothing was applied (transport/governed-answer.js leftOpen: the customization lock's, or one that proves
    // nothing) is never sent again - not on its own after the envelope, not by another target's
    // retry: its views are read instead (proveResetPublished), and the run stops at that table when they do not read published as saved.
    // A publish refused before anything was sent, or by an answer that proves nothing was applied, takes the path it always took.
    const { witnessPublish } = require('../transport/retry-policy.js');
    const leftOpen = (failure, owner) => require('../transport/governed-answer.js').leftOpen(failure, owner);
    const { publishUnstarted } = require('../transport/write-outcome.js');
    const sentAndOpen = (witnessed, failure) => leftOpen(failure, witnessed.recorder.tap) && !publishUnstarted(witnessed);
    const open = [];
    const publishOne = async (target) => {
      const witnessed = await witnessPublish((tap) => sdk.publishArtifact(target.type, target.id, undefined, tap));
      const failed = witnessed.thrown ? witnessed.error : publishFailure(witnessed.value);
      if (!witnessed.thrown && publishUnproved(witnessed.value)) open.push([target, ((witnessed.value || {}).publish || {}).error]);
      else if (failed && sentAndOpen(witnessed, failed)) open.push([target, failed]);
      else if (failed) warnDeferredResetPublishFailure(ctx, target.table, failed);
    };
    if (owed.length === 1 || typeof (sdk && sdk.publishArtifacts) !== 'function') {
      for (const target of owed) await publishOne(target);
      return await proveResetPublished(sdk, ctx, open);
    }
    const witnessed = await witnessPublish((tap) => sdk.publishArtifacts(owed.map((target) => ({ type: target.type, id: target.id })), undefined, tap));
    const outcomes = witnessed.thrown ? null : witnessed.value;
    // The answer is read only whole: one entry per target, in the targets' order, each that names a target naming its own (an id in any
    // case). A short answer, or one whose entries stand elsewhere, proves nothing of any target, so none is taken as published by its place.
    const own = (outcome, target) => outcome !== null && typeof outcome === 'object'
      && (outcome.type === undefined || outcome.type === target.type)
      && (outcome.id === undefined || String(outcome.id).toLowerCase() === String(target.id).toLowerCase());
    const whole = Array.isArray(outcomes) && outcomes.length === owed.length && owed.every((target, i) => own(outcomes[i], target));
    const retry = [];
    if (whole && !outcomes.some(publishUnproved) && (!outcomes.some((outcome) => { const failed = publishFailure(outcome); return failed && leftOpen(failed, witnessed.recorder.tap); }) || publishUnstarted(witnessed))) {
      outcomes.forEach((outcome, i) => {
        if (outcome && outcome.publish && outcome.publish.kind === 'failed') retry.push(owed[i]);
      });
    } else if (whole || (witnessed.thrown ? sentAndOpen(witnessed, witnessed.error) : !publishUnstarted(witnessed))) {
      // Sent and left open: a target its own answer shows published stays so, and every other one is read, never sent again.
      owed.forEach((target, i) => {
        const outcome = whole ? outcomes[i] : undefined;
        if (!outcome || !publishProved(outcome)) open.push([target, outcome ? (outcome.publish || {}).error : witnessed.error]);
      });
    } else {
      retry.push(...owed);
    }
    for (const target of retry) await publishOne(target);
    await proveResetPublished(sdk, ctx, open);
  } finally {
    ctx.flushing = false;
  }
}

// The reset publishes that were sent and left open by their answer (`open`: `[target, error]` each), settled by what the service holds:
// each view the reset saved on the table is read on both layers (managed/savedquery-published.js readSavedQueryLayerRows: its definition
// and description, not its id), and the table is settled only when every one reads published exactly as saved AND both layers read the
// definition the reset's own write carried (resetTap) - two layers that match each other may both hold an older definition. A view whose
// written definition is not known, that reads otherwise, has no published layer, or cannot be read - and a target that names no view -
// leaves the table's publish owed: it is said, and the run stops at that table (`ctx.stop`, the run guard's), before any relationship
// delete. Nothing is published again.
async function proveResetPublished(sdk, ctx, open) {
  if (!open.length) return;
  const { readSavedQueryLayerRows } = require('../managed/savedquery-published.js');
  const { requestClientOf } = require('../transport/dataverse-requests.js');
  const { failureWords } = require('../transport/retry-policy.js');
  let stopped = false; // nothing is read after the run stopped (engine/teardown/run-guard.js): a later open table is said, unread
  for (const [target, error] of open) {
    // The customization lock's refusal is not read back: the publish it refused may still run once the lock ends, so no read now settles it.
    const locked = error !== undefined && require('../transport/governed-answer.js').lockHeld(error);
    let why = stopped ? 'the teardown stopped before it was read' : locked ? 'no read now settles it' : null;
    if (!why && (!target.views || !target.views.length)) why = 'no view of it is known to read back';
    for (const id of why ? [] : target.views) {
      const definition = ctx.resetSaved && ctx.resetSaved.get(String(id).toLowerCase());
      if (!definition) { why = `view ${id} has no definition the reset is known to have written`; break; }
      try {
        const layers = await readSavedQueryLayerRows('view', requestClientOf(sdk), { root: { id } });
        if (layers.savedSha256 !== layers.publishedSha256) why = `view ${id} does not read published as saved`;
        else if (!readsAsSaved(layers.saved, definition) || !readsAsSaved(layers.published, definition)) why = `view ${id} does not read as the reset saved it`;
      } catch (err) {
        why = `view ${id} could not be read (${errMsg(err)})`;
      }
      if (why) break;
    }
    if (!why) continue;
    const message = `default-view reset for ${target.table}: its publish was sent and ${error === undefined ? 'its answer did not account for it' : locked ? 'was refused by the customization lock (HTTP 429)' : failureWords(error)}, and ${why}, so it may still take effect; it was not sent again `
      + `\u2014 the reset is saved; the teardown stopped before any relationship delete. ${locked ? `${require('../transport/governed-answer.js').LOCK_ADVICE} Then rerun the teardown` : 'Check the table\'s views once the cause is cleared, then rerun the teardown'}`;
    ctx.warnings.push(message);
    if (typeof ctx.warn === 'function') ctx.warn(message);
    if (typeof ctx.stop === 'function') ctx.stop([{ step: `default-view reset publish of ${target.table}`, id: (target.views && target.views[0]) || target.id, outcome: 'unresolved', cause: 'publish-unproven' }]);
    stopped = true;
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

module.exports = { canBatchResetDefaultViewPublishes, recordDeferredResetPublish, resetTap, settleDeferredResetPublishes, warnStoppedResetPublishes };
