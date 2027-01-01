'use strict';
// Forms saved and not published, looked for before a build writes anything.
//
// A table's publish ships everything saved on it, and so does an app's of the forms it holds. So a build used to put live, without a word, a form change somebody had saved and not
// finished: one of a form the spec does not name as well, and a new name or a deactivation too. The platform names no account for a saved form (a view and a chart have one:
// others-work.js), so this says "unpublished changes" and no more: they may be the maker's own.
//
// ONE request, before the first write of a run that is certain to publish something (else before its first publish), lists the forms saved and not published:
//   GET /systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=formid,name,type,objecttypecode&$filter=componentstate eq 1
//   { "value": [ { "formid": "11111111-...", "name": "Order", "type": 2, "objecttypecode": "contoso_order", "@odata.etag": "W/\"1234567\"" } ] }
// It names no table: a name the environment does not hold yet makes the service refuse the whole read, and the list is short, since a publish empties it. With no such form on what this
// run publishes, nothing more is read. Otherwise each is read in both layers and its form XML, name and activation state are compared: a change undone by hand is still listed, and a
// published read can for a moment answer what was there before, so the list decides who is looked at and the comparison whether there is a change at all.
//
// No stop, then: a form whose two layers say the same; one this build's own earlier run wrote and did not publish (state/form-writes.js); one whose approval was given
// (`--authorize publish:form:<id>`); one that was never published, which has no live version to replace; and a form or dashboard the spec declares, whose own reconcile has judged
// another's change all along. What cannot be read or compared is a change. A list that cannot be read stops nothing: it is said once.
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
const { dashboardNameKey, FORM_TYPE_CODE } = require('../../contract/app-spec.js');
const { authorizeFlag } = require('../../contract/cli-failure.js');
const { odataGuid } = require('../../contract/odata-guid.js');
const { canonicalJson } = require('../../contract/canonical.js');
const { mapLimit } = require('../../support/map-limit.js');
const { errMsg } = require('../../support/err-msg.js');
const { UNPUBLISHED_CHANGE } = require('../../support/publication-withheld-text.js');
const { existingAppSitemapIsWritten } = require('./page-checks.js');

const lower = (value) => String(value === undefined || value === null ? '' : value).replace(/[{}]/g, '').trim().toLowerCase();
const DASHBOARD = 0;
const SAVED = '/systemforms/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=formid,name,type,objecttypecode&$filter=componentstate eq 1';
const ROW = '$select=formid,name,formxml,formactivationstate,type,objecttypecode,componentstate';
const APPROVAL = 'unpublished'; // the family `publish:form:<id>` and its like are kept under (contract/reconcile-common.js)
const versionOf = (tag) => (/^(?:W\/)?"?(\d+)"?$/.exec(String(tag)) || [])[1] || null;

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
const sameForm = (saved, other) => saved.name === other.name && String(saved.formactivationstate) === String(other.formactivationstate)
  && (saved.formxml === other.formxml || comparableSavedFormXml(saved.formxml, other.formxml) === other.formxml);

// Whether the saved form is what a build of this workspace sent last. The service answers form XML in words of its own (other attributes, another order), so the two are laid out as
// the SDK lays a form out, in memory, and those are compared. What the build did not send has to be as it is published.
async function sentByUs({ saved, published }, notes, { makerSdk: { load }, env, language }) {
  const wanted = notes.sent.map((sent) => ({ ...published, ...sent })).filter((row) => row.name === saved.name && String(row.formactivationstate) === String(saved.formactivationstate));
  if (!wanted.length) return false;
  const laidOut = (row) => withMemorySdk(load().createMakerSdk, { instanceUrl: env, language,
    httpClient: { get: async () => ({ status: 200, headers: {}, body: { ...row, '@odata.etag': 'W/"1"' } }) } }, async (sdk) => {
    await sdk.fetchArtifact('form', lower(saved.formid));
    const form = await sdk.getArtifact('form', lower(saved.formid));
    if (!form || !Array.isArray(form.tabs)) throw refusal('the form cannot be laid out');
    return canonicalJson(form);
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
 * `on(tables)` those on tables it comes to publish besides, from the same list. Each form is judged once.
 */
function createFormsLook(callInputs, attemptState) {
  const { spec, opts, provision, has, publish, ports } = callInputs;
  const { featureCtx, owed } = attemptState;
  const notes = ports.formWrites && ports.formWrites.open({ workspaceDir: ports.leases.workspaceOf(opts), environment: opts.env, app: require('../../contract/app-unique-name.js').appUniqueName(spec) });
  const formKey = (table, type, name) => `${lower(table)}|${type}|${lower(name)}`;
  const declaredForms = new Set((spec.forms || []).filter(isDeclaredFormOn).map((f) => formKey(f.entity, FORM_TYPE_CODE[f.formType || 'Main'], f.name)));
  const declaredDashboards = new Set((spec.dashboards || []).filter((d) => d && d.reconcile === 'declared').map((d) => dashboardNameKey(d.name)));
  const dashboards = new Set((spec.dashboards || []).filter((d) => d && d.reconcile !== 'declared').map((d) => dashboardNameKey(d.name)));
  const made = () => (opts.createdTables instanceof Set ? opts.createdTables : new Set());
  let list = null; // the read of the list, asked for once
  let open = []; // the forms of the list not judged yet
  const load = () => (list = list || read());
  async function read() {
    let rows;
    try { rows = await collectionRows(requestClientOf(provision), SAVED, 'the saved forms'); } catch (error) {
      if (typeof opts.warn === 'function') opts.warn(`could not check whether forms have unpublished changes (${clipReason(errMsg(error))}); the build goes on, and a publish of their tables also publishes such changes.`);
      return;
    }
    const all = rows.map((row) => ({ kind: Number(row.type) === DASHBOARD ? 'dashboard' : 'form', id: lower(row.formid), name: String(row.name), type: Number(row.type), table: lower(row.objecttypecode), version: versionOf(row['@odata.etag']) }));
    if (notes) notes.keep(new Set(all.map(({ id }) => id)));
    open = all.filter((row) => (row.kind === 'dashboard' && row.table === 'none' ? !declaredDashboards.has(dashboardNameKey(row.name)) : !declaredForms.has(formKey(row.table, row.type, row.name)) && !made().has(row.table)));
  }

  async function judge(rows) {
    const taken = new Set(rows);
    open = open.filter((row) => !taken.has(row));
    const found = await mapLimit(rows.filter(({ id }) => !isApproved(featureCtx.authorizedAdoption, APPROVAL, id)), 4, async (row) => {
      const known = notes && notes.of(row.id);
      if (known && known.saved && versionOf(known.saved) === row.version) return null;
      try {
        const layers = await layersOf(requestClientOf(provision), row.id);
        if (!layers || sameForm(layers.saved, layers.published)) return null;
        if (known && await sentByUs(layers, known, { makerSdk: ports.makerSdk, env: opts.env, language: opts.preResolvedLanguageCode || opts.languageCode }).catch(() => false)) return null;
        const was = layers.published.name;
        return { ...row, ...(was !== layers.saved.name ? { was } : {}) };
      } catch { return row; }
    });
    return found.filter(Boolean);
  }

  return {
    notes,
    async first(written) {
      if (!written.length && !(publish && has('app-shell'))) return [];
      await load();
      if (!open.length) return [];
      const { tables: sure, appId } = certainTables(callInputs, written);
      const ours = open.filter((row) => sure.has(row.table));
      const perhaps = open.filter((row) => !sure.has(row.table) && (row.table !== 'none' || dashboards.has(dashboardNameKey(row.name))));
      if (appId && perhaps.length) {
        const held = await attemptState.appHoldings(appId);
        // An app that cannot be read is published without those tables (the build says so then).
        if (held.ok) ours.push(...perhaps.filter((row) => (row.table === 'none' ? held.formIds.has(row.id) : held.tables.has(row.table))));
      }
      return judge(ours);
    },
    async on(tables) {
      await load();
      const wanted = new Set(tables.map(lower));
      return judge(open.filter((row) => wanted.has(row.table) && !made().has(row.table)));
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
  const published = [...tables, ...(found.some((f) => f.table === 'none') ? ['the app'] : [])];
  return `${where.join('; ')} ${found.length === 1 ? 'has' : 'have'} unpublished changes: saved, and not published. This build publishes ${listed(published)}, which would put them live, so it stopped before ${before ? 'it wrote anything' : 'that'}. `
    + 'They may be your own, or what a build that stopped left: Power Apps does not say who saved a form.';
}
const formFlag = ({ kind, id }) => authorizeFlag(`publish:${kind}:${id}`);

module.exports = { createFormsLook, certainTables, formsWords, formFlag, APPROVAL };