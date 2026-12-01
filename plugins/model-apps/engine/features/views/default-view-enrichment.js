'use strict';
// The columns the build gives a table's default views, which tables get them, and what a part-way enrichment had saved.
// Kept out of sdk-build.js so verify, teardown and the settlement modules can read it without loading the build engine.
const { lookupColumnsFor } = require('../../contract/app-spec.js');

// Pick a "good" default-view column set: the primary name column plus up to DEFAULT_VIEW_MAX_EXTRA
// meaningful declared columns (in declared order), skipping wide/opaque types that read poorly in a
// grid. Used to enrich the auto-generated "Active/Inactive <Entity>" views (which ship with only
// the primary column).
//
// #7 (drop "Created On" from enriched default views): this set only ever contains declared spec
// columns (primary + scalars + relationship lookups) — never the stock `createdon`. The vendored
// SDK's enrichDefaultViews REPLACES the view's /columns with this array and then reconciles the
// fetchxml + grid to exactly this set (removing the Dataverse-shipped createdon cell/attribute), so
// the enriched default views ship without Created On. See cds-maker-sdk view serializer f3()/v3().
const DEFAULT_VIEW_MAX_EXTRA = 6;
const DEFAULT_VIEW_SKIP_TYPES = new Set(['Memo', 'File', 'Image']);
function defaultViewColumns(spec, entity, opts = {}) {
  const primary = entity.primaryAttribute.schemaName.toLowerCase();
  const includeLookups = opts.includeLookups !== false;
  // #2 / Gap 6: parent lookups are the key "which parent?" columns and must NOT be truncated by the cap
  // (before, scalars filled the cap first and a lookup-heavy table dropped its parent links). Reserve the
  // lookups' slots up front so scalar columns fill only the REMAINING budget, then always append every
  // lookup. Teardown passes { includeLookups:false } to get the lookup-free reset set (a lookup column on
  // an un-deletable default view would otherwise block the relationship's delete), so no slots are
  // reserved on that path and scalars fill the full cap.
  const lookups = includeLookups ? lookupColumnsFor(spec, entity.schemaName.toLowerCase()) : [];
  const scalarBudget = Math.max(0, DEFAULT_VIEW_MAX_EXTRA - lookups.length);
  const picked = [{ name: primary, width: 300, order: 0 }];
  const chosen = new Set([primary]);
  for (const c of entity.columns || []) {
    if (picked.length - 1 >= scalarBudget) break; // -1: exclude the primary from the extra-column count
    const logical = c.schemaName.toLowerCase();
    if (chosen.has(logical)) continue;
    if (DEFAULT_VIEW_SKIP_TYPES.has(c.type)) continue;
    chosen.add(logical);
    picked.push({ name: logical, width: 150, order: picked.length });
  }
  for (const lk of lookups) {
    if (chosen.has(lk.logical)) continue;
    chosen.add(lk.logical);
    picked.push({ name: lk.logical, width: 150, order: picked.length });
  }
  return picked;
}

// True when a table has enough declared columns to make enriching its default views worthwhile
// (opt out per-entity with enrichDefaultViews:false).
//
// `existing: true` tables are excluded outright. Enrichment REPLACES the Active/Inactive views'
// column set, and `existing` means "this build did not create this table and cannot prove it owns
// it" — the same reasoning that stops teardown from deleting such a table. Rewriting another app's
// default views is destructive and unrecoverable from here, whereas leaving them alone costs
// nothing. This matters most for a `download -> rebuild` round trip: `download-model-app` flags
// every recovered table `existing: true` precisely because ownership is unprovable.
function enrichesDefaultViews(spec, entity) {
  if (!entity) return false;
  // An `existing: true` table is excluded UNLESS the author explicitly opts in. Enrichment REPLACES
  // the Active/Inactive views' column set, and `existing` means this build did not create the table
  // and cannot prove it owns it — the same reasoning that stops teardown from deleting it. Rewriting
  // another app's default views is destructive and unrecoverable from here. This matters most for a
  // `download -> rebuild` round trip: `download-model-app` flags every recovered table `existing`
  // precisely because ownership is unprovable.
  //
  // `enrichDefaultViews: true` is honoured as a deliberate override, because judging "this reused
  // table really is mine" is exactly the call an author can make and this code cannot.
  if (entity.existing === true && entity.enrichDefaultViews !== true) return false;
  return entity.enrichDefaultViews !== false && defaultViewColumns(spec, entity).length >= 2;
}

// What a DEFERRED `enrichDefaultViews(…, { publish: false })` had already saved when it failed
// part-way. The SDK attaches that record to the error under a global-registry symbol (its
// exported `readPartialEnrichment`, declared in scripts/vendor/cds-maker-sdk.v2.d.ts) and looks for it on the error and its `cause` chain; this
// reads it the same way, because the engine is handed an SDK instance and never imports the bundle.
// Those saves are not published, so dropping the record would drop the only proof a publish is owed.
const PARTIAL_ENRICHMENT = Symbol.for('cds-maker-sdk.partialDefaultViewEnrichment');
function partialEnrichment(error) {
  let current = error;
  for (let depth = 0; current && typeof current === 'object' && depth < 8; depth += 1) {
    const value = current[PARTIAL_ENRICHMENT];
    if (value && typeof value === 'object') return value;
    current = current.cause;
  }
  return undefined;
}

module.exports = { defaultViewColumns, enrichesDefaultViews, partialEnrichment, DEFAULT_VIEW_MAX_EXTRA };
