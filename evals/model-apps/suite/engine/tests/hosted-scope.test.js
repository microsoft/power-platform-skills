'use strict'; // @test area=engine-core layer=unit kind=pin
// What the registered `hosting` profile (engine/profiles/hosting.json) offers, one pinned row per cell: every operation, variant,
// App Spec feature and rule it classifies, with its cell and — for a cell that is not on — the class tag its reason starts with.
//
//   on          offered to a hosted caller today;
//   later       planned: a later change opens it once what its reason names exists ([later]);
//   off         not planned here: an administrator's task ([admin]), a developer's tool ([pro-dev]), meaningless in a sandbox
//               ([not-hosted]), or owned by the service around the engine ([service]). An `off` cell may also carry [later] when a
//               whole family (generative pages, the data commands, teardown) waits on one piece of hosted state.
//
// A hosted Dataverse write is not offered at all: every write cell is off or later, and read, plan and verify stay later until their
// hosted path is proved in a bare runtime. The one read on is data.plan, whose hosted form is (scripts/tests/build/data-plan-live.test.js); that of app.list is proved too (engine/tests/app-list-hosted.test.js) and not open yet. The table below is the review surface for any change to that: opening a cell changes its
// row here, in the same change, on purpose. engine/tests/hosted-boundary.test.js proves the same boundary against the sends.
//
// The command line runs the `local` profile only, and its catalogue (`modelapps.js --describe`) prints nothing of hosting: the last
// test pins its bytes, so a hosted change that leaks into the command line's catalogue fails here.

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const PROFILES = require('../../../../../plugins/model-apps/engine/profiles/index.js');
const { createEngine, CAPABILITIES, CODES } = require('../../../../../plugins/model-apps/engine/index.js');
const { createEngineWithProfile } = require('../../../../../plugins/model-apps/engine/create-with-profile.js');
const { REASON_TAGS, reasonTag } = require('../../../../../plugins/model-apps/engine/policy.js');
const { decideOperation, decideVariants, decideRequest, OPERATION_VARIANTS, RULE_CODES, policyOnlyIn } = require('../../../../../plugins/model-apps/engine/contract/request-policy.js');
const { SERVICES } = require('./helpers/node-url-facts.js');
const { hostingWith, DEPLOYMENT, registeredEngine } = require('./helpers/registered-engine.js');

const HOSTING = PROFILES.hosting;

// [id, cell, tag]: tag is the class tag the reason starts with (engine/policy.js REASON_TAGS), or null for a cell that is on.
const OPERATION_ROWS = [
  ['spec.validate', 'on', null],
  ['spec.lint', 'on', null],
  ['spec.lint.appDir', 'off', 'not-hosted'],
  ['spec.render', 'on', null],
  ['spec.render.envUrl', 'off', 'not-hosted'],
  ['spec.writeDoc', 'off', 'not-hosted'],
  ['app.plan', 'later', 'later'],
  ['app.plan.changedOnly', 'later', 'later'],
  ['app.build', 'later', 'later'],
  ['app.build.changedOnly', 'later', 'later'],
  ['app.verify', 'later', 'later'],
  ['app.read', 'later', 'later'],
  ['app.teardown.plan', 'off', 'later'],
  ['app.teardown', 'off', 'later'],
  ['data.plan', 'on', null],
  ['data.add', 'off', 'later'],
  ['data.fix', 'off', 'later'],
  ['solution.inspect', 'later', 'later'],
  ['app.list', 'later', 'later'],
  ['table.list', 'later', 'later'],
  ['language.list', 'later', 'later'],
  ['ai.preflight', 'later', 'later'],
  ['table.lookupMetadata', 'later', 'later'],
  ['app.commandStates', 'later', 'later'],
  ['dataverse.request', 'off', 'pro-dev'],
  ['dataverse.read', 'later', 'later'],
  ['solution.provision', 'off', 'service'],
  ['page.sharedCheck', 'off', 'later'],
  ['solution.addPage', 'off', 'later'],
  ['page.baseCheck', 'off', 'later'],
  ['page.upload', 'off', 'later'],
  ['page.command', 'off', 'later'],
  ['app.create', 'off', 'later'],
  ['connector.describe', 'off', 'pro-dev'],
  ['connection.list', 'off', 'pro-dev'],
  ['customApi.list', 'off', 'pro-dev'],
  ['promotion.plan', 'off', 'admin'],
  ['solution.settings', 'off', 'admin'],
  ['dataverseOperation.list', 'off', 'pro-dev'],
  ['connectionReference.create', 'off', 'admin'],
  ['entities.provision', 'off', 'pro-dev'],
  ['configuration.recover', 'off', 'admin'],
];

const FEATURE_ROWS = [
  ['schemaVersion', 'on', null],
  ['minimumPluginVersion', 'on', null],
  ['languageCode', 'on', null],
  ['solution', 'on', null],
  ['app', 'on', null],
  ['appShell', 'on', null],
  ['design', 'on', null],
  ['personas', 'on', null],
  ['roleGrants', 'on', null],
  ['entities', 'on', null],
  ['globalChoices', 'on', null],
  ['relationships', 'on', null],
  ['forms', 'on', null],
  ['views', 'on', null],
  ['charts', 'on', null],
  ['webResources', 'on', null],
  ['sampleData', 'on', null],
  ['ai', 'on', null],
  ['fieldSecurityProfiles', 'later', 'later'],
  ['dashboards', 'later', 'later'],
  ['businessRules', 'later', 'later'],
  ['businessProcessFlows', 'later', 'later'],
  ['commands', 'later', 'later'],
  ['commandStates', 'later', 'later'],
  ['pages', 'later', 'later'],
  ['createIdentity', 'later', 'later'],
  ['forms.declared', 'later', 'later'],
  ['dashboards.declared', 'later', 'later'],
  ['businessRules.declared', 'later', 'later'],
  ['businessProcessFlows.declared', 'later', 'later'],
  ['views.declared', 'later', 'later'],
  ['charts.declared', 'later', 'later'],
  ['webResources.declared', 'later', 'later'],
  ['commands.managed', 'later', 'later'],
  ['webResources.script', 'later', 'later'],
  ['forms.events', 'later', 'later'],
  ['duplicateDetectionRules', 'off', 'admin'],
  ['environmentVariables', 'off', 'admin'],
  ['connectionReferences', 'off', 'admin'],
  ['configurationIdentity', 'off', 'admin'],
  ['customApis', 'off', 'pro-dev'],
];

// Rules are switches, not cells: on means the profile enforces it. Hosting enforces every one, including the two that refuse what a
// hosted build cannot do yet (an assignment it cannot undo, a chart measure it does not verify); the command line enforces none.
const RULE_ROWS = [
  ['solutionRequired', 'on', 'off'],
  ['existingTableUnchanged', 'on', 'off'],
  ['inlineContent', 'on', 'off'],
  ['sampleDataKeyed', 'on', 'off'],
  ['sampleDataBounded', 'on', 'off'],
  ['noAssignment', 'on', 'off'],
  ['chartMeasurePrimaryCount', 'on', 'off'],
];

const rowsOf = (rows) => Object.fromEntries(rows.map(([id, cell, tag]) => [id, [cell, tag]]));
const cellsOf = (section) => Object.fromEntries(Object.entries(HOSTING[section]).map(([id, cell]) => [id, [cell, cell === 'on' ? null : reasonTag(HOSTING.reasons[id])]]));

test('every hosting operation and variant cell is the pinned row, with its class tag', () => {
  assert.deepEqual(cellsOf('operations'), rowsOf(OPERATION_ROWS));
});

test('every hosting App Spec feature cell is the pinned row, with its class tag', () => {
  assert.deepEqual(cellsOf('features'), rowsOf(FEATURE_ROWS));
});

test('every hosting rule is on, and every rule is off on the command line', () => {
  assert.deepEqual(HOSTING.rules, Object.fromEntries(RULE_ROWS.map(([id, hosting]) => [id, hosting])));
  assert.deepEqual(PROFILES.local.rules, Object.fromEntries(RULE_ROWS.map(([id, , local]) => [id, local])));
  for (const [id] of RULE_ROWS) assert.match(HOSTING.reasons[id], /\S/, `hosting says why ${id} is on`);
});

// The class tags themselves: the profile loader refuses an untagged reason, and a 'later' cell whose reason is not [later].
test('a profile whose reason has no class tag, or a later cell tagged as not planned, is refused when the engine is made', () => {
  assert.deepEqual([...REASON_TAGS], ['later', 'admin', 'pro-dev', 'not-hosted', 'service']);
  const clone = () => JSON.parse(JSON.stringify(HOSTING));
  const untagged = clone();
  untagged.reasons['table.list'] = 'not yet';
  const mislabelled = clone();
  mislabelled.reasons['table.list'] = '[admin] an administrator lists tables';
  const featureUntagged = clone();
  featureUntagged.reasons.pages = 'pages come later';
  for (const [profile, says] of [[untagged, /operations 'table\.list' .*no class tag/], [mislabelled, /'table\.list' is "later" but its reason is tagged \[admin\]/], [featureUntagged, /features 'pages' .*no class tag/]]) {
    assert.throws(() => createEngineWithProfile({}, profile, {}), (error) => error.code === CODES.PROFILE_INCOMPLETE && says.test(error.message));
  }
  // A rule's reason says why it is on; it is not a class, so it carries no tag.
  assert.doesNotThrow(() => createEngineWithProfile({}, clone(), {}));
  assert.equal(reasonTag(HOSTING.reasons.noAssignment), null);
});

// The registry checks each profile names itself as it is registered: a copy of the command line's profile put in hosting.json's
// place (every hosted rule off with it) stops the engine from loading, in an engine folder copied for the test so the tree is left as it is.
test('a profile registered under another name than its own stops the engine from loading', () => {
  assert.deepEqual(Object.entries(PROFILES).map(([key, profile]) => [key, profile.name]), [['local', 'local'], ['hosting', 'hosting']]);
  const localText = fs.readFileSync(path.join(PLUGIN_ROOT, 'engine', 'profiles', 'local.json'), 'utf8');
  assert.throws(() => registeredEngine({ plant: { 'profiles/hosting.json': localText } }), /engine\/profiles\/hosting\.json names itself "local"/);
  const unnamed = JSON.stringify({ ...JSON.parse(localText), name: undefined });
  assert.throws(() => registeredEngine({ plant: { 'profiles/local.json': unnamed } }), /engine\/profiles\/local\.json names itself undefined/);
});

test('every operation and variant that is not on is refused by its cell, naming the cell and its reason', () => {
  for (const [id, cell] of OPERATION_ROWS.filter(([, c]) => c !== 'on')) {
    const variant = OPERATION_VARIANTS.includes(id);
    const refusal = variant ? decideVariants(HOSTING, id.split('.').slice(0, 2).join('.'), [id]) : decideOperation(HOSTING, id);
    assert.ok(refusal, `${id} is refused`);
    assert.equal(refusal.code, 'NOT_ENABLED_IN_PROFILE', id);
    assert.equal(refusal.details.cell, cell, id);
    assert.equal(refusal.details.reason, HOSTING.reasons[id], id);
    assert.equal(variant ? refusal.details.variant : refusal.details.operation, id);
  }
  for (const [id] of OPERATION_ROWS.filter(([, c]) => c === 'on')) assert.equal(decideOperation(HOSTING, id), null, id);
});

test('every App Spec feature that is not on refuses a hosted plan that uses it, once the plan itself is open', () => {
  // The plan is 'later', so on the registered profile it is refused by its own cell first; with only the deployment cells on, a spec
  // that uses one of these features is refused by the feature's cell. One feature per class tag, each as an App Spec writes it.
  const open = hostingWith(DEPLOYMENT);
  const base = { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, app: { name: 'Task Tracker' } };
  const uses = [
    ['pages', 'later', { pages: [{ name: 'Overview' }] }],
    ['dashboards', 'later', { dashboards: [{ name: 'Overview' }] }],
    ['webResources.script', 'later', { webResources: [{ name: 'contoso_/scripts/task.js', content: 'function onLoad() {}' }] }],
    ['forms.events', 'later', { forms: [{ entity: 'contoso_task', events: [{ event: 'onload', library: 'contoso_/scripts/task.js', function: 'onLoad' }] }] }],
    ['environmentVariables', 'off', { environmentVariables: [{ schemaName: 'contoso_Setting' }] }],
    ['customApis', 'off', { customApis: [{ uniqueName: 'contoso_Do' }] }],
  ];
  for (const [feature, cell, over] of uses) {
    assert.deepEqual(decideRequest(HOSTING, { operation: 'app.plan', spec: { ...base, ...over } }).refusals.map((r) => r.details.operation), ['app.plan'], feature);
    const refusals = decideRequest(open, { operation: 'app.plan', spec: { ...base, ...over } }).refusals;
    const refusal = refusals.find((r) => r.details.feature === feature);
    assert.ok(refusal, `${feature}: ${JSON.stringify(refusals)}`);
    assert.equal(refusal.code, 'NOT_ENABLED_IN_PROFILE');
    assert.equal(refusal.details.cell, cell);
    assert.equal(refusal.details.reason, HOSTING.reasons[feature]);
  }
});

test('the two hosted-only rules refuse what a hosted build cannot do yet, and the command line allows it', async () => {
  const open = hostingWith(DEPLOYMENT);
  const base = { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, app: { name: 'Task Tracker' } };
  const assign = { assignTo: { users: ['maker@contoso.com'] } };
  // [code, the spec's sections, the section and index the refusal names]
  const cases = [
    [RULE_CODES.noAssignment, { personas: [{ key: 'pm', name: 'Project manager', ...assign }] }, { section: 'personas', index: 0 }],
    [RULE_CODES.noAssignment, { personas: [{ key: 'pm', name: 'Project manager' }], fieldSecurityProfiles: [{ name: 'Salary', ...assign }] }, { section: 'fieldSecurityProfiles', index: 0 }],
    [RULE_CODES.chartMeasurePrimaryCount, { charts: [{ entity: 'contoso_task', name: 'All' }, { entity: 'contoso_task', name: 'By owner', measure: 'sum' }] }, { section: 'charts', index: 1 }],
  ];
  // Through run(), with the safe answer the only one a hosted engine gives: the projected refusal keeps the section, which is how
  // a caller tells a persona's assignment from a field security profile's at the same index.
  const hosted = createEngineWithProfile({}, open, { capabilities: [...CAPABILITIES], services: SERVICES });
  for (const [code, over, at] of cases) {
    const spec = { ...base, ...over };
    assert.deepEqual(decideRequest(open, { operation: 'app.plan', spec }).refusals.filter((r) => r.code === code).map((r) => r.details), [at], code);
    assert.ok(!(decideRequest(PROFILES.local, { operation: 'app.plan', spec }).refusals || []).some((r) => r.code === code), `${code} under local`);
    const answer = await hosted.run({ op: 'app.plan', input: { spec, env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: {} } });
    assert.equal(answer.error.code, CODES.POLICY_REFUSED, `${code}: ${answer.error.message}`);
    assert.deepEqual(answer.error.details.refusals.filter((r) => r.code === code).map((r) => r.details), [at], code);
  }
});

test('a hosted engine with every capability offers only the authoring operations and the sample-data plan, and refuses a policy-only build by its own code', async () => {
  const engine = createEngine({}, { profile: 'hosting', capabilities: [...CAPABILITIES], services: SERVICES });
  const described = engine.describe();
  assert.deepEqual(described.operations.map((o) => o.id), OPERATION_ROWS.filter(([id, c]) => c === 'on' && !OPERATION_VARIANTS.includes(id)).map(([id]) => id));
  assert.ok(described.operations.every((o) => o.mutates === false));
  assert.deepEqual(described.policyOnly, policyOnlyIn('hosting').map((id) => ({ id, cell: HOSTING.operations[id], reason: HOSTING.reasons[id] })));
  const build = await engine.run({ op: 'app.build', input: {} });
  assert.equal(build.error.code, CODES.OPERATION_NOT_CALLABLE);
  assert.equal(build.error.outcome, 'nothing');
});

// The command line's catalogue, as `modelapps.js --describe` prints it: its bytes are pinned. It renders the local profile only, so
// nothing in this file may change it; a deliberate command-line change updates the length and the digest here in the same change.
test('the command line catalogue is unchanged by the hosting profile', () => {
  const run = spawnSync(process.execPath, [path.join(PLUGIN_ROOT, 'scripts', 'modelapps.js'), '--describe'], {
    env: { ...process.env, POWER_PLATFORM_SKILLS_TELEMETRY_MODEL_APPS_OPTOUT: '1' },
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(run.status, 0, String(run.stderr));
  assert.equal(JSON.parse(run.stdout.toString('utf8')).profile.name, 'local');
  assert.equal(run.stdout.length, 34874);
  assert.equal(crypto.createHash('sha256').update(run.stdout).digest('hex'), '2205ab9655f527bee02c267cf2cef35147cf496a289fcdf8b24fa0677f92bf40');
});
