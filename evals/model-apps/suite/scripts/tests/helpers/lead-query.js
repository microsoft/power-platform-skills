'use strict';
// The request address in an SDK error, without its query. From SDK commit 49ea472bb262 on, a connection error's message names the address it sent
// without the query (the error's `url` keeps it), where the recordings of earlier builds quote it whole:
//   HTTP 404 from https://contoso.crm.dynamics.com/api/data/v9.0/systemforms(<id>)?$select=formid: systemform With Id = <id> Does Not Exist
//   Transport failure reaching https://contoso.crm.dynamics.com/api/data/v9.0/EntityDefinitions?$select=LogicalName%2CSchemaName: socket hang up
// A test that holds today's text to an earlier recording reads the recording through this, so that is the one difference it allows; every other
// character, and a query anywhere but in that lead, is compared as recorded.
// The address may hold a space (a fixture puts `{view contoso_task}` for an id) and so may its query (`$filter=name eq 'x'`): it ends at `: ` or a full stop.
const LEAD = /((?:HTTP \d{3} from|Transport failure reaching) https?:\/\/(?:(?!: )[^?])+)\?.*?(?=: |\.(?:\s|$))/g;

/** `value` with each lead of every text in it (however deep) without its query. */
function withoutLeadQuery(value) {
  if (typeof value === 'string') return value.replace(LEAD, '$1');
  if (Array.isArray(value)) return value.map(withoutLeadQuery);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, held]) => [key, withoutLeadQuery(held)]));
  return value;
}

module.exports = { withoutLeadQuery };
