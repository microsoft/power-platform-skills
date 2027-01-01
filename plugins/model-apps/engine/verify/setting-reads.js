'use strict';
// Two reads of a verify pass (verify-reader.js) that answer more in one request than the SDK's own: the columns of a table with what the spec can state
// about them, and the command rows of a table. A list of one page is one request, as before.
const { odataLit, odataFilterLiteral } = require('../contract/odata.js');
const { urlWithoutQuery } = require('../support/url-query.js');

const COLUMN_SELECT = 'LogicalName,SchemaName,DisplayName,AttributeType,IsCustomAttribute,RequiredLevel,IsValidForCreate,IsValidForRead,IsValidForUpdate,IsCustomizable';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
// An answer's body as an object. One that came as text is JSON that was cut off (it begins with "{"), or no JSON at all: a sign-in page.
const CUT_OFF = Symbol('cut off');
const bodyOf = (body) => (typeof body === 'string' && /^\uFEFF?\s*\{/.test(body) ? CUT_OFF : body);
const errorIn = (body) => (isObject(body) ? [body.error, body.Error].find((e) => isObject(e) && (typeof e.code === 'string' || typeof e.message === 'string')) : undefined);

// One page of a list, { rows, next }, under the rules the SDK reads its own lists by (findColumns, queryRecords), in its words and with its code: a page with
// an error beside its rows, one that is no list, and one that says there is more and gives no link to it are refused, never read as a shorter list.
//   { "error": { "code": "0x80040220", "message": "..." } }, { "Error": { ... } } and { "Message": "..." }    a refusal, by each of Dataverse's surfaces
//   { "value": [ ... ], "@Microsoft.Dynamics.CRM.morerecords": true }                                         more, and no "@odata.nextLink"
// features/setting-reads-real-bundle.test.js holds each answer to what the SDK makes of it.
async function readPage(client, path, what) {
  const absolute = /^https?:/i.test(path);
  const answer = absolute && typeof client.getAbsolute === 'function' ? await client.getAbsolute(path) : await client.get(path);
  const url = urlWithoutQuery(!absolute && typeof client.apiUrl === 'function' ? client.apiUrl(path) : path);
  const refuse = (status, why) => Object.assign(new Error(status > 0 ? `HTTP ${status} from ${url}: ${why}` : `Transport failure reaching ${url}: ${why}`), { code: 'CONNECTION_ERROR', statusCode: status, url });
  const { status } = answer;
  const body = bodyOf(answer.body);
  const error = errorIn(body);
  if (!(status >= 200 && status < 300)) {
    const said = [error && error.message, isObject(body) && body.Message, isObject(body) && body.message, typeof answer.body === 'string' && answer.body].find((words) => typeof words === 'string' && words);
    throw refuse(status, said || 'request failed');
  }
  if (error || body === CUT_OFF) throw refuse(0, `${what} paginated read returned a page with an error beside its rows; refusing to return partial results.`);
  const rows = isObject(body) ? body.value : undefined;
  const typed = (value) => (value === null ? 'null' : value === undefined ? 'undefined (missing)' : `a ${typeof value}`);
  if (!Array.isArray(rows)) throw refuse(status, `${what} paginated read returned a malformed page \u2014 expected an OData 'value' array but got ${typed(rows)}; refusing to return partial results.`);
  if (status === 202 || status === 206 || '@removed' in body || rows.some((row) => isObject(row) && '@removed' in row)) throw refuse(status, `${what} paginated read returned a page that is not complete; refusing to return partial results.`);
  const [link, more, count] = [body['@odata.nextLink'], body['@Microsoft.Dynamics.CRM.morerecords'], body['@odata.count']];
  const short = (why) => refuse(status, `${what} paginated read returned ${why}; cannot read the rest, and refusing to return partial results.`);
  if (link !== undefined && link !== null) {
    if (typeof link !== 'string' || !link) throw short(`a malformed @odata.nextLink (${typed(link)})`);
    return { rows, next: link };
  }
  if (more === true) throw short('a page that says more rows exist (@Microsoft.Dynamics.CRM.morerecords) but gives no @odata.nextLink to read them');
  if (more !== undefined && more !== null && more !== false) throw short(`a malformed @Microsoft.Dynamics.CRM.morerecords (${typed(more)})`);
  if (!rows.length && count !== undefined && Number(count) !== 0) throw short(`an empty page that counts ${Number.isSafeInteger(Number(count)) ? count : 'an unreadable number of'} row(s) (@odata.count)`);
  return { rows, next: null };
}

async function readRest(client, page, what) {
  const rows = [...page.rows];
  const followed = new Set();
  for (let { next } = page; next;) {
    if (followed.has(next)) throw Object.assign(new Error(`${what} aborting pagination \u2014 the server returned a repeated @odata.nextLink ('${next}'), which would loop indefinitely.`), { code: 'INVALID_ARGUMENT' });
    followed.add(next);
    const more = await readPage(client, next, what);
    rows.push(...more.rows);
    next = more.next;
  }
  return rows;
}

// A client that offers `chain()` (a read-only session's facade) is asked for one reader per list: a link is followed by it.
const readerOf = (client) => (typeof client.chain === 'function' ? client.chain() : client);

// The columns of a table, as the SDK's findColumns answers them (the name, the type), and with each column's own:
//   "RequiredLevel": { "Value": "ApplicationRequired", "CanBeChanged": true, "ManagedPropertyLogicalName": "canmodifyrequirementlevelsettings" },
//   "IsValidForCreate": true, "IsValidForRead": true, "IsValidForUpdate": false,
//   "IsCustomizable": { "Value": false, "CanBeChanged": false, ... }        a managed column no build can change
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/webapi/reference/attributemetadata
async function readVerifyColumns(from, logical) {
  const client = readerOf(from);
  const rows = await readRest(client, await readPage(client, `/EntityDefinitions(LogicalName='${odataLit(logical)}')/Attributes?$select=${encodeURIComponent(COLUMN_SELECT)}`, 'findColumns:'), 'findColumns:');
  return rows.map((a) => ({
    logicalName: a.LogicalName, schemaName: a.SchemaName || a.LogicalName, displayName: (a.DisplayName && a.DisplayName.UserLocalizedLabel && a.DisplayName.UserLocalizedLabel.Label) || '', attributeType: a.AttributeType || 'Unknown', isCustom: !!a.IsCustomAttribute,
    requiredLevel: a.RequiredLevel === undefined ? null : a.RequiredLevel,
    isValidForCreate: a.IsValidForCreate === undefined ? null : a.IsValidForCreate,
    isValidForRead: a.IsValidForRead === undefined ? null : a.IsValidForRead,
    isValidForUpdate: a.IsValidForUpdate === undefined ? null : a.IsValidForUpdate,
    customizable: isObject(a.IsCustomizable) && typeof a.IsCustomizable.Value === 'boolean' ? a.IsCustomizable.Value : null,
  }));
}

// The command rows of a table, { rows, whole }, or false when it has none. That it has some is what the first page says; `whole` is false when what follows
// that page could not be read, so what is not among the rows is not known to be missing. A button that calls a script, and the flyout above it, e.g.
//   { "appactionid": "<guid>", "type": 0, "buttonlabeltext": "Escalate", "onclickeventjavascriptfunctionname": "Ticket.escalate",
//     "OnClickEventJavaScriptWebResourceId": { "name": "contoso_/scripts/ticket.js" } }
//   { "appactionid": "<guid>", "type": 1, "buttonlabeltext": "More", "onclickeventjavascriptfunctionname": null, "OnClickEventJavaScriptWebResourceId": null }
// https://learn.microsoft.com/en-us/power-apps/developer/data-platform/reference/entities/appaction
async function readCommandRows(from, entity) {
  const client = readerOf(from);
  const what = `the command bar of ${entity}:`;
  const first = await readPage(client, `/appactions?$select=appactionid,type,buttonlabeltext,onclickeventjavascriptfunctionname&$expand=OnClickEventJavaScriptWebResourceId($select=name)&$filter=contextvalue eq ${odataFilterLiteral(String(entity).toLowerCase())}`, what);
  if (!first.rows.some((row) => row && row.appactionid)) return false;
  try { return { rows: await readRest(client, first, what), whole: true }; } catch { return { rows: first.rows, whole: false }; }
}

module.exports = { readVerifyColumns, readCommandRows };
