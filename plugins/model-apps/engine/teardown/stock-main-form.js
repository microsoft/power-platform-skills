'use strict';
// One step of a main form's teardown, shared by the kind's own handler (engine/teardown/apply.js KIND_HANDLERS) and the handler of an SDK
// whose deletes are guarded (engine/teardown/guarded.js): both call it only from their tables, through the run guard.
const { odataLit } = require('../contract/odata.js');
const { familiesOf } = require('../support/sdk-families.js'); // the SDK's members where the SDK places them

// Switches on again the main forms that the build switched off: the spec's form says so (`deactivateOtherMainForms`, which the build applies to a table
// of its own only), and the same run deletes the table with every form on it (engine/teardown/preflight.js `switchesBackOn`). Never called for any other
// form: a teardown neither switches on nor makes default a form of a table that stays.
//
// Why at all: our form is then the table's last one that is on, which Dataverse does not delete (0x8004F661). It would go with its table - but a
// sub-grid on it holds the other table's view, and that table's lookup holds this one, so neither table could go first (measured live: 400 for each).
// Best-effort: a failure means that the delete reports the platform's own answer. A default form needs nothing: Dataverse deletes it, and makes no
// other form the default (measured live).
async function switchOtherMainFormsOn(sdk, entityLogical, formIdToDelete) {
  if (typeof familiesOf(sdk).records.queryRecords !== 'function' || typeof sdk.updateRecord !== 'function') return;
  let forms;
  try {
    forms = await familiesOf(sdk).records.queryRecords('systemform', {
      select: ['formid', 'formactivationstate'],
      filter: `objecttypecode eq '${odataLit(entityLogical)}' and type eq 2`,
      top: 50,
    });
  } catch {
    return;
  }
  for (const f of forms || []) {
    if (String(f.formid) === String(formIdToDelete) || f.formactivationstate === 1) continue;
    try { await sdk.updateRecord('systemform', String(f.formid), { formactivationstate: 1 }); } catch { /* best-effort */ }
  }
}

module.exports = { switchOtherMainFormsOn };
