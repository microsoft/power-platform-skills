'use strict';
// Work another account did on a view or chart of the name the spec declares, looked for before this build changes or publishes it.
//
// A view or chart is found by its table and its name, whoever made it, and a table's PublishXml ships everything saved on the table, whoever saved it.
// So a rebuild could add its columns to a colleague's view, and put live an edit that colleague had saved and not finished. Two questions, each asked only
// where the harm is:
//   createOthersLook          before a table is written or published: is a view or chart on it, whether or not the spec names it, saved and not published, and last changed by another account? A
//                             change that is what this build would write, or that was undone, is no stop (others-pending.js). Any other holds its table for the rest of the run (a
//                             halt's clean-up publishes nothing of it either) and stops the build. Asked of a table once, and only of a table this run writes or publishes: in one
//                             read per kind for all it is certain to publish (certainTables, and the tables the app holds a form or chart of), after the data model and before
//                             any view is written; and before any other publish of a table, wherever that is (publication.js createTablePublication, and the data model's own,
//                             managed/table-publish.js publishDefinitionTables). None for a table this run made.
//   madeByAnother             of one existing view or chart this build is about to CHANGE: is it positively somebody else's? Only when ALL of these hold: it was
//                             made by an account that is neither this one nor the one that made the app; before the app was made (or there is no app); it is
//                             not managed; and it was not made with its table, as the platform's own "Active ..." views are. Everything else - a co-maker's
//                             build of this app among them, which nothing on the server tells from a hand-made view - is changed as before, and
//                             said when another account made it after the app.
// That the spec's solution holds the row is no evidence: a solution that holds the table whole holds every maker's views of it (managed/membership.js), and a
// build adds a row it reuses.
// A form is another matter - the platform does not say who saved it - and has a look of its own (unpublished-forms.js), which the first of these takes along: one message, and one line
// that accepts everything found.
// WHAT IS NOT KNOWN stops nothing: with no identity of the signed-in account nothing is read; a read that fails, and a row whose answer names no account, are said once and the build goes on.
const { readSavedNotPublished } = require('../../managed/table-publish.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { isApproved } = require('../../contract/declared-reconcile.js');
const { isDeclaredChart } = require('../../contract/chart-reconcile.js');
const { enrichesDefaultViews } = require('../../features/views/default-view-enrichment.js');
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { authorizeFlag } = require('../../contract/cli-failure.js');
const { odataFilterLiteral } = require('../../contract/odata.js');
const { odataGuid } = require('../../contract/odata-guid.js');
const { errMsg } = require('../../support/err-msg.js');
const { OTHERS_CHANGE } = require('../../support/publication-withheld-text.js');
const { BuildHalt } = require('../../transport/halt.js');
const { hasLabelUses, viewsForLabels, resolveViewFilterLabels } = require('../../features/tables/filter-labels.js');
const { localizedLabelLcidsInSpec } = require('../../features/tables/entity-provision.js');
const { viewLabelReaders } = require('./view-defs.js');
const { createFormsLook, certainTables, formsWords, formFlag, APPROVAL } = require('./unpublished-forms.js');
const { RETRY, refusal, serviceFailure } = require('../../transport/retry-policy.js');

const lower = (value) => String(value === undefined || value === null ? '' : value).replace(/[{}]/g, '').trim().toLowerCase();
const KINDS = Object.freeze({ view: { list: 'views', set: 'savedqueries', id: 'savedqueryid', published: (id) => `/savedqueries?$filter=savedqueryid eq ${odataGuid(id)}` }, chart: { list: 'charts', set: 'savedqueryvisualizations', id: 'savedqueryvisualizationid', published: (id) => `/savedqueryvisualizations?$filter=savedqueryvisualizationid eq ${odataGuid(id)}` } });
// The platform makes a table's own views in the request that makes the table. A solution import writes both within the same run.
const WITH_ITS_TABLE_MS = 5 * 60 * 1000;
// Tables one request of the look names: a clause is some 55 characters, so 60 are far below the 32 KB a GET may be long, and no app but the largest needs a second one.
// https://learn.microsoft.com/power-apps/developer/data-platform/webapi/query/overview
const TABLES_PER_LOOK = 60;
const keyOf = (table, name) => `${lower(table)}/${String(name)}`;
// The ways on from a view or chart somebody else MADE: with another name in the spec the build makes one of its own and leaves this one alone.
const waysOn = (kind, key) => `give the ${kind} in the App Spec another name, or - once you have checked it - accept it with ${authorizeFlag(`adopt:${kind}:${key}`)}`;

// The signed-in account, from the identity the sign-in check read (no request of its own); null when it is not known.
async function callerOf(opts) {
  if (typeof opts.whoAmI !== 'function') return null;
  try { return lower((await opts.whoAmI() || {}).UserId) || null; } catch { return null; }
}

// The tables this run writes for certain, with the views and charts on them: a reconciled view or form is published whatever it changed, and so is a table whose Quick Find or default
// views the run works on. A plain chart is not among them: one that exists is changed for its description alone (charts.js asks then).
function writtenTables({ spec, has }) {
  const listed = (list, holds = () => true) => (Array.isArray(list) ? list : []).filter((item) => item && holds(item)).map((item) => lower(item.entity));
  const tables = [
    ...(has('views') ? [...listed(spec.views), ...(Array.isArray(spec.entities) ? spec.entities : []).filter((e) => e && (e.quickFind || enrichesDefaultViews(spec, e))).map((e) => lower(e.schemaName))] : []),
    ...(has('charts') ? listed(spec.charts, isDeclaredChart) : []),
    ...(has('forms') ? listed(spec.forms) : []),
  ];
  return [...new Set(tables.filter(Boolean))];
}

// One row in each of its layers, whole: a `$select` would leave out what it does not name (others-pending.js). The published one from the collection, which answers that layer; a
// read by id may answer what is saved.
async function bothLayers(client, { set, id: idField, published: inCollection }, id) {
  const read = async (path) => {
    const answer = await client.get(path);
    if (!answer || !(answer.status >= 200 && answer.status < 300) || !answer.body || typeof answer.body !== 'object') throw serviceFailure(`HTTP ${answer && answer.status}`, { status: answer && answer.status });
    return answer.body;
  };
  const saved = await read(`/${set}(${odataGuid(id)})/Microsoft.Dynamics.CRM.RetrieveUnpublished()`);
  const [published, ...more] = (await read(inCollection(id))).value || [];
  if (!published || more.length || lower(published[idField]) !== lower(id)) return null;
  // The two are told apart by the state each answer names: a plain read that did not answer the published layer proves nothing.
  return Number(published.componentstate) === 0 && Number(saved.componentstate) === 1 ? { saved, published } : null;
}

// What the view's option labels resolve to in the environment, as the views step resolves them (view-defs.js resolveViewLabelsOrHalt): null when it names none. One that is not
// known there throws. So does every one before the data model is written, for a spec with localized labels: a read of labels ahead of a create can cost it its other languages (preflightViewLabels).
async function viewLabelsNow(spec, provision, view, phase) {
  const views = viewsForLabels({ ...spec, views: [view] }).filter((v) => hasLabelUses(spec, v));
  if (!views.length) return null;
  if (phase === 'data-model' && localizedLabelLcidsInSpec(spec).length) throw refusal('the labels are not read before the data model is written');
  const resolution = await resolveViewFilterLabels(spec, views, viewLabelReaders(spec, provision));
  if (resolution.problems.length) throw refusal('a label names no option of the environment');
  return resolution;
}

const listed = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);
// One message for everything found, each name once, and one line that accepts it all. Another name in the spec is no way on: the change would be published with its table all the same.
// Nor is an approval for the deletion of a row the spec names: the row the build would work on is going. One the spec does not name is approved by its id, which a new name does not change.
// Answers the message and the approvals it goes on with.
function unpublishedWords(found) {
  const tables = [...new Set(found.map((f) => f.table))];
  const where = tables.map((table) => `on ${table} ${listed(found.filter((f) => f.table === table).map((f) => `${f.kind} "${f.name}"${f.deleted ? ' (deleted)' : f.was ? ` (published as "${f.was}")` : ''}`))}`);
  const changed = found.filter((f) => !f.deleted || !f.key);
  const gone = found.length - changed.length;
  return { text: `another account saved ${found.length === 1 ? 'a change' : 'changes'} and did not publish ${found.length === 1 ? 'it' : 'them'}: ${where.join('; ')}. This build publishes ${listed(tables)}, which would put ${found.length === 1 ? 'that' : 'those'} live, so it stopped before that: nothing of ${tables.length === 1 ? 'that table' : 'those tables'} was published by this run. `
    + `To go on, ask that maker to publish or undo ${found.length === 1 ? 'it' : 'them'}${gone ? ` (${gone === 1 ? 'the deletion' : 'a deletion'} can only be settled that way)` : ''}, and run the same command again.`,
  flags: changed.map(({ kind, key, id }) => authorizeFlag(key ? `adopt:${kind}:${key}` : `publish:${kind}:${id}`)) };
}

// The stop for what was found before the run published it: forms by `forms.hold`, views and charts here. `first`: the look before the first write. Then nothing was saved, so there is nothing to
// hold and no table to say was not published - unless an earlier attempt of this build wrote something, whose clean-up must not publish these.
function unpublishedHalt({ found, forms, pending, phase, first, owed }) {
  const before = Boolean(first) && !owed.tables.size && !owed.carriedIn;
  if (!before) {
    for (const { kind, name, table } of found) owed.barrier.block(table, `${kind} "${name}" ${OTHERS_CHANGE}`);
    forms.hold(pending);
  }
  const views = found.length ? unpublishedWords(found) : { text: '', flags: [] };
  const flags = [...pending.map(formFlag), ...views.flags];
  const texts = [...(pending.length ? [`${formsWords(pending, { before })} To go on, publish or undo them in Power Apps, and run the same command again.`] : []), ...(views.text ? [`${pending.length ? 'Also, ' : ''}${views.text}`] : [])];
  const accept = flags.length ? ` Or, once you have checked ${flags.length === 1 && !pending.length ? 'the change' : 'the changes'}, accept ${flags.length === 1 && !pending.length ? 'it' : 'them'} with\n  ${flags.join(' ')}` : '';
  const words = `${texts.join(' ')}${accept}`;
  return pending.length ? new BuildHalt(words, { phase, code: 'unpublished-form-changes', recoverable: true, retry: RETRY.NEVER })
    : new BuildHalt(words, { phase, code: 'others-unpublished-work', recoverable: true, retry: RETRY.NEVER });
}

/**
 * The run's look at tables before it writes or publishes them: `look(tables, phase)` answers a promise that resolves, or stops the build - or nothing when there is nothing to wait
 * for, so that a publish with no such table goes out in the turn it always did. A table is asked of once, whoever asks first. `look.first()` is the one before the run's first write: of
 * the forms, and, when it found one, of the views and charts too, so that the maker is asked once; `look.beforeViews()` the one of everything this run is certain to publish; `look.beforeDashboard(id)` the one before a dashboard is published. `look.notes` keeps what this run writes on forms.
 */
function createOthersLook(callInputs, attemptState) {
  const { spec, opts, provision } = callInputs;
  const { owed, featureCtx } = attemptState;
  const builds = (phase, row) => require('./others-pending.js').pendingIsTheBuilds({ ...row, spec, client: requestClientOf(provision), makerSdk: callInputs.ports.makerSdk, env: opts.env, language: opts.preResolvedLanguageCode || opts.languageCode,
    destructive: featureCtx.authorizedDestructive, labels: (view) => viewLabelsNow(spec, provision, view, phase) }).catch(() => false); // what cannot be compared is somebody's change
  const on = new Map(); // table -> the declared entries on it, each { kind, key, item }
  for (const [kind, { list }] of Object.entries(KINDS)) {
    for (const item of Array.isArray(spec[list]) ? spec[list] : []) {
      if (!item || typeof item.name !== 'string' || !lower(item.entity)) continue;
      const table = lower(item.entity);
      if (!on.has(table)) on.set(table, []);
      on.get(table).push({ kind, key: keyOf(item.entity, item.name), item });
    }
  }
  const forms = createFormsLook(callInputs, attemptState);
  const asked = new Map(); // table -> its look, until it ended well
  const clear = new Set();
  let said = false; // what could not be told is said once for the run
  const say = (words) => { if (!said && typeof opts.warn === 'function') opts.warn(words); said = true; };
  // `sure`: the tables that are there for certain, where `tables` may name one the environment does not hold yet, for which the service refuses the whole read: they are asked of alone then.
  async function findViews(tables, phase, sure = null) {
    const caller = tables.length ? await callerOf(opts) : null;
    if (!caller) return [];
    const client = requestClientOf(provision);
    const kinds = Object.keys(KINDS);
    const read = (names) => Promise.all(kinds.map((kind) => readSavedNotPublished(client, names, { kinds: [kind], modifier: true, perRead: TABLES_PER_LOOK })));
    let answers = await read(tables);
    if (sure && answers.some((saved) => !saved.ok)) answers = sure.length ? await read(sure) : [];
    const failed = answers.find((saved) => !saved.ok);
    if (failed && !sure) say(`could not check whether another maker left unpublished changes on views and charts (${failed.reason}); the build goes on, and a publish of their tables also publishes such changes.`);
    const found = [];
    const unnamed = [];
    for (const [at, saved] of answers.entries()) {
      const kind = kinds[at];
      for (const [table, records] of saved.ok ? saved.byTable : []) {
        for (const record of records) {
          const entries = (on.get(table) || []).filter((d) => d.kind === kind && d.key.toLowerCase() === keyOf(table, record.name).toLowerCase());
          if (lower(record.modifiedBy) === caller || isApproved(featureCtx.authorizedAdoption, APPROVAL, record.id) || entries.some((d) => isApproved(featureCtx.authorizedAdoption, kind, d.key))) continue;
          // An answer that names no account, as an account with few rights may get it, says nothing about whose change it is.
          if (!record.modifiedBy) { unnamed.push(`${kind} "${record.name}" on ${table}`); continue; }
          let was;
          if (!record.deleted) {
            // Two entries of one name are two views, and which this row is cannot be told here; a row that cannot be read or compared is somebody's change.
            const layers = entries.length < 2 ? await bothLayers(client, KINDS[kind], record.id).catch(() => null) : null;
            if (layers && await builds(phase, { kind, item: entries.length ? entries[0].item : null, ...layers })) continue;
            if (layers && layers.published.name !== layers.saved.name) was = layers.published.name;
          }
          found.push({ kind, id: record.id, key: entries.length ? entries[0].key : null, table, name: record.name, deleted: record.deleted === true, ...(was ? { was } : {}) });
        }
      }
    }
    if (unnamed.length && !sure) say(`could not tell who saved ${listed(unnamed.slice(0, 6))}${unnamed.length > 6 ? ` and ${unnamed.length - 6} more` : ''} and did not publish ${unnamed.length === 1 ? 'it' : 'them'}; the build goes on, and a publish of ${unnamed.length === 1 ? 'its table' : 'their tables'} also publishes ${unnamed.length === 1 ? 'it' : 'them'}.`);
    return found;
  }
  async function read(tables, phase) {
    const pending = await forms.on(tables, phase);
    const found = await findViews(tables, phase);
    if (found.length || pending.length) throw unpublishedHalt({ found, forms, pending, phase, owed });
  }
  // The tables this run is certain to publish: those known without a request, and those the app holds a form or chart of (`held`), when that could be read.
  async function publishedTables() {
    const { tables, appId } = certainTables(callInputs, writtenTables(callInputs));
    const answer = appId ? await attemptState.appHoldings(appId) : null;
    const held = answer && answer.ok ? [...answer.tables] : [];
    return { tables: [...new Set([...tables, ...held])], held };
  }
  async function first() {
    const pending = await forms.first(writtenTables(callInputs));
    if (!pending.length) return;
    const { tables, held } = await publishedTables();
    const there = [...new Set([...held, ...pending.map(({ table }) => table).filter((table) => table !== 'none')])];
    const found = await findViews([...new Set([...tables, ...there])], 'data-model', there);
    throw unpublishedHalt({ found, forms, pending, phase: 'solution', first: true, owed });
  }
  // Right before this run publishes the dashboard `id`, which puts every other one live too.
  async function beforeDashboard(id) {
    const pending = await forms.dashboards(id);
    if (pending.length) throw unpublishedHalt({ found: [], forms, pending, phase: 'dashboards', owed });
  }
  // Before any view is written: all this run is certain to publish, in one read per kind. Nothing is read when it is certain of nothing.
  async function beforeViews() {
    if (!(await callerOf(opts))) return;
    const waiting = look((await publishedTables()).tables);
    if (waiting) await waiting;
  }
  const look = (tables, phase = 'views') => {
    const mine = [...new Set(tables.map(lower))].filter((table) => !clear.has(table) && !attemptState.createdTables.has(table));
    if (!mine.length) return undefined;
    const fresh = mine.filter((table) => !asked.has(table));
    if (fresh.length) {
      const answer = read(fresh, phase).then(() => { for (const table of fresh) clear.add(table); });
      answer.catch(() => {}); // told to each caller that waits for it, below
      for (const table of fresh) asked.set(table, answer);
    }
    return Promise.all([...new Set(mine.map((table) => asked.get(table)))]).then(() => undefined);
  };
  return Object.assign(look, { first, beforeViews, beforeDashboard, notes: forms.notes });
}

// The run's judge of one existing row: `(kind, id, def) -> null | words`, over the attempt's shared state. The app and each table are read once for the run, and only for a row in doubt.
function createOthersRows({ spec, opts, provision, featureCtx }) {
  const once = new Map();
  const read = (path) => {
    if (!once.has(path)) once.set(path, (async () => {
      const answer = await requestClientOf(provision).get(path);
      if (!answer || !(answer.status >= 200 && answer.status < 300) || !answer.body || typeof answer.body !== 'object') throw serviceFailure(`HTTP ${answer && answer.status}`, { status: answer && answer.status });
      return answer.body;
    })());
    return once.get(path);
  };
  const time = (value) => { const at = Date.parse(String(value)); if (Number.isNaN(at)) throw refusal('an answer carries no creation time'); return at; };
  return async (kind, id, def) => {
    const key = keyOf(def.entityLogicalName, def.name);
    if (isApproved(featureCtx.authorizedAdoption, kind, key)) return null;
    const caller = await callerOf(opts);
    if (!caller) return null;
    try {
      const row = await read(`/${KINDS[kind].set}(${odataGuid(id)})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=_createdby_value,createdon,ismanaged`);
      const maker = lower(row._createdby_value);
      if (!maker || maker === caller || row.ismanaged === true) return null;
      const made = time(row.createdon);
      const apps = (await read(`/appmodules?$select=_createdby_value,createdon&$filter=uniquename eq ${odataFilterLiteral(appUniqueName(spec), { preserveSpelling: true })}`)).value;
      if (!Array.isArray(apps)) throw refusal('the app could not be read');
      if (apps.length && lower(apps[0]._createdby_value) === maker) return null;
      const afterTheApp = apps.length > 0 && made >= time(apps[0].createdon);
      const table = await read(`/EntityDefinitions(LogicalName=${odataFilterLiteral(lower(def.entityLogicalName), { preserveSpelling: true })})?$select=CreatedOn`);
      if (Math.abs(made - time(table.CreatedOn)) <= WITH_ITS_TABLE_MS) return null;
      if (afterTheApp) {
        if (typeof opts.warn === 'function') opts.warn(`${kind} "${def.name}" on ${lower(def.entityLogicalName)} was made by another account after this app was, by a build of this app or by hand; this build changes it as the App Spec says. If it is not this app's, give the ${kind} in the App Spec another name.`);
        return null;
      }
      return `${kind} "${def.name}" on ${lower(def.entityLogicalName)} was made by another account${apps.length ? ' before this app was' : ''}, so it is not this app's`;
    } catch (error) {
      if (typeof opts.warn === 'function') opts.warn(`could not check who made the ${kind} "${def.name}" (${errMsg(error)}); the build changes it as the App Spec says.`);
      return null;
    }
  };
}

const othersRowHalt = (kind, def, why) => new BuildHalt(`${why}. This build would change it, so it stopped before that. To go on: ${waysOn(kind, keyOf(def.entityLogicalName, def.name))}.`,
  { phase: `${kind}s`, code: 'row-made-by-another-account', recoverable: true, retry: RETRY.NEVER });

module.exports = { createOthersLook, writtenTables, createOthersRows, othersRowHalt, waysOn, keyOf };
