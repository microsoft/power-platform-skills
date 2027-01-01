'use strict';
// How the build reads the RESULT of an artifact push: whether it failed by value (pushFailed), the halt for one that did
// (requireSuccessfulPush), the warnings for one that committed only in part (reportPartialPush), and the workspace reset those halts
// name. Moved unchanged out of entity-provision.js, which re-exports them, so a module that pushes - field security, form page
// embeds - decides "failed" by the same rule without requiring the provisioning engine.
//
// The readers of a lost create (unansweredCreateHalt, lostViewAnswer, viewCreatesIn) parse URLs, which the engine does not do itself:
// they are made by createPushOutcomeReaders over the host's `url` port (engine/ports/url.js). Its Node binding,
// scripts/host/push-outcome.js, makes them over Node's WHATWG URL (scripts/host/node/url.js), the parse `new URL` gave them before.

const { RETRY, retryPolicyFor, refusal, failureWords, publishedCopy } = require('../transport/retry-policy.js');
const { unansweredCreateOf } = require('../transport/unanswered-create.js');
const { BuildHalt } = require('../transport/halt.js');
const pushFacts = require('../support/push-facts.js');
const { rateLimitedCreate } = require('../transport/answer-evidence.js');
const { outcomeUnknown } = require('../transport/write-outcome.js');
const { requirePorts } = require('../support/required-ports.js');
const { diagnosticText } = require('../contract/token-shapes.js');

// How the readers of a lost or unanswered create (here and host/ordinary-view-continuation.js) see an SDK that answers
// typed outcomes. Inert on the vendored bundle: it never throws PUSH_OUTCOME_UNKNOWN, and an adoption carries no push facts there.
//
// 1. The SDK's own error beneath the adapter's. A typed bundle answers a create whose outcome is unknown by value
//      { type: 'view', id: '<id>', outcome: 'unknown', error: <the SDK's error>, ... }
//    and the push-result adapter (engine/transport/push-result.js outcomeUnknown) throws that as its own
//      PUSH_OUTCOME_UNKNOWN "push view <id>: a write was sent and its answer was lost or ambiguous, ..."
//    with the SDK's error as its non-enumerable `cause` and as its facts' `error`. That SDK error is exactly what the vendored bundle
//    throws itself: ARTIFACT_CREATE_OUTCOME_UNKNOWN (its cause the create's status-0 ConnectionError, the loss the HTTP client marked)
//    or the create's own ConnectionError (an HTTP 408/425/429/502/503/504 or a timeout, with the create's `url`). A reader that looked
//    only at the top error found neither, so a stopped view kept no record and a rerun minted a second view.
//
// 2. Whose create an adoption ended. A typed bundle reports an adopted row as `outcome: 'adopted'`, which "proves nothing about who
//    wrote the row" (the SDK's AdoptedPushResult): a declared id can meet another writer's row. The build knows better for an ORDINARY
//    create only - the id this run's SDK just minted, or the one a stopped run kept for this rerun. host/sdk-build.js says so at that
//    push's own call (`requireSuccessfulPush(..., { ownCreate: true })`), never through state that outlives the call: a second build in
//    the same process may declare a row at an id an earlier build pushed. A row at such an id can only be that create's own, landed by
//    an earlier attempt whose answer was lost.
const ADAPTER_CODE = 'PUSH_OUTCOME_UNKNOWN';

const isObject = (value) => value !== null && (typeof value === 'object' || typeof value === 'function');

const ownValue = (value, key) => {
  try {
    const d = Object.getOwnPropertyDescriptor(value, key);
    return d && Object.prototype.hasOwnProperty.call(d, 'value') ? d.value : undefined;
  } catch {
    return undefined;
  }
};
// `code` is the error's code as the caller already read it, so a caller on the vendored bundle reads nothing more than it did.
// Read through own data properties only (engine/support/push-facts.js): a getter is never run. `type` is the artifact the caller's rule is for:
// facts naming another (a dashboard is created in the forms collection too, POST /systemforms?$select=formid) are not that rule's.
// The callers unwrap ONCE and read what they find without unwrapping again, so facts that name each other cannot recurse.
function sdkErrorOf(error, code, type) {
  if (code !== ADAPTER_CODE) return null;
  const facts = pushFacts.pushFactsOf(error);
  if (!facts || !outcomeUnknown(facts)) return null;
  const named = ownValue(facts, 'type');
  if (typeof named === 'string' && named !== type) return null;
  const inner = ownValue(facts, 'error');
  return isObject(inner) && inner !== error ? inner : null;
}

// The words of a failed push of `type` for a maker. A typed SDK reports a push whose answer was lost as `outcome: 'unknown'`, which the
// push-result adapter throws as its own PUSH_OUTCOME_UNKNOWN ("push app <id>: a write was sent and its answer was lost or ambiguous, ...")
// with the SDK's error beneath it (sdkErrorOf). That error holds what only the SDK knows - e.g. that the rollback of a partial app create
// was sent and could not be confirmed, the platform code that interrupted it, and when the rows may be removed - which the vendored
// bundle threw as itself. So its words follow the adapter's, and the maker still reads the SDK's own advice rather than a summary of it.
function sdkWordsOf(error, type) {
  const code = error && typeof error.code === 'string' ? error.code : undefined;
  const said = String((error && error.message) || error);
  const beneath = code ? sdkErrorOf(error, code, type) : null;
  const more = beneath && typeof beneath.message === 'string' ? beneath.message.trim() : '';
  return more && !said.includes(more) ? `${said} ${more}` : said;
}

// How an operator resets a workspace by hand, where the build cannot do it itself. Most of `.maker-workspace`
// is state a re-run rebuilds - the SDK's copies are re-read from the environment, and without the
// changed-only snapshot the next `--changed-only` run just does a full build - but six kinds of file record
// things the environment cannot give back:
//   - last-applied.json, what was last applied or downloaded: the baseline that keeps a nav change made in
//     the designer from being reverted by a stale spec (AB#6726727);
//   - destructive-approval.json, the removals a maker approved: without it the next --allow-destructive
//     authorizes whatever that run finds, not what was shown;
//   - web-resource-unconfirmed.*.json, the durable ids of resources whose publication could not be
//     confirmed: without them a re-run can retry a duplicate create or silently reuse stale published
//     content instead of rewriting the known row and verifying what it publishes;
//   - dashboard-creation.*.json, the ids of the dashboards an interrupted build created and did not see join the
//     solution (host/dashboard-creation-records.js): without them the next build cannot find a dashboard that was
//     never published, creates a second one, and the first stays outside the solution - kept by teardown, left out
//     of a solution export;
//   - page-ownership.*.json, the receipts of the pages this app created, the records of pages a teardown is
//     deleting, and the `pending` records of page creates that were started and never answered. A pending
//     record is the only trace of a page that may still land: without it the next build creates a second page
//     for the spec entry, or nothing ever finds the page that lands late - what the record exists to prevent.
//     (`teardown-model-app.js --clear-workspace` refuses to clear a workspace that holds one, for the same reason.)
//   - ordinary-view-create.*.json, the id of an ordinary view create that stopped with its outcome unknown, and the SDK's draft at
//     that id (views/<id>.json): the row may stand unpublished, where a lookup by name does not see it, so without both the next
//     build creates a second view under a new id (host/ordinary-view-continuation.js). --clear-workspace refuses while one is still owed.
//   - the save-conflicts folder, what a refused save has to be checked against (engine/features/app/save-conflict.js): without it the
//     next build writes the spec over the change that met it.
// And the changed-only snapshot can hold a RUNNING teardown's registration and a build's lease, which are
// that run's guard against a concurrent one: deleting them under a live run removes it. Every remedy that
// resets the workspace says exactly this.
const RESET_WORKSPACE = 'stop any other build or teardown using the .maker-workspace directory (or the --workspace one), then delete everything in it except last-applied.json, destructive-approval.json, web-resource-unconfirmed.*.json (the durable ids needed to recover unconfirmed web-resource writes), dashboard-creation.*.json (the ids of the dashboards an interrupted build created before they joined the solution) and the page-ownership.*.json records (the receipts and pending records of the pages the app created: nothing else can find them), and the ordinary-view-create.*.json records together with the view draft each names (views/<id>.json: a view create stopped with its outcome unknown, which the next build sends once at that same ID, or confirms by reads), and the save-conflicts folder (edits that met a change made meanwhile: without it the next save would undo that change)';

// Whether a push RESULT is a failure. The SDK reports some failures by value instead of throwing (see
// requireSuccessfulPush below for which, and why both spellings of the commit flag are read). Shared so
// every caller that reacts to a failed push decides "failed" exactly as the halt does.
function pushFailed(result) {
  if (!result) return false;
  // `createRecovery: 'adoptExact'` (build-model-app.js): a create whose answer was lost had already
  // committed, and the SDK proved the row is exactly what this push would have written, so it adopted it
  // locally. It says `saved: false` because THIS attempt wrote nothing - but nothing failed. Only the
  // boolean the SDK sets, and only with no error beside it.
  if (result.adoptedExisting === true && !result.error) return false;
  const committed = result.saved !== undefined ? result.saved : result.success;
  return committed === false || (committed === undefined && Boolean(result.error));
}

// Route every artifact push (form/view/chart/app/command/dashboard) through this. The SDK's
// pushArtifact RESOLVES (it does NOT throw) with a failed PushResult on a 412 - the artifact changed
// in Maker since our last fetch - and on an ARTIFACT_ALREADY_EXISTS collision. The engine previously
// ignored push results, so a conflict silently reported success while DROPPING the edit. Halt loudly
// and require a fresh download instead of auto refetch-and-overlay (which would clobber a concurrent
// Maker edit and violates the SDK's rebuild-from-model tenet). Those two are
// the failures signalled by return value; every other failure still throws.
//
// The SDK renamed `PushResult.success` to `saved`, DELIBERATELY, to force every call site to be
// re-read once: `saved` means the write committed, NOT that the runtime serves it (that is
// `shipped`, true only when the publish was verified). Both spellings are accepted here because the
// rename is invisible at runtime - a bundle that still returns `success` would otherwise sail past
// a `saved === false` check, and a bundle that returns `saved` sails past a `success === false`
// check. Either mismatch silently disarms this guard, which is the one thing it must never do, so
// the check is written to fail CLOSED against both bundle generations rather than assume one.
// `ownCreate`: the push is the build's own ordinary create (host/sdk-build.js), so an adoption it met is that create's (reportPartialPush).
function requireSuccessfulPush(result, what, warn, { ownCreate = false } = {}) {
  if (!result) return result;
  if (pushFailed(result)) {
    // SEVERAL different by-value failures reach here and they need different remedies, so the
    // diagnosis is SELECTED from the SDK's own error code rather than assumed.
    //
    // The set is open and it grows: the SDK keeps moving failures from a throw to a return, and
    // every newly-returned one landed on the "changed in Maker" wording below - telling the operator
    // to re-download an app nobody had touched, over a cause that wording cannot describe. (Measured
    // on the business-rule preview gate: an environment without the bound member now RESOLVES with
    // `saved:false` where it used to throw.) So an unrecognised code is reported VERBATIM and
    // propagated as the halt's own `code`, which also lets a phase-level `skipIf` match on it.
    const label = what || result.type || 'artifact';
    const sdkCode = (result.error && result.error.code) || null;
    // What the push committed before it stopped, when an SDK that answers typed outcomes says so (engine/support/push-facts.js): a later
    // row's refusal does not undo the rows written before it, and an operator who is told only of the refusal re-runs into them.
    // No facts (the vendored bundle) adds nothing.
    const facts = pushFacts.pushFactsOf(result) || pushFacts.pushFactsOf(result.error);
    const detail = ((result.error && result.error.message) || 'version conflict (412)') + describeWritten(facts);
    const opts = { phase: 'push', recoverable: true, cause: result.error };
    // A write that may stand on the server without this workspace knowing it - its answer lost, or saved and not recorded - is
    // final: neither this build nor a re-run may send it again, so no wording below (a re-download, a reset, "re-run") applies.
    // The remedy is the one artifact's read-back. Only an SDK that answers typed outcomes says so.
    if (pushFacts.neverResend(result) || pushFacts.neverResend(result.error)) {
      throw neverResendHalt(label, detail, facts, sdkCode, opts);
    }
    // Reporting an already-exists collision as a concurrent edit tells the operator to re-download
    // when nothing changed under them, and hides the actual cause.
    //
    // The remedy is NOT "re-run" and NOT a plain `fetchArtifact`. The collision means an earlier push
    // committed but the workspace never recorded it, so it still holds a local copy marked never-
    // pushed at that id. A plain fetch KEEPS such a copy and adopts nothing - and the build's
    // existing-artifact path is exactly a plain fetch - so a re-run on the same workspace re-issues
    // the create and halts here again. Measured against the vendored bundle: same workspace -> the
    // same ARTIFACT_ALREADY_EXISTS; a fresh workspace -> the fetch adopts the row and the push is a
    // conditional update. The SDK's own advice (`fetchArtifact(..., { overwrite: true })`) is an API
    // call an operator of this plugin cannot make, so this names the step they can.
    if (sdkCode === 'ARTIFACT_ALREADY_EXISTS') {
      throw new BuildHalt(`push ${label} failed: ${detail} \u2014 a row already exists at that id and no duplicate was created. The workspace still holds the local copy that push never recorded, and a re-run keeps it and halts here again. To reset it, ${RESET_WORKSPACE}, and re-run the build to adopt the existing row.`, { ...opts, code: 'already-exists', retry: RETRY.NEVER });
    }
    // No code at all is the bare 412 this guard was originally written for, and `VERSION_CONFLICT`
    // is the code the SDK actually attaches to one - both mean the artifact moved under us, and
    // re-downloading genuinely IS the remedy.
    //
    // `VERSION_CONFLICT` has to be named explicitly. Routing it to the generic branch below silently
    // DROPPED the re-download instruction from a real 412, and nothing caught that: the unit
    // fixtures here use a code-less error, and the real-bundle test never routes its result through
    // this function.
    if (!sdkCode || sdkCode === 'VERSION_CONFLICT') {
      throw new BuildHalt(`push ${label} failed: ${detail} \u2014 the artifact changed in Maker since it was fetched; re-download the app and rebuild (never overwrite a concurrent edit)`, { ...opts, code: 'version-conflict', retry: RETRY.NEVER });
    }
    // The SDK's own code is the halt's, and the halt follows the failure: a typed refusal (VALIDATION_ERROR, ...) is final, a failure of the service (a 503 behind CONNECTION_ERROR) is run again.
    throw new BuildHalt(`push ${label} failed: ${detail}`, { ...opts, code: sdkCode, retry: retryPolicyFor(result.error) });
  }
  // A push can COMMIT and still be partially wrong, and the SDK reports that by value rather than
  // failing: an app whose components could not all be pinned, whose system-admin role assignment
  // failed (which yields an app nobody can open), or which saved but did not publish. The SDK's own
  // comment says these exist "so a create that produced an UNOPENABLE app is not read as a clean
  // success" - which is precisely what dropping them on the floor does.
  reportPartialPush(result, what, warn, ownCreate);
  return result;
}

// Surface the non-fatal half of a push/publish outcome. Never throws and never halts: the primary
// write committed, so the build should continue - but silence here turns a partial success into a
// reported clean one.
//
// The remediation hint is deliberately NOT "re-run with --publish". This runs for three different
// callers and that advice is only right for one of them: an explicit `publishArtifact` has already
// attempted the publish, and an app CREATE publishes inside the SDK, so telling either to pass a
// flag they effectively already used sends the operator in a circle. What is true for all three is
// that the save survived and the publish did not, so a re-run once the cause clears is the fix.
function reportPartialPush(result, what, warn, ownCreate = false) {
  if (!result || typeof warn !== 'function') return result;
  const label = what || result.type || 'artifact';
  const st = result.publish;
  // An adoption writes nothing, so there is nothing to confirm - but a build that quietly took over a row it
  // did not create this attempt would leave the operator unable to tell why the create was never logged.
  // An SDK that answers typed outcomes adopts a row whose origin it does not know, so with its facts the warning claims no
  // earlier creator: the row is existing, adopted, and not recorded as created by this build - unless the caller says the push was the
  // build's own ordinary create (an id it minted or kept), where the row can only be that create's own.
  if (result.adoptedExisting === true) {
    const facts = pushFacts.pushFactsOf(result);
    warn(facts && facts.outcome === 'adopted' && ownCreate !== true
      ? `${label}: an existing row at that id was adopted as it stands \u2014 this build wrote nothing to it and does not record it as created by this build`
      : `${label} was already created by an earlier attempt whose answer was lost, and the row is exactly what this build would have written, so it was adopted \u2014 nothing was written again`);
  }
  if (st && st.kind === 'failed') {
    warn(`publish ${label} FAILED: ${(st.error && st.error.message) || 'unknown error'} \u2014 the change is SAVED ${publishedCopy(st.error, require('./publish-answer.js').notedNotApplied(st))}; the build is idempotent, so re-run it once the cause is cleared`);
  } else if (st && st.kind === 'unverifiable') {
    warn(`publish ${label} could not be CONFIRMED (${st.reason}) \u2014 the publish call succeeded but the published projection was not read back, so treat "live" as unproven`);
  }
  for (const w of result.warnings || []) warn(`${label}: ${w}`);
  return result;
}

// " - already committed: state action <id>; content update <id>" for the effects the facts list; '' when there are none.
function describeWritten(facts) {
  const lines = pushFacts.committedEffectWords(facts);
  if (!lines.length) return '';
  return ` \u2014 already committed by this push and NOT undone: ${lines.join('; ')}`;
}

// The halt of a write that must never be sent again (engine/support/push-facts.js `neverResend`): the per-artifact read-back it is
// reconciled by, never a re-download of the app or a workspace reset, and never run again by the build's retry. The halt keeps
// the SDK's own code (PUSH_OUTCOME_UNKNOWN, PUSH_SAVED_NOT_RECORDED, COMPAT_UNKNOWN_PUSH_RESULT, or a partial's remote code), as
// every other by-value failure does, so a phase's `skipIf` and an operator read the same code the push answered.
function neverResendHalt(label, detail, facts, sdkCode, opts) {
  const which = facts && facts.type && facts.id ? `${facts.type} ${facts.id}` : label;
  const haltCode = sdkCode || 'PUSH_OUTCOME_UNKNOWN';
  if (facts && pushFacts.notRecorded(facts)) {
    return new BuildHalt(`push ${label} stopped: ${detail} \u2014 the server holds this write and the workspace did not record it, so it is not sent again. Fetch ${which} with overwrite, review it against the spec, and reconcile it before the next build`, { ...opts, code: haltCode, retry: RETRY.NEVER });
  }
  return new BuildHalt(`push ${label} stopped: ${detail} \u2014 whether this write was applied is not known, so it is not sent again. Read ${which} back from the environment and reconcile it before the next build`, { ...opts, code: haltCode, retry: RETRY.NEVER });
}

// The push of an ORDINARY form or view create - one whose id this run's SDK just minted (host/sdk-build.js); a declared or reserved
// create keeps its own pending path - run so that an answer which says nothing of whether the create ran is final. The SDK already
// types the answer it can see was lost (ARTIFACT_CREATE_OUTCOME_UNKNOWN: a reset the HTTP client marked, an interrupted success),
// and that halt is left as it is. But a create answered 408, 425, 429 (any: the HTTP client already re-sent a service protection
// refusal itself), 502, 503 or 504, ended by the client's own timeout, or reset where the client could not mark it (an older socket's words),
// reaches the build as a plain ConnectionError, which the build's retry runs again under a NEW id, so a create that landed is made
// twice. It stops here, same code, RETRY.NEVER, naming what came back (a 429 in rateLimitedCreate's words, with the remedy unless proved refused).
// Only the create's own POST counts: the collection, with the id column the SDK asks back (`?$select=savedqueryid`,
// `?$select=formid`); a read of the same collection carries other options and keeps its rules.
const CREATE_ID_COLUMN = Object.freeze({ view: 'savedqueryid', form: 'formid' });
const CREATE_COLLECTION = Object.freeze({ view: 'savedqueries', form: 'systemforms' });
const limitedWords = (error, type, name, id, then) => { const limited = rateLimitedCreate(error, type, name, id); return limited && limited.words + (limited.refused ? '' : then); };
// The build's own advice for a form whose create may stand: the way to bind to that row instead of creating another.
const FORM_REMEDY = ' If it is your form, set `forms[].formId` to this ID and run the build again.';
const haltOfUnknownCreate = (message, cause) => new BuildHalt(message, { phase: 'push', recoverable: true, cause, code: 'ARTIFACT_CREATE_OUTCOME_UNKNOWN', retry: RETRY.NEVER });
// The stops of a view create the build keeps for a deliberate rerun (host/ordinary-view-continuation.js). Each is final for the build's own
// retry, which would draft the view afresh under a new id; the cause is the original failure.
const viewStop = (message, cause) => new BuildHalt(message, { phase: 'push', recoverable: true, cause, code: 'ARTIFACT_CREATE_OUTCOME_UNKNOWN', retry: RETRY.NEVER });
const VIEW_RERUN = ' Keep this workspace and the view definition unchanged, then run the build again. It will use the same ID, not create another view with a new ID.';
const viewRerunHalt = (name, id, answer, cause) => viewStop(limitedWords(answer.answered || cause, 'view', name, id, VIEW_RERUN) || `The create of view '${name}' ${answer.words}. It may exist at ${id}; no second create was sent.${VIEW_RERUN}${answer.reason ? ` The read of that ID found: ${answer.reason}.` : ''}`, cause);
function viewUnrecordedHalt(id, cause) {
  return viewStop(`The build could not record view ID ${id} for a rerun. Do not rerun or reset this workspace. Check this ID in the environment; only continue once its outcome is known.`, cause);
}
// The rerun found the stopped create's record but cannot send it as it was: nothing was created, changed, added or published.
function viewContinuationRefused(name, id, why, cause) {
  return new BuildHalt(`The build stopped the create of view '${name}' at ${id || 'an unknown ID'} earlier and kept it for this run, but ${why}. Nothing was created or changed. Check that ID in the environment before running the build again.`,
    { phase: 'push', recoverable: true, cause, code: 'view-continuation-refused', retry: RETRY.NEVER });
}
// The view is confirmed at its id, but the record that says so could not be saved: a rerun checks the id by reads, never sends it again.
const viewProofUnsaved = (name, id, cause) => new BuildHalt(`View '${name}' was confirmed at ${id}, but the build could not save that confirmation. Keep this workspace and definition. Once the workspace is writable and no other build is using it, run the build again; it will check this ID.`,
  { phase: 'push', recoverable: true, cause, code: 'view-continuation-refused', retry: RETRY.NEVER });
// The reads of the id proved neither the view that run sent nor its deletion: nothing was written for the view.
const viewUnconfirmed = (name, id, reason, cause) => new BuildHalt(`The build could not confirm view '${name}' at ${id}: ${reason}. It did not change the view. Keep this workspace. Compare that ID and the saved view definition in the environment; resolve the reported difference or read-access problem before rebuilding.`,
  { phase: 'push', recoverable: true, cause, code: 'view-continuation-refused', retry: RETRY.NEVER });

// ---- A form or view whose create an earlier build sent and never saw answered -------------------------------------------------
//
// A process killed while its create was under way leaves the draft it sent in the workspace, under the id the create carried, with no
// record that the row exists. When the service did carry the create out, the next build finds the row by its name
// (build/writer/run-form-reconcile.js). Whether it is still what was sent is not known from the name or the id alone: someone may have
// changed it since. So the draft is pushed FIRST, before this build edits it: the service refuses a create at a taken id (412), and the SDK (`createRecovery: 'adoptExact'`) then reads the saved
// row once and takes it only when every column the create sent is what the row holds. Edits made before that push would make the draft
// something no build ever sent, and a row nobody touched would no longer match it.
//
// The SDK's refusal, whose reason is what a maker is told here (its advice is a call of the SDK, which a maker cannot make):
//   ARTIFACT_ALREADY_EXISTS "Cannot create form '<id>': a record already exists at that id, ... createRecovery 'adoptExact' did not adopt it:
//   the existing row is not what this create wrote (it differs in formxml, description)."
const REFUSED_REASON = /did not adopt it: (.*?)\.?$/s;
const DIFFERS_IN = /\(it differs in ([^)]*)\)/;
const ONLY_MAIN = /only a Main form is adopted/;
const UNREAD = /could not be read \(|could not be completed|could not be established/;
const COLUMN_WORDS = {
  formxml: 'its layout', layoutxml: 'its columns', fetchxml: 'its filters, sorting or columns', name: 'its name', description: 'its description', type: 'its form type',
  objecttypecode: 'its table', returnedtypecode: 'its table', querytype: 'its view type', isdefault: 'whether it is the default view',
};
const FORM_TYPE_WORDS = { QuickCreate: 'Quick Create', QuickView: 'Quick View' };

// Power Apps refuses to delete what something still uses, and what is made again is a new row: it holds no place the old one had. The App Spec can
// make a form the table's default (forms[].isDefault, entities[].mainFormOrder), which the build then does again; it has no such field for a view.
const deleteSteps = (type, pinned) => (type === 'form'
  ? `Power Apps does not delete a form that is in use: first take it out of the apps that list it and out of the forms that show it as a quick view, and if it is the table's only or default main form, make another one the default.${pinned ? ' Take its formId out of the spec too: a build stops at a formId that is not there. If the table has another form of that name, give this one a new name in the spec as well, or the build takes the other one for it.' : ''} The build makes the new form the default again if the spec sets isDefault on it or names it first in mainFormOrder.`
  : 'Power Apps does not delete a view that is in use: first take it out of the apps, sub-grids and dashboards that show it, and if it is the table\'s default view, set another view as the default. The spec cannot name a default view, so set the new one as the default in Power Apps after the build if this one was.');
// What the next build writes over a row that is kept, so that it is copied into the spec before, not missed after.
const keepSteps = (type) => (type === 'form'
  ? 'first copy into the spec what was changed in it: the build adds the spec\'s fields, puts back the tabs and sections of a layout the spec gives, and leaves a description that was changed'
  : 'first copy its description into the spec, if the spec has one, because the build replaces it with the spec\'s; it also adds the spec\'s columns, and leaves filters and sorting');

function interruptedCreateHalt(type, id, def, error) {
  const said = String((error && error.message) || error);
  const reason = diagnosticText((REFUSED_REASON.exec(said) || [])[1] || said).slice(0, 300);
  const columns = (DIFFERS_IN.exec(reason) || [])[1];
  let found;
  let again = '';
  if (pushFacts.notRecorded(pushFacts.pushFactsOf(error))) {
    found = `it is the ${type} that build sent, but the workspace could not record that`;
    again = 'Make sure the .maker-workspace folder can be written, then run the build again. If it stops here again: ';
  } else if (pushFacts.neverResend(error)) {
    found = 'the check of whether it is still what that build sent got no usable answer';
    again = 'Run the build again; it checks the same ID. If it stops here again: ';
  } else if (columns) {
    const words = [...new Set(columns.split(/,\s*/).map((c) => COLUMN_WORDS[c] || c))].join(', ');
    found = `it differs from what that build sent, in ${words}: either it was changed there since, or the workspace's copy was`;
  } else if (ONLY_MAIN.test(reason)) {
    found = `whether it was changed there since is not known, because only a Main form can be checked against what was sent and this is a ${FORM_TYPE_WORDS[def.formType] || def.formType} form`;
  } else {
    found = `it could not be shown to be what that build sent (${reason})`;
    if (UNREAD.test(reason)) again = 'Run the build again; it checks the same ID. If it stops here again: ';
  }
  return new BuildHalt(`${type} '${def.name}' on ${def.entityLogicalName} (${id}): an earlier build was stopped while it created this ${type}. The ${type} is in the environment, but ${found}. `
    + `This build changed nothing of it, there or in the workspace. ${again}Look at the ${type} in Power Apps. To keep it, ${keepSteps(type)}. Then delete the one file ${type}s/${id}.json in the app's .maker-workspace folder (the --workspace folder, if you gave one; keep a copy if you edited it) `
    + `and run the build again: it updates that ${type} from the spec, as it does any existing one. To have it made again from the spec instead, delete the ${type} in Power Apps and run the build again. ${deleteSteps(type, def.formId)}`,
  { phase: 'push', recoverable: true, cause: error, code: 'already-exists', retry: RETRY.NEVER });
}

// The workspace's own copy cannot be read, so whether it is a draft that was sent is not known: stopped before anything edits it.
function unreadableCopyHalt(type, id, def, error) {
  const missing = require('../state/workspace-binding.js').missingBaselineHeader(error, type, id);
  const detail = missing ? missing.detail : diagnosticText(String((error && error.message) || error)).slice(0, 300);
  return new BuildHalt(`${type} '${def.name}' on ${def.entityLogicalName} (${id}): the workspace's copy of it, ${type}s/${id}.json, could not be read (${detail}), `
    + `so whether an earlier build left its create unfinished is not known. This build stopped before it changed anything of this ${type}, there or in the workspace. `
    + (missing ? missing.advice : 'Make sure that the files in the .maker-workspace folder can be read and that no other program holds them, then run the build again.'),
  { phase: 'push', recoverable: true, cause: error, code: 'workspace-copy-unreadable', retry: RETRY.NEVER });
}

// The readers of a lost create, made over the host's `url` port: whether a failed request was the create's own POST is read from
// the URL the SDK reports, as WHATWG parses it (the path after dot segments and backslashes are resolved, the search as serialized),
// so a host's parse must be the URL Standard's (engine/support/url-facts.corpus.json). The port is handed a string: a value that is
// not one is converted here as `new URL` converted it (undefined reads as 'undefined'), and a conversion or parse that throws reads
// as no URL, as `new URL` throwing did. The ports are checked before they are read, so none at all (undefined, null) is refused by name.
function createPushOutcomeReaders(ports) {
  requirePorts('createPushOutcomeReaders', ports, { url: ['parse'] });
  const { url } = ports;
  const parse = (text) => {
    try {
      return url.parse(String(text));
    } catch {
      return null;
    }
  };
  function isPrimaryCreatePost(type, text) {
    const target = parse(text);
    if (!target) return false;
    const collection = /^\/api\/data\/v\d+\.\d+\/(\w+)$/.exec(target.pathname);
    return !!collection && collection[1] === CREATE_COLLECTION[type] && target.search === `?$select=${CREATE_ID_COLUMN[type]}`;
  }
  // An SDK that answers typed outcomes hands its error over beneath the adapter's PUSH_OUTCOME_UNKNOWN: the
  // rule reads that error, and the halt keeps the adapter's as its cause, so the push's facts (never sent again) stay on the chain.
  function unansweredCreateHalt(error, what) {
    if (!CREATE_ID_COLUMN[what.type] || !error) return null;
    const answered = typeof error.url === 'string' ? null : sdkErrorOf(error, error.code, what.type);
    return createHaltOf(answered || error, what, error);
  }
  function createHaltOf(error, what, cause) {
    const { type, id, name } = what;
    if (typeof error.url !== 'string') return type === 'form' ? lostFormHalt(error, error.code, id, cause) : null;
    if (!isPrimaryCreatePost(type, error.url)) return null;
    const answer = unansweredCreateOf(error);
    if (!answer) return null;
    const came = answer.status ? `was answered HTTP ${answer.status}` : answer.timedOut ? 'timed out before an answer came back' : 'lost its connection before an answer came back';
    const remedy = type === 'form' ? FORM_REMEDY : '';
    return haltOfUnknownCreate(limitedWords(error, type, name, id, ` Check that ID before rerunning.${remedy}`) || `The ${type} create for '${name}' ${came}, so it may have been applied. The ${type} may exist at ${id}; no second create was sent. Keep the draft. Check that ID before rerunning.${remedy}`, cause);
  }
  // The SDK's stop for a form create whose answer the HTTP client marked lost - ARTIFACT_CREATE_OUTCOME_UNKNOWN, the create's status-0
  // ConnectionError as its cause - relayed with the build's advice beside it. The vendored bundle's own words already end in that advice
  //   "The form create returned no usable answer. The form may exist at <id>; no second create was sent. Keep the draft. Check that ID
  //    before rerunning. If it is your form, set `forms[].formId` to this ID and run the build again."
  // so its stop is kept as it came (null); a newer SDK's ("... Inspect that ID before retrying: if it holds this form, bind to it rather
  // than creating it again; if it holds nothing, push the draft again.") does not name the spec field, so the advice is added once.
  function lostFormHalt(error, code, id, cause) {
    const lost = code === 'ARTIFACT_CREATE_OUTCOME_UNKNOWN' ? error.cause : null;
    if (!lost || lost.statusCode !== 0 || typeof lost.url !== 'string' || !isPrimaryCreatePost('form', lost.url)) return null;
    const said = String(error.message || '');
    // Already advised: the vendored bundle's own stop stays as it was thrown; beneath the adapter's, the SDK's stop is still the halt.
    if (said.includes(FORM_REMEDY.trim())) return cause === error ? null : haltOfUnknownCreate(said, cause);
    return haltOfUnknownCreate(`${said || `The form may exist at ${id}; no second create was sent.`}${FORM_REMEDY}`, cause);
  }

  // What came back for an ordinary VIEW create whose outcome is unknown, in the maker's words, or null for any other failure. Either an
  // answer that says nothing of whether the create ran (as above), or the SDK's marked loss whose one read of the id did not prove the
  // row is the view sent. The SDK says the latter as
  //   ARTIFACT_CREATE_OUTCOME_UNKNOWN "The view create returned no usable answer. The view may exist at <id>; no second create was sent.
  //   A read of that ID did not prove it is the view this create sent: <reason>. Keep the draft and compare that ID before trying again."
  // with the create's own status-0 ConnectionError as its cause. The cause is what is checked: the same code with a local cause is a row
  // proved and not recorded (pushCreate.ts persistAdoption), which a rerun must never send again. The reason is kept as the SDK said it.
  // A typed SDK's error under the adapter's PUSH_OUTCOME_UNKNOWN is read the same way; `answered` names it,
  // so a 429's words are read from the create's own answer.
  const UNPROVED_REASON = /did not prove it is the view this create sent: (.*?)\. Keep the draft/s;
  function lostViewAnswer(error) {
    const answered = error ? sdkErrorOf(error, error.code, 'view') : null;
    if (!answered) return viewAnswerOf(error);
    const answer = viewAnswerOf(answered);
    return answer && { ...answer, answered };
  }
  function viewAnswerOf(error) {
    const plain = error && typeof error.url === 'string' && isPrimaryCreatePost('view', error.url) ? unansweredCreateOf(error) : null;
    if (plain) return { words: plain.status ? `returned HTTP ${plain.status}` : plain.timedOut ? 'timed out before an answer came back' : 'lost its connection before an answer came back' };
    const code = error && error.code;
    const cause = code === 'ARTIFACT_CREATE_OUTCOME_UNKNOWN' ? error.cause : null;
    if (!cause || cause.statusCode !== 0 || typeof cause.url !== 'string' || !isPrimaryCreatePost('view', cause.url)) return null;
    const reason = UNPROVED_REASON.exec(String(error.message || ''));
    return { words: 'returned no usable answer; a read of that ID did not prove it was the view sent', reason: reason ? reason[1] : String(error.message || '') };
  }
  // The record of a stopped ordinary view create's id (host/ordinary-view-continuation.js) is scoped by the build's HTTPS environment
  // origin and its workspace. A caller that passes neither (an in-process caller, as the older suites are) gets no record: the record
  // module is not loaded, nothing is read or written for it, the create is sent as it was, and a lost view create stops without promising
  // that a rerun keeps its id. host/sdk-build.js asks this at its first ordinary view only, so a build with none never reaches it.
  const NO_RECORD = Object.freeze({ resolve: (def, lookup) => lookup(), kept: () => null, drafted: (def, made) => made, push: (def, send) => send(),
    lost: (def, error, what) => (what.type === 'view' && lostViewAnswer(error) ? viewUnrecordedHalt(what.id, error) : unansweredCreateHalt(error, what) || error) });
  const httpsOrigin = (env) => { const u = parse(env); return !!u && u.protocol === 'https:' && !u.username && !u.password; };
  const viewCreatesIn = (scope, load) => (scope.dir && httpsOrigin(scope.env) ? load(scope) : NO_RECORD);
  return { unansweredCreateHalt, lostViewAnswer, viewCreatesIn };
}

// The push of a NEW app (`push`), which publishes it as its last step. `onUnknown(error)` stops the build owed when that publish may have been applied.
//
// An SDK that cannot show the publish refused either throws, having removed the app again (or tried to), or KEEPS the app and answers
//   { saved: true, publish: { kind: 'unknown', error: <the publish's own failure> }, warnings: [...] }
// The app is then saved and not known to be live, so this never answers it as made: `onKept(result)` says what else the push warned of, and then the build stops for good, in the words it says of an app the SDK removed: owed when that
// publish may have been applied; else - the customization lock answered it, the service stayed busy for all of the client's own waits (HTTP 429), or it
// was never sent - as a push that is not sent again; only a proof (transport/governed-answer.js, the rule) says that nothing of it was applied. It is not the build's to run again: the client has already waited as long as the service asked.
//
// `hold` (transport/sensitive-configuration.js holdAppRecords; a session's own, undefined for a test double): from before the push until its publish is confirmed the workspace
// says that the app is not finished, so that whatever ends this run, the next one finishes that app instead of creating it again.
async function pushWithPublishProof(push, onUnknown, onKept, hold) {
  const record = typeof hold === 'function' ? hold() : null;
  try {
    const result = await pushedAndProved(push, onUnknown, onKept);
    if (record && result && ['submitted', 'verified', 'unverifiable'].includes(result.publish && result.publish.kind)) {
      try { await record.confirm(); } catch (error) {
        throw refusal(`push ${result.type} ${result.id}: it was created and published, but the workspace could not record it (${(error && error.message) || error}). Keep this workspace. ${require('../support/publication-withheld-text.js').RUN_AGAIN}: it finishes the app. If somebody changed the app since, that run updates an app that exists: a run without prompts (--non-interactive) refuses that unless it is given --allow-destructive.`, { code: 'PUSH_SAVED_NOT_RECORDED', cause: error });
      }
    }
    return result;
  } finally { if (record) record.drop(); }
}
async function pushedAndProved(push, onUnknown, onKept) {
  let result;
  try { result = await push(); } catch (error) {
    if (pushFacts.pushFactsOf(error)?.publish?.kind === 'unknown') {
      const proof = require('../transport/governed-answer.js');
      if (!proof.lockHeld(error) && !proof.provedUnapplied(error)) onUnknown(error);
    }
    throw error;
  }
  if (result?.publish?.kind === 'unknown') {
    const { error } = result.publish;
    await onKept(result);
    const proof = require('../transport/governed-answer.js');
    // A deadlock proves nothing of the rest of the publish, and the app may be published again: the error itself has the build run again (retry-policy.js), and its caller says what became of the app.
    if (result.type === 'app' && proof.lostDeadlock(error)) throw error;
    const proved = proof.provedUnapplied(error);
    if (!proved && !proof.lockHeld(error)) onUnknown(error);
    throw refusal(`push ${result.type} ${result.id}: it was saved, and its publish ${proved ? 'was refused before anything of it was applied' : `was answered by the customization lock, so ${require('../support/publication-withheld-text.js').NOT_CONFIRMED}`} (${failureWords(error)}). It is not sent again.`, { code: 'PUSH_OUTCOME_UNKNOWN', cause: error });
  }
  return result;
}

module.exports = { pushFailed, requireSuccessfulPush, reportPartialPush, describeWritten, sdkErrorOf, sdkWordsOf, createPushOutcomeReaders, viewRerunHalt, viewUnrecordedHalt, viewContinuationRefused, viewProofUnsaved, viewUnconfirmed, interruptedCreateHalt, unreadableCopyHalt, pushWithPublishProof, RESET_WORKSPACE };
