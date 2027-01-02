'use strict';
// How a teardown reads the facts it decides by: a list is whole or it is no list, a row says what it was asked for, and a table is not there only when the list of
// tables says so. Anything else is an Unread, on which nothing is deleted. Used by preflight.js and what it settles, and by what the run reads on its way.
const { odataFilterLiteral, odataLit } = require('../contract/odata.js');
const { FORM_GUID_RE } = require('../contract/app-spec.js');
const { collectionRows } = require('../managed/app-components.js');
const { declaredCount } = require('../managed/systemform-inventory.js');
const { errMsg } = require('../support/err-msg.js');
const { odataGuid } = require('../contract/odata-guid.js');

const low = (value) => String(value === undefined || value === null ? '' : value).toLowerCase();

// A fact that could not be established: `service` the code of the answer that refused it, `disagrees` whether answers to it contradict each other.
class Unread extends Error {
  constructor(what, why, { service = null, disagrees = false } = {}) {
    super(`${what[0].toUpperCase()}${what.slice(1)} could not be read (${why})`);
    this.unread = true;
    this.what = what;
    this.service = service;
    this.disagrees = disagrees;
  }
}

// Every row of a list, or Unread. collectionRows follows the pages and refuses an answer that is no list; the marks an answer may carry about its own
// completeness are read here, on the way:
//   { "value": [], "@Microsoft.Dynamics.CRM.morerecords": true }      more rows, and no link to them
//   { "@odata.count": 2, "value": [ <one row> ] }                     more rows than came
//   HTTP 202 or 206 with a list; a row { "@removed": { ... } }         no completed read, and no row
async function rowsOf(client, path, what, says) {
  const marks = { declared: 0, cut: false, service: null, status: 200 };
  let rows;
  try {
    rows = await collectionRows(watched(client, marks), path, what);
  } catch (error) {
    throw new Unread(what, errMsg(error).replace(`${what}: `, ''), { service: marks.service }); // collectionRows puts the label it was given first
  }
  if (marks.status !== 200) throw new Unread(what, `HTTP ${marks.status}: it is not a completed read`);
  if (marks.cut || rows.length < marks.declared) throw new Unread(what, 'the answer says that more rows exist than it holds');
  if (!rows.every((row) => row !== null && typeof row === 'object' && row['@removed'] === undefined && says(row))) throw new Unread(what, 'a row does not say what was asked for');
  return rows;
}

// The client, with what its answers say of their own completeness noted in `marks`, and the code of one that refused, e.g. { "error": { "code": "0x80041102" } }.
// A read-only session follows a page only on the chain that its first page issued (collectionRows asks for one), so `chain` is handed on.
function watched(client, marks) {
  const seen = (response) => {
    const body = response && response.body;
    if (response && response.status > 200 && response.status < 300) marks.status = response.status;
    if (body !== null && typeof body === 'object') {
      marks.declared = Math.max(marks.declared, declaredCount(body) || 0);
      if (body['@Microsoft.Dynamics.CRM.morerecords'] === true && body['@odata.nextLink'] === undefined) marks.cut = true;
      if (response.status >= 400 && body.error && typeof body.error.code === 'string') marks.service = body.error.code.toLowerCase();
    }
    return response;
  };
  const out = { get: async (at) => seen(await client.get(at)) };
  if (typeof client.getAbsolute === 'function') out.getAbsolute = async (at) => seen(await client.getAbsolute(at));
  if (typeof client.apiUrl === 'function') out.apiUrl = (at) => client.apiUrl(at);
  if (typeof client.chain === 'function') out.chain = () => watched(client.chain(), marks);
  return out;
}

const isId = (value) => typeof value === 'string' && FORM_GUID_RE.test(value);
const isYesNo = (value) => typeof value === 'boolean';
// Whether `text` names `name`, as a whole name: `contoso_ticket` is not named by `contoso_ticketid`, nor by the script `contoso_ticket.js`.
const names = (text, name) => {
  const wanted = low(name);
  if (!wanted) return false;
  for (let at = text.indexOf(wanted); at >= 0; at = text.indexOf(wanted, at + 1)) {
    if (!/[a-z0-9_.]/.test(text[at - 1] || ' ') && !/[a-z0-9_.]/.test(text[at + wanted.length] || ' ')) return true;
  }
  return false;
};

// The answer to one read, whatever its status; one that never came is Unread.
async function answerTo(client, path, what) {
  try {
    return (await client.get(path)) || {};
  } catch (error) {
    throw new Unread(what, errMsg(error));
  }
}

// Whether a table is proven not to be there: by the list of tables filtered to its name, whole and empty (as guarded.js tableProvenGone asks it). A list that
// can not be read refuses the run.
async function goneTable(client, table) {
  const rows = await rowsOf(client, `/EntityDefinitions?$select=LogicalName&$filter=LogicalName eq ${odataFilterLiteral(table)}`, `whether table ${table} is there`, (row) => low(row.LogicalName) === table);
  return rows.length === 0;
}

// One table's definition, or null when the list of tables says that there is none: a 404 alone does not.
async function definitionOf(client, table, columns, expand = '') {
  const what = `table ${table}`;
  let response;
  try {
    response = await client.get(`/EntityDefinitions(LogicalName='${odataLit(table)}')?$select=${['LogicalName', ...columns].join(',')}${expand && `&$expand=${expand}`}`);
  } catch (error) {
    throw new Unread(what, errMsg(error));
  }
  if (response && response.status === 404) {
    if (await goneTable(client, table)) return null;
    throw new Unread(what, 'its definition is not found, and the list of tables has it', { disagrees: true });
  }
  const body = response && response.status >= 200 && response.status < 300 ? response.body : null;
  if (!body || low(body.LogicalName) !== table) throw new Unread(what, body ? 'the answer is not its definition' : `HTTP ${response && response.status}`);
  return body;
}

// The users of a component, as Dataverse would name them when it is deleted: { type, id, parent }, the parent for a column only. All of them are in one answer, e.g.
//   { "dependentcomponenttype": 26, "dependentcomponentobjectid": "<view id>", "dependentcomponentparentid": "00000000-0000-0000-0000-000000000000" }
// It names a saved and a published use, and, for a table, not the parts that go with it.
// https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/retrievedependenciesfordelete
async function usersOf(client, id, type, what) {
  const rows = await rowsOf(client, `/RetrieveDependenciesForDelete(ObjectId=${odataGuid(id)},ComponentType=${type})`, `what uses ${what}`, (row) => Number.isInteger(row.dependentcomponenttype) && isId(row.dependentcomponentobjectid));
  return rows.map((row) => ({ type: row.dependentcomponenttype, id: low(row.dependentcomponentobjectid), parent: low(row.dependentcomponentparentid) }));
}

// Whether a form is one that last-forms.js nameOnly wrote, in this run or an earlier one: with its first id, and with no control but the name.
const stillEmpty = (xml) => low(xml).includes('6d1f0000-0000-4000-8000-000000000001') && (String(xml).match(/<control\s/gi) || []).length <= 1;
const LEFT_EMPTY = 'still as an earlier teardown left it, with nothing but the name, and its table stays: build the app again to fill it, or put its fields back in Power Apps and publish it';

module.exports = { stillEmpty, LEFT_EMPTY, answerTo, usersOf, Unread, rowsOf, goneTable, definitionOf, names, low, isId, isYesNo };
