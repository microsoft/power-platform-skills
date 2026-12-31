'use strict'; // @test area=teardown layer=root kind=behaviour
// app.teardown.plan on a hosted engine (engine/operations/app-teardown-plan-hosted.js, engine/teardown/inventory.js, inventory-discover.js): what
// removing one app would remove and keep, asked through the public entry over a fake Dataverse that answers the filters it is sent.
//
// The hosting cell is closed, and TABLE_ANSWER_COVERS (engine/teardown/inventory-coverage.js) is empty, until the live checks are done; the engine here
// has the cell on, and the list filled except where a test says otherwise.
//
// Proved here: what is removed is what the command line's teardown removes, in its order; whatever is used by something that stays is kept, with
// what needs it; every read that is refused, fails, is cut off or malformed leaves the preview undecided, without a digest; the digest changes with
// everything it covers and with nothing else; the session can send nothing else; the number of requests; the same answer in a bare realm.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { composePorts } = require('../../../engine/tests/helpers/native-run-ports.js');
const { registeredEngine } = require('../../../engine/tests/helpers/registered-engine.js');
const { teardownOrg, ROOT, SAVED, ME } = require('../../../engine/tests/helpers/teardown-org.js');
const nodeEngine = require('../../../../../../plugins/model-apps/engine/index.js');
const { createTeardownInventoryReads, namesIn, listPath, dependentsPath } = require('../../../../../../plugins/model-apps/engine/transport/teardown-inventory-reads.js');
const { runTeardown } = require('../../../../../../plugins/model-apps/scripts/host/sdk-teardown.js');

const CORE = path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.core.cjs');
require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.node.cjs');
const core = require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.core.cjs');
const APP = 'contoso_supportdesk';
const ALL = ['columns', 'keys', 'relationships', 'forms', 'views', 'charts'];
const engines = new Map();
// The engine with the cell on, and `covers` as the list of what a table's answer covers (null: as it is shipped).
const opened = (covers) => {
  const key = JSON.stringify(covers);
  if (!engines.has(key)) engines.set(key, registeredEngine({ hostingOn: ['app.teardown.plan'], ...(covers ? { plant: { 'teardown/inventory-coverage.js': `module.exports = { TABLE_ANSWER_COVERS: Object.freeze(${key}) };` } } : {}) }));
  return engines.get(key);
};

// One preview of `env` (helpers/teardown-org.js). `answer(url, n)`: another answer to the nth request, or undefined.
async function preview({ spec, org }, { covers = ALL, answer = () => undefined, solutionId = org.ids.solution, app = APP, hooks = {}, pageSize, cancelAt = 0, realm = null } = {}) {
  const sent = [];
  const { E, sdkCore, compose, cross } = realm || { E: opened(covers).engine, sdkCore: core, compose: composePorts, cross: (fn) => fn };
  const composed = compose(E, sdkCore, cross(async (text) => {
    const { method, url, body } = JSON.parse(text);
    assert.deepEqual([method, body], ['GET', null]);
    sent.push(decodeURIComponent(url.slice(ROOT.length)));
    if (sent.length === cancelAt) composed.cancel();
    const { status, body: said } = answer(url, sent.length) || org.answer(url, { pageSize });
    return JSON.stringify({ status, headers: { 'content-type': ['application/json'] }, body: [...Buffer.from(JSON.stringify(said))] });
  }));
  const envelope = JSON.parse(await composed.run('app.teardown.plan', JSON.stringify({ spec, solutionId }), app, JSON.stringify(hooks)));
  return { ...envelope, sent };
}
const answered = async (...args) => { const answer = await preview(...args); assert.equal(answer.ok, true, JSON.stringify(answer.error)); return answer.result; };
const brief = ({ items }, kind, name) => items.filter((item) => item.kind === kind && (name === undefined || item.name === name)).map(({ outcome, reason }) => (reason ? `${outcome}: ${reason}` : outcome)).join(', ');
const listOf = (url) => decodeURIComponent(url.slice(ROOT.length)).split('?')[0];

// The command line's teardown over the same environment: an SDK that answers from its lists and says what it was told to delete.
function commandLineSdk({ org }) {
  const { lists } = org;
  const did = [];
  const matching = (url) => org.answer(url).body.value;
  const rows = async (entity, { filter }) => matching(`${ROOT}${{ role: 'roles', appmodule: 'appmodules', workflow: 'workflows', solution: 'solutions', appaction: 'appactions', systemform: `systemforms${SAVED}`, businessunit: 'businessunits', webresource: 'webresourceset' + SAVED, sitemap: 'sitemaps', solutioncomponent: 'solutioncomponents' }[entity]}?$filter=${encodeURIComponent(filter)}`);
  const byName = (list, id, where) => list.filter(where).map((row) => ({ id: row[id], name: row.name }));
  return {
    did,
    sdk: {
      resolveArtifact: async (kind, { name, entity, uniqueName }) => ({
        app: () => byName(lists.apps, 'appmoduleid', (row) => row.uniquename === uniqueName),
        dashboard: () => byName(lists.forms, 'formid', (row) => row.type === 0 && row.name === name),
        chart: () => byName(lists.charts, 'savedqueryvisualizationid', (row) => row.name === name && row.primaryentitytypecode === entity),
        view: () => byName(lists.views, 'savedqueryid', (row) => row.name === name && row.returnedtypecode === entity),
        form: () => byName(lists.forms, 'formid', (row) => row.name === name && row.objecttypecode === entity),
        webResource: () => byName(lists.webResources, 'webresourceid', (row) => row.name === name),
        solution: () => lists.solutions.map((row) => ({ id: row.solutionid, name: row.uniquename })),
        command: () => [],
      })[kind](),
      queryRecords: rows,
      findTables: async (name) => lists.tables.filter((row) => row.LogicalName === name).map((row) => ({ logicalName: row.LogicalName, isCustom: row.IsCustomEntity })),
      deleteAppCascade: async (id) => { did.push(`delete app ${id}`, `delete sitemap ${org.ids.sitemap}`); lists.apps.length = 0; lists.publishedApps.length = 0; return {}; },
      deleteRemoteArtifact: async (kind, id) => { did.push(`delete ${kind} ${id}`); },
      deleteSecurityRole: async (id) => { did.push(`delete role ${id}`); },
      updateRecord: async (entity, id, value) => { did.push(`${entity === 'workflow' ? 'deactivate workflow' : value.isdefault ? 'make-default form' : 'activate form'} ${id}`); },
      deleteRecord: async (entity, id) => { did.push(`delete ${entity} ${id}`); },
      deleteRelationship: async (name) => { did.push(`delete relationship ${lists.relationships.find((row) => row.SchemaName === name).MetadataId}`); },
      deleteTable: async (name) => { did.push(`delete table ${org.ids.tables[name]}`); },
      deleteGlobalOptionSet: async (name) => { did.push(`delete global-choice ${org.choices.get(name).MetadataId}`); },
      deleteWebResource: async (id) => { did.push(`delete web-resource ${id}`); },
      deleteSolution: async (id) => { did.push(`delete solution ${id}`); },
      enrichDefaultViews: async () => undefined,
    },
  };
}

test('an app that only it uses is ready: all of it, in the order the command line removes it, and a digest', async () => {
  const env = teardownOrg({ dashboards: 2, rules: 2, roles: 2 });
  const { result, sent } = await preview(env);
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.other, []);
  const { digest, ...bound } = result.approval;
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.deepEqual(bound, { environment: 'https://contoso.crm.dynamics.com', app: APP, solution: 'SupportDesk', solutionId: env.org.ids.solution });
  assert.deepEqual(result.items.filter((item) => item.outcome === 'removed-with-table').map((item) => item.kind), ['form', 'form', 'chart', 'view', 'relationship']);
  assert.ok(sent.every((url) => !/[$]batch|Publish/.test(url)));

  // The command line sends what is on a table to be deleted one by one, the table after it; this one says once that it goes with the table.
  const line = commandLineSdk(env);
  const done = await runTeardown(env.spec, { apply: true }, { sdk: line.sdk, emit: () => {} });
  assert.deepEqual(done.errors, []);
  const withTable = new Set(result.items.filter((item) => item.outcome === 'removed-with-table').map((item) => item.id));
  const alone = line.did.filter((entry) => !withTable.has(entry.split(' ').pop()) && !/^(activate|make-default)/.test(entry));
  assert.deepEqual(result.items.flatMap((item) => item.effects || []).map(({ action, kind, id }) => `${action} ${kind} ${id}`), alone);
});

test('a form removed from a table that stays says what else changes on it, as the command line changes it', async () => {
  const env = teardownOrg({ tables: 1, forms: 1, views: 0, charts: 0, rules: 0 });
  const [{ spec, org }, table] = [env, 'contoso_ticket'];
  spec.entities[0].existing = true;
  spec.dashboards = [];
  Object.assign(org.lists.forms[0], { isdefault: true });
  const [stock, on] = [org.formOn(table, 'Information', { formactivationstate: 0 }), org.formOn(table, 'Active one')];
  org.formOn(table, 'Quick', { type: 7, formactivationstate: 0 });
  // The form is the solution's own here: its table is not.
  org.part(60, org.ids.forms[0]);
  const result = await answered(env);
  assert.equal(result.status, 'ready');
  assert.equal(brief(result, 'table'), 'kept: existing');
  assert.deepEqual(result.items.find((item) => item.kind === 'form').effects, [{ action: 'activate', kind: 'form', id: stock }, { action: 'make-default', kind: 'form', id: on }, { action: 'delete', kind: 'form', id: org.ids.forms[0] }]);

  org.lists.forms = org.lists.forms.filter((row) => ![stock, on].includes(row.formid));
  assert.equal(brief(await answered(env), 'form'), 'kept: last-main-form');
});

// Each: what is changed in the environment or the spec, and what then becomes of the items named, as 'kind name?': 'outcome: reason'.
const STAYS = {
  'a table another app uses, and all that is on it or that it needs': [({ org }) => {
    org.addApp('Sales', [[1, org.ids.tables.contoso_ticket]]);
    org.dependents.set(org.ids.choices[0], [[2, org.id(), org.ids.tables.contoso_ticket]]);
  }, 'ready', { 'table contoso_ticket': 'kept: used-by-app', 'form Form 0': 'kept: table-stays', 'form Form 1': 'removed-with-table', 'business-rule': 'kept: table-stays', 'global-choice': 'kept: needed-by', relationship: 'removed-with-table', solution: 'kept: still-holds' }],
  'a table with a view in another app': [({ org }) => org.addApp('Sales', [[26, org.ids.views[0]]]), 'ready', { view: 'kept: used-by-app', 'table contoso_ticket': 'kept: used-by-app', 'table contoso_customer': 'removed' }],
  'a table with another maker\'s view that another app uses': [({ org }) => org.addApp('Sales', [[26, org.viewOn('contoso_ticket', 'Mine')]]), 'ready', { view: 'kept: table-stays', 'table contoso_ticket': 'kept: used-by-app' }],
  'a table with a managed view': [({ org }) => { org.viewOn('contoso_ticket', 'Theirs'); org.lists.views.at(-1).ismanaged = true; }, 'ready', { 'table contoso_ticket': 'kept: holds-kept' }],
  'a table a flow of someone else runs on': [({ org }) => org.row(org.lists.workflows, { workflowid: org.id(), name: 'Escalate', category: 5, type: 1, statecode: 1, primaryentity: 'contoso_ticket', ismanaged: false, _parentworkflowid_value: null }), 'ready', { 'table contoso_ticket': 'kept: has-own-process', 'business-rule': 'kept: table-stays' }],
  'a table with the activated copy of a rule that is gone': [({ org }) => org.row(org.lists.workflows, { workflowid: org.id(), name: 'Old', category: 2, type: 2, statecode: 1, primaryentity: 'contoso_customer', ismanaged: false, _parentworkflowid_value: org.id() }), 'ready', { 'table contoso_customer': 'kept: has-own-process' }],
  'what a thing outside the app needs': [({ org }) => org.dependents.set(org.ids.webResources[0], [[60, org.id()]]), 'ready', { 'web-resource contoso_icon0.svg': 'kept: needed-by', solution: 'kept: still-holds', table: 'removed, removed' }],
  'what is not the solution\'s, however it is named': [({ org }) => { org.lists.components = org.lists.components.filter((row) => ![9, 60].includes(row.componenttype)); }, 'ready', { dashboard: 'kept: not-in-solution', 'global-choice': 'kept: not-in-solution', solution: 'removed' }],
  'a table of which the solution has a part': [({ org }) => { org.lists.components.find((row) => row.objectid === org.ids.tables.contoso_ticket).rootcomponentbehavior = 1; }, 'ready', { 'table contoso_ticket': 'kept: part-of-table', 'form Form 0': 'kept: not-in-solution' }],
  'what is another publisher\'s, or came with a product': [({ org }) => { org.choices.get('contoso_choice0').IsManaged = true; org.lists.tables[1].IsManaged = true; }, 'ready', { 'global-choice': 'kept: managed', 'table contoso_customer': 'kept: managed' }],
  'what the spec only reuses': [({ spec }) => { spec.globalChoices[0].existing = true; spec.relationships[0].existing = true; spec.webResources[0].external = true; }, 'ready', { 'global-choice': 'kept: existing', relationship: 'kept: existing', 'web-resource contoso_icon0.svg': '' }],
  'a role another app uses': [({ org }) => { org.addApp('Sales'); for (const list of [org.lists.apps, org.lists.publishedApps]) list.at(-1).roles.push(org.ids.roles[0]); }, 'ready', { role: 'kept: used-by-app' }],
  'a role someone else changed': [({ org }) => { org.lists.roles[0]._modifiedby_value = org.id(); }, 'ready', { role: 'kept: modified-by-other' }],
  'a role without the mark of the tool': [({ org }) => { org.lists.roles[0].description = 'Agents'; }, 'ready', { role: 'kept: no-marker' }],
  'an app that is not the solution\'s, with all it uses': [({ org }) => { org.lists.components = org.lists.components.filter((row) => row.componenttype !== 80); }, 'ready', { app: 'kept: not-in-solution', table: 'kept: used-by-app, kept: used-by-app', role: 'kept: used-by-app' }],
};
for (const [what, [change, status, expected]] of Object.entries(STAYS)) {
  test(`kept: ${what}`, async () => {
    const env = teardownOrg();
    change(env);
    const result = await answered(env);
    assert.equal(result.status, status);
    for (const [key, outcome] of Object.entries(expected)) assert.equal(brief(result, key.split(' ')[0], key.includes(' ') ? key.slice(key.indexOf(' ') + 1) : undefined), outcome, key);
  });
}

test('an item that is kept says by whom: the other app by its name, or that it has none to show, and what still needs it', async () => {
  const env = teardownOrg({ otherApps: 0 });
  const { org } = env;
  const sales = org.addApp('Sales', [[1, org.ids.tables.contoso_ticket]]);
  org.lists.usage.push({ objectid: org.ids.tables.contoso_ticket, componenttype: 1, _appmoduleidunique_value: org.id() });
  const outside = org.id();
  org.dependents.set(org.ids.webResources[0], [[60, outside]]);
  const result = await answered(env);
  const [table, file] = [result.items.find((item) => item.kind === 'table' && item.outcome === 'kept'), result.items.find((item) => item.name === 'contoso_icon0.svg')];
  assert.deepEqual([table.usedBy, table.usedByUnnamed], [[{ id: sales.id, name: 'Sales' }], 1]);
  assert.deepEqual(file.neededBy, [{ type: 60, id: outside }]);
});

test('what goes with a table is said, another maker\'s view by its name', async () => {
  const env = teardownOrg();
  const mine = env.org.viewOn('contoso_ticket', 'My tickets');
  const result = await answered(env);
  assert.equal(result.status, 'ready');
  const table = result.items.find((item) => item.name === 'contoso_ticket');
  assert.deepEqual(table.includes, ['rows', ...ALL]);
  assert.deepEqual(table.beside, [{ kind: 'view', id: mine, name: 'My tickets' }]);
});

test('two things that need only each other go together; one of them needed elsewhere keeps both', async () => {
  const env = teardownOrg({ webResources: 2 });
  const [a, b] = env.org.ids.webResources;
  env.org.dependents.set(a, [[61, b]]).set(b, [[61, a]]);
  assert.equal(brief(await answered(env), 'web-resource', 'contoso_icon0.svg'), 'removed');
  env.org.dependents.set(b, [[61, a], [60, env.org.id()]]);
  const result = await answered(env);
  assert.deepEqual([brief(result, 'web-resource', 'contoso_icon0.svg'), brief(result, 'web-resource', 'contoso_icon1.svg')], ['kept: needed-by', 'kept: needed-by']);
});

test('a process flow goes with the table of its own, which something else may need', async () => {
  const env = teardownOrg({ rules: 0 });
  const { spec, org } = env;
  spec.businessProcessFlows = [{ entity: 'contoso_ticket', name: 'Handle', stages: [{ name: 'Start', steps: [{ name: 'Name', field: 'contoso_name' }] }] }];
  const [flow, copy, backing] = [org.id(), org.id(), org.id()];
  const row = { name: 'Handle', category: 4, primaryentity: 'contoso_ticket', uniquename: 'contoso_handle', businessprocesstype: 0, ismanaged: false, statecode: 1 };
  org.row(org.lists.workflows, { ...row, workflowid: flow, type: 1, _parentworkflowid_value: null });
  org.row(org.lists.workflows, { ...row, workflowid: copy, type: 2, _parentworkflowid_value: flow });
  org.lists.tables.push({ MetadataId: backing, LogicalName: 'contoso_handle', IsManaged: false, IsCustomEntity: true });
  org.dependents.set(org.ids.tables.contoso_ticket, [[10, org.id(), backing], [29, copy]]);
  const result = await answered(env);
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.items.find((item) => item.kind === 'process-flow').effects, [{ action: 'deactivate', kind: 'workflow', id: flow }, { action: 'delete', kind: 'workflow', id: flow }]);
  org.dependents.set(backing, [[26, org.id()]]);
  const kept = await answered(env);
  assert.deepEqual([brief(kept, 'process-flow'), brief(kept, 'table', 'contoso_ticket')], ['kept: needed-by', 'kept: holds-kept']);
  org.lists.tables.pop();
  org.dependents.clear();
  assert.equal(brief(await answered(env), 'process-flow'), 'undecided: backing-table-unread');
});

const PAGE = '11111111-1111-4111-8111-111111111111';
const xml = (entry) => `<SiteMap><Area Id="a"><Group Id="g">${entry}</Group></Area></SiteMap>`;
// Each leaves the preview without a digest.
const OPEN = {
  'a page in the navigation as saved': [({ org }) => { org.lists.sitemaps[0].sitemapxml = xml(`<SubArea Id="p" GenPageId='${PAGE}'/>`); }, 'pages', 'pages'],
  'a page in the navigation as published': [({ org }) => { org.lists.publishedSitemaps[0].sitemapxml = xml(`<SubArea Id="p" GenPageId="${PAGE}"/>`); }, 'pages', 'pages'],
  'a navigation that is cut off': [({ org }) => { org.lists.sitemaps[0].sitemapxml = '<SiteMap><Area Id="a">'; }, 'pages', 'navigation-unreadable'],
  'a page in the spec': [({ spec }) => { spec.pages = [{ key: 'home', name: 'Home', codeFile: 'home.tsx', dataSources: [], prompt: 'a page' }]; }, 'pages', 'pages'],
  'the record of pages': [({ org }) => org.row(org.lists.webResources, { webresourceid: org.id(), name: `${APP}_pagemanifest`, ismanaged: false, componentstate: 0 }), 'web-resource contoso_supportdesk_pagemanifest', 'pages'],
  'two navigations': [({ org }) => { const other = org.id(); org.lists.usage.push({ objectid: other, componenttype: 62, _appmoduleidunique_value: org.ids.layer }); for (const list of [org.lists.sitemaps, org.lists.publishedSitemaps]) org.row(list, { ...list[0], sitemapid: other }); }, 'app', 'two-sitemaps'],
  'a navigation that is named and not answered': [({ org }) => { org.lists.sitemaps.length = 0; org.lists.publishedSitemaps.length = 0; }, 'app', 'partial'],
  'a button on a table that would go, whoever made it': [({ org }) => org.lists.buttons.push({ appactionid: org.id(), contextvalue: 'contoso_ticket' }), 'table contoso_ticket', 'buttons'],
  'a row summary': [({ spec, org }) => { spec.ai = { summaries: { default: 'auto' } }; org.lists.models.push({ msdyn_aimodelid: org.id(), msdyn_name: 'contoso_ticket row summary' }); }, 'row-summary contoso_ticket', 'row-summary'],
  'two views of one name': [({ org }) => org.viewOn('contoso_ticket', 'View 0'), 'view', 'ambiguous'],
  'a pinned form that is on another table': [({ spec, org }) => { spec.forms[0].formId = org.ids.forms[1]; }, 'form Form 0', 'other-item'],
  'a dashboard without a version': [({ org }) => { delete org.lists.forms.find((row) => row.type === 0)['@odata.etag']; }, 'dashboard', 'version-unread'],
  'an app saved in two rows that do not say which is current': [({ org }) => org.row(org.lists.apps, { ...org.lists.apps[0], componentstate: 0 }), 'app', 'partial'],
};
for (const [what, [change, key, reason]] of Object.entries(OPEN)) {
  test(`undecided: ${what}`, async () => {
    const env = teardownOrg();
    change(env);
    const result = await answered(env);
    assert.equal(result.status, 'undecided');
    assert.equal(result.approval, undefined);
    assert.equal(brief(result, key.split(' ')[0], key.includes(' ') ? key.slice(key.indexOf(' ') + 1) : undefined), `undecided: ${reason}`);
    assert.match(brief(result, 'solution'), /^(kept|undecided)/);
  });
}

test('a navigation that is only named like the app is found, and goes with it', async () => {
  const env = teardownOrg();
  env.org.lists.usage = env.org.lists.usage.filter((row) => row.componenttype !== 62);
  const result = await answered(env);
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.items[0].effects.map(({ kind, id }) => [kind, id]), [['app', env.org.ids.app], ['sitemap', env.org.ids.sitemap]]);
});

test('no read that is refused, fails, is cut off or malformed ends in a digest', async () => {
  const env = teardownOrg();
  const reads = (await preview(env)).sent;
  assert.ok(reads.length > 20);
  const broken = {
    forbidden: () => ({ status: 403, body: { error: { code: '0x80040220', message: 'no privilege' } } }),
    failed: () => ({ status: 400, body: { error: { code: '0x0', message: 'bad' } } }),
    'no list': () => ({ status: 200, body: { error: 'none' } }),
    'a link to another list': (url) => ({ status: 200, body: { ...env.org.answer(url).body, '@odata.nextLink': `${ROOT}solutions?$select=solutionid` } }),
    'a row that is nothing': (url) => { const { body } = env.org.answer(url); return { status: 200, body: body.value ? { value: [...body.value, null] } : {} }; },
  };
  for (const [what, make] of Object.entries(broken)) {
    for (let at = 1; at <= reads.length; at += 1) {
      if (what === 'a link to another list' && /^(WhoAmI|GlobalOptionSetDefinitions)\(/.test(reads[at - 1])) continue; // one row, not a list
      const { ok, result, error } = await preview(env, { answer: (url, n) => (n === at ? make(url) : undefined) });
      assert.equal(ok, true, `${what} ${reads[at - 1]}: ${JSON.stringify(error)}`);
      assert.deepEqual([result.status, result.approval], ['undecided', undefined], `${what} ${reads[at - 1]}`);
    }
  }
});

test('the app\'s solution is another one, managed or gone: all of it is kept, and nothing more is read', async () => {
  const other = '22222222-2222-4222-8222-222222222222';
  for (const [change, reason, solutionId] of [[() => {}, 'other-solution', other], [(org) => { org.lists.solutions[0].ismanaged = true; }, 'managed'], [(org) => { org.lists.solutions.length = 0; }, 'solution-missing']]) {
    const env = teardownOrg();
    change(env.org);
    const { result, sent } = await preview(env, solutionId ? { solutionId } : {});
    assert.deepEqual([result.status, result.approval, sent.length], ['not-ours', undefined, 1]);
    assert.ok(result.items.length > 10 && result.items.every((item) => item.outcome === 'kept' && item.reason === reason));
  }
  const empty = teardownOrg({ otherApps: 0 });
  for (const list of Object.keys(empty.org.lists)) if (!['solutions', 'units'].includes(list)) empty.org.lists[list] = [];
  empty.org.choices.clear();
  const { result } = await preview(empty);
  assert.deepEqual([result.status, brief(result, 'solution'), brief(result, 'app')], ['ready', 'removed', 'absent']);
});

test('as it is shipped, an app with a table is undecided: what its answer covers is not proven', async () => {
  const env = teardownOrg();
  const shipped = await preview(env, { covers: null });
  assert.deepEqual([shipped.result.status, shipped.result.approval, brief(shipped.result, 'table')], ['undecided', undefined, 'undecided: contents-unproven, undecided: contents-unproven']);
  // A part that is not covered is asked about one by one: a quick view form of this table on a form of another.
  env.org.dependents.set(env.org.ids.forms[0], [[60, env.org.id()]]);
  const covers = ALL.filter((part) => part !== 'forms');
  const [covered, each] = [await preview(env), await preview(env, { covers })];
  assert.deepEqual([brief(covered.result, 'table', 'contoso_ticket'), brief(each.result, 'table', 'contoso_ticket'), brief(each.result, 'form', 'Form 0')], ['removed', 'kept: needed-by', 'kept: needed-by']);
});

test('the digest is the same for the same environment, and another for whatever it covers', async () => {
  const digestOf = async (change = () => {}, options) => { const env = teardownOrg({ dashboards: 2, webResources: 2 }); change(env); return (await answered(env, options)).approval.digest; };
  const first = await digestOf();
  assert.equal(await digestOf(({ org }) => { for (const list of Object.values(org.lists)) list.reverse(); }, { pageSize: 3 }), first);
  assert.equal(await digestOf(({ org }) => org.addApp('Unrelated', [[1, org.id()]])), first);
  const changes = {
    'a dashboard was changed': ({ org }) => { org.lists.forms.find((row) => row.type === 0)['@odata.etag'] = 'W/"9999"'; },
    'a view was added to a table': ({ org }) => org.viewOn('contoso_ticket', 'New'),
    'the solution has another component': ({ org }) => org.part(300, org.id()),
    'the app was saved again': ({ org }) => { for (const list of [org.lists.apps, org.lists.publishedApps]) list[0]['@odata.etag'] = 'W/"9998"'; },
    'the navigation was changed': ({ org }) => { org.lists.publishedSitemaps[0].sitemapxml = xml('<SubArea Id="x" Entity="contoso_customer"/>'); },
    'another thing of the app needs one': ({ org }) => org.dependents.set(org.ids.webResources[0], [[61, org.ids.webResources[1]]]),
    'an item is kept': ({ org }) => org.addApp('Sales', [[1, org.ids.tables.contoso_ticket]]),
    'the spec says more': ({ spec }) => { spec.app.description = 'Desk'; },
  };
  const seen = new Set([first]);
  for (const [what, change] of Object.entries(changes)) { const digest = await digestOf(change); assert.ok(!seen.has(digest), what); seen.add(digest); }
});

test('how many requests: other apps cost pages, each thing to be removed one', async () => {
  const count = async (size) => { const answer = await preview(teardownOrg(size)); assert.equal(answer.result.status, 'ready'); return answer.sent.length; };
  const items300 = { tables: 60, forms: 60, views: 80, charts: 20, choices: 10, webResources: 10, roles: 5, dashboards: 5, rules: 4 };
  const unrelated = { otherApps: 400, componentsOfOthers: 60 };
  assert.deepEqual([await count({}), await count(unrelated), await count(items300), await count({ ...items300, ...unrelated })], [29, 33, 147, 151]);

  // More than a preview may send is not decided, and stops there.
  const huge = await preview(teardownOrg({ tables: 1, forms: 0, views: 0, charts: 0, dashboards: 0, webResources: 1100 }));
  assert.deepEqual([huge.result.status, huge.sent.length, huge.result.approval], ['undecided', 1000, undefined]);
});

test('a cancellation ends the preview; nothing is sent after it', async () => {
  const env = teardownOrg();
  for (const cancelAt of [1, 5, 25]) {
    const { ok, error, sent } = await preview(env, { cancelAt });
    assert.deepEqual([ok, error.code, error.outcome], [false, 'OPERATION_FAILED', 'nothing']);
    assert.ok(sent.length < cancelAt + 4, `${sent.length} after ${cancelAt}`);
  }
});

test('a host is refused before anything is read: the cell, the kinds it enabled, another app, an id that is none', async () => {
  const env = teardownOrg();
  const closed = await preview(env, { realm: { E: nodeEngine, sdkCore: core, compose: composePorts, cross: (fn) => fn } });
  assert.deepEqual([closed.error.code, closed.sent], ['NOT_ENABLED_IN_PROFILE', []]);
  const kinds = await preview(env, { hooks: { enabledKinds: [] } });
  assert.deepEqual([kinds.error.code, kinds.sent], ['POLICY_REFUSED', []]);
  for (const options of [{ app: 'contoso_other' }, { solutionId: 'SupportDesk' }]) {
    const { ok, sent } = await preview(env, options);
    assert.deepEqual([ok, sent], [false, []]);
  }
  // What a hosted build cannot make is no reason not to say what removing it would do.
  const pages = teardownOrg();
  pages.spec.commands = [{ entity: 'contoso_ticket', label: 'Escalate', library: 'contoso_icon0.svg', function: 'x.y' }];
  assert.equal((await answered(pages)).status, 'ready');
});

test('the session sends the reads of the preview, for the names of the spec and the ids it was told, and nothing else', () => {
  const { spec, org } = teardownOrg();
  const { names, ids } = namesIn(spec, org.ids.solution);
  const reads = createTeardownInventoryReads(names, ids);
  const ask = (at) => { const [set, query = ''] = at.slice(1).split(/\?(.*)/s); return reads.refusal('/api/data/v9.0/', set, query) === null; };
  const form = org.ids.forms[0];
  assert.deepEqual([ask(listPath('forms', ['contoso_ticket'])), ask(dependentsPath(form, 60))], [true, false]);
  reads.observe(`${ROOT}${listPath('forms', ['contoso_ticket']).slice(1)}`, { status: 200, body: { value: [{ formid: form }] } });
  assert.equal(ask(dependentsPath(form, 60)), true);
  const forms = listPath('forms', ['contoso_ticket']);
  for (const refused of [
    listPath('forms', ['account']), listPath('roles', ['Agent 0'], ME), listPath('roles', ['Administrator'], org.ids.solution), listPath('components', [ME]), listPath('layersSaved', [ME]), listPath('sitemapSaved', [ME]),
    dependentsPath(ME, 60), dependentsPath(form, 91), '/systemforms', `/systemforms(${form})?$select=formid`, forms.replace('formid,', 'formxml,'), `${forms}&$expand=x`, `${forms}%20or%20name%20ne%20null`, `${forms}&$skiptoken=`,
    '/contoso_tickets?$select=contoso_name', '/WhoAmI', '/WhoAmI()?$select=UserId', "/GlobalOptionSetDefinitions(Name='other')?$select=MetadataId,Name,IsManaged", '/PublishAllXml', '/appmodules?$select=appmoduleid,name',
  ]) assert.equal(ask(refused), false, decodeURIComponent(refused));
  assert.equal(reads.refusal('/api/data/v9.2/', 'WhoAmI()', '') === null, false);
});

test('in a realm with no host global the hosted single script answers the same', async () => {
  const { bundleEngine } = require('../../../../../../plugins/model-apps/scripts/host/bundle-engine.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  const context = vm.createContext({});
  const evaluate = (code, { filename }) => vm.runInContext(code, context, { filename });
  const copy = createRealmCopy({ realm: { evaluate } });
  const realm = {
    E: evaluate(bundleEngine({ root: opened(ALL).engineDir }).code, { filename: 'hosted-engine.bundle.js' }),
    sdkCore: evaluate(`(function () { const module = { exports: {} }; (function (exports, module) {${fs.readFileSync(CORE, 'utf8')}\n})(module.exports, module); return module.exports; })()`, { filename: 'cds-maker-sdk.core.cjs' }),
    compose: evaluate(`(${composePorts})`, { filename: 'native-run-ports.js' }),
    cross: (fn) => copy.toBare(fn),
  };
  const env = teardownOrg();
  assert.deepEqual(await preview(env, { realm }), await preview(env));
  assert.deepEqual(Object.keys(context), []);
});

test('every list the preview asks for is one the fake environment knows', async () => {
  // Guards the fixture: a renamed read would make the tests above prove nothing about it.
  const { sent } = await preview(teardownOrg());
  assert.ok(new Set(sent.map((at) => listOf(`${ROOT}${at}`))).size > 15);
});
