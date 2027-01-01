'use strict';
// Sample rows below rows without a key (unkeyed-sample-rows.js, ROWS WITH A KEY BELOW THEM, says why): the ids those with a key are sent with, and what becomes of them when their insert is refused as
// one of rows that are there. A build finds such rows by their key right before it adds them, which does not show a row that an earlier build's insert is still to commit; the ids refuse the later insert.
// And the stop where no id can (keepOnce). Loaded only by a run that has such rows.
const { sampleRecordsFor, sampleRowKeyResolved, dashboardNameKey } = require('../../contract/app-spec.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { odataGuid } = require('../../contract/odata-guid.js');
const { idText } = require('../../transport/insert-outcome.js');
const { BuildHalt } = require('../../transport/halt.js');
const { RETRY } = require('../../transport/retry-policy.js');
const { refusal } = require('../../support/refusal.js');
const { keyFoldOf, SAMPLE_DATA_MATCH_AMBIGUOUS } = require('./sample-key-answers.js');
const { hashedId } = require('./sample-row-ids.js');
const { runEnded, goesOn, ok, whyUnread, unreadHalt, answeredRefusal, refusedAsDuplicate, toldBySql, leaveOrEmpty, tableOf, ownFacts, keyOf, parentsOf, presentIds, written, unread, lookUpRows } = require('./sample-row-reads.js');

const lower = (name) => String(name).toLowerCase();
const IDS_TO_A_READ = 100; // some 10 KB of address at most: Dataverse takes a request line of 32 KB
const KEYED = 'model-apps/sample-rows/keyed/v1'; // the first line of the text an id is the hash of (sample-row-ids.js)

// What an id takes of a key's value: its fold, which is how Dataverse was measured to compare (app-spec.js dashboardNameKey), and a Hangul syllable as it is written, which the fold takes apart and the service does not. Where
// the fold takes more away than letter case - an accent, a trailing space, a full-width form - the value's own text goes in too: a language that tells accents apart keeps `Cafe` and `Caf\u00e9` as two rows, and under one id the
// second was refused, or taken for the first where somebody had renamed that one. Two builds of one spec write a key alike, which is all the id is for; another spelling is found by the lookup.
// The fold takes nothing away when it is the value in lower case, its letters decomposed (NFD, so that Cyrillic \u0439, which the fold keeps, counts as kept). Nearly every key is so.
// Two rows can still share an id, where the account is not shown the one that is there: `I` and `i` in Turkish and Azeri, which are two letters there and one in lower case here.
const HANGUL = /[\uac00-\ud7a3\u1100-\u11ff\ua960-\ua97c\ud7b0-\ud7fb]/g; // syllables, and the letters they decompose into
function keyValue(value) {
  const [fold, text] = [dashboardNameKey(value), value.toLowerCase()];
  return [fold, (value.match(HANGUL) || []).join(''), ...(fold === text.normalize('NFD') ? [] : [text])];
}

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
 * `who` is a reader of WhoAmI's answer (identityReader), `entitySetFor` answers a table's set, `sayThere(count)` warns that another build's rows count as added, and `say` takes any other warning.
 */
async function keyedRows(provision, { e, facts, made, who, entitySetFor, sayThere, say }) {
  const table = made || await factsOf(provision, e, facts);
  if (!table || table.tableType !== 'Standard' || !idText(table.metadataId)) return null;
  const own = { organizationId: (await who()).OrganizationId, metadataId: table.metadataId, table: lower(e.schemaName) };
  if (!idText(own.organizationId)) return null;
  let group;
  const given = new Map(); // the place of each row this run gave an id -> that id
  // What `ask(client, set)` read of the table after a refusal; a read that is no whole answer stops the run, to be run again.
  const readAfter = async (ask) => {
    let read;
    try { read = await ask(requestClientOf(provision), table.set || await entitySetFor(own.table)); } catch (thrown) {
      if (runEnded(thrown) || (thrown && thrown.code === SAMPLE_DATA_MATCH_AMBIGUOUS)) throw thrown;
      read = { unread: { thrown, status: thrown && thrown.statusCode } };
    }
    if (!read.unread) return read;
    const why = whyUnread(read.unread, 'the answer was not a list of its rows');
    throw unreadHalt(`Dataverse refused the sample rows of ${e.schemaName} as duplicates, and whether they are there could not be read (${why}). None of them was added. Run the command again once the environment answers.`, read.unread, why);
  };
  // The rows there are under the ids of the rows at `places`: [place, id, the key it has now] each, IDS_TO_A_READ to a request.
  //   GET /contoso_entries?$select=contoso_entryid,contoso_name&$filter=contoso_entryid eq <id> or contoso_entryid eq <id>
  const keysUnder = async (places, column) => {
    const under = [];
    for (let from = 0; from < places.length; from += IDS_TO_A_READ) {
      const some = new Map(places.slice(from, from + IDS_TO_A_READ).map((i) => [given.get(i), i]));
      const page = await readAfter(async (client, set) => {
        const res = await client.get(`/${set}?$select=${table.id},${column}&$filter=${[...some.keys()].map((id) => `${table.id} eq ${odataGuid(id)}`).join(' or ')}`);
        return ok(res) && Array.isArray(res.body.value) && !goesOn(res.body) ? { rows: res.body.value } : { unread: { status: res && res.status } };
      });
      for (const row of page.rows) {
        const id = lower(idText(row && row[table.id]));
        if (some.has(id)) under.push([some.get(id), id, String(row[column] ?? '')]);
      }
    }
    return under;
  };
  return {
    /**
     * Puts an id on each row of the seed group that states none. It is of the key's value alone (keyValue): the row is looked up by that value,
     * so another build that adds it, whatever else its spec says, is to be refused.
     */
    giveIds(rows) {
      group = rows;
      group.records.forEach(({ body }, i) => {
        if (Object.keys(body).some((column) => lower(column) === lower(table.id))) return;
        body[table.id] = hashedId(KEYED, own, group.matchOn, ...keyValue(String(body[lower(group.matchOn)])));
        given.set(i, body[table.id]);
      });
    },
    /**
     * What the step's `seed(records, options, wave)` answers, `{ createdIds }` with each row's id, when its insert was refused (`refused`, insert-outcome.js insertAnswer) as one of rows that are there. Such an insert was
     * undone whole. A row is there when its key finds it now, by the lookup the step makes, or when the row under its id has another key: somebody renamed the row a build added. That one is left as it is and counts as added,
     * and the others that are not there are sent again without it, in one insert. `before`: what the lookup ahead of the insert found; `undone(came)` is told how many rows came since.
     * Null when the refusal is another one, and the step ends on it. The build stops at a row that neither shows, unless a renamed one explains the refusal, and at a renamed one that is another row of the spec now.
     */
    async thereAfter(refused, [records, options, wave], before, seed, undone) {
      if (!answeredRefusal(refused) || !refusedAsDuplicate(refused)) return null;
      const keyFold = keyFoldOf(group, e.schemaName);
      const read = await readAfter(async (client, set) => lookUpRows(client, { set, id: table.id }, keyFold));
      const ids = read.ids.map((id) => idText(id));
      const byKey = new Set(ids.filter(Boolean).map(lower));
      const sent = wave.filter((i) => !before.has(keyFold.keys[i]));
      const underIds = await keysUnder(sent.filter((i) => !ids[i] && given.has(i)), keyFold.column);
      const renamed = [];
      let another = null; // a renamed row that is another row of the spec
      for (const [i, id, now] of underIds) {
        const named = keyFold.byFold.get(dashboardNameKey(now));
        if (now.toLowerCase() === keyFold.keys[i]) ids[i] = id; // it came after the lookup
        else if (byKey.has(id) || (named && named.row !== i)) another = another || [i, now, named ? named.value : now];
        else if (!named) { ids[i] = id; renamed.push([i, now]); } // else a key that keyValue takes for its own, and the lookup did not find: which row it is is not known
      }
      const rest = sent.filter((i) => !ids[i]);
      const came = sent.length - rest.length - renamed.length;
      if (rest.length === sent.length && !another && toldBySql(refused)) return null; // no row explains it, so another rule refused them
      const { column, valueOfRow } = keyFold;
      const more = (list) => (list.length > 10 ? ` and ${list.length - 10} more` : '');
      if (another || (rest.length && !renamed.length)) {
        throw refusal(`Dataverse refused the ${sent.length} sample row(s) this build sent for ${e.schemaName} as duplicates of rows that are there, and added none of them. ${came ? `${came} of them ${came === 1 ? 'is' : 'are'} there now. ` : ''}`
          + (another ? `The row a build added for '${valueOfRow[another[0]]}' now has the ${column} '${another[1]}', which is another sample row's. The same command again stops here too: give that row its ${column} back, or give the sample row '${another[2]}' another ${column} in the App Spec. Or run the command without --sample-data.`
            : `Not found: ${rest.slice(0, 10).map((i) => `'${valueOfRow[i]}'`).join(', ')}${more(rest)}. Run the same command again: it adds the rows that are not there. If it stops here again, this account may not be shown a row that is there: run it with an account that reads every row of ${e.schemaName}, or without --sample-data.`), { code: 'SAMPLE_DATA_ROWS_NOT_THERE' });
      }
      if (came === sent.length) sayThere(came);
      if (renamed.length) say(`WARNING: sample row(s) for ${e.schemaName} are there already with another ${column}: ${renamed.slice(0, 10).map(([i, now]) => `'${valueOfRow[i]}' is now '${now}'`).join(', ')}${more(renamed)}. They count as added and were left as they are; sample rows that refer to them are linked to them.\n`);
      undone(came);
      const added = rest.length ? (await seed({ ...records, records: rest.map((i) => group.records[i]) }, options, rest)).createdIds[own.table] : [];
      rest.forEach((i, k) => { ids[i] = added[k]; });
      return { createdIds: { [own.table]: wave.map((i) => ids[i]) } };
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
    + `so if they still arrive each row would be there twice. ${written(stage, e.schemaName)} If that build is still running, let it finish, then run the same command again. ${leaveOrEmpty(parent, was(lower(parent.schemaName)).problem)}`,
  { phase: 'sample-data', code: 'SAMPLE_DATA_PARENT_NOT_ADDED', recoverable: false, retry: RETRY.NEVER });
}

module.exports = { keyedRows, keepOnce };
