'use strict';
// Sample rows with a key, a unique name or an alternate key: the ids they are sent with, and what becomes of them when their insert is refused because rows are there. A build finds such rows by their key right
// before it adds them, which does not show a row that an earlier build's insert is still to commit, or another build's of the same moment. Their ids are worked out from the key, so Dataverse refuses the second
// insert whole, and this run then reads what is there and sends only what is not. And the stop where no id can do that (keepOnce).
const { sampleRecordsFor, sampleRowKeyResolved, dashboardNameKey } = require('../../contract/app-spec.js');
const { odataLit } = require('../../contract/odata.js');
const { odataGuid } = require('../../contract/odata-guid.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { idText, insertAnswer } = require('../../transport/insert-outcome.js');
const { BuildHalt } = require('../../transport/halt.js');
const { RETRY } = require('../../transport/retry-policy.js');
const { mapLimit } = require('../../support/map-limit.js');
const { refusal } = require('../../support/refusal.js');
const { keyFoldOf, SAMPLE_DATA_MATCH_AMBIGUOUS } = require('./sample-key-answers.js');
const { hashedId } = require('./sample-row-ids.js');
const { groupsWithoutKey, idsToAsk, settleUnnamed } = require('./named-since.js');
const { runEnded, goesOn, ok, whyUnread, readAgain, unreadHalt, answeredRefusal, refusedAsDuplicate, isHiddenRow, leaveOrEmpty, tableOf, ownFacts, keyOf, parentsOf, presentIds, written, unread, lookUpRows } = require('./sample-row-reads.js');

const lower = (name) => String(name).toLowerCase();
const KEYED = 'model-apps/sample-rows/keyed/v1'; // the first line of the text an id is the hash of (sample-row-ids.js). It never changes: two versions exclude each other only while both write it alike

// What an id takes of a key's value: its fold, which is how Dataverse was measured to compare (app-spec.js dashboardNameKey), and a Hangul syllable as it is written, which the fold takes apart and the service does not. Where
// the fold takes more away than letter case - an accent, a trailing space, a full-width form - the value's own text goes in too: a language that tells accents apart keeps `Cafe` and `Caf\u00e9` as two rows, and under one id the
// second was refused, or taken for the first where somebody had renamed that one. Two builds of one spec write a key alike, which is all the id is for; another spelling is found by the lookup.
// The fold takes nothing away when it is the value in lower case, its letters decomposed (NFD, so that Cyrillic \u0439, which the fold keeps, counts as kept). Nearly every key is so.
// Two rows can still share an id where the language tells them apart, and then the second gets its next one - unless the account is not shown the one that is there: `I` and `i` in Turkish and Azeri, two letters there and one in lower
// case here; and `Cafe` with a `Caf\u00e9` that 2.32.0 added, whose ids, of rows below rows without a key, were of the fold alone. Such a row that somebody renamed since, or whose insert arrives late, is not known here either.
const HANGUL = /[\uac00-\ud7a3\u1100-\u11ff\ua960-\ua97c\ud7b0-\ud7fb]/g; // syllables, and the letters they decompose into
function keyValue(value) {
  const [fold, text] = [dashboardNameKey(value), value.toLowerCase()];
  return [fold, (value.match(HANGUL) || []).join(''), ...(fold === text.normalize('NFD') ? [] : [text])];
}
/**
 * The id of the row of a table (`own`: { organizationId, metadataId, table }) whose `column` has `value`. It is of the key alone: the row is looked up by it, so another build that adds the row, whatever else its
 * spec says, is to be refused. `n` above 1: its next ids, taken only when the row under the one before is known to be another record - one renamed since to the name of another row of the spec, say.
 */
const keyedIdOf = (own, column, value, n = 1) => hashedId(n === 1 ? KEYED : `${KEYED}/${n}`, own, column, ...keyValue(String(value)));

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
    throw unreadHalt(`could not read what kind of table ${e.schemaName} is (${why}), which says how its sample rows are to be added. ${written(stage, e.schemaName)} ${readAgain(table.unread)}, or run it without --sample-data.`, table.unread, why);
  }
  facts.set(logical, table && ownFacts(table));
  return facts.get(logical);
}

// Whether an insert was refused because a row is there: under an id it was sent with (sample-row-reads.js refusedAsDuplicate), or with a key another row has. The whole insert is then undone, and no answer names the
// row, so what is there is always read. The answers for a key, live-verified for an alternate key:
//   400 { "error": { "code": "0x80073002", "message": "Sql error: The operation attempted to insert a duplicate value for an attribute with a unique constraint. ... Sql Number: 2601" } }     CreateMultiple
//   412 with code 0x80060892                                                                                                                                                        the create of one row
// See https://learn.microsoft.com/sql/relational-databases/errors-events/mssqlserver-2601-database-engine-error
function refusedAsThere(res) {
  const refused = insertAnswer(res);
  const code = lower(refused.code);
  return answeredRefusal(refused) && (refusedAsDuplicate(refused) || (refused.status === 412 && code === '0x80060892') || (refused.status === 400 && code === '0x80073002' && refused.sqlNumber === '2601'));
}

const INSERT = /^(.*)\/([^/]+)\/Microsoft\.Dynamics\.CRM\.CreateMultiple$/;
const IDS_TO_A_READ = 100; // some 8 KB of address: Dataverse takes a request line of 32 KB
// What the SDK's lookup may come to with a few ids added to it: its address, half of what Dataverse takes, and its conditions, of which Dataverse takes 500 in one query:
//   400 { "error": { "code": "0x8004430C", "message": "Number of conditions in query exceeded maximum limit." } }
// The SDK asks for all rows of a table in one query, so 500 short names fill it alone. A longer one goes out as it is, and the ids are read before an insert: one GET more.
const LOOKUP_LIMIT = 16000;
const LOOKUP_CONDITIONS = 500;
// What the SDK is answered for an insert that was not sent, since a read before it failed: a refusal, after which nothing is unknown. The step stops on the read.
const NOT_SENT = Object.freeze({ status: 400, headers: {}, body: { error: { code: '0x80040216', message: 'not sent' } } });
const ROUNDS = 6; // looks at what is there after one refused insert: each one more needs another build to have added rows in between. One after which a row only took its next id is not counted: a name given away again and again needs one each
const ALONE_AT_ONCE = 8;
// How many conditions a query's filter has: `contoso_name eq 'A' or contoso_name eq 'x eq y'` has two. What stands between quotes is a value, in which a quote is written twice. One that cannot be read has too many.
function conditionsOf(url) {
  try { return (decodeURIComponent(url.slice(url.indexOf('$filter=')).replace(/\+/g, ' ')).replace(/'(?:[^']|'')*'/g, '').match(/ eq /g) || []).length; } catch { return Infinity; }
}
// Answers a read of the SDK's that is sent with more in it, as `longer`. `again(res)` says whether that answer will not do: then, and when there is none, the SDK's own is sent once, as it would have been.
async function asItIs(args, transport, longer, again) {
  let res;
  try { res = await transport.get(longer, ...args.slice(1)); } catch (thrown) {
    if (runEnded(thrown)) throw thrown;
    return transport.get(...args);
  }
  return again(res) ? transport.get(...args) : res;
}
const some = (names) => `${names.slice(0, 10).map((name) => `'${name}'`).join(', ')}${names.length > 10 ? ` and ${names.length - 10} more` : ''}`;

/** Whether the rows of a table are sent under ids of their keys. Elastic tables answer a second row under an id with no error (https://learn.microsoft.com/power-apps/developer/data-platform/elastic-tables), and an activity table is `Standard` too. */
const takesKeyedIds = ({ tableType, activity }) => tableType === 'Standard' && !activity;
/**
 * The rows of table `e` with a key, for the view one step seeds through (sample-key-answers.js keyedInserts): `of(group)` its seed group, then `get` and `post` in the transport's place. An insert goes out with the
 * rows' ids where the table takes them: a Standard one that is no activity table, which only IsActivity tells. What cannot be read of that leaves the rows as they are, sent as every earlier version sent them.
 * `known`: what is known of the table already (madeTableFacts, factsOf); else the SDK's own read of it is asked for two columns more. The SDK sends none when it knows the table, and then one is sent here, before an insert only.
 * `who` is a reader of WhoAmI's answer (identityReader), asked before an insert only; `say` takes a warning; `there({ none, came })` is told of rows that count as added: `none` when no row had to be, and how many `came`
 * since the lookup. `failed`: the stop of an insert that was refused and whose rows could not be settled. The SDK is handed the refusal, so it takes nothing for an unknown outcome, and the step stops on this.
 * `before`, null for a table this run made: { spec, bindsOf, unnamed, org }, what the rows were before the spec named them (named-since.js), and the organization's id where the run knows it without asking, or null.
 */
function keyedRows({ e, table: name, known, who, say, there, before = null }) {
  const logical = lower(e.schemaName);
  const read = `/EntityDefinitions(LogicalName='${odataLit(logical)}')?$select=EntitySetName,PrimaryIdAttribute`;
  let heard = null;
  let facts = null;
  let group = null;
  let probe = null; // the SDK's lookup, seen once: { held }, those of the ids added to it under which a row is there, null where no whole answer said
  const tableIn = (answer) => ({ id: answer.PrimaryIdAttribute, metadataId: answer.MetadataId, tableType: answer.TableType, activity: answer.IsActivity !== false });
  const fits = (table) => takesKeyedIds(table) && Boolean(table.id) && idText(table.metadataId) !== null;
  const groupsOf = (own) => groupsWithoutKey({ spec: before.spec, e, facts: own, idColumn: own.id, bindsOf: before.bindsOf, unnamed: before.unnamed });
  const factsNow = async (client) => {
    let table = known;
    if (!table) {
      const answer = heard || await tableOf(client, logical, 'TableType,IsActivity').then((own) => (own && own.definition) || {}, (thrown) => { if (runEnded(thrown)) throw thrown; return {}; });
      table = tableIn(answer);
    }
    if (!fits(table)) return null;
    const { OrganizationId: organizationId } = await who();
    return idText(organizationId) ? { organizationId, metadataId: table.metadataId, table: logical, id: table.id } : null;
  };
  const unreadable = (failure, otherwise) => {
    const why = whyUnread(failure, otherwise);
    return unreadHalt(`Dataverse refused the sample rows of ${e.schemaName} because rows are there, and which ones could not be read (${why}). None of them was added. ${readAgain(failure)}.`, failure, why);
  };
  const failureOf = (thrown) => (thrown && thrown.unread) || { thrown, status: thrown && thrown.statusCode };
  const NO_LIST = 'the answer was not a list of its rows';
  // The key each row that is there under one of `ids` has now, by id. An answer that is not the whole one is thrown as { unread }, for failureOf.
  //   GET /contoso_logs?$select=contoso_logid,contoso_name&$filter=contoso_logid eq <id> or contoso_logid eq <id>
  async function keysUnder(client, own, set, ids) {
    const held = new Map();
    for (let from = 0; from < ids.length; from += IDS_TO_A_READ) {
      const page = await client.get(`/${set}?$select=${own.id},${lower(group.matchOn)}&$filter=${encodeURIComponent(ids.slice(from, from + IDS_TO_A_READ).map((id) => `${own.id} eq ${odataGuid(id)}`).join(' or '))}`);
      if (!ok(page) || !Array.isArray(page.body.value) || goesOn(page.body)) throw { unread: { status: page && page.status } };
      for (const row of page.body.value) held.set(lower(idText(row && row[own.id])), row && row[lower(group.matchOn)]);
    }
    return held;
  }
  // What the table has now of `rest`, the rows still to be sent: gives each row that is there its id (`there`), and one whose id another record has its next id. Answers whether a row was settled or got another id (`moved`),
  // and whether one got another id (`climbed`), which is then still to be looked for. The ids are read FIRST: the lookup by key is the newer of the two, so a row under an id whose key the fold takes as this one's, and which
  // the lookup did not return, is one the environment tells from it.
  async function look(client, own, set, rest) {
    const { valueOfRow } = keyFoldOf(group, name);
    let held;
    let found;
    try {
      held = await keysUnder(client, own, set, rest.filter((row) => row.n).map((row) => row.id()));
      found = await lookUpRows(client, { set, id: own.id }, keyFoldOf(group, name));
    } catch (thrown) {
      throw runEnded(thrown) || thrown instanceof BuildHalt || (thrown && thrown.code === SAMPLE_DATA_MATCH_AMBIGUOUS) ? thrown : unreadable(failureOf(thrown), NO_LIST);
    }
    if (found.unread) throw unreadable(found.unread, NO_LIST);
    const byKey = new Set(found.ids.filter(Boolean).map((id) => lower(idText(id))));
    let climbed = false;
    for (const row of rest) {
      const own = idText(found.ids[row.i]);
      const id = row.n ? row.id() : null;
      if (own) { row.there = own; row.by = 'key'; continue; }
      if (!held.has(id)) continue;
      const now = held.get(id);
      const text = now === null || now === undefined ? null : String(now);
      if (text !== null && text === valueOfRow[row.i]) { row.there = id; row.by = 'key'; } // it has this very key, whatever the lookup answered
      else if (byKey.has(id)) { row.n += 1; climbed = true; if (text !== null) row.now = text; } // the lookup found it for another row of the spec
      else if (text !== null && dashboardNameKey(text) === dashboardNameKey(valueOfRow[row.i])) { row.n += 1; climbed = true; } // the lookup, which is the newer read, did not find it for this key: the language tells the two apart (an accent, `I` and `i`)
      else { row.there = id; row.by = 'renamed'; row.now = text; }
    }
    return { climbed, moved: climbed || rest.some((row) => row.there) };
  }
  // The same of rows those two reads did not show, each asked for by itself: one that this account may not read is told from one that is not there (live-verified for an account that reads some rows of the table):
  //   403 { "error": { "code": "0x80048306", "message": "... does not have ReadAccess right(s) for record with id ..." } }   and   404 0x80040217
  // Any other 403 is the table's, whatever the id, and says nothing. Answers whether one was settled (`moved`) or can be read after all (`seen`).
  async function alone(client, own, set, rest) {
    let seen = false;
    await mapLimit(rest.filter((row) => row.n), ALONE_AT_ONCE, async (row) => {
      let answer;
      try {
        answer = await client.get(`/${set}(${odataGuid(row.id())})?$select=${own.id}`);
      } catch (thrown) {
        throw runEnded(thrown) ? thrown : unreadable({ thrown, status: thrown && thrown.statusCode });
      }
      if (ok(answer) && lower(idText(answer.body[own.id])) === row.id()) seen = true;
      else if (isHiddenRow(answer)) { row.there = row.id(); row.by = 'hidden'; } else if (!answer || ![403, 404].includes(answer.status)) throw unreadable({ status: answer && answer.status }, 'the answer was not a row');
    });
    return { seen, moved: rest.some((row) => row.there) };
  }
  // What the SDK is answered once every row of the insert is there: `answer` the one that made those of `rest`, null when none had to be.
  function settled(sent, answer, rest, valueOfRow, beside = null) {
    const ids = answer ? answer.body && answer.body.Ids : [];
    if (!Array.isArray(ids) || ids.length !== rest.length) return { ...answer, body: {} }; // it does not say which rows it made: the step stops on it
    rest.forEach((row, k) => { row.there = ids[k]; });
    const column = lower(group.matchOn);
    const [key, renamed, hidden, unnamed] = ['key', 'renamed', 'hidden', 'unnamed'].map((how) => sent.filter((row) => row.by === how));
    there({ none: !answer, came: key.length });
    const names = (rows) => some(rows.map((row) => valueOfRow[row.i]));
    if (key.length) say(`WARNING: ${key.length} of the ${sent.length} sample row(s) for ${e.schemaName} were added just before this build got to them, by another build or by an insert whose answer was lost. They count as added, and this build did not add them again.\n`);
    if (renamed.length) say(`WARNING: sample row(s) for ${e.schemaName} are there already with another ${column}: ${renamed.slice(0, 10).map((row) => `'${valueOfRow[row.i]}' is now '${row.now === null ? '' : row.now}'`).join(', ')}${renamed.length > 10 ? ` and ${renamed.length - 10} more` : ''}. They count as added and were left as they are; sample rows that refer to them are linked to them.\n`);
    const taken = rest.filter((row) => row.now !== undefined);
    if (taken.length) say(`WARNING: row(s) that a build added to ${e.schemaName} have another sample row's ${column} now: ${taken.slice(0, 10).map((row) => `the one added as '${valueOfRow[row.i]}' is now '${row.now}'`).join(', ')}${taken.length > 10 ? ` and ${taken.length - 10} more` : ''}. Each counts as the sample row it is named like, and ${some(taken.map((row) => valueOfRow[row.i]))} was added again. `
      + `If you miss the other sample row, give that row in the table a ${column} no sample row has, and run the same command again.\n`);
    if (hidden.length) say(`WARNING: sample row(s) ${names(hidden)} for ${e.schemaName} are there already, but this account may not read them. They count as added and were left as they are.\n`);
    if (unnamed.length) say(`WARNING: sample row(s) ${names(unnamed)} for ${e.schemaName} are there already, without a ${column}: a build added them before the App Spec gave them one. They count as added and were left as they are. Give the rows in the table their ${column}, and later builds find them by it.\n`);
    if (beside && rest.length) say(beside(rest.length, column));
    return { status: 200, headers: {}, body: { Ids: sent.map((row) => row.there) } };
  }
  const rows = {
    failed: null,
    of(given) { group = given; },
    get(args, transport) {
      let asks = false;
      try { asks = !known && !heard && decodeURIComponent(args[0]).endsWith(read); } catch { /* no address of the SDK's */ }
      if (!asks) return lookup(args, transport) || transport.get(...args);
      return asItIs(args, transport, `${args[0]},TableType,IsActivity`, (res) => {
        if (ok(res)) heard = res.body;
        return Boolean(res) && res.status === 400; // it takes the question as wrong; any other answer is one to the SDK's own
      });
    },
    post(args, transport) {
      return group && group.matchOn && INSERT.test(args[0]) && args[1] && Array.isArray(args[1].Targets) ? insert(args, transport) : transport.post(...args);
    },
  };
  // The SDK's lookup of the rows by their key, with a few ids more where the run knows what they are: rows a build added before the spec named them. Null for any other read, which goes out as it is.
  //   GET https://contoso.crm.dynamics.com/api/data/v9.0/contoso_logs?$select=contoso_name%2Ccontoso_logid&$filter=contoso_name%20eq%20'A'%20or%20contoso_name%20eq%20'B'
  // A row without a key is none of the rows the SDK asks for, and it passes it over. One that only its id brought in, and whose key is one of these but for an accent or letter case, could be taken for the row asked for where
  // the language tells them apart; whether it does is the service's to say, so the lookup is then sent once more as the SDK made it. So is one that is answered in pages.
  // Whatever it is refused with, the SDK's own is sent too, so the ids can never make it end worse.
  function lookup(args, transport) {
    const table = known || (heard && tableIn(heard));
    if (typeof args[0] !== 'string' || !before || !before.org || !group || !group.matchOn || probe || !table || !fits(table) || !new RegExp(`[?&]\\$filter=${lower(group.matchOn)}(?:%20|\\+| )eq(?:%20|\\+| )[^&]*$`).test(args[0])) return null;
    const asked = idsToAsk(groupsOf({ organizationId: before.org, metadataId: table.metadataId, table: logical, id: table.id }));
    const longer = `${args[0]}${asked.map((id) => encodeURIComponent(` or ${table.id} eq ${odataGuid(id)}`)).join('')}`;
    if (!asked.length || longer.length > LOOKUP_LIMIT || conditionsOf(args[0]) + asked.length > LOOKUP_CONDITIONS) return null;
    probe = { held: null };
    return asItIs(args, transport, longer, (res) => {
      if (!ok(res) || !Array.isArray(res.body.value) || goesOn(res.body)) return true;
      const idOf = (row) => lower(idText(row && row[table.id]));
      const brought = res.body.value.filter((row) => asked.includes(idOf(row)));
      probe.held = brought.map(idOf);
      const { byFold } = keyFoldOf(group, name);
      const column = lower(group.matchOn);
      return brought.some(({ [column]: key }) => { const like = key === null || key === undefined ? undefined : byFold.get(dashboardNameKey(String(key))); return like !== undefined && like.value !== String(key); });
    });
  }
  async function insert(args, transport) {
    rows.failed = null;
    // The view is handed whole addresses, `https://contoso.crm.dynamics.com/api/data/v9.0/contoso_logs/Microsoft.Dynamics.CRM.CreateMultiple`, and sends its own reads to the same root.
    const [, root, set] = INSERT.exec(args[0]);
    const client = { get: (path) => transport.get(`${root}${path}`), getAbsolute: (url) => transport.getAbsolute(url) };
    facts = facts || factsNow(client);
    const own = await facts;
    if (!own) return transport.post(...args);
    const { column, keys, valueOfRow } = keyFoldOf(group, name);
    const at = new Map(keys.map((key, i) => [key, i]));
    // One entry a row of the insert, in its order: `i` its place in the group, `n` which of its ids it is sent with, 0 for a row that states its own. Such an id is the spec's word: it is not looked for, nor taken for a renamed row's.
    const sent = args[1].Targets.map((target) => {
      const row = { i: at.get(String(target[column]).toLowerCase()) };
      row.n = row.i === undefined || Object.keys(target).some((c) => lower(c) === lower(own.id)) ? 0 : 1;
      row.id = () => keyedIdOf(own, column, target[column], row.n);
      row.body = () => (row.n ? { ...target, [own.id]: row.id() } : target);
      return row;
    });
    let rest = sent;
    let beside = null; // what the rows added are said to stand beside
    let few = probe && probe.held; // those of a few ids under which a row is there
    if (before && !(few && !few.length)) {
      const groups = groupsOf(own);
      try {
        let ids = [...new Set(groups.flatMap((g) => g.ids).filter(Boolean))];
        // More than one request takes are asked for only when a few of them show that there is such a row.
        if (ids.length > IDS_TO_A_READ && !few) few = [...(await keysUnder(client, own, set, idsToAsk(groups))).keys()];
        if (few && !few.length) ids = [];
        const was = settleUnnamed(groups, await keysUnder(client, own, set, ids), sent, { byFold: keyFoldOf(group, name).byFold, foldOf: dashboardNameKey });
        if (was === 'known') before.unnamed.add(logical);
        if (was === 'first') {
          beside = (added, by) => `WARNING: ${e.schemaName} has a row that a build added as a sample row without a ${by}, and nothing shows which one it is. ${added} sample row(s) were added beside it. If it is one of these, remove one of the two.\n`;
        }
      } catch (thrown) {
        // No version before this one looks for such rows, and each adds the named ones: so does this one where it cannot look, and says so. Only where a row was shown to be there under an id of this group alone would that add it a second time for certain.
        const shown = Boolean(few) && groups.some(({ ids, ofGroup }) => ofGroup.some((i) => few.includes(ids[i])));
        const why = whyUnread(failureOf(thrown), NO_LIST);
        if (runEnded(thrown) || shown) {
          rows.failed = runEnded(thrown) ? thrown : unreadHalt(`could not read which sample rows of ${e.schemaName} are there without a ${column}, and some are (${why}). None of them was added. ${readAgain(failureOf(thrown))}.`, failureOf(thrown), why);
          return NOT_SENT;
        }
        beside = (added, by) => `WARNING: could not read whether a build had added sample rows to ${e.schemaName} before they had a ${by} (${why}). ${added} sample row(s) were added now. Look in the table: if a row is there twice, once without a ${by}, remove one of the two.\n`;
      }
      rest = sent.filter((row) => !row.there);
      if (!rest.length) return settled(sent, null, rest, valueOfRow);
    }
    const send = (some) => transport.post(args[0], { ...args[1], Targets: some.map((row) => row.body()) }, ...args.slice(2));
    let res = await send(rest);
    if (!refusedAsThere(res)) return ok(res) && (beside || rest.length < sent.length) ? settled(sent, res, rest, valueOfRow, beside) : res;
    // Nothing was written, so the rows that are not there are sent again, always in ONE insert: a bad row still undoes all of them.
    let moved = false;
    for (let round = 0; round < ROUNDS;) {
      try {
        const saw = await look(client, own, set, rest);
        rest = rest.filter((row) => !row.there);
        moved = moved || saw.moved;
        if (saw.climbed) continue;
        round += 1;
        if (rest.length && !moved) {
          const { seen, moved: hidden } = await alone(client, own, set, rest);
          rest = rest.filter((row) => !row.there);
          moved = hidden || seen;
          if (seen) continue;
          if (!moved) return { ...res, rows: rest.map((row) => row.i) }; // nothing of these rows is there, so another rule refused them: the step ends on that, and says which they were
        }
      } catch (thrown) {
        rows.failed = thrown;
        return res;
      }
      if (!rest.length) return settled(sent, null, rest, valueOfRow);
      res = await send(rest);
      if (ok(res)) return settled(sent, res, rest, valueOfRow, beside);
      if (!refusedAsThere(res)) return res;
      moved = false;
    }
    rows.failed = refusal(`Dataverse refused the sample rows of ${e.schemaName} ${ROUNDS} times or more because rows are there, and others each time: another build is adding them too. Not added: ${some(rest.map((row) => valueOfRow[row.i]))}. Let the other build finish, then run the same command again.`, { code: 'SAMPLE_DATA_ROWS_NOT_THERE' });
    return res;
  }
  return rows;
}

/**
 * The rows of one step (keyedRows), for provisionSampleData. `made`: what is known of the table when this run made it, else null; `deciding` the run's sampleRowsDecider, when some rows have no key; `nothing()` is told that the
 * insert counted added no row; `since`: { spec, bindsOf, unnamed, org } (keyedRows `before`). Answers a promise below rows without a key, where the kind of the table has to be known first.
 */
function keyedStep(provision, { e, table, made, deciding, who, say, nothing, since }) {
  const below = Boolean(deciding) && deciding.keyedBelow(e);
  const call = { e, table, known: made, who, say, before: made ? null : since, there: ({ none, came }) => { if (none) nothing(); if (below && came) deciding.again.add(lower(e.schemaName)); } };
  return below && !made ? factsOf(provision, e, deciding.facts).then((known) => keyedRows({ ...call, known })) : keyedRows(call);
}
/** The organization's id where the run was handed who it is (the build command's sign-in check), asking nothing; else null. */
const organizationKnown = async (whoAmI) => { try { const who = await whoAmI(); return idText(who && who.OrganizationId); } catch { return null; } };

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
    + `so if they still arrive each row would be there twice. ${written(stage, e.schemaName)} If that build is still running, let it finish, then run the same command again. ${leaveOrEmpty(spec, parent, was(lower(parent.schemaName)).problem)}`,
  { phase: 'sample-data', code: 'SAMPLE_DATA_PARENT_NOT_ADDED', recoverable: false, retry: RETRY.NEVER });
}

module.exports = { keyedStep, organizationKnown, keyedRows, keyedIdOf, takesKeyedIds, factsOf, keepOnce };
