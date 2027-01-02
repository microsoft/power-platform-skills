'use strict';
// What adding a spec's sample rows would do in the environment now, read and never changed: the hosted sample-data plan
// (operations/data-plan-live.js). It is the plan of the sample-data step ALONE, as data.add runs it, not of a build: nothing makes a table, secures
// a column or creates a status reason before the rows.
//
// It decides nothing of its own that the sample-data step (features/tables/entity-provision.js provisionSampleData) decides. The step's
// own functions are called: the key each table's rows are found by, with the types of undeclared key columns (sampleKeyTypes,
// withSampleKeyTypes); the rows as they are sent, their parents and their statuses (buildSeedGroup, selfReferenceWaves); the lookup of the
// rows that are there (lookUpRows, under the key's fold); and the check of the secured columns (securedBeforeSeed). What is added here is
// what a person approves by and the step does not look at: whose table it is, and whether the option values it would send mean on the live
// table what the spec says they mean.
//
// NOT DECIDED is an answer of its own. The step stops at the first read it cannot use; a plan goes on to the next table and says so for this
// one: a read that failed, was refused or answered only a part never makes a row 'missing' or 'present'. Every read goes through one
// reader (readerOf), which knows a whole answer from a part, so no function above has to be trusted to notice.

const { choiceValueMap, sampleRecordsFor, dashboardNameKey } = require('../contract/app-spec.js');
const { statusReasonTargets } = require('../contract/sample-row-key.js');
const { miscasedBinds } = require('../contract/sample-row-values.js');
const { odataFilterLiteral } = require('../contract/odata.js');
const { odataGuid } = require('../contract/odata-guid.js');
const { MAX_SAMPLE_ROWS_PER_TABLE } = require('../contract/request-policy.js');
const { mapLimit } = require('../support/map-limit.js');
const { nextPageOf, rowsAt } = require('../transport/data-plan-reads.js');
const { idText } = require('../transport/insert-outcome.js');
const { buildSeedGroup } = require('../features/tables/entity-provision.js');
const { keyFoldOf, selfReferenceWaves, SAMPLE_DATA_MATCH_AMBIGUOUS } = require('../features/tables/sample-key-answers.js');
const { takesKeyedIds } = require('../features/tables/keyed-sample-rows.js');
const { goesOn, idStatedTwice, lookUpRows, runEnded, sampleKeyTables, sampleKeyTypes, tableOf, withSampleKeyTypes } = require('../features/tables/unkeyed-sample-rows.js');
const { judgeLabel, readChoiceAttributes } = require('../features/tables/filter-labels.js');
const { securedBeforeSeed } = require('../features/tables/field-security.js');
const { seededSecuredTables } = require('./writer/field-security-steps.js');

// The words of the answer (operations/data-plan-live.js lists them, and refuses another). Why a part of a table is not decided:
//   forbidden  the account may not read it (401, 403)        failed     another failure of the read
//   partial    the answer was not the whole one              limit      it would take more reads or rows than a plan makes
//   ambiguous  two rows there could be the one sample row    no-key     nothing says how a row there is found
//   value      an option value the live table does not have, or has under another option's label; or a bind in another case than the spec writes
//              its lookup, whose name the plan does not read
//   refused    the step refuses this table's rows (below), so none of them was looked up
//   no-bulk    nothing shows that the table takes rows in bulk, the one way the step adds them: every custom table does that is no activity, and not every table
//              that came with the platform. Of one of those the list of messages is asked (bulkTaken). An appointment's and a knowledge article's rows are answered 400 0x80040800, "The 'CreateMultiple' method does not support entities of
//              type 'appointment'" (live). See https://learn.microsoft.com/power-apps/developer/data-platform/bulk-operations#availability-with-standard-tables
// What the step would stop at, known for certain:
//   table-missing       no such table                       column-not-secured  a column the spec secures is not secured
//   rows-refused        rows it refuses: two that are one under a text key, two that need one id, parents in a circle, a parent in a table it seeds later
//   status-reason       a row with a status reason the live table does not have: a build of the spec makes it, never the step, which stops at the
//                       table even when every row is there. One the table has is planned at its live value and state (liveReasons); the step reads
//                       none itself, so who runs it for an approval hands it those (dataModel.statusReasonValues), which the rows to send hold
//   bulk-not-supported  rows to add to a table of the platform that has no CreateMultiple: the step has no other way to add them
//   status-inactive     a row to add would start in another state than 0, the active one, and on a table of a build no row can be made so (live-verified):
//                       Dataverse answers a status of another state 400 0x80048408, "2 is not a valid status code for state code ...Active", with the state sent
//                       as well or without it; and a state alone it passes over, and adds the row as active (stateOfRow). Of a table of the platform it is not
//                       decided ('value'): an appointment added alone is taken in another state (live), and what a bulk insert does there was not tried

// The reads a plan makes, so that a spec of many tables, or a key thousands of rows share, ends: a table takes about a dozen, and each page
// after the first of a lookup is one more. A table over either bound is not decided.
const MAX_READS = Object.freeze({ table: 20, plan: 1000 });
const TABLES_AT_ONCE = 4;

const lower = (name) => String(name).toLowerCase();
// The step's own check of an id (insert-outcome.js), which stops at the empty GUID, all zeros: it names no row. Here the id has no braces either, as an approval holds it.
const isGuid = (value) => typeof value === 'string' && idText(value) === value;
// How many rows an answer says its whole list has, or -1 when it does not say:
//   { "@odata.count": 1, "@Microsoft.Dynamics.CRM.totalrecordcount": 1, "value": [] }        Dataverse writes -1 for a count it did not take
// See https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query/count-rows
const rowsSaid = (body) => Math.max(-1, ...['@odata.count', '@Microsoft.Dynamics.CRM.totalrecordcount'].map((name) => Number(body[name])).filter((n) => n > -1));

// Whether a list of a table's columns says what each entry is. The readers of it (filter-labels.js, field-security.js) pass over an entry they cannot
// read, which a build can afford: it asks for the columns it names. Here a column that is not in the list is taken for none, so an entry that names
// no column may be the very one a row sends a value for. The same goes for a column listed twice, and for an option without its number:
//   { "value": [ { "LogicalName": "contoso_tier", "OptionSet": { "Options": [ { "Value": 100000000, "Label": { "LocalizedLabels": [...] } } ] } } ] }
// Nor may two options of a column have one number: which of them a row would get, and in which state, is then nobody's to say. The same goes for a list inside
// an entry that goes on, or holds fewer than it says, as an expanded one does: { "OptionSet": { "Options": [ ... ], "Options@odata.nextLink": "https://..." } }
// Nor two labels of one language: the reader keeps one of them (lookup-labels.js labelsByLcid), and the other may be the very one a row names.
// An option without a label is a whole entry: whether its label matters depends on the rows (optionsUsed, liveReasons), so `kinds` keeps which options those are.
// `kinds`: the columns an option cast listed before, each as { cast, unlabelled }: that cast's address, since a column is of one kind, and the numbers of its
// options whose labels were not all answered as text in a language.
const COLUMN_LIST = /\/Attributes(?:\/([^?]*))?\?/;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const saysOption = (option) => isObject(option) && Number.isInteger(option.Value);
const inPart = (object) => isObject(object) && Object.entries(object).some(([name, value]) => (/@odata\.nextLink$/.test(name) && value !== null)
  || (/@Microsoft\.Dynamics\.CRM\.morerecords$/.test(name) && value === true)
  || (/@odata\.count$/.test(name) && Array.isArray(object[name.slice(0, -'@odata.count'.length)]) && Number(value) > object[name.slice(0, -'@odata.count'.length)].length));
const oneLabelEach = ({ Label: label }) => {
  const said = new Map();
  return !isObject(label) || [...(Array.isArray(label.LocalizedLabels) ? label.LocalizedLabels : []), label.UserLocalizedLabel].filter(isObject).every(({ Label, LanguageCode }) => {
    const lcid = Number(LanguageCode);
    if (said.has(lcid) && said.get(lcid) !== Label) return false;
    said.set(lcid, Label);
    return true;
  });
};
const saysOptions = ({ OptionSet: set }) => isObject(set) && Array.isArray(set.Options) && set.Options.every(saysOption) && !set.Options.some((o) => inPart(o) || inPart(o.Label)) && set.Options.every(oneLabelEach)
  && new Set(set.Options.map((o) => o.Value)).size === set.Options.length;
const saysLabel = (label) => isObject(label) && typeof label.Label === 'string' && label.Label.trim() !== '' && Number.isInteger(label.LanguageCode);
const labelsWhole = ({ Label: label }) => isObject(label) && Array.isArray(label.LocalizedLabels) && label.LocalizedLabels.length > 0 && label.LocalizedLabels.every(saysLabel);
function namesItsColumns(url, rows, kinds) {
  const [, cast] = COLUMN_LIST.exec(url);
  const seen = new Set();
  return rows.every((row) => {
    if (!isObject(row) || typeof row.LogicalName !== 'string' || row.LogicalName.trim() === '') return false;
    const column = lower(row.LogicalName);
    if (seen.has(column)) return false;
    seen.add(column);
    if (cast === undefined) return true;
    if (kinds.has(column) && kinds.get(column).cast !== cast) return false;
    if (inPart(row) || inPart(row.OptionSet) || !saysOptions(row)) return false;
    kinds.set(column, { cast, unlabelled: new Set(row.OptionSet.Options.filter((o) => !labelsWhole(o)).map((o) => o.Value)) });
    return true;
  });
}

/**
 * One table's reads over the session's Dataverse client: `get`, each answer whole or no answer; `unlabelled(column)`, of a choice column it read, the
 * numbers of the options whose labels it does not know in full; `pages(fits)`, the client a paged
 * lookup follows links through, each row held to `fits`; and `why()`, the first reason a read since the last asking could not be used
 * ('partial' when each was answered whole, and still did not say what was asked).
 * An answer that is not whole is thrown, because the functions that read through it take a 2xx for the answer.
 */
function readerOf(dataverse, budget) {
  let left = MAX_READS.table;
  let first = null;
  let absent = false;
  let ended = null;
  const kinds = new Map();
  const note = (why) => { if (first === null) first = why; };
  const stop = (why) => { note(why); throw new Error(`a read of the sample-data plan was not used: ${why}`); };
  const byStatus = (status) => (status === 401 || status === 403 ? 'forbidden' : 'failed');
  async function asked(send, whole) {
    if (left === 0 || budget.left === 0) stop('limit');
    left -= 1;
    budget.left -= 1;
    let answer;
    try {
      answer = await send();
    } catch (thrown) {
      // The run's own end (a cancellation) is no answer about the table: kept, since a reader above may take it for a failed read.
      if (runEnded(thrown)) ended = thrown;
      else note(byStatus(thrown && thrown.statusCode));
      throw thrown;
    }
    const status = answer && answer.status;
    if (status === 200 && answer.body && typeof answer.body === 'object') {
      if (!whole(answer.body)) stop('partial');
    } else if (status >= 200 && status < 300) stop('partial');
    else if (status === 404) absent = true; // an answer of its own to who asked: a failure only when they could not use it
    else note(byStatus(status));
    return answer;
  }
  return {
    get: (url, options) => asked(() => dataverse.get(url, options), (body) => !goesOn(body)
      && !(Array.isArray(body.value) && (rowsSaid(body) > body.value.length || (COLUMN_LIST.test(url) && !namesItsColumns(url, body.value, kinds))))),
    unlabelled: (column) => (kinds.get(column) || { unlabelled: new Set() }).unlabelled,
    pages(fits) {
      const chain = dataverse.chain();
      let first;
      let followed;
      let read; // of the lookup, all its pages: how many rows were answered, and how many a page said there are
      const whole = (body) => {
        const link = body['@odata.nextLink'];
        if (!Array.isArray(body.value) || !body.value.every(fits)) return false;
        read = { rows: read.rows + body.value.length, said: Math.max(read.said, rowsSaid(body)) };
        if (link === undefined) return !goesOn(body) && read.said <= read.rows;
        // A link that does not go on with this lookup, goes round, or is one the session would refuse (read-policy.js linkRefusal) ends the
        // lookup here: followed, it would end the run.
        const page = nextPageOf(first, link);
        if (page === null || followed.has(page) || (typeof chain.refusalOf === 'function' && chain.refusalOf(link) !== null)) return false;
        followed.add(page);
        return true;
      };
      const start = (url) => { first = chain.apiUrl(url); followed = new Set(); read = { rows: 0, said: -1 }; return asked(() => chain.get(url), whole); };
      return { get: start, getAbsolute: (url) => asked(() => chain.getAbsolute(url), whole), release: () => chain.release() };
    },
    why() {
      if (ended !== null) throw ended;
      const why = first || (absent ? 'failed' : 'partial');
      first = null;
      absent = false;
      return why;
    },
  };
}

// Whose table it is: the app's when the spec makes it and the app's solution holds it, unmanaged; else another's. A table the spec calls
// existing is another's by its own word. null when that could not be read. The component type of a table is 1:
// https://learn.microsoft.com/power-apps/developer/data-platform/reference/entities/solutioncomponent
async function ownerOf({ e, definition, solution, reader }) {
  if (e.existing === true || definition.IsManaged) return { owner: 'other' };
  const { id, why } = await solution();
  if (why) return { why };
  if (id === null) return { owner: 'other' };
  try {
    const answer = await reader.get(`/solutioncomponents?$select=objectid&$filter=_solutionid_value eq ${odataGuid(id)} and componenttype eq 1 and objectid eq ${odataGuid(definition.MetadataId)}`);
    const rows = answer.status === 200 ? answer.body.value : null;
    if (Array.isArray(rows) && rows.every((r) => r && isGuid(r.objectid) && lower(r.objectid) === lower(definition.MetadataId))) return { owner: rows.length ? 'app' : 'other' };
  } catch { /* the reader keeps why */ }
  return { why: reader.why() };
}
// The app's solution, read once for the plan: its id, null when there is none, or why that is not known.
async function solutionOf(spec, reader) {
  const name = spec.solution.uniqueName;
  try {
    const answer = await reader.get(`/solutions?$select=solutionid,uniquename&$filter=uniquename eq ${odataFilterLiteral(name)}`);
    const rows = answer.status === 200 ? answer.body.value : null;
    if (Array.isArray(rows) && rows.length === 0) return { id: null };
    if (Array.isArray(rows) && rows.length === 1 && rows[0] && isGuid(rows[0].solutionid) && lower(rows[0].uniquename) === lower(name)) return { id: rows[0].solutionid };
  } catch { /* the reader keeps why */ }
  return { why: reader.why() };
}

// Whether a table takes rows in bulk: true, false, or null when nothing says so. The definition is enough for a custom table that is no activity. For one that came
// with the platform Dataverse lists the messages it takes, one row for each, which is how the documentation has it asked:
//   GET /sdkmessagefilters?$select=sdkmessagefilterid&$filter=sdkmessageid/name eq 'CreateMultiple' and primaryobjecttypecode eq 'account'
//   -> { "value": [ { "sdkmessagefilterid": "f9bedb46-856e-ed11-9561-002248081470" } ] }, or an empty list for a table that does not take it
// See https://learn.microsoft.com/power-apps/developer/data-platform/bulk-operations#availability-with-standard-tables
async function bulkTaken({ logical, definition, reader }) {
  if (definition.IsCustomEntity === true) return definition.IsActivity === false ? true : null;
  if (definition.IsCustomEntity !== false) return null;
  try {
    const answer = await reader.get(`/sdkmessagefilters?$select=sdkmessagefilterid&$filter=sdkmessageid/name eq 'CreateMultiple' and primaryobjecttypecode eq ${odataFilterLiteral(logical)}`);
    const rows = answer.status === 200 ? answer.body.value : null;
    if (Array.isArray(rows) && rows.length < 2 && rows.every((r) => r && isGuid(r.sdkmessagefilterid))) return rows.length === 1;
  } catch { /* no answer */ }
  reader.why(); // the run's own end is thrown here; any other reason is `no-bulk`
  return null;
}

// A row's body as it leaves: the SDK sends an array of numbers (a multi-select's values) as their comma-separated text, which is the form the
// Web API takes (vendor/cds-maker-sdk.core.cjs, the bulk create's rows).
const asInserted = (body) => Object.fromEntries(Object.entries(body).map(([name, value]) => [name, Array.isArray(value) && value.every((v) => typeof v === 'number') ? value.join(',') : value]));

// The status reasons a table's rows name, EACH RESOLVED ONCE: Map(the label as the rows write it -> its resolution), from the one read of the table's choice
// columns (planTable). Whatever asks for a reason afterwards - the rows as they are sent, the options approved, what a person is shown -
// takes it from here, so no two of them can mean another option. A resolution is one of
//   { reason, label, value, state, differs }   what a person is shown and approves. The LIVE option is used, whatever the spec says of it, since a build leaves a
//                                              reason that is there as it is; `differs` says where the spec's author wrote another value or state. What a build gives
//                                              a reason whose value or state is left out (statusReasonTargets) is nobody's word, and no difference
//   { doubt }     'partial': the answer does not say which option it is (one that may be called so has no whole label), or not its state, or a state the
//                 table does not have; 'ambiguous': two options are called so
//   { unknown }   no option is called so: a build makes the reason first
// Any language's label of an option names it: exactly; else but for its case, as lint takes a row's label, and that only where every option's labels are known,
// since the one that is not could be the very one.
const STATUS_COLUMNS = ['statuscode', 'statecode'];
function liveReasons(e, labels, { live, states, unlabelled }) {
  const targets = statusReasonTargets(e);
  const resolve = (label) => {
    const called = (same) => live.filter((option) => option.labels.some(same));
    const exact = called((l) => l === label);
    if (!exact.length && unlabelled.size) return { doubt: 'partial' };
    const hits = exact.length ? exact : called((l) => lower(l) === lower(label));
    if (!hits.length) return { unknown: true };
    if (hits.length > 1) return { doubt: 'ambiguous' };
    const [option] = hits;
    if (!Number.isInteger(option.state) || !states.has(option.state)) return { doubt: 'partial' };
    // The later of two declared under one label, as a build records them.
    const target = targets.filter(({ statusReason }) => statusReason.label === label).pop() || targets.find(({ statusReason }) => lower(statusReason.label) === lower(label));
    const differs = !target ? [] : [
      ...(typeof target.statusReason.value === 'number' && target.value !== option.value ? [{ what: 'value', spec: target.value }] : []),
      ...(target.statusReason.state !== undefined && target.stateCode !== option.state ? [{ what: 'state', spec: target.stateCode }] : []),
    ];
    return { reason: label, label: option.shown, value: option.value, state: option.state, differs };
  };
  return new Map([...labels].map((label) => [label, Object.freeze(resolve(label))]));
}

// The state a row to add would have, by what it sends: { state }, or { why } where that is not known. By what Dataverse answered on a table of a build: a status of
// state 1 is refused (400) with any state beside it, and `statecode: 1` alone is taken and NOT FOLLOWED - the row is added, as an active one, and nothing says
// so. Neither gives the row its author wrote, so both are `state: 1` here. An active status beside state 1 was not tried.
function stateOfRow(body, attributes) {
  const sent = new Map(Object.entries(body).map(([name, value]) => [lower(name), value]));
  const [status, state] = STATUS_COLUMNS.map((name) => (sent.get(name) === undefined ? null : sent.get(name)));
  if (status === null) return { state: state === null ? 0 : state };
  const optionsOf = (column) => (attributes.get(column) || { options: [] }).options;
  const option = optionsOf('statuscode').find((o) => o.value === status);
  if (!option || !optionsOf('statecode').some((o) => o.value === option.state)) return { why: 'partial' };
  return option.state === 0 && state !== null && state !== 0 ? { why: 'value' } : { state: option.state };
}

// Each option value one row would send, held to the live table's options: it has the form its column takes (a number, or a multi-select's
// comma-separated text), every number is an option there, and a label the author wrote means that number by the build's own judgement of a label
// against an environment (filter-labels.js judgeLabel). A status reason is the option it was resolved to, and is not looked up again. `labels` are the spec's, by column: only one of them is a label, so '100' is one where the
// spec has an option of that name. Answers the options used, as [{ column, value, label }] with the live label, or why one does not stand: 'value', or
// 'partial' when the answer does not say enough. It does not where the option used has no label (parseOptions keeps only text a person can read), nor
// where the row's label is not on that option while the labels of one are not all known: that may be the one called so now.
function optionsUsed({ spec, e, labels, authored, body, attributes, unlabelled, reason }) {
  const used = [];
  for (const [name, value] of Object.entries(body)) {
    const column = lower(name);
    if (value === null || value === undefined) continue;
    // The state of a status reason goes with it, so the reason alone is what a person approves.
    if (reason && STATUS_COLUMNS.includes(column)) {
      if (column === 'statuscode') used.push({ column, value: reason.value, label: reason.label });
      continue;
    }
    const live = attributes.get(column);
    const declared = (e.columns || []).find((c) => c && typeof c.schemaName === 'string' && lower(c.schemaName) === column);
    if (!live) {
      if (declared && (declared.type === 'Choice' || declared.type === 'MultiChoice')) return 'value';
      continue;
    }
    const multi = live.kind === 'MultiSelectPicklist';
    if (typeof value !== (multi ? 'string' : 'number')) return 'value';
    if (value === '') continue; // no option
    const parts = (text) => text.split(',').map((part) => part.trim());
    const sent = multi ? parts(value).map((part) => (/^-?\d+$/.test(part) ? Number(part) : NaN)) : [value];
    const written = multi && typeof authored[name] === 'string' ? parts(authored[name]) : [authored[name]];
    for (let i = 0; i < sent.length; i += 1) {
      const option = live.options.find((o) => o.value === sent[i]);
      if (!option) return 'value';
      if (option.labels.length === 0 || (live.kind === 'Status' && !Number.isInteger(option.state))) return 'partial';
      const isLabel = typeof written[i] === 'string' && labels[column] !== undefined && labels[column][written[i]] !== undefined;
      if (isLabel && judgeLabel(spec, e, { column: declared }, { attr: column, label: written[i] }, live.options).value !== sent[i]) return 'value';
      if (isLabel && !option.labels.includes(written[i]) && unlabelled(column).size) return 'partial';
      used.push({ column, value: sent[i], label: option.shown });
    }
  }
  return used;
}

/**
 * One table of the plan: { facts, bound, frozen }. `facts` is what a person is shown (its rows by state, what is not decided and what would
 * stop the step); `bound` the same table as an approval has to hold it, null unless every part of it is decided and nothing stops it;
 * `frozen` a copy of what was planned, kept before and apart from both, by which they are checked (live-data-approval.js):
 * { about: what the table is, options: those the rows to add send, rows: each as an approval has to hold it, or its state alone while it is not decided }.
 * `seededBefore(table)`: whether that table's rows have ids by the time the step comes to this one.
 */
async function planTable({ spec, tableRows, seededBefore, solution, reader }) {
  const { logical, table, records } = tableRows;
  const facts = { table, stops: [], undecided: [] };
  const rows = records.map((_, row) => ({ row, state: 'undecided' }));
  const notDecided = (what, why) => {
    if (!facts.undecided.some((u) => u.what === what && u.why === why)) facts.undecided.push({ what, why });
    return why;
  };
  // Every row not decided otherwise is not decided for the reason given.
  const answered = (why, bound = null) => ({ facts: { ...facts, rows: rows.map((r) => (r.state === 'undecided' ? { row: r.row, state: r.state, why: r.why || why } : { row: r.row, state: r.state })) }, bound: facts.undecided.length || facts.stops.length ? null : bound, frozen: { about, options: sentOptions, rows: rows.map((r) => ({ row: r.row, state: r.state, ...chosen.get(r.row) })) } });
  let about = null;
  const sentOptions = [];
  const chosen = new Map(); // of a decided row: its key, and its id or what is sent with its parents
  const copyOf = (value) => JSON.parse(JSON.stringify(value)); // so that nothing done to a row afterwards changes what was planned of it

  if (records.length > MAX_SAMPLE_ROWS_PER_TABLE) return answered(notDecided('rows', 'limit')); // the hosting profile refuses it before the run
  let found;
  try {
    found = await tableOf(reader, logical, 'MetadataId,IsManaged,IsCustomEntity,TableType,IsActivity');
  } catch { found = { unread: {} }; }
  if (found === null) {
    facts.exists = false;
    facts.stops.push('table-missing');
    for (const row of rows) row.state = 'missing';
    return answered();
  }
  const { definition } = found;
  if (found.unread) return answered(notDecided('table', reader.why()));
  if (definition.LogicalName !== logical || !isGuid(definition.MetadataId) || typeof definition.IsManaged !== 'boolean' || typeof definition.TableType !== 'string' || typeof definition.IsActivity !== 'boolean' || rowsAt(definition) === null) return answered(notDecided('table', 'partial'));
  facts.exists = true;

  const whose = await ownerOf({ e: tableRows.e, definition, solution, reader });
  if (whose.owner) facts.owner = whose.owner;
  else notDecided('owner', whose.why);

  // The key, then the rows as the step would send them.
  const provision = { dataverse: reader };
  const keyTypes = await sampleKeyTypes({ spec, provision, tables: [tableRows] });
  if (keyTypes.unread.size) return answered(notDecided('key', reader.why()));
  let typed;
  let e;
  let group;
  // Read once, whatever asks for it: { attributes, why }, `why` null when the whole list was answered.
  let choices = null;
  const choicesOf = () => (choices = choices || readChoiceAttributes(reader, logical, { languageCode: spec.languageCode })
    .then((read) => ({ attributes: read.attributes || new Map(), why: read.state === 'ok' && read.complete ? null : reader.why() })));
  const named = new Set(records.filter((record) => record.statusReason).map((record) => String(record.statusReason)));
  let reasons = new Map(); // liveReasons
  const reasonOf = (record) => (record.statusReason ? reasons.get(String(record.statusReason)) : null);
  if (named.size) await choicesOf(); // here, not below: a run that ended is no refused row
  try {
    typed = withSampleKeyTypes(spec, keyTypes, { tables: [tableRows] });
    e = typed.entities.find((x) => lower(x.schemaName) === logical);
    if (named.size) {
      const { attributes, why } = await choicesOf();
      // Every table has a status with at least one option, so an answer without one is no whole answer, and says of no reason that it is not there.
      const status = attributes.get('statuscode');
      const state = attributes.get('statecode');
      const live = status && status.kind === 'Status' ? status.options : [];
      const states = new Set(state && state.kind === 'State' ? state.options.map((o) => o.value) : []);
      if (why || !live.length || !states.size) {
        reasons = new Map([...named].map((label) => [label, { doubt: why || 'partial' }]));
      } else reasons = liveReasons(e, named, { live, states, unlabelled: reader.unlabelled('statuscode') });
      const resolved = [...reasons.values()];
      for (const { doubt } of resolved) if (doubt) notDecided('values', doubt);
      if (resolved.some((r) => r.unknown)) facts.stops.push('status-reason');
      const there = resolved.filter((r) => r.differs);
      if (there.length) facts.statusReasons = there;
    }
    // A label without an option has no number: the rows can still be built and looked up, and nothing is approved.
    const statusValues = Object.assign(Object.create(null), Object.fromEntries([...reasons].map(([label, r]) => [label, { value: r.differs ? r.value : null, stateCode: r.differs ? r.state : null }])));
    group = buildSeedGroup({ spec: typed, e, records: sampleRecordsFor(typed, e), statusReasonValues: { [logical]: statusValues } });
    selfReferenceWaves(logical, group.records, String);
    // The SDK makes the binds of the whole group before it looks a row up, so one to a table that comes later stops the step even when both rows are there:
    // "Cannot resolve bind '...': parent '...'[0] has no created id" (vendor/cds-maker-sdk.core.cjs, seedRecordGraph). Two tables that refer to each other are taken as the spec lists them.
    if (group.records.some(({ binds }) => binds.some((b) => b.parentEntity !== logical && !seededBefore(b.parentEntity)))) throw new Error('a parent row is of a table that is seeded later');
    group.records = group.records.map((record) => ({ ...record, body: asInserted(record.body) }));
  } catch {
    facts.stops.push('rows-refused');
    return answered('refused');
  }
  if (!group.matchOn) return answered(notDecided('key', 'no-key'));
  facts.key = lower(group.matchOn);

  if (seededSecuredTables(typed).has(logical)) {
    const secured = await securedBeforeSeed(typed, provision, { tables: new Set([logical]) });
    if (secured.unsecured.length) facts.stops.push('column-not-secured');
    if (secured.unknown.length) notDecided('columns', reader.why());
  }

  const keyFold = keyFoldOf(group, table);
  // A row that names no sample row under the key's fold is the service comparing by another rule than the step: what it means is not known.
  const lookup = reader.pages((row) => row && isGuid(row[found.id]) && ['string', 'number'].includes(typeof row[facts.key]) && keyFold.byFold.has(dashboardNameKey(String(row[facts.key]))));
  let read;
  try {
    read = await lookUpRows(lookup, found, keyFold);
  } catch (thrown) {
    read = { unread: { why: thrown && thrown.code === SAMPLE_DATA_MATCH_AMBIGUOUS ? 'ambiguous' : reader.why() } };
  } finally {
    lookup.release();
  }
  if (read.unread) return answered(notDecided('rows', read.unread.why || reader.why()));
  about = copyOf({ tableId: definition.MetadataId, entitySet: found.set, owner: facts.owner, key: facts.key, statusReasons: facts.statusReasons });
  const keyOf = (row) => String(group.records[row].body[facts.key]);
  // What the step does when a build added this row before and somebody gave it another key since. In a standard table that is no activity table it meets the row again under the id made of its key, and takes it for the row
  // (keyed-sample-rows.js). A row that states its own id is refused under that one, and the step stops: such an id says nothing of which row it is. Whether there is such a row takes the organization's id and reads by id to
  // tell, which are none of this plan's reads, so the approval holds what the step does then.
  const renamedOf = (body) => (Object.keys(body).some((column) => lower(column) === lower(found.id)) ? 'stop' : takesKeyedIds({ tableType: definition.TableType, activity: definition.IsActivity }) ? 'adopt' : 'add');
  read.ids.forEach((id, i) => { if (id !== undefined) { rows[i].state = 'present'; chosen.set(i, { key: keyOf(i), id }); } });
  if (idStatedTwice(e, records, table, read.ids)) { facts.stops.push('rows-refused'); return answered('refused'); }

  // The option values matter for the rows that would be sent; one that is there is left as it is.
  const used = new Map();
  if (rows.some((r) => r.state === 'undecided')) {
    const taken = await bulkTaken({ logical, definition, reader });
    if (taken === null) return answered(notDecided('rows', 'no-bulk'));
    if (!taken) {
      for (const row of rows) if (row.state === 'undecided') row.state = 'missing';
      facts.stops.push('bulk-not-supported');
      return answered();
    }
    const { attributes, why: unread } = await choicesOf();
    if (unread) return answered(notDecided('values', unread));
    const labels = choiceValueMap(e, typed);
    const doubts = new Set();
    for (const { row } of rows.filter((r) => r.state === 'undecided')) {
      const reason = reasonOf(records[row]);
      const options = optionsUsed({ spec: typed, e, labels, authored: records[row], body: group.records[row].body, attributes, unlabelled: reader.unlabelled, reason });
      const { state, why } = stateOfRow(group.records[row].body, attributes);
      const doubt = (reason && reason.doubt) || (typeof options === 'string' ? options : miscasedBinds(typed, e, [records[row]]).length || (state && definition.IsCustomEntity !== true) ? 'value' : why);
      if (doubt) { rows[row].why = doubt; doubts.add(doubt); continue; }
      rows[row].state = 'missing';
      if (state !== 0 && !facts.stops.includes('status-inactive')) facts.stops.push('status-inactive');
      const { body, binds } = group.records[row];
      chosen.set(row, copyOf({ key: keyOf(row), renamed: renamedOf(body), send: body, parents: binds.map((b) => ({ lookup: b.navProperty, table: b.parentEntity, row: b.parentIndex })) }));
      sentOptions.push(...copyOf(options));
      for (const option of options) used.set(`${option.column}=${option.value}`, option);
    }
    for (const why of doubts) notDecided('values', why);
  }
  return answered(undefined, {
    table: logical, tableId: definition.MetadataId, entitySet: found.set, owner: facts.owner, key: facts.key, options: [...used.values()], ...(facts.statusReasons ? { statusReasons: facts.statusReasons } : {}),
    rows: rows.map(({ row, state }) => {
      const { body, binds } = group.records[row];
      const key = String(body[facts.key]);
      if (state === 'present') return { row, state, key, id: read.ids[row] };
      const { renamed } = chosen.get(row) || {}; // none for a row that is not decided, and then nothing of this is answered
      return { row, state, key, renamed, send: body, parents: binds.map((b) => ({ lookup: b.navProperty, table: b.parentEntity, row: b.parentIndex })) };
    }),
  });
}

/**
 * The plan of a valid spec's sample rows over a read session's Dataverse client: { status, tables, bound, frozen }.
 *   'undecided'  something could not be decided: whatever else is known, there is nothing to approve;
 *   'stops'      the step would stop, for a reason that is certain;
 *   'nothing'    every row is there already;
 *   'ready'      the rows in `bound` would be added - the only status with a `bound`, one entry a table, parents first.
 */
async function planSampleData(spec, dataverse) {
  const budget = { left: MAX_READS.plan };
  let asked = null;
  const solution = () => (asked = asked || solutionOf(spec, readerOf(dataverse, budget)));
  const inOrder = sampleKeyTables(spec); // the step's own order (contract/_graph.js topoOrderEntities)
  // One map of each table's place, not a list of the earlier ones for each: this is made before the first read, so no budget holds it for a spec of many tables.
  const placeOf = new Map(inOrder.map(({ logical }, i) => [logical, i]));
  const planned = await mapLimit(inOrder, TABLES_AT_ONCE, (tableRows) => planTable({ spec, tableRows, seededBefore: (parent) => placeOf.get(parent) < placeOf.get(tableRows.logical), solution, reader: readerOf(dataverse, budget) }), { firstInOrder: true });
  const tables = planned.map((p) => p.facts);
  const status = tables.some((t) => t.undecided.length) ? 'undecided'
    : tables.some((t) => t.stops.length) ? 'stops'
      : tables.some((t) => t.rows.some((r) => r.state === 'missing')) ? 'ready' : 'nothing';
  const frozen = inOrder.map(({ table, logical, records }, i) => ({ ...planned[i].frozen, table, logical, rows: records.map((_, row) => planned[i].frozen.rows[row]) }));
  return { status, tables, bound: status === 'ready' ? planned.map((p) => p.bound) : null, frozen };
}

module.exports = { planSampleData, MAX_READS };
