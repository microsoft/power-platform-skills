'use strict';
// Whether another table of the environment has the collection name of a table this run makes or adds sample rows to (contract/collection-name.js), asked
// once before the run writes anything or looks for a row. Dataverse says nothing of it: it makes the second table, and the address of the rows then leads to
// the newest one (live-verified), so the rows of that one are found and added as ever. The command line chooses no other name itself: a name nobody asked for would be there for good.
const { collectionNameOf, isVerified } = require('../../contract/collection-name.js');
const { sampleRecordsFor } = require('../../contract/app-spec.js');
const { odataLit } = require('../../contract/odata.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { BuildHalt } = require('../../transport/halt.js');
const { RETRY } = require('../../transport/retry-policy.js');
const { runEnded, goesOn, ok } = require('./sample-row-reads.js');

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
    // A table can have no collection name: it then has no address either.
    if (goesOn(answer.body) || !Array.isArray(rows) || !rows.every((row) => row && typeof row.LogicalName === 'string' && (row.EntitySetName === null || typeof row.EntitySetName === 'string'))) return { unread: 'the answer is no whole list of tables' };
    for (const row of rows) if (row.EntitySetName !== null) into.set(lower(row.LogicalName), { set: lower(row.EntitySetName), made: typeof row.CreatedOn === 'string' ? Date.parse(row.CreatedOn) : NaN });
  }
  return {};
}

const NEWER_ONLY = 'By that name the Web API answers with the newer of the two tables alone, and Dataverse gives no error.';
const cannotBeMade = ({ table, name, holder, isMade }) => `table '${table}' is not made yet, and Dataverse would give it the collection name '${name}', which table '${holder}' ${isMade ? 'has' : 'of this spec would get too'}. ${NEWER_ONLY} Give '${table}' another schemaName in entities[], and everywhere else the spec names this table, and build again.`;
const cannotTakeRows = ({ table, name, holder }) => `table '${table}' has the collection name '${name}', and so has table '${holder}'. ${NEWER_ONLY} The sample rows of '${table}' could be looked for in the other table, or be added to it. Build without sample rows (leave out --sample-data): everything else is built as before.`;
const isShared = ({ table, name, holder, newest }) => `table '${table}' has the collection name '${name}', and so has table '${holder}'. ${NEWER_ONLY} The build goes on. ${newest === undefined ? 'It can not add sample rows to either of them' : `The newest is '${newest}', so sample rows can be added to that table and to no other of this name`}.`;

/**
 * Stops the run (BuildHalt) before its first write where a table it would make gets a collection name that is taken, or where one that shares its name is
 * to take sample rows and is not the newest of them. A table that is there, shares its name and is the newest, or takes none, is a warning. What can not be read is a warning too, and the run goes on.
 * @param {{ spec: object, makesTables: boolean, addsRows: boolean, provision: object, warn?: (text: string) => void }} run `makesTables` whether this run makes
 *   the spec's tables that are missing, `addsRows` whether it adds the spec's sample rows. A run that does neither asks nothing
 */
async function checkCollectionNames({ spec, makesTables, addsRows, provision, warn = () => {} }) {
  const makes = makesTables ? spec.entities || [] : [];
  const loads = addsRows ? (spec.entities || []).filter((e) => sampleRecordsFor(spec, e).length) : [];
  const written = new Map([...makes, ...loads].map((e) => [lower(e.schemaName), e.schemaName])); // a table of the spec is called as the spec has it
  const own = [...written.keys()];
  const called = (table) => written.get(table) ?? table;
  const client = provision && requestClientOf(provision);
  if (!own.length || !client || typeof client.get !== 'function') return;
  const tables = new Map(); // what is there, by logical name
  const asked = new Set(own.map(collectionNameOf));
  let read = await readTables(client, [...own.map((name) => ['LogicalName', name]), ...[...asked].map((name) => ['EntitySetName', name])], tables);
  // A table that is there under a name somebody chose: who else has that one was not asked.
  const chosen = [...new Set(own.map((name) => tables.get(name)?.set).filter((name) => name !== undefined && !asked.has(name)))];
  if (!read.unread && chosen.length) read = await readTables(client, chosen.map((name) => ['EntitySetName', name]), tables);
  if (read.unread) {
    warn(`could not check whether another table has the collection name of a table of this app (${read.unread}). The build goes on without this check.`);
    return;
  }
  const holderOf = (name, table) => [...tables].find(([other, { set }]) => set === name && other !== table)?.[0];
  // The one all the others were made before; undefined where a time is missing or two are the same, for then nothing says to which the address leads.
  const newestOf = (name) => { const all = [...tables].filter(([, { set }]) => set === name); return all.find(([table, { made }]) => all.every(([other, its]) => other === table || its.made < made))?.[0]; };
  const stops = [];
  const made = new Map(); // the collection names of the tables to be made
  for (const table of new Set(makes.map((e) => lower(e.schemaName)))) {
    // For a word nobody verified the name is not known, and nothing is refused by a guess.
    if (tables.has(table) || !isVerified(table)) continue;
    const name = collectionNameOf(table);
    const there = holderOf(name, table);
    const holder = there ?? made.get(name);
    if (holder === undefined) made.set(name, table);
    else stops.push(cannotBeMade({ table: called(table), name, holder: called(holder), isMade: there !== undefined }));
  }
  const filled = new Set(loads.map((e) => lower(e.schemaName)));
  const said = new Set();
  for (const table of own) {
    const name = tables.get(table)?.set;
    const holder = name === undefined ? undefined : holderOf(name, table);
    if (holder === undefined) continue;
    const newest = newestOf(name);
    const names = { table: called(table), name, holder: called(holder), newest: newest && called(newest) };
    if (filled.has(table) && table !== newest) stops.push(cannotTakeRows(names));
    else if (!said.has(name)) { said.add(name); warn(isShared(names)); }
  }
  if (stops.length) throw new BuildHalt(`${stops.join('\n')}\nNothing was written.`, { phase: 'data-model', code: 'collection-name-taken', recoverable: false, retry: RETRY.NEVER });
}

module.exports = { checkCollectionNames };
