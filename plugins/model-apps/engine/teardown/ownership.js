'use strict';
// What a teardown deletes of the parts that carry data or other people's work, settled before its first delete, by the same code for the dry run and the run:
//
//   a part goes when it is PROVED to be this app's (creation-proof.js) or APPROVED by its exact id, and NOTHING OUTSIDE uses it (closure.js).
//
// Whatever else the spec names stays, and says why and what to do about it in Power Apps. Keeping is no failure. A colleague's columns, views, forms and charts on a table that goes do
// not keep it - they can not live without it - but they are named, with the rows. A business rule does (parts.js).
//
// NOT KNOWN is not "not ours": an older version kept no record. The parts the spec names, that are in the app's solution and in no other unmanaged one, and that nothing outside
// would use if all of them were approved, are offered together, and the maker says which. The choice is worked out once more: what is left out counts as outside. A choice
// is bound to what was shown (`digest`): when that has changed, nothing is deleted and the new list is shown. A run that could ask and was not told deletes nothing.
//
// Who made a part and when is shown and never decides: a build takes an older table into the solution with the same row as its own (measured), and names repeat.
const { closure } = require('./closure.js');
const { creationProof } = require('./creation-proof.js');
const { partsOf } = require('./parts.js');
const { rowsOf, definitionOf, low, isId, isYesNo } = require('./reads.js');
const { odataFilterLiteral } = require('../contract/odata.js');
const { errMsg } = require('../support/err-msg.js');
const { odataGuid } = require('../contract/odata-guid.js');
const { bpfUniqueName } = require('../contract/app-spec.js');
const { isRestrictedSolution } = require('../managed/system-solutions.js');
const { sha256Hex } = require('../support/sha256.js');

const AGAIN = 'then run the teardown again';
const WORDS = Object.freeze({ app: 'app', table: 'table', lookup: 'lookup', 'many-to-many': 'relationship', flow: 'process flow', form: 'form', view: 'view', chart: 'chart', dashboard: 'dashboard', button: 'command button', visualization: 'column visualization', rule: 'business rule', column: 'column' });
const on = ({ kind, table }) => (table && !['table', 'app', 'dashboard'].includes(kind) ? ` on ${table}` : '');
const nameOf = (one) => (one.kind === 'other' ? `a component of type ${one.number} (${one.name})` : one.kind === 'navigation' ? `the navigation "${one.name}" of an app` : `${WORDS[one.kind]} ${one.kind === 'table' || one.kind === 'lookup' ? one.name : `"${one.name}"`}${on(one)}`);

// How what keeps a part is taken away in Power Apps.
function removalOf({ kind, name, table }) {
  if (kind === 'app') return `Apps > ${name} > Delete, or take the table out of the app and publish it`;
  if (kind === 'navigation') return 'open that app, take the table out of its navigation and publish it';
  if (kind === 'flow') return `Solutions > the solution it is in, or Default Solution > Processes > ${name}: switch it off, then delete it`;
  if (kind === 'lookup') return `Tables > ${table || 'the table that has it'} > Columns > ${name} > Delete`;
  if (kind === 'table') return `Tables > ${name} > Delete, once nothing uses it`;
  if (kind === 'column') return `Tables > ${table || 'its table'} > Columns: change or delete the column that reads this table`;
  if (kind === 'rule') return `Tables > ${table} > Business rules > ${name}: deactivate it, then delete it`;
  if (kind === 'other') return 'open the table there, Advanced > Show dependencies, and delete what it names';
  return `open the ${WORDS[kind]} there and take the table\u2019s part off it, or delete it, and publish`;
}

/**
 * @param {{ plan: ReadonlyArray<object>, spec: object, client: object, settled: Function, solution: { id: string | null, uniqueName: string }, apps: Map, appName: string, flows: Map, relationshipOf: Function,
 *   workspace?: ReadonlyArray<object>, choice?: { ids: ReadonlyArray<string>, digest: string } | null, apply: boolean }} of `workspace`: what the build's workspace holds of its creations;
 *   `choice`: the ids the maker approved, and the digest of the list they were shown on
 * @returns {Promise<{ refusal: { step: object, message: string } } | { decide: Function, report: Function, seen: Function, gone: Set<string> }>}
 *   `decide(held)`: what goes, when the steps in `held` (step -> why) stay for a reason of their own (preflight.js keepForms): { kept: Map(step -> why), ids: Map(step -> the exact ids it
 *   may delete), ... }. `all`: as if every part that can be offered were approved; `before`: what was held then, which the offer goes by, so that it does not depend on the choice. `report(decision)`: what is to be said of it: { refusal, offer: { lines, digest, ids } | null, goes: Map(step -> what goes along and is not in the spec) }.
 */
async function ownershipOf(of) {
  const { plan, spec, client, solution, apps, appName, workspace = [], choice = null, apply } = of;
  const found = await partsOf(of);
  if (found.refusal) return found;
  const { parts, tables, strangers, gone } = found;
  const proof = parts.length ? await creationProof(client, { solution: solution.id, app: [...apps.keys()][0] || null, appName, workspace }) : null;
  // The app is found by its unique name, as ever: the record does not list one that a build made and only a later build finished, so a missing entry says nothing of whose it is.
  const proved = new Set(parts.filter((part) => part.managed !== true && (part.kind === 'app' || proof.proves(part.kind, part.id, part.createdOn))).map((part) => part.id));
  const unknown = parts.filter((part) => !proved.has(part.id));
  const homes = unknown.length ? await homesOf(client, unknown) : new Map();
  // A command button and a column visualization can be in no solution at all; they are on a table of this app, which decides then.
  const remade = (part) => part.kind === 'flow' && proof.remade('flow', part.id, bpfUniqueName(part.name));
  const mayOffer = (part) => part.managed !== true && !remade(part) && (isHome(homes.get(part.id), solution.uniqueName) || (['button', 'visualization'].includes(part.kind) && !homes.has(part.id)));
  const approved = new Set(choice ? choice.ids.map(low) : []);
  const app = parts.find((part) => part.kind === 'app');
  const extrasOf = (part) => notInSpec(part, tables, plan, spec);

  function decide(held, { all = false, before = held } = {}) {
    const judge = (may, under) => closure(parts.map((part) => ({ ...part, may: !under.has(part.step) && may(part) })));
    const joint = judge((part) => proved.has(part.id) || mayOffer(part), before);
    const offered = unknown.filter((part) => joint.goes.has(part.id));
    const { goes, stays } = all ? joint : judge((part) => proved.has(part.id) || (approved.has(part.id) && offered.includes(part)), held);
    const kept = new Map(held);
    for (const part of parts) if (stays.has(part.id) && !kept.has(part.step)) kept.set(part.step, whyOf(part, stays.get(part.id), offered));
    // Several flows of one name are one step: it goes for those that go, by their ids.
    for (const part of parts) if (part.kind === 'flow' && goes.has(part.id) && !held.has(part.step)) kept.delete(part.step);
    if (app && !goes.has(app.id)) {
      goes.clear(); // also what the app does not use: it is removed with its app or not at all
      for (const step of plan) if (!kept.has(step)) kept.set(step, 'kept \u2014 the app stays');
    }
    keepWhatIsOn(plan, tables, goes, kept, of.relationshipOf);
    // A script or an icon is named in a form, a button or a table in several ways; while any of them stays, none of these goes.
    const user = parts.find((part) => !goes.has(part.id) && !held.has(part.step) && ['table', 'form', 'dashboard', 'button'].includes(part.kind));
    if (user) for (const step of plan) if (step.kind === 'webResource' && !kept.has(step)) kept.set(step, `kept \u2014 ${nameOf(user)} stays and may use it`);
    const ids = new Map(plan.map((step) => [step, parts.filter((part) => part.step === step && goes.has(part.id)).map((part) => part.id)]).filter(([, some]) => some.length));
    // The relationships that go because their table goes, which need no proof of their own.
    const withTable = new Set(plan.filter((step) => step.kind === 'relationship' && !kept.has(step) && !ids.has(step) && holdersOf(step, of.relationshipOf).some((table) => tables.has(table))));
    return { kept, ids, withTable, goes, stays, offered };
  }

  async function report({ kept, goes, stays, offered }) {
    const digest = sha256Hex(JSON.stringify([...offered.map((part) => [part.kind, part.id, extrasOf(part)]), [...proved].sort()])).slice(0, 16);
    const offer = offered.length ? { lines: await offerLines(client, offered, { homes, solution, extrasOf }), digest, ids: offered.map((part) => part.id) } : null;
    const refusal = refusalOf({ kept, goes, offered, digest });
    return { refusal, offer: choice && !refusal ? null : offer, goes: alongOf(goes, stays, offered) };
  }

  // What goes along with a step's part, and the parts of the same name that do not go.
  function alongOf(goes, stays, offered) {
    const along = new Map();
    for (const part of parts.filter((one) => goes.has(one.id))) {
      const same = parts.filter((one) => one.step === part.step && !goes.has(one.id)).map((one) => `${nameOf(one)} (${one.id}) ${whyOf(one, stays.get(one.id), offered)}`);
      const said = [...(extrasOf(part).length ? [`with ${list(extrasOf(part))}, which the spec does not name`] : []), ...same];
      if (said.length) along.set(part.step, said.join('; '));
    }
    return along;
  }

  function refusalOf({ kept, goes, offered, digest }) {
    const refuse = (message) => ({ step: (app || offered[0] || parts[0] || { step: plan[0] }).step, message });
    if (choice) {
      if (!offered.length) return refuse('There is nothing to approve. Leave --delete-unproved and --approve out. Nothing was deleted.');
      if (choice.digest !== digest) return refuse('What the dry run showed has changed since. Nothing was deleted. Look at the list again.');
      const strange = [...approved].filter((id) => !offered.some((part) => part.id === id));
      if (strange.length) return refuse(`${list(strange)} ${strange.length > 1 ? 'are' : 'is'} not on the list of what can be approved. Nothing was deleted.`);
    } else if (apply && offered.length) {
      return refuse(`It is not known whether this app\u2019s build made ${offered.length === 1 ? 'one part' : `${offered.length} parts`} of it. Nothing was deleted. Say which of them to delete.`);
    }
    return app && !goes.has(app.id) && apply ? refuse(`App "${appName}" stays, and with it what it uses. Nothing was deleted. ${kept.get(app.step)}`) : null;
  }

  function whyOf(part, { why, by }, offered) {
    const first = part.kind === 'table' ? 'kept with its rows' : 'kept';
    if (why === 'table') return `kept \u2014 table ${by[0].name} stays`;
    if (why === 'used') {
      const users = [...new Map(by.map(({ id, type }) => strangers.get(id) || parts.find((one) => one.id === id) || parts.find((one) => one.along.has(id)) || { kind: 'other', name: id, number: type }).map((user) => [nameOf(user), user])).values()];
      const others = users.filter((user) => !parts.includes(user));
      return `${first} \u2014 ${list(users.map(nameOf))} ${users.length > 1 ? 'use' : 'uses'} it${others.length ? `. In Power Apps: ${others.map(removalOf).join('; ')}; ${AGAIN}` : ''}`;
    }
    if (part.managed === true) return 'kept \u2014 it is part of an installed product here';
    if (offered.includes(part)) return choice ? 'kept \u2014 it was left out of what was approved' : `${first} unless it is approved \u2014 it is not known whether this app\u2019s build made it`;
    if (remade(part)) return `${first} \u2014 this app\u2019s build made another ${WORDS[part.kind]} of this name, and somebody made this one. If it can go, in Power Apps: ${removalOf(part)}; ${AGAIN}`;
    return `${first} \u2014 it is not known whether this app\u2019s build made it, and ${isHome(homes.get(part.id), solution.uniqueName) ? 'what uses it stays' : homeWords(homes.get(part.id), solution.uniqueName)}. If it can go, in Power Apps: ${removalOf(part)}; ${AGAIN}`;
  }

  // Who this teardown runs as, and the app's own navigation where its tables are in it.
  const seen = () => ({ me: proof && proof.me, navigation: (parts.find((part) => part.kind === 'app') || {}).navigation || null });

  return { decide, report, seen, gone };
}

const list = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]);

// The tables a relationship goes with: the one that has the lookup, or either end of an N:N.
function holdersOf({ target }, relationshipOf) {
  const { rel, ends } = relationshipOf(target.schemaName);
  return rel ? (rel.type === 'ManyToMany' ? ends : [ends[1]]) : [];
}

// On a table that is kept nothing else is deleted either: not the spec's own forms, views, rules and buttons there, and no relationship between kept tables.
function keepWhatIsOn(plan, tables, goes, kept, relationshipOf) {
  const keptTables = new Map([...tables].filter(([, own]) => !goes.has(own.part.id)).map(([table, own]) => [table, own.part.name]));
  for (const step of plan) {
    if (kept.has(step)) continue;
    const { target } = step;
    let table = low(target.entity || target.entityLogical || target.entityLogicalName);
    if (step.kind === 'relationship' && !target.existing) {
      const holders = holdersOf(step, relationshipOf);
      table = holders.length && holders.every((one) => !tables.has(one) || keptTables.has(one)) ? holders.find((one) => keptTables.has(one)) || '' : '';
    }
    if (keptTables.has(table)) kept.set(step, `kept \u2014 table ${keptTables.get(table)} stays`);
  }
}

// What goes with a table that the spec does not name: columns, and what is on it. Shown, never a reason to keep.
function notInSpec(part, tables, plan, spec) {
  const own = part.kind === 'table' ? tables.get(part.table) : null;
  if (!own) return [];
  const names = (kind) => new Set(plan.filter((step) => step.kind === kind && low(step.target.entity) === part.table).map((step) => step.target.name));
  const entity = (spec.entities || []).find((one) => low(one.schemaName) === part.table) || {};
  const lookups = (spec.relationships || []).filter((rel) => low(rel.referencing) === part.table).map((rel) => rel.lookup && rel.lookup.schemaName);
  // A money column has a twin in the base currency, `<name>_base`, which says of itself only that it is a column.
  // An image or a file keeps its own id in `<name>id`.
  const held = (entity.columns || []).filter((column) => column.type === 'Image' || column.type === 'File').map((column) => `${column.schemaName}id`);
  const declared = new Set([...(entity.columns || []).map((column) => column.schemaName), ...held, (entity.primaryAttribute || {}).schemaName, ...lookups].filter(Boolean).flatMap((name) => [low(name), `${low(name)}_base`]));
  const stock = stockFormNames(own.on);
  const columns = own.columns.filter((one) => !one.AttributeOf && one.IsPrimaryId !== true && !declared.has(low(one.LogicalName))).map((one) => `column ${one.SchemaName || one.LogicalName}`);
  const parts = own.on.filter((one) => {
    if (one.kind === 'view') return !names('view').has(one.name) && !madeWithTable(one.row, part.createdOn);
    if (one.kind === 'form') return !names('form').has(one.name) && !stock.has(one.name);
    return !names(one.kind).has(one.name);
  }).map((one) => `${WORDS[one.kind]} "${one.name}"`);
  return [...new Set([...columns, ...parts])].sort();
}
// Dataverse makes the views of a table within seconds of the table (measured: up to 11 s).
const madeWithTable = (row, createdOn) => row.canbedeleted && row.canbedeleted.Value === false ? true : Math.abs(Date.parse(row.createdon) - Date.parse(createdOn)) <= 60000;
// It makes a main form, a quick view and a card of one name: "Information", or another word where the environment has another language.
function stockFormNames(rows) {
  const types = new Map();
  for (const { kind, name, type } of rows) if (kind === 'form') types.set(name, new Set([...(types.get(name) || []), type]));
  return new Set(['Information', ...[...types].filter(([, held]) => [2, 6, 11].every((type) => held.has(type))).map(([name]) => name)]);
}

// The unmanaged solutions each part is in: id -> [{ name, since }]. Everything is in Active and Default as well, which says nothing.
async function homesOf(client, parts) {
  const homes = new Map();
  for (let at = 0; at < parts.length; at += 15) {
    const some = parts.slice(at, at + 15);
    const rows = await rowsOf(client, `/solutioncomponents?$select=objectid,createdon&$expand=solutionid($select=uniquename,ismanaged)&$filter=${some.map(({ id }) => `objectid eq ${odataGuid(id)}`).join(' or ')}`, 'which solutions the app\u2019s parts are in',
      (row) => isId(row.objectid) && row.solutionid && typeof row.solutionid.uniquename === 'string' && isYesNo(row.solutionid.ismanaged));
    for (const row of rows) if (!isRestrictedSolution(row.solutionid.uniquename)) homes.set(low(row.objectid), [...(homes.get(low(row.objectid)) || []), { name: row.solutionid.uniquename, since: row.createdon || null }]);
  }
  return homes;
}
const isHome = (homes, name) => Boolean(homes) && homes.length > 0 && homes.every((home) => low(home.name) === low(name));
const homeWords = (homes, name) => {
  const others = (homes || []).filter((home) => low(home.name) !== low(name)).map((home) => home.name);
  return others.length ? `it is also in solution ${list(others)}` : `it is not in solution ${name}`;
};

// The list the maker chooses from: one line for each part, with what is known of it and what goes with it. How many rows a table has is Dataverse's own count, up to a day old.
async function offerLines(client, offered, { homes, solution, extrasOf }) {
  const named = offered.filter((part) => part.kind === 'table');
  const counts = new Map();
  if (named.length) {
    const answer = await client.get(`/RetrieveTotalRecordCount(EntityNames=[${named.map((part) => `'${part.table}'`).join(',')}])`).catch(() => null);
    const held = answer && answer.status === 200 && answer.body && answer.body.EntityRecordCountCollection;
    if (held && Array.isArray(held.Keys) && Array.isArray(held.Values)) held.Keys.forEach((key, i) => counts.set(low(key), held.Values[i]));
  }
  return offered.map((part, i) => {
    const facts = [];
    if (part.kind === 'table') facts.push(counts.has(part.table) ? `about ${counts.get(part.table)} rows, which are deleted` : 'its rows are deleted');
    if (part.kind === 'lookup') facts.push('the column and its values are deleted');
    if (part.kind === 'flow') facts.push('its table, with where every record stands in it, is deleted');
    if (part.createdOn) facts.push(`made ${timeOf(part.createdOn)}`);
    const since = (homes.get(part.id) || []).map((home) => home.since).find(Boolean);
    const later = Date.parse(since) - Date.parse(part.createdOn);
    if (later > 120000) facts.push(`it came into solution ${solution.uniqueName} ${howLong(later)} later, so it may be older than the app`);
    const extras = extrasOf(part);
    if (extras.length) facts.push(`also on it, and not in the spec: ${list(extras)}`);
    return `${i + 1}. ${nameOf(part)} \u2014 ${facts.length ? facts.join('; ') : 'is deleted'}\n     ${part.id}`;
  });
}
const timeOf = (value) => (Number.isNaN(Date.parse(value)) ? 'at a time that is not known' : new Date(Date.parse(value)).toISOString().slice(0, 16).replace('T', ' ') + ' UTC');
const howLong = (ms) => (ms >= 172800000 ? `${Math.round(ms / 86400000)} days` : ms >= 7200000 ? `${Math.round(ms / 3600000)} hours` : `${Math.round(ms / 60000)} minutes`);

/**
 * What a step found by name, held against what was looked at before the first delete: the same flows by id, the same table and the same relationship by the id they have now. Between
 * the two a part can have been deleted and another made under its name. Answers the items that may be deleted; throws where the one found is another.
 */
const LOOKED_AGAIN = new Set(['businessProcessFlows', 'relationship', 'table']);
async function lookedAt(client, step, items, { ids, withTable, gone }) {
  const { kind, label, target } = step;
  const mine = ids.get(step) || [];
  if (!items.length) return items;
  if (kind === 'businessProcessFlows') return items.filter((item) => mine.includes(low(item.id)));
  if (kind === 'relationship' && withTable.has(step)) return items;
  if (!mine.length) return []; // it was not there
  const unlike = (why) => Object.assign(new Error(`${label} was not deleted: ${why}. Run the teardown again`), { failClosed: true });
  let now = null;
  try {
    now = kind === 'table' ? await definitionOf(client, target.logical, ['MetadataId', 'IsManaged'])
      : (await rowsOf(client, `/RelationshipDefinitions?$select=MetadataId&$filter=SchemaName eq ${odataFilterLiteral(target.schemaName, { metadata: true })}`, label, (row) => isId(row.MetadataId)))[0] || null;
  } catch (error) {
    throw unlike(errMsg(error));
  }
  if (now === null) return [];
  if (!mine.includes(low(now.MetadataId))) throw unlike('it is not the one that was looked at before the first delete');
  if (kind === 'table' && now.IsManaged !== false) throw unlike('it is part of an installed product now');
  return items;
}

// Whether what such a step deletes is still there, asked before its delete is sent again (busy.js); null for a step that deletes by an exact id. A run that has stopped looks at nothing,
// and sends nothing either.
const stillOf = ({ kind }, look) => (LOOKED_AGAIN.has(kind) ? async () => { const now = await look(); return !Array.isArray(now) || now.length > 0; } : null);

module.exports = { ownershipOf, lookedAt, timeOf, LOOKED_AGAIN, stillOf };
