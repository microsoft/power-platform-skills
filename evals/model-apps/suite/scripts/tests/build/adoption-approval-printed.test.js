'use strict'; // @test area=build layer=entry kind=behaviour
// Where a build stops because an item may not be its own, or says that it does not manage one, it prints the approval that lets it take the item over. The
// command it prints is run here as it stands, and ends green. A name with a space in it is printed in quotes.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mainRun, PUBLISH, bindingStore, workflowsOn, ruleSpec } = require('../helpers/engine-entry-route.js');
const org = require('../helpers/route-oracle-org.js');
const { createWorkflowWire } = require('../helpers/workflow-wire.js');

const ITEM = { schemaName: 'contoso_item', displayName: 'Item', pluralName: 'Items', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_kind', displayName: 'Kind', type: 'Choice', options: ['A', 'B'] }] };
const appShell = { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_item', title: 'Items' }] }] }] };
const stable = { minimumPluginVersion: '2.21.0', createIdentity: 'stable-v1' };
const KINDS = {
  rule: { spec: ruleSpec, list: 'businessRules' },
  bpf: {
    spec: () => org.spec({ minimumPluginVersion: '2.21.0', entities: [ruleSpec().entities[0]], businessProcessFlows: [{ name: 'Project flow', entity: 'contoso_project', status: 'Active', reconcile: 'declared', stages: [{ key: 'triage', name: 'Triage', steps: [{ key: 'notes', name: 'Notes', field: 'contoso_notes' }] }] }] }),
    list: 'businessProcessFlows',
  },
  form: { spec: () => org.spec({ ...stable, forms: [{ entity: 'contoso_project', name: 'Project', layout: 'explicit', reconcile: 'declared', tabs: [{ label: 'General', sections: [{ label: 'Details', fields: ['contoso_name'] }] }] }] }), list: 'forms', post: /\/systemforms(\?|$)/ },
  dashboard: { spec: () => org.spec({ ...stable, dashboards: [{ name: 'Status board', reconcile: 'declared', tiles: [{ key: 'status', type: 'iframe', url: 'https://contoso.example/status', name: 'Status' }] }] }), list: 'dashboards', post: /\/systemforms(\?|$)/ },
  view: { spec: () => org.spec({ ...stable, entities: [ITEM], appShell, views: [{ entity: 'contoso_item', name: 'All items', reconcile: 'declared', activeOnly: false, columns: ['contoso_name', 'contoso_kind'] }] }), list: 'views', post: /\/savedqueries(\?|$)/, drafts: 'views' },
  chart: { spec: () => org.spec({ ...stable, entities: [ITEM], appShell, charts: [{ entity: 'contoso_item', name: 'By Kind', chartType: 'Pie', groupBy: 'contoso_kind', reconcile: 'declared' }] }), list: 'charts', post: /\/savedqueryvisualizations(\?|$)/, drafts: 'charts' },
};
const UPDATE = [...PUBLISH, '--allow-destructive'];
// The arguments a shell makes of the first approval a run prints: --authorize adopt:form:contoso_project/main/project, or --authorize "adopt:chart:contoso_item/By Kind"
function printed(r) {
  const text = [r.settled.thrown && r.settled.thrown.message, r.run.cli.stderrText()].join('\n');
  const m = /--authorize (?:"([^"]+)"|'([^']+)'|([^\s)]+))/.exec(text);
  assert.ok(m, text.slice(0, 2500));
  return ['--authorize', m[1] || m[2] || m[3]];
}
const answering = (orgOf, workflows) => async (req, text) => (await workflows(req, text)) || orgOf.request({ url: req.url, method: req.method, headers: req.headers, body: text });

for (const kind of ['form', 'dashboard', 'view', 'chart']) test(`a declared ${kind} whose create was carried out and never answered: the approval the build prints is taken as it is printed`, async (t) => {
  const K = KINDS[kind];
  const spec = K.spec();
  const orgOf = org.makeOrg();
  const carry = answering(orgOf, workflowsOn(createWorkflowWire()));
  let first = true;
  const answer = async (req, text) => {
    if (!first || req.method !== 'POST' || !K.post.test(req.url) || !(text || '').includes(spec[K.list][0].name)) return null;
    first = false;
    await carry(req, text);
    throw Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  };
  let r = await mainRun(t, spec, { orgOf, answer, argv: UPDATE });
  const { folder } = r;
  assert.notEqual(r.settled.exitCode, 0);
  // The steps the stop of a view or a chart prints: its local draft is discarded first, and the approval is for the build that asks for it then.
  if (K.drafts) fs.unlinkSync(path.join(folder.workspaceDir, K.drafts, `${bindingStore(folder).attempts[0].root.id}.json`));
  if (kind !== 'dashboard') r = await mainRun(t, spec, { orgOf, answer, folder, argv: UPDATE });
  r = await mainRun(t, spec, { orgOf, answer, folder, argv: [...UPDATE, ...printed(r)] });
  assert.equal(r.settled.exitCode, 0, r.run.cli.stderrText().slice(0, 2500));
});

for (const kind of ['rule', 'bpf', 'view', 'chart']) test(`a ${kind} somebody else made under the name of a declared one: the approval the build prints is taken as it is printed`, async (t) => {
  const K = KINDS[kind];
  const spec = K.spec();
  const orgOf = org.makeOrg();
  const workflows = workflowsOn(createWorkflowWire());
  const answer = async (req, text) => workflows(req, text);
  const theirs = structuredClone(spec);
  delete theirs.createIdentity;
  const item = theirs[K.list][0];
  delete item.reconcile;
  for (const stage of item.stages || []) { delete stage.key; for (const step of stage.steps) delete step.key; }
  assert.equal((await mainRun(t, theirs, { orgOf, answer })).settled.exitCode, 0);
  const r = await mainRun(t, spec, { orgOf, answer, argv: UPDATE });
  const taken = await mainRun(t, spec, { orgOf, answer, folder: r.folder, argv: [...UPDATE, ...printed(r)] });
  assert.equal(taken.settled.exitCode, 0, taken.run.cli.stderrText().slice(0, 2500));
  assert.equal(bindingStore(r.folder).groups.filter((g) => g.family === kind).length, 1, 'it is managed from now on');
});
