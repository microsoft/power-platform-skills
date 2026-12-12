'use strict'; // @test area=engine-core layer=unit kind=behaviour
// A refusal made before the invocation read or called anything of its host's says so: outcome 'nothing', not 'unknown'. And a port
// the host left out is refused in one shape, wherever it is found: PORT_MISSING { port, member, transient: false }, beside the ordered
// `ports` list every refusal kept.
//   - the entry check (engine/support/required-ports.js): each kind of port (a function, one with methods, a group's, a held one, a
//     marker) refused with the port and the first member it lacks, in the shape the writer's own refusals use (engine/ports/writer.js);
//   - the dispatcher (engine/create-with-profile.js): a failure that says 'nothing' (a refusal, a read-only operation, the
//     operation's own statement) says it still; one that says 'unknown' says 'nothing' only when the engine's own record of the
//     invocation shows no contact with its host — no member of its ports, token source or SDK read, none of their functions called.
//     The caller's hooks are the caller's code, not the host's: reading them is not contact;
//   - spec.render's app view draws no malformed spec: it is SPEC_INVALID with the validator's errors (findings under safe
//     diagnostics), not a TypeError from inside a renderer; the doc view still draws one it can;
//   - a read-only operation is never asked for the writer's ports: a hosted app.verify with none runs;
//   - an Error the host owns proves nothing (the same cached error thrown on a run that applied answers 'unknown'), and a run that ran
//     host code another way — an accessor read as a port member, its token source, the SDK's projector — answers 'unknown' too;
//   - two operations' own statements that said 'nothing' after the run itself did something now say 'unknown', each decided from what
//     the engine holds of the run, never from the host's error: spec.writeDoc whose document was written (the write returned) and whose
//     account then changed (here), and prepare-compiler-refresh's check of its output after it made the output's folder
//     (page-operation-input.test.js). A write that throws is answered as it always was, whatever it throws (a writer that saves and
//     then throws breaks its contract: the engine cannot tell it from one refused before writing).
//   Reading every member of the memory host's ports, and of the memory apply ports, records nothing.

const test = require('node:test');
const assert = require('node:assert/strict');
const { SERVICES } = require('./helpers/node-url-facts.js');
const { registeredEngine } = require('./helpers/registered-engine.js');
const { createCommandLineEngine } = require('./helpers/command-line-engine.js');
const { memoryVerifyEnvironment } = require('./helpers/verify-environment.js');
// `createEngine` under full diagnostics is the command line's (helpers/registered-engine.js says how and why).
const { createEngine, CODES } = registeredEngine().engine;
const { takePorts, requirePorts, portsOnUse, HELD } = require('../../../../../plugins/model-apps/engine/support/required-ports.js');
const { takeWriterDefaults, refuseUnhandedDefaults } = require('../../../../../plugins/model-apps/engine/ports/writer.js');
const provision = require('../../../../../plugins/model-apps/engine/operations/solution-provision.js');
const dataAdd = require('../../../../../plugins/model-apps/engine/operations/data-add.js');
const { applyPorts } = require('./helpers/apply-files.js');
const { planSpec } = require('./helpers/plan-files.js');
const { createMemoryHost } = require('./helpers/memory-host.js');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const KEYS = ['code', 'ports', 'port', 'member', 'transient'];
const fn = () => {};

// What a refusal says, as plain data: its own keys in order, and the values a host reads.
function refusalOf(thunk) {
  try {
    thunk();
  } catch (error) {
    assert.ok(error instanceof TypeError, String(error));
    return { keys: Object.keys(error), code: error.code, ports: [...error.ports], port: error.port, member: error.member, transient: error.transient };
  }
  assert.fail('expected a PORT_MISSING refusal');
}
const shape = (ports, port, member) => ({ keys: KEYS, code: 'PORT_MISSING', ports, port, member, transient: false });

test('the entry check refuses each kind of port in one shape: the port, the first member it lacks, never retried', () => {
  const cases = [
    ['a function port', {}, { run: null }, shape(['run'], 'run', null)],
    ['a port with none of its methods', {}, { scratch: ['make', 'remove'] }, shape(['scratch.make', 'scratch.remove'], 'scratch', 'make')],
    ['a port that lacks one method', { scratch: { make: fn } }, { scratch: ['make', 'remove'] }, shape(['scratch.remove'], 'scratch', 'remove')],
    ['a group\'s port that lacks a method', { stores: { pages: { read: fn } } }, { 'stores.pages': ['read', 'write'] }, shape(['stores.pages.write'], 'stores.pages', 'write')],
    ['a group\'s function port', { stores: {} }, { 'stores.open': null }, shape(['stores.open'], 'stores.open', null)],
    ['a held port', {}, { sdk: HELD }, shape(['sdk'], 'sdk', null)],
    ['a marker port', { env: fn }, { env: [] }, shape(['env'], 'env', null)],
    ['the first of several, in the order of the spec', { b: {} }, { a: null, b: ['x'] }, shape(['a', 'b.x'], 'a', null)],
  ];
  for (const [name, ports, spec, expected] of cases) {
    assert.deepEqual(refusalOf(() => takePorts('w', ports, spec)), expected, `takePorts: ${name}`);
    assert.deepEqual(refusalOf(() => requirePorts('w', ports, spec)), expected, `requirePorts: ${name}`);
  }
  assert.deepEqual(refusalOf(() => portsOnUse('w', {}, { run: null, scratch: ['make'] })('scratch')), shape(['scratch.make'], 'scratch', 'make'));
});

test('the writer\'s defaults refuse in the same shape, at once or where a member only some builds use is called', () => {
  assert.deepEqual(refusalOf(() => takeWriterDefaults('runSdkBuild', {})), shape(['publicationBarrier', 'commandStateObserver'], 'publicationBarrier', null));
  const taken = takeWriterDefaults('runSdkBuild', { publicationBarrier: fn, commandStateObserver: fn, configuration: { assertCreatesClear: fn, sweepPendingConfiguration: fn, carriedConfiguration: fn } });
  assert.deepEqual(refusalOf(() => taken.themeRun()), shape(['themeRun'], 'themeRun', null));
  assert.deepEqual(refusalOf(() => taken.managedContract.confirmUncertainPublication()),
    shape(['managedContract.confirmUncertainPublication', 'managedContract.createManagedTablePublisher'], 'managedContract', 'confirmUncertainPublication'));
  assert.deepEqual(refusalOf(() => taken.configuration.protectedConfigurationFor()), shape(['configuration.protectedConfigurationFor'], 'configuration', 'protectedConfigurationFor'));
  assert.deepEqual(refusalOf(() => refuseUnhandedDefaults('runSdkBuild', taken, (name) => name === 'configuration.createConfigurationRuntime' || name === 'themeRun')),
    shape(['themeRun', 'configuration.createConfigurationRuntime'], 'themeRun', null));
  assert.deepEqual(refusalOf(() => refuseUnhandedDefaults('runSdkBuild', taken, (name) => name === 'configuration.createConfigurationRuntime')),
    shape(['configuration.createConfigurationRuntime'], 'configuration', 'createConfigurationRuntime'));
});

// solution.provision over an environment port that records each call. Its run is swapped for the case's own, and put back.
// `more` adds to the engine's ports (a token source), `shape` reshapes the environment port before it is handed over.
async function provisionWith(run, diagnostics, { more = {}, shape = (e) => e } = {}) {
  const calls = [];
  const environment = shape({
    queryRecords: async (table) => { calls.push(['queryRecords', table]); return []; },
    createSolution: async () => { calls.push(['createSolution']); return { id: 'x' }; },
  });
  const own = provision.run;
  provision.run = run;
  try {
    const engine = createEngine({ environment, ...more }, { profile: 'local', capabilities: ['environment'], services: SERVICES, ...(diagnostics ? { diagnostics } : {}) });
    const answer = await engine.run({ op: 'solution.provision', input: { uniqueName: 'ContosoCore', friendlyName: 'Contoso Core' } });
    return { answer, calls };
  } finally {
    provision.run = own;
  }
}

test('a mutating operation that has read its ports answers that what changed is not known, even when it called none of them', async () => {
  // Reading a port runs host code whenever the port is a Proxy or a member a getter, and nothing the engine can ask rules that out
  // without running more of it: so the read itself is what the record counts.
  for (const diagnostics of ['full', undefined]) {
    const { answer, calls } = await provisionWith(async () => { throw new Error('refused before any request'); }, diagnostics);
    assert.deepEqual(calls, []);
    assert.equal(answer.error.code, CODES.OPERATION_FAILED);
    assert.equal(answer.error.outcome, 'unknown', String(diagnostics));
  }
  // Under full diagnostics the answer is handed back as the operation made it, so one that is not plain data is refused; under safe ones
  // the answer is assembled from the declared result schema and the function never reaches it.
  const notPlain = await provisionWith(async () => ({ solutionId: () => {} }), 'full');
  assert.deepEqual(notPlain.calls, []);
  assert.equal(notPlain.answer.error.code, CODES.NOT_PLAIN_DATA);
  assert.equal(notPlain.answer.error.outcome, 'unknown');
  // A RETURNED failure keeps the outcome the operation states for it, as it always has: no publisher to make the solution under,
  // found by a read, is a refusal that changed nothing.
  const returned = await provisionWith(async ({ ports, failure, CODES: C }) => { await ports.environment.queryRecords('publisher', {}); return failure(C.INVALID_INPUT, 'no publisher'); }, 'full');
  assert.deepEqual(returned.calls, [['queryRecords', 'publisher']]);
  assert.equal(returned.answer.error.code, CODES.INVALID_INPUT);
  assert.equal(returned.answer.error.outcome, 'nothing');
});

// Every read of the host's ports, token source and the caller's hooks, recorded through a Proxy armed once the engine is made.
function recording(target, name, log, armed) {
  return new Proxy(target, {
    get(t, key, receiver) { if (armed() && typeof key === 'string') log.push(`${name}.${key}`); return Reflect.get(t, key, receiver); },
    getOwnPropertyDescriptor(t, key) { if (armed()) log.push(`${name}#${String(key)}`); return Reflect.getOwnPropertyDescriptor(t, key); },
    ownKeys(t) { if (armed()) log.push(`${name}#keys`); return Reflect.ownKeys(t); },
  });
}

test('a refusal of the caller\'s input answers that nothing changed, made before any port, hook or token source is read', async () => {
  for (const diagnostics of ['full', undefined]) {
    const log = [];
    let on = false;
    const armed = () => on;
    let identities = 0;
    const environment = recording({ queryRecords: async () => [], createSolution: async () => ({}) }, 'environment', log, armed);
    const tokens = recording({ read: () => ({ token: null }), now: () => 0, identity: () => { identities += 1; return 'maker'; } }, 'tokens', log, armed);
    const engine = createEngine({ environment, tokens }, { profile: 'local', capabilities: ['environment'], services: SERVICES, ...(diagnostics ? { diagnostics } : {}) });
    const hooks = recording({ onWarning: () => {} }, 'hooks', log, armed);
    on = true;
    const answer = await engine.run({ op: 'solution.provision', input: { uniqueName: 'not valid', friendlyName: 'Contoso Core' } }, hooks);
    on = false;
    assert.equal(answer.error.code, CODES.INVALID_INPUT, String(diagnostics));
    assert.equal(answer.error.outcome, 'nothing', String(diagnostics));
    assert.equal(identities, 0);
    assert.deepEqual(log, [], String(diagnostics));
    // The same request with a valid name, failing at its first read: the token source and the ports were read, so not known.
    const own = provision.run;
    provision.run = async () => { throw new Error('after the reads'); };
    try {
      const after = await engine.run({ op: 'solution.provision', input: { uniqueName: 'ContosoCore', friendlyName: 'Contoso Core' } }, hooks);
      assert.equal(after.error.outcome, 'unknown', String(diagnostics));
    } finally {
      provision.run = own;
    }
  }
  // entities.provision's document check, with an onWarning getter that would initialise the host: refused without reading it.
  let warningReads = 0;
  const hooks = Object.defineProperty({}, 'onWarning', { enumerable: true, get() { warningReads += 1; return () => {}; } });
  const engine = createEngine({ environment: {} }, { profile: 'local', capabilities: ['environment'], services: SERVICES, diagnostics: 'full' });
  const refused = await engine.run({ op: 'entities.provision', input: { document: {}, apply: true } }, hooks);
  assert.equal(refused.error.code, CODES.INVALID_INPUT);
  assert.equal(refused.error.outcome, 'nothing');
  assert.equal(warningReads, 0);
});

test('a mutating operation that fails after it called a port still answers that what it changed is not known', async () => {
  for (const diagnostics of ['full', undefined]) {
    const { answer, calls } = await provisionWith(async ({ ports }) => { await ports.environment.queryRecords('publisher', {}); throw new Error('after a read'); }, diagnostics);
    assert.deepEqual(calls, [['queryRecords', 'publisher']]);
    assert.equal(answer.error.outcome, 'unknown', String(diagnostics));
  }
});

test('with every port present and called, a mutating operation answers as before', async () => {
  const { answer } = await provisionWith(async ({ ports }) => { await ports.environment.createSolution({}); return { solutionId: 'x', uniqueName: 'ContosoCore', friendlyName: 'Contoso Core', publisherUniqueName: 'p', publisherPrefix: 'p' }; }, 'full');
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
});

const MALFORMED = [
  ['a page that is not an object', { schemaVersion: 2, pages: [null] }, /pages\[0\] must be an object/],
  ['charts that are not a list', { charts: {} }, /charts must be an array/],
  ['a form that is not an object', { forms: [null] }, /forms\[0\] must be an object/],
  ['a persona that is not an object', { personas: [null] }, /personas\[0\] must be an object/],
];

test('spec.render\'s app view answers a malformed spec as SPEC_INVALID with its errors, findings under safe diagnostics; the doc view still draws one it can', async () => {
  const full = createEngine({}, { profile: 'local', services: SERVICES, diagnostics: 'full' });
  const safe = createEngine({}, { profile: 'local', services: SERVICES });
  for (const [name, spec, error] of MALFORMED) {
    const loud = await full.run({ op: 'spec.render', input: { spec, view: 'app' } });
    assert.equal(loud.ok, false);
    assert.equal(loud.error.code, CODES.SPEC_INVALID, `${name}: ${loud.error.message}`);
    assert.equal(loud.error.outcome, 'nothing');
    assert.ok(loud.error.details.errors.some((e) => error.test(e)), JSON.stringify(loud.error.details));
    const quiet = await safe.run({ op: 'spec.render', input: { spec, view: 'app' } });
    assert.equal(quiet.error.code, CODES.SPEC_INVALID, `${name} (safe)`);
    assert.ok(Array.isArray(quiet.error.details.findings) && quiet.error.details.findings.length > 0, JSON.stringify(quiet.error));
    // Only a spec that cannot be drawn is judged: the design document draws these, and still does.
    const doc = await full.run({ op: 'spec.render', input: { spec, view: 'doc' } });
    assert.equal(doc.ok, true, `doc: ${name}: ${JSON.stringify(doc.error)}`);
  }
});

test('a read-only operation is never asked for the writer\'s ports: a hosted app.verify with none of them runs', async () => {
  const { engine: E } = registeredEngine({ hostingOn: ['app.verify'] });
  const spec = {
    solution: { uniqueName: 'ContosoOrders', publisherPrefix: 'contoso' },
    app: { name: 'Orders', tables: ['contoso_order'] },
    entities: [{ schemaName: 'contoso_order', displayName: 'Order', existing: true, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
    forms: [], views: [], charts: [],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_order', title: 'Orders' }] }] }] },
  };
  const engine = E.createEngine({ files: {}, environment: memoryVerifyEnvironment() }, { profile: 'hosting', capabilities: ['environment', 'files'], services: SERVICES });
  const answer = await engine.run({ op: 'app.verify', input: { spec, env: 'https://contoso.crm.dynamics.com', specPath: 'app-spec.json', workspaceDir: 'w' } });
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
});

// app.build over the memory apply ports (helpers/apply-files.js), sharing one workspace between runs.
const BUILD = { op: 'app.build', input: { spec: planSpec(), env: 'https://contoso.crm.dynamics.com', workspaceDir: 'w', options: { apply: true, nonInteractive: true } } };
const buildEngine = (ports, diagnostics) => createEngine({ files: ports.files, environment: ports.environment },
  { profile: 'local', capabilities: ['files', 'environment'], services: SERVICES, ...(diagnostics ? { diagnostics } : {}) });

test('an error the host owns proves nothing: the same cached error thrown again by a run that applied answers that what changed is not known', async () => {
  for (const diagnostics of ['full', undefined]) {
    const cached = Object.assign(new TypeError('the host\'s cached failure'), { code: 'HOST_CACHED' });
    const workspace = new Map();
    // First the host refuses to open the build's entry with it, then (its entry open) it throws it again once the apply has built.
    const first = applyPorts({ workspace });
    first.environment.openEntry = () => { throw cached; };
    const refused = await buildEngine(first, diagnostics).run(BUILD);
    assert.equal(refused.ok, false);
    assert.equal(refused.error.outcome, 'unknown', `the entry refused inside the lease (${diagnostics})`);
    const second = applyPorts({ workspace });
    second.files.persistAppliedBaseline = () => { throw cached; };
    const applied = await buildEngine(second, diagnostics).run(BUILD);
    assert.ok(second.trace.some(([name]) => name === 'environment.buildModelApp'), JSON.stringify(second.trace));
    assert.equal(applied.ok, false);
    assert.equal(applied.error.outcome, 'unknown', `the apply ran (${diagnostics})`);
    assert.ok(!Object.getOwnPropertySymbols(cached).length && Object.keys(cached).join() === 'code', 'the host\'s error is not branded');
  }
});

test('a port member is an inert declaration: reading every member of the memory host\'s ports, and of the memory apply ports, records nothing', () => {
  const host = createMemoryHost();
  const readAll = (value, depth = 0) => {
    if (depth > 2 || value === null || (typeof value !== 'object' && typeof value !== 'function')) return;
    for (const key of Reflect.ownKeys(value)) {
      if (typeof value === 'function' && ['caller', 'callee', 'arguments'].includes(key)) continue;
      readAll(value[key], depth + 1);
    }
  };
  readAll(host.ports);
  assert.deepEqual(host.events, []);
  const ports = applyPorts();
  readAll(ports.files);
  readAll(ports.environment);
  assert.deepEqual(ports.trace, []);
});

test('a run that ran host code before it failed answers that what changed is not known: an accessor read as a member, a token source', async () => {
  const fails = async () => { throw new Error('refused before any call'); };
  for (const diagnostics of ['full', undefined]) {
    // A member the host defined as a getter runs host code when the engine reads it.
    const accessor = await provisionWith(fails, diagnostics, { shape: (e) => { const v = e.queryRecords; delete e.queryRecords; return Object.defineProperty(e, 'queryRecords', { get: () => v, enumerable: true }); } });
    assert.deepEqual(accessor.calls, []);
    assert.equal(accessor.answer.error.outcome, 'unknown', `accessor (${diagnostics})`);
    // A credentialed run has asked the host's token source for the identity before the operation ran.
    let identities = 0;
    const tokens = { read: () => ({ token: null }), now: () => 0, identity: () => { identities += 1; return 'maker'; } };
    const credentialed = await provisionWith(fails, diagnostics, { more: { tokens } });
    assert.equal(identities, 1);
    assert.deepEqual(credentialed.calls, []);
    assert.equal(credentialed.answer.error.outcome, 'unknown', `token source (${diagnostics})`);
    // One whose identity read throws, under safe diagnostics (under full the throw is handed back as it is): stopped before the
    // operation ran, it says it changed nothing, as it always has.
    if (diagnostics === undefined) {
      const throwing = await provisionWith(fails, diagnostics, { more: { tokens: { ...tokens, identity: () => { throw new Error('identity'); } } } });
      assert.equal(throwing.answer.error.outcome, 'nothing', 'identity read');
    }
  }
  // data.add's emit, read as a getter, is host code too.
  const own = dataAdd.run;
  dataAdd.run = fails;
  try {
    const environment = { sampleRows: () => ({}), withSampleRun: async () => ({}), line: () => {} };
    Object.defineProperty(environment, 'emit', { get: () => () => {}, enumerable: true });
    const answer = await createEngine({ environment }, { profile: 'local', capabilities: ['environment'], services: SERVICES, diagnostics: 'full' })
      .run({ op: 'data.add', input: { spec: { entities: [] } } });
    assert.equal(answer.error.outcome, 'unknown', 'emit getter');
    // A getter that replaces itself with a plain value on its first read leaves nothing to see after the fact; and plain members
    // read the same as such a port does once it has replaced itself, so reading is what counts, plain or not.
    const replacing = { sampleRows: () => ({}), withSampleRun: async () => ({}), line: () => {} };
    let initialised = 0;
    Object.defineProperty(replacing, 'emit', { configurable: true, enumerable: true, get() { initialised += 1; Object.defineProperty(replacing, 'emit', { value: () => {}, enumerable: true }); return replacing.emit; } });
    const replaced = await createEngine({ environment: replacing }, { profile: 'local', capabilities: ['environment'], services: SERVICES, diagnostics: 'full' })
      .run({ op: 'data.add', input: { spec: { entities: [] } } });
    assert.equal(initialised, 1);
    assert.equal(replaced.error.outcome, 'unknown', 'self-replacing emit getter');
    const plain = await createEngine({ environment: { ...environment, emit: () => {} } }, { profile: 'local', capabilities: ['environment'], services: SERVICES, diagnostics: 'full' })
      .run({ op: 'data.add', input: { spec: { entities: [] } } });
    assert.equal(plain.error.outcome, 'unknown', 'plain members');
  } finally {
    dataAdd.run = own;
  }
  // An onWarning getter read by the dispatcher before a run that throws after reading its ports: the ports make it not known.
  let warningReads = 0;
  const hooks = Object.defineProperty({}, 'onWarning', { enumerable: true, get() { warningReads += 1; return () => {}; } });
  const ownProvision = provision.run;
  provision.run = fails;
  try {
    const answer = await createEngine({ environment: { queryRecords: async () => [], createSolution: async () => ({}) } }, { profile: 'local', capabilities: ['environment'], services: SERVICES, diagnostics: 'full' })
      .run({ op: 'solution.provision', input: { uniqueName: 'ContosoCore', friendlyName: 'Contoso Core' } }, hooks);
    assert.equal(warningReads, 1);
    assert.equal(answer.error.outcome, 'unknown', 'onWarning getter');
  } finally {
    provision.run = ownProvision;
  }
  // An enabledKinds hook app.build reads at admission, refused as not plain data: a refusal, so nothing changed.
  let kindsReads = 0;
  const kinds = Object.defineProperty({}, 'enabledKinds', { enumerable: true, get() { kindsReads += 1; return [() => {}]; } });
  const ports = applyPorts();
  const refused = await buildEngine(ports, 'full').run(BUILD, kinds);
  assert.equal(kindsReads, 1);
  assert.equal(refused.error.code, CODES.INVALID_INPUT, refused.error.message);
  assert.equal(refused.error.outcome, 'nothing', 'enabledKinds getter');
  assert.deepEqual(ports.trace, []);
});

test('the caller\'s hooks are its own code, not the host\'s: a mutating run that read only its hooks and failed changed nothing', async () => {
  // entities.provision's dry run needs no port: it throws on entity columns that are not a list, having read the caller's onWarning.
  const document = { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, entities: [{ schemaName: 'contoso_task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_name' }, columns: {} }], relationships: [] };
  for (const diagnostics of ['full', undefined]) {
    let warningReads = 0;
    const hooks = Object.defineProperty({}, 'onWarning', { enumerable: true, get() { warningReads += 1; return () => {}; } });
    const answer = await createEngine({ environment: {} }, { profile: 'local', capabilities: ['environment'], services: SERVICES, ...(diagnostics ? { diagnostics } : {}) })
      .run({ op: 'entities.provision', input: { document, apply: false } }, hooks);
    assert.equal(answer.ok, false);
    assert.equal(warningReads, 1, String(diagnostics));
    assert.equal(answer.error.outcome, 'nothing', String(diagnostics));
    if (diagnostics === undefined) assert.equal(answer.error.message, 'operation \'entities.provision\' failed; it changed nothing');
  }
});

test('spec.render judges an undrawable spec without services as the base drew it, and a renderer that crashes is not a spec finding', async () => {
  // No services: the validator's URL and plugin-version facts stand in, so a valid https URL or minimumPluginVersion is no finding.
  const bare = createEngine({}, { profile: 'local', diagnostics: 'full' });
  const spec = {
    schemaVersion: 2, minimumPluginVersion: '1.0.0', pages: [null],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Links', subAreas: [{ title: 'Docs', url: 'https://contoso.com/docs' }] }] }] },
  };
  const answer = await bare.run({ op: 'spec.render', input: { spec, view: 'app' } });
  assert.equal(answer.error.code, CODES.SPEC_INVALID, answer.error.message);
  assert.ok(answer.error.details.errors.includes('pages[0] must be an object'), JSON.stringify(answer.error.details.errors));
  assert.deepEqual(answer.error.details.errors.filter((e) => /url|plugin|version|https/i.test(e)), [], JSON.stringify(answer.error.details.errors));
  // A renderer that throws on a spec the validator passes: the operation's failure, not SPEC_INVALID. A child process, so the swapped
  // renderer is the one spec.render loads first.
  const child = `
    const preview = require(process.env.PREVIEW);
    preview.renderAppPreview = () => { throw new TypeError('renderer bug'); };
    const { createEngine } = require(process.env.ENGINE);
    createEngine({}, { profile: 'local', diagnostics: 'full' }).run({ op: 'spec.render', input: { spec: JSON.parse(process.env.SPEC), view: 'app' } })
      .then((a) => process.stdout.write(JSON.stringify({ ok: a.ok, code: a.error && a.error.code, message: a.error && a.error.message })));`;
  const plugin = path.resolve(__dirname, '../../../../../plugins/model-apps');
  const valid = {
    solution: { uniqueName: 'ContosoOrders', publisherPrefix: 'contoso' },
    app: { name: 'Orders', tables: ['contoso_order'] },
    entities: [{ schemaName: 'contoso_order', displayName: 'Order', existing: true, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
    forms: [], views: [], charts: [],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_order', title: 'Orders' }] }] }] },
  };
  const r = spawnSync(process.execPath, ['-e', child], { encoding: 'utf8', env: { ...process.env, PREVIEW: path.join(plugin, 'engine/features/app/preview.js'), ENGINE: path.join(plugin, 'engine/index.js'), SPEC: JSON.stringify(valid) } });
  assert.equal(r.status, 0, r.stderr);
  const crashed = JSON.parse(r.stdout);
  assert.equal(crashed.ok, false);
  assert.notEqual(crashed.code, CODES.SPEC_INVALID, JSON.stringify(crashed));
  assert.match(crashed.message, /renderer bug/);
});

test('the SDK\'s projector is the host\'s code: a dry run that throws, projected by a toSafeError that records a change, answers that what changed is not known', async () => {
  const document = { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, entities: [{ schemaName: 'contoso_task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_name' }, columns: {} }], relationships: [] };
  for (const diagnostics of ['full', undefined]) {
    const changes = [];
    const sdk = { SdkError: Error, toSafeError: () => { changes.push('projected'); return { code: 'NOT_PINNED' }; } };
    const engine = createEngine({ environment: {} }, { profile: 'local', capabilities: ['environment'], services: SERVICES, sdk, ...(diagnostics ? { diagnostics } : {}) });
    const answer = await engine.run({ op: 'entities.provision', input: { document, apply: false } });
    assert.equal(answer.ok, false);
    assert.deepEqual(changes, ['projected'], String(diagnostics));
    assert.equal(answer.error.outcome, 'unknown', String(diagnostics));
    // Without the SDK the same throw is the engine's own: nothing of the host's was touched, so it changed nothing.
    const alone = await createEngine({ environment: {} }, { profile: 'local', capabilities: ['environment'], services: SERVICES, ...(diagnostics ? { diagnostics } : {}) })
      .run({ op: 'entities.provision', input: { document, apply: false } });
    assert.equal(alone.error.outcome, 'nothing', String(diagnostics));
  }
});

test('spec.writeDoc whose writer throws answers as it always did: a write that throws is not told from one refused before writing, so a writer that stores and then throws breaks its contract', async () => {
  for (const diagnostics of ['full', undefined]) {
    const stored = new Map();
    const files = {
      resolve: (p) => `/work/${p}`, dirname: (p) => p.slice(0, p.lastIndexOf('/')), join: (a, b) => `${a}/${b}`,
      readText: () => JSON.stringify(planSpec()), safeDir: () => undefined,
      writeSafe: (p, text) => { stored.set(p, text); throw new Error('stored, then failed'); },
    };
    const engine = createEngine({ files }, { profile: 'local', capabilities: ['files'], services: SERVICES, ...(diagnostics ? { diagnostics } : {}) });
    const answer = await engine.run({ op: 'spec.writeDoc', input: { specFile: 'app-spec.json' } });
    assert.equal(answer.ok, false);
    assert.deepEqual([...stored.keys()], ['/work/model-app-plan.md'], String(diagnostics));
    assert.equal(answer.error.outcome, 'nothing', String(diagnostics));
  }
});

// A files port for spec.writeDoc over memory: `writeSafe` is the test's.
const docFiles = (writeSafe) => ({
  resolve: (p) => `/work/${p}`, dirname: (p) => p.slice(0, p.lastIndexOf('/')), join: (a, b) => `${a}/${b}`,
  readText: () => JSON.stringify(planSpec()), safeDir: () => undefined, writeSafe,
});

test('spec.writeDoc answers a write that threw in the dispatcher\'s words for any throw, as it always did: the SDK\'s code, status and message kept', async () => {
  class SdkError extends Error {}
  const sdk = { SdkError, toSafeError: () => ({ code: 'APP_UPDATE_OUTCOME_UNKNOWN', statusCode: 504, unknown: true, transient: true }) };
  const thrown = new SdkError('gateway timeout');
  const files = docFiles(() => { throw thrown; });
  const safe = await createEngine({ files }, { profile: 'local', capabilities: ['files'], services: SERVICES, sdk }).run({ op: 'spec.writeDoc', input: { specFile: 'app-spec.json' } });
  // The bytes this failure has always answered, whole.
  assert.equal(JSON.stringify(safe), JSON.stringify({ ok: false, op: 'spec.writeDoc', result: null, warnings: [], error: {
    code: 'OPERATION_FAILED', message: 'operation \'spec.writeDoc\' failed: The app write was sent, but whether it committed is not known.', retry: false, outcome: 'unknown',
    details: { sdkCode: 'APP_UPDATE_OUTCOME_UNKNOWN', statusCode: 504, unknown: true, transient: true },
  } }));
  // Under full diagnostics: the command line's engine is answered the thrown value as the cause; a host that embeds the engine,
  // the same words and outcome without it.
  const full = await createCommandLineEngine({ files }, { profile: 'local', capabilities: ['files'], services: SERVICES, sdk, diagnostics: 'full' }).run({ op: 'spec.writeDoc', input: { specFile: 'app-spec.json' } });
  assert.equal(full.error.message, 'gateway timeout');
  assert.equal(full.error.cause, thrown);
  assert.equal(full.error.outcome, 'nothing');
  const embedded = await createEngine({ files }, { profile: 'local', capabilities: ['files'], services: SERVICES, sdk, diagnostics: 'full' }).run({ op: 'spec.writeDoc', input: { specFile: 'app-spec.json' } });
  assert.deepEqual([embedded.error.message, embedded.error.outcome, Object.getOwnPropertyDescriptor(embedded.error, 'cause')], ['gateway timeout', 'nothing', undefined]);
  for (const diagnostics of ['full', undefined]) {
    const stated = docFiles(() => { throw Object.assign(new Error('refused before writing'), { outcome: 'nothing' }); });
    const answer = await createEngine({ files: stated }, { profile: 'local', capabilities: ['files'], services: SERVICES, ...(diagnostics ? { diagnostics } : {}) }).run({ op: 'spec.writeDoc', input: { specFile: 'app-spec.json' } });
    assert.equal(answer.error.outcome, 'nothing', String(diagnostics));
  }
});

test('spec.writeDoc reads nothing of a thrown write error the dispatcher does not, but one look at its own code under full: a frozen SdkError stating nothing, behind a Proxy revoked by a read of its outcome, is projected as it always was', async () => {
  class SdkError extends Error {}
  const sdk = { SdkError, toSafeError: () => ({ code: 'APP_UPDATE_OUTCOME_UNKNOWN', statusCode: 504, unknown: true, transient: true }) };
  for (const [diagnostics, expected] of [
    ['safe', { code: 'OPERATION_FAILED', message: 'operation \'spec.writeDoc\' failed: The app write was sent, but whether it committed is not known.', outcome: 'unknown', details: { sdkCode: 'APP_UPDATE_OUTCOME_UNKNOWN', statusCode: 504, unknown: true, transient: true } }],
    ['full', { code: 'OPERATION_FAILED', message: 'stored?', outcome: 'nothing' }],
  ]) {
    const reads = [];
    const files = docFiles(() => {
      const target = Object.freeze(Object.assign(new SdkError('stored?'), { outcome: 'nothing' }));
      const { proxy, revoke } = Proxy.revocable(target, {
        getOwnPropertyDescriptor(t, key) {
          reads.push(`describe ${String(key)}`);
          if (key === 'outcome') revoke();
          return Reflect.getOwnPropertyDescriptor(t, key);
        },
        get(t, key, receiver) {
          reads.push(`get ${String(key)}`);
          return Reflect.get(t, key, receiver);
        },
      });
      throw proxy;
    });
    const answer = await createEngine({ files }, { profile: 'local', capabilities: ['files'], services: SERVICES, sdk, diagnostics }).run({ op: 'spec.writeDoc', input: { specFile: 'app-spec.json' } });
    const { code, message, outcome, details } = answer.error;
    assert.deepEqual({ code, message, outcome, ...(details ? { details } : {}) }, expected, diagnostics);
    // No descriptor of the host's error is read but one: under full diagnostics, with no token obtained, the hand-over takes ONE
    // look at its own data member `code`, for a listed code to carry in the cause's place (support/refusal.js listedCode).
    assert.deepEqual(reads.filter((r) => r.startsWith('describe')), diagnostics === 'full' ? ['describe code'] : [], diagnostics);
  }
});

test('spec.writeDoc whose document was written and whose account then changed answers IDENTITY_CHANGED, and that what changed is not known', async () => {
  const { IDENTITY_CHANGED_MESSAGE } = require('../../../../../plugins/model-apps/engine/tokens.js');
  const input = { specFile: 'app-spec.json', envUrl: 'https://contoso.crm.dynamics.com' };
  for (const diagnostics of ['full', undefined]) {
    for (const [what, reads, outcome] of [['after the write', true, 'unknown'], ['before the write, whose read then throws', false, 'nothing']]) {
      let who = 'maker';
      const stored = [];
      const tokens = { read: () => ({ token: 't', expiresOn: null, identity: who }), now: () => 0, identity: () => who };
      const environment = {
        readAppAccess: async (url, spec, given) => {
          who = 'someone else';
          try { given.tokens.get(url); } catch { /* the change is the engine's to answer */ }
          if (!reads) throw new Error('the roles could not be read');
          return { state: 'unreadable', appUnique: 'contoso_app', reason: 'not checked' };
        },
      };
      const files = docFiles((p) => { stored.push(p); });
      const answer = await createEngine({ files, environment, tokens }, { profile: 'local', capabilities: ['files', 'environment'], services: SERVICES, ...(diagnostics ? { diagnostics } : {}) })
        .run({ op: 'spec.writeDoc', input });
      const label = `${what} (${diagnostics})`;
      assert.deepEqual(stored, reads ? ['/work/model-app-plan.md'] : [], label);
      assert.equal(answer.error.code, CODES.IDENTITY_CHANGED, label);
      assert.equal(answer.error.message, IDENTITY_CHANGED_MESSAGE, label);
      assert.equal(answer.error.retry, true, label);
      assert.equal(answer.error.outcome, outcome, label);
    }
  }
});