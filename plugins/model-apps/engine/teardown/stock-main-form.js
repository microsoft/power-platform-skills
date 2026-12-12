'use strict';
// One step of a main form's teardown, shared by the kind's own handler (scripts/host/sdk-teardown.js KIND_HANDLERS) and the handler of an SDK
// whose deletes are guarded (engine/teardown/guarded.js): both call it only from their tables, through the run guard.
const { odataLit } = require('../contract/odata.js');
const { familiesOf } = require('../support/sdk-families.js'); // the SDK's members where the SDK places them

// Before deleting a MAIN form the build promoted to the entity default (Gap 2), restore a stock
// main form as the active default - Dataverse refuses to delete the default form and refuses to
// leave a table with zero active main forms. Reactivates any deactivated stock forms and re-defaults
// one of them, which demotes our form so it becomes deletable. Best-effort: a failure just means the
// subsequent delete may report the platform's own error. Mirrors the build's promoteDefaultForm.
async function restoreStockMainForm(sdk, entityLogical, formIdToDelete) {
  if (typeof familiesOf(sdk).records.queryRecords !== 'function' || typeof sdk.updateRecord !== 'function') return;
  let forms;
  try {
    forms = await familiesOf(sdk).records.queryRecords('systemform', {
      select: ['formid', 'formactivationstate', 'isdefault'],
      filter: `objecttypecode eq '${odataLit(entityLogical)}' and type eq 2`,
      top: 50,
    });
  } catch {
    return;
  }
  const others = (forms || []).filter((f) => String(f.formid) !== String(formIdToDelete));
  for (const f of others) {
    if (f.formactivationstate !== 1) {
      try { await sdk.updateRecord('systemform', String(f.formid), { formactivationstate: 1 }); } catch { /* best-effort */ }
    }
  }
  if (others[0]) {
    try { await sdk.updateRecord('systemform', String(others[0].formid), { isdefault: true }); } catch { /* best-effort */ }
  }
}

module.exports = { restoreStockMainForm };
