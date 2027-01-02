'use strict';
// A view or a form as it was last saved, published or not, with the version it has: for a save whose answer was lost, where only the row itself says whether it arrived.
// https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrieveunpublished
const { requestClientOf } = require('./dataverse-requests.js');

const NAMES = Object.freeze({ savedqueries: 'savedqueryid', systemforms: 'formid' });
const isValue = (value) => value === null || ['string', 'number', 'boolean'].includes(typeof value);
const plain = (value) => (value === undefined || value === '' ? null : value);
// Without these there is no view and no form: an answer that lacks one is not whole.
const CONTENT = new Set(['layoutxml', 'formxml']);

// The service does not store the XML of a form as it was sent (live-verified): &apos; comes back as ', white space between elements is dropped, and <x></x> becomes <x />.
//   sent    <label description="Kim&apos;s" languagecode="1033"></label> <data />
//   stored  <label description="Kim's" languagecode="1033" /><data />
// An XML that says its white space counts, or holds a text as it stands, is not touched: taken for the same wrongly, it would clear somebody's change.
const AS_IT_IS = /<!\[CDATA\[|\bxml:space\b/i;
const PART = /<(?:"[^"]*"|'[^']*'|[^<>"'])*>|[^<]+/g;
function asStored(xml) {
  const parts = AS_IT_IS.test(xml) ? [] : xml.match(PART) || [];
  if (parts.join('') !== xml) return xml; // not read: compared as it is
  const out = [];
  for (const part of parts) {
    const text = part.replace(/&apos;/g, "'");
    if (!part.startsWith('<')) { if (part.trim()) out.push(text); continue; }
    const last = out[out.length - 1] || '';
    const [, closes] = /^<\/([^\s>]+)\s*>$/.exec(part) || [];
    if (closes && last.startsWith(`<${closes}`) && /^[\s>]/.test(last.slice(closes.length + 1)) && !last.endsWith('/>')) out[out.length - 1] = `${last.slice(0, -1).trimEnd()}/>`;
    else out.push(text.replace(/\s*\/>$/, '/>'));
  }
  return out.join('');
}
/** Whether two values of a column are the same to the service: an empty text is none, and XML is compared as it is stored. */
const isSame = (name, one, other) => plain(one) === plain(other) || (/xml$/.test(name) && typeof one === 'string' && typeof other === 'string' && asStored(one) === asStored(other));

/**
 * { row, version } with exactly `columns`, { gone: true } for the service's own "does not exist", or { why } when it could not be read whole. A column that holds nothing is left
 * out of the answer of RetrieveUnpublished (live-verified: a description saved as ""), where a plain read answers null; it is null here.
 * `published`: the plain read of the row instead. Its version is the one the SDK's copy carries, and is another than the saved one while a saved change is not published (live-verified: of a
 * view it moves with every save, one below the saved one; of a form only with a publish).
 * @param {'savedqueries' | 'systemforms'} set
 */
async function savedRow(sdk, set, id, columns, { published = false } = {}) {
  let answer;
  try {
    answer = await requestClientOf(sdk).get(`/${set}(${id})${published ? '' : '/Microsoft.Dynamics.CRM.RetrieveUnpublished()'}?$select=${[NAMES[set], ...columns, 'versionnumber'].join(',')}`);
  } catch (error) { return { why: (error && (error.code || error.message)) || 'no answer' }; }
  let body = answer && answer.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
  // { "error": { "code": "0x80040217", "message": "savedquery With Id = ... Does Not Exist" } }
  if (answer && answer.status === 404 && String(((body && body.error) || {}).code).toLowerCase() === '0x80040217') return { gone: true };
  if (!answer || !(answer.status >= 200 && answer.status < 300) || !body || typeof body !== 'object') return { why: `HTTP ${answer && answer.status}` };
  if (String(body[NAMES[set]]).toLowerCase() !== String(id).toLowerCase()) return { why: 'the answer was of another row' };
  const row = Object.fromEntries(columns.map((name) => [name, body[name] === undefined ? null : body[name]]));
  const missing = columns.filter((name) => !isValue(row[name]) || (row[name] === null && CONTENT.has(name)));
  if (missing.length) return { why: `the answer had no ${missing.join(', ')}` };
  return { row, version: versionOf(body['@odata.etag']) || String(body.versionnumber) };
}
// W/"5357"
const versionOf = (etag) => (/"(\d+)"/.exec(String(etag)) || [])[1];

/** Whether the saved row is what was sent, in every column that was. */
const isAsSent = (row, sent) => !!sent && Object.entries(sent).every(([name, value]) => name in row && isSame(name, value, row[name]));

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

module.exports = { savedRow, isSame, isAsSent, sentRow, versionOf };