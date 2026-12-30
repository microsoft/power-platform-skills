'use strict';
// The binds a sample row writes itself, `"<navigation property>@odata.bind": "/<set>(<id>)"`, held to the names the environment has. Dataverse tells these names apart by case and refuses the whole insert at one it
// does not have (400, "An undeclared property 'contoso_buyerid_account' ..."), after the tables and the rows ahead of it were written. The spec alone cannot say that a name is wrong (contract/sample-row-values.js
// miscasedBinds), so it is asked for, one read a column, and only where a bind's case is not the declared one.
const { sampleRecordsFor } = require('../../contract/app-spec.js');
const { miscasedBinds, writeBind } = require('../../contract/sample-row-values.js');
const { odataLit, odataFilterLiteral } = require('../../contract/odata.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { BuildHalt } = require('../../transport/halt.js');
const { RETRY } = require('../../transport/retry-policy.js');
const { keyOf, runEnded, goesOn, ok, written } = require('./sample-row-reads.js');

const lower = (name) => String(name).toLowerCase();

// The names `column` of a table has for its binds, one a table it can refer to: [] when there is no such column, or null when the answer does not say.
//   GET /EntityDefinitions(LogicalName='contoso_task')/ManyToOneRelationships?$select=ReferencingAttribute,ReferencingEntityNavigationPropertyName&$filter=ReferencingAttribute eq 'contoso_buyerid'
//   -> { "value": [ { "ReferencingAttribute": "contoso_buyerid", "ReferencingEntityNavigationPropertyName": "contoso_BuyerId_account" }, ... ] }
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/web-api-navigation-properties
async function namesOf(client, logical, column) {
  let res;
  try {
    res = await client.get(`/EntityDefinitions(LogicalName='${odataLit(logical)}')/ManyToOneRelationships?$select=ReferencingAttribute,ReferencingEntityNavigationPropertyName&$filter=ReferencingAttribute eq ${odataFilterLiteral(column)}`);
  } catch (thrown) {
    if (runEnded(thrown)) throw thrown;
    return null;
  }
  if (res && res.status === 404) return [];
  if (!ok(res) || !Array.isArray(res.body.value) || goesOn(res.body)) return null;
  const names = res.body.value.map((r) => r && r.ReferencingEntityNavigationPropertyName);
  return names.every((name) => typeof name === 'string' && name) ? names : null;
}

/** Stops at the first bind the environment has no name for. `stage` 'run': before the run's first write, so a column that is not there is one the run makes, as the spec writes it; else it is left to the insert. Null, and no promise, when nothing is to be asked. */
function refuseUnknownBinds(provision, spec, stage) {
  const binds = spec.entities.map((e) => [e, miscasedBinds(spec, e, sampleRecordsFor(spec, e))]).filter(([, found]) => found.length);
  return binds.length ? askForBinds(provision, spec, stage, binds) : null;
}
async function askForBinds(provision, spec, stage, binds) {
  for (const [e, found] of binds) {
    for (const { row, name, column, right } of found) {
      const client = provision && requestClientOf(provision);
      const there = client && typeof client.get === 'function' ? await namesOf(client, lower(e.schemaName), column) : null;
      const names = there && !there.length && stage === 'run' ? right : there;
      if (!names || !names.length || names.includes(name)) continue;
      const same = names.filter((n) => lower(n) === lower(name));
      throw new BuildHalt(`sample-data failed: sampleData['${keyOf(spec, lower(e.schemaName)) || e.schemaName}'][${row}]: '${name}@odata.bind' names no column of ${e.schemaName}: Dataverse tells these names apart by case, and would refuse the row. `
        + `${writeBind(same.length ? same : names)}. ${written(stage, e.schemaName)}`, { phase: 'sample-data', code: 'SAMPLE_DATA_BIND_UNKNOWN', recoverable: false, retry: RETRY.NEVER });
    }
  }
}

module.exports = { refuseUnknownBinds };
