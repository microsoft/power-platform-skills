'use strict'; // @test area=teardown layer=root kind=behaviour
// app.teardown.plan on a hosted engine (engine/operations/app-teardown-plan-hosted.js, engine/teardown/inventory.js, inventory-discover.js): what
// removing one app would remove and keep, asked through the public entry over a fake Dataverse that answers the filters it is sent.
//
// The hosting cell is closed, and nothing proves yet that a build made a table or relationship (engine/teardown/inventory-coverage.js), so each is
// undecided; the engine here has the cell on, and takes that, and what a table's answer covers, for proven except where a test says
// otherwise.
//
// Proved here: what is removed and changed is what the command line's teardown removes and changes, in its order, and where the two differ; whatever is
// used by something that stays is kept, with what needs it; every read that is refused, fails, is cut off, malformed or contradicts itself leaves the
// preview undecided, without a digest, and is named; the digest changes with everything it covers and with nothing else; the session can send
// nothing else; the number of requests; the same answer in a bare realm.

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
const { createTeardownInventoryReads, namesIn, listPath, lookupPath, insidePath, dependentsPath, rowIsWhole } = require('../../../../../../plugins/model-apps/engine/transport/teardown-inventory-reads.js');
const { runTeardown } = require('../../../../../../plugins/model-apps/scripts/host/sdk-teardown.js');

const CORE = path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.core.cjs');
require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.node.cjs');
const core = require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.core.cjs');
const APP = 'contoso_supportdesk';
const INSIDE = ['columns', 'keys', 'relationships', 'forms', 'views', 'charts'];
const COVERED = INSIDE.filter((part) => part !== 'relationships');
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const engines = new Map();
// The engine with the cell on, `covers` as the list of what a table's answer covers, and the origin of everything proven (null: as it is shipped).
const opened = (covers) => {
  const key = JSON.stringify(covers);
  if (!engines.has(key)) engines.set(key, registeredEngine({ hostingOn: ['app.teardown.plan'], ...(covers ? { plant: { 'teardown/inventory-coverage.js': `module.exports = { TABLE_ANSWER_COVERS: Object.freeze(${key}), provesOrigin: () => true };` } } : {}) }));
  return engines.get(key);
};

// One preview of `env` (helpers/teardown-org.js). `answer(url, n)`: another answer to the nth request, or undefined.
async function preview({ spec, org }, { covers = COVERED, answer = () => undefined, solutionId = org.ids.solution, appId = org.ids.app, app = APP, hooks = {}, pageSize, cancelAt = 0, realm = null } = {}) {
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
  const envelope = JSON.parse(await composed.run('app.teardown.plan', JSON.stringify({ spec, solutionId, appId }), app, JSON.stringify(hooks)));
  return { ...envelope, sent };
}
const answered = async (...args) => { const answer = await preview(...args); assert.equal(answer.ok, true, JSON.stringify(answer.error)); return answer.result; };
const brief = ({ items }, kind, name) => items.filter((item) => item.kind === kind && (name === undefined || item.name === name)).map(({ outcome, reason }) => (reason ? `${outcome}: ${reason}` : outcome)).join(', ');
const briefly = (result, key) => brief(result, key.split(' ')[0], key.includes(' ') ? key.slice(key.indexOf(' ') + 1) : undefined);
const effectsOf = (result) => result.items.flatMap((item) => item.effects || []).map(({ action, kind, id }) => `${action} ${kind} ${id}`);

// The command line's teardown over the same environment: an SDK that answers from its lists and says what it was told to change.
async function commandLine({ spec, org }) {
  const { lists } = org;
  const did = [];
  const sets = { role: 'roles', appmodule: 'appmodules', workflow: 'workflows', solution: 'solutions', appaction: 'appactions', systemform: `systemforms${SAVED}`, businessunit: 'businessunits', solutioncomponent: 'solutioncomponents', webresource: `webresourceset${SAVED}`, sitemap: 'sitemaps' };
  const byName = (list, id, where) => list.filter(where).map((row) => ({ id: row[id], name: row.name }));
  const sdk = {
    resolveArtifact: async (kind, { name, entity, uniqueName }) => ({
      app: () => byName(lists.apps, 'appmoduleid', (row) => row.uniquename === uniqueName),
      dashboard: () => byName(lists.forms, 'formid', (row) => row.type === 0 && row.name === name),
      chart: () => byName(lists.charts, 'savedqueryvisualizationid', (row) => row.name === name && row.primaryentitytypecode === entity),
      view: () => byName(lists.views, 'savedqueryid', (row) => row.name === name && row.returnedtypecode === entity),
      webResource: () => byName(lists.webResources, 'webresourceid', (row) => row.name === name),
      solution: () => lists.solutions.map((row) => ({ id: row.solutionid, name: row.uniquename })),
      command: () => [],
    })[kind](),
    queryRecords: async (entity, { filter }) => org.answer(`${ROOT}${sets[entity]}?$filter=${encodeURIComponent(filter)}`).body.value,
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
  };
  const done = await runTeardown(spec, { apply: true }, { sdk, emit: () => {} });
  assert.deepEqual(done.errors, []);
  return did;
}

// An app with one form on a table that is not its own, and `others`, main forms of that table: { env, form, others }.
function onRetained({ isDefault, others = [], ours = true }) {
  const env = teardownOrg({ tables: 1, forms: 1, views: 0, charts: 0, rules: 0, dashboards: 0 });
  const { spec, org } = env;
  spec.entities[0].existing = true;
  Object.assign(org.lists.forms[0], { isdefault: isDefault });
  org.part(60, org.ids.forms[0]); // the form is the solution's own here: its table is not
  const ids = others.map(([name, more]) => org.formOn('contoso_ticket', name, more));
  if (ours) for (const id of ids) org.part(60, id);
  return { env, form: org.ids.forms[0], others: ids };
}
// An app whose table is looked up from a table that is not its own.
function lookedUp({ member = true } = {}) {
  const env = teardownOrg({ rules: 0, forms: 0, views: 0, charts: 0, dashboards: 0 });
  const { spec, org } = env;
  spec.entities[0].existing = true; // contoso_ticket holds the lookup to contoso_customer
  const column = org.id();
  org.columns.set('contoso_ticket.contoso_parent0', column);
  if (member) org.part(10, org.ids.relationships[0]);
  org.dependents.set(org.ids.tables.contoso_customer, [[10, org.ids.relationships[0]], [2, column, org.ids.tables.contoso_ticket]]);
  return { env, column, relationship: org.ids.relationships[0] };
}

test('an app that only it uses is ready: all of it, in the order the command line removes it, and a digest', async () => {
  const env = teardownOrg({ dashboards: 2, rules: 2, roles: 2 });
  const { result, sent } = await preview(env);
  assert.equal(result.status, 'ready');
  assert.deepEqual([result.other, result.unread], [[], undefined]);
  const { digest, ...bound } = result.approval;
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.deepEqual(bound, { environment: 'https://contoso.crm.dynamics.com', app: APP, appId: env.org.ids.app, solution: 'SupportDesk', solutionId: env.org.ids.solution });
  const withTable = result.items.filter((item) => item.outcome === 'removed-with-table');
  assert.deepEqual(withTable.map((item) => item.kind), ['form', 'form', 'chart', 'view', 'relationship']);
  assert.ok(sent.every((url) => !/[$]batch|Publish/.test(url)));
  // The command line sends what is on a table to be deleted one by one, the table after it, and first changes which form is on and the default, which
  // goes with the table too; this one says once that all of it goes with the table.
  const goes = new Set(withTable.map((item) => item.id));
  const did = await commandLine(env);
  assert.deepEqual(did.filter((entry) => /^(activate|make-default)/.test(entry)), []);
  assert.deepEqual(effectsOf(result), did.filter((entry) => !goes.has(entry.split(' ').pop())));
});

test('a form that goes from a table that stays changes what the command line changes, or less', async () => {
  // The default form, and one other that is off: it is switched on and made the default, by both.
  const only = onRetained({ isDefault: true, others: [['Plain', { formactivationstate: 0 }]] });
  const result = await answered(only.env);
  assert.equal(result.status, 'ready');
  const same = [`activate form ${only.others[0]}`, `make-default form ${only.others[0]}`, `delete form ${only.form}`];
  assert.deepEqual(effectsOf(result).filter((effect) => / form /.test(effect)), same);
  // The command line does not publish the table, without which the form it switched on is not in force.
  assert.deepEqual(effectsOf(result).filter((effect) => !/^publish/.test(effect)), await commandLine(only.env));
  assert.deepEqual(effectsOf(result).slice(effectsOf(result).indexOf(same[0]), effectsOf(result).indexOf(same[1]) + 1), [same[0], `publish table ${only.env.org.ids.tables.contoso_ticket}`, same[1]]);

  // Not the default, and another is on. The command line makes the first it reads the default all the same; here nothing but the form changes.
  const more = onRetained({ isDefault: false, others: [['First', {}], ['Theirs', { isdefault: true }], ['Off', { formactivationstate: 0 }]] });
  const less = effectsOf(await answered(more.env));
  const did = await commandLine(more.env);
  assert.deepEqual(did.filter((effect) => !less.includes(effect)), [`activate form ${more.others[2]}`, `make-default form ${more.others[0]}`]);
  assert.deepEqual(less, did.filter((effect) => less.includes(effect)));
});

test('a form that goes changes no form that is not the solution\'s own, or that something else uses: it is kept instead', async () => {
  const kept = async (setup, change = () => {}) => { const made = onRetained(setup); change(made); const result = await answered(made.env); return [brief(result, 'form'), brief(result, 'solution'), effectsOf(result).some((effect) => / form /.test(effect))]; };
  const other = [['Information', {}]];
  assert.deepEqual(await kept({ isDefault: true, others: [] }), ['kept: last-main-form', 'kept: still-holds', false]);
  assert.deepEqual(await kept({ isDefault: true, others: other, ours: false }), ['kept: no-other-form', 'kept: still-holds', false]);
  assert.deepEqual(await kept({ isDefault: true, others: [['Information', { ismanaged: true }]] }), ['kept: no-other-form', 'kept: still-holds', false]);
  assert.deepEqual(await kept({ isDefault: true, others: other }, ({ env: { org }, others }) => org.addApp('Sales', [[60, others[0]]])), ['kept: no-other-form', 'kept: still-holds', false]);
  assert.deepEqual(await kept({ isDefault: true, others: other }, ({ env: { org }, others }) => org.dependents.set(others[0], [[60, org.id()]])), ['kept: no-other-form', 'kept: still-holds', false]);
  assert.deepEqual(await kept({ isDefault: false, others: other, ours: false }), ['removed', 'removed', true]);
});

test('the main forms that go from one table have one successor, switched on once and before the first of them goes', async () => {
  // Two forms of the app that are on, one of them the default, and one more of its own that is off.
  const twoGo = (spare, options = {}) => {
    const made = onRetained({ isDefault: options.first !== false, others: [['Second', { isdefault: options.first === false }], ...spare], ...options });
    const { spec } = made.env;
    spec.forms.push({ entity: 'contoso_ticket', name: 'Second', formType: 'Main' });
    return made;
  };
  const off = [['Plain', { formactivationstate: 0 }]];
  for (const first of [true, false]) {
    const { env, form, others: [second, plain] } = twoGo(off, { first });
    const result = await answered(env);
    assert.equal(result.status, 'ready');
    assert.deepEqual(effectsOf(result).filter((effect) => / form /.test(effect)), [`activate form ${plain}`, `make-default form ${plain}`, `delete form ${form}`, `delete form ${second}`]);
  }
  // Nothing can take their place: the default stays, and the other goes beside it.
  const { env, others: [second] } = twoGo([['Theirs', { ismanaged: true }]]);
  const result = await answered(env);
  assert.deepEqual([brief(result, 'form'), effectsOf(result).filter((effect) => / form /.test(effect))], ['kept: no-other-form, removed', [`delete form ${second}`]]);
  assert.deepEqual([brief(await answered(twoGo([]).env), 'form')], ['kept: last-main-form, removed']);
});

test('a lookup on a table that stays is not decided until something proves who made it, though the solution holds it; then it goes by itself', async () => {
  const { env, column, relationship } = lookedUp();
  const done = await answered(env);
  assert.deepEqual([done.status, brief(done, 'table', 'contoso_customer')], ['ready', 'removed']);
  const gone = done.items.find((one) => one.kind === 'relationship');
  assert.deepEqual([gone.effects, gone.changes], [[{ action: 'delete', kind: 'relationship', id: relationship }], ['contoso_ticket']]);
  assert.deepEqual(effectsOf(done), await commandLine(lookedUp().env));
  const result = await answered(env, { covers: null });
  assert.deepEqual([result.status, result.approval, brief(result, 'table', 'contoso_customer')], ['undecided', undefined, 'undecided: origin-unproven']);
  const item = result.items.find((one) => one.kind === 'relationship');
  assert.deepEqual([item.outcome, item.reason, item.id], ['undecided', 'origin-unproven', relationship]);
  assert.ok(!effectsOf(result).some((effect) => effect.includes(relationship)));

  const keeps = async (change, made = lookedUp()) => { change(made); const kept = await answered(made.env); return [brief(kept, 'relationship'), brief(kept, 'table', 'contoso_customer')]; };
  assert.deepEqual(await keeps(({ env: { org }, column: on }) => org.dependents.set(on, [[26, org.id()]])), ['kept: needed-by', 'kept: holds-kept']);
  assert.deepEqual(await keeps(({ env: { spec } }) => { spec.relationships[0].existing = true; }), ['kept: existing', 'kept: needed-by']);
  assert.deepEqual(await keeps(() => {}, lookedUp({ member: false })), ['kept: not-in-solution', 'kept: needed-by']);
  // Also when the table's own answer does not name the lookup.
  assert.deepEqual(await keeps(({ env: { spec, org } }) => { spec.relationships[0].existing = true; org.dependents.clear(); }), ['kept: existing', 'kept: holds-kept']);
  assert.deepEqual(await keeps(({ env: { org } }) => org.columns.clear()), ['undecided: partial', 'kept: needed-by']);
  assert.ok(column);
});

// Each: what is changed in the environment or the spec, and what then becomes of the items named, as 'kind name?': 'outcome: reason'.
const STAYS = {
  'a table another app uses, with the lookup on it, and so the table that is looked up': [({ org }) => {
    org.addApp('Sales', [[1, org.ids.tables.contoso_ticket]]);
    org.dependents.set(org.ids.choices[0], [[2, org.id(), org.ids.tables.contoso_ticket]]);
  }, { 'table contoso_ticket': 'kept: used-by-app', 'form Form 0': 'kept: table-stays', relationship: 'kept: table-stays', 'table contoso_customer': 'kept: holds-kept', 'form Form 1': 'kept: table-stays', 'business-rule': 'kept: table-stays', 'global-choice': 'kept: needed-by', solution: 'kept: still-holds' }],
  'only the table that is looked up, when another app uses that one': [({ org }) => org.addApp('Sales', [[1, org.ids.tables.contoso_customer]]), { 'table contoso_customer': 'kept: used-by-app', 'table contoso_ticket': 'removed', relationship: 'removed-with-table' }],
  'two tables a relationship is between that the spec only reuses': [({ spec }) => { spec.relationships[0].existing = true; }, { relationship: 'kept: existing', table: 'kept: holds-kept, kept: holds-kept' }],
  'both tables of an N:N one of which another app uses': [({ spec, org }) => {
    spec.relationships = [{ type: 'ManyToMany', entity1: 'contoso_ticket', entity2: 'contoso_customer', schemaName: 'contoso_ticket_customer' }];
    org.lists.relationships = [];
    org.linkOf('contoso_ticket_customer', 'contoso_ticket', 'contoso_customer');
    org.addApp('Sales', [[1, org.ids.tables.contoso_customer]]);
  }, { relationship: 'kept: table-stays', table: 'kept: used-by-app, kept: holds-kept' }],
  'a table with a view in another app': [({ org }) => org.addApp('Sales', [[26, org.ids.views[0]]]), { view: 'kept: used-by-app', 'table contoso_ticket': 'kept: used-by-app' }],
  'a table with another maker\'s view that another app uses': [({ org }) => org.addApp('Sales', [[26, org.viewOn('contoso_ticket', 'Mine')]]), { view: 'kept: table-stays', 'table contoso_ticket': 'kept: used-by-app' }],
  'a table with a managed view': [({ org }) => org.viewOn('contoso_ticket', 'Theirs', { ismanaged: true }), { 'table contoso_ticket': 'kept: holds-kept' }],
  'a table with a command button, whoever made it: it blocks the removal': [({ spec, org }) => { spec.commands = [{ entity: 'contoso_ticket', label: 'Escalate', library: 'contoso_icon0.svg', function: 'x.y' }]; org.lists.buttons.push({ appactionid: org.id(), contextvalue: 'contoso_ticket' }); }, { 'table contoso_ticket': 'kept: holds-button', buttons: 'kept: table-stays' }],
  'a table with a column visualization, which its answer names': [({ org }) => org.dependents.set(org.ids.tables.contoso_ticket, [[10358, org.id()]]), { 'table contoso_ticket': 'kept: needed-by' }],
  'a table a flow of someone else runs on': [({ org }) => org.row(org.lists.workflows, { workflowid: org.id(), name: 'Escalate', category: 5, type: 1, statecode: 1, primaryentity: 'contoso_ticket', uniquename: null, businessprocesstype: null, ismanaged: false, _parentworkflowid_value: null }), { 'table contoso_ticket': 'kept: has-own-process', 'business-rule': 'kept: table-stays' }],
  'a table with a rule of a product': [({ org }) => org.row(org.lists.workflows, { workflowid: org.id(), name: 'Theirs', category: 2, type: 1, statecode: 1, primaryentity: 'contoso_ticket', uniquename: null, businessprocesstype: null, ismanaged: true, _parentworkflowid_value: null }), { 'table contoso_ticket': 'kept: holds-kept' }],
  'what a thing outside the app needs': [({ org }) => org.dependents.set(org.ids.webResources[0], [[60, org.id()]]), { 'web-resource contoso_icon0.svg': 'kept: needed-by', solution: 'kept: still-holds', table: 'removed, removed' }],
  'what is not the solution\'s, however it is named': [({ org }) => { org.lists.components = org.lists.components.filter((row) => ![9, 20, 60].includes(row.componenttype)); }, { dashboard: 'kept: not-in-solution', 'global-choice': 'kept: not-in-solution', role: 'kept: not-in-solution', solution: 'removed' }],
  'a table of which the solution has a part': [({ org }) => { org.lists.components.find((row) => row.objectid === org.ids.tables.contoso_ticket).rootcomponentbehavior = 1; }, { 'table contoso_ticket': 'kept: part-of-table', 'form Form 0': 'kept: not-in-solution', relationship: 'kept: table-stays', 'table contoso_customer': 'kept: holds-kept' }],
  'what came with a product': [({ org }) => { org.choices.get('contoso_choice0').IsManaged = true; org.lists.tables[1].IsManaged = true; }, { 'global-choice': 'kept: managed', 'table contoso_customer': 'kept: managed', 'table contoso_ticket': 'removed' }],
  // The solution lists a table once, not what is in it: what is on a table it holds whole is the solution's, and stays for the table's reason.
  'a table a product took over, with what is on it': [({ org }) => { org.lists.tables[0].IsManaged = true; }, { 'table contoso_ticket': 'kept: managed', 'form Form 0': 'kept: managed', view: 'kept: managed', chart: 'kept: managed', 'business-rule': 'kept: managed' }],
  'what the spec only reuses': [({ spec }) => { spec.globalChoices[0].existing = true; spec.webResources[0].external = true; }, { 'global-choice': 'kept: existing', 'web-resource contoso_icon0.svg': '' }],
  'the default view of a table that stays': [({ spec, org }) => { spec.entities[0].existing = true; spec.relationships = []; org.lists.views[0].isdefault = true; org.part(26, org.ids.views[0]); org.part(60, org.ids.forms[0]); org.formOn('contoso_ticket', 'Other'); }, { view: 'kept: default-view', 'form Form 0': 'removed', solution: 'kept: still-holds' }],
  'a role another app uses': [({ org }) => { org.addApp('Sales'); for (const list of [org.lists.apps, org.lists.publishedApps]) list.at(-1).roles.push(org.ids.roles[0]); }, { role: 'kept: used-by-app' }],
  'a role someone else changed': [({ org }) => { org.lists.roles[0]._modifiedby_value = org.id(); }, { role: 'kept: modified-by-other' }],
  'a role another app uses that this account cannot open: only its dependents say so': [({ org }) => org.dependents.set(org.ids.roles[0], [[80, org.id()]]), { role: 'kept: used-by-app' }],
  'a role of the solution without the mark of the tool': [({ org }) => { org.lists.roles[0].description = 'Agents'; }, { role: 'kept: no-marker' }],
  'an app that is not the solution\'s, with all it uses': [({ org }) => { org.lists.components = org.lists.components.filter((row) => row.componenttype !== 80); }, { app: 'kept: not-in-solution', table: 'kept: used-by-app, kept: used-by-app', role: 'kept: used-by-app' }],
};
for (const [what, [change, expected]] of Object.entries(STAYS)) {
  test(`kept: ${what}`, async () => {
    const env = teardownOrg();
    change(env);
    const result = await answered(env);
    assert.deepEqual([result.status, result.unread], ['ready', undefined]);
    for (const [key, outcome] of Object.entries(expected)) assert.equal(briefly(result, key), outcome, key);
  });
}

test('an item that is kept says by whom: the other app by its name, and what still needs it', async () => {
  const env = teardownOrg({ otherApps: 0 });
  const { org } = env;
  const sales = org.addApp('Sales', [[1, org.ids.tables.contoso_ticket]]);
  const outside = org.id();
  org.dependents.set(org.ids.webResources[0], [[60, outside]]);
  const result = await answered(env);
  const [table, file] = [result.items.find((item) => item.name === 'contoso_ticket'), result.items.find((item) => item.name === 'contoso_icon0.svg')];
  assert.deepEqual([table.usedBy, table.usedByUnnamed], [[{ id: sales.id, name: 'Sales' }], undefined]);
  assert.deepEqual(file.neededBy, [{ type: 60, id: outside }]);
});

// A business rule on contoso_ticket that the spec does not have, with its activated copies: { rule, copies } by id.
function theirRule(org, { copies = 1, ...more } = {}) {
  const row = { category: 2, primaryentity: 'contoso_ticket', uniquename: null, businessprocesstype: null, ismanaged: false, statecode: 1, name: 'Escalate', ...more };
  const rule = org.row(org.lists.workflows, { ...row, workflowid: org.id(), type: 1, _parentworkflowid_value: null });
  return { rule, copies: Array.from({ length: copies }, () => org.row(org.lists.workflows, { ...row, workflowid: org.id(), type: 2, _parentworkflowid_value: rule.workflowid })) };
}
test('what a colleague put into a table of the app goes with it and is named: a column, a form, a view and a rule', async () => {
  const env = teardownOrg({ charts: 0 });
  const { org, spec } = env;
  spec.entities[0].columns.push({ schemaName: 'contoso_Cost', displayName: 'Cost', type: 'Money' }, { schemaName: 'contoso_Photo', displayName: 'Photo', type: 'Image' });
  // What the platform keeps beside the app's own columns.
  for (const name of ['contoso_cost', 'contoso_cost_base']) org.columnOn('contoso_ticket', name, { AttributeType: 'Money' });
  org.columnOn('contoso_ticket', 'contoso_photoid', { AttributeType: 'Uniqueidentifier' });
  org.columnOn('contoso_ticket', 'contoso_photo', { AttributeOf: 'contoso_photoid' });
  org.columnOn('contoso_ticket', 'contoso_statename', { AttributeOf: 'contoso_state' });
  org.columnOn('contoso_ticket', 'createdon', { IsCustomAttribute: false });
  const ask = async () => { const result = await answered(env); return { result, table: result.items.find((item) => item.name === 'contoso_ticket') }; };
  const before = await ask();
  assert.deepEqual([before.table.outcome, before.table.includes, before.table.beside], ['removed', ['rows', ...INSIDE], []]);

  // Each part that appears afterwards makes it another approval. `_base` belongs to an amount, and contoso_state is a choice.
  const digests = new Set([before.result.approval.digest]);
  const beside = [];
  let rule;
  for (const [kind, name, add] of [
    ['form', 'Mine', () => org.formOn('contoso_ticket', 'Mine')],
    ['view', 'My tickets', () => org.viewOn('contoso_ticket', 'My tickets')],
    ['business-rule', 'Escalate', () => { rule = theirRule(org); return rule.rule.workflowid; }],
    ['column', 'contoso_state_base', () => org.columnOn('contoso_ticket', 'contoso_state_base', { AttributeType: 'Money' })],
  ]) {
    beside.push({ kind, id: add(), name });
    const { result, table } = await ask();
    assert.deepEqual([result.status, table.outcome, table.beside], ['ready', 'removed', beside], name);
    digests.add(result.approval.digest);
  }
  assert.equal(digests.size, 5);
  // The platform refuses to delete a table a rule is on, and leaves the rule's copy behind: each has effects of its own, before the table's.
  const { workflowid: id } = rule.rule;
  const [{ workflowid: copy }] = rule.copies;
  assert.deepEqual((await ask()).table.effects, [{ action: 'deactivate', kind: 'workflow', id }, { action: 'delete', kind: 'workflow', id }, { action: 'delete', kind: 'workflow', id: copy }, { action: 'delete', kind: 'table', id: org.ids.tables.contoso_ticket }]);
  const { digest } = (await ask()).result.approval;
  rule.copies[0]['@odata.etag'] = 'W/"9997"';
  assert.notEqual((await ask()).result.approval.digest, digest, 'the version of each is bound');
  // A component of the solution that goes with the table is not told as one that stays.
  const member = beside.find((one) => one.kind === 'column').id;
  org.part(2, member);
  assert.ok(!(await ask()).result.other.some((one) => one.id === member));
  // What is outside keeps the table all the same.
  org.dependents.set(id, [[26, org.id()]]);
  assert.equal(brief(await answered(env), 'table', 'contoso_ticket'), 'kept: needed-by');
});

test('a part of a product keeps the table; a rule\'s copy that no rule explains leaves it undecided', async () => {
  const tableWith = async (change) => { const env = teardownOrg({ rules: 0 }); change(env.org); const result = await answered(env); return [brief(result, 'table', 'contoso_ticket'), Boolean(result.approval)]; };
  assert.deepEqual(await tableWith((org) => org.columnOn('contoso_ticket', 'vendor_score', { IsManaged: true })), ['kept: holds-kept', true]);
  assert.deepEqual(await tableWith((org) => theirRule(org, { ismanaged: true })), ['kept: holds-kept', true]);
  const unclear = ['undecided: rule-copy-unclear', false];
  assert.deepEqual(await tableWith((org) => { const { rule } = theirRule(org); org.lists.workflows.splice(org.lists.workflows.indexOf(rule), 1); }), unclear, 'its rule is gone');
  assert.deepEqual(await tableWith((org) => { theirRule(org).copies[0].ismanaged = true; }), unclear, 'it is a product\'s');
  assert.deepEqual(await tableWith((org) => { theirRule(org).rule.statecode = 0; }), unclear, 'it is on and its rule is off');
  assert.deepEqual(await tableWith((org) => { delete theirRule(org).copies[0]['@odata.etag']; }), ['undecided: version-unread', false]);
  // The same of a rule of the spec.
  const env = teardownOrg();
  env.org.lists.workflows[1].ismanaged = true;
  assert.equal(brief(await answered(env), 'business-rule'), 'undecided: rule-copy-unclear');
});

test('a publish of a table that stays names and binds the pending changes it would release, and always says that it releases more than can be listed', async () => {
  const setup = () => onRetained({ isDefault: true, others: [['Plain', { formactivationstate: 0 }]] });
  const quiet = await answered(setup().env);
  const form = (result) => result.items.find((item) => item.kind === 'form');
  assert.deepEqual([quiet.status, form(quiet).releases, form(quiet).releasesMore], ['ready', [], true], 'said also when none can be listed');
  const { env } = setup();
  const view = env.org.viewOn('contoso_ticket', 'Draft of mine', { componentstate: 1 });
  const first = await answered(env);
  assert.deepEqual([first.status, form(first).releases, form(first).releasesMore], ['ready', [{ kind: 'view', id: view, name: 'Draft of mine' }], true]);
  assert.notEqual(first.approval.digest, quiet.approval.digest);
  env.org.lists.views.at(-1)['@odata.etag'] = 'W/"9996"';
  assert.notEqual((await answered(env)).approval.digest, first.approval.digest, 'another change of the same view');
  // The form that takes the place may have a pending change itself.
  const own = setup();
  own.env.org.lists.forms.find((row) => row.formid === own.others[0]).componentstate = 1;
  assert.deepEqual(form(await answered(own.env)).releases, [{ kind: 'form', id: own.others[0], name: 'Plain' }]);
  // No publish, nothing to release.
  const without = form(await answered(onRetained({ isDefault: true, others: [['Plain', {}]] }).env));
  assert.deepEqual([without.releases, without.releasesMore], [undefined, undefined]);
  // As it is shipped too: that a pending change of the table itself is in no list leaves nothing undecided.
  const shipped = await answered(setup().env, { covers: null });
  assert.deepEqual([shipped.status, brief(shipped, 'form'), form(shipped).releasesMore], ['ready', 'removed', true]);
  // What could be listed has to be: a list that was not read whole is no answer.
  const cut = await preview(setup().env, { answer: (url) => (/savedqueries/.test(url) ? { status: 403, body: { error: { code: '0x80040220', message: 'no' } } } : undefined) });
  assert.deepEqual([cut.result.status, cut.result.approval], ['undecided', undefined]);
});

// An N:N of contoso_ticket: the spec's own with contoso_customer, or another maker's with `other`.
function linked({ theirs = false, other = 'contoso_customer', managed = false } = {}) {
  const env = teardownOrg({ rules: 0 });
  const { spec, org } = env;
  const name = theirs ? 'mine_ticket_link' : 'contoso_ticket_customer';
  if (!theirs) spec.relationships.push({ type: 'ManyToMany', entity1: 'contoso_ticket', entity2: other, schemaName: name });
  return { env, ...org.linkOf(name, 'contoso_ticket', other, managed) };
}
const tablesOf = (result) => ['contoso_ticket', 'contoso_customer'].map((name) => brief(result, 'table', name));
const UNTOLD = ['personal-view', 'personal-chart', 'personal-dashboard', 'flow'];
test('a table with an N:N is decided by what still needs its link table, and says what no answer tells', async () => {
  for (const options of [{}, { theirs: true }]) {
    const { env, link } = linked(options);
    const { result, sent } = await preview(env);
    assert.deepEqual([result.status, tablesOf(result)], ['ready', ['removed', 'removed']]);
    assert.deepEqual(result.items.filter((item) => item.untold).map((item) => [item.name, item.untold]).sort(), [['contoso_customer', UNTOLD], ['contoso_ticket', UNTOLD]]);
    assert.equal(sent.filter((url) => url === `RetrieveDependenciesForDelete(ObjectId=${link},ComponentType=1)`).length, 1, 'asked once for both ends');
    assert.deepEqual(result.other, [], 'the link table is not told as something that stays');
  }
  assert.ok((await answered(teardownOrg())).items.every((item) => item.untold === undefined), 'without an N:N there is nothing to say');
  // A system view or chart of a table that stays joins the link table: it would be broken. Its own table and the relationship do not name it (live-verified).
  for (const type of [26, 59]) {
    const { env, link } = linked();
    const user = env.org.id();
    env.org.dependents.set(link, [[type, user, OTHER_ID]]);
    const result = await answered(env);
    assert.deepEqual([tablesOf(result), result.items.find((item) => item.name === 'contoso_ticket').neededBy], [['kept: needed-by', 'kept: needed-by'], [{ type, id: user }]]);
    assert.equal(result.items.find((item) => item.name === 'contoso_ticket').untold, undefined, 'said of what is removed');
  }
  // One that goes as well, by itself or with its table, keeps nothing.
  const { env: own, link: ownLink } = linked();
  own.org.dependents.set(ownLink, [[26, own.org.ids.views[0], own.org.ids.tables.contoso_ticket], [26, own.org.id(), own.org.ids.tables.contoso_customer]]);
  assert.deepEqual(tablesOf(await answered(own)), ['removed', 'removed']);
  // One that a product brought keeps the table, and so does another maker's to a table that stays: its links would go without a refusal.
  assert.deepEqual(tablesOf(await answered(linked({ theirs: true, managed: true }).env)), ['kept: holds-kept', 'kept: holds-kept']);
  const { env, relationship } = linked({ theirs: true, other: 'account' });
  const result = await answered(env);
  assert.deepEqual([tablesOf(result)[0], result.items.find((item) => item.name === 'contoso_ticket').neededBy], ['kept: needed-by', [{ type: 10, id: relationship }]]);
});

test('an N:N with a table that stays is removed by itself, unless a view or chart still joins its link table', async () => {
  const made = () => { const one = linked(); one.env.spec.entities[1].existing = true; one.env.org.part(10, one.relationship); one.env.spec.relationships.shift(); return one; };
  const free = made();
  const result = await answered(free.env);
  const item = result.items.find((one) => one.kind === 'relationship');
  assert.deepEqual([result.status, item.outcome, item.effects, item.changes, item.untold], ['ready', 'removed', [{ action: 'delete', kind: 'relationship', id: free.relationship }], ['contoso_customer'], UNTOLD]);
  const held = made();
  const view = held.env.org.viewOn('contoso_customer', 'Customers with tickets');
  held.env.org.dependents.set(held.link, [[26, view, held.env.org.ids.tables.contoso_customer]]);
  const kept = await answered(held.env);
  assert.deepEqual([brief(kept, 'relationship'), tablesOf(kept)[0], kept.items.find((one) => one.kind === 'relationship').neededBy], ['kept: needed-by', 'kept: needed-by', [{ type: 26, id: view }]]);
});

test('a link table that is not read whole leaves its tables undecided, and is told', async () => {
  const { env, link } = linked();
  const table = (change) => (url) => (/IsIntersect/.test(url) ? change(org_(env, url)) : undefined);
  const needs = (change) => (url) => (url.includes(link) && /RetrieveDependenciesForDelete/.test(url) ? change(org_(env, url)) : undefined);
  const ok = (change) => (body) => ({ status: 200, body: change(body) });
  const refused = () => ({ status: 403, body: { error: { code: '0x80040220', message: 'no' } } });
  for (const [what, [answer, read, why, reason]] of Object.entries({
    'it may not be read': [table(refused), 'linkTables', 'forbidden', 'forbidden'],
    'it is not answered': [table(ok(() => ({ value: [] }))), 'linkTables', 'partial', 'partial'],
    'two are answered': [table(ok(({ value }) => ({ value: [...value, { ...value[0], MetadataId: OTHER_ID }] }))), 'linkTables', 'partial', 'partial'],
    'it is no link table': [table(ok(({ value }) => ({ value: value.map((row) => ({ ...row, IsIntersect: false })) }))), 'linkTables', 'partial', 'partial'],
    'it does not say whether it is one': [table(ok(({ value }) => ({ value: value.map(({ IsIntersect, ...row }) => row) }))), 'linkTables', 'partial', 'partial'],
    'what needs it may not be read': [needs(refused), 'dependents', 'forbidden', 'dependents-unread'],
    'what needs it goes on': [needs(ok((body) => ({ ...body, '@Microsoft.Dynamics.CRM.morerecords': true }))), 'dependents', 'partial', 'dependents-unread'],
  })) {
    const { result } = await preview(env, { answer });
    assert.deepEqual([result.status, result.approval, tablesOf(result)], ['undecided', undefined, [`undecided: ${reason}`, `undecided: ${reason}`]], what);
    assert.deepEqual(result.unread, [{ read, why, count: 1 }], what);
  }
});

test('what is cut short or contradicts itself about the keys, relationships and columns of a table is not decided, and told', async () => {
  const { env } = linked({ theirs: true, other: 'account' });
  const inside = (change) => (url, body) => (/EntityDefinitions\(LogicalName='contoso_ticket'\)\?/.test(url) ? change(body) : null);
  const columns = (change) => (url, body) => (/contoso_ticket'\)\/Attributes\?/.test(url) ? change(body) : null);
  const more = `${ROOT}EntityDefinitions`;
  const cases = {
    'relationships that go on': [inside((body) => ({ ...body, ManyToManyRelationships: [], 'ManyToManyRelationships@odata.nextLink': more })), 'inside'],
    'keys that are counted and not there': [inside((body) => ({ ...body, 'Keys@odata.count': 1 })), 'inside'],
    'keys that go on': [inside((body) => ({ ...body, 'Keys@Microsoft.Dynamics.CRM.morerecords': true })), 'inside'],
    'an annotation that is not known': [inside((body) => ({ ...body, 'Keys@example.cut': 1 })), 'inside'],
    'another table': [inside((body) => ({ ...body, LogicalName: 'contoso_customer' })), 'inside'],
    'a relationship of other tables': [inside((body) => ({ ...body, ManyToManyRelationships: [{ ...body.ManyToManyRelationships[0], Entity1LogicalName: 'contact' }] })), 'inside'],
    'a relationship that does not say whose it is': [inside((body) => ({ ...body, ManyToManyRelationships: [{ ...body.ManyToManyRelationships[0], IsManaged: undefined }] })), 'inside'],
    'columns that are not there': [columns(() => ({ value: [] })), 'columns'],
    'columns that are counted higher': [columns((body) => ({ ...body, '@odata.count': 99 })), 'columns'],
    'a column that does not say whose it is': [columns((body) => ({ value: body.value.map(({ IsManaged, ...row }) => row) })), 'columns'],
    'a column twice': [columns((body) => ({ value: [...body.value, body.value[1]] })), 'columns'],
    'the lookup of a relationship that is not among the columns': [columns((body) => ({ value: body.value.filter((row) => row.LogicalName !== 'contoso_parent0') })), 'columns'],
  };
  for (const [what, [change, read]] of Object.entries(cases)) {
    const { result } = await preview(env, { answer: (url) => { const body = change(url, org_(env, url)); return body ? { status: 200, body } : undefined; } });
    assert.deepEqual([result.status, result.approval, result.unread], ['undecided', undefined, [{ read, why: 'partial', count: 1 }]], what);
  }
  // The spec's own N:N that the table does not name.
  const own = linked().env;
  const { result } = await preview(own, { answer: (url) => (/EntityDefinitions\(LogicalName='contoso_ticket'\)\?/.test(url) ? { status: 200, body: { ...org_(own, url), ManyToManyRelationships: [] } } : undefined) });
  assert.deepEqual([result.status, result.unread], ['undecided', [{ read: 'inside', why: 'partial', count: 1 }]]);
});
const org_ = ({ org }, url) => org.answer(url).body;

test('an app that was edited and published again is removed: the layers it had before are no other app', async () => {
  const env = teardownOrg();
  const { org } = env;
  const old = org.id();
  for (const row of [...org.lists.usage]) if (row._appmoduleidunique_value === org.ids.layer) org.lists.usage.push({ ...row, _appmoduleidunique_value: old });
  // The dependents of each name the app itself, which goes.
  for (const id of [...Object.values(org.ids.tables), ...org.ids.forms, ...org.ids.views]) org.dependents.set(id, [[80, org.ids.app]]);
  const result = await answered(env);
  assert.deepEqual([result.status, brief(result, 'app'), brief(result, 'table')], ['ready', 'removed', 'removed, removed']);
  // An app this account cannot open looks like such a layer: what it holds is asked about by itself, and is kept.
  const hidden = org.id();
  org.lists.usage.push({ objectid: org.ids.views[0], componenttype: 26, _appmoduleidunique_value: org.id() });
  org.dependents.set(org.ids.views[0], [[80, org.ids.app], [80, hidden]]);
  const kept = await answered(env);
  assert.deepEqual([brief(kept, 'view'), kept.items.find((item) => item.kind === 'view').neededBy, brief(kept, 'table', 'contoso_ticket')], ['kept: used-by-app', [{ type: 80, id: hidden }], 'kept: used-by-app']);
});

test('a row that the removal itself changes first is not held to the version read before: a rule and its copy, and a form that is switched on', async () => {
  const { discoverInventory } = require('../../../../../../plugins/model-apps/engine/teardown/inventory-discover.js');
  const { planTeardown } = require('../../../../../../plugins/model-apps/engine/teardown/plan.js');
  const versionsOf = async ({ spec, org }, kind) => {
    const get = async (at) => org.answer(`${ROOT}${at.slice(1)}`);
    const dataverse = { get, chain: () => ({ get, apiUrl: (at) => `${ROOT}${at.slice(1)}`, release: () => {} }) };
    const { decided } = await discoverInventory(planTeardown(spec), spec, dataverse, { solutionId: org.ids.solution, appId: org.ids.app, covers: COVERED, provesOrigin: () => true });
    return decided.items.filter((item) => item.kind === kind).flatMap((item) => item.effects).map(({ action, id, version }) => [action, id, version]);
  };
  const env = teardownOrg();
  const [{ id, copy }] = env.org.ids.rules;
  const [rule, twin] = env.org.lists.workflows;
  const etag = (row) => row['@odata.etag'];
  assert.deepEqual(await versionsOf(env, 'business-rule'), [['deactivate', id, etag(rule)], ['delete', id, 'as-left'], ['delete', copy, 'as-left']]);
  rule.statecode = twin.statecode = 0;
  assert.deepEqual(await versionsOf(env, 'business-rule'), [['delete', id, etag(rule)], ['delete', copy, etag(twin)]]);
  const { env: retained, form, others: [plain] } = onRetained({ isDefault: true, others: [['Plain', { formactivationstate: 0 }]] });
  const version = (one) => etag(retained.org.lists.forms.find((row) => row.formid === one));
  assert.deepEqual(await versionsOf(retained, 'form'), [['activate', plain, version(plain)], ['publish', retained.org.ids.tables.contoso_ticket, undefined], ['make-default', plain, 'as-left'], ['delete', form, version(form)]]);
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

test('a process flow is never the app\'s for certain: it is not decided, and kept when it is shown to be somebody else\'s', async () => {
  // `on`: the table it runs on is the app's own, or one that stays. `holds`: the solutions that hold it, by unique name.
  const flowOn = ({ own = true, holds = [], change = () => {} } = {}) => {
    const env = teardownOrg({ rules: 0, forms: 0, views: 0, charts: 0, dashboards: 0 });
    const { spec, org } = env;
    if (!own) Object.assign(spec, { entities: spec.entities.map((entity) => (entity.schemaName === 'contoso_ticket' ? { ...entity, existing: true } : entity)), relationships: [] });
    spec.businessProcessFlows = [{ entity: 'contoso_ticket', name: 'Handle', stages: [{ name: 'Start', steps: [{ name: 'Name', field: 'contoso_name' }] }] }];
    const [flow, copy] = [org.id(), org.id()];
    const row = { name: 'Handle', category: 4, primaryentity: 'contoso_ticket', uniquename: 'new_handle', businessprocesstype: 0, ismanaged: false, statecode: 1 };
    org.row(org.lists.workflows, { ...row, workflowid: flow, type: 1, _parentworkflowid_value: null });
    org.row(org.lists.workflows, { ...row, workflowid: copy, type: 2, _parentworkflowid_value: flow });
    for (const name of holds) {
      const id = name === 'SupportDesk' ? org.ids.solution : org.id();
      if (name !== 'SupportDesk') org.row(org.lists.solutions, { solutionid: id, uniquename: name, ismanaged: false });
      org.lists.components.push({ objectid: flow, componenttype: 29, rootcomponentbehavior: 0, _solutionid_value: id });
    }
    change(org);
    return env;
  };
  const says = async (made, options) => { const { result } = await preview(flowOn(made), options); const item = result.items.find((one) => one.kind === 'process-flow'); return [brief(result, 'process-flow'), brief(result, 'table', 'contoso_ticket'), item.alsoIn, item.effects, item.backing.name, Boolean(result.approval)]; };
  const unproven = ['undecided: origin-unproven', 'undecided: holds-undecided', undefined, undefined, 'new_handle', false];
  // On a table of the app without membership; with it; and one of the Default solution that a build took over.
  assert.deepEqual(await says({}), unproven);
  assert.deepEqual(await says({ holds: ['SupportDesk', 'Active'] }), unproven);
  assert.deepEqual(await says({ holds: ['Default', 'SupportDesk'] }), unproven);
  assert.deepEqual(await says({ own: false, holds: ['SupportDesk'] }), ['undecided: origin-unproven', 'kept: existing', undefined, undefined, 'new_handle', false]);
  // Somebody else's.
  assert.deepEqual(await says({ holds: ['SupportDesk', 'Sales'] }), ['kept: in-other-solution', 'kept: has-own-process', ['Sales'], undefined, 'new_handle', true]);
  assert.deepEqual(await says({ change: (org) => { for (const row of org.lists.workflows) row.ismanaged = true; } }), ['kept: managed', 'kept: has-own-process', undefined, undefined, 'new_handle', true]);
  // A solution that is not named to this account is not taken for one that says nothing.
  assert.deepEqual((await says({ holds: ['SupportDesk', 'Hidden'], change: (org) => org.lists.solutions.pop() })).slice(0, 2), ['undecided: partial', 'undecided: holds-undecided']);
});

const PAGE = '11111111-1111-4111-8111-111111111111';
const xml = (entry) => `<SiteMap><Area Id="a"><Group Id="g">${entry}</Group></Area></SiteMap>`;
const link = (org, layer, id) => org.lists.usage.push({ objectid: id, componenttype: 62, _appmoduleidunique_value: layer });
// Each leaves the preview without a digest.
const OPEN = {
  'a page in the navigation as saved': [({ org }) => { org.lists.sitemaps[0].sitemapxml = xml(`<SubArea Id="p" GenPageId='${PAGE}'/>`); }, 'pages', 'pages'],
  'a page in the navigation as published': [({ org }) => { org.lists.publishedSitemaps[0].sitemapxml = xml(`<SubArea Id="p" GenPageId="${PAGE}"/>`); }, 'pages', 'pages'],
  'a navigation that is cut off': [({ org }) => { org.lists.sitemaps[0].sitemapxml = '<SiteMap><Area Id="a">'; }, 'pages', 'navigation-unreadable'],
  'a page in the spec': [({ spec }) => { spec.pages = [{ key: 'home', name: 'Home', codeFile: 'home.tsx', dataSources: [], prompt: 'a page' }]; }, 'pages', 'pages'],
  'the record of pages': [({ org }) => org.row(org.lists.webResources, { webresourceid: org.id(), name: `${APP}_pagemanifest`, ismanaged: false, componentstate: 0 }), 'web-resource contoso_supportdesk_pagemanifest', 'pages'],
  'two navigations': [({ org }) => { const other = org.id(); link(org, org.ids.layer, other); for (const list of [org.lists.sitemaps, org.lists.publishedSitemaps]) org.row(list, { ...list[0], sitemapid: other }); }, 'app', 'two-sitemaps'],
  'two navigations, one of which is not answered': [({ org }) => link(org, org.ids.layer, org.id()), 'app', 'two-sitemaps'],
  'a navigation that is named and not answered': [({ org }) => { org.lists.sitemaps.length = 0; org.lists.publishedSitemaps.length = 0; }, 'app', 'navigation-unclear'],
  'a navigation that is there as published and not as saved': [({ org }) => { org.lists.sitemaps.length = 0; }, 'app', 'navigation-unclear'],
  'a navigation that is there as saved and not as published': [({ org }) => { org.lists.publishedSitemaps.length = 0; }, 'app', 'navigation-unclear'],
  'a draft of the app that names no navigation, beside the published app that does': [({ org }) => { org.lists.apps[0] = { ...org.lists.apps[0], appmoduleidunique: org.id() }; }, 'app', 'navigation-unclear'],
  'a table with an alternate key': [({ org }) => org.keys.set('contoso_ticket', ['contoso_Code']), 'table contoso_ticket', 'contents-unproven', COVERED.filter((part) => part !== 'keys')],
  'a row summary': [({ spec, org }) => { spec.ai = { summaries: { default: 'auto' } }; org.lists.models.push({ msdyn_aimodelid: org.id(), msdyn_name: 'contoso_ticket row summary' }); }, 'row-summary contoso_ticket', 'row-summary'],
  'two views of one name': [({ org }) => org.viewOn('contoso_ticket', 'View 0'), 'view', 'ambiguous'],
  'a pinned form that is gone, though another has its name': [({ spec }) => { spec.forms[0].formId = OTHER_ID; }, 'form Form 0', 'pin-missing'],
  'a pinned form that is on another table': [({ spec, org }) => { spec.forms[0].formId = org.ids.forms[1]; }, 'form Form 0', 'other-item'],
  'a pinned form that has another name': [({ spec, org }) => { spec.forms[0].formId = org.formOn('contoso_ticket', 'Renamed'); }, 'form Form 0', 'other-item'],
  'a pinned form whose name has another accent': [({ spec, org }) => { spec.forms[0].formId = org.ids.forms[0]; org.lists.forms[0].name = 'F\u00f3rm 0'; }, 'form Form 0', 'other-item'],
  'a dashboard without a version': [({ org }) => { delete org.lists.forms.find((row) => row.type === 0)['@odata.etag']; }, 'dashboard', 'version-unread'],
};
for (const [what, [change, key, reason, covers]] of Object.entries(OPEN)) {
  test(`undecided: ${what}`, async () => {
    const env = teardownOrg();
    change(env);
    const result = await answered(env, covers ? { covers } : {});
    assert.deepEqual([result.status, result.approval], ['undecided', undefined]);
    assert.equal(briefly(result, key), `undecided: ${reason}`);
    assert.match(brief(result, 'solution'), /^(kept|undecided)/);
  });
}

test('a navigation is found by the app\'s own name when no layer of it names one, also for an app never published', async () => {
  const env = teardownOrg();
  const { org } = env;
  org.lists.usage = org.lists.usage.filter((row) => row.componenttype !== 62);
  const named = await answered(env);
  assert.equal(named.status, 'ready');
  assert.deepEqual(named.items[0].effects.map(({ kind, id }) => [kind, id]), [['app', org.ids.app], ['sitemap', org.ids.sitemap]]);
  org.lists.publishedApps.shift();
  org.lists.publishedSitemaps.length = 0;
  assert.equal((await answered(env)).status, 'ready');
});

const LIST = (url) => !/(WhoAmI\(\)|GlobalOptionSetDefinitions\(|EntityDefinitions\([^)]*\)(\?|\/Attributes\())/.test(url);
test('no read that is refused, fails, is cut off, malformed or contradicts itself ends in a digest, and each is named', async () => {
  const broken = {
    forbidden: [() => ({ status: 403, body: { error: { code: '0x80040220', message: 'no privilege' } } }), 'forbidden'],
    failed: [() => ({ status: 400, body: { error: { code: '0x0', message: 'bad' } } }), 'failed'],
    'no list': [() => ({ status: 200, body: { rows: [] } }), 'partial', 'failed'], // the client itself refuses a definition of that shape
    'a link to another list': [(url, { body }) => LIST(url) && { status: 200, body: { ...body, '@odata.nextLink': `${ROOT}solutions?$select=solutionid` } }, 'partial'],
    'more rows and no link to them': [(url, { body }) => LIST(url) && { status: 200, body: { ...body, '@Microsoft.Dynamics.CRM.morerecords': true } }, 'partial'],
    'a count of more rows': [(url, { body }) => LIST(url) && { status: 200, body: { ...body, '@odata.count': 999 } }, 'partial'],
    'a count that is none': [(url, { body }) => LIST(url) && { status: 200, body: { ...body, '@odata.count': 'many' } }, 'partial'],
    'a row that is nothing': [(url, { body }) => ({ status: 200, body: body.value ? { value: [...body.value, null] } : {} }), 'partial'],
  };
  // Of a table that is looked up from one that stays, so that this read is there too.
  for (const env of [teardownOrg(), lookedUp().env]) {
    const reads = (await preview(env)).sent;
    assert.ok(reads.length > 20);
    for (const [what, [make, ...whys]] of Object.entries(broken)) {
      for (let at = 1; at <= reads.length; at += 1) {
        const { ok, result, error } = await preview(env, { answer: (url, n) => (n === at ? make(url, env.org.answer(url)) || undefined : undefined) });
        assert.equal(ok, true, `${what} ${reads[at - 1]}: ${JSON.stringify(error)}`);
        if (!make(`${ROOT}${reads[at - 1]}`, { body: {} })) continue;
        assert.deepEqual([result.status, result.approval, result.unread.map((read) => [whys.includes(read.why), read.count])], ['undecided', undefined, [[true, 1]]], `${what} ${reads[at - 1]} ${JSON.stringify(result.unread)}`);
      }
    }
  }
});

test('a row that lacks what was asked for makes its list one that was not read whole', async () => {
  const env = teardownOrg();
  for (const [list, column, read] of [['workflows', 'primaryentity', 'workflows'], ['apps', 'appmoduleidunique', 'appSaved'], ['views', 'isdefault', 'views'], ['tables', 'IsManaged', 'tables'], ['components', 'objectid', 'components'], ['roles', '_modifiedby_value', 'roles'], ['relationships', 'ReferencingAttribute', 'relationships']]) {
    const [row] = env.org.lists[list];
    const was = row[column];
    row[column] = null;
    // The row is still answered, as the service would answer the filter it was asked by.
    const { result } = await preview(env, { answer: (url) => (column === 'primaryentity' && /\/workflows\?/.test(url) ? { status: 200, body: { value: env.org.lists.workflows } } : undefined) });
    row[column] = was;
    assert.deepEqual([result.status, result.approval, result.unread], ['undecided', undefined, [{ read, why: 'partial', count: 1 }]], `${list} ${column}`);
  }
  assert.equal(rowIsWhole('workflows', { ...env.org.lists.workflows[0], category: 4, uniquename: null }), false);
});

test('a read that was not whole is told although what it was about is kept for another reason', async () => {
  const env = teardownOrg();
  const { org } = env;
  org.addApp('Sales');
  org.lists.publishedApps.at(-1).roles.push(org.ids.roles[0]);
  const { result } = await preview(env, { answer: (url) => (/RetrieveUnpublishedMultiple\(\)\?\$select=appmoduleid,name&/.test(url) ? { status: 403, body: {} } : undefined) });
  assert.deepEqual([result.status, result.approval, brief(result, 'role'), result.unread], ['undecided', undefined, 'kept: used-by-app', [{ read: 'roleUse', why: 'forbidden', count: 1 }]]);
});

test('the app and its solution are the ones the host named, or nothing of them is removed', async () => {
  // A host's selection, its input and the environment say who the app is; each must say the same.
  const env = teardownOrg();
  for (const options of [{ app: { uniqueName: APP, appId: OTHER_ID } }, { app: 'contoso_other' }, { app: { uniqueName: APP, appId: env.org.ids.app }, appId: OTHER_ID }]) {
    const { ok, sent } = await preview(env, options);
    assert.deepEqual([ok, sent], [false, []]);
  }
  assert.equal((await answered(env, { app: { uniqueName: APP, appId: env.org.ids.app } })).status, 'ready');
  const both = (org, change) => { for (const list of [org.lists.apps, org.lists.publishedApps]) Object.assign(list[0], change); };
  for (const [change, reason, options, requests] of [
    [() => {}, 'other-solution', { solutionId: OTHER_ID }, 1],
    [({ org }) => { org.lists.solutions[0].ismanaged = true; }, 'managed', {}, 1],
    [({ org }) => { org.lists.solutions.length = 0; }, 'solution-missing', {}, 1],
    [() => {}, 'other-app', { appId: OTHER_ID }, 3],
    [({ org }) => both(org, { uniquename: 'contoso_renamed' }), 'other-app', {}, 3],
    [({ org }) => both(org, { ismanaged: true }), 'managed', {}, 3],
  ]) {
    const made = teardownOrg();
    change(made);
    const { result, sent } = await preview(made, options);
    assert.deepEqual([result.status, result.approval, sent.length], ['not-ours', undefined, requests], reason);
    assert.ok(result.items.length > 10 && result.items.every((item) => item.outcome === 'kept' && item.reason === reason), reason);
  }
  // Two rows that do not say which is current, or a published app that the saved layer does not have: which app that is, is not known.
  for (const change of [({ org }) => org.row(org.lists.apps, { ...org.lists.apps[0], name: 'Twice' }), ({ org }) => org.lists.apps.shift()]) {
    const made = teardownOrg();
    change(made);
    assert.deepEqual([(await answered(made)).status], ['undecided']);
  }
});

test('an app that is gone: what is left of it is removed; one the solution still lists is not decided', async () => {
  const gone = () => { const env = teardownOrg({ otherApps: 0 }); for (const list of Object.keys(env.org.lists)) if (!['solutions', 'units', 'components'].includes(list)) env.org.lists[list] = []; env.org.choices.clear(); return env; };
  assert.deepEqual([(await answered(gone())).status], ['undecided']);
  const env = gone();
  env.org.lists.components = [];
  const result = await answered(env);
  assert.deepEqual([result.status, brief(result, 'solution'), brief(result, 'app')], ['ready', 'removed', 'absent']);
});

test('as it is shipped, an app with a table is undecided: nothing proves who made it', async () => {
  const env = teardownOrg();
  const shipped = await preview(env, { covers: null });
  assert.deepEqual([shipped.result.status, shipped.result.approval, brief(shipped.result, 'table')], ['undecided', undefined, 'undecided: origin-unproven, undecided: origin-unproven']);
  // A part that is not covered is asked about one by one: a quick view form of this table on a form of another.
  env.org.dependents.set(env.org.ids.forms[0], [[60, env.org.id()]]);
  const [covered, each] = [await preview(env), await preview(env, { covers: COVERED.filter((part) => part !== 'forms') })];
  assert.deepEqual([brief(covered.result, 'table', 'contoso_ticket'), brief(each.result, 'table', 'contoso_ticket'), brief(each.result, 'form', 'Form 0')], ['removed', 'kept: needed-by', 'kept: needed-by']);
});

test('the digest is the same for the same environment, and another for whatever it covers', async () => {
  const digestOf = async (change = () => {}, options) => { const env = teardownOrg({ dashboards: 2, webResources: 2 }); change(env); return (await answered(env, options)).approval.digest; };
  const first = await digestOf();
  assert.equal(await digestOf(({ org }) => { for (const list of Object.values(org.lists)) list.reverse(); }, { pageSize: 3 }), first);
  assert.equal(await digestOf(({ org }) => org.addApp('Unrelated', [[1, org.id()]])), first);
  // Two dashboards of one name, both the app's: in whichever order they are answered.
  const twins = (turn) => ({ org }) => { const [a, b] = org.lists.forms.filter((row) => row.type === 0); b.name = a.name; if (turn) org.lists.forms.reverse(); };
  assert.equal(await digestOf(twins(true)), await digestOf(twins(false)));
  const users = (count) => ({ org }) => { for (let at = 0; at < count; at += 1) { org.addApp(`Sales ${at}`); org.lists.publishedApps.at(-1).roles.push(org.ids.roles[0]); } };
  const changes = {
    'a dashboard was changed': ({ org }) => { org.lists.forms.find((row) => row.type === 0)['@odata.etag'] = 'W/"9999"'; },
    'a view was added to a table': ({ org }) => org.viewOn('contoso_ticket', 'New'),
    'the solution has another component': ({ org }) => org.part(300, org.id()),
    'the app was saved again': ({ org }) => { for (const list of [org.lists.apps, org.lists.publishedApps]) list[0]['@odata.etag'] = 'W/"9998"'; },
    'the navigation was changed': ({ org }) => { org.lists.publishedSitemaps[0].sitemapxml = xml('<SubArea Id="x" Entity="contoso_customer"/>'); },
    'another thing of the app needs one': ({ org }) => org.dependents.set(org.ids.webResources[0], [[61, org.ids.webResources[1]]]),
    'an item is kept': ({ org }) => org.addApp('Sales', [[1, org.ids.tables.contoso_ticket]]),
    'a colleague linked the tables': ({ org }) => org.linkOf('mine_ticket_link', 'contoso_ticket', 'contoso_customer'),
    'a view joins the link table': ({ org }) => { const { link } = org.linkOf('mine_ticket_link', 'contoso_ticket', 'contoso_customer'); org.dependents.set(link, [[26, org.ids.views[0], org.ids.tables.contoso_ticket]]); },
    'one app uses the role': users(1),
    'two apps use the role': users(2),
    'the spec says more': ({ spec }) => { spec.app.description = 'Desk'; },
  };
  const seen = new Set([first]);
  for (const [what, change] of Object.entries(changes)) { const digest = await digestOf(change); assert.ok(!seen.has(digest), what); seen.add(digest); }
});

test('how many requests: they follow the app, not the environment', async () => {
  const count = async (size) => { const answer = await preview(teardownOrg(size)); assert.equal(answer.result.status, 'ready'); return answer.sent.length; };
  const items300 = { tables: 60, forms: 60, views: 80, charts: 20, choices: 10, webResources: 10, roles: 5, dashboards: 5, rules: 4 };
  const unrelated = { otherApps: 400, componentsOfOthers: 60 };
  assert.deepEqual([await count({}), await count(unrelated), await count(items300), await count({ ...items300, ...unrelated })], [34, 34, 272, 272]);
});

test('a limit is told: which read met it, of what kind, how much is allowed and how much it would take', async () => {
  const many = await preview(teardownOrg({ tables: 1, forms: 0, views: 0, charts: 0, dashboards: 0, webResources: 1100 }));
  const [{ limit, ...read }] = many.result.unread;
  assert.deepEqual([many.result.status, many.result.approval, read, limit.kind, limit.maximum], ['undecided', undefined, { read: 'dependents', why: 'limit', count: 1 }, 'requests', 1000]);
  // It is known before the first of them that they are too many, so none is sent.
  assert.ok(many.sent.length < 100 && limit.observed === many.sent.length + 1104, `${many.sent.length} ${limit.observed}`);

  const paged = await preview(teardownOrg({ tables: 30, views: 30 }), { pageSize: 1 });
  assert.deepEqual([paged.result.status, paged.result.unread.find((one) => one.read === 'components').limit], ['undecided', { kind: 'pages', maximum: 20, observed: 21 }]);

  // One budget for the whole answer: not per list.
  const wide = teardownOrg({ tables: 10 });
  for (const table of Object.keys(wide.org.ids.tables)) for (let at = 0; at < 1050; at += 1) wide.org.columnOn(table, `mine_${at}`);
  const cut = await answered(wide);
  const [{ limit: over, ...what }] = cut.unread;
  assert.deepEqual([cut.status, cut.approval, cut.unread.length, what, over.kind, over.maximum], ['undecided', undefined, 1, { read: 'answer', why: 'limit', count: 1 }, 'entries', 10000]);
  const entries = (value) => (value === null || typeof value !== 'object' ? 0 : Object.values(value).reduce((sum, one) => sum + entries(one), Array.isArray(value) ? value.length : 0));
  assert.ok(over.observed > 10500 && entries({ items: cut.items, other: cut.other }) <= 10000, `${over.observed}`);
  assert.equal(cut.items.length, (await answered(teardownOrg({ tables: 10 }))).items.length, 'no item is left out');
});

test('a cancellation ends the preview; nothing is sent after it', async () => {
  const env = teardownOrg();
  for (const cancelAt of [1, 5, 25]) {
    const { ok, error, sent } = await preview(env, { cancelAt });
    assert.deepEqual([ok, error.code, error.outcome], [false, 'OPERATION_FAILED', 'nothing']);
    assert.ok(sent.length < cancelAt + 4, `${sent.length} after ${cancelAt}`);
  }
});

test('a host is refused before anything is read: the cell, the kinds it enabled, an id that is none', async () => {
  const env = teardownOrg();
  const closed = await preview(env, { realm: { E: nodeEngine, sdkCore: core, compose: composePorts, cross: (fn) => fn } });
  assert.deepEqual([closed.error.code, closed.sent], ['NOT_ENABLED_IN_PROFILE', []]);
  const kinds = await preview(env, { hooks: { enabledKinds: [] } });
  assert.deepEqual([kinds.error.code, kinds.sent], ['POLICY_REFUSED', []]);
  for (const options of [{ solutionId: 'SupportDesk' }, { appId: APP }]) {
    const { ok, error, sent } = await preview(env, options);
    assert.deepEqual([ok, error.code, sent], [false, 'INVALID_INPUT', []]);
  }
  // What a hosted build cannot make is no reason not to say what removing it would do.
  const more = teardownOrg();
  more.spec.commands = [{ entity: 'contoso_ticket', label: 'Escalate', library: 'contoso_icon0.svg', function: 'x.y' }];
  assert.equal((await answered(more)).status, 'ready');
});

test('the session asks for a link table only once a table of the spec named it, and then for what needs it', () => {
  const { spec, org } = linked().env;
  const { names, ids } = namesIn(spec, { solutionId: org.ids.solution, appId: org.ids.app });
  const reads = createTeardownInventoryReads(names, ids);
  const ask = (at) => { const [set, query = ''] = at.slice(1).split(/\?(.*)/s); return reads.refusal('/api/data/v9.0/', set, query) === null; };
  const [link] = org.lists.tables.filter((row) => row.IsIntersect);
  const path_ = listPath('linkTables', [link.LogicalName]);
  assert.deepEqual([ask(path_), ask(dependentsPath(link.MetadataId, 1))], [false, false]);
  const inside = insidePath('contoso_ticket');
  reads.observe(`${ROOT}${inside.slice(1)}`, { status: 200, body: org.answer(`${ROOT}${inside.slice(1)}`).body });
  assert.deepEqual([ask(path_), ask(listPath('linkTables', ['account'])), ask(dependentsPath(link.MetadataId, 1))], [true, false, false]);
  reads.observe(`${ROOT}${path_.slice(1)}`, { status: 200, body: { value: [link] } });
  assert.equal(ask(dependentsPath(link.MetadataId, 1)), true);
});

test('the session sends the reads of the preview, for the names of the spec and the ids it was told, and nothing else', () => {
  const { spec, org } = teardownOrg();
  const { names, ids } = namesIn(spec, { solutionId: org.ids.solution, appId: org.ids.app });
  const reads = createTeardownInventoryReads(names, ids);
  const ask = (at) => { const [set, query = ''] = at.slice(1).split(/\?(.*)/s); return reads.refusal('/api/data/v9.0/', set, query) === null; };
  const tell = (at, value) => reads.observe(`${ROOT}${at.slice(1)}`, { status: 200, body: { value } });
  const form = org.ids.forms[0];
  const forms = listPath('forms', ['contoso_ticket']);
  const lookup = lookupPath('contoso_ticket', 'contoso_parent0');
  assert.deepEqual([ask(forms), ask(dependentsPath(form, 60)), ask(listPath('usage', [form])), ask(lookup)], [true, false, false, false]);
  tell(forms, [{ formid: form }]);
  tell(listPath('relationships', ['contoso_customer_contoso_ticket']), org.lists.relationships);
  assert.deepEqual([ask(dependentsPath(form, 60)), ask(listPath('usage', [form])), ask(lookup), ask(listPath('appSaved', [APP], org.ids.app))], [true, true, true, true]);
  for (const refused of [
    listPath('forms', ['account']), listPath('roles', ['Agent 0'], ME), listPath('roles', ['Administrator'], org.ids.solution), listPath('components', [ME]), listPath('layersSaved', [ME]), listPath('sitemapSaved', [ME]), listPath('usage', [ME]),
    listPath('appSaved', [APP], ME), listPath('appSaved', ['other'], org.ids.app), lookupPath('contoso_ticket', 'contoso_name'), lookupPath('account', 'contoso_parent0'),
    '/appmodulecomponents?$select=objectid,componenttype,_appmoduleidunique_value&$filter=componenttype%20eq%201',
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
    E: evaluate(bundleEngine({ root: opened(COVERED).engineDir }).code, { filename: 'hosted-engine.bundle.js' }),
    sdkCore: evaluate(`(function () { const module = { exports: {} }; (function (exports, module) {${fs.readFileSync(CORE, 'utf8')}\n})(module.exports, module); return module.exports; })()`, { filename: 'cds-maker-sdk.core.cjs' }),
    compose: evaluate(`(${composePorts})`, { filename: 'native-run-ports.js' }),
    cross: (fn) => copy.toBare(fn),
  };
  const env = teardownOrg();
  assert.deepEqual(await preview(env, { realm }), await preview(env));
  assert.deepEqual(Object.keys(context), []);
});
