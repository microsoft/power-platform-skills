'use strict'; // @test area=build layer=root kind=behaviour
// data.plan on a hosted engine (engine/operations/data-plan-live.js, engine/build/live-data-plan.js): what adding a spec's sample rows would do
// in the environment now, asked through the public entry under the registered hosting profile.
//
// THE AGREEMENT: each case plans over a stateful fake Dataverse (helpers/fake-lifecycle-org.js), then runs data.add itself - the command line's
// host of it, the vendored SDK, the same environment, no data-model phase before it - with the same spec. For a plan that is ready it holds the
// inserts that reached the wire to the rows the plan said were missing: the same rows, bodies, parents and nothing else; where the plan says
// nothing is to add, none is sent; where it says the step stops, it stops. Then what is not decided, by the read that could not be used; what the request
// policy refuses; the bounds and a cancellation; that a safe answer holds nothing else; the same answers in a realm with no host global; and
// that the command line's own data.plan neither changed nor loads any of it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');
const { addSampleDataOnEngine } = require('../../../../../../plugins/model-apps/scripts/host/sample-data-run.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/maker-sdk.js');
const nodeEngine = require('../../../../../../plugins/model-apps/engine/index.js');
const { decideRequest } = require('../../../../../../plugins/model-apps/engine/contract/request-policy.js');
const planner = require('../../../../../../plugins/model-apps/engine/build/live-data-plan.js');
const { createReadPolicy } = require('../../../../../../plugins/model-apps/engine/transport/read-policy.js');
const { createDataPlanReads } = require('../../../../../../plugins/model-apps/engine/transport/data-plan-reads.js');
const hostedReads = require('../../../../../../plugins/model-apps/engine/transport/hosted-reads.js');
const { SERVICES } = require('../../../engine/tests/helpers/node-url-facts.js');
const { hostingWith } = require('../../../engine/tests/helpers/registered-engine.js');
const { composePorts } = require('../../../engine/tests/helpers/native-run-ports.js');
const { createMemoryHost } = require('../../../engine/tests/helpers/memory-host.js');
const { admitNative, openNative } = require('../../../../../../plugins/model-apps/engine/native-views.js');
const { takeUrl, contractParse } = require('../../../../../../plugins/model-apps/engine/ports/url.js');
const { problems } = require('../../../../../../.github/hosting-package/schema-check.js');
const WIRE = require('../../../../../../.github/hosting-package/engine-schema.json');

const CORE = path.join(PLUGIN_ROOT, 'scripts', 'vendor', 'cds-maker-sdk.core.cjs');
require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.node.cjs');
const core = require('../../../../../../plugins/model-apps/scripts/vendor/cds-maker-sdk.core.cjs');
const ORIGIN = 'https://contoso.crm.dynamics.com';
// The operation takes the planner off its module at its first run and keeps it (support/lazy-functions.js), so what a test changes between a plan and its
// approval goes through here from the start. `between` is null but in that test.
const { planSampleData, MAX_READS } = planner;
let between = null;
planner.planSampleData = async (...given) => {
  const plan = await planSampleData(...given);
  if (between) between(plan);
  return plan;
};
const GUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// A project with a choice, a multi-select, a status reason and a parent of its own kind, and a task that looks a project up.
const table = (schemaName, displayName, columns, extra = {}) => ({
  schemaName, displayName, pluralName: `${displayName}s`, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns, ...extra,
});
function specOf(sampleData, change = () => {}) {
  const spec = {
    schemaVersion: 2,
    solution: { uniqueName: 'ContosoTasks', displayName: 'Contoso Tasks', publisherPrefix: 'contoso' },
    app: { name: 'Tasks' },
    entities: [
      table('contoso_project', 'Project', [
        { schemaName: 'contoso_tier', displayName: 'Tier', type: 'Choice', options: ['Gold', 'Silver'] },
        { schemaName: 'contoso_tags', displayName: 'Tags', type: 'MultiChoice', options: ['Red', 'Blue'] },
      ], { statusReasons: [{ label: 'In Review', state: 'Active' }] }),
      table('contoso_task', 'Task', [{ schemaName: 'contoso_note', displayName: 'Note', type: 'Text', maxLength: 50 }]),
    ],
    relationships: [
      { type: 'OneToMany', referenced: 'contoso_project', referencing: 'contoso_task', lookup: { schemaName: 'contoso_ProjectId', displayName: 'Project' } },
      { type: 'OneToMany', referenced: 'contoso_project', referencing: 'contoso_project', lookup: { schemaName: 'contoso_ParentId', displayName: 'Parent' } },
    ],
    ...(sampleData ? { sampleData } : {}),
    appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_task', title: 'Tasks' }] }] }] },
  };
  change(spec);
  return spec;
}
const project = (name) => ({ $parent: { entity: 'contoso_project', match: { contoso_name: name } } });
const ROWS = () => ({
  contoso_project: [
    { contoso_name: 'Alpha', contoso_tier: 'Gold' },
    { contoso_name: 'Beta', contoso_tier: 'Silver', contoso_tags: 'Red,Blue', ...project('Alpha') },
  ],
  contoso_task: [{ contoso_name: 'T1', ...project('Alpha') }, { contoso_name: 'T2', contoso_note: "it's", ...project('Beta') }],
});
const pathOf = (url) => decodeURIComponent(url.slice(url.indexOf('/api/data/')).replace(/^\/api\/data\/v9\.\d/, ''));

const json = (status, body) => ({ statusCode: status, body: JSON.stringify(body) });
const answered = new Set(); // the statuses the plans of this file had
// An environment with the app of `built`, and the plans and builds a test makes of it.
async function world({ built = specOf(), before = () => {} } = {}) {
  const org = createLifecycleOrg();
  const harness = createLifecycleHarness(org, makeTempDir('data-plan-live-'));
  if (built) {
    const { result } = await harness.build(built, { verify: false });
    assert.equal(result.ok, true, JSON.stringify(result.errors));
  }
  await before({ org });
  // data.add of the spec, alone: the words it stopped with (null when it did not) and the bulk inserts it sent.
  // `reasons`: the live status reasons a host hands the step, as its plan resolved them; the command line hands none.
  async function step(spec, reasons = {}) {
    const mark = org.requests.length;
    const httpClient = createAzHttpClient(org.origin, { getToken: () => 'data-plan-live-token-0123456789', request: org.request, sleep: async () => {} });
    const sdkOf = (extra) => createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('data-plan-step-')), instanceUrl: org.origin, httpClient, languageCode: 1033, ...extra });
    const provision = sdkOf({});
    await provision.initWorkspace();
    let said = null;
    try {
      await addSampleDataOnEngine(spec, {
        origin: org.origin, sdk: sdkOf({ solutionUniqueName: spec.solution.uniqueName }), provision, records: {}, emit: () => {}, line: () => {},
        dataModel: { entities: {}, globalChoiceIds: {}, statusReasonValues: reasons, columns: {}, relationships: [], lookupLabels: {} },
      });
    } catch (thrown) { said = String(thrown.message); }
    return { said, inserts: org.requests.slice(mark).filter((r) => r.method === 'POST' && r.path.includes('CreateMultiple')) };
  }
  // The hosted plan. `answer(path)`: another answer than the environment's, or null; `cancelAt`: the read at which the run is cancelled.
  async function plan(spec, { answer = () => null, app = 'contoso_tasks', hooks = {}, cancelAt = null, realm = { E: nodeEngine, sdkCore: core, compose: composePorts, cross: (fn) => fn } } = {}) {
    const sent = [];
    const composed = realm.compose(realm.E, realm.sdkCore, realm.cross(async (callText) => {
      const call = JSON.parse(callText);
      const asked = pathOf(call.url);
      sent.push(`${call.method}${call.body === null ? '' : ' with a body'} ${asked}`);
      if (cancelAt !== null && asked.includes(cancelAt)) composed.cancel();
      const got = answer(asked) || await org.request({ method: call.method, url: call.url, headers: {} });
      return JSON.stringify({ status: got.statusCode, headers: { 'content-type': ['application/json'] }, body: [...Buffer.from(got.body || '')] });
    }));
    const plan = JSON.parse(await composed.run('data.plan', JSON.stringify({ spec }), app, JSON.stringify(hooks)));
    // Every answer of this file is one a host reads by the wire schema: the module's, the host-signed one and the hosted script's own.
    assert.deepEqual(problems(WIRE.$defs['answer.data.plan'], plan, WIRE), []);
    if (plan.ok) answered.add(plan.result.status);
    return { ...plan, sent };
  }
  return { org, step, plan };
}
const planned = (answer) => { assert.equal(answer.ok, true, JSON.stringify(answer.error)); return answer.result; };
const states = (result) => Object.fromEntries(result.tables.map((t) => [t.table, t.rows.map((r) => r.state)]));

// The inserts the step must send for an approval: each table's missing rows as the plan holds them, bound to their parents' ids - those there
// before from the approval itself, those the step made from the environment, by their key.
function insertsOf(approval, org) {
  const at = new Map(approval.tables.map((t) => [t.table, t]));
  const idOf = (name, n) => {
    const t = at.get(name);
    const row = t.rows.find((r) => r.row === n);
    return row.id || org.find(t.entitySet, (d) => d[t.key] === row.key)[0][`${t.table}id`];
  };
  return approval.tables.flatMap((t) => t.rows.filter((r) => r.state === 'missing').map((r) => ({
    set: t.entitySet,
    row: { ...r.send, ...Object.fromEntries(r.parents.map((p) => [`${p.lookup}@odata.bind`, `/${at.get(p.table).entitySet}(${idOf(p.table, p.row)})`])) },
  })));
}
const sentRows = (inserts) => inserts.flatMap((r) => r.body.Targets.map((target) => {
  // The id the step makes of the row's key is no part of the plan: it needs the organization's id (approval `renamed`).
  const { '@odata.type': _type, contoso_projectid: _project, contoso_taskid: _task, ...row } = target;
  return { set: r.path.split('/')[1], row };
}));
const sorted = (rows) => rows.map((r) => JSON.stringify([r.set, Object.entries(r.row).sort()])).sort();

// A key on contoso_code, a column the spec declares or not.
const coded = (declared) => (spec) => {
  spec.entities[0].alternateKeys = [{ schemaName: 'contoso_codekey', displayName: 'Code', columns: ['contoso_code'] }];
  if (declared) spec.entities[0].columns.push({ schemaName: 'contoso_code', displayName: 'Code', type: 'Text', maxLength: 20 });
};
const ONE_ID = (rows) => ({ ...rows, contoso_project: rows.contoso_project.map((row) => ({ ...row, contoso_projectid: 'aaaaaaaa-0000-4000-8000-000000000001' })) });
const AGREEMENT = {
  'nothing there': { states: { contoso_project: ['missing', 'missing'], contoso_task: ['missing', 'missing'] } },
  'some rows there, one under another case': {
    there: specOf({ contoso_project: [{ contoso_name: 'ALPHA' }], contoso_task: [{ contoso_name: 'T2' }] }),
    states: { contoso_project: ['present', 'missing'], contoso_task: ['missing', 'present'] },
  },
  'every row there, two of them stating one id': { there: specOf(ROWS()), plan: specOf(ONE_ID(ROWS())), states: { contoso_project: ['present', 'present'], contoso_task: ['present', 'present'] }, status: 'nothing' },
  'every row there': { there: specOf(ROWS()), states: { contoso_project: ['present', 'present'], contoso_task: ['present', 'present'] }, status: 'nothing' },
  'found by a key on a column the spec does not declare, whatever the name': {
    there: specOf({ contoso_project: [{ contoso_name: 'An older name', contoso_code: 'c1' }] }, coded(true)),
    plan: specOf({ contoso_project: [{ contoso_name: 'Alpha', contoso_code: 'c1' }, { contoso_name: 'Beta', contoso_code: 'c2' }], contoso_task: [{ contoso_name: 'T1', ...project('Alpha') }] }, coded(false)),
    states: { contoso_project: ['present', 'missing'], contoso_task: ['missing'] }, key: 'contoso_code',
  },
  'a multi-select written as its option values': {
    plan: specOf({ contoso_project: [{ contoso_name: 'Alpha', contoso_tags: [100000000, 100000001] }, { contoso_name: 'Beta', contoso_tags: [] }], contoso_task: [{ contoso_name: 'T1' }] }),
    states: { contoso_project: ['missing', 'missing'], contoso_task: ['missing'] },
  },
};
const withReason = (label = 'In Review') => { const rows = ROWS(); rows.contoso_project[1].statusReason = label; return rows; };
// Rows with a reason the spec declares and no build has made yet.
const unmade = () => specOf(withReason('Escalated'), (s) => { s.entities[0].statusReasons.push({ label: 'Escalated', state: 'Active' }); });
// A project refers to a task and a task to a project. `bound`: whether the first project's row does.
const opposite = (spec) => { spec.relationships.push({ type: 'OneToMany', referenced: 'contoso_task', referencing: 'contoso_project', lookup: { schemaName: 'contoso_FirstTaskId', displayName: 'First task' } }); };
const OPPOSITE = (bound = true) => ({
  contoso_project: [{ contoso_name: 'Alpha', ...(bound ? { $parent: { entity: 'contoso_task', match: { contoso_name: 'T1' } } } : {}) }, { contoso_name: 'Beta' }],
  contoso_task: [{ contoso_name: 'T1' }],
});
const STOPS = {
  'table-missing': { built: null, plan: specOf(ROWS()), tables: 2, says: /contoso_project/ },
  'column-not-secured': { plan: specOf(ROWS(), (s) => { s.entities[0].columns[0].isSecured = true; }), says: /not secured in the environment/ },
  'rows-refused': { built: specOf(undefined, coded(true)), plan: specOf({ contoso_project: [{ contoso_name: 'Alpha', contoso_code: 'c1' }, { contoso_name: 'Beta', contoso_code: 'C1' }] }, coded(false)), says: /contoso_code/ },
  'rows-refused, by an id both rows need': { plan: specOf(ONE_ID(ROWS())), states: ['undecided', 'undecided'], says: /State an id for one row only/ },
  'status-reason': { plan: unmade(), says: /its status value wasn't captured/ },
  // Each table refers to the other, so none comes first by itself: the step takes them as the spec lists them, and the first has no id to bind to -
  // whether its row is still to be added or is there already, since the binds are made before the rows are looked up.
  'rows-refused, by a row of a table that is seeded later': { built: specOf(undefined, opposite), plan: specOf(OPPOSITE(), opposite), states: ['undecided', 'undecided'], says: /has no created id/ },
  'rows-refused, by such a row, every row there': { built: specOf(OPPOSITE(false), opposite), plan: specOf(OPPOSITE(), opposite), states: ['undecided', 'undecided'], says: /has no created id/ },
  'status-reason, every row there': { built: specOf(withReason()), plan: unmade(), states: ['present', 'present'], says: /its status value wasn't captured/ },
};
for (const [name, c] of Object.entries(STOPS)) {
  test(`the plan and the real sample-data step agree that it stops: ${name}`, { timeout: 240000 }, async () => {
    const env = await world({ built: c.built === undefined ? specOf() : c.built });
    const result = planned(await env.plan(c.plan));
    assert.deepEqual([result.status, Object.hasOwn(result, 'approval')], ['stops', false]);
    assert.deepEqual(result.tables[0].stops, [name.split(',')[0]]);
    assert.equal(result.tables.filter((t) => t.stops.length).length, c.tables || 1);
    assert.deepEqual(result.tables[0].undecided, []);
    if (c.states) assert.deepEqual(states(result).contoso_project, c.states);
    const step = await env.step(c.plan);
    assert.match(String(step.said), c.says);
    assert.deepEqual(step.inserts, []);
  });
}
for (const [name, c] of Object.entries(AGREEMENT)) {
  test(`the plan and the real sample-data step agree: ${name}`, { timeout: 240000 }, async () => {
    const env = await world({ built: c.there || specOf() });
    const spec = c.plan || specOf(ROWS());
    const result = planned(await env.plan(spec));
    assert.deepEqual(states(result), c.states);
    assert.equal(result.status, c.status || 'ready');
    assert.deepEqual(result.tables.map((t) => [t.exists, t.owner, t.key, t.stops, t.undecided]), [
      [true, 'app', c.key || 'contoso_name', [], []], [true, 'app', 'contoso_name', [], []],
    ]);
    const before = env.org.find('contoso_projects', () => true).map((d) => d.contoso_projectid);
    const step = await env.step(spec);
    assert.equal(step.said, null);
    const { approval } = result;
    if (c.status === 'nothing') {
      assert.equal(approval, undefined, 'nothing to add is nothing to approve');
      assert.deepEqual(step.inserts, []);
      return;
    }
    assert.deepEqual([approval.environment, approval.app, approval.solution], [ORIGIN, 'contoso_tasks', 'ContosoTasks']);
    assert.ok(approval.tables.every((t) => GUID.test(t.tableId)));
    assert.deepEqual(approval.tables[0].rows.filter((r) => r.state === 'present').map((r) => r.id), before, 'the id is of the row there');
    assert.deepEqual(sorted(sentRows(step.inserts)), sorted(insertsOf(approval, env.org)), 'the step sent exactly the rows the plan holds');
  });
}

// A status reason that is on the live table: its row is planned and added at the value and state the table holds, whatever the spec says of it. The step alone
// reads none, so a host hands it what the plan resolved; one the table does not have is made by a build, so the plan stops.
const reasonAt = (label, change = () => {}) => specOf({ contoso_project: [{ contoso_name: 'Alpha' }, { contoso_name: 'Beta', statusReason: label }] }, change);
const declaring = (...reasons) => (s) => { if (reasons.length) s.entities[0].statusReasons = reasons; else delete s.entities[0].statusReasons; };
const STATUS_READ = /'contoso_project'.*StatusAttributeMetadata/;
// The table's status reasons as another answer than its own: [{ value, state, labels }], in the form the environment gives them.
const reasonsThere = (...options) => (asked) => (STATUS_READ.test(asked) ? json(200, { value: [{ LogicalName: 'statuscode', OptionSet: { Options: options.map(({ value, state, labels }) => ({
  Value: value, ...(state === undefined ? {} : { State: state }), Label: { LocalizedLabels: (labels || []).map((Label, i) => ({ Label, LanguageCode: 1033 + i })) },
})) } }] }) : null);
const ACTIVE = { value: 1, state: 0, labels: ['Active'] };
const PARTIAL = [{ what: 'values', why: 'partial' }];
for (const [name, { label = 'In Review', change, differs = [] }] of Object.entries({
  'the spec declares it': {},
  'written in another case': { label: 'in review' },
  'the spec does not declare it': { change: declaring() },
  'the spec declares its very value and state': { change: declaring({ label: 'In Review', state: 'Active', value: 100000000 }) },
  'another value than the spec sets': { change: declaring({ label: 'In Review', state: 'Active', value: 100000007 }), differs: [{ what: 'value', spec: 100000007 }] },
  'another state than the spec sets': { change: declaring({ label: 'In Review', state: 'Inactive' }), differs: [{ what: 'state', spec: 1 }] },
  // The build would give the second reason of the list 100000001, and a reason with no state is an active one: nobody wrote either.
  'another value than a build gives it': { change: declaring({ label: 'Escalated' }, { label: 'In Review' }) },
})) {
  test(`a row with a status reason that exists is planned as the table has it, and the step adds it as approved: ${name}`, { timeout: 240000 }, async () => {
    const env = await world();
    const spec = reasonAt(label, change);
    const answer = await env.plan(spec);
    const result = planned(answer);
    assert.deepEqual([result.status, result.tables[0].stops, result.tables[0].undecided], ['ready', [], []]);
    const found = [{ reason: label, label: 'In Review', value: 100000000, state: 0, differs }];
    const approved = result.approval.tables[0];
    assert.deepEqual([result.tables[0].statusReasons, approved.statusReasons], [found, found]);
    assert.deepEqual(approved.options, [{ column: 'statuscode', value: 100000000, label: 'In Review' }]);
    assert.deepEqual([approved.rows[1].state, approved.rows[1].send.statuscode, approved.rows[1].send.statecode], ['missing', 100000000, 0]);
    assert.equal(answer.sent.filter((asked) => STATUS_READ.test(asked)).length, 1, 'the status is read once');
    const step = await env.step(spec, { contoso_project: Object.fromEntries(found.map((f) => [f.reason, { value: f.value, stateCode: f.state }])) });
    assert.equal(step.said, null);
    assert.deepEqual(sorted(sentRows(step.inserts)), sorted(insertsOf(result.approval, env.org)));
    assert.deepEqual(env.org.find('contoso_projects', (d) => d.contoso_name === 'Beta').map((d) => [d.statuscode, d.statecode]), [[100000000, 0]]);
  });
}
test('a row to add with a reason of the inactive state stops the plan, and says which reason it is; one that is there is left', { timeout: 240000 }, async () => {
  const env = await world();
  const there = reasonsThere(ACTIVE, { value: 2, state: 1, labels: ['Inactive', 'Inactif'] }, { value: 7, state: 1, labels: ['In Review', 'En revue'] });
  const inactive = (label) => ({ reason: label, label: 'In Review', value: 7, state: 1, differs: label === 'In Review' ? [{ what: 'state', spec: 0 }] : [] });
  for (const label of ['In Review', 'En revue']) {
    const { status, tables: [first], approval } = planned(await env.plan(reasonAt(label), { answer: there }));
    assert.deepEqual([status, first.stops, first.undecided, first.statusReasons, approval], ['stops', ['status-inactive'], [], [inactive(label)], undefined], label);
  }
  // Written as its number, it is the same option.
  const number = planned(await env.plan(specOf({ contoso_project: [{ contoso_name: 'Alpha', statuscode: 7 }] }), { answer: there }));
  assert.deepEqual([number.status, number.tables[0].stops], ['stops', ['status-inactive']]);
  const built = await world({ built: specOf({ contoso_project: [{ contoso_name: 'Beta' }] }) });
  const left = planned(await built.plan(reasonAt('In Review'), { answer: there }));
  assert.deepEqual([left.status, left.tables[0].stops, left.approval.tables[0].rows.map((r) => r.state)], ['ready', [], ['missing', 'present']]);
});
test('a reason is not decided where the answer does not say which option it is, and stops the plan only where a whole answer has none', { timeout: 240000 }, async () => {
  const env = await world();
  const review = { value: 7, state: 0, labels: ['In Review'] };
  const whole = (value) => (asked) => (STATUS_READ.test(asked) ? json(200, { value }) : null);
  for (const [name, answer, undecided, stops = []] of [
    ['no option of that name', reasonsThere(ACTIVE), [], ['status-reason']],
    ['two options of that name', reasonsThere(ACTIVE, review, { ...review, value: 8 }), [{ what: 'values', why: 'ambiguous' }]],
    ['a name that is another option\'s in another language', reasonsThere(review, { value: 8, state: 1, labels: ['Checking', 'In Review'] }), [{ what: 'values', why: 'ambiguous' }]],
    ['no state', reasonsThere(ACTIVE, { ...review, state: undefined }), PARTIAL],
    ['a state that is no number', reasonsThere(ACTIVE, { ...review, state: '0' }), PARTIAL],
    ['an option without a label', reasonsThere(ACTIVE, { ...review, labels: [] }), PARTIAL],
    ['no status column', whole([]), PARTIAL],
    ['a status column without options', whole([{ LogicalName: 'statuscode', OptionSet: null }]), PARTIAL],
    ['an empty list of options', reasonsThere(), PARTIAL],
    ['another page', (asked) => (STATUS_READ.test(asked) ? json(200, { value: [], '@odata.nextLink': 'https://contoso.crm.dynamics.com/next' }) : null), PARTIAL],
    ['no answer', (asked) => (STATUS_READ.test(asked) ? json(503, {}) : null), [{ what: 'values', why: 'failed' }]],
    ['no right to read it', (asked) => (STATUS_READ.test(asked) ? json(403, {}) : null), [{ what: 'values', why: 'forbidden' }]],
  ]) {
    const result = planned(await env.plan(reasonAt('In Review'), { answer }));
    assert.deepEqual([result.status, result.tables[0].stops, result.tables[0].undecided, Object.hasOwn(result, 'approval'), result.tables[0].statusReasons], [stops.length ? 'stops' : 'undecided', stops, undecided, false, undefined], name);
  }
  // The rows a doubt is of say so, and the others do not.
  const doubted = planned(await env.plan(reasonAt('In Review'), { answer: reasonsThere(ACTIVE, { ...review, state: undefined }) }));
  assert.deepEqual(doubted.tables[0].rows, [{ row: 0, state: 'missing' }, { row: 1, state: 'undecided', why: 'partial' }]);
  // The very label is the reason, though another option's differs from it only in its case.
  const cased = planned(await env.plan(reasonAt('In Review'), { answer: reasonsThere({ value: 8, state: 1, labels: ['in review'] }, review) }));
  assert.deepEqual([cased.status, cased.tables[0].statusReasons.map((r) => r.value)], ['ready', [7]]);
  // A spec that sets no state has said none.
  const unsaid = planned(await env.plan(reasonAt('In Review', declaring({ label: 'In Review' })), { answer: reasonsThere(ACTIVE, { ...review, state: 1 }) }));
  assert.deepEqual(unsaid.tables[0].statusReasons, [{ reason: 'In Review', label: 'In Review', value: 7, state: 1, differs: [] }]);
  // An unlabelled option matters only to a row that could mean it.
  assert.equal(planned(await env.plan(reasonAt('In Review'), { answer: reasonsThere(review, { value: 8, state: 0 }) })).status, 'ready');
  // A row that is there already is left as it is, but the step needs its reason too.
  const there = await world({ built: specOf(withReason()) });
  assert.equal(planned(await there.plan(specOf(withReason()))).status, 'nothing');
  assert.equal(planned(await there.plan(specOf(withReason()), { answer: reasonsThere(ACTIVE, { ...review, state: undefined }) })).status, 'undecided');
});
test('a status reason that changes after the approval gives another approval when the host plans again', { timeout: 240000 }, async () => {
  const env = await world();
  const review = { value: 7, state: 0, labels: ['In Review'] };
  const approval = async (option) => planned(await env.plan(reasonAt('In Review'), { answer: reasonsThere(ACTIVE, option) })).approval;
  const approved = await approval(review);
  assert.deepEqual(await approval(review), approved, 'nothing changed');
  for (const change of [{ value: 8 }, { state: 1 }, { labels: ['In Review', 'En revue'] }, { labels: ['Reviewing', 'In Review'] }]) {
    const again = await approval({ ...review, ...change });
    (change.labels && change.labels[0] === 'In Review' ? assert.deepEqual : assert.notDeepEqual)(again, approved, JSON.stringify(change));
  }
  assert.equal(await approval({ ...review, labels: ['Reviewing'] }), undefined);
});
test('a reason is one option for every part of the plan: two records of one number, a state the table does not have, and labels in part are no answer', { timeout: 240000 }, async () => {
  const env = await world();
  const review = { value: 7, state: 0, labels: ['In Review'] };
  const raw = (...options) => (asked) => (STATUS_READ.test(asked) ? json(200, { value: [{ LogicalName: 'statuscode', OptionSet: { Options: options } }] }) : null);
  const option = (Value, LocalizedLabels, more = {}) => ({ Value, State: 0, Label: { LocalizedLabels }, ...more });
  const named = { Label: 'In Review', LanguageCode: 1033 };
  for (const [name, label, answer, why] of [
    ['one number with two labels and states', 'In Review', reasonsThere({ value: 7, state: 1, labels: ['Closed'] }, review), 'partial'],
    ['one number twice, the same', 'In Review', reasonsThere(review, review), 'partial'],
    ['a state the table does not have', 'In Review', reasonsThere(ACTIVE, { ...review, state: 99 }), 'partial'],
    ['no states', 'In Review', (asked) => (/'contoso_project'.*StateAttributeMetadata/.test(asked) ? json(200, { value: [] }) : null), 'partial'],
    ['another case, and an option without a label', 'in review', reasonsThere(review, { value: 8, state: 0 }), 'partial'],
    ['another case, and an option with a label that is not text', 'in review', raw(option(7, [named]), option(8, [{ Label: 'Checking', LanguageCode: 1033 }, { Label: null, LanguageCode: 1036 }])), 'partial'],
    ['another case, and an option with the user\'s label alone', 'in review', raw(option(7, [named]), option(8, [], { Label: { LocalizedLabels: [], UserLocalizedLabel: { Label: 'Checking', LanguageCode: 1033 } } })), 'partial'],
    ['no such label, and an option without one', 'Escalated', reasonsThere(review, { value: 8, state: 0 }), 'partial'],
    ['options that go on', 'In Review', (asked) => (STATUS_READ.test(asked) ? json(200, { value: [{ LogicalName: 'statuscode', OptionSet: { Options: [option(7, [named])], 'Options@odata.nextLink': `${ORIGIN}/next` } }] }) : null), 'partial'],
    ['an option set that goes on', 'In Review', (asked) => (STATUS_READ.test(asked) ? json(200, { value: [{ LogicalName: 'statuscode', 'OptionSet@odata.nextLink': `${ORIGIN}/next`, OptionSet: { Options: [option(7, [named])] } }] }) : null), 'partial'],
    ['fewer options than there are', 'In Review', (asked) => (STATUS_READ.test(asked) ? json(200, { value: [{ LogicalName: 'statuscode', OptionSet: { Options: [option(7, [named])], 'Options@odata.count': 2 } }] }) : null), 'partial'],
    // One language has one label of an option. Of two, the reader of labels keeps one, so the other option of that name would be taken for the only one.
    ...[[named, { Label: 'Checked', LanguageCode: 1033 }], [named, { Label: 'Checked', LanguageCode: '1033' }]].map((labels, i) => [`two labels of one language ${i}`, 'In Review', raw(option(7, labels), option(8, [named])), 'partial']),
    ['another label of the user\'s language', 'In Review', raw(option(7, [{ Label: 'Checked', LanguageCode: 1033 }], { Label: { LocalizedLabels: [{ Label: 'Checked', LanguageCode: 1033 }], UserLocalizedLabel: named } }), option(8, [named])), 'partial'],
    ['labels that go on', 'In Review', raw(option(7, [named], { Label: { LocalizedLabels: [named], 'LocalizedLabels@odata.nextLink': `${ORIGIN}/next` } })), 'partial'],
  ]) {
    const { status, tables: [first], approval } = planned(await env.plan(reasonAt(label, declaring()), { answer }));
    assert.deepEqual([status, first.undecided, first.stops, first.statusReasons, approval], ['undecided', [{ what: 'values', why }], [], undefined, undefined], name);
  }
  // The very label is the reason, whatever another option is called.
  const exact = planned(await env.plan(reasonAt('In Review', declaring()), { answer: reasonsThere(review, { value: 8, state: 0 }) })).approval.tables[0];
  assert.deepEqual([exact.statusReasons.map((r) => [r.label, r.value, r.state]), exact.options, exact.rows[1].send.statuscode], [[['In Review', 7, 0]], [{ column: 'statuscode', value: 7, label: 'In Review' }], 7]);
});
test('a row that writes its status as numbers is judged by both: the status it would have, and the state it states', { timeout: 240000 }, async () => {
  const env = await world();
  const live = reasonsThere(ACTIVE, { value: 2, state: 1, labels: ['Inactive'] }, { value: 7, state: 0, labels: ['In Review'] }, { value: 9, state: 5, labels: ['Odd'] }, { value: 10, labels: ['Without a state'] });
  const INACTIVE = ['stops', ['status-inactive'], []];
  const undecided = (why) => ['undecided', [], [{ what: 'values', why }]];
  for (const [wrote, wanted] of [
    [{ statecode: 1 }, INACTIVE], // measured: taken, and the row is added as an active one without a word
    [{ statuscode: 2 }, INACTIVE], [{ statuscode: 2, statecode: 1 }, INACTIVE],
    [{ statuscode: 2, statecode: 0 }, INACTIVE], // measured: refused as well
    [{ statuscode: 7, statecode: 1 }, undecided('value')], // not measured: nobody knows whether the row would be refused, or added as active
    [{ statuscode: 9 }, undecided('partial')], [{ statuscode: 9, statecode: 0 }, undecided('partial')], [{ statuscode: 10 }, undecided('partial')], [{ statecode: 5 }, undecided('value')],
    [{ statecode: 0 }, ['ready', [], []]], [{ statuscode: 7 }, ['ready', [], []]], [{ statuscode: 7, statecode: 0 }, ['ready', [], []]],
  ]) {
    const { status, tables: [first], approval } = planned(await env.plan(specOf({ contoso_project: [{ contoso_name: 'Alpha', ...wrote }] }), { answer: live }));
    assert.deepEqual([status, first.stops, first.undecided], wanted, JSON.stringify(wrote));
    assert.equal(approval !== undefined, status === 'ready');
  }
});
// Dataverse makes no alternate key over a status or a state (400 0x80040203), so one a spec declares holds no row back: the rows are added side by side (live).
test('a key over the status, which cannot exist, says nothing of the rows', { timeout: 240000 }, async () => {
  const keyed = (column) => (s) => {
    declaring()(s);
    s.entities[0].alternateKeys = [{ schemaName: 'contoso_statuskey', displayName: 'Status', columns: ['contoso_code', column] }];
    s.entities[0].columns.push({ schemaName: 'contoso_code', displayName: 'Code', type: 'Text', maxLength: 20 });
  };
  const env = await world({ built: specOf(undefined, (s) => { keyed('statuscode')(s); delete s.entities[0].alternateKeys; }) });
  const live = reasonsThere(ACTIVE, { value: 7, state: 0, labels: ['In Review', 'En revue'] });
  for (const column of ['statuscode', 'statecode']) {
    for (const reasons of [['In Review', 'En revue'], ['In Review', 'in review'], ['In Review', null], [null, null]]) {
      const spec = specOf({ contoso_project: reasons.map((statusReason, i) => ({ contoso_name: `Row ${i}`, contoso_code: 'Q', ...(statusReason ? { statusReason } : {}) })) }, keyed(column));
      const { status, tables: [first] } = planned(await env.plan(spec, { answer: live }));
      assert.deepEqual([status, first.stops, first.undecided, first.rows.map((r) => r.state)], ['ready', [], [], ['missing', 'missing']], `${column} ${reasons}`);
    }
  }
});
// The step adds rows with CreateMultiple alone. Every custom table that is no activity has it, which the definition tells. Of a table that came with the platform the plan
// asks the list of messages, once and only when it has rows to add: { "value": [ { "sdkmessagefilterid": "<id>" } ] }, or an empty list where it has not.
test('rows to add to a table of the platform are planned by whether it takes them in bulk, asked once; where that is not answered they are not decided', { timeout: 240000 }, async () => {
  const env = await world({ built: specOf({ contoso_project: [{ contoso_name: 'Alpha' }] }) });
  const FILTER = '00000000-0000-4000-8000-00000000000f';
  const ASKED = "/sdkmessagefilters?$select=sdkmessagefilterid&$filter=sdkmessageid/name eq 'CreateMultiple' and primaryobjecttypecode eq 'contoso_project'";
  let asks = [];
  const defined = (change, messages = json(200, { value: [] }), { extra = {} } = {}) => async (rows) => {
    asks = [];
    const real = JSON.parse((await env.org.request({ method: 'GET', url: `${ORIGIN}/api/data/v9.0/EntityDefinitions(LogicalName='contoso_project')?$select=MetadataId,IsManaged,TableType,LogicalName,EntitySetName,PrimaryIdAttribute`, headers: {} })).body);
    const { status, tables: [first], approval } = planned(await env.plan(specOf({ contoso_project: rows.map((n) => ({ contoso_name: n, ...extra })) }), { answer: (asked) => {
      if (asked.startsWith('/sdkmessagefilters')) { asks.push(asked); return messages; }
      return asked.startsWith("/EntityDefinitions(LogicalName='contoso_project')?") ? json(200, { ...real, IsCustomEntity: true, IsActivity: false, ...change }) : null;
    } }));
    return [status, first.stops, first.undecided, first.rows.map((r) => r.why || r.state), approval !== undefined];
  };
  const STOCK = { IsCustomEntity: false };
  const YES = json(200, { value: [{ sdkmessagefilterid: FILTER }] });
  const UNSHOWN = [{ what: 'rows', why: 'no-bulk' }];
  // An account or a contact: the platform lists the message for the table.
  assert.deepEqual(await defined(STOCK, YES)(['Alpha', 'Beta']), ['ready', [], [], ['present', 'missing'], true]);
  assert.deepEqual(asks, [ASKED]);
  // An appointment and a knowledge article, both answered 400 0x80040800 by the insert (live): the message is not listed for them. An appointment is an activity as well.
  for (const change of [{ ...STOCK, IsActivity: true }, STOCK]) {
    assert.deepEqual(await defined(change)(['Alpha', 'Beta']), ['stops', ['bulk-not-supported'], [], ['present', 'missing'], false], JSON.stringify(change));
    assert.deepEqual(asks, [ASKED]);
  }
  // No answer, and every answer that is not one whole list with the one row or none.
  for (const [what, messages] of Object.entries({
    forbidden: json(403, { error: { code: '0x80040220', message: 'x' } }), failed: json(500, {}), missing: json(404, {}), 'no list': json(200, {}), 'a row without its id': json(200, { value: [{}] }),
    'two rows': json(200, { value: [{ sdkmessagefilterid: FILTER }, { sdkmessagefilterid: FILTER.replace('f', 'e') }] }), 'a part': json(200, { value: [], '@odata.nextLink': `${ORIGIN}/api/data/v9.0/sdkmessagefilters?$skiptoken=x` }),
  })) assert.deepEqual(await defined(STOCK, messages)(['Alpha', 'Beta']), ['undecided', [], UNSHOWN, ['present', 'no-bulk'], false], what);
  // Nothing is asked where every row is there, where the definition says enough, and where it does not say whose the table is.
  for (const [change, rows, answered] of [
    [STOCK, ['Alpha'], ['nothing', [], [], ['present'], false]],
    [{}, ['Alpha', 'Beta'], ['ready', [], [], ['present', 'missing'], true]],
    [{ IsActivity: true }, ['Alpha', 'Beta'], ['undecided', [], UNSHOWN, ['present', 'no-bulk'], false]],
    [{ IsCustomEntity: undefined }, ['Alpha', 'Beta'], ['undecided', [], UNSHOWN, ['present', 'no-bulk'], false]],
  ]) {
    assert.deepEqual(await defined(change, YES)(rows), answered, JSON.stringify(change));
    assert.deepEqual(asks, []);
  }
  // That no row is added as inactive was measured on a table of a build; an appointment added alone is. So of a table of the platform it is not decided.
  assert.deepEqual(await defined(STOCK, YES, { extra: { statecode: 1 } })(['Beta']), ['undecided', [], [{ what: 'values', why: 'value' }], ['value'], false]);
  assert.deepEqual(await defined({}, YES, { extra: { statecode: 1 } })(['Beta']), ['stops', ['status-inactive'], [], ['missing'], false]);
});

// Rows whose only key is on a column the spec does not declare, and that turns out to be no text one, have no key. The step adds them to an empty table, counts another
// build's as its own by their ids when that one came first, and else leaves them (features/tables/unkeyed-sample-rows.js). A plan that took any of that for 'missing' or
// 'present' would promise what only the step's own insert decides. A host never gets that far: it is refused before anything is read. And the plan itself, should a host ever let such
// rows through, says that they are not decided, whatever is there.
test('a plan says nothing of rows without a key, whether the step then adds them, finds them all there or leaves them', { timeout: 240000 }, async () => {
  const numbered = (declared) => (spec) => {
    spec.entities[0].alternateKeys = [{ schemaName: 'contoso_codekey', displayName: 'Code', columns: ['contoso_code'] }];
    if (declared) spec.entities[0].columns.push({ schemaName: 'contoso_code', displayName: 'Code', type: 'Integer' });
  };
  const env = await world({ built: specOf(undefined, numbered(true)) });
  const spec = specOf({ contoso_project: [{ contoso_code: 1 }, { contoso_code: 2 }] }, numbered(false));
  const dataverse = { get: async (url) => { const got = await env.org.request({ method: 'GET', url: `${ORIGIN}/api/data/v9.0${url}`, headers: {} }); return { status: got.statusCode, body: JSON.parse(got.body) }; } };
  const undecided = async (what) => {
    const refused = await env.plan(spec);
    assert.deepEqual([refused.ok, refused.error.code, refused.sent], [false, 'POLICY_REFUSED', []], what);
    const result = await planSampleData(spec, dataverse);
    assert.deepEqual([result.status, result.bound, result.tables[0].undecided, states(result).contoso_project], ['undecided', null, [{ what: 'key', why: 'no-key' }], ['undecided', 'undecided']], what);
  };
  const codes = () => env.org.find('contoso_projects', () => true).map((d) => d.contoso_code).sort();
  await undecided('nothing there');
  // Another build's insert comes first, under the same first id: the step counts its rows as added.
  const { request } = env.org;
  let raced = 0;
  env.org.request = async (req) => { if (req.method === 'POST' && /contoso_projects\/.*CreateMultiple$/.test(req.url) && (raced += 1) === 1) await request(req); return request(req); };
  const lost = await env.step(spec);
  env.org.request = request;
  assert.deepEqual([lost.said, raced, codes()], [null, 1, [1, 2]]);
  await undecided('every row there');
  const again = await env.step(spec);
  assert.deepEqual([again.said, again.inserts, codes()], [null, [], [1, 2]]);
});

test('the approval says what becomes of a row that was renamed since a build added it, and the step does that', { timeout: 240000 }, async () => {
  for (const [what, set, renamed, count] of [['a standard table', {}, 'adopt', 2], ['an activity table', { IsActivity: true }, 'add', 3], ['an elastic one', { TableType: 'Elastic' }, 'add', 3]]) {
    const env = await world();
    Object.assign(env.org.metadata.tables.get('contoso_project'), set);
    const spec = specOf(ROWS());
    assert.equal((await env.step(spec)).said, null);
    const old = env.org.find('contoso_projects', (d) => d.contoso_name === 'Alpha')[0].contoso_projectid;
    for (const t of env.org.find('contoso_tasks', () => true)) await env.org.request({ method: 'DELETE', url: `${ORIGIN}/api/data/v9.2/contoso_tasks(${t.contoso_taskid})`, headers: {} });
    await env.org.request({ method: 'PATCH', url: `${ORIGIN}/api/data/v9.2/contoso_projects(${old})`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contoso_name: 'Mine' }) });
    const result = planned(await env.plan(spec));
    // Whether an activity table of a build takes rows in bulk is not known, so there is no approval that could say it; the step adds the row all the same.
    if (set.IsActivity) assert.deepEqual([result.status, result.tables[0].undecided, result.approval], ['undecided', [{ what: 'rows', why: 'no-bulk' }], undefined], what);
    else assert.deepEqual([result.status, states(result).contoso_project, result.approval.tables.map((t) => t.rows.map((r) => r.renamed))], ['ready', ['missing', 'present'], [[renamed, undefined], ['adopt', 'adopt']]], what);
    assert.equal((await env.step(spec)).said, null, what);
    assert.equal(env.org.find('contoso_projects', () => true).length, count, what);
    const bound = env.org.find('contoso_tasks', (d) => d.contoso_name === 'T1')[0];
    assert.equal(Object.values(bound).includes(old), renamed === 'adopt', what);
  }
});

test('a row that states its own id and was renamed is met again under that id: the approval says that the step stops at it, and it does', { timeout: 240000 }, async () => {
  const env = await world(), spec = specOf(ROWS()), id = 'aaaaaaaa-0000-4000-8000-000000000001';
  spec.sampleData.contoso_project[0].contoso_projectid = id;
  delete spec.sampleData.contoso_task;
  assert.equal((await env.step(spec)).said, null);
  await env.org.request({ method: 'PATCH', url: `${ORIGIN}/api/data/v9.2/contoso_projects(${id})`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contoso_name: 'Mine' }) });
  const result = planned(await env.plan(spec));
  assert.deepEqual([result.status, result.approval.tables[0].rows.map((r) => [r.state, r.renamed])], ['ready', [['missing', 'stop'], ['present', undefined]]]);
  assert.notEqual((await env.step(spec)).said, null);
  assert.equal(env.org.find('contoso_projects', () => true).length, 2, 'nothing was added');
});

test('the approval holds the live option values and labels the rows use', { timeout: 240000 }, async () => {
  const env = await world();
  const [first] = planned(await env.plan(specOf(ROWS()))).approval.tables;
  assert.deepEqual(first.options, [
    { column: 'contoso_tier', value: 100000000, label: 'Gold' }, { column: 'contoso_tier', value: 100000001, label: 'Silver' },
    { column: 'contoso_tags', value: 100000000, label: 'Red' }, { column: 'contoso_tags', value: 100000001, label: 'Blue' },
  ]);
  assert.deepEqual(first.rows[1].send, { contoso_name: 'Beta', contoso_tier: 100000001, contoso_tags: '100000000,100000001' });
});

// An approval that lost a part looks like a whole one to whoever reads it, and to the schema of the answer: what a list should have held is nowhere in
// it. So the operation compares the approval with the plan it was made from. Each kind of part is taken out here, or is another one, between the two.
test('a plan whose approval lost any part of it, or has one too many, is no answer', { timeout: 240000 }, async () => {
  const env = await world({ built: specOf({ contoso_project: [{ contoso_name: 'Gamma' }] }) });
  const rows = ROWS();
  rows.contoso_project.push({ contoso_name: 'Gamma' });
  rows.contoso_project[0].statusReason = 'In Review';
  const spec = specOf(rows);
  const changed = async (change) => {
    between = change;
    try { return await env.plan(spec); } finally { between = null; }
  };
  const whole = planned(await changed(() => {}));
  assert.deepEqual([whole.status, whole.approval.tables[0].statusReasons.length], ['ready', 1]);
  const missing = (p, table, row) => p.bound[table].rows[row];
  const LOST = {
    'a table of the approval': (p) => p.bound.pop(),
    'every table of the approval': (p) => { p.bound = []; },
    'the approval': (p) => { p.bound = null; },
    'a table of the preview': (p) => p.tables.shift(),
    'a row to add': (p) => p.bound[0].rows.splice(1, 1),
    'a row that is there': (p) => p.bound[0].rows.splice(2, 1),
    'a row of the preview': (p) => p.tables[1].rows.pop(),
    'a row in both': (p) => { p.bound[1].rows.pop(); p.tables[1].rows.pop(); },
    'the state of a row': (p) => { p.tables[0].rows[1].state = 'present'; },
    'the number of a row': (p) => { missing(p, 1, 0).row = 1; },
    'a choice': (p) => p.bound[0].options.splice(1, 1),
    'a value of a multi-select': (p) => p.bound[0].options.pop(),
    'a parent': (p) => missing(p, 1, 0).parents.pop(),
    'a parent in its own table': (p) => missing(p, 0, 1).parents.pop(),
    'the parent it says': (p) => { missing(p, 1, 0).parents[0].row = 1; },
    'a column of a row to add': (p) => { delete missing(p, 1, 1).send.contoso_note; },
    'the owner it says': (p) => { p.bound[0].owner = 'other'; },
    'the key it says': (p) => { p.bound[0].key = 'contoso_code'; },
    'a choice too many': (p) => p.bound[0].options.push({ column: 'contoso_tier', value: 7, label: 'Bronze' }),
    'a row too many': (p) => p.bound[1].rows.push({ ...missing(p, 1, 1), row: 2 }),
    'a table twice': (p) => p.bound.push(p.bound[1]),
    'a table that stops': (p) => p.tables[0].stops.push('rows-refused'),
    'another status': (p) => { p.status = 'nothing'; },
    'the value of an option column': (p) => { missing(p, 0, 0).send.contoso_tier = null; },
    'the value a row is found by': (p) => { missing(p, 0, 0).send.contoso_name = null; },
    'the owner shown': (p) => { delete p.tables[0].owner; },
    'the key shown': (p) => { delete p.tables[0].key; },
    'the owner on both sides': (p) => { delete p.tables[0].owner; delete p.bound[0].owner; },
    'another owner on both sides': (p) => { p.tables[0].owner = 'other'; p.bound[0].owner = 'other'; },
    'the type of a value': (p) => { const { send } = missing(p, 0, 0); send.contoso_tier = String(send.contoso_tier); },
    'a letter of a text': (p) => { missing(p, 1, 1).send.contoso_note = 'its'; },
    'the key of a row': (p) => { missing(p, 0, 0).key = 'Beta'; },
    'the id of a row that is there': (p) => { p.bound[0].rows[2].id = '00000000-0000-4000-8000-00000000dead'; },
    'the lookup of a parent': (p) => { missing(p, 1, 0).parents[0].lookup = 'contoso_ParentId'; },
    'the label of an option': (p) => { p.bound[0].options[0].label = 'Silver'; },
    'the status reasons approved': (p) => { delete p.bound[0].statusReasons; },
    'the status reasons shown': (p) => { delete p.tables[0].statusReasons; },
    'the status reasons on both sides': (p) => { delete p.tables[0].statusReasons; delete p.bound[0].statusReasons; },
    'the state of a status reason on both sides': (p) => { const other = p.bound[0].statusReasons.map((r) => ({ ...r, state: 1 })); p.tables[0].statusReasons = other; p.bound[0].statusReasons = other; },
    'the id of a table': (p) => { p.bound[0].tableId = p.bound[1].tableId; },
    'the set of a table': (p) => { p.bound[0].entitySet = p.bound[1].entitySet; },
  };
  const answered = [];
  for (const [part, change] of Object.entries(LOST)) {
    const { ok, error, result } = await changed(change);
    if (ok || error.code !== 'OPERATION_FAILED' || error.outcome !== 'nothing' || result !== null) answered.push(part);
  }
  assert.deepEqual(answered, []);
});

test('two rows that could be one sample row: the plan does not decide, and the step stops without an insert', { timeout: 240000 }, async () => {
  const env = await world({ before: async ({ org }) => {
    for (const name of ['ALPHA', 'alpha']) {
      const made = await org.request({ method: 'POST', url: `${ORIGIN}/api/data/v9.2/contoso_projects`, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ contoso_name: name }) });
      assert.ok(made.statusCode < 300, made.body);
    }
  } });
  const answer = await env.plan(specOf(ROWS()));
  const result = planned(answer);
  assert.deepEqual([result.status, result.approval], ['undecided', undefined]);
  assert.deepEqual(result.tables[0].undecided, [{ what: 'rows', why: 'ambiguous' }]);
  assert.deepEqual(result.tables[0].rows, [0, 1].map((row) => ({ row, state: 'undecided', why: 'ambiguous' })));
  assert.ok(!JSON.stringify(answer).includes('ALPHA'), 'the rows it met are not named');
  const step = await env.step(specOf(ROWS()));
  assert.match(step.said, /Which one is this row cannot be decided/);
  assert.deepEqual(step.inserts, []);
});

test('a row with a bind in another case than the spec writes the lookup is not decided: the step may stop at it', { timeout: 240000 }, async () => {
  const env = await world();
  const bind = (name) => ({ contoso_task: [{ contoso_name: 'T1', [`${name}@odata.bind`]: '/contoso_projects(00000000-0000-4000-8000-0000000000aa)' }] });
  const wrong = planned(await env.plan(specOf(bind('contoso_projectid'))));
  assert.deepEqual([wrong.status, wrong.tables[0].undecided, wrong.tables[0].rows], ['undecided', [{ what: 'values', why: 'value' }], [{ row: 0, state: 'undecided', why: 'value' }]]);
  assert.equal(planned(await env.plan(specOf(bind('contoso_ProjectId')))).status, 'ready');
});

test('whose table it is: another\'s when the spec says so or the app\'s solution does not hold it', { timeout: 240000 }, async () => {
  const env = await world();
  const existing = planned(await env.plan(specOf(ROWS(), (s) => { s.entities[1].existing = true; })));
  assert.deepEqual([existing.tables.map((t) => t.owner), existing.approval.tables.map((t) => t.owner)], [['app', 'other'], ['app', 'other']]);
  const elsewhere = planned(await env.plan(specOf(ROWS()), { answer: (asked) => (asked.startsWith('/solutions?') ? json(200, { value: [] }) : null) }));
  assert.deepEqual(elsewhere.tables.map((t) => t.owner), ['other', 'other']);
});

// Each read of the plan, as a predicate of its path, and the parts it leaves undecided when it cannot be used. `rows`: what the two project
// rows then are.
const UNDECIDED = ['undecided', 'undecided'];
const READS = {
  'the table': { of: (p) => p.startsWith("/EntityDefinitions(LogicalName='contoso_project')?"), what: 'table', rows: UNDECIDED },
  'the app\'s solution': { of: (p) => p.startsWith('/solutions?'), what: 'owner', rows: ['present', 'missing'] },
  'the solution\'s tables': { of: (p) => p.startsWith('/solutioncomponents?'), what: 'owner', rows: ['present', 'missing'] },
  'the type of a key column': { of: (p) => p.includes('/Attributes?$select=LogicalName,AttributeType'), what: 'key', rows: UNDECIDED, change: coded(false), codes: true },
  'whether a column is secured': { of: (p) => p.includes('/Attributes?$select=LogicalName,IsSecured'), what: 'columns', rows: ['present', 'missing'], change: (s) => { s.entities[0].columns[0].isSecured = true; } },
  'the rows': { of: (p) => p.startsWith('/contoso_projects?'), what: 'rows', rows: UNDECIDED },
  'the options': { of: (p) => p.includes('contoso_project') && p.includes('.PicklistAttributeMetadata'), what: 'values', rows: ['present', 'undecided'] },
};
const FAULTS = {
  forbidden: () => json(403, { error: { code: '0x80040220', message: 'SECRET-TEXT of the service' } }),
  failed: () => json(400, { error: { code: '0x80040216', message: 'SECRET-TEXT of the service' } }),
  partial: (real) => json(200, { ...real, '@Microsoft.Dynamics.CRM.morerecords': true }),
  // A list that says it has more rows than it holds. One that is no list has no such count.
  'partial, by its count': (real) => (Array.isArray(real.value) ? json(200, { ...real, '@odata.count': real.value.length + 1 }) : null),
};
test('a read that is refused, fails or answers a part leaves its rows undecided, never missing or present, and nothing to approve', { timeout: 240000 }, async () => {
  const env = await world({ built: specOf({ contoso_project: [{ contoso_name: 'Alpha', contoso_code: 'c1' }] }, coded(true)) });
  for (const [read, c] of Object.entries(READS)) {
    const rows = ROWS();
    if (c.codes) rows.contoso_project.forEach((r, i) => { r.contoso_code = `c${i + 1}`; });
    const spec = specOf(rows, c.change);
    const asked = (await env.plan(spec)).sent.map((line) => line.slice(4)).find(c.of);
    assert.ok(asked, `${read}: the read is made`);
    const real = JSON.parse((await env.org.request({ method: 'GET', url: `${ORIGIN}/api/data/v9.2${asked}`, headers: {} })).body);
    for (const [name, fault] of Object.entries(FAULTS)) {
      if (!fault(real)) continue;
      const why = name.split(',')[0];
      const answer = await env.plan(spec, { answer: (p) => (c.of(p) ? fault(real) : null) });
      const result = planned(answer);
      const label = `${read}, ${name}`;
      assert.equal(result.status, 'undecided', label);
      assert.equal(Object.hasOwn(result, 'approval'), false, label);
      assert.deepEqual(result.tables[0].undecided, [{ what: c.what, why }], label);
      assert.deepEqual(states(result).contoso_project, c.rows, label);
      for (const row of result.tables[0].rows.filter((r) => r.state === 'undecided')) assert.equal(row.why, why, label);
      assert.ok(!JSON.stringify(answer).includes('SECRET-TEXT'), `${label}: nothing the service said`);
    }
  }
});

test('a later page of the rows: read when it comes, not decided when it fails, leaves the environment or answers a row nothing asked for', { timeout: 240000 }, async () => {
  const env = await world({ built: specOf(ROWS()) });
  const ofRows = (where) => where.startsWith('/contoso_projects?');
  env.org.pageReads({ match: ofRows });
  assert.equal(planned(await env.plan(specOf(ROWS()))).status, 'nothing', 'both pages are read');
  env.org.pageReads({ match: ofRows, fail: { page: 2, status: 403 } });
  const failed = planned(await env.plan(specOf(ROWS()))).tables[0];
  assert.deepEqual([failed.undecided, failed.rows.map((r) => r.state)], [[{ what: 'rows', why: 'forbidden' }], UNDECIDED]);
  env.org.pageReads({});
  const id = '00000000-0000-4000-8000-0000000000aa';
  const lookup = (set, select, value, token = '&$skiptoken=p2') => `${ORIGIN}/api/data/v9.0/${set}?$select=${select}&$filter=contoso_name%20eq%20'${value}'${token}`;
  const [columns, both] = ['contoso_projectid,contoso_name', "Alpha'%20or%20contoso_name%20eq%20'Beta"];
  for (const body of [
    { value: [], '@odata.nextLink': lookup('contoso_tasks', columns, both) },
    { value: [], '@odata.nextLink': lookup('contoso_projects', 'contoso_secret,contoso_name', both) },
    { value: [], '@odata.nextLink': lookup('contoso_projects', columns, 'Other') },
    { value: [], '@odata.nextLink': lookup('contoso_projects', columns, both, '') },
    { value: [], '@odata.nextLink': lookup('contoso_projects', columns, both) }, // answered again for the page it leads to: a circle
    { value: [], '@odata.nextLink': 7 },
    { value: [], '@odata.nextLink': 'https://other.example/api/data/v9.0/contoso_projects?$skiptoken=x' },
    { value: [], '@odata.nextLink': `${ORIGIN}/api/data/v9.0/accounts?$select=name` },
    { value: [{ contoso_projectid: id, contoso_name: 'Neither of them' }] },
    { value: [{ contoso_projectid: null, contoso_name: 'Alpha' }] },
    { value: [{ contoso_projectid: id }] },
    // An id the step takes for none (insert-outcome.js): it would stop at it, after a person had approved the plan.
    { value: [{ contoso_projectid: '00000000-0000-0000-0000-000000000000', contoso_name: 'Alpha' }] },
    { value: [], '@odata.count': 1 },
    { value: [], '@odata.count': '1' },
    { value: [], '@Microsoft.Dynamics.CRM.totalrecordcount': 1 },
    { value: [{ contoso_projectid: id, contoso_name: 'Alpha' }], '@odata.count': 2 },
    { rows: [] },
  ]) {
    const run = await env.plan(specOf(ROWS()), { answer: (p) => (ofRows(p) ? json(200, body) : null) });
    const answer = planned(run).tables[0];
    assert.deepEqual([answer.undecided, answer.rows.map((r) => r.state)], [[{ what: 'rows', why: 'partial' }], UNDECIDED], JSON.stringify(body));
    assert.ok(!run.sent.some((l) => /contoso_secret|'Other'|accounts/.test(l)) && run.sent.filter((l) => l.includes('/contoso_projects?')).length <= 2, run.sent.join('\n'));
  }
  // A count that says nothing, or what the list holds, is no part of one.
  for (const body of [{ value: [], '@odata.count': 0 }, { value: [], '@odata.count': -1, '@Microsoft.Dynamics.CRM.totalrecordcount': -1 }]) assert.deepEqual(states(planned(await env.plan(specOf(ROWS()), { answer: (p) => (ofRows(p) ? json(200, body) : null) }))).contoso_project, ['missing', 'missing']);
  // The same lookup, its set in another case and its text encoded another way, is followed.
  const pages = [[{ contoso_projectid: id, contoso_name: 'Alpha' }], [{ contoso_projectid: id.replace('aa', 'bb'), contoso_name: 'Beta' }]];
  const recased = await env.plan(specOf(ROWS()), { answer: (p) => (!/^\/contoso_projects\?/i.test(p) ? null : p.includes('$skiptoken') ? json(200, { value: pages[1] })
    : json(200, { value: pages[0], '@odata.count': 2, '@odata.nextLink': lookup('Contoso_Projects', 'contoso_projectid%2Ccontoso_name', both.replaceAll('%20', '+')) })) });
  assert.deepEqual(states(planned(recased)).contoso_project, ['present', 'present']);
  assert.ok(recased.sent.some((l) => l.startsWith('GET /Contoso_Projects?')));
});

test('a table whose definition names no set or id its rows can be read by is not decided, and the others are', { timeout: 240000 }, async () => {
  const env = await world();
  const definition = JSON.parse((await env.org.request({ method: 'GET', url: `${ORIGIN}/api/data/v9.2/EntityDefinitions(LogicalName='contoso_project')?$select=LogicalName,EntitySetName,PrimaryIdAttribute,MetadataId,IsManaged,TableType,IsActivity`, headers: {} })).body);
  for (const odd of [{ EntitySetName: 'contoso_projects/extra' }, { EntitySetName: 123 }, { EntitySetName: 'EntityDefinitions' }, { PrimaryIdAttribute: 'a b' }, { PrimaryIdAttribute: ['contoso_projectid'] }, { LogicalName: 'contoso_task' }]) {
    const result = planned(await env.plan(specOf(ROWS()), { answer: (p) => (p.startsWith("/EntityDefinitions(LogicalName='contoso_project')?") ? json(200, { ...definition, ...odd }) : null) }));
    assert.deepEqual([result.tables[0].undecided, states(result).contoso_project], [[{ what: 'table', why: 'partial' }], UNDECIDED], JSON.stringify(odd));
    assert.deepEqual(result.tables[1].undecided, []);
  }
});

test('an option value that is not on the live table, or is another option there, is not decided; a renamed option is, and says its live label', { timeout: 240000 }, async () => {
  const env = await world();
  const option = (value, text, state) => ({ Value: value, ...(state === undefined ? {} : { State: state }), Label: { LocalizedLabels: [{ Label: text, LanguageCode: 1033 }], UserLocalizedLabel: { Label: text, LanguageCode: 1033 } } });
  const plan = async (cast, column, options) => planned(await env.plan(specOf(ROWS()), {
    answer: (p) => (p.includes("'contoso_project'") && p.includes(`CRM.${cast}AttributeMetadata`) ? json(200, { value: [{ LogicalName: column, OptionSet: { Options: options } }] }) : null),
  }));
  const tiers = (first, second) => plan('Picklist', 'contoso_tier', [option(100000000, first), ...(second ? [option(100000001, second)] : [])]);
  const missing = await tiers('Gold');
  assert.deepEqual([missing.status, missing.approval], ['undecided', undefined]);
  assert.deepEqual(missing.tables[0].undecided, [{ what: 'values', why: 'value' }]);
  assert.deepEqual(missing.tables[0].rows, [{ row: 0, state: 'missing' }, { row: 1, state: 'undecided', why: 'value' }]);
  assert.deepEqual(states(await tiers('Silver', 'Gold')).contoso_project, UNDECIDED, 'the numbers are swapped');
  const renamed = await tiers('Gold Tier', 'Silver');
  assert.equal(renamed.status, 'ready');
  assert.deepEqual(renamed.approval.tables[0].options.slice(0, 2), [{ column: 'contoso_tier', value: 100000000, label: 'Gold Tier' }, { column: 'contoso_tier', value: 100000001, label: 'Silver' }]);
});

// A list of columns that does not say what each entry is may be missing the very one a row sends a value for, which the spec need not declare.
test('a list of columns with an entry that says nothing of its column is no whole answer: what the rows send is not decided', { timeout: 240000 }, async () => {
  const env = await world();
  const option = (value, text) => ({ Value: value, Label: { LocalizedLabels: [{ Label: text, LanguageCode: 1033 }] } });
  const column = (LogicalName, Options = [option(1, 'One')]) => ({ LogicalName, OptionSet: { Options } });
  // A number for a column the spec does not declare: only the live table says that it is a choice, and which values it has.
  const spec = specOf({ contoso_project: [{ contoso_name: 'Alpha', contoso_extra: 5 }] });
  const plan = async (picklists, { cast = 'Picklist', others = [] } = {}) => planned(await env.plan(spec, {
    answer: (p) => (/AttributeMetadata\?/.test(p) && p.includes("'contoso_project'") ? json(200, { value: p.includes(`CRM.${cast}Attribute`) ? picklists : p.includes('CRM.Picklist') ? others : [] }) : null),
  }));
  assert.equal((await plan([])).status, 'ready', 'no choice column: the number is one of a number column');
  assert.equal((await plan([column('contoso_extra', [option(5, 'Five')])])).status, 'ready');
  assert.deepEqual((await plan([column('contoso_extra')])).tables[0].undecided, [{ what: 'values', why: 'value' }]);
  for (const [what, picklists, more] of [
    ['null', [null]], ['a text', ['contoso_extra']], ['a list', [[]]],
    ['no name', [{ OptionSet: { Options: [option(5, 'Five')] } }]], ['a name that is no text', [column(7)]], ['a blank name', [column('')]], ['a name of spaces only', [column('  ')]],
    ['one column twice', [column('contoso_extra', [option(5, 'Five')]), column('Contoso_Extra')]],
    ['one column of two kinds', [column('contoso_extra', [option(5, 'Five')])], { cast: 'State', others: [column('contoso_extra', [option(5, 'Five')])] }],
    ['an option that is null', [column('contoso_extra', [option(5, 'Five'), null])]],
    ['an option with no value', [column('contoso_extra', [option(5, 'Five'), option(null, 'Six')])]],
    ['an option with a value that is no number', [column('contoso_extra', [option('5', 'Five')])]],
    ['an option with no label', [column('contoso_extra', [{ Value: 5 }])]],
  ]) {
    const result = await plan(picklists, more);
    assert.deepEqual([result.status, Object.hasOwn(result, 'approval'), result.tables[0].undecided, result.tables[0].rows], ['undecided', false, [{ what: 'values', why: 'partial' }], [{ row: 0, state: 'undecided', why: 'partial' }]], what);
  }
});

// An approval says what each option it would send is called, so that option needs a label a person can read. One no row uses needs none, unless
// it could be the very option a row names: a label found on no option may be the one that was not answered.
test('a label is asked for only of the options the rows are matched against', { timeout: 240000 }, async () => {
  const env = await world();
  const label = (...texts) => ({ LocalizedLabels: texts.map((text, i) => ({ Label: text, LanguageCode: 1033 + i })) });
  const GOLD = { Value: 100000000, Label: label('Gold') };
  const SILVER = { Value: 100000001, Label: label('Silver') };
  const RENAMED = { Value: 100000000, Label: label('Gold Tier') };
  const plan = async (written, Options, column = 'contoso_tier') => planned(await env.plan(specOf({ contoso_project: [{ contoso_name: 'Alpha', [column]: written }] }), {
    answer: (p) => (/CRM\.\w+AttributeMetadata\?/.test(p) && p.includes("'contoso_project'") ? json(200, { value: p.includes(`CRM.${column === 'contoso_tags' ? 'MultiSelect' : ''}Picklist`) ? [{ LogicalName: column, OptionSet: { Options } }] : [] }) : null),
  }));
  const NO_LABEL = [['no label', undefined], ['null', null], ['no list', {}], ['an empty list', { LocalizedLabels: [] }], ['an empty entry', { LocalizedLabels: [null] }],
    ['blank text', label('  ')], ['text of no language', { LocalizedLabels: [{ Label: 'Gold' }] }], ['no text', { LocalizedLabels: [{ Label: null, LanguageCode: 1033 }] }]];
  for (const [what, Label] of NO_LABEL) {
    const unsaid = (Value) => ({ Value, ...(Label === undefined ? {} : { Label }) });
    for (const written of ['Gold', 100000000]) {
      const used = await plan(written, [unsaid(100000000), SILVER]);
      assert.deepEqual([used.status, used.approval, used.tables[0].undecided, used.tables[0].rows], ['undecided', undefined, [{ what: 'values', why: 'partial' }], [{ row: 0, state: 'undecided', why: 'partial' }]], `${what}, of the option ${written} uses`);
      const unused = await plan(written, [GOLD, unsaid(100000001)]);
      assert.deepEqual([unused.status, unused.approval && unused.approval.tables[0].options], ['ready', [{ column: 'contoso_tier', value: 100000000, label: 'Gold' }]], `${what}, of an option ${written} does not use`);
    }
    // 'Gold' is on no option: the spec's number says which one it was, but the option without a label may be the one that is called so now.
    assert.deepEqual((await plan('Gold', [RENAMED, unsaid(100000001)])).tables[0].undecided, [{ what: 'values', why: 'partial' }], `${what}, of the option the row may mean`);
    assert.equal((await plan(100000000, [RENAMED, unsaid(100000001)])).status, 'ready', `${what}: a number means no other option`);
  }
  // One that has a label only in the caller's own language has one.
  assert.deepEqual((await plan('Gold', [{ Value: 100000000, Label: { UserLocalizedLabel: { Label: 'Gold', LanguageCode: 1033 } } }])).approval.tables[0].options, [{ column: 'contoso_tier', value: 100000000, label: 'Gold' }]);
  const RED = { Value: 100000000, Label: label('Red') };
  const blue = (Label) => ({ Value: 100000001, Label });
  assert.equal((await plan('Red', [RED, blue(null)], 'contoso_tags')).status, 'ready');
  assert.deepEqual((await plan('Red,Blue', [RED, blue(null)], 'contoso_tags')).tables[0].undecided, [{ what: 'values', why: 'partial' }]);
  // Two rows, and two things that are not known: each row says its own.
  const two = planned(await env.plan(specOf({ contoso_project: [{ contoso_name: 'Alpha', contoso_tier: 'Gold' }, { contoso_name: 'Beta', contoso_tier: 100000007 }] }), {
    answer: (p) => (/PicklistAttributeMetadata/.test(p) && p.includes("'contoso_project'") ? json(200, { value: p.includes('CRM.Picklist') ? [{ LogicalName: 'contoso_tier', OptionSet: { Options: [{ Value: 100000000, Label: null }] } }] : [] }) : null),
  }));
  assert.deepEqual([two.tables[0].undecided, two.tables[0].rows.map((r) => r.why)], [[{ what: 'values', why: 'partial' }, { what: 'values', why: 'value' }], ['partial', 'value']]);
});

test('the other lists of columns a plan reads are held to the same: the types of its key columns, and which columns are secured', { timeout: 240000 }, async () => {
  const env = await world({ built: specOf(undefined, coded(true)) });
  const secured = specOf({ contoso_project: [{ contoso_name: 'Alpha' }] }, (s) => { s.entities[0].columns[0].isSecured = true; });
  const row = (IsSecured, LogicalName = 'contoso_tier') => ({ LogicalName, IsSecured });
  const answered = async (spec, of, value) => planned(await env.plan(spec, { answer: (p) => (p.includes(of) ? json(200, { value }) : null) }));
  assert.equal((await answered(secured, 'LogicalName,IsSecured', [row(true)])).status, 'ready');
  assert.deepEqual((await answered(secured, 'LogicalName,IsSecured', [row(false)])).tables[0].stops, ['column-not-secured']);
  for (const value of [[row(true), null], [row(true), { IsSecured: false }], [row(false), row(true)]]) {
    const result = await answered(secured, 'LogicalName,IsSecured', value);
    assert.deepEqual([result.status, result.tables[0].undecided, result.tables[0].stops], ['undecided', [{ what: 'columns', why: 'partial' }], []], JSON.stringify(value));
  }
  const keyed = specOf({ contoso_project: [{ contoso_name: 'Alpha', contoso_code: 'c1' }] }, coded(false));
  const type = { LogicalName: 'contoso_code', AttributeType: 'String' };
  assert.equal((await answered(keyed, 'LogicalName,AttributeType', [type])).status, 'ready');
  for (const value of [[type, null], [type, { AttributeType: 'String' }], [type, type]]) assert.deepEqual((await answered(keyed, 'LogicalName,AttributeType', value)).tables[0].undecided, [{ what: 'key', why: 'partial' }], JSON.stringify(value));
});

test('an option value is held to its column\'s kind, a label of digits is a label, and a negative value reaches the caller', { timeout: 240000 }, async () => {
  const env = await world();
  const option = ([value, text]) => ({ Value: value, Label: { LocalizedLabels: [{ Label: text, LanguageCode: 1033 }] } });
  // The first project row's tier, as `written`, planned where the live column is of `cast` and has `options`.
  const plan = async ({ written, cast = 'Picklist', options, change }) => planned(await env.plan(specOf({ contoso_project: [{ contoso_name: 'Alpha', contoso_tier: written }] }, change), {
    answer: (p) => (/CRM\.(MultiSelect)?PicklistAttributeMetadata/.test(p) ? json(200, { value: p.includes(`CRM.${cast}Attribute`) ? [{ LogicalName: 'contoso_tier', OptionSet: { Options: options.map(option) } }] : [] }) : null),
  }));
  const digits = (s) => { s.entities[0].columns[0].options = ['100', '200']; };
  const undeclared = (s) => { s.entities[0].existing = true; s.entities[0].columns.shift(); };
  const multi = (s) => { s.entities[0].columns[0].type = 'MultiChoice'; };
  const tiers = [[100000000, 'Gold'], [100000001, 'Silver']];
  const VALUE = [{ what: 'values', why: 'value' }];
  for (const [label, given, used] of [
    ['labels of digits, as the spec numbers them', { written: '100', change: digits, options: [[100000000, '100'], [100000001, '200']] }, [{ column: 'contoso_tier', value: 100000000, label: '100' }]],
    ['labels of digits, swapped there', { written: '100', change: digits, options: [[100000000, '200'], [100000001, '100']] }, null],
    ['a single choice there is a multi-select', { written: 'Gold', cast: 'MultiSelectPicklist', options: tiers }, null],
    ['a multi-select there is a single choice', { written: 'Gold', change: multi, options: tiers }, null],
    ['a number written as text', { written: '100000000', options: tiers }, null],
    ['a number', { written: 100000000, options: tiers }, [{ column: 'contoso_tier', value: 100000000, label: 'Gold' }]],
    ['a negative value of a column the spec does not declare', { written: -1, change: undeclared, options: [[-1, 'None']] }, [{ column: 'contoso_tier', value: -1, label: 'None' }]],
    ['a negative value in a multi-select', { written: '-1', change: undeclared, cast: 'MultiSelectPicklist', options: [[-1, 'None']] }, [{ column: 'contoso_tier', value: -1, label: 'None' }]],
  ]) {
    const result = await plan(given);
    assert.deepEqual(result.tables[0].undecided, used ? [] : VALUE, label);
    assert.deepEqual(result.approval && result.approval.tables[0].options, used || undefined, label);
  }
});

test('the request policy decides as for a plan of the app: the same refusals, before anything is read', async () => {
  const env = await world({ built: null });
  const cases = {
    'a kind the server has not enabled': [specOf(ROWS()), { enabledKinds: ['entities', 'relationships'] }],
    'rows with no key': [specOf({ contoso_task: [{ contoso_note: 'x' }] })],
    'more rows than one call matches': [specOf({ contoso_task: Array.from({ length: 201 }, (_, i) => ({ contoso_name: `T${i}` })) })],
    'a feature this host refuses': [specOf(ROWS(), (s) => { s.dashboards = [{ name: 'Overview' }]; })],
    'no solution': [specOf(ROWS(), (s) => { delete s.solution.uniqueName; })],
  };
  const open = hostingWith(['app.plan']);
  for (const [label, [spec, hooks = {}]] of Object.entries(cases)) {
    const answer = await env.plan(spec, { hooks });
    assert.deepEqual([answer.ok, answer.sent], [false, []], label);
    const asPlan = decideRequest(open, { operation: 'app.plan', spec, ...hooks });
    assert.equal(asPlan.allowed, false, label);
    const { refusals } = answer.error.details;
    assert.deepEqual(refusals ? refusals.map((r) => r.code) : [answer.error.code], asPlan.refusals.map((r) => r.code), label);
  }
  planned(await env.plan(specOf(ROWS()), { hooks: { enabledKinds: ['entities', 'relationships', 'sampleData'] } }));
});

test('an invalid spec, another app than the host opened and an input the hosted plan does not take are refused, nothing read', async () => {
  const env = await world({ built: null });
  const invalid = await env.plan(specOf({ contoso_nowhere: [{ contoso_name: 'A' }] }));
  assert.deepEqual([invalid.error.code, invalid.sent], ['SPEC_INVALID', []]);
  const other = await env.plan(specOf(ROWS()), { app: 'contoso_other' });
  assert.deepEqual([other.error.code, other.error.outcome, other.sent], ['OPERATION_FAILED', 'nothing', []]);
  const engine = nodeEngine.createEngine({ profile: 'hosting', url: SERVICES.url, pluginVersion: '99.0.0' });
  assert.equal((await engine.run({ op: 'data.plan', input: { spec: specOf(ROWS()), dataModelInRun: true } })).error.code, 'INVALID_INPUT');
  assert.equal((await engine.run({ op: 'data.plan', input: { spec: specOf(ROWS()) } })).error.code, 'CAPABILITY_UNAVAILABLE');
});

test('every request is a GET without a body, and a cancelled plan answers nothing and asks for nothing more', { timeout: 240000 }, async () => {
  const env = await world();
  const whole = await env.plan(specOf(ROWS()));
  assert.ok(whole.sent.length > 0 && whole.sent.every((line) => line.startsWith('GET /')), whole.sent.join('\n'));
  const signed = await env.plan(specOf(ROWS()), { realm: { E: nodeEngine, sdkCore: core, compose: (...parts) => composePorts(...parts, true), cross: (fn) => fn } });
  assert.deepEqual(signed, whole, 'a host that signs its own reads is answered the same plan');
  // Cancelled at a read: those already under way beside it are all that leaves, so none that only its answer leads to.
  for (const [at, never] of [["LogicalName='contoso_project')?", '/solutioncomponents?'], ['/solutions?', '/contoso_'], ['/contoso_projects?', "'contoso_project')/Attributes"]]) {
    const stopped = await env.plan(specOf(ROWS()), { cancelAt: at });
    assert.deepEqual([stopped.ok, stopped.result, stopped.error.outcome], [false, null, 'nothing'], at);
    assert.ok(stopped.sent.some((l) => l.includes(at)) && !stopped.sent.some((l) => l.includes(never)), `${at}:\n${stopped.sent.join('\n')}`);
  }
});

// A client that answers every read of any table from one rule, for the bounds: no environment holds so many tables or pages.
function counting(rowsPage) {
  let reads = 0;
  const one = (value) => ({ status: 200, body: { value } });
  const get = async (url) => {
    reads += 1;
    const named = /LogicalName='([a-z0-9_]+)'/.exec(url);
    if (url.startsWith('/solutions?')) return one([{ solutionid: '00000000-0000-4000-8000-000000000001', uniquename: 'ContosoTasks' }]);
    if (url.startsWith('/solutioncomponents?') || url.includes('/Attributes')) return one([]);
    if (named) return { status: 200, body: { LogicalName: named[1], EntitySetName: `${named[1]}s`, PrimaryIdAttribute: `${named[1]}id`, MetadataId: '00000000-0000-4000-8000-000000000002', IsManaged: false, IsCustomEntity: true, TableType: 'Standard', IsActivity: false } };
    return { status: 200, body: rowsPage(url, reads) };
  };
  return { client: { get, chain: () => ({ apiUrl: (at) => `${ORIGIN}/api/data/v9.0${at}`, get, getAbsolute: get, release() {} }) }, reads: () => reads };
}
test('the reads are bounded: a key more rows share than a plan reads, and more tables than one plan reads, are not decided', async () => {
  const endless = counting((url, n) => ({ value: [], '@odata.nextLink': `${ORIGIN}/api/data/v9.0${url.slice(url.lastIndexOf('/')).replace(/&\$skiptoken=.*/, '')}&$skiptoken=${n}` }));
  const one = await planSampleData(specOf({ contoso_task: [{ contoso_name: 'T1' }] }), endless.client);
  assert.deepEqual([one.status, one.bound, one.tables[0].undecided], ['undecided', null, [{ what: 'rows', why: 'limit' }]]);
  assert.ok(endless.reads() <= MAX_READS.table + 1, String(endless.reads()));

  const names = Array.from({ length: 200 }, (_, i) => `contoso_t${i}`);
  const wide = specOf(Object.fromEntries(names.map((n) => [n, [{ contoso_name: 'A' }]])), (s) => { s.entities = names.map((n) => table(n, n, [])); s.relationships = []; });
  const many = counting(() => ({ value: [] }));
  const plan = await planSampleData(wide, many.client);
  assert.deepEqual([many.reads(), plan.status, plan.bound, plan.tables.length], [MAX_READS.plan, 'undecided', null, 200], 'every table is answered');
  assert.ok(plan.tables.at(-1).undecided.some((u) => u.why === 'limit'));
  assert.ok(plan.tables.every((t) => t.undecided.length || t.rows[0].state === 'missing'));
});

test('of many tables, only one that refers to a table the step comes to later is refused', async () => {
  // Each refers to the one before it, and the third also to the last: no order puts that parent first, so the tables are taken as the spec lists them.
  const names = Array.from({ length: 60 }, (_, i) => `contoso_t${i}`);
  const lookup = (to, from, name) => ({ type: 'OneToMany', referenced: to, referencing: from, lookup: { schemaName: name, displayName: name } });
  const row = (i, parent) => ({ contoso_name: `R${i}`, ...(parent === undefined ? {} : { $parent: { entity: names[parent], match: { contoso_name: `R${parent}` } } }) });
  const chain = (last) => specOf(Object.fromEntries(names.map((n, i) => [n, [row(i, i === 2 ? last : i ? i - 1 : undefined)]])), (s) => {
    s.entities = names.map((n) => table(n, n, []));
    s.relationships = [...names.slice(1).map((n, i) => lookup(names[i], n, 'contoso_BeforeId')), lookup(names.at(-1), names[2], 'contoso_LastId')];
  });
  const refused = async (last) => (await planSampleData(chain(last), counting(() => ({ value: [] })).client)).tables.filter((t) => t.stops.includes('rows-refused')).map((t) => t.table);
  assert.deepEqual(await refused(1), [], 'each parent comes first');
  assert.deepEqual(await refused(names.length - 1), [names[2]]);
});

test('the read policy of the plan admits its own reads and no other: rows only of the set and id a definition of a planned table told it', () => {
  const makeError = (code, message) => Object.assign(new Error(message), { code });
  const tables = ['contoso_task'];
  const policy = createReadPolicy({ origin: ORIGIN, operation: 'data.plan', makeError, profile: 'hosting', reads: createDataPlanReads(tables) });
  tables.push('account'); // the list is the policy's own from here: account stays refused below
  const root = `${ORIGIN}/api/data/v9.0/`;
  const admits = (where, { method = 'GET', headers = {}, at = root } = {}) => { try { policy.admitCall(null, { method, url: `${at}${where}`, headers }); return true; } catch { return false; } };
  const definition = "EntityDefinitions(LogicalName='contoso_task')?$select=LogicalName";
  const lookup = "contoso_tasks?$select=contoso_taskid,contoso_name&$filter=contoso_name%20eq%20'A''s'%20or%20contoso_name%20eq%20'B'";
  assert.ok(!admits(lookup), 'before the session was told of the set');
  const messages = (table, name = 'CreateMultiple') => `sdkmessagefilters?$select=sdkmessagefilterid&$filter=sdkmessageid/name eq '${name}' and primaryobjecttypecode eq '${table}'`;
  const told = (where, body, status = 200) => policy.observe(`${root}${where}`, { status, body });
  // None of these tells it of one: another table's definition, a failure, a column's answer, a set of the metadata.
  told("EntityDefinitions(LogicalName='account')?$select=LogicalName", { LogicalName: 'account', EntitySetName: 'accounts', PrimaryIdAttribute: 'accountid' });
  told(definition, { LogicalName: 'contoso_task', EntitySetName: 'accounts', PrimaryIdAttribute: 'accountid' }, 404);
  told("EntityDefinitions(LogicalName='contoso_task')/Attributes?$select=LogicalName", { LogicalName: 'contoso_task', EntitySetName: 'accounts', PrimaryIdAttribute: 'accountid' });
  told(definition, { LogicalName: 'contoso_task', EntitySetName: 'EntityDefinitions', PrimaryIdAttribute: 'metadataid' });
  told(definition, { LogicalName: 'contoso_task', EntitySetName: 'contoso_tasks', PrimaryIdAttribute: 'contoso_taskid' });
  for (const where of [lookup, `${lookup}&$skiptoken=%3Ccookie%3E`, lookup.replace('contoso_tasks', 'Contoso_Tasks'), definition, 'solutions?$select=solutionid&$filter=uniquename eq \'x\'',
    "EntityDefinitions(LogicalName='contoso_task')/Attributes?$select=LogicalName,IsSecured", messages('contoso_task')]) assert.ok(admits(where), where);
  for (const where of [messages('account'), messages('contoso_task', 'Create'), `${messages('contoso_task')} or primaryobjecttypecode eq 'account'`, messages('contoso_task').replace('$select=sdkmessagefilterid', '$select=sdkmessagefilterid,availability'), `${messages('contoso_task')}&$top=1`, 'sdkmessagefilters', 'sdkmessagefilters?$select=sdkmessagefilterid']) assert.ok(!admits(where), where);
  const by = (set, id = 'accountid', key = 'name') => `${set}?$select=${id},${key}&$filter=${key} eq 'A'`;
  for (const where of [
    by('EntityDefinitions', 'metadataid', 'logicalname'), by('GlobalOptionSetDefinitions', 'metadataid', 'name'), by('WhoAmI', 'a', 'b'), by('systemusers', 'internalemailaddress', 'lastname'), by('accounts'),
    by('contoso_tasks', 'contoso_secret', 'contoso_name'), 'contoso_tasks', 'WhoAmI', '$batch', "contoso_tasks(00000000-0000-4000-8000-000000000001)?$select=contoso_taskid,contoso_name&$filter=contoso_name eq 'A'",
    `${lookup}&$expand=owninguser`, `${lookup}&$top=1`, `${lookup}&$skiptoken=`, `${lookup} or contains(contoso_name,'B')`, `${lookup} or contoso_note eq 'B'`, "contoso_tasks?$select=contoso_taskid,contoso_name&$filter=contoso_name eq '%zz'",
    'solutions', "solutions?$select=solutionid&$filter=uniquename eq 'x'&$expand=publisherid", 'solutions(00000000-0000-4000-8000-000000000001)?$select=solutionid', 'solutioncomponents(00000000-0000-4000-8000-000000000001)',
    'EntityDefinitions(00000000-0000-4000-8000-000000000001)?$select=LogicalName', "EntityDefinitions(LogicalName='account')?$select=LogicalName", "EntityDefinitions(LogicalName='contoso_task')/Attributes(LogicalName='contoso_name')?$select=LogicalName",
    "EntityDefinitions(LogicalName='contoso_task')/Attributes/Microsoft.Dynamics.CRM.LookupAttributeMetadata?$select=LogicalName&$expand=OptionSet($select=Options)", "EntityDefinitions(LogicalName='contoso_task')/Keys?$select=LogicalName", 'EntityDefinitions?$select=LogicalName',
  ]) assert.ok(!admits(where), where);
  assert.ok(!admits(lookup, { method: 'POST' }) && !admits(lookup, { at: `${ORIGIN}/api/data/v9.2/` }));
  assert.ok(admits(definition, { headers: { Consistency: 'Strong' } }) && !admits(definition, { headers: { 'MSCRM.IncludeUnpublished': 'true' } }));
  assert.throws(() => createReadPolicy({ origin: ORIGIN, operation: 'data.plan', makeError, profile: 'local' }), /no read session under the local profile/);
  assert.throws(() => createReadPolicy({ origin: ORIGIN, operation: 'data.plan', makeError }), /needs the reads made for its run/);
  assert.throws(() => createReadPolicy({ origin: ORIGIN, operation: 'app.read', makeError, reads: createDataPlanReads([]) }), /takes no reads of its own/);
});

test('a session of the plan may read the tables the spec has rows for, and none whose list of rows is empty', async () => {
  const input = { spec: specOf({ contoso_project: [], contoso_task: [{ contoso_name: 'T1' }] }) };
  const op = require('../../../../../../plugins/model-apps/engine/operations/data-plan-live.js');
  const host = createMemoryHost({ credentials: 'engine' });
  const invocation = { ports: { ...host.ports, sdk: { core, attestation: { sha256: '0'.repeat(64), byteLength: 1 } } }, target: ORIGIN, deadlineMs: host.time.now() + 600000, maxResponseBytes: 4000000, app: { uniqueName: 'contoso_tasks' } };
  const { native } = admitNative(op, invocation, 'hosting', input);
  const given = [];
  openNative({
    op, native, input, scope: { note() {} }, parseUrl: contractParse(takeUrl(host.ports.url).port), warn: () => {},
    hostedReads: () => ({ ...hostedReads, 'data.plan': (admitted) => { const reads = hostedReads['data.plan'](admitted); given.push(reads); return reads; } }),
  });
  const definitionOf = (name) => given[0].refusal('/api/data/v9.0/', `EntityDefinitions(LogicalName='${name}')`, '$select=LogicalName');
  assert.deepEqual([given.length, definitionOf('contoso_task')], [1, null]);
  assert.match(definitionOf('contoso_project'), /is not a read the sample-data plan sends/);
  // And the plan asks nothing about the other one.
  const env = await world({ built: null });
  const answer = await env.plan(input.spec);
  assert.deepEqual(planned(answer).tables.map((t) => t.table), ['contoso_task']);
  assert.ok(answer.sent.every((line) => !line.includes('contoso_project')));
});

test('the preflight of an operation a hosted engine runs from its own file checks that file too', () => {
  const script = `const path = require('node:path'); const root = ${JSON.stringify(PLUGIN_ROOT)};
    const file = path.join(root, 'engine', 'operations', 'data-plan-live.js'); const { checkedOperation } = require(path.join(root, 'engine', 'index.js'));
    const before = checkedOperation('data.plan'); require(file).services = ['no-such-service'];
    let after; try { after = checkedOperation('data.plan'); } catch (error) { after = error.message; }
    process.stdout.write(JSON.stringify({ before, after, other: checkedOperation('data.add') }));`;
  const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  const { before, after, other } = JSON.parse(child.stdout);
  assert.deepEqual([before, other], [true, true]);
  assert.match(String(after), /no-such-service/);
});

test('in a realm with no host global the hosted single script answers the same plan, with the SDK beside it', { timeout: 240000 }, async () => {
  const { bundleEngine } = require('../../../../../../plugins/model-apps/scripts/host/bundle-engine.js');
  const { createRealmCopy } = require('../../../engine/tests/helpers/realm-copy.js');
  // An empty V8 context: the language and nothing else, so what the engine or the SDK reached for beyond its ports would not be there.
  const context = vm.createContext({});
  const evaluate = (code, { filename }) => vm.runInContext(code, context, { filename });
  const copy = createRealmCopy({ realm: { evaluate } });
  const realm = {
    E: evaluate(bundleEngine().code, { filename: 'hosted-engine.bundle.js' }),
    sdkCore: evaluate(`(function () { const module = { exports: {} }; (function (exports, module) {${fs.readFileSync(CORE, 'utf8')}\n})(module.exports, module); return module.exports; })()`, { filename: 'cds-maker-sdk.core.cjs' }),
    compose: evaluate(`(${composePorts})`, { filename: 'data-plan-ports.js' }),
    cross: (fn) => copy.toBare(fn),
  };
  const env = await world({ built: specOf({ contoso_project: [{ contoso_name: 'Alpha' }] }) });
  const refused = { answer: (p) => (p.startsWith('/contoso_tasks?') ? json(403, { error: { message: 'no' } }) : null) };
  for (const [options, status] of [[{}, 'ready'], [refused, 'undecided']]) {
    const bare = await env.plan(specOf(ROWS()), { ...options, realm });
    assert.equal(planned(bare).status, status);
    assert.deepEqual(bare, await env.plan(specOf(ROWS()), options));
  }
  assert.deepEqual(Object.keys(context), [], 'nothing was left on the global object');
});

test('the command line\'s data.plan is the spec-only one: its input, its answer, its refusal, and nothing of the live plan loaded', () => {
  const script = `
    const path = require('node:path');
    const root = ${JSON.stringify(PLUGIN_ROOT)};
    const { createEngineWithProfile } = require(path.join(root, 'engine', 'create-with-profile.js'));
    const { PROFILES } = require(path.join(root, 'engine', 'index.js'));
    const spec = ${JSON.stringify(specOf())};
    const calls = [];
    const engine = createEngineWithProfile({ environment: { sampleRows: () => { calls.push('sampleRows'); return ${JSON.stringify(ROWS())}; } } }, PROFILES.local, { capabilities: ['environment'], diagnostics: 'full' });
    const described = engine.describe().operations.find((o) => o.id === 'data.plan');
    engine.run({ op: 'data.plan', input: { spec } }).then(async (answer) => {
      const live = await engine.run({ op: 'data.plan', input: { spec, live: true } });
      const loaded = Object.keys(require.cache).map((f) => path.relative(root, f).split(path.sep).join('/'));
      process.stdout.write(JSON.stringify({ answer, live: live.error.message, calls, input: Object.keys(described.input.properties), native: described.native === true, loaded }));
    });`;
  const child = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', maxBuffer: 1 << 26 });
  assert.equal(child.status, 0, child.stderr);
  const got = JSON.parse(child.stdout);
  assert.deepEqual(got.answer, {
    ok: true, op: 'data.plan', warnings: [],
    result: { steps: ['contoso_project', 'contoso_task'].map((name) => ({ phase: 'sample-data', label: `2 sample record(s) -> ${name}` })) },
  });
  assert.match(got.live, /^invalid input for 'data\.plan': .*live/);
  assert.deepEqual([got.calls, got.input, got.native], [['sampleRows'], ['spec', 'dataModelInRun'], false]);
  assert.ok(got.loaded.includes('engine/operations/data-plan.js'));
  for (const file of ['engine/hosted-operations.js', 'engine/operations/data-plan-live.js', 'engine/build/live-data-plan.js', 'engine/transport/data-plan-reads.js', 'engine/transport/hosted-reads.js', 'engine/native-views.js', 'engine/transport/read-policy.js']) assert.ok(!got.loaded.includes(file), `${file} is not loaded`);
  // A hosted engine describes the live one, under the same name.
  const hosted = nodeEngine.createEngine({ profile: 'hosting', url: SERVICES.url, pluginVersion: '99.0.0' }).describe().operations.find((o) => o.id === 'data.plan');
  assert.deepEqual([Object.keys(hosted.input.properties), hosted.native, hosted.mutates], [['spec'], true, false]);
});

test('the plans above had every status there is, so each was held to the wire schema', () => {
  assert.deepEqual([...answered].sort(), ['nothing', 'ready', 'stops', 'undecided']);
});
