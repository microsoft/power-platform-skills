'use strict';
// Forms saved and not published, looked for before a build writes anything.
//
// A table's publish ships everything saved on it. So a build used to put live, without a word, a form change somebody had saved and not finished: one of a form the spec does not name as
// well, and a new name, a description or a deactivation too. The platform names no account for a saved form (a view and a chart have one: others-work.js), so this says "unpublished
// changes" and no more: they may be the maker's own.
//
// ONE request, before the first write of a run that is certain to publish a table (else before its first publish), lists the forms saved and not published:
//   GET /systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=formid,name,type,objecttypecode&$filter=componentstate eq 1
//   { "value": [ { "formid": "11111111-...", "name": "Order", "type": 2, "objecttypecode": "contoso_order" } ] }
// It names no table: a name the environment does not hold yet makes the service refuse the whole read, and the list is short, since a publish empties it. With no such form on what this
// run publishes, nothing more is read. Otherwise each is read in both layers and its form XML, name, description and activation state are compared: a change undone by hand is still
// listed, and a published read can for a moment answer what was there before, so the list decides who is looked at and the comparison whether there is a change at all.
//
// WHAT PUTS A FORM LIVE, as measured in an environment: the publish of its table, and nothing else. A publish that names only the app puts neither a form nor a dashboard of it live. A
// publish that names ONE dashboard puts the saved changes of EVERY dashboard live, of the app or not. So a dashboard is looked at only by a build that publishes one: a changed one of the
// spec stops it like a form; the others are named in one warning before that publish. The list cannot tell a change from one that was undone, so the warning names all it holds.
//
// No stop, then: a form whose two layers say the same; one that says what this build's own earlier run sent for it (state/form-writes.js); one whose approval was given
// (`--authorize publish:form:<id>`); and one that was never published, which has no live version to replace. A form with `reconcile: "declared"` is judged by its own settlement, but
// only where that comes before any publish of its table and covers the change: the form is bound in the managed store, this run settles the spec's forms, and its tables are published
// after them. Else - a definition published by the data model, a first build over somebody's form, a deactivation, which no settlement compares - it is looked at like any other.
// What cannot be read or compared is a change. A list that cannot be read stops nothing: it is said once.
// A save made after the list was read is not seen, and neither is one between the build's own version check and its write: the service offers no condition for a saved form.
const { appWriteTables, clipReason } = require('../../managed/table-publish.js');
const { collectionRows } = require('../../managed/app-components.js');
const { comparableSavedFormXml } = require('../../managed/formxml-layers.js');
const { requestClientOf } = require('../../transport/dataverse-requests.js');
const { withMemorySdk } = require('../../transport/memory-sdk.js');
const { appJudged } = require('../../transport/write-outcome.js');
const { refusal, serviceFailure } = require('../../transport/retry-policy.js');
const { isApproved } = require('../../contract/declared-reconcile.js');
const { isDeclaredFormOn } = require('../../contract/form-order.js');
const { FORM_TYPE_CODE, dashboardNameKey } = require('../../contract/app-spec.js');
const { dashboardKey } = require('../../contract/dashboard-reconcile.js');
const { formLayoutKey } = require('../../contract/form-layout-reconcile.js');
const { authorizeFlag } = require('../../contract/cli-failure.js');
const { odataGuid } = require('../../contract/odata-guid.js');
const { canonicalJson } = require('../../contract/canonical.js');
const { mapLimit } = require('../../support/map-limit.js');
const { errMsg } = require('../../support/err-msg.js');
const { unconfirmedWork } = require('../../support/unsynced-edits.js');
const { familiesOf } = require('../../support/sdk-families.js');
const { UNPUBLISHED_CHANGE } = require('../../support/publication-withheld-text.js');
const { isDeclaredDashboardOn } = require('./common.js');
const { existingAppSitemapIsWritten } = require('./page-checks.js');

const lower = (value) => String(value === undefined || value === null ? '' : value).replace(/[{}]/g, '').trim().toLowerCase();
const DASHBOARD = 0;
const NAMED = 10; // dashboards a warning names
const SAVED = '/systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=formid,name,type,objecttypecode&$filter=componentstate eq 1';
const ROW = '$select=formid,name,description,formxml,formactivationstate,type,objecttypecode,componentstate';
const APPROVAL = 'unpublished'; // the family `publish:form:<id>` and its like are kept under (contract/reconcile-common.js)

// Both layers of one form, or null when it was never published or has been published since the list was read.
async function layersOf(client, id) {
  const read = async (path, absent) => {
    const answer = await client.get(path);
    if (absent && answer && answer.status === 404) return null;
    if (!answer || !(answer.status >= 200 && answer.status < 300) || lower(Object(answer.body).formid) !== id || typeof answer.body.formxml !== 'string') throw serviceFailure(`HTTP ${answer && answer.status}`, { status: answer && answer.status });
    return answer.body;
  };
  const [saved, published] = await Promise.all([read(`/systemforms(${odataGuid(id)})/Microsoft.Dynamics.CRM.RetrieveUnpublished()?${ROW}`), read(`/systemforms(${odataGuid(id)})?${ROW}`, true)]);
  return published && Number(saved.componentstate) !== 0 ? { saved, published } : null;
}

// The saved row's form XML is compared without the captions a published read never carries: those of a second language (managed/formxml-layers.js).
const said = (value) => (value === undefined || value === null ? '' : String(value)); // the service answers null for an empty description
const sameForm = (saved, other) => saved.name === other.name && said(saved.description) === said(other.description) && String(saved.formactivationstate) === String(other.formactivationstate)
  && (saved.formxml === other.formxml || comparableSavedFormXml(saved.formxml, other.formxml) === other.formxml);

// A form as the SDK lays it out, its XML attributes in one order: it keeps those it has no place for as `a: [[name, value], ...]`, in the order of the text, which says nothing.
const isAttribute = (one) => Array.isArray(one) && one.length === 2 && one.every((part) => typeof part === 'string');
function anyOrder(part, key) {
  if (Array.isArray(part)) return key === 'a' && part.every(isAttribute) ? [...part].sort(([a], [b]) => (a < b ? -1 : 1)) : part.map((one) => anyOrder(one));
  return part && typeof part === 'object' ? Object.fromEntries(Object.entries(part).map(([name, value]) => [name, anyOrder(value, name)])) : part;
}

// Whether the saved form is what a build of this workspace sent (`sends`, the last two). The service answers form XML in words of its own (other attributes, another order), so the two are laid out as
// the SDK lays a form out, in memory, and those are compared. What the build did not send has to be as it is published.
async function sentByUs({ saved, published }, sends, { makerSdk: { load }, env, language }) {
  const wanted = sends.map((sent) => ({ ...published, ...sent })).filter((row) => row.name === saved.name && said(row.description) === said(saved.description) && String(row.formactivationstate) === String(saved.formactivationstate));
  if (!wanted.length) return false;
  const laidOut = (row) => withMemorySdk(load().createMakerSdk, { instanceUrl: env, language,
    httpClient: { get: async () => ({ status: 200, headers: {}, body: { ...row, '@odata.etag': 'W/"1"' } }) } }, async (sdk) => {
    const kind = Number(saved.type) === DASHBOARD ? 'dashboard' : 'form';
    await familiesOf(sdk).session.fetchArtifact(kind, lower(saved.formid));
    const form = await familiesOf(sdk).session.getArtifact(kind, lower(saved.formid));
    if (!form || !Object.values(form).some((part) => Array.isArray(part))) throw refusal('the form cannot be laid out');
    return canonicalJson(anyOrder(form));
  });
  const now = await laidOut(saved);
  for (const row of wanted) if (row.formxml === saved.formxml || await laidOut({ ...saved, formxml: row.formxml }) === now) return true;
  return false;
}

/**
 * The tables this run is certain to publish, as far as they are known without a request: `written` (others-work.js writtenTables) and, with --publish and the app step, those of the navigation it writes to
 * the app, whose forms go in with them. `appId`: the app that is there, whose own tables are published before it too (run-publish-app.js publishTablesBeforeApp); null when this run publishes none.
 */
function certainTables({ spec, opts, has, phases, publish }, written) {
  const tables = new Set(written);
  if (!publish || !has('app-shell')) return { tables, appId: null };
  const appId = (appJudged(opts.createdTables) || {}).id || null;
  const mainForms = Object.fromEntries(Object.entries((spec.app && spec.app.mainForms) || {}).map(([table, list]) => [table.toLowerCase(), list]));
  if (!appId || existingAppSitemapIsWritten(spec, phases, opts.changedOnly)) for (const table of appWriteTables(spec, mainForms)) tables.add(table);
  return { tables, appId };
}

/**
 * The run's forms saved and not published: `first()` answers the changes on what this run is certain to publish, and asks nothing when that is nothing (a data stage);
 * `on(tables, phase)` those on tables it comes to publish besides, from the same list; `dashboards(id)` those of the spec's other dashboards, right before the publish of `id`.
 */
function createFormsLook(callInputs, attemptState) {
  const { spec, opts, provision, has, publish, ports } = callInputs;
  const { featureCtx, owed, result, bindingGroups } = attemptState;
  const client = () => requestClientOf(provision);
  const notes = ports.formWrites && ports.formWrites.open({ workspaceDir: ports.leases.workspaceOf(opts), environment: opts.env, app: require('../../contract/app-unique-name.js').appUniqueName(spec) });
  // The spec's dashboards as the dashboards step finds them (dashboards.js): by the id a managed group is bound to or the spec pins, which a new name does not change, else by the published name. All are
  // known from the start: which of them the step has come to so far depends on their order in the spec, and a publish of the first puts a change of the last live.
  let identities = null;
  const specDashboards = () => (identities = identities || (spec.dashboards || []).filter((d) => d && d.name).map((d) => {
    const store = isDeclaredDashboardOn(d) && bindingGroups && bindingGroups.store;
    let group = null;
    try { group = store ? store.readGroup('dashboard', dashboardKey(d)) : null; } catch { /* that step refuses a group it cannot read */ }
    return { name: dashboardNameKey(d.name), ids: [d.dashboardId, ...(group ? [group.committed, group.pending] : []).map((one) => one && one.root && one.root.id)].filter(Boolean).map(lower) };
  }));
  // `published`: the published names by id, where they were read; the list has only the saved one.
  const isSpecDashboard = (row, published = new Map()) => specDashboards().some(({ name, ids }) => ids.includes(row.id) || name === dashboardNameKey(row.name) || name === published.get(row.id));
  let names = null; // the read of every dashboard's published name, asked for once; one that failed is asked again
  const publishedNames = () => (names = names || collectionRows(client(), '/systemforms?$select=formid,name&$filter=type eq 0', 'the dashboards').then((rows) => new Map(rows.map((row) => [lower(row.formid), dashboardNameKey(String(row.name))])), (error) => { names = null; throw error; }));
  const made = () => (opts.createdTables instanceof Set ? opts.createdTables : new Set());
  const isDashboard = (row) => row.kind === 'dashboard' && row.table === 'none';
  let list = null; // the read of the list, asked for once
  let open = []; // the forms of the list not judged yet
  const load = () => (list = list || read());
  async function read() {
    let rows;
    try { rows = await collectionRows(client(), SAVED, 'the saved forms'); } catch (error) {
      if (typeof opts.warn === 'function') opts.warn(`could not check whether forms and dashboards have unpublished changes (${clipReason(errMsg(error))}); the build goes on, and a publish of their tables, or of a dashboard, also publishes such changes.`);
      return;
    }
    open = rows.map((row) => ({ kind: Number(row.type) === DASHBOARD ? 'dashboard' : 'form', id: lower(row.formid), name: String(row.name), table: lower(row.objecttypecode) })).filter((row) => !made().has(row.table));
  }

  // The forms a managed group of a declaration of this spec is bound to, whose settlement stops at a saved change it did not make (managed/managed-feature-contract.js publishManagedScope).
  const bound = () => {
    const declared = new Set((spec.forms || []).filter(isDeclaredFormOn).map(formLayoutKey));
    const store = declared.size && bindingGroups && bindingGroups.store;
    return new Set(store ? store.snapshot().units().filter((unit) => !unit.invalid && unit.family === 'form' && declared.has(unit.key) && unit.group && unit.group.root).map((unit) => lower(unit.group.root.id)) : []);
  };
  // Whether this is the form an earlier build was stopped while it created, and the forms step of this run takes up again: it checks the form against what was sent before it changes or publishes
  // anything, and says what to copy and delete when they differ (run-form-reconcile.js takeInterruptedCreate). Only the form that step finds: by its pinned id, or by its name, which it reads published.
  const resumedCreate = async ({ id, table }, { saved, published }) => {
    const finds = (form) => lower(form.entity) === table && lower(form.name) === lower(published.name) && lower(saved.name) === lower(published.name)
      && FORM_TYPE_CODE[form.formType || 'Main'] === Number(saved.type) && (!form.formId || lower(form.formId) === id) && !isDeclaredFormOn(form);
    if (opts.changedOnly || !(spec.forms || []).some((form) => form && finds(form))) return false;
    try { return !!(await unconfirmedWork(provision, 'form', id)).draft; } catch { return true; } // a copy nobody can read stops that step too
  };
  // Whether that settlement comes before any publish of the table: not of the data model's own, and not where each step publishes what it saved (no publish phase).
  const settlesFirst = (phase) => phase !== 'data-model' && has('forms') && has('publish') && publish;

  async function judge(rows, phase) {
    const settles = rows.length && settlesFirst(phase);
    const settled = settles ? bound() : new Set();
    const found = await mapLimit(rows, 4, async (row) => {
      const done = () => { open = open.filter((one) => one !== row); return null; };
      if (isApproved(featureCtx.authorizedAdoption, APPROVAL, row.id)) return done();
      try {
        const layers = await layersOf(client(), row.id);
        if (!layers || sameForm(layers.saved, layers.published)) return done();
        // It stays on the list: a publish of its table before its settlement asks again.
        if (settles && String(layers.saved.formactivationstate) === String(layers.published.formactivationstate) && (settled.has(row.id) || await resumedCreate(row, layers))) return null;
        const sends = notes ? notes.of(row.id) : [];
        if (sends.length && await sentByUs(layers, sends, { makerSdk: ports.makerSdk, env: opts.env, language: opts.preResolvedLanguageCode || opts.languageCode }).catch(() => false)) return done();
        const was = layers.published.name;
        return { ...row, ...(was !== layers.saved.name ? { was } : {}) };
      } catch { return row; }
    });
    return found.filter(Boolean);
  }
  // Whether this run makes a dashboard of the spec, and so publishes one: asked only when one of the spec's has unpublished changes. Not known: it does not stop here but before that publish.
  async function makesDashboard() {
    try {
      const there = await publishedNames();
      return specDashboards().some(({ name, ids }) => !ids.some((id) => there.has(id)) && ![...there.values()].includes(name));
    } catch { return false; }
  }

  return {
    notes,
    async first(written) {
      if (!written.length && !(publish && has('app-shell'))) return [];
      await load();
      if (!open.length) return [];
      const { tables: sure, appId } = certainTables(callInputs, written);
      const ours = open.filter((row) => sure.has(row.table));
      const perhaps = open.filter((row) => !sure.has(row.table) && !isDashboard(row));
      if (appId && perhaps.length) {
        const held = await attemptState.appHoldings(appId);
        // An app that cannot be read is published without those tables (the build says so then).
        if (held.ok) ours.push(...perhaps.filter((row) => held.tables.has(row.table)));
      }
      const boards = has('dashboards') ? open.filter(isDashboard) : [];
      if (boards.some((row) => isSpecDashboard(row)) && await makesDashboard()) { const published = await publishedNames(); ours.push(...boards.filter((row) => isSpecDashboard(row, published))); }
      return judge(ours, 'solution');
    },
    async on(tables, phase) {
      await load();
      const wanted = new Set(tables.map(lower));
      return judge(open.filter((row) => wanted.has(row.table) && !made().has(row.table)), phase);
    },
    async dashboards(id) {
      await load();
      const others = open.filter((row) => isDashboard(row) && row.id !== lower(id));
      const known = new Set(Object.values(result.created.dashboards || {}).map(lower));
      // A new name that is not published hides one the spec finds by its published name.
      let unread = null;
      const published = others.every((row) => known.has(row.id) || isSpecDashboard(row)) ? undefined : await publishedNames().catch((error) => { unread = clipReason(errMsg(error)); });
      const mine = others.filter((row) => known.has(row.id) || isSpecDashboard(row, published));
      const found = await judge(mine, 'dashboards');
      if (found.length) return found;
      // Not read is no proof that the others are none of the spec's: a change left in one stops as one of the spec's does.
      if (unread !== null) return (await judge(others.filter((row) => !mine.includes(row)), 'dashboards')).map((row) => ({ ...row, unread }));
      const unasked = others.filter((row) => !mine.includes(row)).map((row) => `"${row.name}"`);
      if (unasked.length && typeof opts.warn === 'function') opts.warn(`Dataverse publishes every dashboard of the environment when one is published, so publishing this build's dashboard also publishes what is saved and not published in ${unasked.slice(0, NAMED).join(', ')}${unasked.length > NAMED ? ` and ${unasked.length - NAMED} more` : ''}.`);
      open = open.filter((row) => !others.includes(row)); // said once
      return [];
    },
    hold(found) {
      for (const { kind, id, name, table } of found) {
        const label = `${kind} "${name}" ${UNPUBLISHED_CHANGE}`;
        if (kind === 'dashboard' && table === 'none') owed.barrier.blockScope({ type: 'dashboard', id }, label); else owed.barrier.block(table, label);
      }
    },
  };
}

const listed = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);
// What the maker reads, without the ways on: others-work.js says those once for everything found.
function formsWords(found, { before = false } = {}) {
  const tables = [...new Set(found.filter((f) => f.table !== 'none').map((f) => f.table))];
  const called = (f) => `${f.kind} "${f.name}"${f.was ? ` (published as "${f.was}")` : ''}`;
  const where = [...tables.map((table) => `${listed(found.filter((f) => f.table === table).map(called))} on ${table}`), ...found.filter((f) => f.table === 'none').map(called)];
  const published = [...tables, ...(found.some((f) => f.table === 'none') ? ['a dashboard'] : [])];
  const unread = found.find((f) => f.unread);
  return `${where.join('; ')} ${found.length === 1 ? 'has' : 'have'} unpublished changes: saved, and not published. This build publishes ${listed(published)}, which would put them live, so it stopped before ${before ? 'it wrote anything' : 'that'}. ${published.includes('a dashboard') ? 'Dataverse publishes every dashboard when one is published. ' : ''}`
    + 'They may be your own, or what a build that stopped left: Power Apps does not say who saved a form.'
    + (unread ? ` Whether ${found.length === 1 ? 'this dashboard is' : 'these dashboards are'} of the App Spec is not known, because the names of the dashboards could not be read (${unread.unread}). If ${found.length === 1 ? 'it is' : 'they are'} not, running the same command again is enough.` : '');
}
const formFlag = ({ kind, id }) => authorizeFlag(`publish:${kind}:${id}`);

module.exports = { createFormsLook, certainTables, formsWords, formFlag, APPROVAL };