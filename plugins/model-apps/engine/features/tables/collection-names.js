'use strict';
// Whether another table of the environment has the collection name of a table this run makes, adds sample rows to or puts into its app
// (contract/collection-name.js), asked once before the run writes anything or looks for a row. Dataverse says nothing of it: it makes the second table, and
// each of its servers then leads the address to the one or to the other, whichever was made first, and not always to the same one (live-verified: of ten rows
// sent to it six were in the other table). The command line chooses no other name itself: a name nobody asked for would be there for good.
const { collectionNameOf, isVerified } = require('../../contract/collection-name.js');
const { sampleRecordsFor, sitemapEntityTables } = require('../../contract/app-spec.js');
const { odataLit, odataFilterLiteral } = require('../../contract/odata.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { BuildHalt } = require('../../transport/halt.js');
const { RETRY } = require('../../transport/retry-policy.js');
const { runEnded, goesOn, ok } = require('./sample-row-reads.js');

// Where a session asks, before it sends a write, whether the request is to be written otherwise (transport/sdk-session.js; registered, so nothing is loaded for it).
const REFUSED_WRITES = Symbol.for('power-platform-skills.model-apps.refused-writes');
const lower = (name) => String(name).toLowerCase();
// Conditions in one filter: what the SDK puts in one filter of metadata, which keeps the address far below the service's limit.
const TERMS_PER_READ = 40;

// Every table that has one of these names, as its own or as that of its collection, by its logical name: { set, made }, `made` the time it was made or NaN. Answers
// { unread } for what does not say; what an answer before it said is in `into` all the same, and `looked` has each name that was asked for and answered. No label
// is asked for: a read with labels ahead of a create in two languages costs the second one (entity-provision.js findExistingTable).
//   GET /EntityDefinitions?$select=LogicalName,EntitySetName,CreatedOn&$filter=LogicalName eq 'contoso_box' or EntitySetName eq 'contoso_boxes'
//   -> { "value": [ { "LogicalName": "contoso_box", "EntitySetName": "contoso_boxes", "CreatedOn": "2027-01-01T10:24:50Z", "MetadataId": "<guid>" } ] }
// See: https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query-metadata-web-api
async function readTables(client, terms, into, looked) {
  for (let from = 0; from < terms.length; from += TERMS_PER_READ) {
    const asked = terms.slice(from, from + TERMS_PER_READ);
    const filter = asked.map(([member, name]) => `${member} eq '${odataLit(name)}'`).join(' or ');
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
    for (const [, name] of asked) looked.add(name);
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
const WITHOUT_ROWS = 'Build without sample rows (leave out --sample-data): everything else is built.';
const cannotTakeRows = (names, { alone }) => `${shares(names)} The sample rows of '${names.table}' could be looked for in the other table, or be added to it. ${alone
  ? `Take the rows of '${names.table}' out of sampleData, and those that name one of them as their $parent, and add the others again.`
  : WITHOUT_ROWS}`;
// A row of another table that names one of a shared name by its address: { "contoso_boxid@odata.bind": "/contoso_boxes(<row id>)" }
const ROWS_NAMED = 10;
const cannotBeBound = ({ rows, name, holders }, { alone }) => {
  const one = rows.length === 1;
  const which = rows.slice(0, ROWS_NAMED).map(({ row, of }) => `${row} of '${of}'`).join(', ') + (rows.length > ROWS_NAMED ? ` and ${rows.length - ROWS_NAMED} more` : '');
  return `${one ? 'sample row ' : `${rows.length} sample rows, `}${which}${one ? ' names' : ', name'} a row by '/${name}(...)', and the tables ${holders.map((table) => `'${table}'`).join(' and ')} all have the collection name '${name}'. ${EITHER} So ${one ? 'it' : 'they'} could be linked to a row of another table. ${alone
    ? `Take ${one ? 'that row' : `all ${rows.length} of them`} out of sampleData, and those that name ${one ? 'it' : 'one of them'} as their $parent, and add the others again.` : WITHOUT_ROWS}`;
};
// The ways out, each of which ends well when it is followed: a table the spec makes is made again under another name; and a table can be left out of the app where
// something is left in its navigation, for an app without an entry can not be made.
const cannotJoinApp = (names) => {
  const out = names.isNeeded ? 'put another table in its place in the navigation' : 'take it out of the navigation and of app.tables';
  return `${shares(names)} The app does not hold '${names.table}' yet, and the other table could be put into it. ${names.isMade
    ? `${renamed(names.table)}: a new table is made, and '${names.table}' stays as it is, with its rows.${names.isNeeded ? '' : ` Or ${out}.`}` : `${out[0].toUpperCase()}${out.slice(1)}, and build again.`}`;
};
// The app of an earlier run that did not get to its end. The build finishes it by what that run was to send, whatever the spec says by now, so no change of what the app
// holds is a way out. Its site map stays when it is deleted, and keeps the name the next one needs (live-verified: the create of that one is then answered 400), so that has to go too. Nobody is told to delete what somebody has worked on since (`changed`, in words; '' where the build saw nothing), and as
// its navigation can be edited after the build looked at it, the one who would delete it is always told to look first. An app is found by its unique name (contract/app-unique-name.js): the one the
// spec states (`isStated`), or else the letters and digits of its name.
const cannotFinishApp = (names, { appId, mapOf, isInSpec, isStated, changed }) => {
  const beside = `leave the app as it is and give the app in the spec another ${isStated ? 'app.uniqueName, with the same prefix, and another app.name to tell the two apart (another app.name alone changes nothing)' : 'app.name, one with other letters or digits'}: a new app is then made beside it`;
  const wayOut = changed
    ? `${changed} So look at the app and its navigation in Power Apps, and ask whoever works on them. To go on, ${beside}.`
    : `First look at the app and its navigation in Power Apps. If anybody has worked on them, ${beside}. Only if nobody has, delete the app, which was never published (Apps > More actions > Delete)${mapOf ? `, and its site map, which stays behind (Solutions > Default Solution > Site maps > the one with the Name ${mapOf} > Delete from this environment)` : ''}.`;
  return `${shares(names)} An earlier run began the app (app id ${appId}) and did not finish it. To finish it the build would put '${names.table}' into it, and the other table could come in instead. ${wayOut} Then build again${isInSpec
    ? `, and follow what it says of '${names.table}' next.` : ': the app is made as the spec has it now.'}`;
};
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

// Which of `tables` the app holds already: Map table -> its id, and none where there is no such app. An app is looked for in its saved layer, where one that was never published is
// too. What can not be read is thrown: it is not the same as an app that does not hold the table.
//   GET /appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,appmoduleidunique,componentstate&$filter=uniquename eq 'contoso_desk'
async function heldByApp(spec, client, tables) {
  // Loaded only where a name is shared.
  const { appUniqueName } = require('../../contract/app-unique-name.js');
  const { collectionRows, currentLayerRows, tableRefs, tableComponentIds } = require('../../managed/app-components.js');
  const rows = await collectionRows(client, `/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,appmoduleidunique,componentstate&$filter=uniquename eq ${odataFilterLiteral(appUniqueName(spec), { preserveSpelling: true })}`, 'the saved app');
  if (!rows.length) return new Map();
  const [layer, ...more] = currentLayerRows(rows);
  if (!layer || more.length) throw new Error('its saved row could not be told from others');
  const [refs, held] = [await tableRefs(client, tables), await tableComponentIds(client, layer.appmoduleidunique)];
  return new Map([...refs].filter(([, { metadataId }]) => held.has(metadataId)).map(([table, { metadataId }]) => [table, metadataId]));
}

// The tables in the navigation an unfinished app was to get, as the workspace has it from before its create was sent. A local read; none where it says nothing.
async function tablesOfDraft(provision, id) {
  const { familiesOf } = require('../../support/sdk-families.js');
  const draft = await familiesOf(provision).session.getArtifact('app', id).catch(() => null);
  return sitemapEntityTables({ appShell: draft && draft.siteMap });
}

// What somebody has changed of the app an earlier run began, in words, or '' where it is as that run left it: what the preflight found (`changes`), and who saved the app last. Asked only
// for a stop that would say to delete it.
//   GET /appmodules/...RetrieveUnpublishedMultiple()?$select=modifiedon,_createdby_value,_modifiedby_value  ->  { "value": [ { "modifiedon": "2027-01-01T10:24:50Z", "_modifiedby_value": "<id>", ... } ] }
//   GET /systemusers(<id>)?$select=fullname  ->  { "fullname": "..." }
async function changedSince(client, { id, changes: found }) {
  const { odataGuid } = require('../../contract/odata-guid.js');
  const { collectionRows } = require('../../managed/app-components.js');
  const changes = [...found];
  let by = '';
  try {
    const [row = {}] = await collectionRows(client, `/appmodules/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=appmoduleid,modifiedon,_createdby_value,_modifiedby_value&$filter=appmoduleid eq ${odataGuid(id)}`, 'the saved app');
    const last = row._modifiedby_value;
    if (last && row._createdby_value && lower(last) !== lower(row._createdby_value)) {
      const user = await client.get(`/systemusers(${odataGuid(last)})?$select=fullname`).catch((thrown) => { if (runEnded(thrown)) throw thrown; return null; });
      by = `${(ok(user) && user.body.fullname) || `user ${last}`}${row.modifiedon ? ` on ${String(row.modifiedon).slice(0, 10)}` : ''}`;
      if (!changes.length) changes.push('somebody else has saved it');
    }
  } catch (thrown) {
    if (runEnded(thrown)) throw thrown;
    if (!changes.length) return `Whether somebody has changed it since could not be read (${(thrown && thrown.message) || thrown}).`;
  }
  return changes.length ? `It was changed since: ${changes.join(', ')}${by ? ` (last saved by ${by})` : ''}.` : '';
}

// The collections the sample rows name by themselves: each bind of a row, as { row, of, name }, `row` counted from 1. A value is an address, with or without a slash or a host before it.
// The name stands before the first bracket; what follows is a key, whose text can hold brackets and slashes of its own: /contoso_boxes(contoso_code='A(B)/C')
const BOUND = /^(?:[^(]*\/)?([A-Za-z]\w*)\(/;
const bindsOf = (spec, loads) => loads.flatMap((e) => sampleRecordsFor(spec, e).flatMap((record, n) => Object.entries(record || {})
  .filter(([key, value]) => /@odata\.bind$/i.test(key) && typeof value === 'string' && BOUND.test(value)).map(([, value]) => ({ row: n + 1, of: e.schemaName, name: lower(BOUND.exec(value)[1]) })))).filter(({ name }) => name.includes('_'));

/**
 * Stops the run (BuildHalt) before its first write where a table it would make gets a collection name that is taken, where one that shares its name is
 * to take sample rows, and where one is to be put into an app that does not hold it. Any other table that is there and shares its name is a warning where the run
 * goes on. What can not be read of the names is a warning too, and the run goes on.
 * @param {{ spec: object, makesTables: boolean, addsRows: boolean, provision: object, writesApp?: boolean, draftApp?: { id: string, hasMap: boolean, changes: string[] }, sessions?: object[], alone?: boolean, warn?: (text: string) => void }} run `makesTables` whether this run makes
 *   the spec's tables that are missing, `addsRows` whether it adds the spec's sample rows. A run that does neither asks nothing; `writesApp` whether it puts tables
 *   into the app, `draftApp` the app an earlier run began and did not finish (its id, whether its site map was made, and what is not as that run left it, in words), and `sessions` what it does that through, which is then told to leave such a table out; `alone` that it does
 *   nothing but add the rows (data.add), which its words then say
 */
async function checkCollectionNames({ spec, makesTables, addsRows, provision, writesApp = false, draftApp = null, sessions = [], alone = false, warn = () => {} }) {
  const makes = makesTables ? spec.entities || [] : [];
  const loads = addsRows ? (spec.entities || []).filter((e) => sampleRecordsFor(spec, e).length) : [];
  const written = new Map([...makes, ...loads].map((e) => [lower(e.schemaName), e.schemaName])); // a table of the spec is called as the spec has it
  const own = [...written.keys()];
  const declared = new Map((spec.entities || []).map((e) => [lower(e.schemaName), e]));
  const called = (table) => written.get(table) ?? table;
  // A table of the app the spec does not declare: one without a publisher's prefix is the platform's, whose name no other can have.
  const inSpec = writesApp ? [...new Set([...sitemapEntityTables(spec), ...((spec.app && spec.app.tables) || [])].map(lower))] : [];
  const inDraft = writesApp && draftApp ? await tablesOfDraft(provision, draftApp.id) : [];
  const inApp = [...new Set([...inSpec, ...inDraft])];
  const binds = bindsOf(spec, loads);
  const asks = [...new Set([...own, ...inApp.filter((name) => name.includes('_'))])];
  const client = provision && requestClientOf(provision);
  const slots = sessions.map((session) => session && session[REFUSED_WRITES]).filter(Boolean);
  for (const slot of slots) slot.rewrite = null; // what an attempt before this one found
  if (!asks.length || !client || typeof client.get !== 'function') return;
  const tables = new Map(); // what is there, by logical name
  const looked = new Set();
  const asked = new Set([...asks.map(collectionNameOf), ...binds.map(({ name }) => name)]);
  let read = await readTables(client, [...asks.map((name) => ['LogicalName', name]), ...[...asked].map((name) => ['EntitySetName', name])], tables, looked);
  // A table that is there under a name somebody chose: who else has that one was not asked.
  const chosen = [...new Set(asks.map((name) => tables.get(name)?.set).filter((name) => name !== undefined && !asked.has(name)))];
  if (!read.unread && chosen.length) read = await readTables(client, chosen.map((name) => ['EntitySetName', name]), tables, looked);
  // What was read before counts all the same: two tables that share a name do so, whatever the rest would have said.
  const notRead = read.unread ? `could not check whether another table has the collection name of ${looked.size ? 'every' : 'a'} table of this app (${read.unread}).` : null;
  // Who has a name beside `table`: of several the one made last, which is the likeliest to be news.
  const holderOf = (name, table) => [...tables].filter(([other, { set }]) => set === name && other !== table).sort(([, a], [, b]) => (b.made || 0) - (a.made || 0))[0]?.[0];
  const stops = [];
  const made = new Map(); // the collection names of the tables to be made
  for (const [table, { existing }] of new Map(makes.map((e) => [lower(e.schemaName), e]))) {
    // For a word nobody verified the name is not known, and nothing is refused by a guess.
    if (tables.has(table) || !isVerified(table) || !looked.has(table)) continue;
    const name = collectionNameOf(table);
    const there = holderOf(name, table);
    const holder = there ?? made.get(name);
    if (holder === undefined) made.set(name, table);
    else stops.push(cannotBeMade({ table: called(table), name, holder: called(holder), isMade: there !== undefined, isExisting: existing === true }));
  }
  const filled = new Set(loads.map((e) => lower(e.schemaName)));
  const entries = (((spec.appShell || {}).areas) || []).flatMap((area) => area.groups || []).flatMap((group) => group.subAreas || []);
  const shared = [...new Set([...own, ...inApp])].map((table) => ({ id: table, name: tables.get(table)?.set })).filter(({ id, name }) => name !== undefined && holderOf(name, id) !== undefined)
    .map(({ id, name }) => { const holder = holderOf(name, id); return { id, table: called(id), name, holder: called(holder), made: tables.get(id).made, holderMade: tables.get(holder).made, isMade: declared.get(id)?.existing !== true && declared.has(id), isNeeded: inSpec.includes(id) && !entries.some((entry) => lower(entry.entity || '') !== id) }; });
  const toApp = shared.filter(({ id }) => inApp.includes(id));
  let held = new Map(); // null where it could not be read, which is a stop of its own
  if (toApp.length) {
    try { held = await heldByApp(spec, client, toApp.map(({ id }) => id)); } catch (thrown) {
      if (runEnded(thrown)) throw thrown;
      held = null;
      stops.push(`${shares(toApp[0])} Which tables the app holds could not be read (${(thrown && thrown.message) || thrown}), so it is not known whether it holds '${toApp[0].table}', and the other table could be put into it. Build again.`);
    }
  }
  const warnings = new Map(); // by collection name
  let changed = null; // of the app an earlier run began: read once, and only for a stop
  for (const names of shared) {
    if (held !== null && inApp.includes(names.id) && !held.has(names.id)) {
      const isOfDraft = inDraft.includes(names.id);
      if (isOfDraft) changed ??= await changedSince(client, draftApp);
      stops.push(isOfDraft ? cannotFinishApp(names, { appId: draftApp.id, mapOf: draftApp.hasMap ? `'${require('../../contract/app-unique-name.js').appUniqueName(spec)}'` : null, isInSpec: inSpec.includes(names.id), isStated: Boolean(spec.app.uniqueName), changed }) : cannotJoinApp(names));
    }
    else if (filled.has(names.id)) stops.push(cannotTakeRows(names, { alone }));
    else if (own.includes(names.id) && !warnings.has(names.name)) warnings.set(names.name, isShared(names));
  }
  for (const name of new Set(binds.map((bind) => bind.name))) { // one stop for each name, with every row that uses it: following it is then enough
    const holders = [...tables].filter(([, { set }]) => set === name).map(([table]) => called(table));
    const rows = [...new Map(binds.filter((bind) => bind.name === name).map((bind) => [`${bind.of}/${bind.row}`, bind])).values()];
    if (holders.length > 1) stops.push(cannotBeBound({ rows, name, holders }, { alone }));
  }
  if (notRead && stops.length) stops.push(`There may be more: the build ${notRead}`);
  // 'preflight': nothing is written yet, so there is nothing saved and unpublished to speak of (engine/build/apply-body.js).
  if (stops.length) throw new BuildHalt(`${stops.join('\n')}\nNothing was written.`, { phase: 'preflight', code: 'collection-name-taken', recoverable: false, retry: RETRY.NEVER });
  if (held.size) for (const slot of slots) slot.rewrite = leavingOut(new Set(held.values()));
  if (notRead) warn(`${notRead} ${alone ? 'The rows are added' : 'The build goes on'} without ${looked.size ? 'the rest of ' : ''}this check.`);
  for (const text of warnings.values()) warn(text);
}

module.exports = { checkCollectionNames };
