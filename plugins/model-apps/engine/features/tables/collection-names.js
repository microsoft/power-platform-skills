'use strict';
// Whether another table of the environment has the collection name of a table this run makes or adds sample rows to (contract/collection-name.js), asked
// once before the run writes anything or looks for a row. Dataverse says nothing of it: it makes the second table, and the address of the rows then leads to
// the newest one (live-verified), so the rows of that one are found and added as ever. An app's tables are added by such an address too, so those that share
// their name and are not the newest are added by their type instead. The command line chooses no other name itself: a name nobody asked for would be there for good.
const { collectionNameOf, isVerified } = require('../../contract/collection-name.js');
const { sampleRecordsFor, sitemapEntityTables } = require('../../contract/app-spec.js');
const { odataLit } = require('../../contract/odata.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { BuildHalt } = require('../../transport/halt.js');
const { RETRY } = require('../../transport/retry-policy.js');
const { runEnded, goesOn, ok } = require('./sample-row-reads.js');

// Where a session asks, before it sends a write, whether the request is to be written otherwise (transport/sdk-session.js; registered, so nothing is loaded for it).
const REFUSED_WRITES = Symbol.for('power-platform-skills.model-apps.refused-writes');
const lower = (name) => String(name).toLowerCase();
// Conditions in one filter: what the SDK puts in one filter of metadata, which keeps the address far below the service's limit.
const TERMS_PER_READ = 40;

// Every table that has one of these names, as its own or as that of its collection, by its logical name: { set, made }, `made` the time it was made or NaN;
// { unread } for an answer that does not say. No label
// is asked for: a read with labels ahead of a create in two languages costs the second one (entity-provision.js findExistingTable).
//   GET /EntityDefinitions?$select=LogicalName,EntitySetName,CreatedOn&$filter=LogicalName eq 'contoso_box' or EntitySetName eq 'contoso_boxes'
//   -> { "value": [ { "LogicalName": "contoso_box", "EntitySetName": "contoso_boxes", "CreatedOn": "2027-01-01T10:24:50Z", "MetadataId": "<guid>" } ] }
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query-metadata-web-api
async function readTables(client, terms, into) {
  for (let from = 0; from < terms.length; from += TERMS_PER_READ) {
    const filter = terms.slice(from, from + TERMS_PER_READ).map(([member, name]) => `${member} eq '${odataLit(name)}'`).join(' or ');
    let answer;
    try { answer = await client.get(`/EntityDefinitions?$select=LogicalName,EntitySetName,CreatedOn&$filter=${encodeURIComponent(filter)}`); } catch (thrown) {
      if (runEnded(thrown)) throw thrown;
      return { unread: (thrown && thrown.message) || String(thrown) };
    }
    if (!ok(answer)) return { unread: `HTTP ${answer && answer.status}` };
    const rows = answer.body.value;
    // A table can have no collection name, null or empty: it then has no address either.
    if (goesOn(answer.body) || !Array.isArray(rows) || !rows.every((row) => row && typeof row.LogicalName === 'string' && (row.EntitySetName === null || typeof row.EntitySetName === 'string'))) return { unread: 'the answer is no whole list of tables' };
    for (const row of rows) if (row.EntitySetName) into.set(lower(row.LogicalName), { set: lower(row.EntitySetName), made: typeof row.CreatedOn === 'string' ? Date.parse(row.CreatedOn) : NaN });
  }
  return {};
}

const NEWER_ONLY = 'By that name the Web API answers with the newer of the two tables alone, and Dataverse gives no error.';
const shares = ({ table, name, holder }) => `table '${table}' has the collection name '${name}', and so has table '${holder}'. ${NEWER_ONLY}`;
const cannotBeMade = ({ table, name, holder, isMade, isExisting }) => `table '${table}' is not made yet, and Dataverse would give it the collection name '${name}', which table '${holder}' ${isMade ? 'has' : 'of this spec would get too'}. ${NEWER_ONLY} ${isExisting
  ? `The spec marks '${table}' as existing, but it is not in this environment. Check that this is the right environment, or import the solution it comes with, and build again.`
  : `Give '${table}' another schemaName in entities[], and everywhere else the spec names this table, and build again.`}`;
// Two tables of which a time is missing or that were made in the same second: nothing says then which of them answers.
const UNKNOWN = 'Their creation times are missing or equal, so it can not be told which of them that is.';
const cannotTakeRows = (names, { alone }) => `${shares(names)} ${names.newest === undefined ? UNKNOWN : `That is '${names.newest}' here.`} The sample rows of '${names.table}' could be looked for in the other table, or be added to it. ${alone
  ? `Take the rows of '${names.table}' out of sampleData and add the others again.`
  : 'Build without sample rows (leave out --sample-data): everything else is built as before.'}`;
const isShared = (names, { alone }) => `${shares(names)} ${names.newest === undefined ? `${UNKNOWN} ` : ''}${alone ? '' : 'The build goes on. '}${names.newest === undefined ? 'Sample rows can be added to neither of them' : `The newest is '${names.newest}', so sample rows can be added to that table and to no other of this name`}.`;

// A table of an app goes by its collection name: of `contoso_boxes(<id>)` Dataverse reads the name alone and adds the newest table that has it, whatever the
// id says, and answers 204 (live-verified). An instance of the table's own type names one table and no other, alone and in a change set:
//   { "@odata.id": "contoso_boxes(<MetadataId>)" }  ->  { "@odata.type": "Microsoft.Dynamics.CRM.contoso_box", "contoso_boxid": "<MetadataId>" }
// The SDK writes the first and reads back by the id what the app then holds. Only the tables in `byId` are written otherwise; every other request stays as it is.
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/addappcomponents
const ACTION = '/AddAppComponents';
const REFERENCE = /\{"@odata\.id":"[^"(]+\(([0-9a-f-]{36})\)"\}/gi;
function namingByType(byId) {
  const inText = (text) => text.replace(REFERENCE, (whole, id) => (byId.has(lower(id)) ? JSON.stringify(byId.get(lower(id))) : whole));
  return (verb, args) => {
    const [url, body] = args;
    const isAction = verb === 'post' && String(url).endsWith(ACTION) && body && Array.isArray(body.Components);
    if (isAction) return [url, { ...body, Components: body.Components.map((component) => JSON.parse(inText(JSON.stringify(component)))) }, ...args.slice(2)];
    return verb === 'postRaw' && typeof body === 'string' && body.includes(`${ACTION} HTTP/1.1`) ? [url, inText(body), ...args.slice(2)] : args;
  };
}

// How each of `tables` is named by its type: Map id -> component. A table that could not be read stops the run: by its collection name another team's table would be added.
//   GET /EntityDefinitions(LogicalName='contoso_box')?$select=MetadataId,PrimaryIdAttribute  ->  { "MetadataId": "<guid>", "PrimaryIdAttribute": "contoso_boxid" }
async function componentsByType(client, tables) {
  const byId = new Map();
  for (const [table, holder] of tables) {
    let answer;
    let why;
    try { answer = await client.get(`/EntityDefinitions(LogicalName='${odataLit(table)}')?$select=MetadataId,PrimaryIdAttribute`); } catch (thrown) {
      if (runEnded(thrown)) throw thrown;
      why = (thrown && thrown.message) || String(thrown);
    }
    const { MetadataId: id, PrimaryIdAttribute: key } = (ok(answer) && answer.body) || {};
    if (typeof id !== 'string' || typeof key !== 'string' || !id || !key) {
      throw new BuildHalt(`table '${table}' shares its collection name with '${holder}', so the app can only be given it by its own type, and that could not be read (${why || `HTTP ${answer && answer.status}`}). Build again.\nNothing was written.`, { phase: 'preflight', code: 'collection-name-taken', recoverable: true, retry: RETRY.NEVER });
    }
    byId.set(lower(id), { '@odata.type': `Microsoft.Dynamics.CRM.${table}`, [key]: id });
  }
  return byId;
}

/**
 * Stops the run (BuildHalt) before its first write where a table it would make gets a collection name that is taken, or where one that shares its name is
 * to take sample rows and is not the newest of them. A table that is there, shares its name and is the
 * newest, or takes none, is a warning where the run goes on. What can not be read is a warning too, and the run goes on.
 * @param {{ spec: object, makesTables: boolean, addsRows: boolean, provision: object, writesApp?: boolean, sessions?: object[], alone?: boolean, warn?: (text: string) => void }} run `makesTables` whether this run makes
 *   the spec's tables that are missing, `addsRows` whether it adds the spec's sample rows. `writesApp` whether it puts tables
 *   into the app, and `sessions` what it does that through, which is then told to name by its type a table that is not the newest of its name; `alone` that it does
 *   nothing but add the rows (data.add), which its words then say
 */
async function checkCollectionNames({ spec, makesTables, addsRows, provision, writesApp = false, sessions = [], alone = false, warn = () => {} }) {
  const makes = makesTables ? spec.entities || [] : [];
  const loads = addsRows ? (spec.entities || []).filter((e) => sampleRecordsFor(spec, e).length) : [];
  const written = new Map([...makes, ...loads].map((e) => [lower(e.schemaName), e.schemaName])); // a table of the spec is called as the spec has it
  const own = [...written.keys()];
  const called = (table) => written.get(table) ?? table;
  // A table of the app the spec does not declare: one without a publisher's prefix is the platform's, whose name no other can have.
  const inApp = writesApp ? [...new Set([...sitemapEntityTables(spec), ...((spec.app && spec.app.tables) || [])].map(lower))] : [];
  const asks = [...new Set([...own, ...inApp.filter((name) => name.includes('_'))])];
  const client = provision && requestClientOf(provision);
  const slots = sessions.map((session) => session && session[REFUSED_WRITES]).filter(Boolean);
  for (const slot of slots) slot.rewrite = null; // what an attempt before this one found
  if (!asks.length || !client || typeof client.get !== 'function') return;
  const tables = new Map(); // what is there, by logical name
  const asked = new Set(asks.map(collectionNameOf));
  let read = await readTables(client, [...asks.map((name) => ['LogicalName', name]), ...[...asked].map((name) => ['EntitySetName', name])], tables);
  // A table that is there under a name somebody chose: who else has that one was not asked.
  const chosen = [...new Set(asks.map((name) => tables.get(name)?.set).filter((name) => name !== undefined && !asked.has(name)))];
  if (!read.unread && chosen.length) read = await readTables(client, chosen.map((name) => ['EntitySetName', name]), tables);
  if (read.unread) {
    warn(`could not check whether another table has the collection name of a table of this app (${read.unread}). ${alone ? 'The rows are added' : 'The build goes on'} without this check.`);
    return;
  }
  const sharing = (name, but) => [...tables].filter(([other, { set }]) => set === name && other !== but);
  // The one all the others were made before; undefined where a time is missing or two are the same, for then nothing says to which the address leads.
  const newestOf = (name, but) => { const all = sharing(name, but); return all.find(([table, { made }]) => all.every(([other, its]) => other === table || its.made < made))?.[0]; };
  // Who has a name beside `table`: of several the one that answers by it.
  const holderOf = (name, table) => newestOf(name, table) ?? sharing(name, table)[0]?.[0];
  const stops = [];
  const made = new Map(); // the collection names of the tables to be made
  for (const [table, { existing }] of new Map(makes.map((e) => [lower(e.schemaName), e]))) {
    // For a word nobody verified the name is not known, and nothing is refused by a guess.
    if (tables.has(table) || !isVerified(table)) continue;
    const name = collectionNameOf(table);
    const there = holderOf(name, table);
    const holder = there ?? made.get(name);
    if (holder === undefined) made.set(name, table);
    else stops.push(cannotBeMade({ table: called(table), name, holder: called(holder), isMade: there !== undefined, isExisting: existing === true }));
  }
  const filled = new Set(loads.map((e) => lower(e.schemaName)));
  const warnings = new Map(); // by collection name
  for (const table of own) {
    const name = tables.get(table)?.set;
    const holder = name === undefined ? undefined : holderOf(name, table);
    if (holder === undefined) continue;
    const newest = newestOf(name);
    const names = { table: called(table), name, holder: called(holder), newest: newest && called(newest) };
    if (filled.has(table) && table !== newest) stops.push(cannotTakeRows(names, { alone }));
    else if (!warnings.has(name)) warnings.set(name, isShared(names, { alone }));
  }
  // 'preflight': nothing is written yet, so there is nothing saved and unpublished to speak of (engine/build/apply-body.js).
  if (stops.length) throw new BuildHalt(`${stops.join('\n')}\nNothing was written.`, { phase: 'preflight', code: 'collection-name-taken', recoverable: false, retry: RETRY.NEVER });
  const byType = inApp.map((table) => [table, tables.get(table)?.set]).filter(([table, name]) => name !== undefined && holderOf(name, table) !== undefined && newestOf(name) !== table)
    .map(([table, name]) => [table, holderOf(name, table)]);
  if (byType.length) {
    const rewrite = namingByType(await componentsByType(client, byType));
    for (const slot of slots) slot.rewrite = rewrite;
  }
  for (const text of warnings.values()) warn(text);
}

module.exports = { checkCollectionNames };
