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
const { decideRequest, RULES, KINDS, REFUSAL_MESSAGES, MAX_PLACES, UNSUPPORTED_RESULT, refusesPart } = require('../../../../../plugins/model-apps/engine/contract/request-policy.js');
const { SPEC_FEATURES } = require('../../../../../plugins/model-apps/engine/contract/spec-features.js');
const { unsupportedIn, FEATURE_OPTIONS, RULE_ITEMS } = require('../../../../../plugins/model-apps/engine/contract/unsupported-items.js');
const { undeclared, MAX_LIST } = require('../../../../../plugins/model-apps/engine/contract/result-schema.js');
const { renderAppSpecDoc } = require('../../../../../plugins/model-apps/engine/features/app/spec-doc.js');
const { SERVICES } = require('./helpers/node-url-facts.js');
const { loadBare } = require('./helpers/bare-vm.js');
const { hostingWith, DEPLOYMENT, deploymentEngine } = require('./helpers/registered-engine.js');
const { committedSpecs, mutations } = require('../../scripts/tests/helpers/cli-characterization.js');
const { readCorpus } = require('../../scripts/tests/helpers/app-spec-contract-corpus.js');
const fs = require('node:fs');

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
  'webResources.script': [{ webResources: [{ name: 'contoso_/a.js', type: 'js', content: '1' }] }, ['webResources', 0, 'type']],
  'forms.events': [entry('forms', { events: [{ event: 'onload' }] }), ['forms', 0, 'events']],
};

// A spec that breaks each rule, and where; existingTableUnchanged once for each thing of the table it holds unchanged.
const existing = (over) => ({ entities: [table({ schemaName: 'account', existing: true, ...over })] });
const TABLE_USES = {
  'ai-summary': [{ ...existing({}), ai: { summaries: { tables: { account: { enabled: true } } } } }, ['entities', 0]],
  icon: [existing({ vectorIcon: 'contoso_/a.svg' }), ['entities', 0, 'vectorIcon']],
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
  assert.deepEqual(Object.keys(TABLE_USES).sort(), Object.keys(REFUSAL_MESSAGES.HOSTED_EXISTING_TABLE_MUTATION).sort());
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
  assert.deepEqual(rest, local.result, 'the verdict, the errors and the warnings are what they are without the list');
});

test('a spec the profile builds whole has an empty list and no new finding', async () => {
  const supported = spec({ views: [{ entity: 'contoso_task', name: 'Open tasks', columns: ['contoso_name'] }], sampleData: { contoso_task: [{ contoso_name: 'One' }] } });
  for (const [op, input] of AUTHORS) {
    const answer = await hosted().run({ op, input: { spec: supported, ...input } }, { enabledKinds: [...KINDS] });
    assert.equal(answer.ok, true, JSON.stringify(answer.error));
    const { unsupported, ...rest } = answer.result;
    assert.deepEqual(unsupported, []);
    assert.deepEqual(rest, (await createEngine({}, { profile: 'local', services: SERVICES }).run({ op, input: { spec: supported, ...input } })).result, op);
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
  // Each feature, each rule in each of its wordings, each kind and each shape code, at the bound: under the most a safe answer lists.
  const kinds = SPEC_FEATURES.length + RULES.length + Object.keys(TABLE_USES).length + KINDS.length + 5;
  assert.ok(kinds * MAX_PLACES < MAX_LIST, 'a safe answer never cuts the list short');
});

test('the check needs nothing of Node: in a bare V8 context it answers the same', () => {
  const { exports } = loadBare({ items: 'contract/unsupported-items.js' });
  for (const [name, s] of allUses()) {
    const request = { operation: 'spec.validate', spec: s, enabledKinds: ['entities'] };
    assert.deepEqual(clone(exports.items.unsupportedIn(HOSTING, request)), clone(unsupportedIn(HOSTING, request)), name);
  }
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
