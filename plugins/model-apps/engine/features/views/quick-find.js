'use strict';
// Quick Find columns and Dataverse search, declared on a table:
//
//   entities[].quickFind              { findColumns: ['name', 'emailaddress1'] }
//   entities[].searchEnabled          true | false
//   entities[].changeTrackingEnabled  true   (only `true` - tracking cannot be switched off)
//
// The Quick Find FIND columns are what a grid's search box (and a lookup's search) match typed
// text against. They live in the table's Quick Find VIEW, in its `<filter isquickfindfields="1">`;
// the SDK models that filter as `ViewArtifact.findColumns` (cds-maker-sdk.d.ts) and refuses a typed
// write it cannot represent faithfully (`view-find-filter-unsupported`). This module:
//   1. resolves the ONE Quick Find view by the SDK's exact-one rule - the single listed view with
//      `queryType === 4 && isDefault` (a table can hold several querytype-4 views, and more than
//      one default; zero or several is ambiguous, and nothing is guessed);
//   2. fetches it, and writes `findColumns` only when the declared list differs from the stored
//      one, so an ordinary rebuild sends nothing;
//   3. records the Quick Find view's publication (Quick Find uses the list once the view is published;
//      the view's publish publishes its table).
// The rest of the view - its template conditions (`statecode eq 0`), columns, sort and the find
// filter's own attributes - round-trips through the SDK's bags untouched.
//
// Search (searchEnabled/changeTrackingEnabled) is a TABLE flag written by the table phase; this
// module only checks the request against the table's live settings (`checkSearchRequest`): turning
// search on for an untracked table needs `changeTrackingEnabled: true` in the same spec. Tracking is
// one-way, so it is never inferred, and the organization-wide search switch is never touched.

const {
  emptyResult,
  operation,
  refusal,
  readFailure,
  isAuthorized,
  pushIfChanged,
  pushRefusalText,
  commitPublication,
  withWriteReceipt,
} = require('../../contract/declared-reconcile.js');
const { validateQuickFindSpec } = require('../../contract/quick-find.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

/**
 * Check a search request against the table's live settings - the `tables[]` entry of the SDK's
 * `getSearchSettings({ tables: [entity] })` (SearchSettings in cds-maker-sdk.d.ts: { changeTrackingEnabled,
 * syncToSearchIndex, searchEnabled, canEnableSearch, ... }). Returns null when the request may go
 * ahead, else a refusal. A table missing from the answer is refused, never assumed.
 */
function checkSearchRequest(entityName, entity, liveTable) {
  const key = `${entityName}/search`;
  if (!entity || entity.searchEnabled !== true) return null;
  if (!liveTable) return refusal(key, 'search-table-unreadable', 'the table\'s search settings could not be read, so search was not turned on');
  if (liveTable.canEnableSearch === false) return refusal(key, 'search-not-allowed', 'this table cannot be added to Dataverse search');
  if (liveTable.changeTrackingEnabled !== true && entity.changeTrackingEnabled !== true) {
    return refusal(key, 'search-needs-change-tracking', 'Dataverse search needs change tracking on this table; add changeTrackingEnabled: true to turn it on (it cannot be turned off again)');
  }
  return null;
}

/**
 * What a verify step should find for a table's Quick Find/search declaration: the stored find
 * list (exact, in order) and, when search was requested, the table's search flags. A configured
 * index does NOT prove the index holds rows; the projection says so by carrying no row claim.
 */
function expectedQuickFindProjection(entityName, entity) {
  const out = { table: entityName };
  if (entity && entity.quickFind && Array.isArray(entity.quickFind.findColumns)) {
    out.findColumns = entity.quickFind.findColumns.map((c) => String(c).toLowerCase());
  }
  if (entity && typeof entity.searchEnabled === 'boolean') out.searchEnabled = entity.searchEnabled;
  if (entity && entity.changeTrackingEnabled === true) out.changeTrackingEnabled = true;
  return out;
}

const lower = (list) => (list || []).map((c) => String(c).toLowerCase());
const sameList = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/**
 * Plan one table's Quick Find edit. GET only.
 * Returns { key, entity, viewId, desired, stored, operations, refused, unknown }.
 */
async function planQuickFind({ entity, quickFind, sdk }, ctx = {}) {
  const key = `${entity}/quickFind`;
  const plan = { key, entity, viewId: null, desired: null, stored: null, operations: [], refused: [], unknown: [] };
  if (!quickFind || !Array.isArray(quickFind.findColumns)) return plan;
  const shape = validateQuickFindSpec({ quickFind });
  if (shape.length) {
    plan.refused.push(refusal(key, 'quick-find-spec-invalid', 'the declared Quick Find list is not a list of distinct column names'));
    return plan;
  }
  plan.desired = lower(quickFind.findColumns);

  let listed;
  try {
    listed = await familiesOf(sdk).session.fetchArtifactList('view', { entityLogicalName: entity });
  } catch (err) {
    // The read's own failure is kept with the finding (sdk-build.js tells the lag of a table it just created by it).
    plan.unknown.push(readFailure(key, 'quick-find-views-unreadable', 'the table\'s views could not be listed, so its Quick Find view could not be found', err));
    return plan;
  }
  const mine = (listed || []).filter((v) => v && String(v.entityLogicalName || entity).toLowerCase() === entity.toLowerCase());
  // A summary without queryType/isDefault is an incomplete list (an older bundle): it cannot prove
  // there is exactly one candidate, so it is refused rather than read as "not a Quick Find view".
  if (mine.some((v) => typeof v.queryType !== 'number' || typeof v.isDefault !== 'boolean')) {
    plan.refused.push(refusal(key, 'quick-find-list-incomplete', 'the view list did not say which view is the Quick Find view'));
    return plan;
  }
  const candidates = mine.filter((v) => v.queryType === 4 && v.isDefault === true);
  if (candidates.length === 0) {
    plan.refused.push(refusal(key, 'quick-find-view-not-found', 'the table has no default Quick Find view, so the find columns were not written'));
    return plan;
  }
  if (candidates.length > 1) {
    plan.refused.push(refusal(key, 'quick-find-view-ambiguous', 'the table has more than one default Quick Find view; none was chosen'));
    return plan;
  }
  plan.viewId = String(candidates[0].id);

  let view;
  try {
    await familiesOf(sdk).session.fetchArtifact('view', plan.viewId);
    view = await familiesOf(sdk).session.getArtifact('view', plan.viewId);
  } catch (err) {
    plan.unknown.push(readFailure(key, 'quick-find-view-unreadable', 'the Quick Find view could not be read', err));
    return plan;
  }
  if (!view || !Array.isArray(view.findColumns)) {
    // `undefined` is NOT "no find columns" in the SDK: it means the stored find filter cannot be
    // represented as a list (a literal constraint, a nested or join-scoped filter), and a typed
    // write would discard what the list cannot show.
    plan.refused.push(refusal(key, 'quick-find-filter-unsupported', 'the Quick Find view\'s find filter cannot be represented as a list of columns; it was left as it is'));
    return plan;
  }
  plan.stored = lower(view.findColumns);
  if (sameList(plan.stored, plan.desired)) {
    plan.operations.push(operation({ key, kind: 'quickFind', target: plan.viewId, action: 'noChange' }));
    return plan;
  }
  const removed = plan.stored.filter((c) => !plan.desired.includes(c));
  if (plan.desired.length === 0 && !isAuthorized(ctx.authorizedDestructive, key)) {
    // An empty list leaves the search box matching nothing - destructive, so it needs the build's
    // normal plan authorization.
    plan.refused.push(refusal(key, 'quick-find-empty-not-authorized', 'an empty find list removes every Quick Find column; it needs approval'));
    return plan;
  }
  plan.operations.push(operation({
    key,
    kind: 'quickFind',
    target: plan.viewId,
    action: 'update',
    destructive: removed.length > 0,
    publicationScopes: [{ type: 'entity', table: entity }],
  }));
  return plan;
}

/**
 * Apply a Quick Find plan: write the list, push only on a real change; the table publish is queued
 * only when the result settles cleanly (commitPublication).
 */
async function applyQuickFind(plan, { sdk }, ctx = {}) {
  return commitPublication(ctx, await applyQuickFindPlan(plan, sdk));
}

async function applyQuickFindPlan(plan, sdk) {
  const result = emptyResult();
  result.refused.push(...plan.refused);
  result.unknown.push(...plan.unknown);
  const op = plan.operations[0];
  if (!op || plan.refused.length || plan.unknown.length) return result;
  if (op.action === 'noChange') {
    result.unchanged.push({ key: plan.key, kind: 'quickFind', id: plan.viewId });
    return result;
  }
  try {
    await sdk.updateElement('view', plan.viewId, '/findColumns', plan.desired.slice());
  } catch {
    // The SDK validates the list as it is written (a duplicate, a non-name) - a local refusal.
    result.refused.push(refusal(plan.key, 'quick-find-rejected', 'the SDK refused the find list before anything was sent'));
    return result;
  }
  const pushed = await pushIfChanged(sdk, 'view', plan.viewId);
  if (pushed.outcome === 'unchanged') {
    result.unchanged.push({ key: plan.key, kind: 'quickFind', id: plan.viewId });
  } else if (pushed.outcome === 'saved') {
    result.saved.push({ key: plan.key, kind: 'quickFind', id: plan.viewId });
    // A view scope: the build's view publisher publishes the Quick Find view (and with it the table),
    // or owes the table to the publish phase, exactly as for any reconciled view.
    result.pendingPublish.push({ key: plan.key, scope: { type: 'view', id: plan.viewId, table: plan.entity } });
  } else if (pushed.outcome === 'refused') {
    // e.g. view-find-column-type-unsupported (a NEW decimal/identifier column has no search
    // template) or view-find-column-unresolved (no such column), thrown before a request is made;
    // or a push the SDK answered as not saved, which does not say whether one was (pushRefusalText).
    result.refused.push({ ...refusal(plan.key, 'quick-find-rejected', pushRefusalText(pushed, 'the find list')), rules: pushed.rules || [] });
  } else {
    // The write may have been stored: recorded (withheld) for the publication barrier.
    result.pendingPublish.push({ key: plan.key, scope: { type: 'view', id: plan.viewId, table: plan.entity } });
    result.unknown.push(withWriteReceipt(refusal(plan.key, 'quick-find-write-unknown', 'the Quick Find write did not report its outcome; check the view'), pushed));
  }
  return result;
}

module.exports = {
  validateQuickFindSpec,
  checkSearchRequest,
  expectedQuickFindProjection,
  planQuickFind,
  applyQuickFind,
};
