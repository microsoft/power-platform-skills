'use strict';
// Sample rows WITH a key below rows without one (unkeyed-sample-rows.js, ROWS WITH A KEY BELOW THEM, says why): the ids they are sent with, and what becomes of them when their insert is refused as
// one of rows that are there. A build finds such rows by their key right before it adds them, which does not show a row that an earlier build's insert is still to commit; the ids refuse the later insert.
// Loaded only by a run that adds such rows.
const { dashboardNameKey } = require('../../contract/app-spec.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { idText } = require('../../transport/insert-outcome.js');
const { refusal } = require('../../support/refusal.js');
const { keyFoldOf, SAMPLE_DATA_MATCH_AMBIGUOUS } = require('./sample-key-answers.js');
const { hashedId } = require('./sample-row-ids.js');
const { runEnded, whyUnread, unreadHalt, answeredRefusal, refusedAsDuplicate, tableOf, ownFacts, lookUpRows, unkeyedRowsWarning } = require('./unkeyed-sample-rows.js');

const lower = (name) => String(name).toLowerCase();
const KEYED = 'model-apps/sample-rows/keyed/v1'; // the first line of the text an id is the hash of (sample-row-ids.js)

// What the ids take of table `e`, which this run did not make: read once a run (`facts`), null when there is no such table.
async function factsOf(provision, e, facts) {
  const logical = lower(e.schemaName);
  if (facts.has(logical)) return facts.get(logical);
  let table;
  try { table = await tableOf(requestClientOf(provision), logical, 'TableType'); } catch (thrown) {
    if (runEnded(thrown)) throw thrown;
    table = { unread: { thrown, status: thrown && thrown.statusCode } };
  }
  if (table && table.unread) {
    const why = whyUnread(table.unread, 'the answer did not describe it');
    throw unreadHalt(`could not read what kind of table ${e.schemaName} is (${why}), which says how its sample rows are to be added. No sample row of ${e.schemaName} was written. Run the command again once the environment answers, or run it without --sample-data.`, table.unread, why);
  }
  facts.set(logical, table && ownFacts(table));
  return facts.get(logical);
}

/**
 * The rows of table `e`, `made` what is known of it when this run made it: { giveIds, thereAfter }, or null for a table whose rows get no id (not Standard: nothing refuses a second insert whole).
 * `who` is a reader of WhoAmI's answer (identityReader), `entitySetFor` answers a table's set.
 */
async function keyedRows(provision, { e, facts, made, who, entitySetFor, writeStderr }) {
  const table = made || await factsOf(provision, e, facts);
  if (!table || table.tableType !== 'Standard' || !idText(table.metadataId)) return null;
  const own = { organizationId: (await who()).OrganizationId, metadataId: table.metadataId, table: lower(e.schemaName) };
  if (!idText(own.organizationId)) return null;
  let group;
  return {
    /**
     * Puts an id on each row of the seed group that states none. It is of the key's value alone, under the fold by which two values are one (sample-key-answers.js): the row is looked up by that value,
     * so another build that adds it, whatever else its spec says, is to be refused.
     */
    giveIds(given) {
      group = given;
      for (const { body } of group.records) {
        if (!Object.keys(body).some((column) => lower(column) === lower(table.id))) body[table.id] = hashedId(KEYED, own, group.matchOn, dashboardNameKey(String(body[lower(group.matchOn)])));
      }
    },
    /**
     * The ids of the rows at `wave` when their insert was refused (`refused`, insert-outcome.js insertAnswer) as one of rows that are there: found by their key now, by the lookup the step makes.
     * Null when the refusal is another one, and the step ends on it. Not all found: the build stops, since the insert cannot be sent again as it is.
     */
    async thereAfter(refused, wave) {
      if (!answeredRefusal(refused) || !refusedAsDuplicate(refused)) return null;
      const keyFold = keyFoldOf(group, e.schemaName);
      let read;
      try { read = await lookUpRows(requestClientOf(provision), { set: table.set || await entitySetFor(own.table), id: table.id }, keyFold); } catch (thrown) {
        if (runEnded(thrown) || (thrown && thrown.code === SAMPLE_DATA_MATCH_AMBIGUOUS)) throw thrown;
        read = { unread: { thrown, status: thrown && thrown.statusCode } };
      }
      if (read.unread) {
        const why = whyUnread(read.unread, 'the answer was not a list of its rows');
        throw unreadHalt(`Dataverse refused the sample rows of ${e.schemaName} as duplicates, and whether they are there could not be read (${why}). None of them was added. Run the command again once the environment answers.`, read.unread, why);
      }
      const missing = wave.filter((i) => !idText(read.ids[i]));
      const found = wave.length - missing.length;
      if (!missing.length) {
        writeStderr(unkeyedRowsWarning(e, wave.length, { state: 'there', anchored: true }));
        return wave.map((i) => read.ids[i]);
      }
      throw refusal(`Dataverse refused the ${wave.length} sample row(s) for ${e.schemaName} as duplicates of rows that are there, and added none of them. Looked up again by ${keyFold.column}, ${found} of them ${found === 1 ? 'is' : 'are'} there. Not found: `
        + `${missing.slice(0, 10).map((i) => `'${keyFold.valueOfRow[i]}'`).join(', ')}${missing.length > 10 ? ` and ${missing.length - 10} more` : ''}. Run the same command again: it adds the rows that are not there. If it stops here again, a build added one of these rows before and its ${keyFold.column} `
        + 'was changed since, or this account cannot read it: give the row that value again, or write its new one in the App Spec. Or run the command without --sample-data.', { code: 'SAMPLE_DATA_ROWS_NOT_THERE' });
    },
  };
}

module.exports = { keyedRows };
