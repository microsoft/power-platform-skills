'use strict';
// The two answers of a service that does not know yet what this build made a moment ago, seen live in first builds: the create, or the insert, is sent again as it was, after a wait,
// by the rules and within the limits of the lag of a new table (entity-provision.js LAG_ADMISSION_MS, LAG_SINGLE_RESENDS, lagWait). Loaded only once such an answer has come back.
//
//   POST /RelationshipDefinitions, for a table made just before:
//     400 { "error": { "code": "0x80041102", "message": "The entity with EntityId = '<MetadataId>' was not found in the MetadataCache.LazyDynamicMetadataCache with version 123 and ..." } }
//   POST /contoso_tasks/Microsoft.Dynamics.CRM.CreateMultiple, for a lookup whose relationship was just answered 204:
//     400 { "error": { "code": "0x80048d19", "message": "Error identified in Payload provided by the user for Entity :'contoso_tasks', For more information on this error please follow
//       this help link https://go.microsoft.com/fwlink/?linkid=2195293  ---->  InnerException : Microsoft.OData.ODataException: An undeclared property 'contoso_projectid' which only has
//       property annotations in the payload but no property value was found in the payload. In OData, only declared ...\r\n   at Microsoft.OData..." } }
//
// Both are refusals before anything was written, so what is sent again can make nothing twice; the insert is one transaction, and only the refused one is sent again. The same words
// are the answer to a lookup the spec misspells or a table that is gone, so they are never enough: the table, or the lookup, must be one THIS invocation made. An insert that was sent
// before with an answer that proves nothing (http-client.js HTTP_SEND_HISTORY) may have written its rows, whatever this answer says, so it is not sent again; a relationship may be: a
// second one of its name is refused, and the create then reads which one is there.
const { answeredErrorOf, refusal } = require('../../transport/retry-policy.js');
const { taken, lookupsMade, columnsMade, waitsFor, invocationClaims, NOT_READY, notReadyOf, RUN_AGAIN } = require('../../transport/write-outcome.js');
const { familiesOf } = require('../../support/sdk-families.js');
const { rowsToRemove } = require('./unkeyed-sample-rows.js');
const HTTP_SEND_HISTORY = Symbol.for('power-platform-skills.http-send-history');

const TABLE_NOT_KNOWN = /^The entity with EntityId = '([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})' was not found in the MetadataCache\.LazyDynamicMetadataCache with version\b/i;
const LOOKUP_NOT_KNOWN = /^Error identified in Payload provided by the user for Entity :'([^']+)',[^']*InnerException : Microsoft\.OData\.ODataException: An undeclared property '([^']+)' which only has property annotations in the payload but no property value was found in the payload\./;

// `window`: what the waits for one table have used. The answers of all of its relationships, or of all the parts of its rows, share its time and its count of resends.
const notCaughtUp = (what, { budget, lag }, code, left = 'and nothing of them was written') => `Dataverse has not caught up with ${what}, which this build made a moment ago: it refused ${budget.refused} request(s) in ${Math.round((lag.now() - budget.since) / 1000)} seconds (HTTP 400 ${code}), ${left}`;
const newBudget = () => ({ spentMs: 0, probes: 0, warned: false });

const budgetOf = (budgets, name) => (budgets.has(name) ? budgets : budgets.set(name, newBudget())).get(name);

// Sends again while `refused(outcome)` answers what is not known yet, `{ window, ... }`: `{ outcome, late }`, `late` what the time or the count ran out on, or null. `rules`: the waits and limits of
// a new table's lag (entity-provision.js LAG_RULES); `say(late)` is told of the first wait. Requests refused side by side for one table wait together, and count
// as one sent again, which took as long as the longest of them.
async function whileNotKnown({ first, send, refused, rules, say }) {
  let outcome = first;
  for (let waits = 0; ; waits += 1) {
    const late = refused(outcome);
    if (!late) return { outcome, late: null };
    const { window, window: { budget, lag } } = late;
    if (budget.since === undefined) Object.assign(budget, { since: lag.now(), refused: 0, resent: 0 });
    budget.refused += 1;
    const joined = Boolean(budget.waiting);
    if (!joined && (budget.resent >= rules.limit || rules.spent(budget))) return { outcome, late };
    if (waits === 0) say(late);
    if (!joined) budget.waiting = rules.wait(window, budget.resent).then((room) => { budget.waiting = null; budget.resent += room ? 1 : 0; return room && { longest: 0 }; });
    const round = await budget.waiting;
    if (!round) return { outcome, late };
    const sentAt = lag.now();
    try { outcome = await send(); } finally {
      const took = lag.now() - sentAt;
      budget.spentMs += Math.max(0, took - round.longest);
      round.longest = Math.max(round.longest, took);
    }
  }
}

/**
 * The create of a relationship, refused with `error`: sent again (`send`) while a server does not know one of its tables, which this invocation made, within that table's budget; then what the
 * create answered. Any other failure is thrown as it is. The id in the answer must be that table's, or, when it is none this invocation knows, every table the request names must be one it made:
 * that the id is the table's MetadataId has not been measured, so the words then name no table, and what is waited for is the thing with that id.
 */
async function createRelationshipLater(error, { send, createOpts, result, createdTables, claims, lag, rules }) {
  const tables = createOpts.type === 'OneToMany' ? [createOpts.referencedEntity, createOpts.referencingEntity] : [createOpts.entity1, createOpts.entity2];
  // The MetadataId of a table an acknowledged create of this invocation made (null: it is not known), or undefined for any other table.
  const idOf = (table) => {
    const own = Object.values(result.entities).find((t) => t && t.metadataId && t.logicalName === table);
    if (own) return String(own.metadataId).toLowerCase();
    return createdTables instanceof Set && createdTables.has(table) ? taken(claims, `table:${table}`) : undefined;
  };
  const refused = ({ failure }) => {
    if (failure?.statusCode !== 400 || typeof failure.url !== 'string' || !failure.url.endsWith('/RelationshipDefinitions')) return null;
    const { code, message } = answeredErrorOf(failure) || {};
    const id = String(code).toLowerCase() === '0x80041102' && typeof message === 'string' ? TABLE_NOT_KNOWN.exec(message)?.[1].toLowerCase() : undefined;
    if (!id) return null;
    const table = tables.find((one) => idOf(one) === id);
    if (!table && (taken(claims, id) !== null || tables.some((one) => idOf(one) === undefined))) return null;
    return { what: table ? `table ${table}` : 'one of its tables', window: { lag, budget: budgetOf(lag.budgets, table || id) } };
  };
  if (!refused({ failure: error })) throw error;
  const { outcome, late } = await whileNotKnown({
    first: { failure: error }, send: () => send().then((value) => ({ value }), (failure) => ({ failure })), refused, rules,
    say: ({ what }) => lag.warn(`relationship ${createOpts.schemaName} was refused because Dataverse does not know ${what} yet, which this build made a moment ago \u2014 waiting, then sending it again`),
  });
  if (late) throw refusal(`relationship ${createOpts.schemaName} is not there yet. ${notCaughtUp(late.what, late.window, '0x80041102')}. ${RUN_AGAIN}`, { code: 'metadata-not-ready', cause: outcome.failure });
  if (outcome.failure) throw outcome.failure;
  return outcome.value;
}

/**
 * The bulk inserts of ONE table's sample rows, within one budget. `insert(answer, [path, body], send)`: one the transport answered with a 400 (`{ status, body }`) is sent again while a server
 * does not know a lookup the rows bind, which this invocation made, each spelled exactly as it was made; it answers the last answer. `stop(error, written)`: the step's stop when the time ran
 * out, or null; `written` is how many rows of the table its earlier parts wrote.
 */
function rowsLater({ spec, dataModel, createdTables, writeStderr, now, sleep, random }, { table, decided, rules }) {
  const logical = table.toLowerCase();
  const made = lookupsMade(createdTables instanceof Set ? createdTables : dataModel);
  const window = { lag: { now, sleep, random }, budget: createdTables instanceof Set ? budgetOf(waitsFor(createdTables), logical) : newBudget() };
  let late = null;
  let said = false;
  const say = ({ name }) => {
    if (!said) writeStderr(`Dataverse does not know lookup ${name} of ${table} yet, which this build made a moment ago \u2014 waiting, then sending the sample rows again.\n`);
    said = true;
  };
  return {
    async insert(answer, [path, body], send) {
      const refused = (given) => {
        const { error, [HTTP_SEND_HISTORY]: history } = (given && given.status === 400 && given.body) || {};
        if (String(error?.code).toLowerCase() !== '0x80048d19' || typeof error.message !== 'string' || history?.earlierAmbiguous !== false) return null;
        const [, set, name] = LOOKUP_NOT_KNOWN.exec(error.message) || [];
        if (!name || !path.endsWith(`/${set}/Microsoft.Dynamics.CRM.CreateMultiple`) || !made.has(`${logical}|${name}`)) return null;
        return (body?.Targets || []).some((row) => Object.hasOwn(row, `${name}@odata.bind`)) ? { name, window } : null;
      };
      const ended = await whileNotKnown({ first: answer, send, refused, rules, say });
      late = ended.late;
      return ended.outcome;
    },
    stop(cause, written) {
      // Without a `late` of its own, one refused for a table or another column (the rule below).
      const why = late ? `${notCaughtUp(`lookup ${late.name} of table ${table}`, window, '0x80048d19')}.` : notReadyOf(cause);
      if (!why) return null;
      const remove = rowsToRemove({ spec, table: logical, written, decided });
      const next = remove.length
        ? `Sample rows without a key are already there, and the next build cannot tell which ones they are, so the same command alone does not finish the build. First remove the sample rows of ${remove.length === 1 ? remove[0] : `these tables, in this order: ${remove.join(', ')}`}. Then run the same command again in a few minutes. Or run it without --sample-data.`
        : RUN_AGAIN;
      return refusal(`sample rows of ${table} are not there yet${written ? `, except the first ${written}` : ''}. ${why} ${next}`, { code: 'metadata-not-ready', cause });
    },
  };
}

// THE RULE, for every other write of a build: one refused with an answer that says a table or a column is not known, which names what THIS invocation made, is sent again. The answers:
//   0x80041102  The entity with a name = 'contoso_task' with namemapping = 'Logical' was not found in the MetadataCache.LazyDynamicMetadataCache with version 162 and timestamp 162
//   0x80041102  the same with `EntityId = '<MetadataId>'` (above)
//   0x80040303  The column, fetchxml, has invalid fetch.  Error : 'contoso_task' entity doesn't contain attribute with Name = 'contoso_note' and NameMapping = 'Logical' (look up ...
//               (0x80041103 when nothing wraps it)
//   0x80040203  Saved Query cannot have returnedTypeCode of 0 and a non null fetchXml     - names nothing: the table is the one the request states
const NAMED = /^The entity with a name = '([^']+)' with namemapping = 'Logical' was not found in the MetadataCache\b/i;
const NO_COLUMN = /'([^']+)' entity doesn.t contain attribute with Name\s*=\s*'([^']+)' and NameMapping\s*=\s*'Logical'/i;
const NO_TYPE = /^Saved Query cannot have returnedTypeCode of 0 and a non null fetchXml/i;
// A create the build sealed to ONE send is refused here, unsent, when it is sent again (gates/leave-loop.js pinRefusedAnswer, managed/dashboard-create-answers.js): the service's own answer then stands.
const SEALED = new Set(['create-local-draft-changed', 'dashboard-create-receipt-refused']);

// What a refused write names that this invocation made: `{ table, what }`, or null. The table must be one the request itself is about: its name stands in it as a value - a type, a target, a fetch's
// entity (`"returnedtypecode":"contoso_task"`, `<entity name=\"contoso_task\">`, `Keys` of LogicalName='contoso_task') - or its MetadataId does. A name inside a label is no such value.
// A publish (no `args`) ships whatever is saved on its table, other tables' columns in a fetch included, so there it is enough that this invocation made what is named.
function newlyMade({ code, message }, args, createdTables) {
  const [url, body] = args || ['', null];
  const text = `${decodeURIComponent(url)} ${JSON.stringify(body)}`.toLowerCase();
  const about = (name) => !args || new RegExp(`(?:["'>]|crm\\.)${name}(?:["'<]|\\\\")`).test(text) || text.includes(taken(invocationClaims(createdTables), `table:${name}`) || '\n');
  const table = (name, what = `table ${name}`) => (createdTables.has(name) && about(name) ? { table: name, what } : null);
  if (code === '0x80041102') {
    const id = TABLE_NOT_KNOWN.exec(message)?.[1].toLowerCase();
    const owner = id && !url.endsWith('/RelationshipDefinitions') ? taken(invocationClaims(createdTables), id) : null; // a relationship's has its own rule above
    return owner && owner.startsWith('table:') ? table(owner.slice('table:'.length)) : table(NAMED.exec(message)?.[1].toLowerCase());
  }
  if (code === '0x80040303' || code === '0x80041103') {
    const [name, column] = (NO_COLUMN.exec(message) || []).slice(1).map((text) => text.toLowerCase());
    const made = name && (columnsMade(createdTables).has(`${name}|${column}`) || (createdTables.has(name) && column === `${name}id`));
    return made && about(name) ? { table: name, what: `column ${column} of table ${name}` } : null;
  }
  return code === '0x80040203' && NO_TYPE.test(message) ? table(String(body?.returnedtypecode).toLowerCase()) : null;
}

/** An eligible single write (write-outcome.js) answered with a 400: send it again by the rule above, marking the last answer if the time runs out. */
async function writeLater(answer, verb, args, send, { createdTables, refusedEdits, copyOf, warn, rules, takeLag }) {
  const lag = {};
  const refused = (given) => {
    const { error, [HTTP_SEND_HISTORY]: history } = (given && given.status === 400 && given.body) || {};
    if (!error || typeof error.code !== 'string' || typeof error.message !== 'string' || history?.earlierAmbiguous !== false) return null;
    const code = error.code.toLowerCase();
    const made = newlyMade({ code, message: error.message }, args, createdTables);
    return made && { ...made, code, window: { lag, budget: budgetOf(waitsFor(createdTables), made.table) } };
  };
  if (!refused(answer)) return answer;
  Object.assign(lag, takeLag());
  // The workspace's copy that was refused, read while the SDK's push still holds it (an edit of the session waits for that).
  const [, set, id] = (verb === 'patch' && /\/(savedqueries|savedqueryvisualizations|systemforms)\(([0-9a-f-]{36})\)/i.exec(args[0])) || [];
  const copies = await Promise.all((set ? COPIES[set.toLowerCase()] : []).map(async ([type, folder]) => ({ type, id, read: () => copyOf(folder, id), text: await copyOf(folder, id).catch(() => null) })));
  const { outcome, late } = await whileNotKnown({
    first: answer, send, refused, rules,
    say: ({ what }) => { if (typeof warn === 'function') warn(`Dataverse does not know ${what} yet, which this build made a moment ago \u2014 waiting, then sending the refused request again`); },
  });
  if (SEALED.has(outcome?.body?.error?.code)) return answer;
  if (late) {
    Object.defineProperty(outcome.body, NOT_READY, { value: `${notCaughtUp(late.what, late.window, late.code)}.` });
    refusedEdits.push(...copies.filter((copy) => copy.text !== null));
  }
  return outcome;
}

// What Dataverse answered to a publish it refused, `{ status, body }`, or null: to the SDK's (`{ publish: { kind: 'failed', error } }`, the answer's body kept as the error's cause), or to one of tables by
// name (managed/table-publish.js publishTablesXml: `{ ok: false }`, the answer under PUBLISH_RESPONSE).
function publishRefusal(outcome) {
  if (outcome && outcome.publish && outcome.publish.kind === 'failed') return { status: Object(outcome.publish.error).statusCode, body: Object(outcome.publish.error).cause };
  return (outcome && outcome.ok === false && outcome[require('../../transport/governed-answer.js').PUBLISH_RESPONSE]) || null;
}
// What such a refusal names that this invocation made, `{ table, what, code, body }`, or null.
function publishNotKnownYet(outcome, createdTables) {
  const { status, body } = publishRefusal(outcome) || {}, error = Object(body).error;
  if (status !== 400 || !error || typeof error.code !== 'string' || typeof error.message !== 'string') return null;
  const code = error.code.toLowerCase(), made = newlyMade({ code, message: error.message }, null, createdTables);
  return made && { ...made, code, body };
}
/**
 * A publish refused with `first` because Dataverse does not know a column or a table yet that this invocation made: sent again (`send`, which answers as the first one was answered, and throws the build's own stop for
 * one whose answer leaves it open) after a wait, within a budget of the table's publishes, as large as the one of its writes above and apart from it: a publish takes seconds itself, and a save that follows it would find nothing left. Measured live: the same publish is taken 0.3 to 5.4 seconds later. Any other refusal is answered as it came.
 */
async function publishLater(first, send, { createdTables, warn, rules, takeLag }) {
  let lag = null;
  const refused = (outcome) => {
    const made = publishNotKnownYet(outcome, createdTables);
    return made && { ...made, window: { lag: lag ||= takeLag(), budget: budgetOf(waitsFor(createdTables), `publish of ${made.table}`) } };
  };
  const { outcome, late } = await whileNotKnown({
    first, send, refused, rules,
    say: ({ what }) => { if (typeof warn === 'function') warn(`Dataverse does not know ${what} yet, which this build made a moment ago \u2014 waiting, then publishing again`); },
  });
  if (late && Object.isExtensible(late.body)) Object.defineProperty(late.body, NOT_READY, { value: `${notCaughtUp(late.what, late.window, late.code, 'so the changes are saved and not published')}.`, configurable: true });
  return outcome;
}

const COPIES = { savedqueries: [['view', 'views']], savedqueryvisualizations: [['chart', 'charts']], systemforms: [['form', 'forms'], ['dashboard', 'dashboards']] };
// The edits so refused, `{ type, id, text, read }`, stay in the workspace's copies. What was saved before them is published as the build stops, which moves the rows, and the next run would then stop at an
// edit nobody sent. Each is the spec's, which every run makes again, so the copy is read anew - only while it still is the
// draft that was refused (`text`): an edit made since is somebody's, and stays. One that cannot be read is left too, and the next run says what it finds.
async function dropRefusedEdits(sdk, edits) {
  for (const { type, id, text, read } of edits) {
    await familiesOf(sdk).session.getArtifact(type, id).catch(() => null); // in its turn: after every edit that waited for the push
    if (await read().catch(() => null) === text) await familiesOf(sdk).session.fetchArtifact(type, id, { overwrite: true }).catch(() => {});
  }
}

module.exports = { createRelationshipLater, rowsLater, writeLater, publishNotKnownYet, publishLater, dropRefusedEdits };
