'use strict';
// Whether a change another account saved on a view or chart and did not publish is one this build may put live unasked, because nothing in it is that account's own:
//   - nothing is pending: what is saved is what is published (the maker undid the change, which leaves the row marked as changed), or
//   - it is what THIS build would write into the published row: a build of a co-maker that saved it and stopped before its publish, which this build finishes, as a team taking
//     turns does all day.
// THE BUILD ITSELF SAYS WHAT IT WOULD WRITE. A description of its edits kept here could only differ from them: it once compared a filter by the spec's own option numbers where the
// views step takes the environment's, and passed a width no build writes. So the published row is handed to the build's own steps - the functions the views and charts steps edit an
// existing row with - on an SDK of its own, in memory, whose requests for that row are answered here and whose one write is kept and not sent. The published row with that
// write laid over it is compared with the saved one, member by member, so that a part nobody thought of cannot pass unseen. Whatever does not come out the same, cannot be read, or
// that the steps refuse, is no proof, and the build stops as it did.
// So an existing view's or chart's parts that a plain build never writes (a view's filters and sort, a chart's query and type) may not differ at all, though they were the spec's.
// Asked only of a row that was found changed (others-work.js), which is read whole in each layer first. A declared view that filters on an option's label costs the read of
// that column's options, as in the views step; where they are not known, it is no proof.
const { viewDef, resolveFilterValue, primaryNameOf } = require('../../features/views/view-def.js');
const { chartDef, chartDescriptionEdit, viewReconcileEdits } = require('./view-defs.js');
const { isDeclaredView, planViewReconcile, applyViewReconcile } = require('../../managed/view-reconcile.js');
const { isDeclaredChart, planChartReconcile, applyChartReconcile } = require('../../managed/chart-reconcile.js');
const { pushIfChanged } = require('../../contract/declared-reconcile.js');
const { readOnlyHttpClient } = require('../../support/readonly-operations.js');
const { familiesOf } = require('../../support/sdk-families.js');
const { withMemorySdk } = require('../../transport/memory-sdk.js');
const { readXmlElements } = require('../../codec/strict-xml.js');
const { canonicalJson } = require('../../contract/canonical.js');

const MAX_DEPTH = 32;
// What a save moves by itself, and `layoutjson`, which the platform writes from `layoutxml`. A member with an `@` is an annotation of another.
const MOVES_BY_ITSELF = new Set(['modifiedon', 'versionnumber', 'componentstate', 'overwritetime', 'solutionid', '_modifiedby_value', '_modifiedonbehalfby_value', 'layoutjson']);
const DOCUMENTS = new Set(['fetchxml', 'layoutxml', 'datadescription', 'presentationdescription']);
const ROWS = Object.freeze({ view: { set: 'savedqueries', id: 'savedqueryid' }, chart: { set: 'savedqueryvisualizations', id: 'savedqueryvisualizationid' } });
const text = (value) => (value === undefined || value === null ? '' : String(value));
const same = (a, b) => canonicalJson(a) === canonicalJson(b);

// A document as the list of its elements in order, each [path, name, { attribute: value }, text], which says all it holds: the paths place every element, and text is read only
// where FetchXML has one, in `<value>`. null for a document that is not read, or holds anything else.
function elementsOf(xml) {
  const read = readXmlElements(text(xml), () => true, { maxDepth: MAX_DEPTH, spans: true, elementOnly: (name) => name !== 'value' });
  return read.ok ? read.elements.map((e) => [e.path, e.name, { ...e.attrs }, e.name === 'value' ? text(xml).slice(e.start, e.end) : '']) : null;
}
function sameMember(key, a, b) {
  if (same(a ?? null, b ?? null)) return true;
  if (key === 'description') return text(a) === text(b); // the service answers null for an empty one
  if (!DOCUMENTS.has(key)) return false;
  const [one, other] = [elementsOf(a), elementsOf(b)];
  return !!one && !!other && same(one, other);
}
function sameRow(a, b) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)].filter((key) => !key.includes('@') && !MOVES_BY_ITSELF.has(key)));
  return [...keys].every((key) => sameMember(key, a[key], b[key]));
}

// The client of that SDK: the row's own requests are answered from `published`, its PATCH is kept in `written`, any other read goes to the environment and no other write anywhere.
function publishedRowClient(client, kind, published) {
  const { set, id } = ROWS[kind];
  const byId = new RegExp(`/${set}\\(${published[id]}\\)`, 'i');
  const listed = new RegExp(`/${set}(?:/Microsoft\\.Dynamics\\.CRM\\.RetrieveUnpublishedMultiple\\(\\))?\\?`, 'i');
  const written = {};
  const answer = (status, body) => ({ status, headers: { etag: text(published['@odata.etag']) || 'W/"1"' }, body });
  const beside = readOnlyHttpClient(client).client;
  return { written, client: {
    ...beside,
    get: async (url, options) => {
      const row = () => ({ ...published, ...written });
      return byId.test(url) ? answer(200, row()) : listed.test(url) ? answer(200, { value: [row()] }) : beside.get(url, options);
    },
    patch: async (url, body, options) => {
      if (!byId.test(url)) return beside.patch(url, body, options);
      for (const [key, value] of Object.entries(typeof body === 'string' ? JSON.parse(body) : body)) if (!key.includes('@')) written[key] = value;
      return answer(204, undefined);
    },
  } };
}

// What each step does to a view or chart that is there, by the step's own functions: reconcileView (run-form-reconcile.js) and planViewReconcile, and charts.js.
async function viewEdits(sdk, { spec, item, id, labels, destructive }) {
  if (!isDeclaredView(item)) {
    await familiesOf(sdk).session.fetchArtifact('view', id);
    for (const edit of viewReconcileEdits(await familiesOf(sdk).session.getArtifact('view', id), viewDef(spec, item))) await sdk.updateElement('view', id, edit.pointer, edit.value);
    return (await pushIfChanged(sdk, 'view', id)).outcome;
  }
  const resolution = await labels(item);
  // Pinned to the row: that it may be adopted or overwritten is the views step's to ask, and no part of what it writes. A removal is: unapproved, this build would not write it.
  const plan = await planViewReconcile({ view: { ...item, viewId: id }, sdk, resolveValue: (table, attr, value) => resolveFilterValue(spec, table, attr, value, resolution), primaryName: primaryNameOf(spec, String(item.entity).toLowerCase()) }, { authorizedDestructive: destructive });
  return settled(await applyViewReconcile(plan, { sdk }));
}
async function chartEdits(sdk, { spec, item }) {
  const plan = await planChartReconcile({ chart: item, sdk, chartArtifact: chartDef(spec, item) }, { authorizedAdoption: true });
  return settled(await applyChartReconcile(plan, { sdk }));
}
const settled = (result) => (result.refused.length || result.unknown.length ? 'refused' : 'saved');

/**
 * @param {{ spec: object, kind: 'view'|'chart', item: object, saved: object, published: object, client: object, makerSdk: { load(): object }, env: string, language?: number,
 *   labels: (view: object) => Promise<object|null>, destructive?: Set<string>|boolean }} row - the spec's entry, the whole row in its saved and its published layer, the build's own client, the
 *   port that loads the maker SDK, what a view's option labels resolve to in the environment (rejects when that is not known), and the run's approval of removals
 * @returns {Promise<boolean>} whether what is saved and not published is nothing, or what this build would write
 */
async function pendingIsTheBuilds({ spec, kind, item, saved, published, client, makerSdk: { load }, env, language, labels, destructive }) {
  if (sameRow(saved, published)) return true;
  if (kind === 'chart' && !isDeclaredChart(item)) return sameRow(saved, { ...published, ...chartDescriptionEdit(published, chartDef(spec, item)) });
  const row = publishedRowClient(client, kind, published);
  return withMemorySdk(load().createMakerSdk, { instanceUrl: env, httpClient: row.client, language }, async (sdk) => {
    const outcome = await (kind === 'view' ? viewEdits : chartEdits)(sdk, { spec, item, id: published[ROWS[kind].id], labels, destructive });
    return ['saved', 'unchanged'].includes(outcome) && sameRow(saved, { ...published, ...row.written });
  });
}

module.exports = { pendingIsTheBuilds };