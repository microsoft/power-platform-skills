'use strict';
// Whether another table of the environment has the collection name of a table this run makes, adds sample rows to or puts into its app
// (contract/collection-name.js), asked once before the run writes anything or looks for a row. Dataverse says nothing of it: it makes the second table, and
// each of its servers then leads the address to the one or to the other, whichever was made first, and not always to the same one (live-verified: of ten rows
// sent to it six were in the other table). The command line chooses no other name itself: a name nobody asked for would be there for good.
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

const EITHER = 'By that name Dataverse leads to the one or to the other, not always to the same one, and it gives no error.';
// When each was made, where Dataverse says it: it tells people which of the two is the one somebody added.
const day = (made) => (Number.isNaN(made) ? '' : ` (made ${new Date(made).toISOString().slice(0, 10)})`);
const shares = ({ table, name, holder, made, holderMade }) => `table '${table}'${day(made)} has the collection name '${name}', and so has table '${holder}'${day(holderMade)}. ${EITHER}`;
const renamed = (table) => `Give '${table}' another schemaName in entities[], and everywhere else the spec names this table, and build again`;
const cannotBeMade = ({ table, name, holder, isMade, isExisting }) => `table '${table}' is not made yet, and Dataverse would give it the collection name '${name}', which table '${holder}' ${isMade ? 'has' : 'of this spec would get too'}. ${EITHER} ${isExisting
  ? `The spec marks '${table}' as existing, but it is not in this environment. Check that this is the right environment, or import the solution it comes with, and build again.`
  : `${renamed(table)}.`}`;
const cannotTakeRows = (names, { alone }) => `${shares(names)} The sample rows of '${names.table}' could be looked for in the other table, or be added to it. ${alone
  ? `Take the rows of '${names.table}' out of sampleData and add the others again.`
  : 'Build without sample rows (leave out --sample-data): everything else is built.'}`;
const cannotJoinApp = (names) => `${shares(names)} The app does not hold '${names.table}' yet, and the other table could be put into it. ${names.isDeclared
  ? `${renamed(names.table)}: a new table is made, and '${names.table}' stays as it is, with its rows. Or take it` : 'Take it'} out of the navigation and of app.tables.`;
const isShared = (names) => `${shares(names)} The build goes on. But rows that people add or change in an app can be written to the other table. To end that, one of the two has to be made again under another schemaName.`;

// A table of an app goes by its collection name: of `contoso_boxes(<id>)` Dataverse reads the name alone, whatever the id says, and answers 204 (live-verified). The SDK
// names every table of the app each time it saves it, so a table that is in the app already is left out of that request: sent again it could bring the other one in.
// The SDK reads back by the id what the app then holds. Every other request stays as it is.
//   { "AppId": "<id>", "Components": [{ "@odata.id": "contoso_boxes(<MetadataId>)" }, { "@odata.type": "Microsoft.Dynamics.CRM.systemform", "formid": "<id>" }, ...] }
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/reference/addappcomponents
const ACTION = '/AddAppComponents';
const REFERENCE = /\{"@odata\.id":"[^"(]+\(([0-9a-f-]{36})\)"\},?/gi;
const LIST = /("Components":\[)([^\]]*)(\])/g;
function leavingOut(ids) {
  const without = (list) => {
    const left = list.replace(REFERENCE, (whole, id) => (ids.has(lower(id)) ? '' : whole)).replace(/,$/, '');
    // The SDK sends a table with its forms and views, so something is always left. An empty list is refused by Dataverse, and the whole one is not to be sent.
    if (!left && list) throw new BuildHalt('the request that adds to the app names nothing but tables it holds already, so it was not sent', { phase: 'app-shell', code: 'collection-name-taken', recoverable: false, retry: RETRY.NEVER });
    return left;
  };
  return (verb, args) => {
    const [url, body] = args;
    if (verb === 'post' && String(url).endsWith(ACTION) && body && Array.isArray(body.Components)) return [url, { ...body, Components: JSON.parse(`[${without(JSON.stringify(body.Components).slice(1, -1))}]`) }, ...args.slice(2)];
    return verb === 'postRaw' && typeof body === 'string' && body.includes(`${ACTION} HTTP/1.1`) ? [url, body.replace(LIST, (whole, open, list, close) => open + without(list) + close), ...args.slice(2)] : args;
  };
}

// Which of `tables` the app holds already: Map table -> its id. An app that is not there, or not published yet, holds none. What can not be read stops the run.
async function heldByApp(spec, client, provision, tables) {
  // Loaded only where a name is shared.
  const { appUniqueName } = require('../../contract/app-unique-name.js');
  const { familiesOf } = require('../../support/sdk-families.js');
  const { tableRefs, tableComponentIds, currentAppLayer } = require('../../managed/app-components.js');
  const app = await familiesOf(provision).discovery.findArtifact('app', { uniqueName: appUniqueName(spec) });
  if (!app) return new Map();
  const layer = await currentAppLayer(client, app);
  if (!layer.ok) throw new Error(layer.reason);
  const [refs, held] = [await tableRefs(client, tables), await tableComponentIds(client, layer.appModuleIdUnique)];
  return new Map([...refs].filter(([, { metadataId }]) => held.has(metadataId)).map(([table, { metadataId }]) => [table, metadataId]));
}

/**
 * Stops the run (BuildHalt) before its first write where a table it would make gets a collection name that is taken, where one that shares its name is
 * to take sample rows, and where one is to be put into an app that does not hold it. Any other table that is there and shares its name is a warning where the run
 * goes on. What can not be read of the names is a warning too, and the run goes on.
 * @param {{ spec: object, makesTables: boolean, addsRows: boolean, provision: object, writesApp?: boolean, sessions?: object[], alone?: boolean, warn?: (text: string) => void }} run `makesTables` whether this run makes
 *   the spec's tables that are missing, `addsRows` whether it adds the spec's sample rows. A run that does neither asks nothing; `writesApp` whether it puts tables
 *   into the app, and `sessions` what it does that through, which is then told to leave such a table out; `alone` that it does
 *   nothing but add the rows (data.add), which its words then say
 */
async function checkCollectionNames({ spec, makesTables, addsRows, provision, writesApp = false, sessions = [], alone = false, warn = () => {} }) {
  const makes = makesTables ? spec.entities || [] : [];
  const loads = addsRows ? (spec.entities || []).filter((e) => sampleRecordsFor(spec, e).length) : [];
  const written = new Map([...makes, ...loads].map((e) => [lower(e.schemaName), e.schemaName])); // a table of the spec is called as the spec has it
  const own = [...written.keys()];
  const declared = new Set((spec.entities || []).map((e) => lower(e.schemaName)));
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
  // Who has a name beside `table`: of several the one made last, which is the likeliest to be news.
  const holderOf = (name, table) => [...tables].filter(([other, { set }]) => set === name && other !== table).sort(([, a], [, b]) => (b.made || 0) - (a.made || 0))[0]?.[0];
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
  const shared = [...new Set([...own, ...inApp])].map((table) => ({ id: table, name: tables.get(table)?.set })).filter(({ id, name }) => name !== undefined && holderOf(name, id) !== undefined)
    .map(({ id, name }) => { const holder = holderOf(name, id); return { id, table: called(id), name, holder: called(holder), made: tables.get(id).made, holderMade: tables.get(holder).made, isDeclared: declared.has(id) }; });
  const toApp = shared.filter(({ id }) => inApp.includes(id));
  let held = new Map(); // null where it could not be read, which is a stop of its own
  if (toApp.length) {
    try { held = await heldByApp(spec, client, provision, toApp.map(({ id }) => id)); } catch (thrown) {
      if (runEnded(thrown)) throw thrown;
      held = null;
      stops.push(`${shares(toApp[0])} Which tables the app holds could not be read (${(thrown && thrown.message) || thrown}), and the other table could be put into it. Build again.`);
    }
  }
  const warnings = new Map(); // by collection name
  for (const names of shared) {
    if (held !== null && inApp.includes(names.id) && !held.has(names.id)) stops.push(cannotJoinApp(names));
    else if (filled.has(names.id)) stops.push(cannotTakeRows(names, { alone }));
    else if (own.includes(names.id) && !warnings.has(names.name)) warnings.set(names.name, isShared(names));
  }
  // 'preflight': nothing is written yet, so there is nothing saved and unpublished to speak of (engine/build/apply-body.js).
  if (stops.length) throw new BuildHalt(`${stops.join('\n')}\nNothing was written.`, { phase: 'preflight', code: 'collection-name-taken', recoverable: false, retry: RETRY.NEVER });
  if (held.size) for (const slot of slots) slot.rewrite = leavingOut(new Set(held.values()));
  for (const text of warnings.values()) warn(text);
}

module.exports = { checkCollectionNames };
