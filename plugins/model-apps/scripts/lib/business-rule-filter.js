'use strict';
// The workflows filter that selects a business rule's definition row (pure).
// Kept out of sdk-build.js so verify, teardown and the settlement modules can read it without loading the build engine.
const { odataLit } = require('../../engine/contract/odata.js');

// A business-rule row filter that selects only the DEFINITION, never the platform's activated copy.
//
// LIVE-MEASURED. Activating a business rule makes Dataverse create a SECOND `workflows` row:
//   type=1, parentworkflowid=(none)  -> the definition the author wrote
//   type=2, parentworkflowid=<def>   -> the platform's activated copy of it
// That pair is normal for every activated process, and the vendored SDK's own orphan probe filters
// `category eq 2 and type eq 1` for exactly this reason.
//
// Omitting `type` is not cosmetic: it made the build try to deactivate and delete the activated copy
// (which the platform refuses, 405), emit a false "the SDK created a duplicate" warning, and would
// have made `--verify` fail EVERY active business rule as "duplicated".
//
// category 2 = Business Rule; type 1 = definition, 2 = activated copy.
// See: https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/workflow
function businessRuleFilter(name, entityLogical) {
  return `category eq 2 and type eq 1 and name eq '${odataLit(name)}' and primaryentity eq '${odataLit(String(entityLogical).toLowerCase())}'`;
}

module.exports = { businessRuleFilter };
