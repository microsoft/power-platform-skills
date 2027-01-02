'use strict'; // @test area=engine-core layer=unit kind=behaviour
const SORTED_TESTS_DIR = require('node:path').resolve(__dirname, '..'); // scripts/tests, where this file's relative paths start
// The engine's mode profiles (engine/profiles/*.json) and the three switches createEngine enforces before an operation runs:
// capability (which ports the host supplied), policy (the profile) and rollout (feature flags, as data).
//
//   - there are exactly two profiles, `local` and `hosting`, and createEngine takes only one of their names;
//   - every profile is the one schema: a cell for every operation id the policy knows and every App Spec feature, a switch for
//     every request rule, and a reason for every cell that is not on and every rule that is — and a profile that misses one, or
//     carries anything else, is refused with a message that says what to fix (an unclassified feature must never fail open);
//   - a refusal happens before any port is touched;
//   - the `local` profile with every capability refuses nothing the CLIs do today, over the whole committed corpus;
//   - describe() per profile, and the generated catalogue, are pinned as goldens (UPDATE_GOLDENS=1 rewrites them).

const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const PLUGIN = path.resolve(PLUGIN_ROOT);
const { createEngine, CAPABILITIES, CODES, PROFILES } = require('../../../../../../plugins/model-apps/engine/index.js');
const { assertProfileComplete } = require('../../../../../../plugins/model-apps/engine/policy.js');
const { REQUEST_OPERATIONS, POLICY_ONLY_OPERATIONS, policyOnlyIn, OPERATION_VARIANTS, RULES } = require('../../../../../../plugins/model-apps/engine/contract/request-policy.js');
const OPERATIONS = require('../../../../../../plugins/model-apps/engine/operations/registry.js').allOperations();
const { SPEC_FEATURES, TOP_LEVEL_KEYS, featuresUsedBy } = require('../../../../../../plugins/model-apps/engine/contract/spec-features.js');
const { renderCatalog } = require('../../../../../../plugins/model-apps/engine/render-catalog.js');
const { rolloutFlags } = require('../../../../../../plugins/model-apps/scripts/host/engine-node-host.js');
const { createNodeUrl } = require('../../../../../../plugins/model-apps/scripts/host/node/url.js');
const { committedSpecs, mutations } = require('../helpers/cli-characterization.js');
const { planFiles, planSpec } = require('../../../engine/tests/helpers/plan-files.js');
const { memoryVerifyEnvironment } = require('../../../engine/tests/helpers/verify-environment.js');
const { deploymentEngine } = require('../../../engine/tests/helpers/registered-engine.js');
// The registered hosting profile has app.plan, app.build and app.verify 'later' (engine/tests/hosted-scope.test.js pins each cell): what a
// hosted plan or verification is refused, or offered, once those cells are on is proved over a copy with them on. Only engine/tests
// may load the engine's internal factory, so the copy is made through that folder's helper.
const deploymentOpen = deploymentEngine();

const GOLDEN_DIR = path.join(SORTED_TESTS_DIR, 'golden');
const clone = (v) => JSON.parse(JSON.stringify(v));
const allCapabilities = () => Object.fromEntries(CAPABILITIES.map((c) => [c, {}]));
// Which capabilities a host has is inert metadata it passes beside its ports; the engine never probes the ports to find out.
// Every capability, and every engine service (the Node host's URL parser and this plugin's version), as the command line has.
const SERVICES = Object.freeze({ url: createNodeUrl(), facts: Object.freeze({ pluginVersion: '2.25.0' }) });
const every = (options) => ({ capabilities: [...CAPABILITIES, 'legacy'], services: SERVICES, ...options });
// What every profile classifies (the engine's internal factory checks each profile against the same lists).
const KNOWN = { operations: [...REQUEST_OPERATIONS, ...OPERATION_VARIANTS], features: SPEC_FEATURES.map((f) => f.key), rules: RULES };

// The App Spec top-level keys the validator and the linter know, read from their source (helpers/capability-ledger.config.js, which
// the capability ledger shares).
const { validatorTopLevelKeys } = require('../helpers/capability-ledger.config.js');

test('every App Spec top-level key the validator knows is an engine feature, and no engine feature is unknown to it', () => {
  const known = validatorTopLevelKeys();
  const missing = known.filter((k) => !TOP_LEVEL_KEYS.includes(k));
  assert.deepStrictEqual(missing, [], `add these keys to engine/contract/spec-features.js TOP_LEVEL, then classify them in every profile: ${missing.join(', ')}`);
  const stale = TOP_LEVEL_KEYS.filter((k) => !known.includes(k));
  assert.deepStrictEqual(stale, [], `engine/contract/spec-features.js lists keys the validator does not read: ${stale.join(', ')}`);
});

test('planted: a section only a file the validator delegates to reads is found, however deep the delegation', () => {
  const { validatorSources } = require('../helpers/capability-ledger.config.js');
  const real = (file) => fs.readFileSync(path.join(PLUGIN, 'engine', 'contract', file), 'utf8');
  // app-spec.js -> planted-a.js -> planted-b.js, and only planted-b.js reads the section.
  const planted = {
    'planted-a.js': "'use strict';\nconst { b } = require('./planted-b.js');\nmodule.exports = { a: b };\n",
    'planted-b.js': "'use strict';\n// spec.inProseOnly is not a read\nmodule.exports = { b: (spec) => spec.frobnicate };\n",
  };
  const read = (file) => planted[file] || (file === 'app-spec.js' ? `${real(file)}\nconst { a: plantedCheck } = require('./planted-a.js');\n` : real(file));
  assert.ok(validatorSources(read).has('planted-b.js'), 'the walk follows the delegation two files deep');
  const keys = validatorTopLevelKeys(read);
  assert.ok(keys.includes('frobnicate'), 'a section a delegate reads is a section the validator accepts');
  assert.ok(!keys.includes('inProseOnly'), 'a key named only in a comment is not a read');
  // The real walk reaches the delegate that reads the field security profiles.
  assert.ok(validatorSources().has('schema-feature-contract.js'));
});

test('every section the validators accept has a cell in both profiles, and these are the cells', () => {
  const cells = Object.fromEntries(validatorTopLevelKeys().map((key) => [key, [PROFILES.local.features[key], PROFILES.hosting.features[key]]]));
  for (const [key, [local, hosting]] of Object.entries(cells)) {
    assert.ok(['on', 'off', 'later'].includes(local), `local has no cell for the section ${key}`);
    assert.ok(['on', 'off', 'later'].includes(hosting), `hosting has no cell for the section ${key}`);
    if (hosting !== 'on') assert.ok(PROFILES.hosting.reasons[key], `hosting says why ${key} is ${hosting}`);
  }
  // Field security profiles: the writer keeps a durable ownership record of each profile it created or adopted
  // (scripts/host/sdk-build.js provisionFieldSecurityProfiles records result.created.fieldSecurityProfiles), so hosting has them later.
  assert.deepStrictEqual(cells.fieldSecurityProfiles, ['on', 'later']);
  assert.match(PROFILES.hosting.reasons.fieldSecurityProfiles, /ownership record/);
  const used = (spec) => featuresUsedBy(spec).map((f) => f.key).includes('fieldSecurityProfiles');
  assert.strictEqual(used({}), false);
  assert.strictEqual(used({ fieldSecurityProfiles: [] }), false, 'an empty list is nothing to build');
  assert.strictEqual(used({ fieldSecurityProfiles: [{ key: 'p', name: 'P' }] }), true);
});

test('a declared view, chart or web resource is a feature use, decided by the predicate the build itself uses', () => {
  const { isDeclaredView } = require('../../../../../../plugins/model-apps/engine/contract/view-reconcile.js');
  const { isDeclaredChart } = require('../../../../../../plugins/model-apps/engine/contract/chart-reconcile.js');
  const { isDeclaredWebResource } = require('../../../../../../plugins/model-apps/engine/features/web-resources/web-resource-reconcile.js');
  const facets = [['views', isDeclaredView], ['charts', isDeclaredChart], ['webResources', isDeclaredWebResource]];
  const used = (spec) => featuresUsedBy(spec).map((f) => f.key);
  const entries = [{ reconcile: 'declared', name: 'a' }, { reconcile: 'created', name: 'b' }, { name: 'c' }, null, 'declared', 0, [], { reconcile: 'Declared' }];
  for (const [key, isDeclared] of facets) {
    const facet = `${key}.declared`;
    assert.ok(SPEC_FEATURES.some((f) => f.key === facet), `${facet} is a feature`);
    for (const entry of entries) {
      const uses = used({ [key]: [{ name: 'plain' }, entry] }).includes(facet);
      assert.strictEqual(uses, !!isDeclared(entry), `${facet} for ${JSON.stringify(entry)}`);
    }
    for (const spec of [{}, { [key]: [] }, { [key]: [{ name: 'plain' }] }, { [key]: { reconcile: 'declared' } }, { [key]: 'declared' }, null, [], 'x']) {
      assert.ok(!used(spec).includes(facet), `${facet} is not used by ${JSON.stringify(spec)}`);
    }
    // A use of the collection's managed facet is still a use of the collection, as for forms and the other declared facets. An entry
    // with no type is a script web resource too (its own facet, below).
    const script = key === 'webResources' ? ['webResources.script'] : [];
    assert.deepStrictEqual(used({ [key]: [{ reconcile: 'declared' }] }).filter((f) => f.startsWith(key)).sort(), [key, facet, ...script].sort());
    assert.strictEqual(PROFILES.local.features[facet], 'on');
    assert.strictEqual(PROFILES.hosting.features[facet], 'later');
  }
});

test('a web resource a browser can run and a form event handler are feature uses, read as the build reads them', () => {
  const used = (spec) => featuresUsedBy(spec).map((f) => f.key);
  // [web resource entry, counts as code]: every type whose content a browser can run in the app's session counts — a script, an HTML
  // page (it holds scripts), an XSL / XSLT sheet (its output is a page), an SVG and an XML document (each can carry a script that
  // runs when it is opened) — and so do a missing type (the build reads `String(wr.type || 'js').toLowerCase()`), an empty one, a
  // type that is not text, and a kind this code does not know (RESX, a future one). Only the types known to be inert, in any case,
  // do not: a style sheet and the image formats.
  const resources = [
    [{ name: 'a' }, true], [{ name: 'a', type: 'js' }, true], [{ name: 'a', type: 'JS' }, true], [{ name: 'a', type: '' }, true],
    [{ name: 'a', type: ['js'] }, true], [{ name: 'a', type: 'html' }, true], [{ name: 'a', type: 'HTML' }, true],
    [{ name: 'a', type: 'xsl' }, true], [{ name: 'a', type: 'xslt' }, true], [{ name: 'a', type: 'svg' }, true],
    [{ name: 'a', type: 'xml' }, true], [{ name: 'a', type: 'resx' }, true], [{ name: 'a', type: 'exe' }, true], [{ name: 'a', type: 7 }, true],
    [{ name: 'a', type: 'css' }, false], [{ name: 'a', type: 'CSS' }, false], [{ name: 'a', type: 'png' }, false],
    [{ name: 'a', type: 'jpg' }, false], [{ name: 'a', type: 'gif' }, false], [{ name: 'a', type: 'ico' }, false],
    [null, false], ['contoso_/x.js', false],
  ];
  for (const [entry, script] of resources) {
    assert.strictEqual(used({ webResources: [{ name: 'p', type: 'css' }, entry] }).includes('webResources.script'), script, JSON.stringify(entry));
  }
  // [form entry, has handlers]: the build wires `f.events || []`, so any present value but an empty list counts.
  const forms = [
    [{ entity: 'x' }, false], [{ entity: 'x', events: [] }, false], [{ entity: 'x', events: null }, false],
    [{ entity: 'x', events: [{ event: 'onload' }] }, true], [{ entity: 'x', events: { onload: 'f' } }, true], [null, false],
  ];
  for (const [entry, events] of forms) {
    assert.strictEqual(used({ forms: [{ entity: 'p' }, entry] }).includes('forms.events'), events, JSON.stringify(entry));
  }
  for (const spec of [{}, { webResources: [] }, { forms: [] }, { webResources: { type: 'js' } }, { forms: { events: [1] } }, null, [], 'x']) {
    assert.deepStrictEqual(used(spec).filter((f) => f === 'webResources.script' || f === 'forms.events'), [], JSON.stringify(spec));
  }
  for (const key of ['webResources.script', 'forms.events']) {
    assert.strictEqual(PROFILES.local.features[key], 'on');
    assert.strictEqual(PROFILES.hosting.features[key], 'later');
  }
});

test('spec.validate offers exactly the validation profiles app-spec.js has', () => {
  // One list, not two kept equal: the operation offers the contract's own frozen array.
  const theirs = require(path.join(PLUGIN, 'engine', 'contract', 'app-spec.js')).VALIDATION_PROFILES;
  assert.strictEqual(OPERATIONS.find((o) => o.id === 'spec.validate').VALIDATION_PROFILES, theirs);
  assert.ok(Object.isFrozen(theirs));
});

// A profile names an execution and state-trust boundary — the command line's trusted process with a disk, or a sandboxed engine
// in a multi-tenant service — never a product door or a caller persona. A new door into one of these boundaries is the same
// profile with different per-call facts from its host; a new name here needs a new boundary, decided on purpose.
test('the registered profiles are exactly local and hosting', () => {
  assert.deepStrictEqual(Object.keys(PROFILES).sort(), ['hosting', 'local']);
  for (const [name, profile] of Object.entries(PROFILES)) {
    assert.strictEqual(profile.name, name);
    assert.ok(Object.isFrozen(profile) && Object.isFrozen(profile.features) && Object.isFrozen(profile.rules), `${name} is frozen`);
  }
});

test('createEngine takes only the name of a registered profile: an object, an unknown or an inherited name is refused', () => {
  for (const profile of [clone(PROFILES.local), PROFILES.local, 'cowork', 'maker', 'toString', '__proto__', '', undefined, null, 1]) {
    assert.throws(() => createEngine(allCapabilities(), { profile }), (err) => {
      assert.ok(err instanceof TypeError, String(err));
      assert.match(err.message, /registered profile \(known: local, hosting\)/);
      return true;
    });
  }
  assert.throws(() => createEngine(allCapabilities()), /registered profile/);
});

for (const [name, profile] of Object.entries(PROFILES)) {
  test(`profile '${name}' classifies every operation, App Spec feature and rule, with a reason for each cell that is not 'on'`, () => {
    assert.deepStrictEqual(Object.keys(profile).sort(), ['features', 'limits', 'name', 'operations', 'reasons', 'rules', 'summary']);
    assert.deepStrictEqual(Object.keys(profile.operations).sort(), [...REQUEST_OPERATIONS, ...OPERATION_VARIANTS].sort());
    for (const op of OPERATIONS) assert.ok(REQUEST_OPERATIONS.includes(op.id), `${op.id} is a policy operation`);
    assert.deepStrictEqual(Object.keys(profile.features).sort(), SPEC_FEATURES.map((f) => f.key).sort());
    assert.deepStrictEqual(Object.keys(profile.rules).sort(), [...RULES].sort());
    for (const [key, value] of [...Object.entries(profile.operations), ...Object.entries(profile.features)]) {
      assert.ok(['on', 'off', 'later'].includes(value), `${name}: ${key} is '${value}'`);
      if (value !== 'on') assert.ok(typeof profile.reasons[key] === 'string' && profile.reasons[key].length > 10, `${name}: ${key} needs a reason`);
    }
    for (const [rule, value] of Object.entries(profile.rules)) {
      assert.ok(['on', 'off'].includes(value), `${name}: rule ${rule} is '${value}'`);
      if (value === 'on') assert.ok(typeof profile.reasons[rule] === 'string' && profile.reasons[rule].length > 10, `${name}: rule ${rule} needs a reason`);
    }
    assert.doesNotThrow(() => assertProfileComplete(profile, KNOWN));
    assert.doesNotThrow(() => createEngine(allCapabilities(), every({ profile: name })));
  });
}

// A profile no host can name is still checked, so a change to the checker is tested on profiles made up here.
const refusedAs = (profile, ...says) => assert.throws(() => assertProfileComplete(profile, KNOWN), (err) => {
  assert.strictEqual(err.code, CODES.PROFILE_INCOMPLETE);
  for (const pattern of says) assert.match(err.message, pattern);
  return true;
});

test('a profile that leaves an operation, a feature or a rule unclassified is refused, naming the item and the fix', () => {
  const noOp = clone(PROFILES.hosting);
  delete noOp.operations['app.plan'];
  const noPolicyOp = clone(PROFILES.local);
  delete noPolicyOp.operations['app.build'];
  const noFeature = clone(PROFILES.hosting);
  delete noFeature.features.customApis;
  const noRule = clone(PROFILES.hosting);
  delete noRule.rules.inlineContent;
  const badCell = clone(PROFILES.local);
  badCell.features.pages = 'maybe';
  const badRule = clone(PROFILES.local);
  badRule.rules.solutionRequired = 'later';
  const noReason = clone(PROFILES.local);
  noReason.features.views = 'off';
  const ruleNoReason = clone(PROFILES.local);
  ruleNoReason.rules.sampleDataKeyed = 'on';
  const noLimits = clone(PROFILES.hosting);
  delete noLimits.limits;
  const badNodes = clone(PROFILES.hosting);
  badNodes.limits.inputNodes = 0;
  const badDepth = clone(PROFILES.local);
  badDepth.limits.inputDepth = 'deep';
  const extraLimit = clone(PROFILES.local);
  extraLimit.limits.inputBytes = 1;
  refusedAs(noOp, /app\.plan/, /operations/);
  refusedAs(noPolicyOp, /app\.build/, /operations/);
  refusedAs(noFeature, /customApis/, /features/);
  refusedAs(noRule, /inlineContent/, /rules/);
  refusedAs(badCell, /pages/, /on.*off.*later|'on', 'off' or 'later'/);
  refusedAs(badRule, /solutionRequired/, /"on" or "off"/);
  refusedAs(noReason, /views/, /reason/);
  refusedAs(ruleNoReason, /sampleDataKeyed/, /reason/);
  refusedAs(noLimits, /limits/);
  refusedAs(badNodes, /inputNodes/);
  refusedAs(badDepth, /inputDepth/);
  refusedAs(extraLimit, /inputBytes/);
});

test('a profile that classifies an item nothing registers, or carries anything outside the schema, is refused too', () => {
  const stale = clone(PROFILES.local);
  stale.features.frobnicate = 'on';
  refusedAs(stale, /frobnicate/);
  const unknownRule = clone(PROFILES.local);
  unknownRule.rules.pagesUnsupported = 'on';
  unknownRule.reasons.pagesUnsupported = 'a rule that was removed must not linger';
  refusedAs(unknownRule, /pagesUnsupported/);
  // The schema the profiles had before there was one: the request policy's cells nested under a key nothing reads.
  const nested = clone(PROFILES.hosting);
  nested.requestPolicy = { operations: nested.operations, rules: nested.rules, reasons: {} };
  refusedAs(nested, /requestPolicy/);
  const staleReason = clone(PROFILES.local);
  staleReason.reasons.views = 'views are on, so this reason explains nothing';
  refusedAs(staleReason, /views/, /reason/);
  for (const broken of [null, 'local', { ...clone(PROFILES.local), name: '' }]) assert.throws(() => assertProfileComplete(broken, KNOWN));
});

// Ports whose every property read throws, the outer object included: a refusal is decided from the capability metadata the host
// passes beside them, before any port — or the object that holds them — is read.
// (The spec.* operations judge or draw any spec, so they check no App Spec feature; the operations that act on an app do.)
// The one member an engine reads as it is made is the host's redactor (none here): no run, and no refusal, reads the ports for it.
function untouchablePorts() {
  return new Proxy({}, { get(_, prop) { if (prop === 'redact') return undefined; throw new Error(`port touched: ${String(prop)}`); } });
}

const sample = () => JSON.parse(fs.readFileSync(path.join(PLUGIN, 'samples', 'app-spec.project-tracker.json'), 'utf8'));

test('each refusal — capability, profile, rollout — comes back typed, names what and why, and touches no port', async () => {
  const withPages = { ...sample(), pages: [{ name: 'Overview' }] };
  const declared = { ...sample(), forms: [{ entity: 'new_project', name: 'Main', reconcile: 'declared' }] };
  const cases = [
    {
      engine: createEngine(untouchablePorts(), { profile: 'local', capabilities: ['files'], rollout: rolloutFlags({}) }),
      request: { op: 'app.verify', input: { spec: sample(), env: 'https://contoso.crm.dynamics.com', specPath: 'x', workspaceDir: 'y' } },
      code: CODES.CAPABILITY_UNAVAILABLE, says: /app\.verify.*'environment'/,
    },
    {
      engine: createEngine(untouchablePorts(), { profile: 'local', capabilities: ['files'], rollout: rolloutFlags({}) }),
      request: { op: 'app.plan', input: { spec: sample(), env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: {} } },
      code: CODES.CAPABILITY_UNAVAILABLE, says: /app\.plan.*'environment'/,
    },
    {
      engine: createEngine(untouchablePorts(), every({ profile: 'hosting', rollout: rolloutFlags({}) })),
      request: { op: 'app.plan', input: { spec: sample(), env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: {} } },
      code: CODES.NOT_ENABLED_IN_PROFILE, says: /operation 'app\.plan' is 'later' in the 'hosting' profile: \[later\] \S/,
    },
    {
      engine: deploymentOpen(untouchablePorts(), every({ profile: 'hosting', rollout: rolloutFlags({}) })),
      request: { op: 'app.plan', input: { spec: withPages, env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: {} } },
      code: CODES.NOT_ENABLED_IN_PROFILE, says: /'pages'.*'later' in the 'hosting' profile: \S/,
    },
    {
      engine: deploymentOpen(untouchablePorts(), every({ profile: 'hosting', rollout: rolloutFlags({}) })),
      request: { op: 'app.verify', input: { spec: { ...sample(), customApis: [{ uniqueName: 'x' }] }, env: 'https://contoso.crm.dynamics.com', specPath: 's', workspaceDir: 'w' } },
      code: CODES.NOT_ENABLED_IN_PROFILE, says: /'customApis'.*'off' in the 'hosting' profile: \[pro-dev\] /,
    },
    {
      engine: createEngine(untouchablePorts(), every({ profile: 'local', rollout: { ...rolloutFlags({}), 'declared:forms': false } })),
      request: { op: 'app.plan', input: { spec: declared, env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: { livePlan: false } } },
      code: CODES.FEATURE_DISABLED, says: /forms\.declared.*'declared:forms' is off/,
    },
    {
      engine: createEngine(untouchablePorts(), every({ profile: 'local' })),
      request: { op: 'spec.render', input: { view: 'map', spec: sample() } },
      code: CODES.INVALID_INPUT, says: /view/,
    },
    {
      // The operation id is the caller's text: a safe envelope does not echo it.
      engine: createEngine(untouchablePorts(), every({ profile: 'local' })),
      request: { op: 'app.deploy', input: {} },
      code: CODES.UNKNOWN_OPERATION, says: /^(?![\s\S]*app\.deploy)/,
    },
    {
      engine: deploymentOpen(untouchablePorts(), every({ profile: 'hosting' })),
      request: { op: 'app.plan', input: { spec: sample(), env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: {}, changedOnly: true } },
      code: CODES.NOT_ENABLED_IN_PROFILE, says: /app\.plan\.changedOnly.*'later' in the 'hosting' profile: \S/,
    },
  ];
  for (const { engine, request, code, says } of cases) {
    const envelope = await engine.run(request);
    assert.strictEqual(envelope.ok, false);
    assert.strictEqual(envelope.result, null);
    assert.strictEqual(envelope.error.code, code, JSON.stringify(envelope.error));
    assert.match(envelope.error.message, says);
    assert.strictEqual(envelope.error.outcome, 'nothing');
    assert.strictEqual(envelope.error.retry, false);
  }
});

// Under `local`, with every capability and today's rollout flags, nothing the CLIs do today is refused — for every
// committed App Spec and every invalid mutation, and for every operation. Each operation runs against stub ports that answer (the
// authoring operations run in the engine, over the real spec), so the only way to fail here is a refusal by the engine itself.
test('the local profile with every capability refuses nothing, for every operation over the whole corpus', async () => {
  const answered = [];
  const stub = (name) => (...args) => { answered.push(name); return { stub: name, args: args.length }; };
  const legacy = new Proxy({}, { get: (_, name) => stub(String(name)) });
  const ports = {
    ...allCapabilities(), legacy,
    files: { ...planFiles(), appSourceFileErrors: (...args) => { stub('appSourceFileErrors')(...args); return []; } },
    environment: { ...memoryVerifyEnvironment(), readAppAccess: (...args) => { stub('readAppAccess')(...args); return { state: 'unreadable', appUnique: '', reason: 'a stub' }; } },
  };
  const engine = createEngine(ports, every({ profile: 'local', rollout: rolloutFlags({}) }));
  const corpus = [
    ...committedSpecs().map(({ id, file }) => ({ id, spec: JSON.parse(fs.readFileSync(file, 'utf8')) })),
    ...Object.entries(mutations()).filter(([, text]) => text).map(([id, text]) => ({ id: `mutation/${id}`, spec: JSON.parse(text) })),
  ];
  assert.ok(corpus.length > 20, `the corpus has ${corpus.length} specs`);
  const env = 'https://contoso.crm.dynamics.com';
  for (const { id, spec } of corpus) {
    const inputs = [
      { op: 'spec.validate', input: { spec } },
      { op: 'spec.lint', input: { spec, appDir: 'app' } },
      { op: 'spec.render', input: { view: 'app', spec } },
      { op: 'spec.render', input: { view: 'doc', spec, envUrl: env } },
      { op: 'app.plan', input: { spec, env, workspaceDir: 'w', options: { livePlan: true } } },
      { op: 'app.verify', input: { spec, env, specPath: 's', workspaceDir: 'w' } },
    ];
    for (const request of inputs) {
      const before = answered.length;
      const envelope = await engine.run(request);
      const refused = envelope.error && [CODES.CAPABILITY_UNAVAILABLE, CODES.NOT_ENABLED_IN_PROFILE, CODES.FEATURE_DISABLED, CODES.POLICY_REFUSED, CODES.INVALID_INPUT, CODES.UNKNOWN_OPERATION].includes(envelope.error.code);
      assert.ok(!refused, `${id} ${request.op}: ${envelope.error && envelope.error.message}`);
      // An operation the engine runs itself has reached its implementation when it answers, judges the spec invalid, or fails on it
      // (a renderer drawing a malformed mutation can throw, as it did when it ran behind a port), or — a plan — the build's own checks
      // refuse it; one that delegates, when its delegate was asked.
      const native = !OPERATIONS.find((o) => o.id === request.op).legacy;
      const reached = native ? envelope.ok || [CODES.SPEC_INVALID, CODES.OPERATION_FAILED, CODES.PLAN_REFUSED].includes(envelope.error.code) : answered.length > before;
      assert.ok(reached, `${id} ${request.op} reached its implementation: ${JSON.stringify(envelope.error)}`);
    }
  }
  // Every operation and feature is 'on' in local and every rollout flag the features name is on today; if a flag is turned off
  // on purpose, this is where it shows up as a new refusal.
  assert.ok(Object.values(PROFILES.local.operations).every((c) => c === 'on'));
  assert.ok(Object.values(PROFILES.local.features).every((c) => c === 'on'));
  const flags = rolloutFlags({});
  assert.deepStrictEqual(SPEC_FEATURES.filter((f) => f.rollout && flags[f.rollout] !== true).map((f) => f.key), []);
});

test('the hosting profile refuses something in the committed corpus, and only for features it classifies as not on', () => {
  for (const name of ['hosting']) {
    const profile = PROFILES[name];
    const refused = new Set();
    for (const { file } of committedSpecs()) {
      for (const feature of featuresUsedBy(JSON.parse(fs.readFileSync(file, 'utf8')))) {
        if (profile.features[feature.key] !== 'on') refused.add(feature.key);
      }
    }
    assert.ok(refused.size > 0, `${name} refuses some of the corpus`);
  }
});

function golden(name, actual) {
  const file = path.join(GOLDEN_DIR, name);
  if (process.env.UPDATE_GOLDENS === '1') fs.writeFileSync(file, actual);
  assert.strictEqual(actual, fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'), `${name} changed (UPDATE_GOLDENS=1 to accept)`);
}

for (const name of Object.keys(PROFILES)) {
  test(`describe() under '${name}' with every capability is pinned`, () => {
    const description = createEngine(allCapabilities(), every({ profile: name, rollout: rolloutFlags({}) })).describe();
    golden(`engine-describe-${name}.json`, JSON.stringify(description, null, 2) + '\n');
  });
}

test('describe() shows a variant of an offered operation that the profile refuses, with its cell and reason; the local catalogue has none', () => {
  const hosted = deploymentOpen(allCapabilities(), every({ profile: 'hosting', rollout: rolloutFlags({}) })).describe();
  const planOp = hosted.operations.find((o) => o.id === 'app.plan');
  assert.deepStrictEqual(planOp.refusedVariants, [{ id: 'app.plan.changedOnly', when: 'changedOnly is true', cell: 'later', reason: PROFILES.hosting.reasons['app.plan.changedOnly'] }]);
  // The rendered catalogue is the registered profile's, where app.plan itself is 'later', so neither it nor its variant is listed there.
  assert.doesNotMatch(renderCatalog('hosting', { rollout: rolloutFlags({}) }), /app\.plan/);
  // The authoring operations' two caller-named seams are off under hosting, whatever capabilities the host supplies.
  for (const [opId, id, when] of [['spec.lint', 'spec.lint.appDir', 'appDir is given'], ['spec.render', 'spec.render.envUrl', 'view is doc and envUrl is given']]) {
    assert.deepStrictEqual(hosted.operations.find((o) => o.id === opId).refusedVariants, [{ id, when, cell: 'off', reason: PROFILES.hosting.reasons[id] }]);
  }
  const local = createEngine(allCapabilities(), every({ profile: 'local', rollout: rolloutFlags({}) })).describe();
  for (const op of local.operations) assert.ok(!('refusedVariants' in op), op.id);
  for (const op of hosted.operations.filter((o) => !['app.plan', 'spec.lint', 'spec.render'].includes(o.id))) assert.ok(!('refusedVariants' in op), op.id);
});

// The request policy decides some names that a host's own writer runs, not the engine: under 'hosting', app.build — the command line's
// build runs it in the engine under 'local'. A caller must be able to tell such a name from an operation it can call, in the
// catalogue, in the profile and in the answer to a call; under the profile that runs it, it is an operation like any other.
test('a name the policy decides but the engine cannot run is listed apart, explained in the profile, and refused by a code of its own', async () => {
  const registered = OPERATIONS.map((o) => o.id);
  assert.deepStrictEqual([...POLICY_ONLY_OPERATIONS], REQUEST_OPERATIONS.filter((id) => !registered.includes(id)));
  assert.deepStrictEqual(Object.fromEntries(Object.keys(PROFILES).map((name) => [name, [...policyOnlyIn(name)]])), { local: [], hosting: ['app.build'] });
  for (const [name, profile] of Object.entries(PROFILES)) {
    for (const id of policyOnlyIn(name)) assert.match(profile.reasons[id] || '', /\S/, `${name} says why ${id} is not callable here`);
    // 'full' is the local host's choice only (the command line); a hosted engine always answers safe projections.
    for (const diagnostics of name === 'local' ? ['safe', 'full'] : ['safe']) {
      const engine = createEngine(allCapabilities(), every({ profile: name, rollout: rolloutFlags({}), diagnostics }));
      const described = engine.describe();
      assert.deepStrictEqual(described.policyOnly, policyOnlyIn(name).map((id) => ({ id, cell: profile.operations[id], reason: profile.reasons[id] })));
      for (const id of policyOnlyIn(name)) {
        assert.ok(!described.operations.some((o) => o.id === id), `${name}: ${id} is not offered as callable`);
        const envelope = await engine.run({ op: id, input: { spec: sample() } });
        assert.strictEqual(envelope.ok, false);
        assert.strictEqual(envelope.op, id);
        assert.strictEqual(envelope.error.code, CODES.OPERATION_NOT_CALLABLE, `${name}/${diagnostics} ${id}: ${JSON.stringify(envelope.error)}`);
        assert.match(envelope.error.message, new RegExp(`'${id.replace('.', '\\.')}' .*not an operation this engine runs`));
        assert.deepStrictEqual(envelope.error.details, { operation: id, profile: name, cell: profile.operations[id] });
        assert.strictEqual(envelope.error.outcome, 'nothing');
        assert.strictEqual(envelope.error.retry, false);
      }
      if (name === 'local') assert.ok(described.operations.some((o) => o.id === 'app.build'), 'local: app.build is offered as callable');
    }
  }
  // Refused before any port is read: the hosted engine's ports throw on the first read.
  const untouched = createEngine(untouchablePorts(), every({ profile: 'hosting', rollout: rolloutFlags({}) }));
  const refused = await untouched.run({ op: 'app.build', input: { spec: sample(), env: 'https://contoso.crm.dynamics.com', workspaceDir: '/w', options: { apply: true } } });
  assert.strictEqual(refused.error.code, CODES.OPERATION_NOT_CALLABLE);
  // A profile with such a name on and no reason saying it is policy only is incomplete: the cell alone would read as callable.
  const unexplained = clone(PROFILES.hosting);
  unexplained.operations['app.build'] = 'on';
  delete unexplained.reasons['app.build'];
  assert.throws(() => assertProfileComplete(unexplained, KNOWN), /operations 'app\.build' is "on" .*policy only/);
});

test('describe() lists only what the capabilities supplied allow', () => {
  // Every engine service is given, so only the missing capabilities narrow it (the services' own effect: engine/tests/engine-services.test.js).
  const description = createEngine({ legacy: {} }, { profile: 'local', services: SERVICES, rollout: rolloutFlags({}) }).describe();
  assert.deepStrictEqual(description.capabilities, []);
  // app.read and app.teardown.plan are native: the capabilities they need come with each call (engine/native-views.js), so
  // construction cannot narrow them.
  assert.deepStrictEqual(description.operations.map((o) => o.id), ['spec.validate', 'spec.lint', 'spec.render', 'app.read', 'app.teardown.plan', 'dataverseOperation.list', 'entities.provision']);
  // entities.provision needs its environment only to apply, so its dry run is offered without it.
  // spec.lint can read page sources only with files; spec.render reads app roles only with environment. Without them, not offered.
  for (const op of description.operations) assert.deepStrictEqual(op.conditionalCapabilities, []);
});

// What describe() answers is built by the engine, never handed out of the registry: no object reachable from a description is one
// reachable from an operation's descriptor. Compared by IDENTITY, as a caller that edits what it was told is only one way a shared
// object shows (a frozen shared child cannot be edited, and is still the registry's). Over the descriptions that carry every kind
// of row: nested input schemas, conditional capability rows (every capability), missing-service rows (no services), refused
// variants (hosting, its cells open) — and the result schema, which no description carries. Then the edit: a description changed
// in every member it holds leaves the next one as it was. A scalar a description carries is the primitive it promises, checked as
// it is emitted: a descriptor that holds an object there makes describe() throw a TypeError naming the operation and the field,
// returning no reference to it.
test('describe() shares no object with the registry, and a scalar it emits is the primitive it promises', () => {
  const reachable = (root) => {
    const seen = new Set();
    const stack = [root];
    while (stack.length) {
      const value = stack.pop();
      if (value === null || (typeof value !== 'object' && typeof value !== 'function') || seen.has(value)) continue;
      seen.add(value);
      for (const key of Reflect.ownKeys(value)) {
        const held = Object.getOwnPropertyDescriptor(value, key);
        if ('value' in held) stack.push(held.value);
      }
    }
    return seen;
  };
  const registry = reachable(OPERATIONS);
  const engines = {
    'local, every capability': createEngine(allCapabilities(), every({ profile: 'local', rollout: rolloutFlags({}) })),
    'local, no services': createEngine(allCapabilities(), { profile: 'local', capabilities: [...CAPABILITIES], rollout: rolloutFlags({}) }),
    'hosting, cells open': deploymentOpen(allCapabilities(), every({ profile: 'hosting', rollout: rolloutFlags({}) })),
  };
  const kinds = new Set();
  for (const [label, engine] of Object.entries(engines)) {
    const description = engine.describe();
    for (const op of description.operations) {
      if (Object.keys(op.input.properties).some((name) => op.input.properties[name] && typeof op.input.properties[name] === 'object')) kinds.add('nested input');
      if (op.conditionalCapabilities.length) kinds.add('conditional capability');
      if (op.missingServices) kinds.add('missing service');
      if (op.refusedVariants) kinds.add('refused variant');
      assert.ok(!('result' in op), `${label}: ${op.id} describes its result schema`);
    }
    const shared = [...reachable(description)].filter((value) => registry.has(value));
    assert.deepStrictEqual(shared.length, 0, `${label}: ${shared.length} object(s) of the registry reachable from describe()`);
  }
  assert.deepStrictEqual([...kinds].sort(), ['conditional capability', 'missing service', 'nested input', 'refused variant'], 'every kind of row was described (control)');

  // Edited in every member it holds, the description changes nothing the next describe() says.
  const engine = engines['local, every capability'];
  const told = engine.describe();
  const before = clone(told);
  for (const value of reachable(told)) {
    for (const key of Object.keys(value)) {
      if (value[key] === null || typeof value[key] !== 'object') value[key] = 'edited';
    }
    if (Array.isArray(value)) value.push('edited'); else value.edited = true;
  }
  assert.notDeepStrictEqual(told, before, 'the description was edited (control)');
  assert.deepStrictEqual(engine.describe(), before);

  // A scalar that is not its primitive: the planted object is never returned, and the TypeError carries no reference to it.
  const planted = (id, field, plant) => {
    const op = OPERATIONS.find((o) => o.id === id);
    const own = Object.getOwnPropertyDescriptor(op, field);
    const object = plant(op);
    try {
      let thrown;
      try { engines[field === 'conditionalServices' ? 'local, no services' : 'local, every capability'].describe(); } catch (error) { thrown = error; }
      assert.ok(thrown instanceof TypeError, `${id} ${field}: describe() did not throw a TypeError`);
      assert.ok(thrown.message.includes(`'${id}'`), `${id} ${field}: ${thrown.message}`);
      assert.ok(!reachable(thrown).has(object), `${id} ${field}: the error carries the planted object`);
      return thrown.message;
    } finally {
      Object.defineProperty(op, field, own);
    }
  };
  assert.match(planted('spec.validate', 'summary', (op) => (op.summary = op.input)), /summary/);
  // An object there is refused already as the registry reads the descriptor (registry.js readDescriptor, a value member); a
  // primitive of another type passes that and is refused only here, as it is emitted — so the emission check is planted too.
  assert.match(planted('spec.validate', 'summary', (op) => { op.summary = 42; return {}; }), /summary/);
  assert.match(planted('spec.validate', 'mutates', (op) => (op.mutates = {})), /mutates/);
  assert.match(planted('spec.validate', 'features', (op) => (op.features = ['spec'])), /features/);
  const when = {};
  assert.match(planted('spec.lint', 'conditionalCapabilities', (op) => { op.conditionalCapabilities = op.conditionalCapabilities.map((c) => ({ ...c, when })); return when; }), /when/);
  assert.match(planted('spec.render', 'conditionalServices', (op) => { op.conditionalServices = op.conditionalServices.map((c) => ({ ...c, when })); return when; }), /when/);
  assert.deepStrictEqual(engine.describe(), before, 'the descriptors are restored');
});

// What describe() emits of a descriptor is what the registry read of it ONCE (operations/registry.js readDescriptor), checked as it is
// emitted: the id is the key the operation was found by, and a capability name or a variant id is the very value that was checked
// and filtered — a second read could answer something else. Each plant answers the declared value for its first reads and then
// something else (the registry's own input schema, or a number), and records every read. A capability list with a hole, one that is
// not an array, or one whose slot its prototype supplies is refused by the registry, naming the operation and the field, before
// anything filters or describes it; and one row object in two slots is read once.
test('describe() emits what it read of a descriptor once: the lookup key as the id, and the capability names and variant ids it checked', () => {
  const local = createEngine(allCapabilities(), every({ profile: 'local', rollout: rolloutFlags({}) }));
  const hosting = deploymentOpen(allCapabilities(), every({ profile: 'hosting', rollout: rolloutFlags({}) }));
  const descriptorOf = (id) => OPERATIONS.find((o) => o.id === id);
  const rowOf = (engine, at) => engine.describe().operations[at];
  // Answers `first` for the first `honest` reads of holder[field], `later` after them; restores the member afterwards.
  const planting = (holder, field, honest, first, later, body) => {
    const own = Object.getOwnPropertyDescriptor(holder, field);
    const reads = { count: 0 };
    Object.defineProperty(holder, field, { get: () => (++reads.count <= honest ? first : later), enumerable: true, configurable: true });
    try { return body(reads); } finally { if (own) Object.defineProperty(holder, field, own); else delete holder[field]; }
  };
  const restoring = (op, field, body) => {
    const own = Object.getOwnPropertyDescriptor(op, field);
    try { return body(); } finally { Object.defineProperty(op, field, own); }
  };
  const before = clone(local.describe());

  // The id: the key, whatever the descriptor's `id` answers once the registry has held it to declare that key.
  const validate = descriptorOf('spec.validate');
  const validateAt = before.operations.findIndex((o) => o.id === 'spec.validate');
  planting(validate, 'id', 1, 'spec.validate', validate.input, (reads) => {
    const row = rowOf(local, validateAt);
    assert.ok(row.id === 'spec.validate' && row.id !== validate.input, `the id described: ${typeof row.id}`);
    assert.equal(reads.count, 1, 'the id was read once');
  });

  // The capabilities: those the registry read, though reading the summary (after them) puts the input schema in their place.
  const verify = descriptorOf('app.verify');
  const verifyAt = before.operations.findIndex((o) => o.id === 'app.verify');
  const capabilities = [...verify.capabilities];
  restoring(verify, 'capabilities', () => restoring(verify, 'summary', () => {
    Object.defineProperty(verify, 'summary', { get: () => { verify.capabilities = [verify.input]; return before.operations[verifyAt].summary; }, enumerable: true, configurable: true });
    const row = rowOf(local, verifyAt);
    assert.deepStrictEqual(row.capabilities, capabilities);
    assert.ok(!row.capabilities.includes(verify.input), 'a capability described is the registry\'s input schema');
  }));

  // A conditional capability: the name filtered against the host's is the name described, read once.
  const lint = descriptorOf('spec.lint');
  const lintAt = before.operations.findIndex((o) => o.id === 'spec.lint');
  const [conditional] = lint.conditionalCapabilities;
  restoring(lint, 'conditionalCapabilities', () => {
    const entry = { ...conditional };
    lint.conditionalCapabilities = [entry];
    planting(entry, 'capability', 2, conditional.capability, 42, (reads) => {
      const row = rowOf(local, lintAt);
      assert.deepStrictEqual(row.conditionalCapabilities.map((c) => c.capability), [conditional.capability]);
      assert.equal(reads.count, 1, 'the conditional capability was read once');
    });
  });

  // A hole: no name, so describe() throws rather than describe `undefined` — the registry refuses the list before anything filters it.
  restoring(verify, 'capabilities', () => {
    const holed = [...capabilities];
    holed.length += 1;
    verify.capabilities = holed;
    assert.throws(() => local.describe(), (error) => error instanceof TypeError && /'app\.verify': capabilities has no slot 2 of its own/.test(error.message));
  });

  // A list the record keeps is a genuine array it copied: an array-like in its place is refused, though the names it holds are valid
  // when first read and `mutates` (read after the record) changes them to a number and the registry's input schema.
  restoring(verify, 'capabilities', () => restoring(verify, 'mutates', () => {
    const mutates = verify.mutates;
    const like = { 0: capabilities[0], 1: capabilities[1], length: 2, [Symbol.iterator]: Array.prototype[Symbol.iterator] };
    verify.capabilities = like;
    Object.defineProperty(verify, 'mutates', { get: () => { like[0] = 42; like[1] = verify.input; return mutates; }, enumerable: true, configurable: true });
    assert.throws(() => local.describe(), (error) => error instanceof TypeError && /'app\.verify': capabilities must be a list \(an array\)/.test(error.message));
  }));

  // A slot is the list's own: a real array that lacks slot 0, which its prototype supplies, is refused rather than described.
  restoring(verify, 'capabilities', () => {
    const inherited = new Array(capabilities.length);
    capabilities.slice(1).forEach((name, at) => { inherited[at + 1] = name; });
    Object.setPrototypeOf(inherited, Object.create(Array.prototype, { 0: { value: capabilities[0] } }));
    verify.capabilities = inherited;
    assert.throws(() => local.describe(), (error) => error instanceof TypeError && /'app\.verify': capabilities has no slot 0 of its own/.test(error.message));
  });

  // A refused variant's id: the one the registry checked against the policy's list and the profile decided, read once.
  const refusedRow = hosting.describe().operations.find((o) => o.refusedVariants);
  assert.ok(refusedRow, 'a hosting description lists a refused variant (control)');
  const variantOp = descriptorOf(refusedRow.id);
  const variantId = refusedRow.refusedVariants[0].id;
  const variantAt = variantOp.variants.findIndex((v) => v.id === variantId);
  restoring(variantOp, 'variants', () => {
    const entry = { ...variantOp.variants[variantAt] };
    variantOp.variants = variantOp.variants.map((v, at) => (at === variantAt ? entry : v));
    planting(entry, 'id', 2, variantId, variantOp.input, (reads) => {
      const row = hosting.describe().operations.find((o) => o.id === refusedRow.id);
      assert.deepStrictEqual(row.refusedVariants.map((v) => v.id), refusedRow.refusedVariants.map((v) => v.id));
      assert.equal(reads.count, 1, 'the variant id was read once');
    });
  });

  // One row object in two slots is captured once: its id is read once, and both slots describe what that read answered — not the
  // first slot one variant and the second another.
  restoring(variantOp, 'variants', () => {
    const entry = { ...variantOp.variants[variantAt] };
    variantOp.variants = [entry, entry];
    const other = ['spec.lint.appDir', 'spec.render.envUrl'].find((id) => id !== variantId);
    planting(entry, 'id', 1, variantId, other, (reads) => {
      const row = hosting.describe().operations.find((o) => o.id === refusedRow.id);
      assert.deepStrictEqual(row.refusedVariants.map((v) => v.id), [variantId, variantId]);
      assert.equal(reads.count, 1, 'the row\'s id was read once, for both slots');
    });
  });
  assert.deepStrictEqual(local.describe(), before, 'the descriptors are restored');
});

// The host reads the caller's options by name, as an ordinary property read: an inherited profile or capability list is honoured, an
// own property it never names is never evaluated, and a port it does not supply is never looked at. Profile names are the closed
// list: the inherited name is read, and only 'local' is accepted (the Node host is the command line).
test('the Node host reads its options object as given: inherited policy is honoured, unread getters are never evaluated', () => {
  const { createNodeEngine } = require('../../../../../../plugins/model-apps/scripts/host/engine-node-host.js');
  const restricted = (own = {}, profile = 'local') => Object.assign(Object.create({ profile, capabilities: [] }), own);
  for (const options of [restricted(), restricted({ defaults: true, tokens: {} })]) {
    const description = createNodeEngine(options).describe();
    assert.strictEqual(description.profile.name, 'local');
    assert.deepStrictEqual(description.capabilities, []);
    assert.deepStrictEqual(description.operations.map((o) => o.id), ['spec.validate', 'spec.lint', 'spec.render', 'app.read', 'app.teardown.plan', 'dataverseOperation.list', 'entities.provision']);
  }
  for (const options of [restricted({}, 'hosting'), restricted({ defaults: true, tokens: {} }, 'maker')]) {
    assert.throws(() => createNodeEngine(options), (err) => err instanceof TypeError && /'local' profile only/.test(err.message));
  }
  assert.doesNotThrow(() => createNodeEngine({ defaults: false, get ignored() { throw new Error('unused'); } }));
  const environment = { get readAppAccess() { throw new Error('the environment port is not supplied'); } };
  assert.doesNotThrow(() => createNodeEngine({ defaults: true, capabilities: [], tokens: {}, environment }));
});

test('the catalogue rendered from the registry and a profile is deterministic, and pinned for local and hosting', () => {
  for (const name of ['local', 'hosting']) {
    const options = { rollout: rolloutFlags({}) };
    const first = renderCatalog(name, options);
    assert.strictEqual(renderCatalog(name, options), first);
    golden(`engine-catalog-${name}.md`, first);
  }
  assert.throws(() => renderCatalog(clone(PROFILES.local)), /registered profile/);
});

test('the catalogue tells an operation that writes into the caller\'s folder from one that changes nothing, apart from environment changes', () => {
  const local = createEngine({ legacy: {} }, every({ profile: 'local' })).describe();
  for (const op of local.operations) {
    // app.read changes no environment, but publishes the App Spec and its page tree into the folder the caller chose, replacing what is there.
    assert.equal(op.publishes, op.id === 'app.read', op.id);
    // solution.provision (it creates a solution), solution.addPage (it adds components to one), app.teardown (it deletes the app and
    // what it owns), data.fix (it writes existing rows), data.add (it inserts sample rows), dataverse.request (it sends the caller's
    // request, of any method) and solution.settings (its import imports a solution; its template writes one file the caller names, as
    // spec.writeDoc does) change the environment; none writes into a folder (data.fix keeps its plan and results as private records of
    // its own, not an output); connectionReference.create creates or updates a connection reference; entities.provision
    // creates tables, columns and rows; app.create creates an app; app.build applies an App Spec; page.upload creates and updates a page;
    // page.command places a page in an app, takes it out or deletes it; configuration.recover resolves or moves aside a workspace's
    // create receipt.
    assert.equal(op.mutates, ['app.build', 'app.teardown', 'data.fix', 'data.add', 'solution.provision', 'solution.addPage', 'dataverse.request', 'solution.settings', 'connectionReference.create', 'entities.provision', 'app.create', 'page.upload', 'page.command', 'configuration.recover'].includes(op.id), op.id);
  }
  const row = renderCatalog('local').split('\n').find((l) => l.startsWith('| `app.read`'));
  assert.match(row, /\| files in the output folder \|/, 'its catalogue row says what it changes');
  assert.doesNotMatch(renderCatalog('local').split('\n').find((l) => l.startsWith('| `spec.render`')), /files in the output folder/);
});

test('the Node host is the command line: it refuses the hosting profile, and nothing outside the closed list', () => {
  const { createNodeEngine } = require('../../../../../../plugins/model-apps/scripts/host/engine-node-host.js');
  for (const profile of ['hosting', 'cowork', '']) {
    assert.throws(() => createNodeEngine({ env: {}, profile }), (err) => err instanceof TypeError && /'local' profile only/.test(err.message), profile);
  }
  assert.doesNotThrow(() => createNodeEngine({ env: {} }));
});

test('the Node host declares exactly the capabilities it binds: its six by default, the ones asked for otherwise', () => {
  const { createNodeEngine, NODE_CAPABILITIES } = require('../../../../../../plugins/model-apps/scripts/host/engine-node-host.js');
  assert.deepEqual(Object.keys(NODE_CAPABILITIES), ['files', 'environment', 'external', 'browser', 'compiler', 'journal']);
  assert.deepEqual(createNodeEngine({ env: {} }).describe().capabilities, Object.keys(NODE_CAPABILITIES));
  assert.deepEqual(createNodeEngine({ env: {}, capabilities: ['environment', 'files', 'disk'] }).describe().capabilities, ['files', 'environment']);
  assert.deepEqual(createNodeEngine({ env: {}, capabilities: [] }).describe().capabilities, []);
});

test('the Node host encodes a CLI request as the plain data it stands for, and the plan options come back as the CLI built them', async () => {
  const { createNodeEngine, encodeRequest } = require('../../../../../../plugins/model-apps/scripts/host/engine-node-host.js');
  class Thing {}
  const thing = new Thing();
  const set = new Set(['x']);
  const map = new Map([['k', { value: 'v', gone: undefined }]]);
  const original = { op: 'app.plan', input: { a: undefined, options: { authorizedDestructive: set, configurationBindings: { environmentVariables: map } }, s: set, list: [1, set], thing } };
  const encoded = encodeRequest(original);
  assert.deepStrictEqual(encoded, { op: 'app.plan', input: { options: { authorizedDestructive: ['x'], configurationBindings: { environmentVariables: [['k', { value: 'v' }]] } }, s: set, list: [1, set], thing } });
  assert.strictEqual(encoded.input.thing, thing, 'a class instance is passed as it is, for the engine to refuse');
  assert.strictEqual(encoded.input.s, set, 'a Set where no plan option is is passed as it is, for the engine to refuse');
  assert.ok(original.input.s instanceof Set && 'a' in original.input, 'the request is left as it was');

  let seen;
  // The plan's phases are the test's (engine/tests/helpers/plan-files.js): `seen` is what they were handed.
  const engine = createNodeEngine({ env: {}, files: planFiles({ build: (command) => { seen = command; return { ok: true }; } }) });
  const options = {
    sampleData: undefined, livePlan: false, authorizedDestructive: new Set(['contoso_task']),
    commandStateApprovals: { rows: new Set(['r']), tables: new Set() },
    configurationBindings: { environmentVariables: new Map([['contoso_X', { value: '1' }]]), connectionReferences: new Map(), errors: [] },
  };
  const envelope = await engine.run({ op: 'app.plan', input: { spec: sample(), env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options } });
  assert.strictEqual(envelope.ok, true, envelope.error && envelope.error.message);
  assert.strictEqual(seen.opts.apply, false);
  assert.deepStrictEqual(seen.opts.authorizedDestructive, new Set(['contoso_task']));
  assert.deepStrictEqual(seen.opts.commandStateApprovals, { rows: new Set(['r']), tables: new Set() });
  assert.deepStrictEqual(seen.opts.configurationBindings.environmentVariables, new Map([['contoso_X', { value: '1' }]]));
  // The phases are handed every option by name (engine/build/plan-body.js): one the CLI was not given arrives undefined.
  assert.strictEqual(seen.opts.sampleData, undefined, 'an option the CLI was not given stays unset');
});

test('the Node host converts a Set or a Map only where a plan option rebuilds one: its positions are exactly those options', () => {
  const { ENCODED_POSITIONS } = require('../../../../../../plugins/model-apps/scripts/host/engine-node-host.js');
  const { PLAN_OPTIONS } = require('../../../../../../plugins/model-apps/engine/operations/app-plan.js');
  const rebuilt = Object.keys(PLAN_OPTIONS).filter((name) => PLAN_OPTIONS[name].rebuild);
  const named = [...new Set(ENCODED_POSITIONS.map((p) => { assert.deepEqual(p.path.slice(0, 2), ['input', 'options']); return p.path[2]; }))];
  assert.deepEqual(named.sort(), rebuilt.sort());
  for (const p of ENCODED_POSITIONS) assert.ok(['set', 'map'].includes(p.kind), JSON.stringify(p));
});

test('the Node host converts only what really is a collection: any other value at a plan option is passed on unchanged, and run() never throws', async () => {
  const { createNodeEngine, encodeRequest, ENCODED_POSITIONS } = require('../../../../../../plugins/model-apps/scripts/host/engine-node-host.js');
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  const hostileProto = new Proxy({}, { getPrototypeOf() { throw new Error('getPrototypeOf trap'); } });
  // Each value is what the position is NOT: an object that merely looks like a list, a collection of the other kind, a scalar, a
  // proxy whose very type check throws.
  const wrong = (kind) => [
    ['an empty object', {}], ['an array-like object', { length: 0 }], ['a string', 'x'], ['a number', 1],
    [kind === 'set' ? 'a Map' : 'a Set', kind === 'set' ? new Map() : new Set()],
    ['a revoked proxy', revoked.proxy], ['a proxy whose prototype read throws', hostileProto],
  ];
  const at = (path, value) => {
    const request = {};
    let node = request;
    path.slice(0, -1).forEach((key) => { node = node[key] = {}; });
    node[path[path.length - 1]] = value;
    return request;
  };
  let delegated = 0;
  const engine = createNodeEngine({ env: {}, files: planFiles({ build: () => { delegated += 1; return { ok: true }; } }) });
  for (const position of ENCODED_POSITIONS) {
    for (const [label, value] of wrong(position.kind)) {
      const name = position.path.join('.') + ' given ' + label;
      const encoded = encodeRequest(at(position.path, value));
      let leaf = encoded;
      for (const key of position.path) leaf = leaf[key];
      assert.strictEqual(leaf, value, name + ': passed on unchanged');
      const request = at(position.path, value);
      Object.assign(request, { op: 'app.plan' });
      Object.assign(request.input, { spec: sample(), env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w' });
      let pending;
      assert.doesNotThrow(() => { pending = engine.run(request); }, name);
      const envelope = await pending;
      assert.strictEqual(envelope.ok, false, name);
      assert.strictEqual(envelope.error.code, 'INVALID_INPUT', name + ': ' + envelope.error.code);
    }
    // What really is the collection, or a list of what it holds, is converted.
    const real = position.kind === 'set' ? new Set(['a']) : new Map([['a', { value: '1' }]]);
    const expected = position.kind === 'set' ? ['a'] : [['a', { value: '1' }]];
    for (const value of [real, expected.map((e) => (Array.isArray(e) ? [...e] : e))]) {
      let leaf = encodeRequest(at(position.path, value));
      for (const key of position.path) leaf = leaf[key];
      assert.deepStrictEqual(leaf, expected, position.path.join('.'));
    }
  }
  assert.equal(delegated, 0, 'no wrong shape reaches the build');
});

test('the Node host copies a request as data: an own __proto__ key stays an own key, any depth is copied, and no getter runs', async () => {
  const { createNodeEngine, encodeRequest } = require('../../../../../../plugins/model-apps/scripts/host/engine-node-host.js');
  const parsed = JSON.parse('{"__proto__":{"label":"fixture"},"x":1}');
  const encoded = encodeRequest({ op: 'spec.validate', input: { spec: parsed } });
  assert.ok(Object.prototype.hasOwnProperty.call(encoded.input.spec, '__proto__'), 'an own data property');
  assert.strictEqual(Object.getPrototypeOf(encoded.input.spec), Object.prototype, 'never assigned, so the prototype is untouched');
  assert.deepEqual(Object.getOwnPropertyDescriptor(encoded.input.spec, '__proto__').value, { label: 'fixture' });
  let deep = 'leaf';
  for (let i = 0; i < 20000; i += 1) deep = [deep];
  let depth = 0;
  for (let at = encodeRequest({ deep }).deep; Array.isArray(at); at = at[0]) depth += 1;
  assert.equal(depth, 20000, 'iterative: no depth overflows the stack');
  let reads = 0;
  const withGetter = { op: 'spec.validate', input: { spec: {} } };
  Object.defineProperty(withGetter.input.spec, 'pages', { enumerable: true, get: () => { reads += 1; return []; } });
  assert.strictEqual(encodeRequest(withGetter).input.spec, withGetter.input.spec, 'an object with an accessor is passed as it is, for the engine to refuse');
  assert.equal(reads, 0);
  // A list is its entries, as JSON carries it: a named key migrateAppSpec set on a spec that is a list is not part of it.
  const listSpec = Object.assign([1, 2], { schemaVersion: 2 });
  assert.deepStrictEqual(encodeRequest({ spec: listSpec }), { spec: [1, 2] });
  assert.deepStrictEqual(Object.keys(encodeRequest({ spec: [1, , 3] }).spec), ['0', '1', '2'], 'a hole is an undefined entry, for the engine to refuse');
  // Through the engine, a plan's build is handed the own key as the parsed file had it (an offline plan).
  let handed;
  const engine = createNodeEngine({ env: {}, files: planFiles({ build: ({ spec }) => { handed = spec; return { ok: true }; } }) });
  const spec = JSON.parse(`{"__proto__":{"label":"fixture"},"x":1,${JSON.stringify(planSpec()).slice(1)}`);
  const envelope = await engine.run({ op: 'app.plan', input: { spec, env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: { livePlan: false } } });
  assert.strictEqual(envelope.ok, true, envelope.error && envelope.error.message);
  assert.ok(Object.prototype.hasOwnProperty.call(handed, '__proto__'));
  assert.deepEqual(Object.getOwnPropertyDescriptor(handed, '__proto__').value, { label: 'fixture' });
});
