'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The early check: an authoring operation (spec.validate, spec.lint, spec.render) under a profile that refuses part of an App Spec
// answers `unsupported`, the whole list of what a build of that spec would be refused for (engine/contract/unsupported-items.js).
//
// The uses below are driven from the engine's own lists - SPEC_FEATURES, RULES, the aspects of an existing table, KINDS - so a new
// feature, rule, aspect or kind fails the first test until it has a spec that uses it, and is then held to everything here: that it is
// listed, where the spec has it, with something the author can do, and that the list and the build's own decision never disagree.

const test = require('node:test');
const assert = require('node:assert/strict');
const PROFILES = require('../../../../../plugins/model-apps/engine/profiles/index.js');
const { createEngine, CAPABILITIES } = require('../../../../../plugins/model-apps/engine/index.js');
const { decideRequest, RULES, KINDS, REFUSAL_MESSAGES, refusesPart } = require('../../../../../plugins/model-apps/engine/contract/request-policy.js');
const { SPEC_FEATURES, TOP_LEVEL_KEYS, SECTION_KINDS } = require('../../../../../plugins/model-apps/engine/contract/spec-features.js');
const { unsupportedIn, UNSUPPORTED_RESULT, MAX_PLACES, FEATURE_OPTIONS, RULE_ITEMS } = require('../../../../../plugins/model-apps/engine/contract/unsupported-items.js');
const { createSafeProjector } = require('../../../../../plugins/model-apps/engine/safe-envelope.js');
const { SAFE } = require('../../../../../plugins/model-apps/engine/errors.js');
const renderOperation = require('../../../../../plugins/model-apps/engine/operations/spec-render.js');
const { compileViewIntent } = require('../../../../../plugins/model-apps/engine/contract/view-reconcile.js');
const { undeclared, MAX_LIST } = require('../../../../../plugins/model-apps/engine/contract/result-schema.js');
const { renderAppSpecDoc } = require('../../../../../plugins/model-apps/engine/features/app/spec-doc.js');
const { SERVICES } = require('./helpers/node-url-facts.js');
const { loadBare } = require('./helpers/bare-vm.js');
const { hostingWith, DEPLOYMENT, deploymentEngine } = require('./helpers/registered-engine.js');
const { committedSpecs, mutations } = require('../../scripts/tests/helpers/cli-characterization.js');
const { readCorpus } = require('../../scripts/tests/helpers/app-spec-contract-corpus.js');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

const ENV = 'https://contoso.crm.dynamics.com';
const clone = (v) => JSON.parse(JSON.stringify(v));
// The registered hosting profile, with the operations that build from a spec on: what a build is refused for once a host offers one.
const HOSTING = hostingWith(DEPLOYMENT);
const ID = '11111111-1111-4111-8111-111111111111';

const table = (over = {}) => ({ schemaName: 'contoso_task', displayName: 'Task', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [], ...over });
const spec = (over = {}) => ({ solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, app: { name: 'Task Tracker' }, entities: [table()], ...over });
const entry = (key, over = {}) => ({ [key]: [{ entity: 'contoso_task', name: 'Open tasks', ...over }] });

// A spec that uses each feature, and where in it the use is.
const FEATURE_USES = {
  schemaVersion: [{ schemaVersion: 2 }, ['schemaVersion']],
  minimumPluginVersion: [{ minimumPluginVersion: '2.13.0' }, ['minimumPluginVersion']],
  languageCode: [{ languageCode: 1033 }, ['languageCode']],
  solution: [{}, ['solution']],
  app: [{}, ['app']],
  appShell: [{ appShell: { areas: [] } }, ['appShell']],
  design: [{ design: {} }, ['design']],
  personas: [{ personas: [{ persona: 'Dispatcher', jobs: [] }] }, ['personas', 0]],
  roleGrants: [{ roleGrants: [{ role: 'Clerk', privileges: [] }] }, ['roleGrants', 0]],
  entities: [{}, ['entities', 0]],
  fieldSecurityProfiles: [entry('fieldSecurityProfiles'), ['fieldSecurityProfiles', 0]],
  globalChoices: [entry('globalChoices'), ['globalChoices', 0]],
  relationships: [{ relationships: [{ schemaName: 'contoso_a_b' }] }, ['relationships', 0]],
  forms: [entry('forms'), ['forms', 0]],
  views: [entry('views'), ['views', 0]],
  charts: [entry('charts'), ['charts', 0]],
  dashboards: [entry('dashboards'), ['dashboards', 0]],
  businessRules: [entry('businessRules'), ['businessRules', 0]],
  businessProcessFlows: [entry('businessProcessFlows'), ['businessProcessFlows', 0]],
  duplicateDetectionRules: [entry('duplicateDetectionRules'), ['duplicateDetectionRules', 0]],
  commands: [entry('commands'), ['commands', 0]],
  commandStates: [{ commandStates: [{ entity: 'contoso_task', rowId: ID }] }, ['commandStates', 0]],
  webResources: [{ webResources: [{ name: 'contoso_/a.css', type: 'css', content: 'a{}' }] }, ['webResources', 0]],
  pages: [{ pages: [{ key: 'home', name: 'Home' }] }, ['pages', 0]],
  sampleData: [{ sampleData: { contoso_task: [{ contoso_name: 'One' }] } }, ['sampleData', 'contoso_task']],
  ai: [{ ai: {} }, ['ai']],
  environmentVariables: [{ environmentVariables: [{ schemaName: 'contoso_Url' }] }, ['environmentVariables', 0]],
  connectionReferences: [{ connectionReferences: [{ logicalName: 'contoso_ref' }] }, ['connectionReferences', 0]],
  customApis: [{ customApis: [{ uniqueName: 'contoso_Do' }] }, ['customApis', 0]],
  configurationIdentity: [{ configurationIdentity: 'stable-v1' }, ['configurationIdentity']],
  createIdentity: [{ createIdentity: 'stable-v1' }, ['createIdentity']],
  ...Object.fromEntries(['forms', 'dashboards', 'businessRules', 'businessProcessFlows', 'views', 'charts']
    .map((key) => [`${key}.declared`, [entry(key, { reconcile: 'declared' }), [key, 0, 'reconcile']]])),
  'webResources.declared': [{ webResources: [{ name: 'contoso_/a.css', type: 'css', content: 'a{}', reconcile: 'declared' }] }, ['webResources', 0, 'reconcile']],
  'commands.managed': [entry('commands', { key: 'open' }), ['commands', 0, 'key']],
  'webResources.script': [{ webResources: [{ name: 'contoso_/a.js', type: 'js', content: '1' }] }, ['webResources', 0]],
  'forms.events': [entry('forms', { events: [{ event: 'onload' }] }), ['forms', 0, 'events']],
};

// A spec that breaks each rule, and where; existingTableUnchanged once for each thing of the table it holds unchanged.
const existing = (over) => ({ entities: [table({ schemaName: 'account', existing: true, ...over })] });
const TABLE_USES = {
  'ai-summary': [{ ...existing({}), ai: { summaries: { tables: { account: { enabled: true } } } } }, ['entities', 0]],
  icon: [existing({ icon: 'contoso_/a.svg' }), ['entities', 0, 'icon']],
  'icon (vector)': [existing({ vectorIcon: 'contoso_/a.svg' }), ['entities', 0, 'vectorIcon']],
  'default-views': [existing({ enrichDefaultViews: true }), ['entities', 0, 'enrichDefaultViews']],
  'column-visualization': [existing({ columns: [{ schemaName: 'contoso_a' }, { schemaName: 'contoso_b', visualization: 'Rating' }] }), ['entities', 0, 'columns', 1, 'visualization']],
};
const RULE_USES = {
  solutionRequired: [[{ solution: { publisherPrefix: 'contoso' } }, ['solution', 'uniqueName']]],
  existingTableUnchanged: Object.values(TABLE_USES),
  inlineContent: [[{ webResources: [{ name: 'contoso_/a.css', type: 'css', contentPath: 'a.css' }] }, ['webResources', 0, 'contentPath']]],
  sampleDataKeyed: [[{ sampleData: { contoso_task: [{ contoso_name: 'One' }, {}] } }, ['sampleData', 'contoso_task']]],
  sampleDataBounded: [[{ sampleData: { contoso_task: Array.from({ length: 201 }, (_, i) => ({ contoso_name: `Task ${i}` })) } }, ['sampleData', 'contoso_task']]],
  noAssignment: [
    [{ personas: [{ persona: 'Clerk', jobs: [] }, { persona: 'Dispatcher', jobs: [], assignTo: { teams: [ID] } }] }, ['personas', 1, 'assignTo']],
    [entry('fieldSecurityProfiles', { assignTo: { users: [ID] } }), ['fieldSecurityProfiles', 0, 'assignTo']],
  ],
  chartMeasurePrimaryCount: [[entry('charts', { measure: 'sum' }), ['charts', 0, 'measure']]],
};
const allUses = () => [
  ...Object.entries(FEATURE_USES).map(([key, [over]]) => [`feature ${key}`, spec(over)]),
  ...Object.entries(RULE_USES).flatMap(([rule, uses]) => uses.map(([over], i) => [`rule ${rule} ${i}`, spec(over)])),
];

const list = (s, { profile = HOSTING, ...extra } = {}) => unsupportedIn(profile, { operation: 'spec.validate', spec: s, ...extra });
const hosted = () => createEngine({}, { profile: 'hosting', services: SERVICES });
const AUTHORS = [['spec.validate', {}], ['spec.lint', {}], ['spec.render', { view: 'app' }], ['spec.render', { view: 'form' }], ['spec.render', { view: 'doc' }]];
const rolloutOn = Object.fromEntries(SPEC_FEATURES.filter((f) => f.rollout).map((f) => [f.rollout, true]));
// The verdict of an answer: what is found and by which gate, without the place and the words only a hosted engine gives them (finding-text.test.js).
const verdict = ({ errors, warnings, ...rest }) => ({ ...rest, ...Object.fromEntries(Object.entries({ errors, warnings }).filter(([, list]) => list).map(([name, list]) => [name, { ...list, findings: list.findings.map((f) => f.code) }])) });
const has = (items, id, path) => items.find((u) => u.id === id && JSON.stringify(u.path) === JSON.stringify(path));
// A profile that has everything on and every rule off but the one cell under test: what a new feature or rule is until a host decides it.
const only = (section, id, cell) => {
  const profile = clone(PROFILES.local);
  profile.name = 'made-up';
  profile[section][id] = cell;
  profile.reasons[id] = '[later] a made-up reason';
  return profile;
};

test('every feature, rule, existing-table aspect the policy has is used by a spec here, and each option row names one it has', () => {
  assert.deepEqual(Object.keys(FEATURE_USES).sort(), SPEC_FEATURES.map((f) => f.key).sort());
  assert.deepEqual(Object.keys(RULE_USES).sort(), [...RULES].sort());
  assert.deepEqual([...new Set(Object.keys(TABLE_USES).map((aspect) => aspect.split(' ')[0]))].sort(), Object.keys(REFUSAL_MESSAGES.HOSTED_EXISTING_TABLE_MUTATION).sort());
  assert.deepEqual(Object.keys(RULE_ITEMS).sort(), [...RULES].sort(), 'every rule says where it is and what to do');
  for (const [key, { needs = [], change }] of Object.entries(FEATURE_OPTIONS)) {
    assert.ok(FEATURE_USES[key], `${key} is a feature`);
    assert.equal(needs.length > 0, change !== undefined, `${key}: another way says what it needs`);
    for (const need of needs) assert.ok(KINDS.includes(need), `${key} needs ${need}, which a server can enable`);
  }
});

test('each feature the hosting profile refuses is in the answer of every authoring operation, where the spec has it, with why and what to do', async () => {
  const refused = SPEC_FEATURES.filter((f) => PROFILES.hosting.features[f.key] !== 'on');
  assert.ok(refused.length > 15, 'the profile refuses features');
  let rendered = 0;
  for (const { key } of refused) {
    const [over, path] = FEATURE_USES[key];
    for (const [op, input] of AUTHORS) {
      const answer = await hosted().run({ op, input: { spec: spec(over), ...input } });
      // The wireframes are drawn only of a spec that is structurally valid, which some of these fragments are not: that refusal is
      // about the spec, and names what is wrong with it.
      if (op === 'spec.render' && !answer.ok) {
        assert.equal(answer.error.code, 'SPEC_INVALID', `${key}: ${JSON.stringify(answer.error)}`);
        continue;
      }
      if (op === 'spec.render') rendered += 1;
      assert.equal(answer.ok, true, `${op} ${key}: ${JSON.stringify(answer.error)}`);
      const item = has(answer.result.unsupported, key, path);
      assert.ok(item, `${op} lists ${key} at ${JSON.stringify(path)}: ${JSON.stringify(answer.result.unsupported)}`);
      assert.equal(item.kind, 'feature');
      assert.equal(item.code, 'NOT_ENABLED_IN_PROFILE');
      assert.ok(item.message.includes(PROFILES.hosting.reasons[key]), `${key} says why`);
      const actions = item.options.map((o) => o.action);
      assert.ok(actions.includes('remove') && actions.includes('local'), `${key}: ${actions}`);
      assert.deepEqual(undeclared(UNSUPPORTED_RESULT, answer.result.unsupported), []);
    }
  }
  assert.ok(rendered >= 2 * refused.length, `the preview and the document are drawn of every one (${rendered})`);
});

test('each rule the hosting profile has on is in the answer, where the spec breaks it, with something to do', async () => {
  for (const rule of RULES) {
    assert.equal(PROFILES.hosting.rules[rule], 'on', `${rule} is one a hosted build keeps`);
    for (const [over, path] of RULE_USES[rule]) {
      for (const op of ['spec.validate', 'spec.lint']) {
        const answer = await hosted().run({ op, input: { spec: spec(over) } });
        const item = answer.ok && has(answer.result.unsupported, rule, path);
        assert.ok(item, `${op} lists ${rule} at ${JSON.stringify(path)}: ${JSON.stringify(answer.ok ? answer.result.unsupported : answer.error)}`);
        assert.equal(item.kind, 'rule');
        assert.ok(item.options.length > 0 && item.options.every((o) => o.text), rule);
      }
    }
  }
});

test('any one feature or rule a profile refuses is the one thing listed: nothing depends on which the hosting profile refuses today', () => {
  for (const [key, [over, path]] of Object.entries(FEATURE_USES)) {
    const profile = only('features', key, 'later');
    assert.ok(refusesPart(profile), key);
    const items = list(spec(over), { profile, rollout: rolloutOn });
    assert.deepEqual(items.map((u) => [u.kind, u.id, u.path]), [['feature', key, path]]);
  }
  for (const [rule, uses] of Object.entries(RULE_USES)) {
    for (const [over, path] of uses) {
      const items = list(spec(over), { profile: only('rules', rule, 'on'), rollout: rolloutOn });
      assert.deepEqual(items.map((u) => [u.kind, u.id, u.path]), [['rule', rule, path]]);
    }
  }
});

test('a feature whose rollout flag is off is listed too, without the local skill, where the flag is off as well', () => {
  const flagged = SPEC_FEATURES.filter((f) => f.rollout);
  assert.ok(flagged.length > 0);
  const profile = only('rules', 'solutionRequired', 'on');
  for (const { key } of flagged) {
    const [over, path] = FEATURE_USES[key];
    const items = list(spec(over), { profile });
    assert.deepEqual(items.map((u) => [u.code, u.id, u.path, u.options.map((o) => o.action)]), [['FEATURE_DISABLED', key, path, ['remove']]]);
    assert.deepEqual(list(spec(over), { profile, rollout: rolloutOn }), []);
  }
});

test('the check and the decision a build is refused by agree on every use, every committed App Spec and the contract corpus', () => {
  const parsed = [];
  for (const text of Object.values(mutations())) { try { parsed.push(JSON.parse(text)); } catch { /* a file that is not JSON never reaches the engine */ } }
  const specs = [
    ...allUses(),
    ...committedSpecs().map(({ id, file }) => [id, JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))]),
    ...parsed.map((s, i) => [`mutation ${i}`, s]),
    ...readCorpus().specs.filter((_, i) => i % 7 === 0).map((text, i) => [`corpus ${i}`, JSON.parse(text)]),
    ['not an object', 'text'], ['null', null],
  ];
  const seen = { allowed: 0, refused: 0 };
  for (const [name, s] of specs) {
    for (const enabledKinds of [undefined, ['entities', 'forms']]) {
      const decision = decideRequest(HOSTING, { operation: 'app.build', spec: s, enabledKinds });
      const items = list(s, { enabledKinds });
      assert.equal(items.length === 0, decision.allowed, `${name}: ${JSON.stringify(items)} against ${JSON.stringify(decision.code)}`);
      seen[decision.allowed ? 'allowed' : 'refused'] += 1;
      const ids = new Set((decision.refusals || []).map((r) => r.rule || r.details.feature || r.code));
      const listed = new Set(items.map((u) => (u.kind === 'shape' ? u.code : u.id)));
      for (const id of ids) assert.ok(listed.has(id), `${name}: the build is refused for ${id}, which the check does not list`);
      // Of a spec the rules cannot read the build says only that; the check says that and the features it does see.
      if (!items.some((u) => u.kind === 'shape')) assert.deepEqual([...listed].sort(), [...ids].sort(), name);
      for (const refusal of decision.refusals || []) assert.ok(items.some((u) => u.code === refusal.code && u.message === refusal.message), `${name}: in the build's words`);
      for (const item of items) for (const key of item.path) assert.ok(typeof key === 'string' || Number.isInteger(key), name);
    }
  }
  assert.ok(seen.allowed > 5 && seen.refused > 50, JSON.stringify(seen));
});

test('through the engine: a plan is refused exactly when the check of the same request lists something, and for the first thing it lists', async () => {
  const engine = deploymentEngine()({}, { profile: 'hosting', services: SERVICES });
  for (const [name, s] of allUses()) {
    const check = await engine.run({ op: 'spec.validate', input: { spec: s } });
    const planned = await engine.run({ op: 'app.plan', input: { spec: s, env: ENV, workspaceDir: 'w', options: {} } });
    const codes = planned.error.details.refusals ? planned.error.details.refusals.map((r) => r.code) : [planned.error.code];
    // Nothing is bound here, so a plan the policy admits goes on to be refused for the ports it lacks.
    if (check.result.unsupported.length === 0) assert.deepEqual(codes, ['CAPABILITY_UNAVAILABLE'], name);
    else assert.equal(codes[0], check.result.unsupported[0].code, `${name}: ${codes}`);
  }
});

test('a kind the server has not enabled is listed where the spec has it, and another way is offered only when it is enabled too', async () => {
  for (const kind of KINDS) {
    const [over, path] = FEATURE_USES[kind];
    const answer = await hosted().run({ op: 'spec.validate', input: { spec: spec(over) } }, { enabledKinds: KINDS.filter((k) => k !== kind) });
    assert.ok(has(answer.result.unsupported, 'enabledKinds', path), `${kind}: ${JSON.stringify(answer.result.unsupported)}`);
  }
  const dashboards = (enabledKinds) => has(list(spec(entry('dashboards')), { enabledKinds }), 'dashboards', ['dashboards', 0]).options.map((o) => o.action);
  assert.deepEqual(dashboards(undefined), ['remove', 'change', 'local']);
  assert.deepEqual(dashboards(['entities', 'views', 'charts']), ['remove', 'change', 'local']);
  assert.deepEqual(dashboards(['entities', 'views']), ['remove', 'local']);
  const malformed = await hosted().run({ op: 'spec.validate', input: { spec: spec() } }, { enabledKinds: 'entities' });
  assert.equal(malformed.error.code, 'INVALID_INPUT', 'a fact the check cannot read is refused, as a build refuses it');
});

test('a spec with several unsupported things lists them all at once, each named, and the verdict on the spec stays its own', async () => {
  const s = spec({
    entities: [table(), table({ schemaName: 'account', displayName: 'Account', existing: true, vectorIcon: 'contoso_/a.svg' })],
    dashboards: [{ name: 'Sales overview' }, { name: 'Service overview', reconcile: 'declared' }],
    personas: [{ persona: 'Dispatcher', jobs: [], assignTo: { teams: [ID] } }],
    charts: [{ entity: 'contoso_task', name: 'By owner', measure: 'sum' }],
    customApis: [{ uniqueName: 'contoso_Do' }],
  });
  const before = JSON.stringify(s);
  const answer = await hosted().run({ op: 'spec.validate', input: { spec: s } });
  assert.deepEqual(answer.result.unsupported.map((u) => [u.id, u.path, u.item]), [
    ['existingTableUnchanged', ['entities', 1, 'vectorIcon'], 'Account'],
    ['noAssignment', ['personas', 0, 'assignTo'], 'Dispatcher'],
    ['chartMeasurePrimaryCount', ['charts', 0, 'measure'], 'By owner'],
    ['dashboards', ['dashboards', 0], 'Sales overview'],
    ['dashboards', ['dashboards', 1], 'Service overview'],
    ['customApis', ['customApis', 0], 'contoso_Do'],
    ['dashboards.declared', ['dashboards', 1, 'reconcile'], 'Service overview'],
  ]);
  assert.equal(JSON.stringify(s), before, 'nothing is taken out of the spec');
  const local = await createEngine({}, { profile: 'local', services: SERVICES }).run({ op: 'spec.validate', input: { spec: s } });
  const { unsupported, ...rest } = answer.result;
  assert.deepEqual(verdict(rest), verdict(local.result), 'the verdict, the errors and the warnings are what they are without the list');
});

test('a spec the profile builds whole has an empty list and no new finding', async () => {
  const supported = spec({ views: [{ entity: 'contoso_task', name: 'Open tasks', columns: ['contoso_name'] }], sampleData: { contoso_task: [{ contoso_name: 'One' }] } });
  for (const [op, input] of AUTHORS) {
    const answer = await hosted().run({ op, input: { spec: supported, ...input } }, { enabledKinds: [...KINDS] });
    assert.equal(answer.ok, true, JSON.stringify(answer.error));
    const { unsupported, ...rest } = answer.result;
    assert.deepEqual(unsupported, []);
    assert.deepEqual(verdict(rest), verdict((await createEngine({}, { profile: 'local', services: SERVICES }).run({ op, input: { spec: supported, ...input } })).result), op);
  }
});

test('the local profile refuses no part of a spec: its answers have no list, in either diagnostics, and the check never runs', async () => {
  assert.equal(refusesPart(PROFILES.local), false);
  const hooks = Object.defineProperty({}, 'enabledKinds', { get() { throw new Error('enabledKinds read'); } });
  for (const [name, s] of allUses()) {
    for (const diagnostics of ['full', 'safe']) {
      for (const [op, input] of AUTHORS) {
        const answer = await createEngine({}, { profile: 'local', diagnostics, services: SERVICES }).run({ op, input: { spec: s, ...input } }, hooks);
        assert.ok(!answer.ok || !('unsupported' in answer.result), `${op} ${diagnostics} ${name}`);
      }
    }
  }
});

test('a spec of the wrong shape says so in the list, beside the features it can still see; past a bound, one item stands for many', () => {
  const shape = list({ ...spec(), views: {}, dashboards: [{ name: 'Sales overview' }] });
  assert.deepEqual(shape.map((u) => [u.kind, u.code, u.id, u.path]), [
    ['shape', 'SPEC_MALFORMED', 'section-malformed', ['views']], ['feature', 'NOT_ENABLED_IN_PROFILE', 'dashboards', ['dashboards', 0]]]);
  assert.deepEqual(list('text').map((u) => [u.kind, u.code, u.path]), [['shape', 'SPEC_NOT_OBJECT', []]]);
  const many = (n) => list(spec({ dashboards: Array.from({ length: n }, (_, i) => ({ name: `Dashboard ${i}` })) }));
  assert.equal(many(MAX_PLACES).length, MAX_PLACES);
  assert.deepEqual(many(MAX_PLACES + 1).map((u) => [u.id, u.path, u.count, u.item]), [['dashboards', ['dashboards'], MAX_PLACES + 1, undefined]]);
});

test('the check needs nothing of Node: in a bare V8 context it answers the same', () => {
  const { exports } = loadBare({ items: 'contract/unsupported-items.js' });
  for (const [name, s] of allUses()) {
    const request = { operation: 'spec.validate', spec: s, enabledKinds: ['entities'] };
    assert.deepEqual(clone(exports.items.unsupportedIn(HOSTING, request)), clone(unsupportedIn(HOSTING, request)), name);
  }
});

// ---------------------------------------------------------------------------------------------------------------------------
// What an author can do. Each option is held to what it says, over specs the command line builds whole.

const wholeTable = (over = {}) => table({
  pluralName: 'Tasks',
  columns: [{ schemaName: 'contoso_code', displayName: 'Code', type: 'Text', maxLength: 50 }, { schemaName: 'contoso_state', displayName: 'State', type: 'Choice', options: ['Open', 'Closed'] }],
  ...over,
});
const shell = (...subAreas) => ({ areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas }] }] });
const TASKS = { entity: 'contoso_task', title: 'Tasks' };
const whole = (over = {}) => ({ schemaVersion: 2, ...spec({ entities: [wholeTable()], appShell: shell(TASKS), ...over }) });
const VIEW = { entity: 'contoso_task', name: 'Open tasks', columns: ['contoso_name'] };
const CHART = { entity: 'contoso_task', name: 'By state', chartType: 'Column', groupBy: 'contoso_state' };
const FORM = { entity: 'contoso_task', name: 'Task form', fields: ['contoso_name'] };
const RULE = {
  entity: 'contoso_task', name: 'Lock',
  conditions: [{ key: 'c', field: 'contoso_code', operator: 'Equals', value: 'x' }],
  actions: [{ key: 'a', type: 'LockUnlock', field: 'contoso_name', lock: true }],
};
const NEW_ACTION = { key: 'b', type: 'SetDefaultValue', field: 'contoso_code', value: 'y' };
const FLOW = { entity: 'contoso_task', name: 'Handling', stages: [{ name: 'Start', steps: [{ name: 'Code', field: 'contoso_code' }] }] };
const TILES = [{ key: 'a', type: 'chart', chart: 'By state', view: 'Open tasks' }];
const SCRIPT = { name: 'contoso_/a.js', type: 'js', content: '1' };
const STYLE = { name: 'contoso_/a.css', type: 'css', content: 'a{}' };
const SVG = { name: 'contoso_/a.svg', type: 'svg', content: '<svg xmlns="http://www.w3.org/2000/svg"/>' };
const PNG = { name: 'contoso_/a.png', type: 'png', contentBase64: 'iVBORw0KGgo=' };
const COMMAND = { entity: 'contoso_task', label: 'Open', library: 'contoso_/a.js', function: 'open' };
const EVENTS = [{ event: 'onload', library: 'contoso_/a.js', function: 'f' }];
const NUMBER = { schemaName: 'contoso_number', displayName: 'Number', type: 'Integer' };
const account = (over, rest = {}) => whole({
  entities: [wholeTable({ schemaName: 'account', displayName: 'Account', existing: true, primaryAttribute: { schemaName: 'name', displayName: 'Name' }, ...over })],
  appShell: shell({ entity: 'account', title: 'Accounts' }), ...rest,
});
const rowsOf = (rows, over = {}) => whole({ entities: [wholeTable(over)], sampleData: { contoso_task: rows } });
const keyOn = (...columns) => ({ alternateKeys: [{ schemaName: 'contoso_key', displayName: 'Key', columns }] });
const NUMBER_KEY = { ...keyOn('contoso_number'), columns: [NUMBER] };
const LONG = (i) => `${i} ${'x'.repeat(240)}`;
const rowsOfNames = (n, name) => rowsOf(Array.from({ length: n }, (_, i) => ({ contoso_name: name(i) })));

// Every feature and rule the hosting profile refuses, in specs the command line can build whole. `local: false` is a spec for which it is
// not offered.
const CASES = {
  fieldSecurityProfiles: [{ spec: whole({
    entities: [wholeTable({ columns: [{ schemaName: 'contoso_code', displayName: 'Code', type: 'Text', maxLength: 50, isSecured: true }] })],
    fieldSecurityProfiles: [{ key: 'p', name: 'Readers', permissions: [{ table: 'contoso_task', column: 'contoso_code', read: true }] }],
  }) }],
  dashboards: [{ spec: whole({ views: [VIEW], charts: [CHART], dashboards: [{ name: 'Overview', tiles: TILES }] }) }],
  businessRules: [{ spec: whole({ businessRules: [RULE] }) }],
  businessProcessFlows: [{ spec: whole({ businessProcessFlows: [FLOW] }) }],
  duplicateDetectionRules: [{ spec: whole({ duplicateDetectionRules: [{ key: 'd', name: 'Same code', entity: 'contoso_task', conditions: [{ key: 'c', column: 'contoso_code', match: 'exact' }] }] }) }],
  commands: [{ spec: whole({ webResources: [SCRIPT], commands: [COMMAND] }) }],
  commandStates: [{ spec: whole({ minimumPluginVersion: '2.24.0', app: { name: 'Task Tracker', uniqueName: 'contoso_tasks' }, commandStates: [{ entity: 'contoso_task', location: 'MainTab', scope: 'table', rowId: ID, hidden: true }] }) }],
  pages: [{ spec: whole({ pages: [{ key: 'home', name: 'Home', codeFile: 'home.tsx' }], appShell: shell(TASKS, { page: 'home', title: 'Home' }) }) }],
  environmentVariables: [{ spec: whole({ environmentVariables: [{ schemaName: 'contoso_Url', type: 'string' }] }) }],
  connectionReferences: [{ spec: whole({ connectionReferences: [{ logicalName: 'contoso_ref', connectorId: '/providers/Microsoft.PowerApps/apis/shared_office365' }] }) }],
  customApis: [{ spec: whole({ customApis: [{ uniqueName: 'contoso_Do', displayName: 'Do' }] }) }],
  configurationIdentity: [{ spec: whole({ configurationIdentity: 'stable-v1' }) }],
  createIdentity: [{ spec: whole({ createIdentity: 'stable-v1' }) }],
  'forms.declared': [
    { spec: whole({ forms: [{ ...FORM, reconcile: 'declared', fieldOptions: { contoso_name: { readOnly: false } } }] }) },
    { name: 'with events', spec: whole({ webResources: [SCRIPT], forms: [{ ...FORM, reconcile: 'declared', events: EVENTS }] }) },
  ],
  'dashboards.declared': [{ spec: whole({ views: [VIEW], charts: [CHART], dashboards: [{ name: 'Overview', description: '', reconcile: 'declared', tiles: TILES }] }) },
    { name: 'with a description of spaces', spec: whole({ views: [VIEW], charts: [CHART], dashboards: [{ name: 'Overview', description: '  ', reconcile: 'declared', tiles: TILES }] }) }],
  'businessRules.declared': [
    { spec: whole({ businessRules: [{ ...RULE, reconcile: 'declared', conditionLogic: 'OR', scope: 'AllForms', actions: [...RULE.actions, NEW_ACTION] }] }) },
    { name: 'with no action of another kind', spec: whole({ businessRules: [{ ...RULE, reconcile: 'declared', actions: [NEW_ACTION] }] }) },
  ],
  'businessProcessFlows.declared': [
    { spec: whole({ businessProcessFlows: [{ ...FLOW, reconcile: 'declared', stages: [{ key: 's', name: 'Start', steps: [{ key: 't', name: 'Code', field: 'contoso_code' }] }] }] }) },
    { name: 'with no stages', spec: whole({ businessProcessFlows: [{ entity: 'contoso_task', name: 'Handling', reconcile: 'declared' }] }) },
  ],
  'views.declared': [{ spec: whole({ views: [{ ...VIEW, reconcile: 'declared', viewId: ID, columns: [{ name: 'contoso_name', width: 200 }] }] }) },
    { name: 'with a join', spec: whole({ views: [{
      ...VIEW, reconcile: 'declared', linkEntities: [{ name: 'contact', from: 'contactid', to: 'contoso_contactid', alias: 'c' }],
      columns: ['contoso_name', { name: 'c.fullname', relatedEntity: 'c' }], filters: [{ attr: 'contoso_code', value: 'x' }, { attr: 'fullname', value: 'y', relatedEntity: 'c' }],
      sort: [{ attr: 'fullname', relatedEntity: 'c' }, { attr: 'contoso_name' }],
    }] }) }],
  'charts.declared': [{ spec: whole({ charts: [{ ...CHART, reconcile: 'declared', title: 'States' }] }) }],
  'webResources.declared': [{ spec: whole({ webResources: [{ ...STYLE, reconcile: 'declared' }] }) }, { name: 'a script', spec: whole({ webResources: [{ ...SCRIPT, reconcile: 'declared' }] }) }],
  'commands.managed': [
    { spec: whole({ webResources: [SCRIPT], commands: [{ ...COMMAND, key: 'open', rowId: ID }] }) },
    { name: 'a menu', spec: whole({ webResources: [SCRIPT], commands: [{ entity: 'contoso_task', label: 'More', type: 'FlyoutAnchor', key: 'more', rowId: ID, children: [{ label: 'Open', library: 'contoso_/a.js', function: 'open', key: 'open' }] }] }) },
  ],
  'webResources.script': [{ spec: whole({ webResources: [SCRIPT] }) }, { name: 'with no type', spec: whole({ webResources: [{ name: 'contoso_/b.js', content: '1' }] }) }],
  'forms.events': [{ spec: whole({ webResources: [SCRIPT], forms: [{ ...FORM, events: EVENTS }] }) }],
  solutionRequired: [{ spec: { ...whole(), solution: { publisherPrefix: 'contoso' } }, local: false }],
  existingTableUnchanged: [
    { name: 'ai-summary', spec: account({}, { ai: { summaries: { tables: { account: { enabled: true } } } } }) },
    { name: 'vectorIcon', spec: account({ vectorIcon: SVG.name }, { webResources: [SVG] }) },
    { name: 'icon', spec: account({ icon: PNG.name }, { webResources: [PNG] }) },
    { name: 'both icons', spec: account({ icon: PNG.name, vectorIcon: SVG.name }, { webResources: [SVG, PNG] }) },
    { name: 'default-views', spec: account({ enrichDefaultViews: true }) },
    { name: 'column-visualization', spec: account({ columns: [{ ...NUMBER, visualization: 'StarRating' }] }) },
  ],
  inlineContent: [{ spec: whole({ webResources: [{ name: 'contoso_/a.css', type: 'css', contentPath: 'a.css' }] }) }],
  noAssignment: [{ spec: whole({ personas: [{ persona: 'Clerk', jobs: [{ name: 'Work', surfaces: ['Tasks'], privileges: [{ entity: 'contoso_task', access: ['read'], scope: 'user' }] }], assignTo: { teams: [ID] } }] }) }],
  chartMeasurePrimaryCount: [
    { name: 'countcolumn', spec: whole({ charts: [{ ...CHART, measure: 'countcolumn' }] }) },
    { name: 'managed, CountColumn', spec: whole({ charts: [{ ...CHART, reconcile: 'declared', measure: 'CountColumn' }] }) },
    { name: 'managed, sum', spec: whole({ charts: [{ ...CHART, reconcile: 'declared', measure: 'sum' }] }), local: false },
    // The command line's own check takes this one and its build sends it as it is, but a sum of ids is no figure: not offered.
    { name: 'sum', spec: whole({ charts: [{ ...CHART, measure: 'sum' }] }), local: false },
  ],
  sampleDataKeyed: [
    { name: 'a name missing', spec: rowsOf([{ contoso_name: 'One' }, {}]) },
    { name: 'a name repeated', spec: rowsOf([{ contoso_name: 'One' }, { contoso_name: 'One' }]), local: false },
    { name: 'names one under the fold', spec: rowsOf([{ contoso_name: 'One' }, { contoso_name: 'ONE' }]), local: false },
    { name: 'names repeated beside a number key', spec: rowsOf([{ contoso_name: 'One', contoso_number: 1 }, { contoso_name: 'One', contoso_number: 2 }], NUMBER_KEY) },
    { name: 'names repeated beside an undeclared key', spec: rowsOf([{ contoso_name: 'One', contoso_k: 'a' }, { contoso_name: 'One', contoso_k: 'b' }], keyOn('contoso_k')) },
    { name: 'a key repeated', spec: rowsOf([{ contoso_name: 'One', contoso_code: 'a' }, { contoso_name: 'Two', contoso_code: 'a' }], keyOn('contoso_code')), local: false },
    { name: 'a key repeated under the fold', spec: rowsOf([{ contoso_name: 'One', contoso_code: 'a' }, { contoso_name: 'Two', contoso_code: 'A' }], keyOn('contoso_code')), local: false },
    { name: 'a key and a name repeated', spec: rowsOf([{ contoso_name: 'One', contoso_code: 'a' }, { contoso_name: 'One', contoso_code: 'a' }], keyOn('contoso_code')), local: false },
    { name: 'a key of two columns repeated', local: false, spec: rowsOf([{ contoso_name: 'One', contoso_code: 'a', contoso_number: 1 }, { contoso_name: 'Two', contoso_code: 'a', contoso_number: 1 }],
      { ...keyOn('contoso_code', 'contoso_number'), columns: [...wholeTable().columns, NUMBER] }) },
    { name: 'the name written in another case', spec: rowsOf([{ Contoso_Name: 'One' }, { Contoso_Name: 'Two' }]) },
    { name: 'more rows than one call takes', spec: rowsOf(Array.from({ length: 201 }, () => ({ contoso_code: 'a' }))) },
    { name: 'long names and a number key repeated', spec: rowsOf(Array.from({ length: 120 }, (_, i) => ({ contoso_name: LONG(i), contoso_number: 1 })), NUMBER_KEY), local: false },
    { name: 'more rows than one call takes, 200 of them with long names', spec: rowsOf(Array.from({ length: 201 }, (_, i) => (i < 200 ? { contoso_name: LONG(i) } : {}))) },
    { name: 'no primary name column', spec: rowsOf([{ contoso_code: 'a' }, { contoso_code: 'b' }], { primaryAttribute: undefined }), local: false },
    { name: 'no primary name column, and a key repeated', spec: rowsOf([{ contoso_code: 'a' }, { contoso_code: 'a' }], { ...keyOn('contoso_code'), primaryAttribute: undefined }), local: false },
  ],
  sampleDataBounded: [
    { name: 'many rows', spec: rowsOfNames(201, (i) => `Task ${i}`), local: false },
    { name: 'long names', spec: rowsOfNames(120, LONG), local: false },
    { name: 'many rows, 200 of them with long names', spec: rowsOfNames(201, (i) => (i < 200 ? LONG(i) : 'Last')), local: false },
    { name: 'one name too long for any lookup', spec: rowsOfNames(1, () => '\u754c'.repeat(3000)), local: false },
  ],
};
const allCases = () => Object.entries(CASES).flatMap(([id, cases]) => cases.map((c, i) => ({ id, label: `${id}, ${c.name || i}`, ...c })));

// What each sentence of an option tells an author to do, done to a copy of the spec; `at` is the item's path. A sentence that offers an
// "or" has one entry for each way, and each is carried out. An option is read sentence by sentence, so one with words that nothing here
// carries out fails. Nothing is done that the words do not say - but that taking an entry out takes what refers to it out as well.
const drop = (o, ...keys) => keys.forEach((k) => { delete o[k]; });
const entryOf = (s, at) => s[at[0]][at[1]];
const add = (s, section, made) => { if (!(s[section] || []).some((x) => x.name === made.name)) s[section] = [...(s[section] || []), clone(made)]; };
const takeOut = (s, [section, at]) => {
  if (at === undefined) { drop(s, section); return; }
  if (section === 'sampleData') { drop(s.sampleData, at); return; }
  const [gone] = s[section].splice(at, 1);
  if (section === 'pages' && s.appShell) for (const area of s.appShell.areas) for (const group of area.groups) group.subAreas = group.subAreas.filter((sub) => sub.page !== gone.key);
};
const instead = (...made) => (s, at) => { takeOut(s, at); for (const [section, entry] of made) add(s, section, entry); };
const tableOf = (s, at) => s.entities.find((e) => e.schemaName === at[1]);
const rows = (change) => (s, at) => { s.sampleData[at[1]].forEach((row, i) => change(row, i, tableOf(s, at))); };
const firstRows = (s, at, n) => { s.sampleData[at[1]] = s.sampleData[at[1]].slice(0, n); };
const isLong = (v, limit) => typeof v === 'string' && v.length > limit;
const undeclare = (more = () => {}) => (s, at) => { drop(entryOf(s, at), 'reconcile'); more(entryOf(s, at)); };
const joined = (x) => typeof x === 'object' && x.relatedEntity !== undefined;
const NEW_ACTIONS = ['SetDefaultValue', 'ShowErrorMessage', 'Recommendation'];
const BY_ADMIN = (what) => `Take it out of the App Spec, and have an administrator of the environment set the ${what} up.`;
const DO = new Map(Object.entries({
  ...Object.fromEntries(['Take it out of the App Spec.', 'Take the web resource out of the App Spec.', 'Take it out of the App Spec, and have a developer register the Custom API.',
    ...['profile', 'rule', 'variable', 'connection reference'].map(BY_ADMIN), 'Leave this table\'s sample rows out.'].map((text) => [text, takeOut])),
  'In its place, show the same figures with views and charts on the tables.': instead(['views', VIEW], ['charts', CHART]),
  'In its place, use forms, views and charts for the same information.': instead(['forms', FORM], ['views', VIEW], ['charts', CHART]),
  'In its place, track the stage in a Choice column, with views and charts over it.': (s, at) => {
    instead(['views', VIEW], ['charts', CHART])(s, at);
    s.entities[0].columns.push({ schemaName: 'contoso_stage', displayName: 'Stage', type: 'Choice', options: ['Start', 'End'] });
  },
  'In its place, where that is enough, mark the column required, or the form field read-only or hidden.': [
    (s, at) => { takeOut(s, at); for (const c of s.entities[0].columns) c.required = true; },
    ...['readOnly', 'hidden'].map((flag) => instead(['forms', { ...FORM, fields: ['contoso_name', 'contoso_code'], fieldOptions: { contoso_code: { [flag]: true } } }])),
  ],
  'Take out "reconcile", and every field option that is set to false.': undeclare((f) => {
    for (const option of Object.values(f.fieldOptions || {})) for (const k of Object.keys(option)) if (option[k] === false) drop(option, k);
  }),
  'Take out "reconcile", and a "description" that is blank.': undeclare((d) => { if (typeof d.description === 'string' && !d.description.trim()) drop(d, 'description'); }),
  'Take out "reconcile", and what only a managed rule can have: "conditionLogic", the AllForms scope, and any SetDefaultValue, ShowErrorMessage or Recommendation action; give the rule another action if none is left.': undeclare((r) => {
    drop(r, 'conditionLogic');
    if (r.scope === 'AllForms') drop(r, 'scope');
    r.actions = (r.actions || []).filter((a) => !NEW_ACTIONS.includes(a.type));
    if (!r.actions.length) r.actions.push(clone(RULE.actions[0]));
  }),
  'Take out "reconcile", and the "key" of every stage and step; give the flow its stages if it lists none.': undeclare((f) => {
    if (!f.stages) f.stages = clone(FLOW.stages);
    for (const stage of f.stages) { drop(stage, 'key'); for (const step of stage.steps) drop(step, 'key'); }
  }),
  'Take out "reconcile", "viewId", "linkEntities" and every column, filter and sort with a "relatedEntity"; write each other column as its name alone.': undeclare((v) => {
    drop(v, 'viewId', 'linkEntities');
    for (const k of ['columns', 'filters', 'sort']) if (v[k]) v[k] = v[k].filter((x) => !joined(x));
    if (v.columns) v.columns = v.columns.map((c) => (typeof c === 'string' ? c : c.name));
  }),
  'Take out "reconcile" and "title".': undeclare((c) => drop(c, 'title')),
  'Take out "reconcile".': undeclare(),
  'Take out the "key" and the "rowId" of every command and menu button of the table.': (s, at) => {
    const { entity } = entryOf(s, at);
    const unkey = (c) => { drop(c, 'key', 'rowId'); (c.children || []).forEach(unkey); };
    s.commands.filter((c) => c.entity === entity).forEach(unkey);
  },
  'Take the event handlers out of the form.': (s, at) => drop(entryOf(s, at), 'events'),
  'Name the solution the app is built into (solution.uniqueName).': (s) => { s.solution = { ...s.solution, uniqueName: 'ContosoTasks' }; },
  'Turn the table\'s summary off in the App Spec (ai.summaries).': (s, at) => { s.ai.summaries.tables[entryOf(s, at).schemaName].enabled = false; },
  'Take "icon" and "vectorIcon" out of the table.': (s, at) => drop(entryOf(s, at), 'icon', 'vectorIcon'),
  'Take out "enrichDefaultViews".': (s, at) => drop(entryOf(s, at), 'enrichDefaultViews'),
  'Take the visualization out of the column.': (s, at) => drop(entryOf(s, at).columns[at[3]], 'visualization'),
  'Give the file\'s content in the App Spec in place of "contentPath": as content (text) or contentBase64 (binary).': [['content', 'a{}'], ['contentBase64', 'YXt9']]
    .map(([key, value]) => (s, at) => { drop(entryOf(s, at), 'contentPath'); entryOf(s, at)[key] = value; }),
  'Take out "assignTo", and have an administrator of the environment assign it.': (s, at) => drop(entryOf(s, at), 'assignTo'),
  'Take out "measure", or set it to "count".': [(s, at) => drop(entryOf(s, at), 'measure'), (s, at) => { entryOf(s, at).measure = 'count'; }],
  'Give every row its own primary name, under the column the table\'s "primaryAttribute" names (add that if the table has none), with the column\'s name in lower case.': (s, at) => {
    const t = tableOf(s, at);
    if (!t.primaryAttribute) t.primaryAttribute = { schemaName: 'contoso_name', displayName: 'Name' };
    const name = t.primaryAttribute.schemaName.toLowerCase();
    // A name that is there stays, however long it is: only one that is missing, repeated or under the column in another case changes.
    const taken = new Set();
    rows((row, i) => {
      const written = Object.keys(row).find((k) => k.toLowerCase() === name);
      const value = written === undefined ? undefined : row[written];
      if (written !== undefined) drop(row, written);
      const own = value !== undefined && !taken.has(String(value).toLowerCase());
      row[name] = own ? value : `Row ${i}`;
      taken.add(String(row[name]).toLowerCase());
    })(s, at);
  },
  'Let no two rows share an alternate key\'s value.': rows((row, i, { alternateKeys = [], columns }) => {
    for (const c of alternateKeys.flatMap((k) => k.columns)) if (row[c] !== undefined) row[c] = columns.some((x) => x.schemaName === c && x.type === 'Integer') ? i + 1 : `k${i}`;
  }),
  'Values that differ only in letter case, accents or trailing spaces count as the same.': () => {},
  'Send at most 200 rows at a time; if their names or key values are long, send fewer, and shorten a value that is too long by itself.': (s, at) => {
    firstRows(s, at, 200);
    if (s.sampleData[at[1]].some((row) => Object.values(row).some((v) => isLong(v, 100)))) firstRows(s, at, 20);
    rows((row, i) => { for (const k of Object.keys(row)) if (isLong(row[k], 2000)) row[k] = `Short ${i}`; })(s, at);
  },
}));
const done = new Set();
/** The specs an author who follows the option can end with: one for each way its words offer. */
function carryOut(option, s, at, label) {
  let left = option.text;
  let ends = [clone(s)];
  while (left) {
    const sentence = [...DO.keys()].find((text) => left === text || left.startsWith(`${text} `));
    assert.ok(sentence, `${label}: nothing here carries out "${left}"`);
    ends = ends.flatMap((end) => [DO.get(sentence)].flat().map((act) => { const next = clone(end); act(next, at); return next; }));
    done.add(sentence);
    left = left.slice(sentence.length + 1);
  }
  return ends;
}
const refusalOf = (u) => `${u.id}: ${u.message}`;
// How many places each refusal has.
const counted = (items) => items.reduce((m, u) => m.set(refusalOf(u), (m.get(refusalOf(u)) || 0) + u.count), new Map());
const localVerdict = async (s) => {
  const answer = await createEngine({}, { profile: 'local', diagnostics: 'full', services: SERVICES }).run({ op: 'spec.validate', input: { spec: s } });
  return { errors: answer.ok ? answer.result.errors : [answer.error.message], allowed: decideRequest(PROFILES.local, { operation: 'app.build', spec: s, rollout: rolloutOn }).allowed };
};

test('doing what a remove or a change says takes that refusal away and brings no other, for every feature, rule and kind a hosted build refuses', async () => {
  const refused = [...SPEC_FEATURES.map((f) => f.key).filter((key) => PROFILES.hosting.features[key] !== 'on'), ...RULES];
  assert.deepEqual(Object.keys(CASES).sort(), refused.sort(), 'each has a spec here');
  const without = (kind) => KINDS.filter((k) => k !== kind);
  const uses = [
    ...allCases().map((c) => ({ label: c.label, s: c.spec, whole: true })),
    ...allUses().map(([label, s]) => ({ label, s })),
    ...KINDS.map((kind) => ({ label: `kind ${kind}`, s: spec(FEATURE_USES[kind][0]), enabledKinds: without(kind) })),
    ...allCases().filter((c) => /\.(declared|managed)$/.test(c.id)).map((c) => ({ label: `${c.label}, its section not enabled`, s: c.spec, enabledKinds: without(c.id.split('.')[0]) })),
    // A part of the wrong shape elsewhere leaves the rules unjudged, and what is said of a managed part as it was.
    ...allCases().filter((c) => /\.(declared|managed)$/.test(c.id)).map((c) => ({ label: `${c.label}, beside a section of the wrong shape`, s: { ...c.spec, globalChoices: {} } })),
  ];
  let options = 0;
  for (const { label, s, enabledKinds, whole: isWhole } of uses) {
    const items = list(s, { enabledKinds });
    const before = counted(items);
    for (const item of items) {
      for (const option of item.options.filter((o) => o.action !== 'local' && item.kind !== 'shape')) {
        const what = `${label}: ${option.action} for ${item.id} at ${JSON.stringify(item.path)}`;
        for (const [way, changed] of carryOut(option, s, item.path, what).entries()) {
          const after = counted(list(changed, { enabledKinds }));
          assert.ok((after.get(refusalOf(item)) || 0) < before.get(refusalOf(item)), `${what}, way ${way}: it is still refused`);
          for (const [refusal, places] of after) assert.ok(places <= (before.get(refusal) || 0), `${what}, way ${way}: it brings ${refusal}`);
          // What is left is a spec the command line's own check takes: no advice leaves half a declaration behind. (Taking a whole entry
          // out can leave a reference to it elsewhere, which is not checked here.)
          if (isWhole && (option.action === 'change' || /\.(declared|managed)$/.test(item.id))) assert.deepEqual((await localVerdict(changed)).errors, [], `${what}, way ${way}`);
          // That check reads no join of a view that is not managed, so what is left is compiled too: nothing in it names a join that is gone.
          if (isWhole && item.id === 'views.declared') assert.deepEqual(changed.views.flatMap((v) => compileViewIntent(v).errors), [], what);
        }
        options += 1;
      }
    }
  }
  assert.ok(options > 150, String(options));
  assert.deepEqual([...DO.keys()].filter((text) => !done.has(text)), [], 'every sentence is one an option says');
});

test('the local skill is offered only for a spec its own check and its build decision take, and the advice for sample rows is one for every case', async () => {
  let offered = 0;
  const said = new Map();
  for (const { id, label, spec: s, local = true } of allCases()) {
    const items = list(s).filter((u) => u.id === id);
    assert.ok(items.length > 0, label);
    for (const item of items) {
      const offers = item.options.some((o) => o.action === 'local');
      assert.equal(offers, local, `${label}: ${JSON.stringify(item.options)}`);
      const change = item.options.find((o) => o.action === 'change');
      if (id.startsWith('sampleData')) said.set(id, new Set([...(said.get(id) || []), change.text]));
      if (!offers) continue;
      offered += 1;
      assert.deepEqual(await localVerdict(s), { errors: [], allowed: true }, label);
    }
  }
  assert.ok(offered > 30, String(offered));
  assert.deepEqual([...said].map(([id, texts]) => [id, texts.size]), [['sampleDataKeyed', 1], ['sampleDataBounded', 1]]);
});

// One entry can be listed for more than one reason. What the command line refuses in it, it refuses whichever reason is read.
test('no item about a part the command line refuses offers the local skill, whatever the item is about and whichever kinds the server has', async () => {
  const offers = (item) => item.options.some((o) => o.action === 'local');
  let refused = 0;
  for (const { id, label, spec: s } of allCases()) {
    if ((await localVerdict(s)).errors.length === 0) continue;
    const section = list(s).find((u) => u.id === id).path[0];
    for (const enabledKinds of [undefined, KINDS.filter((k) => k !== section), []]) {
      const items = list(s, { enabledKinds }).filter((u) => u.path[0] === section);
      assert.deepEqual(items.filter(offers).map((u) => [u.id, u.path]), [], `${label}, kinds ${enabledKinds}`);
      refused += items.length;
    }
  }
  assert.ok(refused > 20, String(refused));
  // A table the command line cannot read is no table it builds, and asking is no crash; nor does it build rows of a table the spec does not declare.
  const kinds = { enabledKinds: KINDS.filter((k) => k !== 'sampleData') };
  const rows = (over, name = 'contoso_task') => list({ ...rowsOf([{ contoso_name: 'One' }], over), sampleData: { [name]: [{ contoso_name: 'One' }] } }, kinds).filter((u) => u.id === 'enabledKinds').map(offers);
  assert.deepEqual([rows({}), rows({ columns: [{ schemaName: 'contoso_code', type: { toString: 1 } }] }), rows({}, 'contoso_other')], [[true], [false], [false]]);
  assert.deepEqual(list(whole({ charts: [{ ...CHART, reconcile: 'declared', measure: { toString: 1 } }] }), { enabledKinds: [] }).filter((u) => u.path[0] === 'charts' && offers(u)), []);
  // Chart by chart: a sum of ids is offered for neither kind of chart, a count or no measure for both.
  const chart = (name, over) => ({ ...CHART, name, ...over });
  const s = whole({ charts: [chart('a', { reconcile: 'declared', measure: 'sum' }), chart('b', { reconcile: 'declared' }), chart('c', { reconcile: 'declared', measure: 'COUNT' }), chart('d', { measure: 'sum' }), chart('e'), chart('f', { measure: '' })] });
  const at = (items, id) => items.filter((u) => u.id === id).map((u) => [u.path[1], offers(u)]);
  assert.deepEqual(at(list(s), 'charts.declared'), [[0, false], [1, true], [2, true]]);
  const off = list(s, { enabledKinds: KINDS.filter((k) => k !== 'charts') });
  assert.deepEqual(at(off, 'enabledKinds'), [[0, false], [1, true], [2, true], [3, false], [4, true], [5, true]]);
  assert.deepEqual(at(off, 'charts.declared'), [[0, false], [1, true], [2, true]]);
});

// Whatever the command line says of a table's rows, its own check or the lint an author runs before it, those rows are none it adds.
test('sample rows the command line refuses for anything in them are not offered to it, and the other tables of the spec are', async () => {
  const LEVEL = { schemaName: 'contoso_level', displayName: 'Level', type: 'Choice', options: ['Low', 'High'] };
  const note = wholeTable({ schemaName: 'contoso_note', displayName: 'Note', columns: [] });
  const link = { type: 'OneToMany', referenced: 'contoso_note', referencing: 'contoso_task', lookup: { schemaName: 'contoso_NoteId', displayName: 'Note' } };
  const NOTES = [{ contoso_name: 'First note' }];
  const specWith = (row, over = {}) => whole({
    entities: [wholeTable({ columns: [LEVEL], ...over }), note], relationships: [link], sampleData: { contoso_note: NOTES, contoso_task: [row] },
  });
  const parent = (entity, match) => ({ contoso_name: 'One', $parent: { entity, match } });
  const kinds = { enabledKinds: KINDS.filter((k) => k !== 'sampleData') };
  const offeredFor = (s, id = 'enabledKinds', extra = kinds) => list(s, extra).filter((u) => u.id === id).map((u) => [u.path[1], u.options.some((o) => o.action === 'local')]);
  for (const [name, row, takes] of [
    ['a label the column has', { contoso_name: 'One', contoso_level: 'High' }, true],
    ['a parent row that is there', parent('contoso_note', { contoso_name: 'First note' }), true],
    ['a label the column does not have', { contoso_name: 'One', contoso_level: 'Hihg' }, false],
    ['a parent table the spec does not have', parent('contoso_other', { contoso_name: 'First note' }), false],
    ['a parent row that is not there', parent('contoso_note', { contoso_name: 'Another' }), false],
    ['a parent table without a relationship', parent('contoso_task', { contoso_name: 'One' }), false],
    ['a status reason the table does not declare', { contoso_name: 'One', statusReason: 'On hold' }, false],
    ['a key no table has', { contoso_name: 'One', _seedKey: 'a' }, false],
  ]) {
    const s = specWith(row);
    assert.deepEqual(offeredFor(s), [['contoso_note', true], ['contoso_task', takes]], name);
    const { result } = await createEngine({}, { profile: 'local', diagnostics: 'full', services: SERVICES }).run({ op: 'spec.lint', input: { spec: s } });
    assert.equal(result.errors.length === 0, takes, `${name}: ${result.errors}`);
  }
  assert.deepEqual(offeredFor({ ...specWith({ contoso_name: 'One' }), sampleData: { contoso_note: NOTES, contoso_gone: NOTES } }), [['contoso_note', true], ['contoso_gone', false]]);
  // The rule about the rows' key asks the same: rows with no name have none, which is all that is wrong with the first.
  const unnamed = (row) => offeredFor(specWith(row), 'sampleDataKeyed', {});
  assert.deepEqual([unnamed({ contoso_level: 'High' }), unnamed({ contoso_level: 'Hihg' })], [[['contoso_task', true]], [['contoso_task', false]]]);
});

test('past the bound the one item offers only what can be done about every place it stands for', () => {
  const charts = (measure) => Array.from({ length: MAX_PLACES + 1 }, (_, i) => ({ ...CHART, name: `Chart ${i}`, measure: measure(i) }));
  const actions = (measure) => { const [item] = list(whole({ charts: charts(measure) })); assert.equal(item.count, MAX_PLACES + 1); return item.options.map((o) => o.action); };
  assert.deepEqual(actions(() => 'countcolumn'), ['change', 'local']);
  assert.deepEqual(actions((i) => (i === 7 ? 'sum' : 'countcolumn')), ['change']);
});

test('each entry is named by what the spec calls it, and one with a blank name by none', () => {
  const [reference] = list(spec({ connectionReferences: [{ logicalName: 'contoso_ref' }] }));
  assert.equal(reference.item, 'contoso_ref');
  const [grant] = list(spec({ roleGrants: [{ roleId: ID, privileges: [] }] }), { enabledKinds: KINDS.filter((k) => k !== 'roleGrants') });
  assert.equal(grant.item, ID);
  for (const name of ['', '  ']) {
    const [row] = list(spec({ sampleData: { [name]: [null] } }));
    assert.deepEqual([row.path, 'item' in row], [['sampleData', name, 0], false]);
  }
  for (const [key, [over]] of Object.entries(FEATURE_USES)) {
    if (SECTION_KINDS[key.split('.')[0]] !== 'list') continue;
    assert.ok(list(spec(over), { profile: only('features', key, 'later'), rollout: rolloutOn }).every((u) => u.item), key);
  }
});

test('a list with a hole in it is listed like any other', () => {
  const holed = (first) => Object.assign([first], { length: 3 });
  for (const key of TOP_LEVEL_KEYS.filter((k) => SECTION_KINDS[k] === 'list')) {
    const first = spec(FEATURE_USES[key][0])[key][0];
    const items = list(spec({ [key]: holed(first) }), { profile: only('features', key, 'later'), rollout: rolloutOn });
    assert.deepEqual(items.map((u) => u.path), [[key, 0], [key, 1], [key, 2]]);
    assert.ok(Array.isArray(list(spec({ [key]: holed(first) }))), key);
  }
  for (const rows of [holed({ contoso_name: 'One' }), holed({}), Object.assign([], { length: 201 })]) assert.ok(Array.isArray(list(spec({ sampleData: { contoso_task: rows } }))));
});

test('past the bound one item stands for the places of one section, so every section is named, and the list stays under the most a safe answer lists', () => {
  const times = (n, make) => Array.from({ length: n }, (_, i) => make(i));
  const places = (s, id) => list(s).filter((u) => u.id === id).map((u) => [u.path, u.count]);
  const MANY = MAX_PLACES + 1;
  assert.deepEqual(places(spec({
    personas: times(60, () => ({ persona: 'Clerk', jobs: [], assignTo: { teams: [ID] } })),
    fieldSecurityProfiles: times(50, () => ({ name: 'Readers', assignTo: { users: [ID] } })),
  }), 'noAssignment'), [...times(60, (i) => [['personas', i, 'assignTo'], 1]), ...times(50, (i) => [['fieldSecurityProfiles', i, 'assignTo'], 1])], 'neither section is past it');
  assert.deepEqual(places(spec({
    personas: times(MANY, () => ({ persona: 'Clerk', jobs: [], assignTo: { teams: [ID] } })),
    fieldSecurityProfiles: times(MANY, () => ({ name: 'Readers', assignTo: { users: [ID] } })),
  }), 'noAssignment'), [[['personas'], MANY], [['fieldSecurityProfiles'], MANY]]);
  // Parts of the wrong shape, in every section that is read by entry.
  const nulls = Object.fromEntries(TOP_LEVEL_KEYS.filter((key) => SECTION_KINDS[key] === 'list').map((key) => [key, times(MANY, () => null)]));
  const READ = ['entities', 'webResources', 'personas', 'fieldSecurityProfiles', 'charts', 'sampleData'];
  assert.deepEqual(places({ ...spec(), ...nulls, sampleData: { contoso_task: times(MANY, () => null) } }, 'entry-malformed'), READ.map((key) => [[key], MANY]));
  assert.deepEqual(places(spec({ solution: { uniqueName: 7 }, entities: times(MANY, () => ({ schemaName: 'contoso_a', columns: 1 })) }), 'wrong-type'), [[['solution', 'uniqueName'], 1], [['entities'], MANY]]);
  assert.deepEqual(places(spec({
    entities: [table(), table({ schemaName: 'contoso_b', primaryAttribute: { schemaName: 'contoso_\ud800' } })],
    sampleData: { contoso_task: times(MAX_PLACES, () => ({ contoso_name: '\ud800' })), contoso_b: [{ 'contoso_\ud800': 1 }] },
  }), 'unencodable').slice(-2), [[['sampleData', 'contoso_task', MAX_PLACES - 1], 1], [['entities', 1, 'primaryAttribute'], 1]]);
  // The most groups there can be, each at the bound. A feature is in one section. The rules (each in its wordings, one of them over two
  // sections) and the kinds are judged only of a spec with no part of the wrong shape, and such parts are in the sections seen above and
  // `solution`, in three ways; a section is itself of the wrong shape once.
  const judged = RULES.length + Object.keys(TABLE_USES).length + 1 + KINDS.length;
  const shapes = 3 * (READ.length + 1);
  assert.ok((SPEC_FEATURES.length + Math.max(judged, shapes)) * MAX_PLACES + TOP_LEVEL_KEYS.length < MAX_LIST, 'a safe answer never cuts the list short');
});

test('a run under local never loads the check, whatever the spec holds; a hosted one does', () => {
  const specs = [...allUses().map(([, s]) => s), ...allCases().map((c) => c.spec)];
  const script = `
    const { createEngine } = require(process.argv[1]);
    const { SERVICES } = require(process.argv[2]);
    const [specs, authors, profile] = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
    (async () => {
      for (const diagnostics of profile === 'local' ? ['full', 'safe'] : ['safe']) {
        const engine = createEngine({}, { profile, diagnostics, services: SERVICES });
        for (const spec of specs) for (const [op, input] of authors) await engine.run({ op, input: { spec, ...input } });
      }
      process.stdout.write(String(Object.keys(require.cache).some((file) => file.endsWith('unsupported-items.js'))));
    })();`;
  const loads = (profile, some) => execFileSync(process.execPath, ['-e', script, require.resolve('../../../../../plugins/model-apps/engine/index.js'), require.resolve('./helpers/node-url-facts.js')],
    { input: JSON.stringify([some, AUTHORS, profile]), encoding: 'utf8' });
  assert.equal(loads('local', specs), 'false');
  assert.equal(loads('hosting', specs.slice(0, 1)), 'true');
});

// ---------------------------------------------------------------------------------------------------------------------------
// The document's display-only label (spec.render `envLabel`).

test('envLabel names the environment in a hosted document in the words envUrl has, and reads nothing; the command line has no such input', async () => {
  const s = spec({ personas: [{ persona: 'Dispatcher', jobs: [] }] });
  const untouched = new Proxy({}, { get: (_, key) => { throw new Error(`a port was read: ${String(key)}`); } });
  const engine = createEngine({ environment: untouched, tokens: untouched }, { profile: 'hosting', capabilities: [...CAPABILITIES], services: SERVICES });
  const answer = await engine.run({ op: 'spec.render', input: { spec: s, view: 'doc', envLabel: ENV } });
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  assert.equal(answer.result.markdown, renderAppSpecDoc(s, { envUrl: ENV }), 'the document a caller of the formatter gets for that URL');
  assert.ok(answer.result.markdown.includes(`| Environment | ${ENV} |`));
  for (const input of [{ view: 'app', envLabel: ENV }, { view: 'form', envLabel: ENV }, { view: 'doc', envLabel: ENV, envUrl: ENV }]) {
    const refused = await engine.run({ op: 'spec.render', input: { spec: s, ...input } });
    assert.equal(refused.error.code, 'INVALID_INPUT', JSON.stringify(input));
    assert.deepEqual(refused.error.details, { findings: [{ code: 'not-applicable', path: ['envLabel'] }], count: 1, truncated: false });
  }
  const local = createEngine({ environment: untouched }, { profile: 'local', diagnostics: 'full', capabilities: [...CAPABILITIES], services: SERVICES });
  assert.ok(!('envLabel' in local.describe().operations.find((o) => o.id === 'spec.render').input.properties));
  const run = (extra) => local.run({ op: 'spec.render', input: { spec: s, view: 'doc', ...extra } });
  const [unknown, other] = [await run({ envLabel: ENV }), await run({ other: ENV })];
  assert.equal(unknown.error.code, 'INVALID_INPUT');
  assert.equal(unknown.error.message, other.error.message.replaceAll('other', 'envLabel'), 'refused in the words of any property it does not know');
});

test('under local a safe answer quotes envLabel no more than any other name it does not know', async () => {
  const run = async (profile, input) => (await createEngine({}, { profile, diagnostics: 'safe', services: SERVICES }).run({ op: 'spec.render', input: { spec: spec(), view: 'doc', ...input } })).error;
  const label = await run('local', { envLabel: ENV });
  assert.deepEqual(label, await run('local', { other: ENV }));
  assert.deepEqual(label.details.findings, [{ code: 'unknown-property', path: ['*'] }]);
  assert.deepEqual((await run('hosting', { view: 'app', envLabel: ENV })).details.findings, [{ code: 'not-applicable', path: ['envLabel'] }], 'a hosted one names its own input');
  // The same where the names are read off the descriptors instead of the generated list: from a list of them, and from a lookup.
  const raw = Object.defineProperty({ code: 'INVALID_INPUT', message: 'refused' }, SAFE, { value: { findings: ['envLabel', 'envUrl'].map((name) => ({ code: 'unknown-property', path: [name] })) } });
  for (const operations of [[renderOperation], { ids: ['spec.render'], find: () => renderOperation }]) {
    const quoted = (profile) => createSafeProjector({ profile, capabilities: [...CAPABILITIES], services: Object.keys(SERVICES), operations }).error(raw, 'spec.render').details.findings.map((f) => f.path[0]);
    assert.deepEqual(quoted(PROFILES.local), ['*', 'envUrl']);
    assert.deepEqual(quoted(PROFILES.hosting), ['envLabel', 'envUrl']);
  }
});
