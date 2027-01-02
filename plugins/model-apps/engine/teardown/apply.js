'use strict';
const odataGuid = (value) => require('../contract/odata-guid.js').odataGuid(value);
// Teardown engine: reverse the app-builder build - delete exactly the artifacts a given
// App Spec declares, in dependency-safe order, via the SDK's delete methods. This is the
// first-class, classifier-safe counterpart to the manual delete recipe used during live
// verification: it only ever touches artifacts whose identity is resolved from a name/logical/
// uniquename the spec itself declares (an exact-match queryRecords filter per artifact), so it
// can never wildcard-scan or remove unrelated org data.
//
// Order (each the mirror of the build's create order - dependents before their dependencies):
//   1. app          - the app module (references the sitemap + dashboard/form/view/chart components)
//   1a. pages        - manifest-listed generative pages proven by this app's sitemap or exact
//                      stored spec page names, read before app removal. The SDK leaves them alone: a
//                      page is REFERENCED by an app, not owned by one - another app's sitemap, or a
//                      form's UxAgentControl `RefId` in formxml, can point at the same row - so the
//                      SDK reports them and the owner decides. Runs AFTER the app so the app's own
//                      sitemap reference is already gone and the only dependency the platform can
//                      still report is a GENUINE other consumer; such a page is SKIPPED, not deleted.
//                      When this step fails, runTeardown keeps the manifest (step 9) for a re-run.
//   2. dashboards    - systemform (type 0) rows, pinned as app components
//   3. commands      - appactions per entity (they reference the web-resource JS; delete first).
//                      The SDK's command delete is ENTITY-keyed (removes every appaction on that
//                      entity's bar in one call), so this passes the entity logical name, not an id.
//   3b. business rules - `workflow` rows (category 2): the definition first, then the activated copy the
//                      platform makes of it - both BEFORE the tables phase, because once a rule's table is
//                      gone its activated copy can never be deleted (400 0x80041102). When this step fails,
//                      runTeardown keeps that rule's table (step 8) for a re-run, so the copy stays deletable.
//   4. forms         - systemform rows per entity (forms reference views/web-resources; deleted before tables)
//   4b. roles        - persona security roles. Deleted AFTER the forms and BEFORE the data model, and
//                      both halves of that are load-bearing:
//                        * after forms, because `forms[].securityRoles` writes the role id into the
//                          form's own `formxml` as a `<DisplayConditions>` entry, which the platform
//                          treats as a real dependency. MEASURED: deleting the role first answered
//                          `HTTP 400 ... The Role(<id>) component cannot be deleted because it is
//                          referenced by 1 other components`, and the identical delete returned 204
//                          with zero reported dependencies once the forms were gone.
//                        * before tables, because a role holding a soon-to-be-deleted table's
//                          privileges could otherwise block that table's delete.
//                      SEC-1: only roles the SDK itself authored (marked on the role description) are
//                      deleted - never a hand-built or managed same-name role.
//   5. charts        - savedqueryvisualization rows per entity (deleted before tables)
//   6. views         - savedquery rows per entity (deleted before tables)
//   7. relationships - OneToMany/ManyToMany relationships (deleted before tables)
//   8. tables        - EntityDefinitions in REVERSE-topological order (a child's lookup references
//                      its parent, so children/referencing tables delete first). Deleting a table
//                      does NOT cascade forms/views/charts/relationships when cross-references exist
//                      (e.g. a form subgrid references another table's view), so teardown deletes
//                      them explicitly first. A table whose business rule could not be deleted (step 3b)
//                      is KEPT - reported as a `(kept - ...)` skip - until a re-run deletes the rule. What only
//                      that table's existence blocks is kept with it, each as a `(kept - ...)` skip naming the
//                      table: its icon web resource (step 9), a global choice one of its columns binds (step 10)
//                      and a relationship from the table to itself (planned after the tables). The platform refuses the
//                      first two while the table exists, the third while its lookup is still referenced (one more failure).
//   9. web-resources - webresourceset rows (form/command JS, table-icon SVG/raster images, and the
//                      build's generated default app icon) - deleted AFTER tables: a table's icon
//                      web resource is referenced by the TABLE itself, so it can't be removed until
//                      the table is gone (form JS is referenced by forms, already deleted above).
//  10. global-choices - shared option sets, deleted after the tables whose columns bound them.
//  11. solution      - the (now-empty) solution container, deleted last.
//
// planTeardown(spec) is pure (no I/O) - the dry-run plan + the unit-test surface (engine/teardown/plan.js, re-exported here).
// runTeardown (host/sdk-teardown.js, the command line's binding of this module) executes it via an injected SDK client and emits
// the same { phase, status, label, n, total, detail? } progress events the build engine does, so the orchestrator narrates teardown
// with the identical phase-grouped, status-marked log.
//
// The I/O this module does besides the SDK it is handed comes through ports (createTeardownApply, below): `wait` - the waits of a
// process flow's or a business rule's delete: a re-send after a lost transaction, and a flow's poll after a transport failure, each `wait.wait(ms)` - and
// `state`, the ports this workspace's page-ownership records are read and written through (engine/state/page-ownership-records.js).
// Whether a run's SDK guards its deletes is the caller's to say (handlersFor(guarded)): the answer is the mark the compat SDK sets on
// itself (engine/transport/push-result.js guardedDeletesOf), which only the engine root composes, so the binding reads it and hands the
// answer in, as engine/native-views.js does with its `sdkFacts.guardedDeletes`.

const { requestClientOf } = require('../transport/dataverse-requests.js'); // the engine's Dataverse requests, as the SDK's own request call
const { serviceCodeOf, answeredErrorOf } = require('../transport/retry-policy.js');
const { FOREIGN_BAR_REASON } = require('../features/commands/bar-scope.js');
const { guardedDeleteStep, guardedListing, guardedRoleListing, settleRoleRows, readRoleInventory, roleUseOf, refusalParts, keptRowsError, resolveUnprovenError, stepFailedError, stoppedLabel } = require('./delete-outcomes.js');
const runGuard = require('./run-guard.js');
const { recordDeferredResetPublish, settleDeferredResetPublishes, resetTap } = require('./reset-publishes.js');
const { partialEnrichment } = require('../features/views/default-view-enrichment.js');
const { dashboardsInSolution, findDashboardsByName, findPinnedDashboard } = require('../features/dashboards/dashboard-lookup.js');
const { resolveExistingFormId } = require('../features/forms/form-lookup.js');
const { resolveRoleBusinessUnit, roleBuClause } = require('../features/security/role-lookup.js');
const { bpfFilter } = require('../features/process-flows/bpf-def.js');
// From the engine contract directly: host/app-spec.js re-exports these unchanged and binds host facts only to validateAppSpec.
const { SDK_ROLE_MARKER } = require('../contract/app-spec.js');
const { savedPageRows, collectionRows } = require('../managed/app-components.js');
const { isRestrictedSolution } = require('../managed/system-solutions.js');
const { readSystemFormRootPresence } = require('../managed/systemform-published.js');
const { unreadableAnswer } = require('../transport/collection-answers.js');
const { assertPageDeletionSafe, pageDeletionReferences } = require('../features/forms/page-reference-guard.js');
const { resolvePageCandidates, dryRunFormBlockers, previewLines, headingOf } = require('./page-preview.js');
const { ownedPageReaders, presentFailure } = require('./preview.js');
const { planTeardown, HELD_BY } = require('./plan.js');
const { preflightTeardown, refusedLines, flowNote, pagesRead, NOTHING_READ } = require('./preflight.js');
const { errMsg } = require('../support/err-msg.js');
const { createPageOwnershipRecords } = require('../state/page-ownership-records.js');
const { takePorts } = require('../support/required-ports.js');
const { danglingSitemapOf, deleteAppWithoutSitemap } = require('../features/app/app-sitemap-dangling.js');
const { flowEnds } = require('./flow-ends.js');
const { MANAGED_RISK, MANAGED_SOLUTION, checkedAppId, checkedApps } = require('./preflight.js'); const { lookedAt, LOOKED_AGAIN, stillOf } = require('./ownership.js');
const { guardedHandlers, tableProvenGone, goneTables, findStep, stillGone, foundAfterAll, pinnedFormGone } = require('./guarded.js');
const { lastForms: lastFormsOf } = require('./last-forms.js');
const { takeLookupOffStockViews, resetHolds } = require('./stock-view-lookup.js');
const [deleteRuleRow, switchRuleOff] = ['deleteRuleRow', 'switchRuleOff'].map((name) => (...args) => require('./rule-delete.js')[name](...args)); // only a teardown with a business rule loads it

// OData v4 string-literal escaping lives in ./odata.js. `odataStr` is kept as a backward-compatible
// alias because it is part of this module's exported (and unit-tested) surface.
const { odataLit, odataFilterLiteral } = require('../contract/odata.js');
const { diagnosticText } = require('../contract/token-shapes.js'); const { familiesOf } = require('../support/sdk-families.js');
const odataStr = odataLit;


// The HTTP status of the answer an SDK error carries (its ConnectionError keeps it as `statusCode`), or 0 for an SDK check that failed before any request was sent, such as a lookup that found nothing.
function httpStatus(err) {
  if (err && err.code === 'CONNECTION_ERROR') return err.statusCode || 0; // at 0 no answer proves anything: a status beneath it is no answer's (transport/governed-answer.js, the rule)
  return (err && (err.statusCode || err.status || (err.cause && (err.cause.statusCode || err.cause.status)))) || 0;
}

// Detect if an SDK error is a "not found" (404-like) - used to treat already-gone artifacts
// as skips rather than failures. The SDK throws typed errors with status codes.
function isNotFound(err) {
  if (!err) return false;
  if (httpStatus(err) === 404) return true;
  const msg = String((err && err.message) || '').toLowerCase();
  // "...but 0 were found" is Dataverse's signal that the record targeted for delete (e.g. a
  // RelationshipDefinitions metadata id that no longer resolves - already cascaded away) does not
  // exist; treat it as already-gone. Only zero counts (">1 were found" is a genuine ambiguity error).
  return /not found|does not exist|could not find|but 0 were found/.test(msg);
}

// Detect a system/managed artifact that Dataverse refuses to delete (e.g. the auto-generated
// "Active <Entity>" view whose name a spec view may reuse). It is not ours to remove, so a
// teardown skips it instead of failing - the same best-effort spirit as isNotFound. Deliberately
// NARROW: it must NOT match a dependency block ("...cannot be deleted because it is referenced by
// N other components"), which is a genuine leftover the teardown must surface, not swallow.
// Dataverse refused a delete because another component still references the record:
// "The <entity>(<id>) component cannot be deleted because it is referenced by N other components."
// For MOST kinds that is a genuine leftover the teardown must surface. For a generative page it is
// the correct, expected answer - the page belongs to whoever still points at it - so only handlers
// that opt in via `tolerateDependencyBlock` treat it as a skip.
function isDependencyBlocked(err) {
  if (!err) return false;
  const msg = String((err && err.message) || '').toLowerCase();
  return /cannot be deleted because it is referenced by/.test(msg) || /referenced by \d+ other component/.test(msg);
}

function isUndeletable(err) {
  if (!err) return false;
  const msg = String((err && err.message) || '').toLowerCase();
  if (/referenced by/.test(msg)) return false; // dependency block - a real failure, not a system artifact
  return /system-defined|system managed|system-managed/.test(msg);
}

// The answer a business process flow's delete is sent again for: HTTP 500 "There is no active transaction", the platform saying that the delete's own transaction was already
// gone when it tried to carry on - "usually caused by custom plug-ins that ignore errors from service calls and continue processing". Seen live once, in a teardown whose
// flow delete answered it (after 3 s) and which then stopped, with the flow's table, the global choice and the solution kept; running the same teardown again deleted everything.
// The body is the platform's usual OData error, whose code is the documented TransactionNotStarted (the table lists that code with the words "Transaction not started."; the words
// above are what the platform sends for it):
//   {"error":{"code":"0x80040251","message":"There is no active transaction. This error is usually caused by custom plug-ins that ignore errors from service calls and continue processing."}}
// https://learn.microsoft.com/power-apps/developer/data-platform/reference/web-service-error-codes
// The live log kept only the message, so the pairing of code and message is not itself captured: the answer is matched by its CODE when its body carries one (any other code is
// another failure, whatever its words), and by its words only when the body carries no code. Only a 500 counts, and only this step and a rule's (rule-delete.js) re-send it; the HTTP client sends a record delete once on a 500
// (its concurrent-delete guard), so the re-send is the teardown's.
const LOST_TRANSACTION_CODE = '0x80040251';
const LOST_TRANSACTION_WORDS = /^\s*There is no active transaction\b/i;
// At most this many re-sends, 1 s / 2 s / 4 s apart (the schedule the HTTP client uses for a deadlock victim).
const LOST_TRANSACTION_RESENDS = 3;
function isLostTransactionAnswer(err) {
  if (httpStatus(err) !== 500) return false;
  const answered = answeredErrorOf(err);
  if (!answered) return false;
  const code = serviceCodeOf(err);
  if (code !== null) return code === LOST_TRANSACTION_CODE;
  return typeof answered.message === 'string' && LOST_TRANSACTION_WORDS.test(answered.message);
}
// A re-sent delete is safe here: the platform ANSWERED, so the first delete is not still running to race the second (the hazard the client's no-re-send rule is for), and one that did
// commit before the answer is answered 404 by the re-send, which deleteStep reads as a flow already gone (tolerateNotFound).
async function deleteFlowResendingLostTransaction(sdk, item, wait) {
  for (let resend = 0; ; resend++) {
    try {
      return await sdk.deleteRecord('workflow', item.id);
    } catch (e) {
      if (resend >= LOST_TRANSACTION_RESENDS || !isLostTransactionAnswer(e)) throw e;
      await wait.wait(1000 * 2 ** resend);
    }
  }
}

const { isRefusal, switchOff, flowLeft, flowUnknown } = flowEnds({ httpStatus, isNotFound }); // what becomes of a flow whose delete did not go through

// The refusal of a form delete that would leave its table with no active Main form: HTTP 400, whose body is
//   {"error":{"code":"0x8004F661","message":"This operation can\u2019t be completed. You must have at least one active Main form."}}
// (the apostrophe is U+2019; the SDK words the error `HTTP 400 from https://contoso.crm.dynamics.com/api/data/v9.0/systemforms(<formid>): <message>` and keeps the body in `cause`).
// The code is the platform's FallbackFormDeactivation:
//   https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/web-service-error-codes
// A table the build created holds only its default Main form, which the build owns, so the explicit delete of that form is refused; the table's own delete, a few steps later,
// removes the form with it. The refusal is recognised by its status and its CODE only, never by its words: the message is localized, and a validation rule or plug-in can quote
// the same words under another code, which is another failure. A body with no code, or another code - including the related FallbackFormDeletion (0x8004F654), which is out of scope -
// stays the failure it is. serviceCodeOf returns the code lower-cased.
const LAST_MAIN_FORM_CODE = '0x8004f661';
function isLastMainFormRefusal(err) {
  return httpStatus(err) === 400 && serviceCodeOf(err) === LAST_MAIN_FORM_CODE;
}

// The refusal of a delete while other components still depend on the row: HTTP 400, whose body is
//   {"error":{"code":"0x8004f01f","message":"The SystemForm(<id>) component cannot be deleted because it is referenced by 1 other components. For a list of referenced components, use the RetrieveDependenciesForDeleteRequest."}}
// The code is the platform's CannotDeleteInUseComponent (same list as above). Recognised by status and CODE only, as the refusal above: the
// words are localized, and the code alone says nothing of WHICH components still depend on the row - the guarded dashboard handler asks that
// (engine/teardown/guarded.js), and only after this refusal.
const IN_USE_CODE = '0x8004f01f';
function isInUseRefusal(err) {
  return httpStatus(err) === 400 && serviceCodeOf(err) === IN_USE_CODE;
}

// The refusal of the delete of a view that came with its table ("Active Tickets"), which a build adopts when a view of the spec has its name. HTTP 400, whose body is
//   {"error":{"code":"0x8004022f","message":"System-defined views cannot be deleted."}}
// (measured live). The view is the table's: it goes with the table, or stays with it. Recognised by status and CODE only, as above.
const STOCK_VIEW_CODE = '0x8004022f';
function isStockViewRefusal(err) {
  return httpStatus(err) === 400 && serviceCodeOf(err) === STOCK_VIEW_CODE;
}

// Marks an error FAIL-CLOSED: what the step could not prove is itself the failure, so deleteStep passes it on before any of its shortcuts. Those read
// an error's WORDS and status - "not found", "referenced by", "system-managed", a 404 - and the words of such an error can be a maker's (an app named
// "System Managed Ops") or a proxy's ("Resource not found for the segment ..."): read as a shortcut, it turned the refusal of a live app into an
// undeletable skip or a confirmed delete, and the steps that depend on the app ran. The resolve step honours the same marker.
function failClosed(err) {
  if (err && typeof err === 'object') {
    err.failClosed = true;
    return err;
  }
  return Object.assign(new Error(String(err)), { failClosed: true });
}

// Solution component type codes used when reporting what still references a relationship.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/dependency
const DEPENDENT_COMPONENT_LABELS = { 1: 'table', 2: 'column', 10: 'relationship', 26: 'view', 59: 'chart', 60: 'form' };

// Turn a blocked relationship delete into something an operator can act on.
//
// Dataverse refuses with a COUNT and no identities, e.g.:
//   "The EntityRelationship(cc5fe264-...) component cannot be deleted because it is referenced by 2
//    other components. For a list of referenced components, use the RetrieveDependenciesForDeleteRequest."
// That is a dead end for anyone who now has to find those components by hand, so take the platform's
// own advice and resolve them. LIVE-MEASURED on a self-referencing 1:N left on a RETAINED
// (`existing: true`) table: the blocker was a single componenttype 60 (SystemForm) row - the main
// form the build authored, which this teardown could not plan because the spec no longer declares it.
//
// Best-effort and fail-quiet by design: this is diagnostics layered on top of a failure that is
// already being reported, so any problem here returns null and the caller rethrows the platform's
// original error unchanged. A diagnostic must never replace a real error with a worse one.
async function describeBlockingDependencies(sdk, schemaName) {
  const client = requestClientOf(sdk);
  if (!client || typeof client.get !== 'function') return null;
  try {
    const rel = await client.get(`/RelationshipDefinitions?$select=MetadataId&$filter=SchemaName eq ${odataFilterLiteral(schemaName, { preserveSpelling: true })}`);
    const metadataId = rel && rel.body && Array.isArray(rel.body.value) && rel.body.value[0] && rel.body.value[0].MetadataId;
    if (!metadataId) return null;
    // ComponentType 10 = EntityRelationship, matching the component named in the platform's message.
    const deps = await client.get(`/RetrieveDependenciesForDelete(ObjectId=${metadataId},ComponentType=10)`);
    const rows = (deps && deps.body && Array.isArray(deps.body.value)) ? deps.body.value : [];
    const parts = [];
    for (const r of rows) {
      const type = Number(r && r.dependentcomponenttype);
      const id = r && r.dependentcomponentobjectid;
      if (!id) continue;
      const label = DEPENDENT_COMPONENT_LABELS[type] || `component type ${type}`;
      // Only forms are name-resolved: they are the blocker this path actually hits, and a name is
      // what makes the message actionable ("Self Ref Acct Form", not a bare GUID).
      let name = null;
      if (type === 60) {
        try {
          const f = await client.get(`/systemforms(${id})?$select=name`);
          name = (f && f.body && f.body.name) || null;
        } catch { /* a name is a nicety - fall back to the id */ }
      }
      parts.push(name ? `${label} "${name}" (${id})` : `${label} ${id}`);
    }
    return parts.length ? parts.join(', ') : null;
  } catch {
    return null;
  }
}

// The handlers a run with a guarded SDK uses in place of the kinds above (engine/teardown/guarded.js): each kind's own handler with
// `guarded: true` and a delete that holds the row first; every other kind, and every kind on an SDK that is not guarded, is the handler
// above. Which kinds are guarded is engine/teardown/run-guard.js GUARDED_KINDS (the engine's preview plans by the same list). A literal
// table, so the effect scan (tests/helpers/teardown-effects.js) reads it as a guarded region, as KIND_HANDLERS.
const GUARDED_HANDLERS = { ...guardedHandlers({ isNotFound, isLastMainFormRefusal, isInUseRefusal }) };

// Delete the resolved artifacts for one plan step via SDK methods. Returns `{ deletedIds,
// skippedIds, skipped }` - artifacts that exist but were not removed, surfaced so a destructive run
// is auditable rather than silently reporting "(0 deleted)". `skipped` carries a REASON per id
// because the two cases mean opposite things to an operator:
//
//   - `undeletable`  - a system/managed artifact that can never be removed. Nothing to act on.
//   - `referenced`   - the platform refused because something else still points at it. The record
//                      is perfectly deletable once that consumer releases it; for a generative page
//                      this is the CORRECT, expected outcome, not a defect.
//
// Reporting both as "undeletable" would send an operator hunting a platform problem that isn't
// there. `skippedIds` is retained as the union of both for callers that only need the count.
// A third reason, `failed` (with a `detail`), is a removal the handler tolerates (`tolerateFailure`).
// A not-found error counts as already-gone. Throws only on a genuine failure - and on any error marked `failClosed`, before reading it at all.
//
// A removal that looks for its artifact itself answers whether there was one: the handler's `foundNothing(outcome)` says so (aiSummary: the SDK's `{ removed: false }`), and that id is
// answered in `absentIds`. It is neither deleted nor skipped - nothing was there - and runTeardown reports it as a step that found nothing, like one whose resolver finds none.
// So is a tolerated not-found the handler's `absentOnNotFound(err, item)` reads as "nothing was there" (a relationship the SDK's lookup did not find, a table its read did not list,
// a global choice): a teardown run again used to report each of those `(1 deleted)`.
// `run` is the step's place in its run: { guard (engine/teardown/run-guard.js - every send goes through it, and its map of handled ids is
// consulted by every handler), kind, label, afterDelete(item, verdict) (a guarded step's per-row evidence), acknowledged (the ids whose
// delete the service acknowledged are added to it), busy: { wait, inRun, still } (see busy.js; without it nothing is sent again) }. Without one - a single step on its own - the step has a guard of its own.
async function deleteStep(sdk, handler, items, ctx, run = {}) {
  const guard = run.guard || runGuard.createRunGuard();
  const send = (item) => guard.effect('delete', () => handler.del(sdk, item, ctx));
  const confirmAbsent = typeof handler.confirmAbsent === 'function' ? (item) => {
    const absent = guard.effect('read', () => handler.confirmAbsent(sdk, item));
    return runGuard.isStopped(absent) ? false : absent; // a read the guard did not make proves nothing
  } : null;
  // A conditional handler's answers follow their own total, fail-closed rules, none of the shortcuts below (engine/teardown/delete-outcomes.js); its row is "referenced"
  // only on the platform's own dependency refusal - a 400 that says it is referenced by N other components - and "stock-view" only on the platform's own code for a view that came with its table; no words make it "undeletable".
  if (handler.guarded === true) {
    return guardedDeleteStep(items, {
      handled: guard.handled, keyOf: (id) => guard.keyOf(run.kind, id), del: send, receipt: handler.receipt, confirmAbsent, statusOf: httpStatus, notFoundOf: isNotFound, trustWords: handler.trustWords,
      ownReading: (err) => (run.kind === 'view' && isStockViewRefusal(err) ? 'stock-view' : handler.tolerateDependencyBlock && httpStatus(err) === 400 && /cannot be deleted because it is referenced by \d+ other component/i.test(errMsg(err)) ? 'referenced' : null),
      // Only a handler that can prove the refusal means "another app still uses it" (the guarded dashboard's keptShared) answers here; its
      // read is an effect like any other, and it answers false at once for every other error, so no other answer waits for anything more.
      sharedUse: typeof handler.keptShared === 'function' ? (err, item) => {
        const shared = guard.effect('read', () => handler.keptShared(sdk, item, err));
        return runGuard.isStopped(shared) ? false : shared;
      } : undefined,
      stop: (entries) => guard.stop(entries.map((s) => ({ step: run.label, id: s.id === undefined ? null : s.id, outcome: s.reason, cause: s.cause }))),
      afterDelete: run.afterDelete, passOn: (err) => !!(err && err.lastMainFormRefusal), // the run settles that refusal (settleDeferredForms)
    });
  }
  const deletedIds = [];
  const absentIds = [];
  const skipped = [];
  const handledIds = [];
  // With no kind guarded the run is today's, where a repeated id is sent again (and its not-found tolerated); once any kind is guarded, an id is sent once per run.
  const once = guard.guardedKinds.length > 0;
  for (const item of items) {
    const key = guard.keyOf(run.kind, item && item.id);
    if (once && key !== null && guard.handled.has(key)) { handledIds.push(item.id); continue; } // sent a delete earlier in this run: never a second one
    if (key !== null) guard.handled.set(key, 'sent');
    try {
      let outcome; // a delete that was refused because something else was changing the environment is sent again (busy.js)
      try { outcome = await send(item); } catch (refused) { if (!run.busy || httpStatus(refused) !== 429) throw refused; outcome = await require('./busy.js').sendAgain({ ...run.busy, refused, statusOf: httpStatus, send: () => send(item) }); }
      if (runGuard.isStopped(outcome)) break; // not sent: the run has stopped
      if (Array.isArray(run.acknowledged)) run.acknowledged.push(item.id);
      if (typeof handler.foundNothing === 'function' && handler.foundNothing(outcome)) absentIds.push(item.id);
      else deletedIds.push(item.id);
    } catch (err) {
      // A fail-closed error (failClosed, above) is passed on before every shortcut below: it says what could not be proven, and its words - a
      // maker's names, a proxy's "not found" - are not a verdict of the platform's on this row. For the app step, passing it on is what stops the
      // teardown before the steps that depend on the app (runTeardown).
      if (err && err.failClosed === true) throw err;
      if (handler.tolerateNotFound && isNotFound(err)) {
        // Table delete throws not-found even on success; treat as deleted - unless the handler can
        // tell that nothing was there when the step began (`absentOnNotFound`): then it is a step
        // that found nothing, reported "not found" and not counted as a deletion. Still a success.
        if (typeof handler.absentOnNotFound === 'function' && handler.absentOnNotFound(err, item)) absentIds.push(item.id);
        else deletedIds.push(item.id);
        continue;
      }
      if (isNotFound(err)) {
        // Already gone (e.g. cascade) - tolerate.
        //
        // EXCEPT where the handler can check. For a dependency ROOT a 404 is ambiguous: it means
        // "already gone" OR "the atomic changeset rolled back and the record is still live", and
        // treating the second as a delete let teardown strip an app that still existed. A handler
        // exposing `confirmAbsent` gets to ask the platform instead of inferring.
        if (typeof handler.confirmAbsent === 'function' && !(await confirmAbsent(item))) {
          throw err;
        }
        deletedIds.push(item.id);
        continue;
      }
      if (handler.tolerateDependencyBlock && isDependencyBlocked(err)) {
        // The platform refused because something else still references this record. For a
        // generative page that is the CORRECT outcome, not a leftover: the page belongs to whoever
        // still points at it, and Dataverse is the authority on that (live-measured - saving an app
        // that surfaces a page creates the dependency, published or not). Recorded as `referenced`
        // rather than `undeletable` so the run stays auditable AND the operator is told the truth:
        // nothing is broken, someone else is still using it.
        skipped.push({ id: item.id, reason: 'referenced' });
        continue;
      }
      if (isUndeletable(err)) {
        // A system/managed artifact (e.g. an auto-generated "Active <Entity>" view that shares
        // the spec view's name) - not ours to remove. Record it as skipped without failing.
        skipped.push({ id: item.id, reason: 'undeletable' });
        continue;
      }
      if (typeof handler.tolerateFailure === 'function') {
        // A step that is best-effort by design (aiSummary): not a failure of the teardown, and not a deletion either. The reason is the handler's words.
        skipped.push({ id: item.id, reason: 'failed', detail: handler.tolerateFailure(err) });
        continue;
      }
      throw err;
    }
  }
  return { deletedIds, absentIds, skippedIds: skipped.map((s) => s.id), skipped, ...(handledIds.length ? { handledIds } : {}) };
}

// The parts of a step's line besides its deletions, each skip reason in its own words. "undeletable" tells an operator there is nothing
// to do; "still referenced" tells them another consumer holds it - a different situation with a different (possibly no) follow-up.
function stepParts(keptLabels, skipped, handledIds, notAttemptedIds) {
  const referenced = skipped.filter((s) => s.reason === 'referenced').length;
  const undeletable = skipped.filter((s) => s.reason === 'undeletable').length;
  const stockViews = skipped.filter((s) => s.reason === 'stock-view').length;
  const notRemoved = skipped.filter((s) => s.reason === 'failed');
  const parts = [];
  if (keptLabels.length) parts.push(`${keptLabels.length} kept: ${keptLabels.join('; ')}`);
  if (undeletable) parts.push(`${undeletable} undeletable`);
  if (stockViews) parts.push(`${stockViews} left to its table: the view came with the table, and goes or stays with it`);
  if (referenced) parts.push(`${referenced} still referenced`);
  if (notRemoved.length) parts.push(`${notRemoved.length} not removed: ${notRemoved.map((s) => s.detail).join('; ')}`);
  parts.push(...refusalParts(skipped));
  for (const [count, word] of [[handledIds.length, 'already handled'], [notAttemptedIds.length, 'not attempted']]) if (count) parts.push(`${count} ${word}`);
  return parts;
}

// A plan refused before anything was sent (run-guard.js planFor): the refused step is kept as unresolved and every other step is not
// attempted, in the preview and the apply alike - no read, no send.
function refusedPlan(plan, refusal, apply, emit, holder) {
  const at = refusal.survivorRows[0].step;
  const labels = plan.map((p) => (p.label === at ? refusal.label : stoppedLabel(p.label, at)));
  labels.forEach((label, i) => emit({ phase: plan[i].phase, status: 'skip', skip: plan[i].label === at ? refusal.keptRows : 'not-attempted', label, n: i + 1, total: plan.length }));
  const errors = [{ step: at, message: errMsg(refusal) }];
  holder.result = apply ? { ok: false, dryRun: false, deleted: {}, skipped: labels, errors } : { ok: false, dryRun: true, plan: labels, errors };
  return holder.result;
}

// The handlers and the step loop over the ports they need (see the head of this file). `ports`: { wait: { wait(ms) }, state: the
// ports of engine/state/page-ownership-records.js - files, url, redact (hash optional) }. Checked before anything is made: a host that
// composes this wrongly fails at once, by name (engine/support/required-ports.js). Each port and method is read once, here (takePorts):
// a port read again later could be gone after the first delete was sent.
function createTeardownApply(ports) {
  const { wait, state } = takePorts('createTeardownApply', ports, { wait: ['wait'], state: [] });
  const { files, url, redact } = takePorts('createTeardownApply', state, {
    files: ['resolve', 'safeDir', 'join', 'readText', 'appSource', 'lstat', 'readdir', 'unlink', 'writeAtomic'], url: ['parse'], redact: ['text'],
  });
  // The optional SHA-256 port, read once too; the records call its function unbound, as engine/state/hashing.js always has.
  const hashPort = state.hash;
  const sha256Hex = hashPort ? hashPort.sha256Hex : undefined;
  const records = Object.freeze({ files, url, redact, ...(typeof sha256Hex === 'function' ? { hash: Object.freeze({ sha256Hex }) } : {}) });
  const { readPageOwnership, readPendingCreations, recordPageTeardown, completePageDeletions, completePendingCreations } = createPageOwnershipRecords(records);

  // Per-kind resolve (id lookup via sdk.resolveArtifact) + delete handlers via SDK methods.
  // `resolve` returns the concrete artifacts to delete ([] when nothing matches - already gone /
  // never built). `del` deletes one. A not-found error on delete is tolerated as "already gone"
  // (e.g. a flyout appaction cascade removes its child buttons) - except for tables, whose
  // deleteTable throws a not-found error even on success, so we use isNotFound to treat it as gone.
  // Whether such a tolerated not-found is reported as a deletion or as "not found" is the handler's
  // `absentOnNotFound(err, item)` (see deleteStep): only a kind that knows nothing was there says so.
  const KIND_HANDLERS = {
    app: {
      async resolve(sdk, target) {
        // The find the SDK's own resolveArtifact sends, with one column more, as the solution step has it: only an app that was asked about before the first
        // step (`checked`, preflight.js) and still reads as unmanaged is deleted. Anything else ends the run here, before its first delete.
        // Whatever goes wrong here is no "not there", in whatever words it says it (`failClosed`).
        try {
          const client = requestClientOf(sdk);
          let rows = await collectionRows(client, `/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,name,appmoduleidunique,ismanaged&$filter=uniquename eq ${odataFilterLiteral(target.uniqueName)}&$top=1`, `app '${target.uniqueName}'`);
          if (!rows.length && target.checked && target.checked.size) rows = await checkedApps(client, target);
          // `uniqueName` is carried so `confirmAbsent` below can say which app it asks for.
          return rows.map((row) => ({ id: checkedAppId(row, target), name: row.name, appModuleIdUnique: row.appmoduleidunique, uniqueName: target.uniqueName }));
        } catch (error) { throw failClosed(error); }
      },
      // Is the app REALLY gone? A 404 from the delete is not proof: the SDK also surfaces 404 when
      // the ATOMIC app+sitemap changeset is ROLLED BACK by the platform, and the app is still there.
      // deleteStep used to record that as a successful delete, so the abort never fired and dependent
      // teardown stripped a LIVE app while reporting ok:true. Asking the platform is authoritative;
      // inferring absence from an error code is not. A read failure returns false (fail closed) -
      // "cannot prove it is gone" must not license deleting everything it renders.
      async confirmAbsent(sdk, item) {
        try { return (await checkedApps(requestClientOf(sdk), { uniqueName: item.uniqueName, checked: [item.id] })).length === 0; } catch { return false; }
      },
      // deleteAppCascade fail-fast-deletes the app module together with its sitemap (atomically), and
      // returns a structured { success, deleted, failures, retained } result (older vendored bundles
      // returned void). It deliberately does NOT delete the app's generative pages - a `uxagentproject`
      // is referenced by an app, not owned by one, so it reports them in `retained` and the owner
      // decides. The `genpage` step that follows is that decision: it deletes the pages
      // proven for THIS app before its sitemap was removed, skipping any another app still references.
      //
      // The app record itself is gone once this resolves, but a cleanup step can still fail - which the
      // old void contract swallowed, silently leaving orphaned rows while teardown reported a clean
      // delete. Surface any GENUINE failure so the run reports ok=false with the exact leftovers. A
      // not-found failure means the row already cascaded away (not a leftover), so it is tolerated -
      // the same best-effort spirit as the step-level isNotFound handling in deleteStep.
      async del(sdk, item, ctx) {
        let result;
        try {
          result = await sdk.deleteAppCascade(item.id, item.appModuleIdUnique);
        } catch (err) {
          // The one refusal a run again can never get past: the app's SiteMap component names a sitemap that is gone (a teardown, before 2.18.0, of another
          // app that shared it can leave an app so). The app is deleted on its own only once engine/features/app/app-sitemap-dangling.js has proven that sitemap gone with
          // reads of its own; otherwise it refuses, finally and without asking for a retry. Whatever it throws is fail-closed, so deleteStep can never read
          // it as a row that is already gone or an artifact that cannot be deleted. Its note - the app went without its sitemap - is a warning, said once.
          const dangling = danglingSitemapOf(err, item.id);
          if (dangling) {
            let outcome;
            try {
              outcome = await deleteAppWithoutSitemap(requestClientOf(sdk), { appId: item.id, appName: item.name, sitemapId: dangling.sitemapId, refused: err });
            } catch (refusedHere) {
              throw failClosed(refusedHere);
            }
            if (ctx && Array.isArray(ctx.warnings)) ctx.warnings.push(outcome.warning);
            if (ctx && typeof ctx.warn === 'function') ctx.warn(outcome.warning);
            return;
          }
          // A rejection does not mean the app survived. The SDK's deleteAppCascade runs the remote
          // cascade and THEN tidies its local workspace copy (`workspace.readArtifact`/`deleteArtifact`),
          // so a failure in that local step arrives after the app is already gone - and reading it as
          // "not deleted" abandoned every dependent step while reporting a deleted app as still there.
          // The PLATFORM decides, not the exception: if the app row is gone the delete happened, so the
          // dependents must go too (`appDeleted`, as for a cascade-cleanup failure below). It stays an
          // error, because what failed after the delete cannot be known from here. A 404 is left to
          // deleteStep, which asks the same question and treats a confirmed absence as a clean delete.
          if (isNotFound(err) || !(await KIND_HANDLERS.app.confirmAbsent(sdk, item))) throw err;
          const e = new Error(`app "${item.name}" was deleted, but the delete call then failed: ${errMsg(err)} \u2014 its dependents are torn down anyway`);
          e.cause = err;
          e.appDeleted = true;
          throw e;
        }
        const failures = (result && Array.isArray(result.failures) ? result.failures : []).filter(
          (f) => !isNotFound(f && f.error)
        );
        if (failures.length) {
          const detail = failures
            .map((f) => `${f.operation} ${f.type}${f.id ? ` ${f.id}` : ''}: ${errMsg(f.error)}`)
            .join('; ');
          const err = new Error(
            `app "${item.name}" deleted, but ${failures.length} cascade cleanup step(s) failed (orphaned rows remain): ${detail}`
          );
          // The app ROW is gone by this point - only a cleanup step failed. runTeardown keys its
          // abort on this flag: here the dependents MUST still be torn down, because stopping would
          // strand more orphans, not fewer. See #587 item 5.
          err.appDeleted = true;
          throw err;
        }
      },
    },
    // The manifest discovers page candidates; it does not prove they belong to this app.
    // Resolve them while this app's sitemap exists, requiring membership or a corroborated local
    // creation receipt. A local pre-delete record carries that verified set through retries.
    // Dataverse's dependency check is an additional safeguard:
    // saving an app that surfaces a page creates a real solution dependency, and DELETE on that page
    // returns 400 "component cannot be deleted because it is referenced by N other components" -
    // whether or not the app is published. The dependency clears only when the referencing sitemap is
    // removed AND published, or when the app+sitemap are deleted outright (which is what the step
    // before this one just did).
    //
    // That graph covers SITEMAP references only. A page embedded in a FORM through the
    // `MscrmControls.UxAgentControl` PCF is NOT tracked - a form was built with a page in its `RefId`,
    // saved and published, and the page still reported ZERO dependents and deleted with a 204. The form's
    // own required-components list names the PCF (component type 66) and never the page, because `RefId`
    // is an opaque `static="true" type="SingleLine.Text"` value the platform cannot know is a reference.
    // So before the app is deleted, runTeardown scans every form of every table in both layers
    // (page-reference-guard.js, assertPageDeletionSafe) and stops when a form embeds one of the pages or
    // cannot be read: nothing is deleted, and the app, the pages, the manifest and the solution are kept.
    // A dry run runs the same scan on the pages it would delete and names each form that stops it (dryRunFormBlockers).
    genpage: {
      // A page another app still references is a SKIP, not a failure - see isDependencyBlocked.
      tolerateDependencyBlock: true,
      // The resolution itself is the engine's (engine/teardown/page-preview.js), so the command line and the engine's preview find the same pages; the
      // command line hands it this workspace's page-ownership records, read from the disk at once. Not `async`: the engine's function is the promise,
      // so wrapping it adds no turn. A run handed the engine's checked readers (runTeardown's `opts.pageReaders`) resolves with those instead.
      resolve(sdk, target, pageReaders) {
        return resolvePageCandidates(sdk, target, pageReaders || {
          ownership: () => readPageOwnership(target.workspaceDir, target.appUnique, target.env),
          pendingCreations: () => readPendingCreations(target.workspaceDir, target.appUnique, target.env),
        });
      },
      // Is the page REALLY gone? A "not found" from the delete is not proof, for the reason the app handler gives above: deleteStep tolerates it as "already gone" unless the handler can check, and for a page that is still there that would consume
      // its creation receipt and its pending record - what a later teardown finds the page by - and leave the page, with its conversation messages, behind. The SDK sends this DELETE without `MSCRM.IncludeUnpublished`, and its own notes say a by-id request on a
      // page that was never published answers 404 without it. Measured live, the platform DELETED such a row instead (afterwards the saved layer no longer held it and its messages were gone), so this is
      // insurance against an answer the platform has not been seen to give, not a path known to be taken. The question goes to the SAVED layer - the layer `resolve` found the page in (see savedPageRows) - and
      // a read that fails answers "not proven": "cannot prove it is gone" must not license consuming a record that stands for a page that may still exist.
      async confirmAbsent(sdk, item) {
        try {
          const found = await savedPageRows(requestClientOf(sdk), [item.id], { label: 'the generative page' });
          return !found.has(String(item.id).toLowerCase());
        } catch {
          return false;
        }
      },
      // The page goes through the SDK's own delete (`deleteRemoteArtifact('genPage')`): the project row, whose `uxagentprojectfile`
      // children go with it - the uxagentproject_uxagentprojectfile_uxagentprojectid relationship is CascadeConfiguration
      // Delete=Cascade, verified end to end: one DELETE of a real page removed the project and all four of its file rows, none
      // orphaned - and then the conversation messages that point at the page, which do NOT cascade (the SDK measured one surviving the
      // delete of its page). A raw DELETE of the row, which this step used, left those behind.
      //
      // Deleting the files ourselves first would be actively DESTRUCTIVE. Dataverse tracks a
      // dependency on the PROJECT row (component type 10372) but NOT on its files (10373):
      // measured on pages that an app sitemap references, the project reports 1 dependent and its
      // DELETE is refused, while every one of its files reports ZERO dependents and would delete
      // cleanly. So a files-first order would strip the content out of a page the platform is about
      // to refuse to delete, leaving the app that still references it pointing at an empty shell -
      // exactly the data loss this step exists to avoid. The SDK deletes the row first and the
      // history only after it, so a page the platform refuses (HTTP 400, "referenced by N other components") loses nothing,
      // and the platform decides.
      async del(sdk, item, ctx) {
        try {
          await sdk.deleteRemoteArtifact('genPage', item.id);
        } catch (err) {
          // The page IS deleted; only part of its conversation history could not be removed, and nothing points at those rows any more - a
          // re-run finds no page and cannot retry them. So it is a warning that names them (the SDK's message lists their ids), not a failed
          // step, which would keep the manifest and the solution for a re-run that has nothing left to do.
          if (!(err && err.code === 'GENPAGE_HISTORY_NOT_DELETED')) throw err;
          const message = `page ${item.id} was deleted, but its conversation history was not fully removed: ${errMsg(err)}`;
          if (ctx && Array.isArray(ctx.warnings)) ctx.warnings.push(message);
          if (ctx && typeof ctx.warn === 'function') ctx.warn(message);
        }
      },
    },
    dashboard: {
      async resolve(sdk, target) {
        // The name lookup fails closed like the membership read below. runTeardown reads an error that says
        // "not found" - a failed paginated read, a proxy's 404 - as an empty resolution, so the dashboard was
        // reported absent and the solution, the only thing a re-run can ask about ownership, then deleted.
        //
        // A downloaded spec also pins the dashboard it was read from (dashboards[].dashboardId), which the
        // build and verify resolve BEFORE the name - so when the pin resolves it is the only candidate here
        // too. Adding it to the name matches instead would also take a dashboard that has since been given
        // the old name. It still has to pass the solution-membership rule below. When the pin resolves to
        // nothing (a spec downloaded from another environment), the name decides, as it does for the build.
        // The pin lookup fails closed like the name lookup.
        let pinned = null;
        if (target.dashboardId) {
          try {
            pinned = await findPinnedDashboard(sdk, target.dashboardId);
          } catch (err) {
            const e = new Error(`could not look up the dashboard pinned as '${target.name}' (${errMsg(err)}) \u2014 none is deleted; re-run the teardown`);
            e.failClosed = true;
            throw e;
          }
        }
        let items;
        if (pinned) {
          items = [pinned];
        } else {
          try {
            items = await findDashboardsByName(sdk, target.name);
          } catch (err) {
            const e = new Error(`could not look up dashboards named '${target.name}' (${errMsg(err)}) \u2014 none is deleted; re-run the teardown`);
            e.failClosed = true;
            throw e;
          }
        }
        if (!items.length) return [];
        // Found by NAME, and Dataverse neither keeps names unique nor compares them exactly (it ignores
        // case, most accents and trailing spaces), so a match may be another app's dashboard - deleting
        // every match took those with it. The app's own are the ones its solution holds (every dashboard
        // the build creates is added to it), so only those are deleted. With no real solution to ask -
        // the built-in container a download may leave, or a named solution already gone - nothing proves
        // a match is this app's, and none is deleted: an orphaned dashboard is recoverable; another app's
        // deleted one is not. (runTeardown keeps the solution while an earlier step failed, so a re-run
        // still has it to ask.)
        let members;
        try {
          members = await dashboardsInSolution(sdk, target.solutionUniqueName, items.map((x) => x.id));
        } catch (err) {
          // A FAILED step, not a skip. A skip leaves `result.errors` empty, so runTeardown went on to delete
          // the solution - the only thing a re-run can ask to tell this app's dashboards from same-named
          // ones - and every later run then kept them for good. As a failure, the solution is kept and a
          // re-run asks again. `failClosed` stops runTeardown's not-found shortcut from turning this back
          // into an empty resolution when the read error happens to say "not found" (a proxy's 404).
          const e = new Error(`could not read solution '${target.solutionUniqueName}' to tell whether a dashboard named '${target.name}' is this app's (${errMsg(err)}) \u2014 none is deleted; re-run the teardown`);
          e.failClosed = true;
          throw e;
        }
        const bare = (g) => String(g == null ? '' : g).replace(/[{}]/g, '').toLowerCase();
        if (members) {
          const ours = items.filter((x) => members.has(bare(x.id)));
          if (!ours.length) {
            return { items: [], skipReason: `${items.length} dashboard(s) match the name '${target.name}', but none is in this app's solution '${target.solutionUniqueName}' \u2014 not created by this build, so none is deleted` };
          }
          return ours.map((x) => ({ id: x.id, name: x.name }));
        }
        // The spec names a real solution that no longer exists - a re-run after a completed teardown, or
        // a build that never got that far. Every dashboard this build created was in it, so a name match
        // now can only be proven to be somebody else's, not this app's.
        if (target.solutionUniqueName && !isRestrictedSolution(target.solutionUniqueName)) {
          return { items: [], skipReason: `solution '${target.solutionUniqueName}' no longer exists, so nothing proves a dashboard named '${target.name}' is this app's \u2014 none is deleted` };
        }
        // No real solution at all: a built-in container (Default - what a download leaves when it cannot
        // tell which solution owns the app - Active or Basic) holds every unmanaged dashboard, so it
        // proves nothing. A lone match used to be deleted here, and a re-run after this app's own was
        // gone then deleted another app's namesake. Kept instead, as a download keeps a table whose
        // ownership it cannot prove (`existing: true`).
        const container = target.solutionUniqueName ? `this spec's solution '${target.solutionUniqueName}' is a built-in container that holds every dashboard` : 'this spec names no solution';
        return { items: [], skipReason: `${container}, so nothing proves a dashboard named '${target.name}' is this app's \u2014 none is deleted; remove it in Maker if it is` };
      },
      del: (sdk, item) => sdk.deleteRemoteArtifact('dashboard', item.id),
    },
    role: {
      // Persona security role. There is no resolveArtifact('role'), and deleteSecurityRole takes a role
      // id (not a name) and does NOT re-check ownership - so resolve queries the roles table by the SAME
      // (name, business-unit) identity the SDK created it under and returns ONLY rows the SDK authored
      // (SEC-1: the ownership marker on the description, unmanaged). Scoping by BU is load-bearing: a
      // name-only query would match - and deletion would then remove - a same-named SDK role in a DIFFERENT
      // business unit that belongs to another app (cross-BU data loss). A hand-built or managed role that
      // merely shares the persona name is left untouched.
      async resolve(sdk, target) {
        if (typeof familiesOf(sdk).records.queryRecords !== 'function' || typeof sdk.deleteSecurityRole !== 'function') { if (this.guarded === true) throw new Error('this connection cannot read or delete security roles'); return []; }
        let bu;
        try {
          // Scope to the persona's business unit (explicit, else the org root BU the SDK defaults to). This
          // is a DESTRUCTIVE op, so if the BU can't be resolved we FAIL CLOSED and delete nothing - a
          // name-only fallback could delete a same-named SDK role in another BU that belongs to another app.
          bu = await resolveRoleBusinessUnit((e, o) => familiesOf(sdk).records.queryRecords(e, o), target.businessUnitId, target._buCache || (target._buCache = {}));
        } catch (e) { if (this.guarded === true) throw e; // a guarded handler's step is unresolved (see the runner's resolve)
          return []; // no business unit, no role in scope: this step lists none rather than risk removing a role we did not author
        }
        if (!bu) { if (this.guarded === true) throw new Error('the business unit of the role could not be resolved'); return []; }
        // Roles table (logical `role`, set `roles`). name is an exact-match literal - never a wildcard -
        // so this can only ever resolve the persona's own role(s) in its BU. Read to the end (paginate, no top): what decides a delete
        // is every matching role. On BOTH routes an inventory not read whole - the query fails (any page), answers no list, or says it is
        // cut short - stops the whole teardown (delete-outcomes.js readRoleInventory): never an empty list, which read as "not found".
        const rows = await readRoleInventory(() => familiesOf(sdk).records.queryRecords('role', {
          select: ['roleid', 'name', 'description', 'ismanaged'],
          filter: `name eq '${odataLit(target.name)}'${roleBuClause(bu)}`,
          paginate: true,
        }));
        if (this.guarded === true) return guardedRoleListing({ rows, name: target.name, marker: SDK_ROLE_MARKER, appsUsing: (id) => familiesOf(sdk).records.queryRecords('appmodule', { select: ['appmoduleid'], filter: `appmoduleroles_association/any(x:x/roleid eq ${odataGuid(id)})`, top: 1 }) }); // every row read whole, each kept one said why (engine/teardown/delete-outcomes.js)
        // Marker + unmanaged + in-BU proves WE authored this role. One more guard against cross-app data
        // loss: teardown deletes the app FIRST, so if the role is STILL associated with any app module, that
        // association belongs to ANOTHER app that shares this (same name+BU) persona - deleting the role
        // would break that app. Skip those; delete only roles no app still uses (this app's link is already
        // gone, or a data-only role).
        //
        // The guard FAILS CLOSED (#587 item 7). It used to be best-effort - an unreadable association fell
        // back to "not shared", i.e. delete - which is the wrong direction for a destructive decision and
        // was inconsistent with this same function, where a failure to resolve the business unit already
        // returns [] and deletes nothing. Costs are asymmetric: retaining a role an operator can delete by
        // hand, versus silently stripping permissions from a DIFFERENT app that shares the persona.
        // Every row read whole before any is selected, and each role settled once by its id (delete-outcomes.js settleRoleRows, the guarded
        // route's rule too): a malformed row throws - the whole run stops, as the guarded one does - and a role the scan answered owned on
        // one page and managed or unmarked on another is not deleted: it is reported kept, with why. Its association is then read once.
        const { owned, conflicting } = settleRoleRows(rows, SDK_ROLE_MARKER);
        const kept = [];
        for (const id of owned) {
          // Starts FALSE: a role is deletable only once the check has actually PROVED no app still
          // references it. Every path that cannot produce that proof leaves it false.
          let provedUnused = false;
          try {
            // OData `any()` over the appmodule<->role N:N (live-verified). id is a Dataverse GUID (Edm.Guid,
            // unquoted) that settleRoleRows validated, so interpolation is injection-safe.
            // Zero associations prove the role unused only on a complete answer (delete-outcomes.js roleUseOf, the guarded route's rule too).
            provedUnused = roleUseOf(await familiesOf(sdk).records.queryRecords('appmodule', { select: ['appmoduleid'], filter: `appmoduleroles_association/any(x:x/roleid eq ${odataGuid(id)})`, top: 1 })) === 'unused';
          } catch {
            // Unreadable association (403, transient 5xx, an old bundle): treat exactly like "still in
            // use". We did not learn that it is unused, so we have not earned the right to delete it.
            provedUnused = false;
          }
          if (provedUnused) kept.push({ id, name: target.name });
        }
        // A role whose answers disagree is kept and said so, with why (the runner's kept line), never read as a role not found.
        return conflicting.length ? { items: kept, kept: conflicting.map(({ id, reason }) => ({ id, name: target.name, reason })) } : kept;
      },
      del: (sdk, item) => sdk.deleteSecurityRole(item.id),
      tolerateNotFound: true, // a role already deleted (e.g. by a prior teardown) is "gone"
    },
    businessRules: {
      // A business rule is a `workflows` row (category 2), not something the SDK models as a deletable
      // artifact kind - so resolve and delete it over queryRecords/deleteRecord like the row it is.
      //
      // Scoped by (category, name, primaryentity) so a same-named rule on another table is never
      // touched. An ACTIVE rule cannot be deleted, so it is deactivated first; that is a separate
      // round trip and the platform runs it asynchronously (a WorkflowSetState job), which is why a
      // solution uninstall immediately afterwards can transiently 429 - see the teardown notes.
      async resolve(sdk, target) {
        // Built explicitly rather than by string-patching `businessRuleFilter()`'s output. It used to
        // be `businessRuleFilter(...).replace('type eq 1', '(type eq 1 or type eq 2)')`, which coupled
        // teardown to that function's exact spelling: any reordering or whitespace change there would
        // silently stop the widening, the type-2 row would survive, and #493's residue would come back
        // with every test still green. Same `odataLit` escaping, stated once, visible in full.
        const filter = `category eq 2 and (type eq 1 or type eq 2) and name eq '${odataLit(target.name)}' and primaryentity eq '${odataLit(String(target.entity).toLowerCase())}'`;
        const rows = await familiesOf(sdk).records.queryRecords('workflow', {
          select: ['workflowid', 'statecode', 'type', '_parentworkflowid_value'],
          // Teardown deliberately widens businessRuleFilter from the build's definition-only query:
          //
          //   category eq 2 and (type eq 1 or type eq 2) and name eq '<rule>' and primaryentity eq '<entity>'
          //
          // Dataverse stores activated business rules as TWO `workflow` rows:
          //   type=1, _parentworkflowid_value=(null) -> editable definition
          //   type=2, _parentworkflowid_value=<def> -> activated copy
          //
          // Build/verify must ignore type 2 because it is platform-derived, but teardown owns both
          // rows while the table still exists. If the type-2 row survives until the table delete, its
          // entity ObjectTypeCode can no longer resolve and every later write fails with 400
          // 0x80041102 ("The entity with ObjectTypeCode = N was not found in the MetadataCache...").
          // Workflow row/type semantics: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/workflow
          //
          // The copy is NOT removed with its parent - live-measured: after a full teardown the type-2
          // row survives with `parent` pointing at the deleted definition, and once the table is gone
          // it can no longer be deleted at all (400 0x80041102, "entity with ObjectTypeCode = N was
          // not found in the MetadataCache"), because the platform cannot resolve the entity it
          // references. So every teardown of an ACTIVE rule strands one row while still reporting
          // `0 failed`. Tracking: https://github.com/microsoft/power-platform-skills/issues/493
          filter,
          top: 50,
        });
        const items = (rows || []).map((r) => ({
          id: r.workflowid,
          name: target.name,
          statecode: r.statecode,
          type: r.type,
          parentDefinitionId: r._parentworkflowid_value, ...(r.type !== 2 && r.statecode !== 1 && r['@odata.etag'] ? { version: r['@odata.etag'] } : {}), // what this step leaves as it is until its delete
        }));
        // ORDER MATTERS, and it is the opposite of the intuitive one. Live-measured on a real org:
        //
        //   * Deleting the type-2 copy FIRST is refused, because the definition still points at it:
        //       405 "Cascade Delete failed due to cascade restrict relation. Restricting entity
        //            Workflow has Id: <type-1> and is collected by Relationship with name:
        //            workflow_active_workflow."
        //   * Deactivating the definition does NOT remove the copy - it only flips the copy to Draft
        //     (statecode 0 / statuscode 1) alongside its parent.
        //   * Deleting the DEFINITION succeeds and leaves the copy behind, now unreferenced.
        //   * That orphaned copy then deletes cleanly - but ONLY while its table still exists. Once
        //     the table is dropped it is undeletable forever (400 0x80041102).
        //
        // So: definition first, activated copy second, and both strictly before the tables phase.
        //
        // runTeardown holds that line when a step FAILS, too: a table whose business-rule step failed is
        // kept (`failedRulesByTable` there), so a failed delete leaves a rule a re-run can still finish -
        // never an activated copy that nobody can.
        return [
          ...items.filter((r) => r.type !== 2),
          ...items.filter((r) => r.type === 2),
        ];
      },
      async del(sdk, item) {
        if (item.type === 2) {
          // Reached only AFTER the definition above was deleted, so the workflow_active_workflow
          // cascade-restrict no longer applies and the row deletes normally. A 404 here is success by
          // another name (a platform version may cascade the copy away with its parent) and
          // `tolerateNotFound` records it as already gone.
          //
          // There is deliberately NO 405 retry. An earlier version deactivated `parentDefinitionId`
          // and re-issued the same delete, which reads like defence in depth but cannot work: by this
          // point the definition row no longer EXISTS, so the deactivate 404s and the retry is
          // byte-identical to the call that just failed. It only passed review because the test mock
          // silently no-ops `updateRecord` on a missing row - a contract the real SDK does not have.
          // A genuine 405 here is a real leftover that becomes PERMANENTLY undeletable once the table
          // is dropped, so it must surface as a reported failure rather than be papered over by a
          // retry that can only ever fail the same way. See issue #493. The same goes for ANY failure that is
          // left of this delete (an HTTP 500 included): it fails the rule's step, and runTeardown then keeps the rule's table.
          return deleteRuleRow(sdk, item, { wait, isLost: isLostTransactionAnswer, resends: LOST_TRANSACTION_RESENDS });
        }
        // Deactivate before delete. Dataverse refuses to delete an activated process, and the error it
        // returns names neither the rule nor the reason clearly. This also flips the activated copy to
        // Draft, which is what makes the copy deletable in the step that follows.
        if (item.statecode === 1) await switchRuleOff(sdk, item);
        return deleteRuleRow(sdk, item, { wait, isLost: isLostTransactionAnswer, resends: LOST_TRANSACTION_RESENDS });
      },
      tolerateNotFound: true,
    },
    businessProcessFlows: {
      // Same shape as a business rule - a `workflows` row the SDK does not model as a deletable
      // artifact kind - so resolve and delete it over queryRecords/deleteRecord.
      //
      // Scoped by (category 4, businessprocesstype 0, name, primaryentity): a same-named process on
      // another table, and a same-named TASK FLOW on this one, are both left alone.
      async resolve(sdk, target) {
        const rows = await familiesOf(sdk).records.queryRecords('workflow', {
          select: ['workflowid', 'statecode'],
          // DEFINITION rows only (see bpfFilter in bpf-def.js). Activating a process makes the
          // platform create a `type 2` activated copy parented to the definition; it refuses to delete
          // that copy directly (405) and removes it with its parent, so an unfiltered query would
          // produce a guaranteed per-flow teardown failure - the exact bug fixed for business rules.
          filter: bpfFilter(target.name, target.entity),
          top: 50,
        });
        return (rows || []).map((r) => ({ id: r.workflowid, name: target.name, statecode: r.statecode }));
      },
      async del(sdk, item) {
        // Deactivate before delete: Dataverse refuses to delete an activated process. An activated BPF
        // additionally owns a backing TABLE (logical name = the workflow's uniquename) that the
        // platform creates on activation and removes with the process - so this delete is what cleans
        // that up too, and skipping it would strand a table this app created.
        // A failure falls through: the delete below reports the real one.
        const off = item.statecode === 1 ? await switchOff(sdk, item) : { off: 'before' };
        try {
          return await deleteFlowResendingLostTransaction(sdk, item, wait);
        } catch (e) {
          if (isRefusal(e)) throw await flowLeft(sdk, item, e, off);
          // Because the delete cascades a TABLE drop, it is slow - MEASURED live at longer than the
          // client's 60s HTTP timeout on two of three runs. The server keeps working after the client
          // gives up, so a timeout here says nothing about whether the flow was removed; reporting it
          // as a failure made teardown exit non-zero and tell the operator to go clean up something
          // that was, in fact, already gone.
          //
          // So on a TRANSPORT failure only (never on a real HTTP error, which carries a status and a
          // meaning), POLL for the row to disappear and let the environment decide the verdict.
          // A single re-read still sees the row: it may not disappear until 1-2 minutes after the timeout.
          const transport = /timed out|timeout|socket hang up|ECONNRESET|ETIMEDOUT|Transport failure/i.test(String((e && e.message) || ''));
          if (!transport) throw flowUnknown(e, off);
          // Bounded by ATTEMPTS, not by wall-clock. A time-based deadline cannot be shortened by a test
          // that stubs the sleep, so the "row never disappears" case would genuinely block a unit test
          // for the full budget - which it did, taking the suite from 28s to 242s.
          const POLL_ATTEMPTS = 16;
          const POLL_INTERVAL_MS = 15000;   // ~4 minutes total; measured worst case is well inside that
          const filter = `workflowid eq ${odataGuid(item.id)}`;
          for (let attempt = 1; ; attempt++) {
            let rows;
            try {
              rows = await familiesOf(sdk).records.queryRecords('workflow', { select: ['workflowid'], filter, top: 1 });
            } catch {
              // A failed probe is not evidence either way; keep waiting until the budget runs out.
              rows = [{ unknown: true }];
            }
            if (!(rows || []).length) return undefined;
            if (attempt >= POLL_ATTEMPTS) throw flowUnknown(e, off);
            await wait.wait(POLL_INTERVAL_MS);
          }
        }
      },
      tolerateNotFound: true,
    },
    commands: {
      // The vendored SDK models a table's command bar as ONE artifact per entity (identity = entity):
      // resolveArtifact('command', { entity }) returns that single per-entity artifact and
      // deleteRemoteArtifact('command', entity) removes the whole bar in one call - there is NO per-button
      // delete in the SDK surface, and the build's command phase is discover-then-skip (it only CREATES a
      // bar when none pre-existed - see sdk-build.js section 14). So on an entity that carries pre-existing/foreign
      // buttons, deleting the bar would destroy buttons this spec never authored. FAIL-CLOSED FIX (PR #229
      // review): planTeardown flags `ownsTable` = "this spec creates the underlying table". We only delete
      // the bar for a spec-created NEW table (no foreign buttons can exist on a brand-new table); for a
      // command on an existing/external table we SKIP the delete and surface an auditable skip reason,
      // rather than risk destroying another app's command buttons. Precise per-button scoping on an adopted
      // bar would need a per-appaction delete capability in @maker-studio/cds-maker-sdk (SDK follow-up).
      async resolve(sdk, target) {
        if (!target.ownsTable) {
          return { items: [], skipReason: FOREIGN_BAR_REASON };
        }
        const items = await familiesOf(sdk).discovery.resolveArtifact('command', { entity: target.entity });
        const bar = (items || []).map((x) => ({ id: x.id, entity: x.entity || target.entity, kind: 'bar' }));

        // The bar delete does NOT remove the individual `appaction` rows. LIVE-MEASURED: after a
        // teardown that deleted the table itself, five appaction rows for that entity survived, and
        // the three leaf buttons still referenced the form-JS web resource - which then could not be
        // deleted ("referenced by 3 other components", componenttype 10344 = modern command). So the
        // stranded rows are what blocked the web resource, not a platform dependency leak.
        //
        // Safe only because this branch already requires `ownsTable`: the table is one this spec
        // creates, so no foreign app can own buttons on it. Scoped to `contextvalue` (the entity the
        // command is bound to) for the same reason.
        //
        // CHILDREN FIRST: see the depth computation below - a flyout hierarchy is three levels deep,
        // so ordering has to be by real ancestor depth, not by "has a parent".
        let rows = [];
        try {
          rows = await familiesOf(sdk).records.queryRecords('appaction', {
            select: ['appactionid', '_parentappactionid_value'],
            filter: `contextvalue eq '${odataLit(target.entity)}'`,
            top: 200,
          });
        } catch {
          // Best-effort: if the rows cannot be listed, the bar delete below still runs and the web
          // resource simply reports its dependency, which is the pre-existing behaviour.
          rows = [];
        }
        // DEEPEST FIRST, by real ancestor depth. A flyout is three levels - anchor (no parent), an
        // intervening group (parent = anchor), then the buttons (parent = group) - so
        // `_parentappactionid_value` is set on BOTH the group and the leaves. Sorting merely by "has a
        // parent" puts them in the same bucket in arbitrary order, which can delete the group while its
        // buttons still hang off it; Dataverse rejects deleting a parent that still has children.
        // (Observed while resetting a command bar by hand: a leaf came back 404 because its group had
        // already gone - the platform happened to cascade, which is luck, not ordering.)
        //
        // So walk the parent pointers to a true depth and delete the deepest rows first.
        const byId = new Map((rows || []).map((r) => [r.appactionid, r]));
        const depthOf = (r) => {
          let d = 0;
          let cur = r;
          // Bounded by the row count so a cyclic/self-referential pointer cannot spin forever.
          for (let i = 0; i < byId.size + 1 && cur && cur._parentappactionid_value; i += 1) {
            cur = byId.get(cur._parentappactionid_value);
            d += 1;
          }
          return d;
        };
        const leaves = (rows || [])
          .slice()
          .sort((a, b) => depthOf(b) - depthOf(a))
          .map((r) => ({ id: r.appactionid, entity: target.entity, kind: 'row' }));
        // Rows BEFORE the bar: the individual rows are the ones holding the web-resource dependency,
        // and deleting them first makes the outcome deterministic instead of depending on whatever the
        // bar delete happens to cascade.
        return [...leaves, ...bar];
      },
      del: (sdk, item) => (item.kind === 'row'
        ? sdk.deleteRecord('appaction', item.id)
        : sdk.deleteRemoteArtifact('command', item.entity)),
      // A row the bar delete already removed reads as gone, not as a failure.
      tolerateNotFound: true,
    },
    form: {
      async resolve(sdk, target) {
        // Resolve by (entity, name, TYPE) or a pinned formId - NOT name alone - so tearing down a Main form
        // never ALSO deletes the table's same-named Quick View / Card siblings (the old name-only
        // resolveArtifact returned every match and del() deleted each). resolveExistingFormId returns the ONE
        // intended form (null if absent -> nothing to delete; throws on a residual (entity,type,name) collision
        // -> teardown halts fail-closed rather than delete an arbitrary form).
        const id = await resolveExistingFormId(sdk, { entityLogicalName: target.entity, name: target.name, formType: target.formType, formId: target.formId }, { tableNotInCache: 'fail', pinNotThere: (id) => pinnedFormGone(sdk, id) }); // the table is the runner's to prove (tableProvenGone)
        return id ? [{ id, name: target.name, entity: target.entity, isMain: target.isMain }] : [];
      },
      async del(sdk, item) {
        // No other form is changed. A form that a table that stays needs is kept (preflight.js) and never comes here.
        try {
          await sdk.deleteRemoteArtifact('form', item.id);
        } catch (err) {
          // Tagged, not swallowed: the error still reaches the step as the failure it is, and runTeardownSteps decides whether the table's delete settles it.
          if (isLastMainFormRefusal(err)) err.lastMainFormRefusal = { id: item.id, entity: item.entity };
          throw err;
        }
      },
    },
    chart: {
      async resolve(sdk, target) {
        const items = await familiesOf(sdk).discovery.resolveArtifact('chart', { name: target.name, entity: target.entity });
        return (items || []).map((x) => ({ id: x.id, name: x.name }));
      },
      del: (sdk, item) => sdk.deleteRemoteArtifact('chart', item.id),
    },
    view: {
      async resolve(sdk, target) {
        const items = await familiesOf(sdk).discovery.resolveArtifact('view', { name: target.name, entity: target.entity });
        return (items || []).map((x) => ({ id: x.id, name: x.name }));
      },
      del: (sdk, item) => sdk.deleteRemoteArtifact('view', item.id),
    },
    relationship: {
      // No pre-resolve: delete by schema name directly (like the table handler's synthetic item).
      // A relationship flagged `existing: true` is RETAINED, on the same terms as a table (#587 item 6):
      // this build cannot prove it created it - a download flags every relationship it recovers that way
      // - and deleting one removes its lookup column, with that column's data, from a table that may
      // itself be retained.
      async resolve(sdk, target) {
        if (target.existing) return { items: [], skipReason: 'reused relationship (existing: true) \u2014 not created by this build' };
        return [{ id: target.schemaName, schemaName: target.schemaName }];
      },
      async del(sdk, item, ctx) {
        try {
          await sdk.deleteRelationship(item.schemaName);
        } catch (refused) {
          let err = refused;
          // Held by views that came with their table alone, on which a build by an early version put the lookup: taken out of them, and sent once more.
          if (isInUseRefusal(err) && await takeLookupOffStockViews(sdk, item.schemaName, ctx, settleDeferredResetPublishes)) {
            try { return void await sdk.deleteRelationship(item.schemaName); } catch (again) { err = again; }
          }
          // A dependency block here is a genuine leftover (this handler does NOT opt into
          // tolerateDependencyBlock), so it still fails the step - but it fails with the identities
          // of whatever is holding the relationship instead of just a count. The enriched message
          // keeps the platform's original text as its prefix so isDependencyBlocked still matches it.
          if (!isDependencyBlocked(err)) throw err;
          const blockers = await describeBlockingDependencies(sdk, item.schemaName);
          if (!blockers) throw err;
          const e = new Error(
            `${err.message} Still referenced by: ${blockers}. `
            + 'Delete those components (or remove the lookup from them) and re-run teardown \u2014 this relationship '
            + 'and its lookup column are still in the environment.'
          );
          e.cause = err;
          throw e;
        }
      },
      tolerateNotFound: true, // a relationship already removed (e.g. by a prior table delete) is "gone"
      // The SDK's deleteRelationship looks the relationship up by schema name before it deletes anything:
      //   GET /RelationshipDefinitions?$filter=SchemaName eq '<schema>'&$select=MetadataId
      // and, finding none, throws its InvalidArgumentError "relationship '<schema>' not found" - no HTTP status, because no delete was
      // sent. That is the one not-found that says nothing was there: a re-run, or a relationship to itself its table's delete took with
      // it. A not-found that IS an answer to the delete (a 404, or the 400 "...but 0 were found") came after the lookup found the
      // relationship, so it stays the deletion it always was.
      absentOnNotFound: (err) => !httpStatus(err),
    },
    // Gap 6: the build adds parent lookups to the built-in Active/Inactive default views, which can't be
    // deleted - a lookup column on them references the relationship and blocks its delete. Before the
    // relationships phase, reset those default views to a lookup-free column set so the relationship
    // (and then the tables) can be removed. Best-effort; enrichDefaultViews resolves+sets+publishes.
    resetDefaultViews: {
      async resolve(sdk, target) {
        return [{ id: target.entityLogical, cols: target.cols }];
      },
      // Answers `{ noView: true }` when the SDK found no default view of the table to reset - a table that is gone, as on a teardown run
      // again - which `foundNothing` turns into a "not found" step. It can tell only on the deferred path, which the bundled SDK takes:
      // `enrichDefaultViews(..., { publish: false })` answers `results`, one per view it found, e.g.
      //   { updated: [], results: [], pendingPublish: [] }                                   (no default view)
      //   { updated: ['<viewid>'], results: [{ saved: true, ... }], pendingPublish: [ ... ] }     (a view reset)
      // or throws before it has found any (no partial record attached - see partialEnrichment) when its read of the table's views is
      // answered not-found. The other path answers only `{ updated }`, which cannot tell "no view" from "nothing to change", so it reads
      // as it always did.
      async del(sdk, item, ctx) {
        if (typeof sdk.enrichDefaultViews === 'function') {
          if (!ctx || !ctx.deferPublish) {
            try { await sdk.enrichDefaultViews(item.id, item.cols); } catch { /* best-effort - a reset that fails just leaves the surfacing lookup, which the delete will then report */ }
            return undefined;
          }
          try {
            const outcome = await sdk.enrichDefaultViews(item.id, item.cols, { publish: false }, resetTap(ctx));
            recordDeferredResetPublish(ctx, item.id, outcome);
            return { noView: Boolean(outcome) && Array.isArray(outcome.results) && outcome.results.length === 0 && !(outcome.updated || []).length };
          } catch (err) {
            const partial = partialEnrichment(err);
            recordDeferredResetPublish(ctx, item.id, partial);
            // Best-effort exactly as before: a reset failure is swallowed, because the relationship
            // delete that follows is what reports the actionable leftover.
            return { noView: (isNotFound(err) || serviceCodeOf(err) === '0x80041102') && !partial };
          }
        }
        return undefined;
      },
      foundNothing: (outcome) => Boolean(outcome) && outcome.noView === true,
    },
    webResource: {
      async resolve(sdk, target) {
        const items = await familiesOf(sdk).discovery.resolveArtifact('webResource', { name: target.name });
        return (items || []).map((x) => ({ id: x.id, name: x.name }));
      },
      del: (sdk, item) => sdk.deleteWebResource(item.id),
    },
    // Clear a column visualization on a table that teardown deliberately KEEPS.
    //
    // FAIL-CLOSED on ownership. The configuration row is shared by every app that shows the column, and
    // the build PATCHes an existing row rather than creating a private one - so blindly writing 'None'
    // would erase a renderer another maker set after this spec built. The clear therefore only happens
    // when the CURRENT value still equals what this spec authored; anything else (someone changed it,
    // or the preview is not provisioned here) is left alone and reported as skipped.
    columnVisualization: {
      async resolve(sdk, target) {
        let current;
        try {
          current = await familiesOf(sdk).schema.getColumnVisualization(target.entityLogical, target.columnLogical);
        } catch (err) {
          // A 404 means the preview is not provisioned on this environment, so there is nothing to
          // clear. Any other read failure means we cannot establish ownership - skip rather than guess.
          const status = (err && (err.statusCode || err.status)) || 0;
          return { items: [], skipReason: status === 404
            ? 'grid-visualization preview is not provisioned on this environment \u2014 nothing to clear'
            : `could not read the current visualization (${diagnosticText((err && err.message) || err).slice(0, 120)}) \u2014 left alone rather than risk clearing another app's setting` };
        }
        if (current === 'None') return { items: [] };
        if (current !== target.authored) {
          return { items: [], skipReason: `column visualization on ${target.entityLogical}.${target.columnLogical} is now '${current}' but this spec authored '${target.authored}' \u2014 someone else changed it, so it is left as-is` };
        }
        return [{ id: `${target.entityLogical}.${target.columnLogical}`, entityLogical: target.entityLogical, columnLogical: target.columnLogical }];
      },
      del: (sdk, item) => sdk.setColumnVisualization(item.entityLogical, item.columnLogical, 'None'),
      tolerateNotFound: true,
    },
    table: {
      // Only tear down tables THIS build created. Skip (never delete):
      //  - a table the spec explicitly flags as pre-existing (`existing: true`) - a reused custom
      //    table owned elsewhere; and
      //  - any non-custom/system table (account, contact, ...) - never created by a build, and
      //    Dataverse refuses to delete it, so a delete attempt would only surface a noisy error.
      // A table the read answered and did not list is treated as already-gone: fall through to the delete
      // call, which tolerates the cosmetic/absent 404 (see tolerateNotFound).
      //
      // A read that FAILED is not "not listed", and neither is a list the read could not finish. The bundled SDK reads
      // the table list to its end and refuses an answer that says more rows exist without a link to them
      // (`@Microsoft.Dynamics.CRM.morerecords`), or whose next page fails, e.g.
      //   HTTP 200 from .../EntityDefinitions?$select=...: findTables: paginated read returned a page that says more rows exist (...)
      //   HTTP 503 from .../EntityDefinitions?$skiptoken=...: Service Unavailable
      // - a refusal of the read (403) is the same. After any of them nothing says the table is there, gone, or a
      // system table, so the step fails CLOSED with the reason (a DELETE from half an answer could be the one sent
      // to a system table the unread rest would have shown), and a re-run once the read answers finishes it.
      //
      // One failure of that read says more: an answer that is no list of tables - a
      // sign-in or proxy page, `{}`, `null`, which host/maker-sdk.js turns into TABLES_UNREADABLE - says the
      // environment is not answering as Dataverse. The SDK reads it as "no tables", so the system-table check
      // below would go unmade; and where every answer is such a page, the DELETE that follows is answered
      // with one too, which the SDK takes for done (measured on the real bundle) - a teardown that reports a
      // table deleted that nothing deleted, on the one operation whose report must be trustworthy. So this
      // read fails CLOSED, as the ownership reads above do: the step fails with the reason, nothing is
      // deleted, and a re-run once the environment answers finishes it.
      async resolve(sdk, target) {
        if (target.existing) {
          return { items: [], skipReason: 'reused table (existing: true) \u2014 not created by this build' };
        }
        let table = null;
        // Whether the read said if the table was there before its delete: `true` it listed it, `false` it answered and listed no such
        // table, `undefined` it could not tell - its matches were cut at `top` (findTables reads every table and keeps the
        // first 50 whose names contain the query, so a list of 50 may have left the table out).
        let seen;
        // Every SDK a script makes has findTables (tests/sdk-surface-contract.test.js); a stand-in without it makes no read, as before.
        if (typeof (sdk && familiesOf(sdk).discovery.findTables) === 'function') {
          try {
            const hits = await familiesOf(sdk).discovery.findTables(target.logical, { top: 50 });
            table = (hits || []).find((t) => String(t.logicalName).toLowerCase() === target.logical) || null;
            if (table) seen = true;
            else if ((hits || []).length < 50) seen = false;
          } catch (err) {
            const unreadable = unreadableAnswer(err);
            if (unreadable) {
              throw Object.assign(new Error(`table '${target.logical}' was not deleted: ${unreadable.message}`), { code: unreadable.code, cause: unreadable, failClosed: true });
            }
            const why = String((err && err.message) || err).trim();
            throw Object.assign(new Error(`table '${target.logical}' was not deleted: the environment's tables could not be read, so whether it is there, and whether it is a system table, is unknown (${why}). Run the teardown again once the environment answers.`), { code: (err && err.code) || 'TABLE_LIST_UNREADABLE', cause: err, failClosed: true });
          }
        }
        if (table && table.isCustom === false) {
          return { items: [], skipReason: 'system table \u2014 not created by this build' };
        }
        return [{ id: target.logical, logical: target.logical, ...(seen === undefined ? {} : { seen }) }];
      },
      del: (sdk, item) => sdk.deleteTable(item.logical),
      // deleteTable throws a not-found error even on success; treat any not-found as gone.
      tolerateNotFound: true,
      // ...and which of the two it is, the step's own read says. The delete is sent whatever the read found (a table it cannot see is
      // still asked for by name), and it is a METADATA delete, which the client sends again after a timeout or a gateway error
      // (sdk-http-client.js): once the first send did the work, the next one is answered 404. So a not-found is "not found" only when the
      // read had listed no such table; after a read that saw the table, or could not tell, it is the deletion it always was.
      absentOnNotFound: (err, item) => item.seen === false,
    },
    globalChoice: {
      // Deleted by name (the SDK has no id lister); a synthetic item drives deleteStep, mirroring
      // the table/relationship handlers. Runs AFTER tables so no column still binds the option set.
      // Retained when flagged `existing: true` (#587 item 6): a global option set is org-wide and may be
      // shared with other apps, and a download cannot prove this build created the ones it declares.
      async resolve(sdk, target) {
        if (target.existing) return { items: [], skipReason: 'reused global choice (existing: true) \u2014 not created by this build' };
        return [{ id: target.name, name: target.name }];
      },
      del: (sdk, item) => sdk.deleteGlobalOptionSet(item.name),
      tolerateNotFound: true, // absent, or a shared choice already removed, is "gone"
      // The delete, `DELETE /GlobalOptionSetDefinitions(Name='<name>')`, is the step's only request, so its not-found is the platform
      // saying there is no choice of that name: "not found", as on a teardown run again. It can mislabel one case only: a delete the
      // client sent again (a metadata delete is re-sent after a timeout or a gateway error) whose first send had already removed the
      // choice. That reads "not found" for a choice this run deleted - the step succeeds either way, and telling the two apart would
      // take a read this step does not make.
      absentOnNotFound: () => true,
    },
    aiSummary: {
      // AI row-summary records reference the table and would block its delete; remove them first.
      //
      // The SDK looks the row summary up itself and says what it did: `removeRowSummary` answers `{ removed: true }` when the table had one and it is gone, and `{ removed: false }` -
      // deleting nothing - when it had none (cds-maker-sdk 9a0c9f03). It used to answer nothing in both cases, so a step that only called it reported `(1 deleted)` for every table that
      // had no row summary, and 2.16.0 looked for the skill row first with a read of its own. The step makes no read now: it names the table's one candidate, and what the removal
      // answers decides what its line says (`foundNothing`, see deleteStep): a table with none is "not found" like any other step's, and is not counted as a deletion.
      async resolve(sdk, target) {
        return [{ id: target.entityLogicalName, entityLogicalName: target.entityLogicalName }];
      },
      async del(sdk, item) {
        try {
          return await sdk.removeRowSummary({ entityLogicalName: item.entityLogicalName });
        } catch (err) {
          // An environment without the AI skill table (no AI Builder) answers the SDK's lookup of the skill row 404 - "Resource not found for the segment 'aiskillconfigs'" - so it holds
          // no row summary either, which the step has always said as "not found", not as a failure:
          //   HTTP 404 from https://contoso.crm.dynamics.com/api/data/v9.0/aiskillconfigs?$select=aiskillconfigid,_aimodel_value&$filter=uniquename eq 'ais_RowSummary_new_memo'&$top=1: ...
          // Only the lookup's 404 says that. The same status on another request of the removal says nothing about the skill row, so it stays the failure it is. The request is the SDK's own,
          // which teardown-row-summary-removal.test.js holds to what the real bundle asks for.
          if (err && err.statusCode === 404 && /\/aiskillconfigs\?/.test(String(err.url || ''))) return { removed: false };
          throw err;
        }
      },
      foundNothing: (outcome) => Boolean(outcome) && outcome.removed === false,
      // Best-effort by design: a removal that fails does not fail the teardown - the table's delete that follows reports the dependency if the
      // skill row is still there. But it is not a deletion either, so it is said on the step's line, in the SDK's own words (a lookup it could
      // not make, a model it could not delete, a skill row it could not confirm gone), where it used to be swallowed and reported as `(1 deleted)`.
      tolerateFailure: (err) => errMsg(err),
    },
    solution: {
      async resolve(sdk, target) {
        // A built-in system solution (Active/Default/Basic) can never be deleted - Dataverse 400s
        // ("Attempting to delete a restricted solution ..."). A downloaded spec whose real solution
        // wasn't recovered defaults its solution to 'Default' (see download-model-app recoverAppSolution),
        // so a spec-driven teardown of such a download would otherwise error here. Skip it with an
        // auditable reason instead - the `{ items, skipReason }` shape marks the step skipped, not failed.
        if (isRestrictedSolution(target.uniqueName)) {
          return { items: [], skipReason: 'restricted system solution' };
        }
        // The find the SDK's own resolveArtifact sends, with one column more, which that does not hand on. A solution that is not read as unmanaged is never
        // deleted: deleting a managed one uninstalls it with its tables and their rows - one that held a single column took the whole table (measured live).
        // The run has asked before its first step (preflight.js) and was refused then; this is for one installed or changed since.
        const [row] = await familiesOf(sdk).records.queryRecords('solution', { select: ['solutionid', 'uniquename', 'ismanaged'], filter: `uniquename eq '${odataLit(target.uniqueName)}'`, top: 1 }) || [];
        if (!row) return [];
        if (row.ismanaged === true) return { items: [], skipReason: MANAGED_SOLUTION };
        if (row.ismanaged !== false) throw new Error(`the answer does not say whether it is managed, so it is kept. ${MANAGED_RISK} Run the teardown again`);
        return [{ id: String(row.solutionid), name: String(row.uniquename) }];
      },
      del: (sdk, item) => sdk.deleteSolution(item.id),
    },
  };

  // The handler table of one run: KIND_HANDLERS itself unless the SDK's deletes are guarded - which the caller reads once from the SDK
  // before the run begins (host/sdk-teardown.js teardownHandlers: a symbol read, no request) and hands in, so a test can drive the guarded
  // table with a stand-in SDK.
  function handlersFor(guarded) {
    if (!guarded) return KIND_HANDLERS;
    const table = { ...KIND_HANDLERS };
    for (const kind of runGuard.GUARDED_KINDS) table[kind] = Object.assign(Object.create(KIND_HANDLERS[kind]), GUARDED_HANDLERS[kind], { guarded: true });
    return table;
  }

  // The app's page teardown records, read again once its page step has resolved or deleted. The command line's own reader answers at once
  // and nothing is awaited (the callers await only a thenable), so a run with no `pageReaders` keeps its schedule turn for turn
  // (scripts/tests/teardown-apply-schedule.test.js pins it); the engine's answer later, and a refusal of theirs fails the step like any other error.
  function pageTeardownRecords(guard, pageReaders, opts, step) {
    if (!pageReaders) return guard.effect('read', () => readPageOwnership(opts.workspaceDir, step.target.appUnique, opts.env)).teardown;
    return new Promise((resolve) => resolve(guard.effect('read', () => pageReaders.ownership()))).then((owned) => owned.teardown);
  }

  async function runTeardownSteps(spec, opts, deps, deferredResetPublishes, guard, checked, holder) {
    const emit = deps.emit || (() => undefined);
    const sdk = deps.sdk;
    const apply = opts.apply === true;
    const pageReaders = ownedPageReaders(opts.pageReaders);
    // Once a kind is guarded, the page manifest is deleted last, only by a run no survivor stopped, and a plan that would delete a table before a
    // guarded child of it is refused before anything is sent (run-guard.js planFor); today the plan is the planner's.
    const { plan, refusal } = checked;
    const total = plan.length;
    if (refusal) return refusedPlan(plan, guard.raise(refusal), apply, emit, holder);
    const pageResolutions = new Map();
    // App deletion also removes its sitemap. Freeze candidate ids, stored names and membership
    // before that mutation, so the later page step cannot mistake a missing sitemap for proof.
    if (sdk) {
      for (const step of plan.filter((p) => p.kind === 'genpage')) {
        try {
          pageResolutions.set(step, { resolved: await guard.effect('read', () => guard.handler('genpage').resolve(sdk, { ...step.target, workspaceDir: opts.workspaceDir, env: opts.env }, pageReaders)) });
        } catch (error) {
          pageResolutions.set(step, { error: pageReaders ? presentFailure(error) : error });
        }
      }
    }
    // Asked before anything is deleted or written, in a dry run and a run alike (preflight.js): a managed app or solution, or a fact that can not be read, refuses the
    // whole run; `facts.kept` are the steps that stay on purpose, each with why. After the page step's look at the workspace's records, which can hold the process for
    // seconds in a large folder: a connection used before that is closed by then, and its next request goes out twice.
    const facts = sdk && pagesRead(pageResolutions) ? await guard.effect('read', () => preflightTeardown(plan, spec, requestClientOf(sdk), { wait: (ms) => wait.wait(ms), apply, workspace: pageReaders && pageReaders.creations, choice: opts.choice })) : NOTHING_READ;
    if (facts.refusal) {
      const { labels, errors } = refusedLines(plan, facts.refusal, emit);
      holder.result = { ...(apply ? { ok: false, dryRun: false, deleted: {}, skipped: labels, errors } : { ok: false, dryRun: true, plan: labels, errors }), ...(facts.offer ? { offer: facts.offer } : {}) };
      return holder.result;
    }

    if (!apply) {
      const formBlockers = await dryRunFormBlockers(plan, pageResolutions, (ids) => guard.effect('read', () => pageDeletionReferences(requestClientOf(sdk), ids)));
      const { labels, errors } = previewLines(plan, pageResolutions, formBlockers, emit, facts);
      return { ok: errors.length === 0, dryRun: true, plan: labels, ...(errors.length ? { errors } : {}), ...(facts.offer ? { offer: facts.offer } : {}) };
    }
    if (!sdk || typeof familiesOf(sdk).discovery.resolveArtifact !== 'function') {
      throw new Error('runTeardown requires deps.sdk when apply is true');
    }

    const result = { ok: true, dryRun: false, deleted: {}, skipped: [], errors: [], ...(facts.kept.size ? { stays: [...facts.kept.keys()].map((step) => step.label) } : {}) };
    holder.result = result;
    deferredResetPublishes.deleted = result.deleted; // what is not published of a table because of this run is this run's own (stock-view-lookup.js)
    // Resolve and durably record the ownership set BEFORE deleting its navigation proof. If either
    // discovery or persistence fails, leave the app intact so a page-less retry can prove its pages.
    for (const step of plan.filter((p) => p.kind === 'genpage')) {
      const prepared = pageResolutions.get(step);
      try {
        // A guarded page step whose find failed or answered no complete listing (`{}`, null, a malformed row) stops the run here, before the app;
        // a find that answered why it could not read the pages (`readError`: an unreadable sitemap) is said in those words.
        const unread = prepared && prepared.resolved && typeof prepared.resolved === 'object' && prepared.resolved.readError ? new Error(String(prepared.resolved.readError)) : null;
        if (guard.isGuarded('genpage') && (!prepared || prepared.error || guardedListing(prepared.resolved) === null)) throw guard.raise(resolveUnprovenError(step, (prepared && prepared.error) || unread));
        if (prepared && prepared.error) throw prepared.error;
        const resolved = prepared && prepared.resolved;
        if (resolved && resolved.readError) {
          const candidates = (resolved.candidates || []).map((p) => `${p.id} ${JSON.stringify(p.name)} (kept)`).join('; ');
          throw new Error(`${resolved.readError}; ${candidates}`);
        }
        const items = Array.isArray(resolved) ? resolved : (resolved && resolved.items) || [];
        // A page a form still embeds is refused here, before the app (and with it the navigation proof) is deleted and before any
        // record is written: one shared scan of every form in both layers (see the genpage handler). A refusal keeps everything.
        if (items.length) await guard.effect('read', () => assertPageDeletionSafe(requestClientOf(sdk), items.map((item) => item.id)));
        if (items.length) guard.effect('evidence', () => recordPageTeardown(opts.workspaceDir, step.target.appUnique, items, opts.env));
      } catch (e) {
        if (!guard.stopped && guard.isGuarded('genpage')) guard.raise(stepFailedError(step, e));
        result.ok = false;
        result.errors.push({ step: step.label, message: errMsg(e) });
        emit({ phase: step.phase, status: 'error', label: step.label, n: plan.indexOf(step) + 1, total, detail: errMsg(e) });
        const formBlocked = e && (e.code === 'GENPAGE_EMBEDDED_IN_FORM' || e.code === 'GENPAGE_FORM_REFERENCES_UNREADABLE');
        for (const p of plan) {
          const label = `${p.label} (not attempted - ${formBlocked ? 'a form embeds a page of this app, or the forms could not all be read' : 'page ownership could not be preserved before app deletion'})`;
          result.skipped.push(label);
          emit({ phase: p.phase, status: 'skip', skip: 'not-attempted', label, n: plan.indexOf(p) + 1, total });
        }
        return result;
      }
    }
    // The page manifest is the candidate inventory (see the genpage handler), and it is deleted in
    // the web-resources phase, well after the pages step. When that step
    // failed, deleting the manifest anyway left a re-run nothing to find the pages by: it resolved none,
    // reported success, released the workspace's teardown record, and the pages stayed behind for good.
    // So the manifest is kept until a run gets through the pages step. Matched by name, so a declared web
    // resource with the manifest's name is kept as well.
    const pageManifests = new Set(plan.filter((p) => p.kind === 'genpage').map((p) => String(p.target.manifestName).toLowerCase()));
    let pagesFailed = false;
    // A table whose business rule could not be deleted is KEPT for a re-run. A rule is two `workflow` rows -
    // the definition and the activated copy the platform makes of it (KIND_HANDLERS.businessRules) - and the
    // copy can be deleted only while its table exists: once the table is gone the platform cannot resolve the
    // entity the copy points at (400 0x80041102 "... ObjectTypeCode = N was not found in the MetadataCache")
    // and nothing removes the copy again. Live: a definition delete answered HTTP 500 "There is no active
    // transaction."; the run went on, dropped the table, and the re-run reported success with the copy still
    // there for good, because an answer that says "not found" reads as "already gone" (to the read of the
    // rule's rows and to the copy's delete alike). Of every step that follows a failed rule, dropping its
    // table is the only one that turns a failure a re-run could finish into a permanent leftover, so it alone
    // waits. The solution is already kept after any failure. What only the kept table's existence blocks - its
    // icon web resource, a global choice one of its columns binds, a relationship from the table to itself - is
    // kept with it (`keptTables`, below), reported as a `(kept - ...)` skip: the platform refuses the first two while
    // the table exists and the third while its lookup is still referenced - one more reported failure each, not a leftover.
    //
    // Keyed by the table's lower-cased logical name, as the rule step's target names it; the value is the
    // names of the rules that failed on it. ANY failure of the rule step counts - an unreadable rule, the
    // definition's delete or the copy's - because each can leave a copy behind. Nothing re-sends the failed
    // delete: a 500 does not prove the delete did not run, and this plugin sends a delete once.
    const failedRulesByTable = new Map();
    // The tables this run actually kept for a failed rule: lower-cased logical name -> the name the table's own step reports. Filled by
    // that step, which comes before every step it can hold (the plan's `heldBy`: web resources, global choices and relationships to
    // themselves all follow the tables). What the platform would refuse while such a table exists is not sent.
    const keptTables = new Map();
    // A form whose delete the platform refused because it is the last active Main form of its table (isLastMainFormRefusal) is not yet a failure: the table's own delete,
    // which comes later, removes the form with it. Each is recorded with the error entry it provisionally adds, and settled once the tables step is over
    // (settleDeferredForms): the entry stands unless this run deleted the form's table AND a fresh read of the form's exact id shows it gone.
    const deferredForms = [];
    // The tables this run deleted, or found already gone: lower-cased logical names.
    const tablesGone = new Set();
    // What such a form shows waits for its table (last-forms.js); the run around the steps says what became of it (run.js).
    const lastForms = holder.lastForms = lastFormsOf({ plan, spec, facts, sdk, guard, tablesGone, publishes: deferredResetPublishes, wait });
    const heldReset = resetHolds({ sdk, plan, facts, publishes: deferredResetPublishes, tablesGone }); // a table with somebody's unpublished change
    const provenGone = goneTables(plan, spec); // of a table whose find failed: whether a read then proved it gone, by logical name (tableProvenGone)
    for (const table of facts.gone) provenGone.set(table, true); // proven before the first step, by the same read (preflight.js goneTable)
    const settleDeferredForms = async () => {
      let cleared = false;
      for (const d of deferredForms.splice(0)) {
        let removed = false;
        if (tablesGone.has(d.entity)) {
          try {
            // Both layers of the row, each answered 404 with the missing-row code (engine/managed/systemform-published.js); any other answer, or a read that cannot be made, proves nothing.
            removed = (await guard.effect('read', () => readSystemFormRootPresence(requestClientOf(sdk), d.id))) === 'absent'; // nothing is read after a stop: proves nothing
          } catch {
            removed = false;
          }
        }
        if (removed) {
          const at = result.errors.indexOf(d.entry);
          if (at >= 0) result.errors.splice(at, 1);
          (result.deleted.form = result.deleted.form || []).push(d.id);
          cleared = true;
          emit({ phase: d.step.phase, status: 'ok', label: `${d.step.label} (1 deleted \u2014 removed with its table ${d.entity})`, n: d.n, total });
        } else {
          emit({ phase: d.step.phase, status: 'error', label: d.step.label, n: d.n, total, detail: d.entry.message });
        }
      }
      if (cleared && !result.errors.length) result.ok = true;
    };
    // The tables step ends with the last table of the plan; a plan with none settles at the step after the form.
    const tablesOver = (from) => !plan.slice(from).some((p) => p.kind === 'table');
    let n = 0;
    for (const step of plan) {
      const myN = (n += 1);
      if (deferredForms.length && tablesOver(myN - 1)) await settleDeferredForms();
      // The barrier for the batched default-view resets: nothing past the resets may run before they are
      // published (the relationship deletes that follow them are what the resets unblock).
      if (step.kind !== 'resetDefaultViews') await guard.effect('publish', () => settleDeferredResetPublishes(sdk, deferredResetPublishes));
      emit({ phase: step.phase, status: 'start', label: step.label, n: myN, total });
      if (step.kind === 'webResource' && pagesFailed && pageManifests.has(String(step.target.name).toLowerCase())) {
        const why = `${step.label} (kept \u2014 the generative pages step failed, and a re-run needs this manifest to find remaining page candidates; it is deleted once that step succeeds)`;
        result.skipped.push(why);
        emit({ phase: step.phase, status: 'skip', skip: 'kept', label: why, n: myN, total });
        continue;
      }
      const stays = facts.kept.get(step) || lastForms.whyStays(step) || (['resetDefaultViews', 'relationship'].includes(step.kind) ? await guard.effect('read', () => heldReset(step)) : null);
      if (stays) {
        const why = `${step.label} (${stays})`;
        result.skipped.push(why);
        emit({ phase: step.phase, status: 'skip', skip: 'kept', label: why, n: myN, total });
        continue;
      }
      // The solution goes last, and only once every step before it succeeded. It is how a re-run tells
      // this app's dashboards from same-named ones elsewhere (the dashboard resolver): deleted after a
      // failed step, it left the retry nothing to prove them by, so the retry kept them - and their
      // tiles then blocked the chart and view deletes on every later run. Deleting it removes only the
      // container (its components stay in the org), so keeping it costs nothing a re-run cannot finish.
      // A built-in container (Default/Active/Basic) is exempt: it proves nothing and is never deleted -
      // its own handler skips it below.
      if (step.kind === 'solution' && result.errors.length && !isRestrictedSolution(step.target.uniqueName)) {
        const why = `${step.label} (kept \u2014 ${result.errors.length} earlier step(s) failed, and a re-run needs this solution to tell the app's dashboards from same-named ones; it is deleted once the rest succeeds)`;
        result.skipped.push(why);
        emit({ phase: step.phase, status: 'skip', skip: 'kept', label: why, n: myN, total });
        continue;
      }
      const handler = guard.handler(step.kind);
      try {
        let resolved;
        try {
          const prepared = pageResolutions.get(step);
          if (prepared && prepared.error) throw prepared.error;
          const asked = step.kind === 'app' ? { ...step, target: { ...step.target, checked: new Set(facts.apps.keys()) } } : step;
          resolved = prepared ? prepared.resolved : stillGone(step, await guard.effect('read', () => findStep(sdk, asked, handler, provenGone)), provenGone);
        } catch (resolveErr) {
          // Resolving forms/charts/views filters by an entity's typecode; if that entity was never created (partial build) or is already gone, Dataverse answers 400
          // "entity ... not found in the MetadataCache". There is nothing to delete - treat it as an empty resolution. A resolver marks an error `failClosed` when not being able to
          // look is itself the failure (the dashboard ownership read): its message may quote a "not found", but it must never read as nothing there. Nor a guarded step's failed find
          // (resolveUnprovenError), unless its table is proven gone. The proof is asked for whatever the step and the words: a rule passed over on that answer alone, of a table that is there, would be deleted with it.
          const gone = (await guard.effect('read', () => tableProvenGone(sdk, step.target.entity, resolveErr, provenGone))) === true;
          if (!gone && (handler.guarded === true || (resolveErr && resolveErr.stopsTeardown === true))) throw guard.raise(resolveUnprovenError(step, resolveErr)); // a role inventory that cannot be read whole stops the run on either route (settleRoleRows)
          if (gone || (isNotFound(resolveErr) && !resolveErr.failClosed && !(serviceCodeOf(resolveErr) === '0x80041102' && provenGone.get(step.target.entity) === false))) { resolved = []; } else { throw resolveErr; }
        }
        if (handler.guarded === true && guardedListing(resolved) === null) throw guard.raise(resolveUnprovenError(step, resolved && typeof resolved === 'object' && resolved.readError ? new Error(String(resolved.readError)) : null)); // `{}`, null, `kept: [{}]`: no listing, never "nothing there"
        // resolve returns either an array of items, or `{ items, skipReason }` when the step is
        // intentionally NOT torn down (e.g. a reused/system table the build did not create). The
        // reason is surfaced so a destructive run is auditable rather than silently omitting it.
        const found = Array.isArray(resolved) ? resolved : (resolved.items || []);
        const items = LOOKED_AGAIN.has(step.kind) ? await guard.effect('read', () => lookedAt(requestClientOf(sdk), step, found, facts)) : found;
        const kept = Array.isArray(resolved) ? [] : (resolved.kept || []);
        const keptLabels = kept.map((item) => `${item.id} ${JSON.stringify(item.name)} (kept \u2014 ${item.reason})`); const heading = headingOf(step, kept.length);
        result.skipped.push(...keptLabels);
        if (!Array.isArray(resolved) && resolved.readError) throw new Error(`${resolved.readError}; ${keptLabels.join('; ')}`);
        const skipReason = Array.isArray(resolved) ? null : (resolved.skipReason || (keptLabels.length ? keptLabels.join('; ') : null));
        if (step.kind === 'genpage' && !Array.isArray(resolved)) {
          guard.effect('evidence', () => completePageDeletions(opts.workspaceDir, step.target.appUnique, (resolved.candidates || []).filter((p) => p.absent).map((p) => p.id), opts.env));
        }
        if (!items.length) {
          if (step.kind === 'genpage') {
            let pending = pageTeardownRecords(guard, pageReaders, opts, step);
            if (pending && typeof pending.then === 'function') pending = await pending;
            if (pending.length) throw new Error(`proven pages remain undeleted: ${pending.map((p) => p.pageId).join(', ')}; keeping the manifest and solution`);
          }
          result.skipped.push(skipReason ? `${heading} (${skipReason})` : step.label);
          // `skip` says WHICH kind of skip this is, for the summary: nothing there to delete, or a step
          // that found the artifact and deliberately left it (every `skipReason` is a keep-on-purpose).
          emit({ phase: step.phase, status: 'skip', skip: skipReason ? 'kept' : 'not-found', label: `${heading} (${skipReason || 'not found'})`, n: myN, total });
          continue;
        }
        // The table of a failed business rule waits for a re-run (see failedRulesByTable). Asked AFTER the
        // resolve, so a table this teardown would never have deleted - a reused (`existing: true`) or a
        // system one, which the table handler has just skipped above with its own, exact reason - is not
        // reported as kept for a rule's sake.
        const failedRules = step.kind === 'table' ? failedRulesByTable.get(String(step.target.logical).toLowerCase()) : undefined;
        if (failedRules) {
          keptTables.set(String(step.target.logical).toLowerCase(), step.target.schemaName);
          const why = `${step.label} (kept \u2014 business rule(s) on it could not be deleted (${failedRules.map((name) => JSON.stringify(String(name))).join(', ')}), and once the table is gone a rule's activated copy can never be deleted; a re-run deletes the rule(s) first, then the table)`;
          result.skipped.push(why);
          emit({ phase: step.phase, status: 'skip', skip: 'kept', label: why, n: myN, total });
          continue;
        }
        // What only a kept table's existence blocks waits with it: the platform refuses these deletes while the table exists, so sending
        // them would report a refusal as one more failure beside the rule's (see keptTables). Asked AFTER the resolve, like the table's
        // own keep: a step that found nothing, or was retained for its own reason (an `existing: true` choice or relationship), reports
        // that, as before. Only a table kept for a rule counts - what hangs on a reused or system table is sent as it always was.
        const holders = (step.heldBy || []).filter((h) => keptTables.has(h.table));
        if (holders.length) {
          const many = holders.length > 1;
          const why = `${step.label} (kept \u2014 ${holders.map((h) => HELD_BY[h.by](keptTables.get(h.table))).join('; ')}, and ${many ? 'those tables are' : 'that table is'} kept because business rule(s) on ${many ? 'them' : 'it'} could not be deleted; a re-run deletes it once ${many ? 'they are' : 'the table is'} gone)`;
          result.skipped.push(why);
          emit({ phase: step.phase, status: 'skip', skip: 'kept', label: why, n: myN, total });
          continue;
        }
        const pageStep = step.kind === 'genpage';
        const guardedPages = pageStep && handler.guarded === true;
        const acknowledged = [];
        // A guarded page step settles each page's evidence before it sends the next page's delete, so a survivor later in the step finds the earlier ones
        // settled; a page's pending create is consumed only by a delete the service acknowledged, never by absence (the request may still land).
        const afterDelete = guardedPages ? (item, verdict) => guard.effect('evidence', () => {
          completePageDeletions(opts.workspaceDir, step.target.appUnique, [item.id], opts.env);
          if (verdict === 'deleted') { completePendingCreations(opts.workspaceDir, step.target.appUnique, [item.id], opts.env); guard.settle(step.label, item.id); }
        }) : undefined;
        const { deletedIds, absentIds, skipped, handledIds = [], notAttemptedIds = [], answeredAbsentIds = [] } = await deleteStep(sdk, handler, items, step.kind === 'resetDefaultViews' || pageStep || ['app', 'relationship'].includes(step.kind) ? deferredResetPublishes : undefined, { guard, kind: step.kind, label: step.label, afterDelete, acknowledged, busy: step.kind === 'resetDefaultViews' ? null : { wait, inRun: deferredResetPublishes, still: stillOf(step, () => guard.effect('read', () => lookedAt(requestClientOf(sdk), step, items, facts))) } });
        if (step.kind === 'table' && (deletedIds.length || absentIds.length)) tablesGone.add(String(step.target.logical).toLowerCase()); else if (step.kind === 'resetDefaultViews' && deletedIds.length && provenGone.get(step.target.entityLogical)) throw guard.raise(resolveUnprovenError(step, foundAfterAll(step.target.entityLogical))); // it found a view
        const parts = stepParts(keptLabels, skipped, handledIds, notAttemptedIds);
        // The step met a survivor: the guard recorded it when it was met. What the step did delete is reported, and nothing more runs - no bookkeeping, no evidence.
        if (guard.stopped) {
          if (deletedIds.length) (result.deleted[step.kind] = result.deleted[step.kind] || []).push(...deletedIds);
          if (parts.length) result.skipped.push(`${step.label} (${parts.join(', ')} \u2014 skipped)`);
          throw keptRowsError(step, deletedIds.length, skipped, parts) || stepFailedError(step, new Error('the teardown stopped'));
        }
        if (pageStep && !guardedPages && absentIds.length) guard.effect('evidence', () => completePageDeletions(opts.workspaceDir, step.target.appUnique, absentIds, opts.env)); // a receipt settles on proven absence; a pending create (it may still land) and the check below do not
        // A removal that looked for its artifact itself and found none is a step that found nothing - the line and the counts a resolver that finds none gets - and not a deletion.
        // A guarded delete that answered and was then proven gone (a role: its delete answers no receipt) is not that: it is said as gone after its delete.
        let foundNothing = !deletedIds.length && !skipped.length && !answeredAbsentIds.length && absentIds.length;
        if (foundNothing && pageStep) {
          let pending = pageTeardownRecords(guard, pageReaders, opts, step);
          if (pending && typeof pending.then === 'function') pending = await pending;
          foundNothing = !pending.length;
        }
        if (foundNothing) {
          result.skipped.push(step.label);
          emit({ phase: step.phase, status: 'skip', skip: 'not-found', label: `${step.label} (not found)`, n: myN, total });
          continue;
        }
        (result.deleted[step.kind] = result.deleted[step.kind] || []).push(...deletedIds);
        if (pageStep) {
          if (!guardedPages) {
            guard.effect('evidence', () => completePageDeletions(opts.workspaceDir, step.target.appUnique, deletedIds, opts.env));
            // A page found under the id of a create that was never acknowledged and deleted: what the record stood for is settled - as far as anything can settle it. Only a delete
            // the service acknowledged settles it: an id that was only ABSENT (a 404, even one a read confirmed) is not, as the request may still land.
            // A request still in flight when the page is deleted can make it again, and nothing here can tell it cannot: a client can neither cancel a request it gave up on nor know when it can no longer arrive, so a
            // record kept "until it is settled" could never be consumed and --clear-workspace would wait for it for ever. Accepted, and said next to the build's own account of it (AGENTS.md, the pending records).
            // With no kind guarded the run is today's, which settles it on every page counted deleted (a tolerated 404 included).
            guard.effect('evidence', () => completePendingCreations(opts.workspaceDir, step.target.appUnique, guard.guardedKinds.length ? acknowledged : deletedIds, opts.env));
            for (const id of deletedIds) guard.settle(step.label, id); // reported only if a later step stops the run
          }
          let pending = pageTeardownRecords(guard, pageReaders, opts, step);
          if (pending && typeof pending.then === 'function') pending = await pending;
          if (pending.length) throw new Error(`proven pages remain undeleted: ${pending.map((p) => p.pageId).join(', ')}; keeping the manifest and solution`);
        }
        const notRemoved = skipped.filter((s) => s.reason === 'failed');
        if (parts.length) {
          result.skipped.push(`${heading} (${parts.join(', ')} \u2014 skipped)`);
        }
        // A tolerated removal that wholly failed (`tolerateFailure`) deleted nothing, so it is not an `ok` step: the
        // closing line counts `ok` steps as deleted, and so would count a row summary that is still there. It is a
        // kept step - non-fatal, as before, but said as what it is.
        if (!deletedIds.length && notRemoved.length) {
          emit({ phase: step.phase, status: 'skip', skip: 'kept', label: `${step.label} (kept \u2014 ${parts.join(', ')})`, n: myN, total });
          continue;
        }
        // Every row of the step kept because another app still uses it (delete-outcomes.js, cause 'shared': the guarded dashboard's
        // in-use refusal) deleted nothing either: a kept step, as a role another app uses is - counted kept in the closing line, not
        // deleted - and the run goes on. Its parts already say why ("1 kept - another app still uses it").
        if (!deletedIds.length && skipped.length && skipped.every((s) => s.reason === 'foreign' && s.cause === 'shared')) {
          emit({ phase: step.phase, status: 'skip', skip: 'kept', label: `${step.label} (${parts.join(', ')})`, n: myN, total });
          continue;
        }
        // Not counted as deleted, nor as skipped: a guarded delete that answered no receipt, after which a read proved the row gone - proof
        // it is gone, not that this request removed it. Said on the step's line only.
        const gone = answeredAbsentIds.length ? [`${answeredAbsentIds.length} gone after its delete answered (a read proved ${answeredAbsentIds.length > 1 ? 'them' : 'it'} gone)`] : [];
        const flowTables = deletedIds.length && facts.notes.has(step) ? [flowNote(facts.notes.get(step), true)] : []; const along = deletedIds.length && facts.goes.has(step) ? [facts.goes.get(step)] : [];
        if (flowTables.length) (result.deleted.processFlowTables = result.deleted.processFlowTables || []).push(...facts.notes.get(step).tables);
        const summary = [`${deletedIds.length} deleted`, ...flowTables, ...along, ...gone, ...parts].join(', ');
        emit({ phase: step.phase, status: 'ok', label: `${heading} (${summary})`, n: myN, total });
      } catch (err) {
        // A guarded step's failure is a survivor too - the fate of the rows it had not settled is unknown (delete-outcomes.js stepFailedError) - and the guard records it
        // before anything else; once the guard has stopped, the survivors are its own, whatever this error says. A table's last Main form refused is no survivor: it is settled below, as today.
        if (!guard.stopped && guard.isGuarded(step.kind) && !(err && err.lastMainFormRefusal)) guard.raise(err && err.keptRows ? err : stepFailedError(step, err));
        const stopped = guard.stopped;
        const shown = stopped && !(err && err.keptRows) ? stepFailedError(step, err) : err;
        result.ok = false;
        const message = errMsg(err);
        const entry = { step: step.label, message };
        result.errors.push(entry);
        if (stopped) result.survivors = guard.survivors();
        // The last Main form of a table: reported once the tables step has decided (settleDeferredForms), not as a failure now.
        if (step.kind === 'form' && err && err.lastMainFormRefusal && !stopped) {
          deferredForms.push({ step, n: myN, id: err.lastMainFormRefusal.id, entity: String(err.lastMainFormRefusal.entity).toLowerCase(), entry });
          await guard.effect('read', () => lastForms.refused(step, err.lastMainFormRefusal.id, myN));
        } else if (shown && shown.keptRows) {
          // A failure the guard words for itself (stepFailedError) keeps the failure's own words beside its line: they are why the rows are unsettled.
          emit({ phase: step.phase, status: 'skip', skip: shown.keptRows, label: shown.label, n: myN, total, ...(shown !== err ? { detail: message } : {}) });
        } else {
          emit({ phase: step.phase, status: 'error', label: step.label, n: myN, total, detail: message });
        }
        if (step.kind === 'genpage') pagesFailed = true;
        if (step.kind === 'businessRules') {
          // Whichever read or delete failed, the rule may still have an activated copy, and that copy
          // must outlive this run's table delete (see failedRulesByTable).
          const table = String(step.target.entity).toLowerCase();
          failedRulesByTable.set(table, [...(failedRulesByTable.get(table) || []), step.target.name]);
        }
        // Best-effort continue-on-error is right for the steps AFTER the dependency root is gone - one
        // undeletable view should not strand the rest. It is WRONG for the root itself (#587 item 5):
        // tables, forms, views and charts are COMPONENTS of the app module, so continuing past a failed
        // app delete strips a LIVE app of everything it renders and leaves it broken in the environment.
        // Stopping leaves a consistent app the operator can retry against.
        //
        // `err.appDeleted` marks the other case: the app row WAS removed and only a cascade cleanup step
        // failed. There the dependents are already orphaned, so continuing removes them rather than
        // leaving more behind.
        // A step that kept a row this teardown owns as protected or unresolved stops the run too (the guard has stopped), so no parent can remove the
        // row with it and no evidence is cleaned up; a re-run reads it again (the stop rule, engine/teardown/delete-outcomes.js).
        if ((step.kind === 'app' && !err.appDeleted) || stopped) {
          for (let i = myN; i < plan.length; i += 1) {
            const rest = plan[i];
            const why = stopped ? stoppedLabel(rest.label, step.label) : `${rest.label} (not attempted \u2014 the app was not deleted)`;
            result.skipped.push(why);
            // Never queried, so the environment says nothing about it: counted apart from "not found".
            emit({ phase: rest.phase, status: 'skip', skip: 'not-attempted', label: why, n: i + 1, total });
          }
          break;
        }
      }
    }
    if (deferredForms.length) await settleDeferredForms();
    return result;
  }

  return { KIND_HANDLERS, handlersFor, runTeardownSteps };
}

module.exports = { planTeardown, odataStr, deleteStep, createTeardownApply };
