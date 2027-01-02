'use strict';
// Work of somebody's that this build would change or put live, looked for before it does.
//
// A view or chart is found by its table and its name, whoever made it, and a publish ships everything saved on what it names, whoever saved it. So a rebuild could add its columns to a colleague's view, and
// put live an edit that colleague had saved and not finished. Two questions, each asked only where the harm is:
//   createOthersLook          before the run's first write: is anything that goes live with it (goes-live.js: the one place that says what does) saved and not published, and somebody's? A change that is what
//                             this build would write, or that was undone, is no stop (others-pending.js; unpublished-forms.js for a form, of which the platform does not say who saved it). Any other stops
//                             the build: one message, and one line that accepts everything found. A table or an app the run comes to publish after all is looked at before that publish, from the same lists.
//   createOthersRows          of one existing view or chart this build is about to CHANGE: is it positively somebody else's? Only when ALL of these hold: it was
//                             made by an account that is neither this one nor the one that made the app; before the app was made (or there is no app); it is
//                             not managed; and it was not made with its table, as the platform's own "Active ..." views are. Everything else - a co-maker's
//                             build of this app among them, which nothing on the server tells from a hand-made view - is changed as before, and
//                             said when another account made it after the app.
// That the spec's solution holds the row is no evidence: a solution that holds the table whole holds every maker's views of it (managed/membership.js), and a
// build adds a row it reuses.
// AN APPROVAL IS FOR WHAT WAS SHOWN. `publish:<kind>:<id>@<version>` names the saved version the stop found; one saved again since is asked about again. Nothing is kept on disk for it. In the run it was
// given to, a row stays approved: that run's own writes move the version.
// WHAT IS NOT KNOWN. A list that cannot be read stops the build, since anything may be on it. A view or chart whose answer names no account, and any where the signed-in account is not known, are said once and
// the build goes on.
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { appWriteTables, clipReason } = require('../../managed/table-publish.js');
const { appJudged, changesApproved } = require('../../transport/write-outcome.js');
const { isApproved } = require('../../contract/declared-reconcile.js');
const { approvalKey } = require('../../contract/reconcile-common.js');
const { isDeclaredChart } = require('../../contract/chart-reconcile.js');
const { enrichesDefaultViews } = require('../../features/views/default-view-enrichment.js');
const { appUniqueName } = require('../../contract/app-unique-name.js');
const { dashboardNameKey } = require('../../contract/app-spec.js');
const { dashboardKey } = require('../../contract/dashboard-reconcile.js');
const { authorizeFlag } = require('../../contract/cli-failure.js');
const { odataFilterLiteral } = require('../../contract/odata.js');
const { odataGuid } = require('../../contract/odata-guid.js');
const { errMsg } = require('../../support/err-msg.js');
const { mapLimit } = require('../../support/map-limit.js');
const { OTHERS_CHANGE, UNPUBLISHED_CHANGE } = require('../../support/publication-withheld-text.js');
const { BuildHalt } = require('../../transport/halt.js');
const { collectionRows } = require('../../managed/app-components.js');
const { hasLabelUses, viewsForLabels, resolveViewFilterLabels } = require('../../features/tables/filter-labels.js');
const { localizedLabelLcidsInSpec } = require('../../features/tables/entity-provision.js');
const { viewLabelReaders } = require('./view-defs.js');
const { createFormsJudge } = require('./unpublished-forms.js');
const { savedNotPublished, scopeOf, publishedWords } = require('./goes-live.js');
const { isDeclaredDashboardOn } = require('./common.js');
const { existingAppSitemapIsWritten } = require('./page-checks.js');
const { RETRY, refusal, serviceFailure, retryFrom } = require('../../transport/retry-policy.js');

const lower = (value) => String(value === undefined || value === null ? '' : value).replace(/[{}]/g, '').trim().toLowerCase();
const KINDS = Object.freeze({ view: { list: 'views', set: 'savedqueries', id: 'savedqueryid', published: (id) => `/savedqueries?$filter=savedqueryid eq ${odataGuid(id)}` }, chart: { list: 'charts', set: 'savedqueryvisualizations', id: 'savedqueryvisualizationid', published: (id) => `/savedqueryvisualizations?$filter=savedqueryvisualizationid eq ${odataGuid(id)}` } });
const APPROVAL = 'unpublished'; // the family `publish:form:<id>@<version>` and its like are kept under (contract/reconcile-common.js)
// The platform makes a table's own views in the request that makes the table. A solution import writes both within the same run.
const WITH_ITS_TABLE_MS = 5 * 60 * 1000;
const keyOf = (table, name) => `${lower(table)}/${String(name)}`;
// The ways on from a view or chart somebody else MADE: with another name in the spec the build makes one of its own and leaves this one alone.
const waysOn = (kind, key) => `give the ${kind} in the App Spec another name, or - once you have checked it - accept it with ${authorizeFlag(`adopt:${kind}:${key}`)}`;

// The signed-in account, from the identity the sign-in check read (no request of its own); null when it is not known.
async function callerOf(opts) {
  if (typeof opts.whoAmI !== 'function') return null;
  try { return lower((await opts.whoAmI() || {}).UserId) || null; } catch { return null; }
}

/**
 * What this run is certain to publish, as far as it is known without a request. `tables`: those with views and charts it writes - a reconciled view or form is published whatever it changed, and so is a
 * table whose Quick Find or default views the run works on; a plain chart that exists is changed for its description alone (charts.js asks then). `navigation`: those of the app's navigation, where the run writes
 * it. `app`: whether it publishes the app, and `appId` the one that is there, whose own tables and dashboards go live with it; null for one this run makes.
 */
function certainTables({ spec, opts, has, phases }) {
  const named = (list, holds = () => true) => (Array.isArray(list) ? list : []).filter((item) => item && holds(item)).map((item) => lower(item.entity));
  const tables = [
    ...(has('views') ? [...named(spec.views), ...(Array.isArray(spec.entities) ? spec.entities : []).filter((e) => e && (e.quickFind || enrichesDefaultViews(spec, e))).map((e) => lower(e.schemaName))] : []),
    ...(has('charts') ? named(spec.charts, isDeclaredChart) : []),
    ...(has('forms') ? named(spec.forms) : []),
  ];
  const appId = (appJudged(opts.createdTables) || {}).id || null;
  const writesNavigation = existingAppSitemapIsWritten(spec, phases, opts.changedOnly);
  const app = has('app-shell') || (has('pages') && writesNavigation);
  const navigation = app && (!appId || writesNavigation) ? [...appWriteTables(spec), ...((spec.app && Array.isArray(spec.app.tables) && spec.app.tables) || []).filter((table) => typeof table === 'string')].map(lower) : [];
  return { tables: new Set(tables.filter(Boolean)), navigation: new Set(navigation), app, appId };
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
const whose = (f) => f.kind === 'view' || f.kind === 'chart';
const called = (f) => `${f.kind} "${f.name}"${f.was ? ` (published as "${f.was}")` : ''}`;
const onTables = (found, place) => [...new Set(found.filter((f) => f.kind !== 'dashboard').map((f) => f.table))].map((table) => place(table, listed(found.filter((f) => f.kind !== 'dashboard' && f.table === table).map(called))));

// One message for everything found, each name once, and one line that accepts it all. Another name in the spec is no way on: the change would be published all the same.
function unpublishedWords(found, before) {
  const forms = found.filter((f) => !whose(f));
  const others = found.filter(whose);
  const texts = [];
  const puts = (rows) => (rows.every((f) => f.maybe) ? 'may put' : 'would put');
  const stopped = (rows) => (before ? 'it stopped before it wrote anything' : `it stopped before that: nothing of ${listed([...new Set(rows.map((f) => (f.kind === 'dashboard' ? `dashboard "${f.name}"` : f.table)))])} was published by this run`);
  if (forms.length) {
    const where = [...onTables(forms, (table, names) => `${names} on ${table}`), ...forms.filter((f) => f.kind === 'dashboard').map(called)];
    texts.push(`${where.join('; ')} ${forms.length === 1 ? 'has' : 'have'} unpublished changes: saved, and not published. This build ${puts(forms)} them live, so ${stopped(forms)}. They may be your own, or what a build that stopped left: Dataverse does not say who saved a form or a dashboard. `
      + 'To go on, publish or undo them in Power Apps, and run the same command again.');
  }
  if (others.length) {
    const one = others.length === 1;
    texts.push(`${forms.length ? 'Also, ' : ''}another account saved ${one ? 'a change' : 'changes'} and did not publish ${one ? 'it' : 'them'}: ${onTables(others, (table, names) => `on ${table} ${names}`).join('; ')}. This build ${puts(others)} ${one ? 'it' : 'them'} live, so ${stopped(others)}. `
      + `To go on, ask that maker to publish or undo ${one ? 'it' : 'them'}, and run the same command again.`);
  }
  const names = (rows) => listed(rows.map((f) => `${f.kind} "${f.name}"`));
  const again = found.filter((f) => f.again);
  if (again.length) texts.push(`The approval given for ${names(again)} was for an earlier version: changed again since.`);
  const laidOut = found.filter((f) => f.laidOut);
  if (laidOut.length) texts.push(`The App Spec lays out ${names(laidOut)} itself, so this build also puts back the labels and the arrangement the App Spec gives ${laidOut.length === 1 ? 'it' : 'them'}, whatever you accept.`);
  const unversioned = found.filter((f) => !f.version);
  if (unversioned.length) texts.push(`Dataverse gave no version of ${names(unversioned)}, so ${unversioned.length === 1 ? 'that' : 'those'} cannot be accepted here.`);
  const flags = found.filter((f) => f.version).map(({ kind, id, version }) => authorizeFlag(`publish:${kind}:${id}@${version}`));
  const single = flags.length === 1 && !forms.length;
  return `${texts.join(' ')}${flags.length ? ` Or, once you have checked ${single ? 'the change' : 'the changes'}, accept ${single ? 'it' : 'them'} as ${single ? 'it is' : 'they are'} now with\n  ${flags.join(' ')}` : ''}`;
}


// Before the run's first write nothing was saved, so there is nothing to hold and no table to say was not published - unless an earlier attempt of this build wrote something, whose clean-up must not publish what
// was found.
const nothingWritten = (first, owed) => Boolean(first) && !owed.tables.size && !owed.carriedIn;
function unpublishedHalt({ found, phase, first, owed }) {
  const before = nothingWritten(first, owed);
  if (!before) {
    for (const f of found) {
      const label = `${f.kind} "${f.name}" ${whose(f) ? OTHERS_CHANGE : UNPUBLISHED_CHANGE}`;
      if (f.kind === 'dashboard') owed.barrier.blockScope({ type: 'dashboard', id: f.id }, label); else owed.barrier.block(f.table, label);
    }
  }
  const words = unpublishedWords(found, before);
  return found.every(whose) ? new BuildHalt(words, { phase, code: 'others-unpublished-work', recoverable: true, retry: RETRY.NEVER })
    : new BuildHalt(words, { phase, code: 'unpublished-form-changes', recoverable: true, retry: RETRY.NEVER });
}
function unreadHalt(error, phase, before = false) {
  return new BuildHalt(`what is saved and not published could not be read (${clipReason(errMsg(error))}), and this build puts such changes live, whoever saved them. So it stopped before ${before ? 'it wrote anything' : 'that'}. Run the same command again; if it says this again, this account may not read the forms, views and charts.`,
    { phase, code: 'unpublished-changes-unread', recoverable: true, ...retryFrom(error) });
}

/**
 * `look.first()`: everything this run is certain to put live, before its first write. `look(tables, phase)`, before a publish of tables it came to otherwise, and `look.beforeApp(id)`, before a publish of the
 * app that was not certain: a promise that resolves or stops the build, or nothing where there is nothing to wait for, so that the publish goes out in the turn it always did. `look.notes` keeps what this run writes on forms.
 */
function createOthersLook(callInputs, attemptState) {
  const { spec, opts, provision, has, publish } = callInputs;
  const { owed, featureCtx, bindingGroups } = attemptState;
  const client = () => requestClientOf(provision);
  const builds = (phase, row) => require('./others-pending.js').pendingIsTheBuilds({ ...row, spec, client: client(), makerSdk: callInputs.ports.makerSdk, env: opts.env, language: opts.preResolvedLanguageCode || opts.languageCode,
    destructive: featureCtx.authorizedDestructive, labels: (view) => viewLabelsNow(spec, provision, view, phase) }).catch(() => false); // what cannot be compared is somebody's change
  const entriesOf = ({ kind, table, name }) => (Array.isArray(spec[KINDS[kind].list]) ? spec[KINDS[kind].list] : []).filter((item) => item && typeof item.name === 'string' && keyOf(item.entity, item.name).toLowerCase() === keyOf(table, name).toLowerCase());
  const forms = createFormsJudge(callInputs, attemptState);
  const approved = changesApproved(opts.createdTables);
  const made = (table) => opts.createdTables instanceof Set && opts.createdTables.has(table);
  const publishedBefore = (row) => { const flag = featureCtx.authorizedAdoption; return Boolean(flag) && typeof flag !== 'boolean' && [...flag].some((key) => String(key).startsWith(`${approvalKey(APPROVAL, row.id)}@`)); };

  let list = null; // the read of the lists, asked for once; one that failed is asked again
  let answered = false; // whether it was answered
  let open = []; // the rows of the lists not judged yet
  const settled = new Set(); // those of them left to their own settlement, which is asked again only before a publish of the data model
  const load = () => (list = list || savedNotPublished(client()).then((rows) => { open = rows.filter((row) => !approved.has(row.id)); answered = true; }, (error) => { list = null; throw error; }));
  let said = false; // what could not be told is said once for the run
  const say = (words) => { if (!said && typeof opts.warn === 'function') opts.warn(words); said = true; };

  async function judge(row, phase, caller, unnamed) {
    const done = () => { open = open.filter((one) => one !== row); return null; };
    if (row.version && isApproved(featureCtx.authorizedAdoption, APPROVAL, `${row.id}@${row.version}`)) { approved.add(row.id); return done(); }
    const more = publishedBefore(row) ? { again: true } : {};
    if (!whose(row)) {
      const change = await forms.judge(row, phase);
      if (change === 'settled') { settled.add(row); return null; }
      return change ? { ...row, ...change, ...more } : done();
    }
    if (caller && row.by === caller) return done();
    // An answer that names no account, as an account with few rights may get it, says nothing about whose change it is.
    if (!caller || !row.by) { unnamed.push(`${row.kind} "${row.name}" on ${row.table}`); return done(); }
    const entries = entriesOf(row);
    let was;
    // Two entries of one name are two views, and which this row is cannot be told here; a row that cannot be read or compared is somebody's change.
    if (entries.length < 2) {
      const layers = await bothLayers(client(), KINDS[row.kind], row.id).catch(() => null);
      const words = layers && await publishedWords(client(), row, layers.saved).catch(() => null);
      if (words && await builds(phase, { kind: row.kind, item: entries[0] || null, saved: layers.saved, published: { ...layers.published, ...words } })) return done();
      if (layers && layers.published.name !== layers.saved.name) was = layers.published.name;
    }
    return { ...row, ...(was ? { was } : {}), ...more };
  }
  async function ask(rows, phase, first = false) {
    const caller = rows.some(whose) ? await callerOf(opts) : null;
    const unnamed = [];
    const place = ({ kind, table, name }) => [['form', 'dashboard', 'view', 'chart'].indexOf(kind), table, name];
    const before = (a, b) => { const at = a.findIndex((part, i) => part !== b[i]); return at < 0 ? 0 : a[at] < b[at] ? -1 : 1; };
    const found = (await mapLimit(rows, 4, (row) => judge(row, phase, caller, unnamed))).filter(Boolean).sort((a, b) => before(place(a), place(b)));
    if (unnamed.length) say(`could not tell who saved ${listed(unnamed.slice(0, 6))}${unnamed.length > 6 ? ` and ${unnamed.length - 6} more` : ''} and did not publish ${unnamed.length === 1 ? 'it' : 'them'}; the build goes on, and what it publishes includes ${unnamed.length === 1 ? 'that change' : 'those changes'}.`);
    if (found.length) throw unpublishedHalt({ found, phase, first, owed });
  }

  // The dashboards of `rows` the spec names, as the dashboards step finds them (dashboards.js): by the id a managed group is bound to or the spec pins, else by the published name, which the list does not say.
  // The app may not hold them yet.
  async function ofSpec(rows) {
    const wanted = has('dashboards') ? (spec.dashboards || []).filter((d) => d && d.name).map((d) => {
      const store = isDeclaredDashboardOn(d) && bindingGroups && bindingGroups.store;
      let group = null;
      try { group = store ? store.readGroup('dashboard', dashboardKey(d)) : null; } catch { /* that step refuses a group it cannot read */ }
      return { name: dashboardNameKey(d.name), ids: [d.dashboardId, ...(group ? [group.committed, group.pending] : []).map((one) => one && one.root && one.root.id)].filter(Boolean).map(lower) };
    }) : [];
    const is = (row, name) => wanted.some((d) => d.ids.includes(row.id) || d.name === dashboardNameKey(row.name) || d.name === name);
    if (!wanted.length || rows.every((row) => is(row))) return wanted.length ? rows : [];
    const names = new Map((await collectionRows(client(), '/systemforms?$select=formid,name&$filter=type eq 0', 'the dashboards')).map((row) => [lower(row.formid), dashboardNameKey(String(row.name))]));
    return rows.filter((row) => is(row, names.get(row.id)));
  }
  // The listed rows that go live with the run: those on `tables` and in the `navigation`, and what the app holds. `maybe`: a build without --publish publishes the app and not each of its tables (goes-live.js).
  async function goingLive({ tables, navigation, appId }) {
    const sure = open.filter((row) => row.kind !== 'dashboard' && !made(row.table) && (tables.has(row.table) || navigation.has(row.table)));
    for (const row of sure) if (!publish && !tables.has(row.table)) row.maybe = true;
    const caller = await callerOf(opts);
    // The maker's own are never asked about, so where they belong is not read.
    const rest = open.filter((row) => !sure.includes(row) && !made(row.table) && !(caller && row.by === caller));
    const stands = appId && rest.length ? await scopeOf(client(), appId, rest) : () => null;
    for (const row of rest) if (stands(row) === 'table' && !publish) row.maybe = true;
    const boards = rest.filter((row) => row.kind === 'dashboard' && !stands(row));
    return [...sure, ...rest.filter(stands), ...(boards.length ? await ofSpec(boards) : [])];
  }
  let appAsked = false;
  async function first() {
    const { tables, navigation, app, appId } = certainTables(callInputs);
    if (!tables.size && !app) return;
    let rows;
    try { await load(); rows = open.length ? await goingLive({ tables, navigation, appId: app ? appId : null }) : []; } catch (error) { throw unreadHalt(error, 'solution', nothingWritten(true, owed)); }
    appAsked = app;
    await ask(rows, 'solution', true);
  }
  async function beforeApp(appId) {
    if (appAsked) return;
    let rows;
    try { await load(); rows = open.length ? await goingLive({ tables: new Set(), navigation: new Set(), appId }) : []; } catch (error) { throw unreadHalt(error, 'app-shell'); }
    appAsked = true;
    await ask(rows, 'app-shell');
  }
  const asked = new Map(); // table -> its look
  const look = (tables, phase = 'views') => {
    const mine = [...new Set(tables.map(lower))].filter((table) => !made(table) && !attemptState.createdTables.has(table));
    const waiting = (row) => row.kind !== 'dashboard' && mine.includes(row.table) && (phase === 'data-model' || !settled.has(row));
    if (!mine.length || (answered && !open.some(waiting) && !mine.some((table) => asked.has(table)))) return undefined;
    const fresh = mine.filter((table) => !asked.has(table));
    if (fresh.length) {
      const answer = load().catch((error) => { for (const table of fresh) owed.barrier.block(table, `what is saved on ${table} and not published could not be read`); throw unreadHalt(error, phase); })
        .then(() => ask(open.filter((row) => waiting(row) && fresh.includes(row.table)), phase)).then(() => { for (const table of fresh) asked.delete(table); });
      answer.catch(() => {}); // told to each caller that waits for it, below
      for (const table of fresh) asked.set(table, answer);
    }
    return Promise.all([...new Set(mine.map((table) => asked.get(table)))]).then(() => undefined);
  };
  return Object.assign(look, { first, beforeApp, notes: forms.notes });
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

module.exports = { createOthersLook, createOthersRows, othersRowHalt, waysOn, keyOf };
