'use strict'; // @test area=engine-core layer=unit kind=behaviour
// Admission: what run() does with a request before an operation starts, and the one guarded boundary around everything it does.
//
//   - the request is copied ONCE, at the start, into an owned, frozen plain-data snapshot (support/clone.js); an accessor, a custom
//     prototype or a value that is not plain data is INVALID_INPUT, and an inherited property never counts. Shape, operation cell,
//     request policy, feature detection and the operation itself read only that snapshot;
//   - a local host may hand over an input it made itself and gave to no one else (`ownedInputs`): that input is checked the same
//     way and frozen in place instead of copied again, with the same refusals; the hosting profile refuses the option;
//   - the profile's operation cell is consulted before any feature is extracted;
//   - construction and admission read no property of the host's ports: capability presence comes from explicit, inert metadata
//     (`options.capabilities`, a list of names), and the token source, the redactor and the identity are read only once a request
//     has been admitted;
//   - under 'safe' nothing escapes: a throw anywhere from admission to settlement — the token source's identity, a redactor getter,
//     a result accessor — is a fixed, newly built envelope, and run() never rejects;
//   - full diagnostics are a local-host choice: `diagnostics: 'full'` with the hosting profile is refused when the engine is made.

const test = require('node:test');
const assert = require('node:assert/strict');
const { CAPABILITIES, CODES } = require('../../../../../plugins/model-apps/engine/index.js');
const { deploymentEngine, registeredEngine } = require('./helpers/registered-engine.js');
// Admission is proved through app.plan and app.verify, which the registered hosting profile has 'later' (engine/tests/hosted-scope.test.js
// pins that refusal): here `profile: 'hosting'` names that profile with those cells on, so every step after the operation cell is
// proved under hosting as a host gets it once they are open.
const createEngine = deploymentEngine();
const { nodeUrlFacts } = require('./helpers/node-url-facts.js');
const { memoryVerifyEnvironment } = require('./helpers/verify-environment.js');
const { planFiles } = require('./helpers/plan-files.js');

const deepFreeze = (value) => { if (value && typeof value === 'object') { Object.values(value).forEach(deepFreeze); Object.freeze(value); } return value; };

const ENV = 'https://contoso.crm.dynamics.com';
const spec = (over = {}) => ({
  solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' },
  app: { name: 'Task Tracker' },
  entities: [{ schemaName: 'contoso_task', displayName: 'Task', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
  ...over,
});
const plan = (s, extra = {}) => ({ op: 'app.plan', input: { spec: s, env: ENV, workspaceDir: 'w', options: {}, ...extra } });
// A spec verification accepts with one warning (an AutoNumber column with no format: app-verify.js VERIFY_LENIENCY), so a test can
// tell whether a verification started.
const warningSpec = () => {
  const s = spec();
  s.entities[0].columns = [{ schemaName: 'contoso_ref', displayName: 'Reference', type: 'AutoNumber' }];
  return s;
};

// Ports that answer: the plan's build phases record what they were handed (the spec among it), so a test can compare it with the
// one admitted.
function answeringPorts() {
  const seen = [];
  const files = planFiles({ build: (command) => { seen.push(command); return { ok: true, planned: true }; } });
  return { ports: { files, environment: {} }, seen };
}
// The engine services the command line gives (services.js), so an author runs as it does there.
const SERVICES = Object.freeze({ url: { parse: nodeUrlFacts }, facts: { pluginVersion: '2.25.0' } });
const engineOf = (ports, options = {}) => createEngine(ports, { profile: 'local', capabilities: [...CAPABILITIES], services: SERVICES, ...options });

test('the spec dispatched is the spec admitted: a changing accessor is refused, not read twice', async () => {
  for (const profile of ['local', 'hosting']) {
    const { ports, seen } = answeringPorts();
    let reads = 0;
    const input = { env: ENV, workspaceDir: 'w', options: {} };
    Object.defineProperty(input, 'spec', { enumerable: true, get: () => (reads++ === 0 ? spec() : spec({ pages: [{ key: 'home' }] })) });
    const envelope = await engineOf(ports, { profile }).run({ op: 'app.plan', input });
    assert.equal(envelope.ok, false, profile);
    assert.equal(envelope.error.code, CODES.INVALID_INPUT, profile);
    assert.equal(reads, 0, `${profile}: the accessor is never run`);
    assert.equal(seen.length, 0, `${profile}: nothing was dispatched`);
  }
});

test('the input budget is the profile\'s: local copies any depth within a budget no parsed file reaches, hosting refuses past its limits', async () => {
  const PROFILES = require('../../../../../plugins/model-apps/engine/profiles/index.js');
  assert.deepEqual(PROFILES.local.limits, { inputNodes: 2 ** 31, inputDepth: null });
  assert.deepEqual(PROFILES.hosting.limits, { inputNodes: 200000, inputDepth: 128 });
  let deep = 'leaf';
  for (let i = 0; i < 135; i += 1) deep = [deep];
  const wide = new Array(PROFILES.hosting.limits.inputNodes).fill(0);
  const validate = (s) => ({ op: 'spec.validate', input: { spec: s } });
  for (const [label, s, hosted] of [['135 levels deep', spec({ x: deep }), 'too-deep'], ['more values than the hosting budget', spec({ x: wide }), 'too-large']]) {
    const local = await engineOf(answeringPorts().ports).run(validate(s));
    assert.equal(local.ok, true, `local, ${label}: ${JSON.stringify(local.error)}`);
    const { ports, seen } = answeringPorts();
    const refused = await engineOf(ports, { profile: 'hosting' }).run(validate(s));
    assert.equal(refused.error && refused.error.code, CODES.INVALID_INPUT, `hosting, ${label}`);
    assert.equal(refused.error.details.findings[0].code, hosted, label);
    assert.deepEqual(refused.error.details.findings[0].path.slice(0, 3), ['input', 'spec', '*'], label);
    assert.equal(seen.length, 0, label);
  }
  // 135 levels are within the hosting budget's node count; only its depth limit refuses them.
  assert.equal((await engineOf(answeringPorts().ports, { profile: 'hosting' }).run(validate(spec({ x: [[['leaf']]] })))).ok, true);
});

// The exact edges of the hosting budget, as the copier counts them: the request's `input` is the value copied, so the wrapper
// counts too. Depth: input (1) › spec (2) › each of x's nested arrays (3…), a leaf adding none. Values: every object, array and
// leaf of input counts one. So the last input admitted and the first refused differ by one level, or by one value.
test('the hosting budget admits its last input and refuses the next: depth 128 and 200,000 values, counting the input wrapper', async () => {
  const PROFILES = require('../../../../../plugins/model-apps/engine/profiles/index.js');
  const { inputDepth, inputNodes } = PROFILES.hosting.limits;
  const values = (v) => (v !== null && typeof v === 'object' ? 1 + Object.values(v).reduce((n, child) => n + values(child), 0) : 1);
  const nested = (levels) => { let v = 'leaf'; for (let i = 0; i < levels; i += 1) v = [v]; return v; };
  const planOf = (x) => plan(spec({ x }));
  const wideBase = values(planOf([]).input);
  const cases = [
    ['depth', planOf(nested(inputDepth - 2)), planOf(nested(inputDepth - 1)), 'too-deep'],
    ['values', planOf(new Array(inputNodes - wideBase).fill(0)), planOf(new Array(inputNodes - wideBase + 1).fill(0)), 'too-large'],
  ];
  assert.equal(values(cases[1][1].input), inputNodes, 'the last admitted input holds exactly the budget');
  for (const [label, last, first, code] of cases) {
    const admitted = answeringPorts();
    const ok = await engineOf(admitted.ports, { profile: 'hosting' }).run(last);
    assert.equal(ok.ok, true, `${label}: the last input within the budget is admitted: ${JSON.stringify(ok.error)}`);
    assert.equal(admitted.seen.length, 1, `${label}: and dispatched`);
    const { ports, seen } = answeringPorts();
    const refused = await engineOf(ports, { profile: 'hosting' }).run(first);
    assert.equal(refused.error && refused.error.code, CODES.INVALID_INPUT, `${label}: one more is refused`);
    assert.equal(refused.error.details.findings[0].code, code, label);
    assert.equal(seen.length, 0, `${label}: a refusal touches no ports`);
  }
});

test('verify copies the admitted spec once for an injected environment, and hands a host-named read-only one the snapshot itself', async () => {
  const verifyOp = require('../../../../../plugins/model-apps/engine/operations/app-verify.js');
  const { migrateAppSpec } = require('../../../../../plugins/model-apps/engine/contract/app-spec.js');
  const { facts } = require('../../../../../plugins/model-apps/engine/services.js').readServices(SERVICES);
  const frozenSpec = deepFreeze({ ...spec(), schemaVersion: 2 });
  const admitted = Object.freeze({ spec: frozenSpec, env: ENV, specPath: 'app-spec.json', workspaceDir: 'w' });
  const copied = [];
  const copy = Object.assign((value) => { copied.push(value); return JSON.parse(JSON.stringify(value)); }, { owned: (answer) => answer });
  let handed;
  let handedPath;
  const ports = { environment: memoryVerifyEnvironment({ specFolder: (p) => { handedPath = p; return '.'; }, verifySpec: async (s) => { handed = s; return {}; } }) };
  await verifyOp.run({ input: admitted, ports, warn: () => {}, failure: () => null, CODES, copy, facts });
  assert.equal(copied.filter((v) => v === admitted.spec || (v && v.spec === admitted.spec)).length, 1, 'the spec is copied once');
  assert.deepEqual(handed, migrateAppSpec(spec()));
  assert.ok(!Object.isFrozen(handed) && !Object.isFrozen(handed.solution), 'the environment owns the spec it is handed');
  assert.equal(handedPath, 'app-spec.json');
  // The command line's own environment, named read-only by its host (engine/support/local-inputs.js) through the stock check beside it, is
  // handed the snapshot as it is.
  copied.length = 0;
  const named = Object.freeze({ ...facts, readOnlyPorts: Object.freeze(['environment.verifyDeployment']) });
  await verifyOp.run({ input: admitted, ports, warn: () => {}, failure: () => null, CODES, copy, facts: named });
  assert.equal(copied.filter((v) => v === admitted.spec).length, 0, 'the spec is not copied');
  assert.equal(handed, frozenSpec);
  assert.equal(handedPath, 'app-spec.json');
});

test('a delegate that writes into what it is handed succeeds, twice, and owns the piece of it it answers with — for each port that takes the spec', async () => {
  const writes = [];
  const write = (port, spec) => { writes.push([port, spec.wrote === undefined]); spec.wrote = port; spec.solution.wrote = port; return spec; };
  const ports = {
    environment: {
      ...memoryVerifyEnvironment({ verifySpec: async (s) => ({ app: write('verify', s).app }) }),
      readAppAccess: (envUrl, s) => { write('access', s); return { ok: true, roles: [] }; },
    },
    files: { appSourceFileErrors: (s) => { write('files', s); return []; } },
  };
  const engine = createEngine(ports, { profile: 'local', capabilities: [...CAPABILITIES], services: SERVICES });
  // A current (version 2) spec, which the migration hands on as it is.
  const current = () => ({ ...spec(), schemaVersion: 2 });
  const requests = [
    ['app.verify', { spec: current(), env: ENV, specPath: 'app-spec.json', workspaceDir: 'w' }],
    ['spec.render', { spec: current(), view: 'doc', envUrl: ENV }],
    ['spec.lint', { spec: current(), appDir: 'C:/work/app' }],
  ];
  for (const [op, input] of requests) {
    const first = await engine.run({ op, input: deepFreeze(JSON.parse(JSON.stringify(input))) });
    assert.equal(first.ok, true, `${op}: ${JSON.stringify(first.error)}`);
    const text = JSON.stringify(first.result);
    // The caller owns its answer: every object in it takes a write, and a later run answers the same.
    const writeAll = (value) => { if (value && typeof value === 'object') { Object.values(value).forEach(writeAll); value.callerWrote = true; } };
    writeAll(first.result);
    const again = await engine.run({ op, input });
    assert.equal(again.ok, true, `${op} again: ${JSON.stringify(again.error)}`);
    assert.equal(JSON.stringify(again.result), text, `${op}: a later run is unaffected`);
  }
  assert.deepEqual(writes, [['verify', true], ['verify', true], ['access', true], ['access', true], ['files', true], ['files', true]], 'each call wrote into a copy of its own');
});
test('an inherited section never counts, for admission or for the operation', async () => {
  const { ports, seen } = answeringPorts();
  const inherited = Object.create({ pages: [{ key: 'home' }] });
  Object.assign(inherited, spec());
  const envelope = await engineOf(ports, { profile: 'hosting' }).run(plan(inherited));
  assert.equal(envelope.error && envelope.error.code, CODES.INVALID_INPUT, 'a custom prototype is not plain data');
  assert.equal(seen.length, 0);
  // With a plain object, what the operation is handed is the admitted copy: no `pages` anywhere, own or inherited.
  const ok = await engineOf(ports, { profile: 'local' }).run(plan(spec()));
  assert.equal(ok.ok, true, JSON.stringify(ok.error));
  assert.equal(seen.length, 1);
  assert.equal('pages' in seen[0].spec, false);
});

test('values that are not plain data are refused as invalid input, under both profiles, before any port', async () => {
  const bad = [
    ['a Map', spec({ entities: new Map() })],
    ['a Date', spec({ app: new Date(0) })],
    ['a class instance', spec({ app: new (class App {})() })],
    ['a function', spec({ app: () => 1 })],
    ['bytes', spec({ app: new Uint8Array(2) })],
    ['a cycle', (() => { const s = spec(); s.app.self = s; return s; })()],
    ['undefined in a list', spec({ entities: [undefined] })],
  ];
  for (const profile of ['local', 'hosting']) {
    for (const [label, value] of bad) {
      const { ports, seen } = answeringPorts();
      const envelope = await engineOf(ports, { profile }).run(plan(value));
      assert.equal(envelope.error && envelope.error.code, CODES.INVALID_INPUT, `${profile} ${label}`);
      assert.equal(envelope.error.outcome, 'nothing', `${profile} ${label}`);
      assert.equal(seen.length, 0, `${profile} ${label}`);
    }
  }
});

test('the operation is handed a copy it may change, and changing it changes neither the caller nor a later run', async () => {
  const mutating = { files: planFiles({ build: ({ spec: s }) => { s.app.name = 'changed by the operation'; return { ok: true }; } }) };
  const original = spec();
  const envelope = await engineOf(mutating).run(plan(original, { options: { livePlan: false } }));
  assert.equal(envelope.ok, true, JSON.stringify(envelope.error));
  assert.equal(original.app.name, 'Task Tracker');
});

test('admission order: the operation name, then the input snapshot and its shape, then the operation cell, then any feature', async () => {
  // The operation's name is read first, as the request's own data property, and resolved: an unknown name is UNKNOWN_OPERATION
  // whatever its input holds — an accessor (never run) or a value that is not plain data.
  const input = { env: ENV, workspaceDir: 'w', options: {} };
  Object.defineProperty(input, 'spec', { enumerable: true, get() { assert.fail('the spec was read'); } });
  const unknown = await engineOf(answeringPorts().ports, { profile: 'hosting' }).run({ op: 'app.frobnicate', input });
  assert.equal(unknown.error.code, CODES.UNKNOWN_OPERATION, 'the name is resolved first, and no accessor is read');
  const dated = await engineOf(answeringPorts().ports, { profile: 'hosting' }).run({ op: 'app.frobnicate', input: { spec: new Date(0) } });
  assert.equal(dated.error.code, CODES.UNKNOWN_OPERATION, 'an unknown name wins over a bad input');
  const named = { input: { spec: spec() } };
  Object.defineProperty(named, 'op', { enumerable: true, get() { assert.fail('the op was read through an accessor'); } });
  assert.equal((await engineOf(answeringPorts().ports).run(named)).error.code, CODES.UNKNOWN_OPERATION, 'an op behind an accessor names nothing');
  // For a known operation the input is snapshotted and shape-checked before the operation cell: an operation the profile has off,
  // asked with an input of the wrong shape, is INVALID_INPUT.
  const { createEngineWithProfile } = require('../../../../../plugins/model-apps/engine/create-with-profile.js');
  const PROFILES = require('../../../../../plugins/model-apps/engine/profiles/index.js');
  const off = JSON.parse(JSON.stringify(PROFILES.hosting));
  off.operations['app.plan'] = 'off';
  off.reasons['app.plan'] = '[later] not offered here';
  const offEngine = createEngineWithProfile(answeringPorts().ports, off, { capabilities: [...CAPABILITIES] });
  const misshapen = await offEngine.run({ op: 'app.plan', input: { spec: spec(), env: ENV, workspaceDir: 'w', options: {}, extra: 1 } });
  assert.equal(misshapen.error.code, CODES.INVALID_INPUT, 'the shape is checked before the cell');
  const notPlain = await offEngine.run({ op: 'app.plan', input: { spec: new Date(0), env: ENV, workspaceDir: 'w', options: {} } });
  assert.equal(notPlain.error.code, CODES.INVALID_INPUT, 'the snapshot is taken before the cell');
  // The operation's own option schema is part of the shape: it too is checked before the cell.
  const badOption = await offEngine.run(plan(spec(), { options: { livePlan: 'no' } }));
  assert.equal(badOption.error.code, CODES.INVALID_INPUT, "the operation's options are checked before the cell");
  assert.deepEqual(badOption.error.details.findings, [{ code: 'wrong-type', path: ['options', 'livePlan'] }]);
  assert.equal((await offEngine.run(plan(spec()))).error.code, CODES.NOT_ENABLED_IN_PROFILE, 'a well-shaped input meets the cell');
  // The cell, and an operation variant's, come before any feature is extracted.
  const s = spec({ pages: [{ key: 'home' }] });
  const variant = await engineOf(answeringPorts().ports, { profile: 'hosting' }).run(plan(s, { changedOnly: true }));
  assert.equal(variant.error.code, CODES.NOT_ENABLED_IN_PROFILE);
  assert.equal(variant.error.details.variant, 'app.plan.changedOnly', 'the operation variant is refused before the pages feature');
});

test('the request is classified from its descriptors and its prototype: no Symbol.toStringTag is read, own or inherited', async () => {
  let reads = 0;
  const tag = { enumerable: false, configurable: true, get() { reads += 1; return 'Object'; } };
  const own = plan(spec());
  Object.defineProperty(own, Symbol.toStringTag, tag);
  const proto = {};
  Object.defineProperty(proto, Symbol.toStringTag, tag);
  const inherited = Object.assign(Object.create(proto), plan(spec()));
  const nested = Object.create(Object.create(null));
  Object.assign(nested, plan(spec()));
  for (const [label, request] of [['own', own], ['inherited', inherited], ['a null-prototype object as prototype', nested]]) {
    for (const profile of ['local', 'hosting']) {
      const { ports, seen } = answeringPorts();
      const envelope = await engineOf(ports, { profile }).run(request);
      assert.equal(envelope.error && envelope.error.code, CODES.INVALID_INPUT, label + ' ' + profile);
      assert.equal(seen.length, 0, label);
    }
  }
  assert.equal(reads, 0, 'the tag getter never ran');
  // A plain object, of this realm or with a null prototype, is admitted as before.
  const bare = Object.assign(Object.create(null), plan(spec()));
  assert.equal((await engineOf(answeringPorts().ports, { profile: 'hosting' }).run(bare)).ok, true);
  const vm = require('node:vm');
  const foreign = vm.runInNewContext('({})');
  Object.assign(foreign, plan(spec()));
  assert.equal((await engineOf(answeringPorts().ports, { profile: 'hosting' }).run(foreign)).ok, true, "another realm's plain object");
});

test('an array where the shape declares an object is invalid input, and reaches no delegate', async () => {
  for (const profile of ['local', 'hosting']) {
    const { ports, seen } = answeringPorts();
    const envelope = await engineOf(ports, { profile }).run(plan(spec(), { options: [] }));
    assert.equal(envelope.error && envelope.error.code, CODES.INVALID_INPUT, profile);
    assert.deepEqual(envelope.error.details.findings, [{ code: 'wrong-type', path: ['options'] }], profile);
    assert.equal(seen.length, 0, profile);
  }
  const full = await engineOf(answeringPorts().ports, { diagnostics: 'full' }).run(plan(spec(), { options: [] }));
  assert.match(full.error.message, /'options' must be an object, got array/);
});

test('a changed-only plan is a named later refusal under hosting, and runs under local', async () => {
  const hosted = await engineOf(answeringPorts().ports, { profile: 'hosting' }).run(plan(spec(), { changedOnly: true }));
  assert.equal(hosted.error.code, CODES.NOT_ENABLED_IN_PROFILE);
  assert.match(hosted.error.message, /'app\.plan\.changedOnly' is 'later' in the 'hosting' profile: \S/);
  assert.deepEqual(Object.keys(hosted.error.details).sort(), ['cell', 'operation', 'profile', 'reason', 'variant']);
  for (const changedOnly of [false, undefined]) {
    const ok = await engineOf(answeringPorts().ports, { profile: 'hosting' }).run(plan(spec(), changedOnly === undefined ? {} : { changedOnly }));
    assert.equal(ok.ok, true, JSON.stringify(ok.error));
  }
  // Under local it runs, and a changed-only plan's closing line names what --changed-only may still find.
  let text = '';
  const files = planFiles({ build: () => ({ ok: true, dryRun: true, planItems: [], appExists: true }), report: (s) => { text += s; } });
  const local = await engineOf({ files, environment: {} }, { profile: 'local' }).run(plan(spec(), { changedOnly: true, options: { nonInteractive: true } }));
  assert.equal(local.ok, true, JSON.stringify(local.error));
  assert.match(text, /will refuse unless --changed-only finds that only page content changed/);
});

// The authoring operations' two seams that follow a caller-named place — lint's app folder and the document's environment — are
// profile cells, so a hosting engine refuses them by name even when its host declares and binds both capabilities (a host may well
// supply `files` and `environment` for other operations). Under local the same engine shape reaches the host, as it always has.
test('lint with an app folder and the document with an environment are refused under hosting even when the host supplies both', async () => {
  const { createMemoryHost } = require('./helpers/memory-host.js');
  const host = createMemoryHost();
  const calls = [];
  const ports = {
    files: { appSourceFileErrors: () => { calls.push('files'); return []; } },
    environment: { readAppAccess: async () => { calls.push('environment'); return { roles: [] }; } },
  };
  const options = { capabilities: ['files', 'environment'], services: { url: host.ports.url, facts: { pluginVersion: '0.0.0-test' } } };
  const requests = [
    ['spec.lint.appDir', 'files', { op: 'spec.lint', input: { spec: spec(), appDir: 'app' } }],
    ['spec.render.envUrl', 'environment', { op: 'spec.render', input: { spec: spec(), view: 'doc', envUrl: ENV } }],
  ];
  for (const [variant, port, request] of requests) {
    const hosted = await createEngine(ports, { profile: 'hosting', ...options }).run(request);
    assert.equal(hosted.ok, false, variant);
    assert.equal(hosted.error.code, CODES.NOT_ENABLED_IN_PROFILE, `${variant}: ${hosted.error.message}`);
    assert.equal(hosted.error.details.variant, variant);
    assert.equal(hosted.error.details.cell, 'off');
    assert.deepEqual(calls, [], `${variant}: the ${port} port is never called under hosting`);
    // The same operation without the seam still runs under hosting.
    const { appDir, envUrl, ...plain } = request.input;
    const without = await createEngine(ports, { profile: 'hosting', ...options }).run({ op: request.op, input: plain });
    assert.equal(without.ok, true, `${request.op} without the seam: ${JSON.stringify(without.error)}`);
    assert.deepEqual(calls, []);
    const local = await createEngine(ports, { profile: 'local', ...options }).run(request);
    assert.equal(local.ok, true, `${variant} under local: ${JSON.stringify(local.error)}`);
    assert.deepEqual(calls, [port], `${variant}: local calls the ${port} port`);
    calls.length = 0;
  }
  host.assertDone();
});

test('the profile decides before any hook is read; the warning listener is read once, after admission; an author reads enabledKinds only where the profile refuses part of a spec', async () => {
  const services = { url: { parse: nodeUrlFacts }, facts: { pluginVersion: '2.25.0' } };
  const throwing = Object.defineProperties({}, {
    onWarning: { enumerable: true, get() { throw new Error('onWarning read'); } },
    enabledKinds: { enumerable: true, get() { throw new Error('enabledKinds read'); } },
  });
  const refusals = [
    ['spec.lint.appDir', { op: 'spec.lint', input: { spec: spec(), appDir: 'app' } }],
    ['spec.render.envUrl', { op: 'spec.render', input: { spec: spec(), view: 'doc', envUrl: ENV } }],
    ['app.plan.changedOnly', plan(spec(), { changedOnly: true })],
  ];
  for (const [variant, request] of refusals) {
    const envelope = await createEngine({}, { profile: 'hosting', capabilities: [...CAPABILITIES], services }).run(request, throwing);
    assert.equal(envelope.error.code, CODES.NOT_ENABLED_IN_PROFILE, `${variant}: ${JSON.stringify(envelope.error)}`);
    assert.equal(envelope.error.details.variant, variant);
  }
  // The whole admission precedes the listener, the method shapes of the declared ports included: a port bound without the method
  // the run would call is CAPABILITY_UNAVAILABLE, not the listener's throw answered as OPERATION_FAILED.
  const unbound = [
    ['files', { op: 'spec.lint', input: { spec: spec(), appDir: 'app' } }],
    ['environment', { op: 'spec.render', input: { spec: spec(), view: 'doc', envUrl: ENV } }],
  ];
  for (const [capability, request] of unbound) {
    for (const diagnostics of ['full', 'safe']) {
      const envelope = await createEngine({ [capability]: {} }, { profile: 'local', diagnostics, capabilities: [...CAPABILITIES], services }).run(request, throwing);
      assert.equal(envelope.ok, false, `${capability} ${diagnostics}`);
      assert.equal(envelope.error.code, CODES.CAPABILITY_UNAVAILABLE, `${capability} ${diagnostics}: ${JSON.stringify(envelope.error)}`);
    }
  }
  const reads = [];
  const counting = Object.defineProperties({}, {
    onWarning: { enumerable: true, get() { reads.push('onWarning'); return () => {}; } },
    enabledKinds: { enumerable: true, get() { reads.push('enabledKinds'); return ['table']; } },
  });
  const authors = [['spec.validate', { spec: spec() }], ['spec.lint', { spec: spec() }], ['spec.render', { spec: spec(), view: 'app' }], ['spec.render', { spec: spec(), view: 'form' }]];
  for (const [op, input] of authors) {
    for (const [profile, diagnostics] of [['local', 'full'], ['local', 'safe'], ['hosting', 'safe']]) {
      reads.length = 0;
      const envelope = await createEngine({}, { profile, diagnostics, services }).run({ op, input }, counting);
      assert.equal(envelope.ok, true, `${op} ${profile}/${diagnostics}: ${JSON.stringify(envelope.error)}`);
      // Under hosting the kinds a server enabled are part of what the author is told a build would be refused for
      // (engine/tests/unsupported-items.test.js); under local, which refuses nothing, they are never read.
      assert.deepEqual(reads, profile === 'hosting' ? ['enabledKinds', 'onWarning'] : ['onWarning'], `${op} ${profile}/${diagnostics}`);
    }
  }
});

test('an inline author does no credential work: no token source or identity is read, so one that throws fails nothing; the host\'s redactor, taken when the engine was made, is asked for its answer', async () => {
  const services = { url: { parse: nodeUrlFacts }, facts: { pluginVersion: '2.25.0' } };
  const authors = [['spec.validate', { spec: spec() }], ['spec.lint', { spec: spec() }], ['spec.render', { spec: spec(), view: 'app' }],
    ['spec.render', { spec: spec(), view: 'form' }], ['spec.render', { spec: spec(), view: 'doc' }]];
  for (const [op, input] of authors) {
    for (const [profile, diagnostics] of [['local', 'full'], ['local', 'safe'], ['hosting', 'safe']]) {
      const label = `${op} ${input.view || ''} ${profile}/${diagnostics}`;
      // Every port read throws and is logged: the token source, the implementation port and each capability — and the redactor,
      // after the one read that takes it as the engine is made (this host has none).
      const { ports, log } = instrumentedPorts();
      const envelope = await createEngine(ports, { profile, diagnostics, services, capabilities: [...CAPABILITIES, 'legacy'] }).run({ op, input });
      assert.equal(envelope.ok, true, `${label}: ${JSON.stringify(envelope.error)}`);
      assert.deepEqual(log, [], label);
      // A token source whose identity throws, handed over as a plain port.
      const identityThrows = { tokens: { read: () => ({ token: null }), now: () => 0, identity() { throw new Error('identity read'); } } };
      const answered = await createEngine(identityThrows, { profile, diagnostics, services }).run({ op, input });
      assert.equal(answered.ok, true, `${label}: ${JSON.stringify(answered.error)}`);
      // The redactor a host handed is asked for the answer of such a run too: one that throws withholds it — the engine's own
      // diagnostic, or the fixed envelope.
      const failing = createEngine({ redact() { throw new Error('redactor called'); } }, { profile, diagnostics, services }).run({ op, input });
      if (diagnostics === 'full') await assert.rejects(failing, (thrown) => thrown.code === 'REDACTOR_CONTRACT' && !/redactor called/.test(thrown.message), label);
      else assert.deepEqual([(await failing).ok, (await failing).error.code, (await failing).error.outcome], [false, CODES.OPERATION_FAILED, 'unknown'], label);
    }
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------
// No port touched. The outer ports object is a Proxy whose every trap fails the test, and each top-level member an accessor that
// does; only the accesses an accepted run makes once admitted are answered, and recorded. ONE read is the engine's when it is made:
// the host's redactor is taken then, once (`taken()` counts it, `answer.redact` is what it gets — none by default), so that no
// run, and no refusal, reads the ports for it. Any later read of it is a port touched like any other.

function instrumentedPorts({ answer = {} } = {}) {
  const log = [];
  const target = {};
  let taken = 0;
  for (const name of ['legacy', ...CAPABILITIES, 'tokens', 'redact']) {
    Object.defineProperty(target, name, {
      enumerable: true,
      get() {
        if (name === 'redact' && (taken += 1) === 1) return answer.redact;
        log.push(name);
        if (Object.prototype.hasOwnProperty.call(answer, name)) return answer[name];
        throw new Error(`port touched: ${name}`);
      },
    });
  }
  const fail = (trap) => () => { log.push(`trap:${trap}`); throw new Error(`ports touched: ${trap}`); };
  const ports = new Proxy(target, {
    get(t, key) {
      if (typeof key === 'string' && Object.prototype.hasOwnProperty.call(t, key)) return Reflect.get(t, key);
      log.push(`get:${String(key)}`);
      throw new Error(`ports touched: ${String(key)}`);
    },
    has: fail('has'),
    ownKeys: fail('ownKeys'),
    getOwnPropertyDescriptor: fail('getOwnPropertyDescriptor'),
    getPrototypeOf: fail('getPrototypeOf'),
    set: fail('set'),
    defineProperty: fail('defineProperty'),
    deleteProperty: fail('deleteProperty'),
  });
  return { ports, log, taken: () => taken };
}

// spec.render's cross-field rules are part of admission: an option the chosen view does not take is refused from the snapshot, before
// any port, binding, redactor or token is read — even when the doc view's environment capability is missing, which is checked later.
// The message is the command line's own wording under full diagnostics; under safe ones the finding.
test("spec.render's inapplicable options are refused in admission, with the command line's wording, before any read", async () => {
  const cases = [
    [{ view: 'app', spec: {}, envUrl: ENV }, 'envUrl', `'envUrl' applies to the doc view only`],
    [{ view: 'doc', entity: 'task', envUrl: ENV, spec: {} }, 'entity', `'entity' applies to the form view only`],
  ];
  for (const [input, path, wording] of cases) {
    for (const [profile, diagnostics, capabilities] of [['local', 'full', [...CAPABILITIES]], ['local', 'full', []], ['local', 'safe', []], ['hosting', 'safe', [...CAPABILITIES, 'legacy']], ['hosting', 'safe', []]]) {
      const label = `${JSON.stringify(input)} ${profile} ${diagnostics} ${capabilities.length}`;
      const { ports, log } = instrumentedPorts();
      const envelope = await createEngine(ports, { profile, capabilities, diagnostics }).run({ op: 'spec.render', input });
      assert.deepEqual(log, [], `${label}: nothing read`);
      assert.equal(envelope.ok, false, label);
      assert.equal(envelope.error.code, CODES.INVALID_INPUT, `${label}: ${JSON.stringify(envelope.error)}`);
      if (diagnostics === 'full') {
        assert.deepEqual(envelope.error, { code: CODES.INVALID_INPUT, message: wording, retry: false, outcome: 'nothing' }, label);
      } else {
        assert.equal(envelope.error.message, `invalid input for 'spec.render': not-applicable at ${path}`, label);
        assert.deepEqual(envelope.error.details.findings, [{ code: 'not-applicable', path: [path] }], label);
      }
    }
  }
});

test('making an engine reads no property of the ports but its redactor, once', () => {
  for (const profile of ['local', 'hosting']) {
    const { ports, log, taken } = instrumentedPorts();
    const engine = createEngine(ports, { profile, capabilities: [...CAPABILITIES, 'legacy'] });
    engine.describe();
    assert.deepEqual([log, taken()], [[], 1], profile);
  }
});

test('every kind of refusal reads no property of the ports', async () => {
  const keyless = spec({ solution: { publisherPrefix: 'contoso' } });
  const cases = [
    ['unknown operation', 'hosting', { op: 'app.frobnicate', input: {} }, CODES.UNKNOWN_OPERATION],
    ['not an object', 'hosting', 'app.plan', CODES.UNKNOWN_OPERATION],
    ['not plain data', 'hosting', plan(spec({ app: new Date(0) })), CODES.INVALID_INPUT],
    ['input shape', 'hosting', { op: 'spec.render', input: { view: 'map', spec: spec() } }, CODES.INVALID_INPUT],
    ['plan options', 'local', plan(spec(), { options: { apply: 'yes' } }), CODES.INVALID_INPUT],
    ['malformed section', 'hosting', plan(spec({ webResources: {} })), CODES.INVALID_INPUT],
    ['operation variant', 'hosting', plan(spec(), { changedOnly: true }), CODES.NOT_ENABLED_IN_PROFILE],
    ['feature cell', 'hosting', plan(spec({ pages: [{ key: 'home' }] })), CODES.NOT_ENABLED_IN_PROFILE],
    ['rollout flag', 'local', plan(spec({ forms: [{ entity: 'contoso_task', name: 'Main', reconcile: 'declared' }] })), CODES.FEATURE_DISABLED],
    ['request rule', 'hosting', plan(keyless), CODES.POLICY_REFUSED],
    ['capability', 'local', plan(spec()), CODES.CAPABILITY_UNAVAILABLE, []],
  ];
  for (const [label, profile, request, code, capabilities = [...CAPABILITIES, 'legacy']] of cases) {
    for (const diagnostics of profile === 'local' ? ['safe', 'full'] : ['safe']) {
      const { ports, log } = instrumentedPorts();
      const envelope = await createEngine(ports, { profile, capabilities, diagnostics }).run(request, { enabledKinds: undefined });
      assert.equal(envelope.error && envelope.error.code, code, `${label} ${diagnostics}: ${JSON.stringify(envelope.error)}`);
      assert.deepEqual(log, [], `${label} ${diagnostics}`);
    }
  }
});

test('an accepted run reads only the bindings it declared, and the token source only when it does credential work', async () => {
  const started = [];
  const files = planFiles({ build: () => { started.push('build'); return { ok: true }; } });
  const { ports, log } = instrumentedPorts({ answer: { files, redact: undefined, tokens: undefined } });
  const engine = createEngine(ports, { profile: 'hosting', capabilities: [...CAPABILITIES], services: SERVICES });
  const envelope = await engine.run(plan(spec(), { options: { livePlan: false } }));
  assert.equal(envelope.ok, true, JSON.stringify(envelope.error));
  assert.deepEqual(started, ['build'], 'the operation started');
  // An offline plan hands no token to any port, so it does not read the token source: only its one binding. (The redactor its
  // answer is read with was taken when the engine was made.)
  assert.deepEqual(log, ['files'], `a plan reads its binding and nothing else: ${log.join(', ')}`);
  // An operation that declares no port reads none: neither a capability, the legacy port, nor the token source.
  const native = instrumentedPorts({ answer: { redact: undefined, tokens: undefined } });
  const validated = await createEngine(native.ports, { profile: 'hosting', capabilities: [...CAPABILITIES], services: SERVICES }).run({ op: 'spec.validate', input: { spec: spec() } });
  assert.equal(validated.ok, true, JSON.stringify(validated.error));
  assert.deepEqual(native.log, [], `spec.validate reads no port: ${native.log.join(', ')}`);
});

test('capability metadata is a closed list of names, checked when the engine is made', () => {
  for (const capabilities of ['files', ['files', 'disk'], [1], { files: true }, null]) {
    assert.throws(() => createEngine({}, { profile: 'local', capabilities }), (err) => err instanceof TypeError && /capabilities/.test(err.message), JSON.stringify(capabilities));
  }
  const described = createEngine({}, { profile: 'local', capabilities: ['files', 'files'] }).describe();
  assert.deepEqual(described.capabilities, ['files']);
  assert.deepEqual(createEngine({}, { profile: 'local' }).describe().capabilities, [], 'no metadata: no capability');
  // Presence in the ports object is not what the engine looks at.
  assert.deepEqual(createEngine({ files: {}, environment: {} }, { profile: 'local' }).describe().capabilities, []);
});

test('a capability declared but not bound is CAPABILITY_UNAVAILABLE once admitted, before the operation starts', async () => {
  const started = [];
  // A verification that starts warns at once (its spec has a warning), so a warning is the mark that it was dispatched.
  const verify = { op: 'app.verify', input: { spec: warningSpec(), env: 'https://contoso.crm.dynamics.com', specPath: 'app-spec.json', workspaceDir: '.maker-workspace' } };
  const onWarning = () => started.push('warn');
  const cases = [
    ['offline plan, no files port', plan(spec(), { options: { livePlan: false } }), {}, 'files'],
    ['verify, no environment port', verify, { files: {} }, 'environment'],
    ['verify, environment bound to null', verify, { files: {}, environment: null }, 'environment'],
    ['live plan, environment a number', plan(spec()), { files: planFiles(), environment: 1 }, 'environment'],
  ];
  for (const [label, request, ports, capability] of cases) {
    for (const diagnostics of ['safe', 'full']) {
      started.length = 0;
      const envelope = await createEngine(ports, { profile: 'local', capabilities: [...CAPABILITIES], diagnostics, services: SERVICES }).run(request, { onWarning });
      assert.equal(envelope.ok, false, label);
      assert.equal(envelope.error.code, CODES.CAPABILITY_UNAVAILABLE, `${label} ${diagnostics}: ${JSON.stringify(envelope.error)}`);
      assert.equal(envelope.error.details.capability, capability, label);
      assert.equal(envelope.error.outcome, 'nothing', label);
      assert.deepEqual(started, [], `${label}: nothing dispatched`);
      assert.deepEqual(envelope.warnings, [], `${label}: nothing warned`);
    }
  }
  // Bound, the same requests reach their operation.
  const files = planFiles({ build: () => { started.push('build'); return { ok: true }; } });
  const bound = await createEngine({ files }, { profile: 'local', capabilities: ['files'], services: SERVICES }).run(plan(spec(), { options: { livePlan: false } }));
  assert.equal(bound.ok, true, JSON.stringify(bound.error));
  assert.ok(started.includes('build'));
  started.length = 0;
  const environment = memoryVerifyEnvironment();
  const verified = await createEngine({ files: {}, environment }, { profile: 'local', capabilities: [...CAPABILITIES], diagnostics: 'full', services: SERVICES }).run(verify, { onWarning });
  assert.equal(verified.ok, true, JSON.stringify(verified.error));
  assert.deepEqual(started, ['warn'], 'a verification that starts warns');
});

test('the binding checked is the binding dispatched: each capability port, and each method the operation calls on it, is read once', async () => {
  // A verification that starts warns at once (its spec has a warning), so a warning is the mark that it was dispatched.
  const verify = { op: 'app.verify', input: { spec: warningSpec(), env: 'https://contoso.crm.dynamics.com', specPath: 'app-spec.json', workspaceDir: '.maker-workspace' } };
  const render = { op: 'spec.render', input: { spec: spec(), view: 'doc', envUrl: 'https://contoso.crm.dynamics.com' } };
  const legacy = { validateAppSpec: () => ({ errors: [], warnings: [] }), renderAppSpecDoc: () => '# doc', designGaps: () => [] };
  const engineOptions = (diagnostics) => ({ profile: 'local', capabilities: [...CAPABILITIES], diagnostics, services: SERVICES });
  const verifier = { ...memoryVerifyEnvironment(), readAppAccess: async () => ({ ok: true }) };
  for (const diagnostics of ['safe', 'full']) {
    // A port whose getter answers the verifier the first time and nothing the second: read once, so the run is the first answer's.
    let portReads = 0;
    const flaky = { legacy, files: {} };
    Object.defineProperty(flaky, 'environment', { enumerable: true, get: () => (portReads++ === 0 ? verifier : undefined) });
    const pinned = await createEngine(flaky, engineOptions(diagnostics)).run(verify);
    assert.equal(pinned.ok, true, diagnostics + ' ' + JSON.stringify(pinned.error));
    assert.equal(portReads, 1, 'the port is read once');
    // A method whose getter answers differently the second time: read once too.
    let methodReads = 0;
    let calls = 0;
    const { verifySpec: _unused, ...members } = memoryVerifyEnvironment();
    const environment = { ...members };
    Object.defineProperty(environment, 'verifySpec', { enumerable: true, get: () => (methodReads++ === 0 ? function verifySpec() { calls += 1; assert.equal(this, environment, 'called on its port'); return { ok: true, checks: [] }; } : undefined) });
    const method = await createEngine({ legacy, files: {}, environment }, engineOptions(diagnostics)).run(verify);
    assert.equal(method.ok, true, diagnostics + ' ' + JSON.stringify(method.error));
    assert.deepEqual([methodReads, calls], [1, 1]);
    // A port bound but without the method an operation calls is unavailable before dispatch, not a late OPERATION_FAILED.
    for (const [label, request, port, started] of [
      ['verify, {}', verify, {}, 'warn'],
      ['verify, a method that is not a function', verify, { ...memoryVerifyEnvironment(), verifySpec: 'yes' }, 'warn'],
      ['render doc, {}', render, {}, 'renderAppSpecDoc'],
    ]) {
      const seen = [];
      const watched = Object.fromEntries(Object.entries(legacy).map(([k, fn]) => [k, (...args) => { seen.push(k); return fn(...args); }]));
      const envelope = await createEngine({ legacy: watched, files: {}, environment: port }, engineOptions(diagnostics)).run(request, { onWarning: () => seen.push('warn') });
      assert.equal(envelope.error && envelope.error.code, CODES.CAPABILITY_UNAVAILABLE, label + ' ' + diagnostics + ' ' + JSON.stringify(envelope.error));
      assert.equal(envelope.error.details.capability, 'environment', label);
      assert.equal(envelope.error.outcome, 'nothing', label);
      assert.ok(!seen.includes(started), label + ': nothing dispatched');
      assert.deepEqual(envelope.warnings, [], label + ': nothing warned');
    }
  }
  // A plan calls its files port's members, so a files port without one of them is unavailable before the plan starts.
  const { report: _report, ...withoutReport } = planFiles({ build: () => assert.fail('a plan without its report member was dispatched') });
  const lacking = await createEngine({ files: withoutReport }, { profile: 'hosting', capabilities: ['files'], services: SERVICES }).run(plan(spec(), { options: { livePlan: false } }));
  assert.equal(lacking.error && lacking.error.code, CODES.CAPABILITY_UNAVAILABLE, JSON.stringify(lacking.error));
  assert.deepEqual(lacking.error.details, { operation: 'app.plan', capability: 'files' });
  const whole = await createEngine({ files: planFiles() }, { profile: 'local', capabilities: ['files'], services: SERVICES }).run(plan(spec(), { options: { livePlan: false } }));
  assert.equal(whole.ok, true, JSON.stringify(whole.error));
});

// The legacy port an operation that delegates is handed holds the members it declares (op.legacy) and nothing more, so the
// crossings ratchet, which records those declarations, sees all an operation can reach. Each member is read where the operation
// reaches it, as when the operation read the host's port itself, and still called on the host's own object.
test('an operation that delegates is handed only the legacy members it declares, each read when reached and called on the host object', async () => {
  const { pinLegacy } = require('../../../../../plugins/model-apps/engine/bindings.js');
  const reads = [];
  const host = { tag: 'host', planBuild(s) { return { s, self: this.tag }; }, notCallable: 'not callable', undeclared: () => 'undeclared' };
  const watched = new Proxy(host, { get: (target, key) => { reads.push(key); return target[key]; } });
  const pinned = pinLegacy(watched, ['planBuild', 'notCallable', 'absent']);
  assert.deepEqual(reads, [], 'pinning reads no member');
  assert.deepEqual(Object.keys(pinned), ['planBuild', 'notCallable', 'absent']);
  assert.ok(Object.isFrozen(pinned));
  assert.equal(pinned.undeclared, undefined, 'a member the operation does not declare is not there');
  assert.deepEqual(pinned.planBuild(1), { s: 1, self: 'host' });
  assert.equal(pinned.notCallable, 'not callable');
  assert.deepEqual(reads, ['planBuild', 'tag', 'notCallable'], 'read when reached; `this.tag` is the method reading its own object');
  for (const port of [undefined, null, 1]) assert.equal(pinLegacy(port, ['planBuild']), port);
  // Through the binding, for a descriptor that delegates (no registered operation does now): the command line's lazy binding reads
  // no member until the operation reaches it, and then only the one it declared, on the host's object.
  const { pinPorts } = require('../../../../../plugins/model-apps/engine/bindings.js');
  const delegating = { ...require('../../../../../plugins/model-apps/engine/operations/app-verify.js'), legacy: ['planBuild'] };
  const verifyInput = { spec: spec(), env: ENV, specPath: 'app-spec.json', workspaceDir: 'w' };
  const seen = [];
  const legacy = new Proxy({ planBuild: () => ({ ok: true }), migrateAppSpec: (s) => s, validateAppSpec: () => ({}) }, { get: (t, k) => { seen.push(k); return t[k]; } });
  const lazy = pinPorts({ legacy, files: {}, environment: memoryVerifyEnvironment() }, delegating, verifyInput, false);
  assert.equal(lazy.refusal, undefined, JSON.stringify(lazy.refusal));
  assert.deepEqual(seen, [], 'the lazy binding reads no member');
  assert.deepEqual(lazy.ports.legacy.planBuild(), { ok: true });
  assert.deepEqual(seen, ['planBuild']);
  // A member that fails is read where it is reached, once, and its own throw is the answer.
  const order = [];
  const failing = {};
  Object.defineProperty(failing, 'planBuild', { enumerable: true, get() { order.push('planBuild'); return () => { throw new Error('planning failed'); }; } });
  const late = pinPorts({ legacy: failing, files: {}, environment: memoryVerifyEnvironment() }, delegating, verifyInput, false);
  assert.deepEqual(order, [], 'binding reads no member');
  assert.throws(() => late.ports.legacy.planBuild(), /planning failed/);
  assert.deepEqual(order, ['planBuild']);
});

// No registered operation declares a legacy member now, so a descriptor that declares two is made here, from app.plan's own, and handed
// to the binding as the engine hands it: the binding's loop over op.legacy must still read, check and hand on every member it lists.
test('an operation that declares two legacy members is handed those two only, and is refused when one of them is not bound', () => {
  const { pinPorts } = require('../../../../../plugins/model-apps/engine/bindings.js');
  const OPERATIONS = require('../../../../../plugins/model-apps/engine/operations/registry.js').allOperations();
  const two = { ...OPERATIONS.find((o) => o.id === 'app.plan'), legacy: ['planBuild', 'planOther'] };
  const input = plan(spec(), { options: { livePlan: false } }).input;
  const watched = (host, reads) => new Proxy(host, { get: (t, k) => { reads.push(k); return t[k]; } });
  const host = { tag: 'host', planBuild() { return `build ${this.tag}`; }, planOther() { return `other ${this.tag}`; }, undeclared: () => 'undeclared' };
  // Hosted (members checked at binding): each declared member read once, in order, and nothing else.
  const reads = [];
  const bound = pinPorts({ legacy: watched(host, reads), files: planFiles() }, two, input, true);
  assert.equal(bound.refusal, undefined, JSON.stringify(bound.refusal));
  assert.deepEqual(Object.keys(bound.ports.legacy), ['planBuild', 'planOther']);
  assert.deepEqual(reads, ['planBuild', 'planOther']);
  assert.deepEqual([bound.ports.legacy.planBuild(), bound.ports.legacy.planOther()], ['build host', 'other host'], 'called on the host object');
  assert.equal(bound.ports.legacy.undeclared, undefined);
  // One member bound, the other not: refused as the legacy capability, naming the missing member — whichever of the two it is.
  for (const [present, missing] of [['planBuild', 'planOther'], ['planOther', 'planBuild']]) {
    const half = pinPorts({ legacy: { [present]: () => 'ran' }, files: planFiles() }, two, input, true);
    assert.equal(half.refusal && half.refusal.code, CODES.CAPABILITY_UNAVAILABLE, `${missing} unbound`);
    assert.deepEqual(half.refusal.details, { operation: 'app.plan', capability: 'legacy' });
    assert.match(half.refusal.message, new RegExp(`without a ${missing} function`));
  }
  // Every member throws when read: both are read, the first throw is the one kept, and it is not taken for an unbound member.
  const thrownReads = [];
  const throwing = new Proxy({}, { get: (_, k) => { thrownReads.push(k); throw new Error(`${String(k)} unavailable`); } });
  const failed = pinPorts({ legacy: throwing, files: planFiles() }, two, input, true);
  assert.equal(failed.refusal, undefined);
  assert.equal(failed.thrown.cause.message, 'planBuild unavailable');
  assert.deepEqual(thrownReads, ['planBuild', 'planOther']);
  // The command line keeps its lazy members: a missing one is not refused at binding, and both are still the only ones handed on.
  const lazy = pinPorts({ legacy: { planBuild: () => 'ran' }, files: planFiles() }, two, input, false);
  assert.equal(lazy.refusal, undefined);
  assert.deepEqual(Object.keys(lazy.ports.legacy), ['planBuild', 'planOther']);
  assert.equal(lazy.ports.legacy.planOther, undefined);
});

// A binding whose lookup THROWS is not a missing capability: the binding was there and failed. Its own exception settles through the
// operation's usual failure path, as on the base (681084ee), where the operation read the port itself: under 'full' the thrown text
// and the very error as `cause`, under 'safe' the fixed envelope. Each binding is still read once, and nothing is dispatched.
test('a binding whose lookup throws keeps its own error: the implementation port, a capability port and a method, on both modes', async () => {
  const verify = { op: 'app.verify', input: { spec: spec(), env: ENV, specPath: 'app-spec.json', workspaceDir: '.maker-workspace' } };
  const offlinePlan = plan(spec(), { options: { livePlan: false } });
  const throwing = (target, key, boom, counter) => Object.defineProperty(target, key, { enumerable: true, get() { counter.reads += 1; throw boom; } });
  const cases = [
    ["the plan's files port", offlinePlan, (boom, counter) => throwing({ environment: {} }, 'files', boom, counter)],
    ['a capability port', verify, (boom, counter) => throwing({ files: {} }, 'environment', boom, counter)],
    ['a capability method', verify, (boom, counter) => { const { verifySpec: _unused, ...members } = memoryVerifyEnvironment(); return { files: {}, environment: throwing(members, 'verifySpec', boom, counter) }; }],
  ];
  for (const [label, request, portsOf] of cases) {
    for (const diagnostics of ['full', 'safe']) {
      const boom = new Error('implementation adapter unavailable');
      const counter = { reads: 0 };
      const envelope = await createEngine(portsOf(boom, counter), { profile: 'local', capabilities: [...CAPABILITIES], diagnostics, services: SERVICES }).run(request);
      assert.equal(envelope.ok, false, label);
      assert.equal(envelope.error.code, CODES.OPERATION_FAILED, `${label} ${diagnostics}: ${JSON.stringify(envelope.error)}`);
      assert.equal(envelope.error.outcome, 'nothing', label);
      assert.equal(counter.reads, 1, `${label}: read once`);
      if (diagnostics === 'full') {
        assert.equal(envelope.error.message, 'implementation adapter unavailable', label);
        // The public entry: the thrown text, read; what was thrown is not handed back to a host that embeds the engine.
        assert.equal(Object.getOwnPropertyDescriptor(envelope.error, 'cause'), undefined, `${label}: the thrown value is not handed back`);
      } else {
        assert.equal(envelope.error.message, `operation '${request.op}' failed; it changed nothing`, label);
        assert.ok(!('cause' in envelope.error), label);
        assert.ok(!JSON.stringify(envelope).includes('adapter'), label);
      }
    }
  }
  // An operation that lists no legacy member never reads that port, so a throwing one cannot fail it.
  for (const request of [{ op: 'spec.validate', input: { spec: spec() } }, { op: 'spec.lint', input: { spec: spec() } }, { op: 'spec.render', input: { spec: spec(), view: 'app' } }]) {
    const counter = { reads: 0 };
    const envelope = await createEngine(throwing({}, 'legacy', new Error('implementation adapter unavailable'), counter), { profile: 'local', services: SERVICES }).run(request);
    assert.equal(envelope.ok, true, `${request.op}: ${JSON.stringify(envelope.error)}`);
    assert.equal(counter.reads, 0, `${request.op}: the legacy port is never read`);
  }
});

// ---------------------------------------------------------------------------------------------------------------------------------
// The guarded boundary.

const FAILED_SAFE = (envelope, label) => {
  assert.equal(envelope.ok, false, label);
  assert.equal(envelope.error.code, CODES.OPERATION_FAILED, label);
  assert.equal(typeof envelope.error.message, 'string', label);
  assert.ok(!/contoso|secret|Bearer/.test(JSON.stringify(envelope)), `${label}: ${JSON.stringify(envelope)}`);
  assert.ok(!('cause' in envelope.error), label);
};

test("under 'safe', a throw from the token source's identity, the redactor, or a result accessor is a fixed envelope, never a rejection", async () => {
  const secret = new Error(`identity at ${ENV}: Bearer secret-token-value-0123456789`);
  // The credential cases need a run that does credential work: a verification, whose tokens go to the environment's port.
  let verified = 0;
  const verifying = () => ({
    files: {},
    environment: memoryVerifyEnvironment({ verifySpec: async () => { verified += 1; return { ok: true, checks: [] }; } }),
  });
  const verify = { request: { op: 'app.verify', input: { spec: spec(), env: ENV, specPath: 'app-spec.json', workspaceDir: 'w' } }, capabilities: ['environment', 'files'] };
  // The result accessor needs an answer the engine did not build itself: the plan's build phases (an offline plan reads files only).
  const offline = { request: plan(spec(), { options: { livePlan: false } }), capabilities: ['files'] };
  const cases = [
    ['identity()', { ...verifying(), tokens: { read: () => ({ token: null }), now: () => 0, identity() { throw secret; } } }, verify],
    ['a tokens getter', Object.defineProperty(verifying(), 'tokens', { enumerable: true, get() { throw secret; } }), verify],
    ['a result accessor', { files: planFiles({ build: () => Object.defineProperty({}, 'ok', { enumerable: true, get() { throw secret; } }) }) }, offline],
  ];
  for (const [label, ports, { request, capabilities }] of cases) {
    let envelope;
    await assert.doesNotReject(async () => { envelope = await createEngine(ports, { profile: 'hosting', capabilities, services: SERVICES }).run(request); }, label);
    FAILED_SAFE(envelope, label);
  }
  assert.equal(verified, 0, 'no verification whose credentials failed was dispatched');
  // The redactor is taken when the engine is made, so a getter of it that throws fails the making — the host's own error, before
  // any run exists — and never a run.
  assert.throws(() => createEngine(Object.defineProperty(verifying(), 'redact', { enumerable: true, get() { throw secret; } }), { profile: 'hosting', capabilities: verify.capabilities, services: SERVICES }), (thrown) => thrown === secret);
  // A redactor that throws while the answer is scrubbed (a token was obtained, so it is called). Reading roles from a named
  // environment is a local-only variant of the doc view, so this case runs under local — still with safe diagnostics.
  const token = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.secret';
  const tokens = { read: () => ({ token, expiresOn: null }), now: () => 0, identity: () => 'maker' };
  const reading = {
    tokens,
    redact() { throw secret; },
    environment: { readAppAccess: async (url, s, { tokens: t }) => { await t.get(url); return { roles: [] }; } },
  };
  const envelope = await createEngine(reading, { profile: 'local', capabilities: ['environment'] })
    .run({ op: 'spec.render', input: { view: 'doc', spec: spec(), envUrl: ENV } });
  FAILED_SAFE(envelope, 'a throwing redactor');
});

test('a failed token initialization fails that run with nothing dispatched, and is tried again on the next: it never becomes optional', async () => {
  let reads = 0;
  let dispatched = 0;
  // A verification, whose tokens go to the environment's port: its delegate counts the dispatches.
  const environment = memoryVerifyEnvironment({ openClient: (env, auth) => { dispatched += 1; return { env, auth }; } });
  const options = { profile: 'hosting', capabilities: ['environment', 'files'], services: SERVICES };
  const verify = () => ({ op: 'app.verify', input: { spec: spec(), env: ENV, specPath: 'app-spec.json', workspaceDir: 'w' } });
  const ports = Object.defineProperty({ files: {}, environment }, 'tokens', { enumerable: true, get() { reads += 1; throw new Error('the token source is broken'); } });
  const engine = createEngine(ports, options);
  for (const attempt of [1, 2]) {
    const envelope = await engine.run(verify());
    FAILED_SAFE(envelope, `run ${attempt}`);
    assert.equal(reads, attempt, `run ${attempt}: the source is read again`);
    assert.equal(dispatched, 0, `run ${attempt}: nothing was dispatched`);
  }
  // A source that comes good is then used; a source that is intentionally absent stays optional, as before.
  let healthy = false;
  const recovering = Object.defineProperty({ files: {}, environment }, 'tokens', {
    enumerable: true,
    get() { if (!healthy) throw new Error('not yet'); return { read: () => ({ token: null }), now: () => 0, identity: () => 'maker' }; },
  });
  const later = createEngine(recovering, options);
  assert.equal((await later.run(verify())).ok, false);
  healthy = true;
  assert.equal((await later.run(verify())).ok, true);
  assert.equal((await createEngine({ files: {}, environment }, options).run(verify())).ok, true);
});

test('a failed token initialization leaves nothing half-made: the next healthy run reads a fresh source, once, and keeps it', async () => {
  let dispatched = 0;
  // A verification, whose tokens go to the environment's port: its delegate counts the dispatches.
  const environment = memoryVerifyEnvironment({ openClient: (env, auth) => { dispatched += 1; return { env, auth }; } });
  // Each read of ports.tokens answers the next stage: a getter that throws; a source whose cache cannot be made (its
  // refreshBeforeMs getter throws, after its read and clock were taken); then a healthy source.
  const stages = [];
  let healthyRefreshReads = 0;
  const halfMade = { read: () => ({ token: null }), now: () => 0, identity: () => 'maker', get refreshBeforeMs() { throw new Error('not yet'); } };
  const healthy = { read: () => ({ token: null }), now: () => 0, identity: () => 'maker', get refreshBeforeMs() { healthyRefreshReads += 1; return 1000; } };
  const answers = [() => { throw new Error('the token source is broken'); }, () => halfMade, () => healthy];
  const ports = Object.defineProperty({ files: {}, environment }, 'tokens', {
    enumerable: true,
    get() { stages.push(stages.length); return answers[Math.min(stages.length - 1, answers.length - 1)](); },
  });
  const engine = createEngine(ports, { profile: 'hosting', capabilities: ['environment', 'files'], services: SERVICES });
  const run = () => engine.run({ op: 'app.verify', input: { spec: spec(), env: ENV, specPath: 'app-spec.json', workspaceDir: 'w' } });
  FAILED_SAFE(await run(), 'the getter throws');
  FAILED_SAFE(await run(), 'the cache cannot be made');
  assert.equal(dispatched, 0, 'neither failed attempt dispatched');
  assert.equal(stages.length, 2, 'each failed attempt read the source afresh');
  assert.equal((await run()).ok, true, 'the healthy source is used');
  assert.equal(stages.length, 3, 'the healthy run read the source once more, not reusing anything from the failed attempt');
  assert.equal(healthyRefreshReads, 1, 'the cache was made from the fresh source, once');
  assert.equal((await run()).ok, true);
  assert.equal(stages.length, 3, 'once initialized, the source is kept: it is not read again');
  assert.equal(dispatched, 2);
});

test('a request that is not an object, or whose op is not a string, is an unknown operation that echoes nothing', async () => {
  const engine = createEngine({}, { profile: 'hosting' });
  for (const request of [undefined, null, 'app.plan', 7, [], { op: 7 }, { op: { toString: () => 'app.plan' } }, { op: `${ENV}/secret` }]) {
    const envelope = await engine.run(request);
    assert.equal(envelope.error.code, CODES.UNKNOWN_OPERATION, JSON.stringify(request));
    assert.equal(envelope.op, null);
    assert.ok(!envelope.error.message.includes('contoso'), envelope.error.message);
  }
});

test("full diagnostics are a local-host choice: 'full' with the hosting profile is refused when the engine is made", () => {
  assert.throws(() => createEngine({}, { profile: 'hosting', diagnostics: 'full' }), (err) => err instanceof TypeError && /full.*local/.test(err.message));
  assert.doesNotThrow(() => createEngine({}, { profile: 'hosting', diagnostics: 'safe' }));
  assert.doesNotThrow(() => createEngine({}, { profile: 'local', diagnostics: 'full' }));
});

// ---------------------------------------------------------------------------------------------------------------------------------
// The legacy delegates. An operation that hands its work to a function that lives in scripts/ (the `legacy` port) can run only on a
// host with those scripts: the command line always binds them, a sandboxed host cannot. So a host of any profile but `local` says
// whether it binds them, by naming 'legacy' beside its capabilities, and one that does not is neither offered such an operation nor
// crashes inside it. No registered operation delegates now: app.plan runs in the engine over the build's files port
// (engine/contract/app-plan-ports.js), and app.verify judges the spec in the engine; the binding is exercised on a descriptor that does.

// (The redactor is taken when an engine is made — none here — and is no port a run reads.)
const untouchable = () => new Proxy({}, { get: (_, key) => { if (key === 'redact') return undefined; throw new Error(`a port was read: ${String(key)}`); } });
const ids = (engine) => engine.describe().operations.map((o) => o.id);
// The read operations hosting has on, in catalogue order; each needs only methods of the environment port (its `calls`), which
// engine/tests/read-ops.test.js refuses one by one. page.baseCheck is a read too, but hosting has it off: it reads the maker's working tree.
const HOSTED_READS = ['ai.preflight', 'page.sharedCheck', 'table.lookupMetadata', 'app.commandStates', 'connector.describe', 'connection.list',
  'customApi.list', 'language.list', 'table.list', 'solution.inspect', 'promotion.plan'];
// A valid input for each (the input is checked before the ports), so a refusal below is the port's.
const READ_INPUTS = {
  'page.sharedCheck': { pageId: '0f8fad5b-d9cb-469f-a165-70867728950e', appId: '7c9e6679-7425-40de-944b-e07fc1f90ae7', confirmed: [] },
  'table.lookupMetadata': { tables: ['opportunity'] },
  'app.commandStates': { app: 'contoso_Support' },
  'connector.describe': { form: 'operations', connector: 'shared_office365users', connectionId: 'shared-office365users-0f8fad5b' },
  'solution.inspect': { solution: 'ContosoCore' },
  'promotion.plan': { package: 'pkg.zip', app: 'contoso_Tickets' },
};

test('a hosted engine is offered what its capabilities cover, and refuses the rest by the capability it lacks, before any port', async () => {
  // What a host's capabilities cover, over a copy whose hosting profile has on every operation it has 'later' or closed for now
  // (engine/tests/hosted-scope.test.js pins the registered cells), so the capability gate is proved for each as it will be once open.
  const { createEngine } = registeredEngine({ hostingOn: ['app.plan', 'app.build', 'app.verify', 'solution.provision', 'app.list', ...HOSTED_READS, 'solution.addPage', 'dataverse.request'] }).engine;
  const hosted = createEngine(untouchable(), { profile: 'hosting', capabilities: ['files', 'environment'], services: SERVICES });
  assert.deepEqual(ids(hosted), ['spec.validate', 'spec.lint', 'spec.render', 'app.plan', 'app.verify', 'data.plan', 'solution.provision', 'app.list', ...HOSTED_READS, 'solution.addPage', 'dataverse.request'], 'every operation hosting has on, and this host\'s capabilities cover, is offered: app.plan runs in the engine over the files port, and needs no delegate');
  // data.plan and app.list are native here: their ports come with each call, so no capability of the host decides them. They say so, and a call without them is refused.
  assert.deepEqual(hosted.describe().operations.filter((o) => o.native).map((o) => o.id), ['data.plan', 'app.list']);
  const unported = await hosted.run({ op: 'data.plan', input: { spec: spec() } });
  assert.deepEqual([unported.error.code, unported.error.details], [CODES.CAPABILITY_UNAVAILABLE, { operation: 'data.plan', capability: 'sdk' }]);
  // The read operations need the environment port and nothing else: a host that does not declare it is not offered them, and each is
  // refused naming that port before any port is read (`untouchable` throws on the first read). connector.describe and connection.list
  // start no process of their own: the command line's pac fallback is ITS binding of their environment methods, so a host reaches pac
  // only if it binds one itself.
  const noEnvironment = createEngine(untouchable(), { profile: 'hosting', capabilities: ['files'], services: SERVICES });
  assert.deepEqual(ids(noEnvironment).filter((id) => HOSTED_READS.includes(id)), [], 'no read operation without the environment port');
  for (const op of HOSTED_READS) {
    const envelope = await noEnvironment.run({ op, input: READ_INPUTS[op] || {} });
    assert.equal(envelope.error.code, CODES.CAPABILITY_UNAVAILABLE, `${op}: ${JSON.stringify(envelope.error)}`);
    assert.deepEqual(envelope.error.details, { operation: op, capability: 'environment' }, op);
  }
  // What the profile decides is still decided first: a section hosting has later is refused by name, not as a missing port.
  const pages = await hosted.run(plan(spec({ pages: [{ key: 'home', name: 'Home' }] })));
  assert.equal(pages.error.code, CODES.NOT_ENABLED_IN_PROFILE, JSON.stringify(pages.error));
  // A capability the operation needs and the host lacks is named before any port is read.
  const noFiles = await createEngine(untouchable(), { profile: 'hosting', capabilities: [], services: SERVICES }).run(plan(spec()));
  assert.equal(noFiles.error.details.capability, 'files');
  // Naming the delegates adds no operation now, and they are not listed as a capability of the host.
  const declaring = createEngine(untouchable(), { profile: 'hosting', capabilities: ['files', 'environment', 'legacy'], services: SERVICES });
  assert.deepEqual(ids(declaring), ids(hosted));
  assert.deepEqual(declaring.describe().capabilities, ['files', 'environment'], 'the delegates are not listed as a capability of the host');
  const local = createEngine(untouchable(), { profile: 'local', capabilities: ['files', 'environment'], services: SERVICES });
  assert.ok(ids(local).includes('app.plan') && ids(local).includes('app.verify'));
});

test('legacy delegates a host declared but did not bind are a capability refusal before the operation starts, never a crash inside it', () => {
  const { pinPorts } = require('../../../../../plugins/model-apps/engine/bindings.js');
  const delegating = { ...require('../../../../../plugins/model-apps/engine/operations/app-verify.js'), legacy: ['planBuild'] };
  const input = { spec: spec(), env: ENV, specPath: 'app-spec.json', workspaceDir: 'w' };
  const environment = memoryVerifyEnvironment();
  for (const [label, legacy] of [['no port', undefined], ['null', null], ['no such member', {}], ['a member that is not a function', { planBuild: 'planBuild' }]]) {
    const ports = { files: {}, environment };
    if (legacy !== undefined) ports.legacy = legacy;
    const bound = pinPorts(ports, delegating, input, true);
    assert.equal(bound.refusal && bound.refusal.code, CODES.CAPABILITY_UNAVAILABLE, `${label}: ${JSON.stringify(bound.refusal)}`);
    assert.deepEqual(bound.refusal.details, { operation: 'app.verify', capability: 'legacy' }, label);
  }
  // A bound hosted port is read once per member, before the run, and the run calls what was read (on the host's own object).
  const reads = [];
  const self = { planBuild() { return { planned: this === legacy }; } };
  const legacy = new Proxy(self, { get: (t, k) => { reads.push(k); return t[k]; } });
  const ran = pinPorts({ legacy, files: {}, environment }, delegating, input, true);
  assert.equal(ran.refusal, undefined, JSON.stringify(ran.refusal));
  assert.deepEqual(reads, ['planBuild']);
  assert.deepEqual(ran.ports.legacy.planBuild(), { planned: true });
  // The command line keeps failing as it did on a port that is there but lacks a member: the member is read where the operation
  // reaches it, so the binding refuses nothing and the member is simply absent.
  const local = pinPorts({ legacy: {}, files: {}, environment }, delegating, input, false);
  assert.equal(local.refusal, undefined);
  assert.equal(local.ports.legacy.planBuild, undefined);
});

// A read that throws is a binding that is there and failed, whichever read it is: the first throw is the run's failure, and a
// LATER throwing read must not be mistaken for a missing member or method because an earlier one was already kept.
test('a second binding read that throws is still the operation\'s failure, never a missing capability: legacy members, a port then a member, a port then a port, a port then a method', async () => {
  const boom = (what) => new Error(`${what} unavailable`);
  const throwingMembers = new Proxy({}, { get: (_, key) => { throw boom(String(key)); } });
  const verify = { op: 'app.verify', input: { spec: spec(), env: ENV, specPath: 'app-spec.json', workspaceDir: 'w' } };
  const offlinePlan = plan(spec(), { options: { livePlan: false } });
  const throwingPort = (target, key, error) => Object.defineProperty(target, key, { enumerable: true, get() { throw error; } });
  const withoutVerifySpec = () => { const { verifySpec: _unused, ...members } = memoryVerifyEnvironment(); return members; };
  const cases = [
    // The plan's files port throws: its first read is the answer.
    ['hosting: the files port', 'hosting', throwingPort({ environment: {} }, 'files', boom('files')), offlinePlan, 'files unavailable'],
    // Every member of the plan's files port throws when read (a hosted run reads them before the run starts): the first is kept.
    ['hosting: every files member throws', 'hosting', { files: throwingMembers, environment: {} }, offlinePlan, 'report unavailable'],
    // A method the operation calls on a capability throws, then a capability's own port does (app.verify reads the environment's port and its
    // method before the files port).
    ['local: a capability method, then the files port', 'local', throwingPort({ environment: throwingPort(withoutVerifySpec(), 'verifySpec', boom('verifySpec')) }, 'files', boom('files')), verify, 'verifySpec unavailable'],
  ];
  for (const [label, profile, ports, request, first] of cases) {
    for (const diagnostics of profile === 'local' ? ['full', 'safe'] : ['safe']) {
      const envelope = await createEngine(ports, { profile, diagnostics, capabilities: [...CAPABILITIES, 'legacy'], services: SERVICES }).run(request);
      assert.equal(envelope.ok, false, label);
      assert.equal(envelope.error.code, CODES.OPERATION_FAILED, `${label} ${diagnostics}: ${JSON.stringify(envelope.error)}`);
      if (diagnostics === 'full') assert.equal(envelope.error.message, first, `${label}: the first throw is the one kept`);
      else assert.ok(!JSON.stringify(envelope).includes('unavailable'), `${label}: nothing of the thrown text`);
    }
  }
  // The legacy members and port: no operation delegates now, so the binding is read for a descriptor that does, as the engine reads
  // it — the first throw is kept, and none is taken for an absent binding.
  const { pinPorts } = require('../../../../../plugins/model-apps/engine/bindings.js');
  const both = { ...require('../../../../../plugins/model-apps/engine/operations/app-verify.js'), legacy: ['planBuild'] };
  const verifier = memoryVerifyEnvironment();
  const members = pinPorts({ legacy: throwingMembers, files: {}, environment: verifier }, both, verify.input, true);
  assert.ok(!members.refusal, JSON.stringify(members.refusal));
  assert.equal(members.thrown.cause.message, 'planBuild unavailable', 'hosting: every legacy member throws');
  const portThenMember = pinPorts(throwingPort({ legacy: throwingMembers, environment: verifier }, 'files', boom('files')), both, verify.input, true);
  assert.equal(portThenMember.thrown.cause.message, 'files unavailable', 'hosting: the files port, then a legacy member');
  const portThenPort = pinPorts(throwingPort(throwingPort({ environment: verifier }, 'files', boom('files')), 'legacy', boom('legacy')), both, verify.input, false);
  assert.ok(portThenPort.thrown, 'local: the legacy port, then the files port');
  const pinned = pinPorts(throwingPort({ files: {}, environment: throwingPort(withoutVerifySpec(), 'verifySpec', boom('verifySpec')) }, 'legacy', boom('legacy')), both, verify.input);
  assert.ok(!pinned.refusal, JSON.stringify(pinned.refusal));
  assert.equal(pinned.thrown.cause.message, 'legacy unavailable', 'the legacy port, then a capability method: the first throw is the one kept');
});

test('an input the local host made and handed over is frozen in place, once; any other input is copied; hosting takes no such set', async () => {
  const ownedInputs = new WeakSet();
  const { ports, seen } = answeringPorts();
  const engine = engineOf(ports, { ownedInputs });
  const handed = plan(spec());
  ownedInputs.add(handed.input);
  assert.equal((await engine.run(handed)).ok, true);
  assert.ok(Object.isFrozen(handed.input) && Object.isFrozen(handed.input.spec.entities[0]), 'adopted: frozen where it is');
  assert.ok(!ownedInputs.has(handed.input), 'taken out of the set as it is admitted');
  assert.notEqual(seen[0].spec, handed.input.spec, 'the operation still changes a copy of its own');
  assert.deepEqual(seen[0].spec, spec());
  const kept = plan(spec());
  assert.equal((await engine.run(kept)).ok, true);
  assert.ok(!Object.isFrozen(kept.input), 'an input that was not handed over is copied, never frozen');
  // Refusals are the copy's, at the same paths.
  const holed = plan(spec({ pages: [1, undefined] }));
  ownedInputs.add(holed.input);
  const refused = await engine.run(holed);
  assert.equal(refused.error.code, CODES.INVALID_INPUT);
  assert.deepEqual(refused.error, (await engine.run(plan(spec({ pages: [1, undefined] })))).error);
  assert.throws(() => engineOf(answeringPorts().ports, { profile: 'hosting', ownedInputs: new WeakSet() }), /ownedInputs is a local-host choice only/);
  assert.throws(() => engineOf(answeringPorts().ports, { ownedInputs: new Set() }), /ownedInputs must be a WeakSet/);
});
