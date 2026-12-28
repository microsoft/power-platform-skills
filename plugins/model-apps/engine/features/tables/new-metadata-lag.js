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
const { taken, lookupsMade } = require('../../transport/write-outcome.js');
const { unkeyedSampleTables } = require('./unkeyed-sample-rows.js');
const HTTP_SEND_HISTORY = Symbol.for('power-platform-skills.http-send-history');

const TABLE_NOT_KNOWN = /^The entity with EntityId = '([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})' was not found in the MetadataCache\.LazyDynamicMetadataCache with version\b/i;
const LOOKUP_NOT_KNOWN = /^Error identified in Payload provided by the user for Entity :'([^']+)',[^']*InnerException : Microsoft\.OData\.ODataException: An undeclared property '([^']+)' which only has property annotations in the payload but no property value was found in the payload\./;

const notCaughtUp = (what, { sends, seconds }, code) => `Dataverse has not caught up with ${what}, which this build made a moment ago: it refused the request ${sends} time(s) in ${seconds} seconds (HTTP 400 ${code}), and nothing of it was written`;
const RUN_AGAIN = 'Run the same command again in a few minutes: it finds what is already there and finishes the build.';

// Sends again while `refused(outcome)` names what is not known yet: `{ outcome, late }`, `late` what the time ran out on, `{ name, sends, seconds }`, or null. `rules`: the waits and
// limits of a new table's lag (entity-provision.js LAG_RULES); `window`: its clock and the budget; `say(name)` is told of the first wait.
async function whileNotKnown({ first, send, refused, window, rules, say }) {
  const started = window.lag.now();
  let outcome = first;
  let name = refused(outcome);
  let sends = 1;
  if (name) say(name);
  while (name && sends <= rules.limit && !rules.spent(window.budget) && await rules.wait(window, sends - 1)) {
    outcome = await rules.charged(window, send);
    sends += 1;
    name = refused(outcome);
  }
  return { outcome, late: name ? { name, sends, seconds: Math.round((window.lag.now() - started) / 1000) } : null };
}

/**
 * The create of a relationship, refused with `error`: sent again (`send`) while a server does not know one of its tables, which this invocation made, within that table's budget; then what the
 * create answered. Any other failure is thrown as it is. The id in the answer must be that table's, or, when it is none this invocation knows, every table the request names must be one it made.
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
    return tables.find((table) => idOf(table) === id) || (taken(claims, id) === null && tables.every((table) => idOf(table) !== undefined) ? tables[1] : null);
  };
  const name = refused({ failure: error });
  if (!name) throw error;
  if (!lag.budgets.has(name)) lag.budgets.set(name, { spentMs: 0, probes: 0, warned: false });
  const { outcome, late } = await whileNotKnown({
    first: { failure: error }, send: () => send().then((value) => ({ value }), (failure) => ({ failure })), refused, window: { lag, budget: lag.budgets.get(name) }, rules,
    say: () => lag.warn(`relationship ${createOpts.schemaName} was refused because Dataverse does not know table ${name} yet, which this build made a moment ago \u2014 waiting, then sending it again`),
  });
  if (late) throw refusal(`${notCaughtUp(`table ${late.name}`, late, '0x80041102')}, so relationship ${createOpts.schemaName} is not there yet. ${RUN_AGAIN}`, { code: 'metadata-not-ready', cause: outcome.failure });
  if (outcome.failure) throw outcome.failure;
  return outcome.value;
}

/**
 * The bulk inserts of ONE table's sample rows, within one budget. `insert(answer, [path, body], send)`: one the transport answered with a 400 (`{ status, body }`) is sent again while a server
 * does not know a lookup the rows bind, which this invocation made; it answers the last answer. `stop(error)`: what the step's stop says when the time ran out, `{ why, stop }`, or null.
 */
function rowsLater({ spec, dataModel, createdTables, writeStderr, now, sleep, random }, { table, group, rules }) {
  const logical = table.toLowerCase();
  const made = lookupsMade(createdTables instanceof Set ? createdTables : dataModel);
  const window = { lag: { now, sleep, random }, budget: { spentMs: 0, probes: 0 } };
  let late = null;
  let said = false;
  const say = (name) => {
    if (!said) writeStderr(`Dataverse does not know lookup ${name} of ${table} yet, which this build made a moment ago \u2014 waiting, then sending the sample rows again.\n`);
    said = true;
  };
  return {
    async insert(answer, [path, body], send) {
      const refused = (given) => {
        const { error, [HTTP_SEND_HISTORY]: history } = (given && given.status === 400 && given.body) || {};
        if (String(error?.code).toLowerCase() !== '0x80048d19' || typeof error.message !== 'string' || history?.earlierAmbiguous !== false) return null;
        const [, set, name] = LOOKUP_NOT_KNOWN.exec(error.message) || [];
        if (!name || !path.endsWith(`/${set}/Microsoft.Dynamics.CRM.CreateMultiple`) || !made.has(`${logical}|${name.toLowerCase()}`)) return null;
        const bind = `${name}@odata.bind`.toLowerCase();
        return (body?.Targets || []).some((row) => Object.keys(row).some((key) => key.toLowerCase() === bind)) ? name : null;
      };
      const ended = await whileNotKnown({ first: answer, send, refused, window, rules, say });
      late = ended.late;
      return ended.outcome;
    },
    stop(cause) {
      if (!late) return null;
      const why = notCaughtUp(`lookup ${late.name} of table ${table}`, late, '0x80048d19');
      // Rows these bind to that have no key are written by now, and the next build cannot tell which they are (unkeyed-sample-rows.js).
      const bound = new Set(group.records.flatMap((row) => row.binds.map((bind) => bind.parentEntity)));
      const parents = unkeyedSampleTables(spec).filter((t) => t.logical !== logical && bound.has(t.logical)).map((t) => t.e.schemaName).join(', ');
      const next = parents ? `The next build cannot tell which rows of ${parents} these belong to, because those have no key and are written: remove the sample rows of ${parents}, then run the same command again in a few minutes, or run it without --sample-data.` : RUN_AGAIN;
      return { why, stop: () => refusal(`${why}, so the sample rows of ${table} are not there yet. ${next}`, { code: 'metadata-not-ready', cause }) };
    },
  };
}

module.exports = { createRelationshipLater, rowsLater };
