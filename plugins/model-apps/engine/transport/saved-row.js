'use strict';
// A view or a form as it was last saved, published or not, with the version it has: for a save whose answer was lost, where only the row itself says whether it arrived.
// https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveunpublished
const { requestClientOf } = require('./dataverse-requests.js');

const NAMES = Object.freeze({ savedqueries: 'savedqueryid', systemforms: 'formid' });
const isValue = (value) => value === null || ['string', 'number', 'boolean'].includes(typeof value);
const plain = (value) => (value === undefined || value === '' ? null : value);

/**
 * { row, version } with exactly `columns`, { gone: true } for the service's own "does not exist", or { why } when it could not be read whole.
 * @param {'savedqueries' | 'systemforms'} set
 */
async function savedRow(sdk, set, id, columns) {
  let answer;
  try {
    answer = await requestClientOf(sdk).get(`/${set}(${id})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=${[NAMES[set], ...columns, 'versionnumber'].join(',')}`);
  } catch (error) { return { why: (error && (error.code || error.message)) || 'no answer' }; }
  let body = answer && answer.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
  // { "error": { "code": "0x80040217", "message": "savedquery With Id = ... Does Not Exist" } }
  if (answer && answer.status === 404 && String(((body && body.error) || {}).code).toLowerCase() === '0x80040217') return { gone: true };
  if (!answer || !(answer.status >= 200 && answer.status < 300) || !body || typeof body !== 'object') return { why: `HTTP ${answer && answer.status}` };
  if (String(body[NAMES[set]]).toLowerCase() !== String(id).toLowerCase()) return { why: 'the answer was of another row' };
  const missing = columns.filter((name) => !(name in body) || !isValue(body[name]));
  if (missing.length) return { why: `the answer had no ${missing.join(', ')}` };
  return { row: Object.fromEntries(columns.map((name) => [name, body[name]])), version: versionOf(body['@odata.etag']) || String(body.versionnumber) };
}
// W/"5357"
const versionOf = (etag) => (/"(\d+)"/.exec(String(etag)) || [])[1];

/** Whether the saved row is what was sent, in every column that was. */
const isAsSent = (row, sent) => !!sent && Object.entries(sent).every(([name, value]) => name in row && plain(value) === plain(row[name]));

/**
 * What was sent of a row, for certain: the columns of the body of its PATCH, or null where one of them is no plain value.
 *   PATCH https://contoso.crm.dynamics.com/api/data/v9.0/systemforms(<id>)?$select=formid   { "formxml": "<form ...>", "name": "Loan", "type": 2, "objecttypecode": "contoso_loan" }
 */
function sentRow(body) {
  let row = body;
  if (typeof row === 'string') { try { row = JSON.parse(row); } catch { return null; } }
  const known = row !== null && typeof row === 'object' && Object.keys(row).length > 0 && Object.entries(row).every(([name, value]) => !name.includes('@') && isValue(value));
  return known ? { ...row } : null;
}

module.exports = { savedRow, isAsSent, sentRow, versionOf };