'use strict';
// Sample rows below rows without a key (unkeyed-sample-rows.js, ROWS WITH A KEY BELOW THEM, says why): the ids those with a key are sent with, and what becomes of them when their insert is refused as
// one of rows that are there. A build finds such rows by their key right before it adds them, which does not show a row that an earlier build's insert is still to commit; the ids refuse the later insert.
// And the stop where no id can (keepOnce). Loaded only by a run that has such rows.
const { sampleRecordsFor, sampleRowKeyResolved, dashboardNameKey } = require('../../contract/app-spec.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { idText } = require('../../transport/insert-outcome.js');
const { BuildHalt } = require('../../transport/halt.js');
const { RETRY } = require('../../transport/retry-policy.js');
const { sampleRowKeyAdvice } = require('../../contract/sample-row-key.js');
const { refusal } = require('../../support/refusal.js');
const { keyFoldOf, SAMPLE_DATA_MATCH_AMBIGUOUS } = require('./sample-key-answers.js');
const { hashedId } = require('./sample-row-ids.js');
const { runEnded, whyUnread, unreadHalt, answeredRefusal, refusedAsDuplicate, toldBySql, tableOf, ownFacts, keyOf, parentsOf, presentIds, written, unread, lookUpRows } = require('./sample-row-reads.js');

const lower = (name) => String(name).toLowerCase();
const KEYED = 'model-apps/sample-rows/keyed/v1'; // the first line of the text an id is the hash of (sample-row-ids.js)

// What an id takes of a key's value: two values give the same exactly when Dataverse, whose `eq` the rows are looked up with, was measured to take them as one (app-spec.js dashboardNameKey). That fold takes
// one pair more as one, a Hangul syllable and the same one decomposed, which the service keeps apart: two rows can have them, so the syllables count here as they are written.
// Where an environment's language tells accents apart too, two keys that differ by one alone still give one id: the second is then refused, and never added twice.
const HANGUL = /[\uac00-\ud7a3\u1100-\u11ff\ua960-\ua97c\ud7b0-\ud7fb]/g; // syllables, and the letters they decompose into
const keyValue = (value) => [dashboardNameKey(value), (value.match(HANGUL) || []).join('')];

// What the ids take of table `e`, which this run did not make: read once a run (`facts`), null when there is no such table.
async function factsOf(provision, e, facts, stage = 'rows') {
  const logical = lower(e.schemaName);
  if (facts.has(logical)) return facts.get(logical);
  let table;
  try { table = await tableOf(requestClientOf(provision), logical, 'TableType'); } catch (thrown) {
    if (runEnded(thrown)) throw thrown;
    table = { unread: { thrown, status: thrown && thrown.statusCode } };
  }
  if (table && table.unread) {
    const why = whyUnread(table.unread, 'the answer did not describe it');
    throw unreadHalt(`could not read what kind of table ${e.schemaName} is (${why}), which says how its sample rows are to be added. ${written(stage, e.schemaName)} Run the command again once the environment answers, or run it without --sample-data.`, table.unread, why);
  }
  facts.set(logical, table && ownFacts(table));
  return facts.get(logical);
}

/**
 * The rows of table `e`, `made` what is known of it when this run made it: { giveIds, thereAfter }, or null for a table whose rows get no id (not Standard: nothing refuses a second insert whole).
 * `who` is a reader of WhoAmI's answer (identityReader), `entitySetFor` answers a table's set, and `sayThere(count)` warns that another build's rows count as added.
 */
async function keyedRows(provision, { e, facts, made, who, entitySetFor, sayThere }) {
  const table = made || await factsOf(provision, e, facts);
  if (!table || table.tableType !== 'Standard' || !idText(table.metadataId)) return null;
  const own = { organizationId: (await who()).OrganizationId, metadataId: table.metadataId, table: lower(e.schemaName) };
  if (!idText(own.organizationId)) return null;
  let group;
  return {
    /**
     * Puts an id on each row of the seed group that states none. It is of the key's value alone (keyValue): the row is looked up by that value,
     * so another build that adds it, whatever else its spec says, is to be refused.
     */
    giveIds(given) {
      group = given;
      for (const { body } of group.records) {
        if (!Object.keys(body).some((column) => lower(column) === lower(table.id))) body[table.id] = hashedId(KEYED, own, group.matchOn, ...keyValue(String(body[lower(group.matchOn)])));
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
      if (missing.length === wave.length && toldBySql(refused)) return null; // no row explains it, so another rule refused them
      const found = wave.length - missing.length;
      if (!missing.length) {
        sayThere(wave.length);
        return wave.map((i) => read.ids[i]);
      }
      throw refusal(`Dataverse refused the ${wave.length} sample row(s) for ${e.schemaName} as duplicates of rows that are there, and added none of them. Looked up again by ${keyFold.column}, ${found} of them ${found === 1 ? 'is' : 'are'} there. Not found: `
        + `${missing.slice(0, 10).map((i) => `'${keyFold.valueOfRow[i]}'`).join(', ')}${missing.length > 10 ? ` and ${missing.length - 10} more` : ''}. Run the same command again: it adds the rows that are not there. If it stops here again, a build added one of these rows before and its ${keyFold.column} `
        + 'was changed since, or this account cannot read it: give the row that value again, or write its new one in the App Spec. Or run the command without --sample-data.', { code: 'SAMPLE_DATA_ROWS_NOT_THERE' });
    },
  };
}

/**
 * Stops the build at rows still to be added to table `e`, below keyless ones, when nothing would refuse a second insert of them and the build may be the second: a table above it, at any distance, has rows
 * an earlier or another build added, which this one found by their ids and went on below - for `e` or for any other table, in this attempt or an earlier one (`again`, and what is `decided`). That build may have
 * sent `e`'s rows too, and they can still commit after this one looked for them. Where 2.31.1 went on, at rows it left as they were, so does this. A group with a key whose every row is there has nothing to add: it is left as it is.
 */
async function keepOnce(provision, { e, spec, decided, again, facts, keyless, prior, stage, who }) {
  const logical = lower(e.schemaName);
  const entry = decided.get(logical);
  if (entry ? entry.state !== 'add' : keyless.has(logical)) return; // left out, there, or not looked at yet: its own turn comes
  const byName = (name) => spec.entities.find((x) => lower(x.schemaName) === name);
  const above = new Set();
  const climb = (name) => { for (const b of parentsOf(sampleRecordsFor(spec, byName(name)))) if (!above.has(lower(b.entity))) { above.add(lower(b.entity)); climb(lower(b.entity)); } };
  climb(logical);
  const was = (name) => decided.get(name) || {};
  const source = [...above].find((name) => again.has(name) || (was(name).state === 'there' && (was(name).known || was(name).anchored)));
  if (!source) return;
  const before = prior ? prior.get(logical) : undefined;
  if (before && before.state === 'there') { decided.set(logical, before); return; }
  const own = await factsOf(provision, e, facts, stage);
  if (!own || (own.tableType === 'Standard' && idText(own.metadataId) && (!who || idText((await who()).OrganizationId)))) return;
  if (!keyless.has(logical)) {
    const records = sampleRecordsFor(spec, e);
    const { column } = sampleRowKeyResolved(e, records, spec);
    const table = keyOf(spec, logical) || e.schemaName;
    let there;
    try { there = await presentIds(provision, { e, logical, table }, records, spec, column); } catch (thrown) {
      if (runEnded(thrown) || (thrown && thrown.code === SAMPLE_DATA_MATCH_AMBIGUOUS)) throw thrown;
      there = { unread: { thrown, status: thrown && thrown.statusCode } };
    }
    if (there && there.unread) throw unread(table, there.unread, stage, 'rows');
    if (there && there.ids) { decided.set(logical, { state: 'there', ids: there.ids, column, alone: true }); return; }
  }
  const parent = byName([...above].find((name) => keyless.has(name)));
  throw new BuildHalt(`sample rows of ${e.schemaName} have to be added, below sample rows of ${byName(source).schemaName} that an earlier or another build added. That build may have sent the rows of ${e.schemaName} too, and ${e.schemaName} is not a standard table, `
    + `so if they still arrive each row would be there twice. ${written(stage, e.schemaName)} For ${parent.schemaName}: ${sampleRowKeyAdvice(parent, was(lower(parent.schemaName)).problem)} Or run the command without --sample-data.`,
  { phase: 'sample-data', code: 'SAMPLE_DATA_PARENT_NOT_ADDED', recoverable: false, retry: RETRY.NEVER });
}

module.exports = { keyedRows, keepOnce };
