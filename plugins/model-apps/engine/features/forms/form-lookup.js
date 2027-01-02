'use strict';
const odataGuid = (value) => require('../../contract/odata-guid.js').odataGuid(value);
// Which deployed form a spec form names, and the one spelling of a form id the build, verify and teardown compare.
// Kept out of sdk-build.js so verify, teardown and the settlement modules can read it without loading the build engine.
const { FORM_TYPE_CODE, FORM_GUID_RE } = require('../../contract/app-spec.js');
const { odataLit } = require('../../contract/odata.js');
const { refusal } = require('../../support/refusal.js');
const { familiesOf } = require('../../support/sdk-families.js'); // the SDK's members where the SDK places them

// Resolve the id of an EXISTING deployed form to reconcile, disambiguating by TYPE (form names are unique
// only per (entity, type)). Returns the formid, or null when the form isn't deployed yet (-> a fresh create).
// Shared by the build's form phase AND the preflight op-diff discovery so both agree on the target.
//   - `def.formId` set -> resolve by id (the escape hatch for the residual same-(entity, type, name)
//     collision, e.g. two Main forms both named "Information"). Validated as a GUID because it is
//     interpolated UNQUOTED into an Edm.Guid OData filter, and confirmed to belong to the same table - so a
//     malformed / stale / foreign id fails loud instead of silently reconciling the wrong form.
//   - else -> query systemform by (objecttypecode, name, type eq <code>). A `formType:"Main"` edit thus
//     matches ONLY the Main form; same-named Quick View / Card siblings never block it. >1 match (two forms
//     share entity+type+name) throws an ACTIONABLE error telling the author to pin forms[].formId - we
//     refuse to guess rather than reconcile an arbitrary form (fail-closed).
//   - `recorded`: what the last build from this folder recorded for this form and the others of its table (state/deployed-baseline.js
//     recordedFor). The name is compared in the signed-in user's language alone, so a form renamed in it is found by its id, and one
//     that is another form of the spec is never taken for this one (features/stored-texts.js recordedRows).
async function resolveExistingFormId(provision, def, { tableNotInCache = 'absent', pinNotThere = null, recorded } = {}) {
  if (def.formId) {
    if (!FORM_GUID_RE.test(String(def.formId))) throw refusal(`form "${def.name}": formId '${def.formId}' is not a valid GUID`);
    const rows = await familiesOf(provision).records.queryRecords('systemform', { select: ['formid', 'objecttypecode', 'type', 'name'], filter: `formid eq ${odataGuid(def.formId)}`, top: 1 });
    const row = rows && rows[0];
    // A pinned id names an EXISTING form to reconcile. If it's ABSENT this is a stale/wrong pin, NOT a
    // create trigger - returning null would drop to the create path and mint a NEW form on EVERY rerun
    // (the pin stays in the spec), silently accumulating duplicate forms. Fail loud instead.
    // `pinNotThere(formId)` (the teardown, which makes nothing) is asked for a second answer, by the row's saved layer: a pinned form an earlier run deleted
    // is then null, nothing to delete, as a form found by its name is. No other form is looked for in its place.
    if (!row && pinNotThere && Array.isArray(rows) && require('../../support/query-completeness.js').hasMoreOf(rows) !== true && (await pinNotThere(def.formId)) === true) return null;
    if (!row) throw refusal(`form "${def.name}": pinned formId ${def.formId} does not exist on this environment \u2014 remove the pin to create a new form, or correct the id`);
    // The pin must point at the SAME (table, type, name) the spec intends. reconcileForm blindly pushes the
    // spec layout onto whatever id it gets, so a wrong pin (a Quick View id under formType:"Main", a form on
    // another table, or an unrelated form) would CORRUPT that form. The pin's only legitimate use - two
    // forms with identical (entity, type, name) - matches all three, so validating all three never rejects
    // a valid pin, only a mistaken one.
    const wantType = FORM_TYPE_CODE[def.formType || 'Main'];
    if (String(row.objecttypecode).toLowerCase() !== String(def.entityLogicalName).toLowerCase()) {
      throw refusal(`form "${def.name}": formId ${def.formId} belongs to table '${row.objecttypecode}', not '${def.entityLogicalName}'`);
    }
    if (wantType != null && row.type != null && Number(row.type) !== wantType) {
      throw refusal(`form "${def.name}": formId ${def.formId} is a type-${row.type} form but the spec declares formType "${def.formType || 'Main'}" (type ${wantType}) \u2014 pin a form of the matching type`);
    }
    if (row.name != null && String(row.name).toLowerCase() !== String(def.name).toLowerCase()) {
      throw refusal(`form "${def.name}": formId ${def.formId} is named '${row.name}', not '${def.name}' \u2014 pin the form whose name matches the spec`);
    }
    return String(row.formid);
  }
  const typeCode = FORM_TYPE_CODE[def.formType || 'Main'];
  // A known formType always maps to a code; an unknown one falls back to a name-only match (no worse than
  // the old behavior, and authored formType is lint-constrained to Main/QuickCreate/QuickView anyway).
  const typeFilter = typeCode != null ? ` and type eq ${typeCode}` : '';
  let rows;
  try {
    rows = await familiesOf(provision).records.queryRecords('systemform', {
      select: ['formid'],
      filter: `objecttypecode eq '${odataLit(def.entityLogicalName)}' and name eq '${odataLit(def.name)}'${typeFilter}`,
      top: 2,
    });
  } catch (err) {
    // A brand-new table isn't in the metadata cache yet, so filtering `objecttypecode eq '<t>'` 400s with
    // "The entity with a name = '<t>' ... was not found in the MetadataCache". A form on a table that does
    // not exist definitionally does not exist, so treat this as NOT FOUND (-> build creates it, preflight
    // has nothing to prune, teardown nothing to delete) - mirroring the SDK findArtifact this replaced,
    // which swallowed it. This must NOT swallow a transient/real failure: re-throw anything else so the
    // fail-closed preflight still refuses to write when it truly can't verify safety.
    // Dataverse error shape: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/compose-http-requests-handle-errors#parse-errors-from-the-response
    // But the same answer (code 0x80041102) is also the platform's metadata-cache LAG on a table that exists and was created moments
    // ago (#796), so the answer alone never proves the table, and with it the form, absent. `tableNotInCache` says what the caller makes
    // of it:
    //   'absent' (the default): null, as above - for a caller that only reads and writes nothing on a miss (verify);
    //   'fail': the failure as it came - the build's form step, where a null would create a second form of the same name, and the teardown, whose
    //     runner asks for the proof itself;
    //   a function: the caller's own proof that the table is absent (`await tableNotInCache(err)` answers true) - the preflight,
    //     which must not skip its removal gate for a form that is there; anything but a proof of absence keeps the failure.
    if (err && /not found in the MetadataCache/i.test(String(err.message || ''))) {
      if (tableNotInCache === 'absent') return null;
      if (typeof tableNotInCache === 'function' && (await tableNotInCache(err)) === true) return null;
      throw err;
    }
    throw err;
  }
  let found = (rows || []).map((row) => String(row.formid));
  if (recorded && require('../../state/deployed-baseline.js').namesAnother(recorded, found)) found = await require('../stored-texts.js').recordedRows(provision, { kind: 'form', table: def.entityLogicalName, name: def.name, type: typeCode }, found, recorded);
  if (found.length > 1) {
    throw refusal(`form "${def.name}" (${def.formType || 'Main'}) on ${def.entityLogicalName}: ${found.length} forms share this table, type, and name \u2014 pin the exact one with forms[].formId (e.g. "${found[0]}")`);
  }
  return found.length ? found[0] : null;
}

function normalizeFormId(value) {
  return String(value || '').trim().replace(/^\{+|\}+$/g, '').toLowerCase();
}

module.exports = { resolveExistingFormId, normalizeFormId };
