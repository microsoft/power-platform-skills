'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The capability object (engine/index.js): a host composes the engine from ONE object, and an operation runs only when the members
// it declares are present. Pinned, for every operation in the registry and under each profile that has it on:
//   - with every member it declares present (memory capabilities that record each port member read), it is dispatched: it answers,
//     or fails inside its own run (OPERATION_FAILED) — never a refusal of admission;
//   - with each declared member removed, one at a time, it is refused by that member's name before any effect: CAPABILITY_UNAVAILABLE
//     with details.capability for a port or the delegates, SERVICE_UNAVAILABLE with details.service for `url` (the URL service) and
//     `pluginVersion` (the `facts` service), and the trail of port reads is empty.
// The two native operations (app.read, app.teardown.plan) take their ports with each call (hooks.invocation, native-views.js), so only
// their services are composed: those rows are pinned here, their per-call ports in the native-views tests.
// Also pinned: each member is read once, by name, at composition, and no run reads the host's object again; an unnamed member is
// never read; a member of the wrong kind is refused at composition; and the two-argument form still composes the same engine.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngine, CAPABILITIES, CODES } = require('../../../../../plugins/model-apps/engine/index.js');
const { OPERATIONS } = require('../../../../../plugins/model-apps/engine/operations/registry.js');
const PROFILES = require('../../../../../plugins/model-apps/engine/profiles/index.js');
const { policyOnlyIn } = require('../../../../../plugins/model-apps/engine/contract/request-policy.js');
const { SERVICES } = require('./helpers/node-url-facts.js');
const { registeredEngine } = require('./helpers/registered-engine.js');

const ENV = 'https://contoso.crm.dynamics.com';
const PAGE = '0f8fad5b-d9cb-469f-a165-70867728950e';
const APP = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
const SPEC = {
  solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' },
  app: { name: 'Task Tracker' },
  entities: [{ schemaName: 'contoso_task', displayName: 'Task', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] }],
};
// A valid input for each operation, chosen so that every input-dependent capability and service applies (spec.lint's appDir, spec.render's
// doc view with an environment and its form view, app.plan's live plan, spec.writeDoc's envUrl): the input is checked before the ports.
const INPUTS = {
  'spec.validate': [{ spec: SPEC }],
  'spec.lint': [{ spec: SPEC, appDir: 'app' }],
  'spec.render': [{ spec: SPEC, view: 'doc', envUrl: ENV }, { spec: SPEC, view: 'form' }],
  'app.plan': [{ spec: SPEC, env: ENV, workspaceDir: 'w', options: {} }],
  'app.build': [{ spec: SPEC, env: ENV, workspaceDir: 'w', options: { apply: true } }],
  'app.verify': [{ spec: SPEC, env: ENV, specPath: 'spec.json', workspaceDir: 'w' }],
  'app.read': [{ app: 'contoso_tasks' }],
  'app.teardown.plan': [{ spec: SPEC }],
  'app.teardown': [{ spec: SPEC }],
  'solution.provision': [{ uniqueName: 'ContosoCore', friendlyName: 'Contoso Core' }],
  'app.list': [{}],
  'ai.preflight': [{}],
  'page.sharedCheck': [{ pageId: PAGE, appId: APP, confirmed: [] }],
  'page.baseCheck': [{ pageId: PAGE, appId: APP, file: 'page.tsx' }],
  'table.lookupMetadata': [{ tables: ['opportunity'] }],
  'app.commandStates': [{ app: 'contoso_Support' }],
  'connector.describe': [{ form: 'operations', connector: 'shared_office365users', connectionId: 'shared-office365users-0f8fad5b' }],
  'connection.list': [{}],
  'customApi.list': [{}],
  'language.list': [{}],
  'table.list': [{}],
  'solution.inspect': [{ solution: 'ContosoCore' }],
  'spec.writeDoc': [{ specFile: 'spec.json', envUrl: ENV }],
  'promotion.plan': [{ package: 'pkg.zip', app: 'contoso_Tickets' }],
  'solution.addPage': [{ solutionUniqueName: 'ContosoCore', pageIds: [PAGE], connectionRefs: [] }],
  'dataverse.request': [{ env: ENV, method: 'GET', path: 'accounts' }],
  'dataverse.read': [{ env: ENV, path: 'accounts' }],
  'data.plan': [{ spec: SPEC }],
  'data.add': [{ spec: SPEC }],
  'data.fix': [{ verb: 'plan', appDir: 'app' }],
  'solution.settings': [{ command: 'template', solution: 'ContosoCore' }],
  'dataverseOperation.list': [{}],
  'connectionReference.create': [{ env: ENV, logicalName: 'contoso_office365users', connectorId: '/providers/Microsoft.PowerApps/apis/shared_office365users' }],
  // entities.provision needs its environment only to apply, so both: the applied run takes it, the dry run is answered without it.
  'entities.provision': [{ document: { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, entities: [{ schemaName: 'contoso_task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }], relationships: [] }, apply: true }, { document: { solution: { uniqueName: 'ContosoTasks', publisherPrefix: 'contoso' }, entities: [{ schemaName: 'contoso_task', displayName: 'Task', pluralName: 'Tasks', primaryAttribute: { schemaName: 'contoso_name' }, columns: [] }], relationships: [] }, apply: false }],
  'app.create': [{ env: ENV, name: 'Task Tracker', solution: 'ContosoCore', pageIds: [PAGE] }],
  'page.upload': [{ env: ENV, codeFile: 'page.tsx', appId: APP, addToSitemap: true }],
  'page.command': [{ verb: 'list', args: {} }, { verb: 'download', args: { pageIds: [PAGE], outputDirectory: 'pages' } }],
  'configuration.recover': [{ command: 'inspect', appDir: 'app' }],
};

// What a run needs, as capability-object members: its ports (and the delegates), and its services by the member that carries each.
const SERVICE_MEMBER = { url: 'url', facts: 'pluginVersion' };
const SERVICE_MEMBER_NAMES = Object.values(SERVICE_MEMBER);
const ADMISSION_REFUSALS = [CODES.CAPABILITY_UNAVAILABLE, CODES.SERVICE_UNAVAILABLE, CODES.NOT_ENABLED_IN_PROFILE];
function needs(op, input) {
  const ports = [...(op.legacy && op.legacy.length ? ['legacy'] : []), ...op.capabilities,
    ...op.conditionalCapabilities.filter((c) => c.applies(input)).map((c) => c.capability)];
  const services = [...op.services, ...op.conditionalServices.filter((c) => c.applies(input)).flatMap((c) => c.services)];
  return [...new Set([...ports, ...services.map((s) => SERVICE_MEMBER[s])])];
}

// Memory capabilities: every member read is recorded on the trail, and every method ends the run inside the operation (a throw), so
// a dispatched run fails there, OPERATION_FAILED, after reading its ports — and a refused one has read none.
function memoryHost(profile) {
  const trail = [];
  const port = (name) => new Proxy({}, {
    get(_, key) {
      if (typeof key !== 'string' || key === 'then') return undefined;
      trail.push(`${name}.${key}`);
      return () => { throw new Error(`memory host: ${name}.${key} ends the run`); };
    },
  });
  const members = { profile, url: SERVICES.url, pluginVersion: '1.0.0' };
  for (const name of ['legacy', ...CAPABILITIES]) members[name] = port(name);
  return { members, trail };
}
const without = (members, name) => ({ ...members, [name]: undefined });
// What a host hands with a run beyond the request: options whose every member is a getter that records its read. A refusal of a
// missing capability is decided before any of them is read, so none may run.
function effectfulOptions(touched) {
  const options = {};
  for (const name of ['enabledKinds', 'onWarning', 'invocation', 'unknownOption']) {
    Object.defineProperty(options, name, { enumerable: true, get() { touched.push(`options.${name}`); return undefined; } });
  }
  return options;
}
// The input with one more member, a getter: admission copies the input as data and refuses an accessor without calling it.
function withInputGetter(input, touched) {
  const copy = { ...input };
  Object.defineProperty(copy, 'extra', { enumerable: true, get() { touched.push('input.extra'); return 1; } });
  return copy;
}
const refusalOf = (member) => (member === 'url' || member === 'pluginVersion'
  ? { code: CODES.SERVICE_UNAVAILABLE, key: 'service', name: member === 'url' ? 'url' : 'facts' }
  : { code: CODES.CAPABILITY_UNAVAILABLE, key: 'capability', name: member });

const ROWS = [];
// A profile offers an input only when the operation's cell, and the cell of every variant the input takes, is on, and the profile does
// not keep the operation policy only (app.build under 'hosting': engine-profiles.test.js holds its refusal).
const offered = (profile, op, input) => !policyOnlyIn(profile).includes(op.id) && [op.id, ...(op.variants || []).filter((v) => v.applies(input)).map((v) => v.id)]
  .every((id) => PROFILES[profile].operations[id] === 'on');
for (const op of OPERATIONS) {
  for (const input of INPUTS[op.id]) {
    for (const profile of ['local', 'hosting'].filter((p) => offered(p, op, input))) ROWS.push({ op, input, profile });
  }
}

test('every operation in the registry has an input here, and every operation is on under at least one profile', () => {
  assert.deepEqual(OPERATIONS.map((op) => op.id).filter((id) => !INPUTS[id]), []);
  for (const op of OPERATIONS) assert.ok(ROWS.some((row) => row.op === op), op.id);
});

test('with every member an operation declares, it is dispatched on the memory host; with each one removed, it is refused by that name with nothing read', async () => {
  for (const { op, input, profile } of ROWS) {
    const where = `${op.id} (${profile}, ${JSON.stringify(Object.keys(input))})`;
    if (!op.native) {
      const { members, trail } = memoryHost(profile);
      const answer = await createEngine(members).run({ op: op.id, input });
      // Dispatched: an operation with ports read them (the memory host ends the run there, so it answers what its own run makes of that,
      // never an admission refusal); one with none answers.
      if (needs(op, input).some((member) => !SERVICE_MEMBER_NAMES.includes(member))) {
        assert.notDeepEqual(trail, [], `${where} reached its ports: ${JSON.stringify(answer.error)}`);
        assert.ok(answer.ok || !ADMISSION_REFUSALS.includes(answer.error.code), `${where} runs: ${JSON.stringify(answer.error)}`);
      } else {
        assert.equal(answer.ok, true, `${where} runs: ${JSON.stringify(answer.error)}`);
      }
    }
    for (const member of needs(op, input)) {
      const { members, trail } = memoryHost(profile);
      const engine = createEngine(without(members, member));
      const touched = [];
      const { code, key, name } = refusalOf(member);
      for (const options of [undefined, effectfulOptions(touched)]) {
        const answer = await engine.run({ op: op.id, input }, options);
        assert.equal(answer.ok, false, `${where} without ${member}`);
        assert.equal(answer.error.code, code, `${where} without ${member}: ${JSON.stringify(answer.error)}`);
        assert.deepEqual(answer.error.details, { operation: op.id, [key]: name }, `${where} without ${member}`);
      }
      // An input getter is admission's to refuse (the input is copied as data), and it is refused without being called.
      const refused = await engine.run({ op: op.id, input: withInputGetter(input, touched) }, effectfulOptions(touched));
      assert.equal(refused.error.code, CODES.INVALID_INPUT, `${where} without ${member}, an input getter: ${JSON.stringify(refused.error)}`);
      assert.deepEqual(touched, [], `${where} without ${member}: no option or input getter of the host's runs before the refusal`);
      assert.deepEqual(trail, [], `${where} without ${member}: nothing is read`);
    }
  }
});

test('each member is read once, by name, at composition; a run reads the host object no more, and an unnamed member never', async () => {
  const reads = [];
  const { members } = memoryHost('hosting');
  const host = new Proxy({ ...members, unknown: 'never read' }, {
    get(target, key) { reads.push(key); return target[key]; },
    ownKeys() { throw new Error('the host object is not enumerated'); },
  });
  const engine = createEngine(host);
  assert.deepEqual(reads, ['profile', 'diagnostics', 'rollout', 'sdk', 'url', 'pluginVersion', 'legacy', ...CAPABILITIES, 'tokens', 'redact', 'inputs']);
  reads.length = 0;
  assert.equal((await engine.run({ op: 'spec.validate', input: { spec: SPEC } })).ok, true);
  await engine.run({ op: 'table.list', input: {} });
  engine.describe();
  assert.deepEqual(reads, [], 'no run reads the host object again');
});

test('the members present are the capabilities: describe lists them, and an absent (undefined or null) one is not offered', () => {
  const { members } = memoryHost('hosting');
  const all = createEngine(members).describe();
  assert.deepEqual(all.capabilities, [...CAPABILITIES]);
  const bare = createEngine({ profile: 'hosting', environment: null, files: undefined }).describe();
  assert.deepEqual(bare.capabilities, []);
  assert.deepEqual(bare.operations.map((o) => o.id), ['spec.render'], 'with no service and no capability, only the views that need none');
});

test('composition refuses, synchronously: an unknown profile, and a member of the wrong kind by its name', () => {
  assert.throws(() => createEngine({}), (e) => e instanceof TypeError && /unknown profile undefined/.test(e.message));
  assert.throws(() => createEngine(undefined), /unknown profile undefined/);
  assert.throws(() => createEngine({ profile: 'hosting', environment: 'https://contoso.crm.dynamics.com' }),
    (e) => e instanceof TypeError && e.code === 'PORT_MISSING' && e.ports.join() === 'environment');
  assert.throws(() => createEngine({ profile: 'hosting', url: {} }), /services\.url/);
  assert.throws(() => createEngine({ profile: 'hosting', pluginVersion: '3oops' }), /pluginVersion/);
  assert.throws(() => createEngine({ profile: 'hosting', diagnostics: 'full' }), /local-host choice/);
});

// The members are taken through the one port check (support/required-ports.js takePorts): what it refuses, composition refuses — a
// revoked Proxy (object or function), a list, a primitive — and one refusal names every bad member, in the order they are read.
test('the members are taken through takePorts: every bad member is named in one PORT_MISSING at composition', () => {
  const revokedObject = Proxy.revocable({}, {});
  revokedObject.revoke();
  const revokedFunction = Proxy.revocable(() => {}, {});
  revokedFunction.revoke();
  const bad = { files: [], environment: revokedObject.proxy, external: revokedFunction.proxy, journal: 7, redact: 'scrub' };
  assert.throws(() => createEngine({ profile: 'hosting', ...bad }), (e) => e instanceof TypeError && e.code === 'PORT_MISSING'
    && e.ports.join() === ['legacy', ...CAPABILITIES, 'tokens', 'redact'].filter((name) => name in bad).join());
  // An object or a function is held as it was handed: a live one composes, and is a capability.
  const engine = createEngine({ profile: 'hosting', environment: new Proxy({}, {}), files: Object.assign(() => {}, { read() {} }), redact: (text) => text });
  assert.deepEqual(engine.describe().capabilities, CAPABILITIES.filter((name) => name === 'environment' || name === 'files'));
});

// "Absent is undefined or null" holds for every member: null composes exactly as the member left out, and a hosted engine's
// diagnostics stay safe.
// table.list is 'later' under the registered hosting profile, so the hosting runs take a copy with its cell on.
test('null is absent for diagnostics, sdk and inputs, as for every other member', async () => {
  const opened = registeredEngine({ hostingOn: ['table.list'] }).engine.createEngine;
  for (const profile of ['local', 'hosting']) {
    const make = profile === 'hosting' ? opened : createEngine;
    const throwing = new Proxy({}, { get: (_, key) => (typeof key === 'string' && key !== 'then' ? () => { throw new Error('the host\'s own words'); } : undefined) });
    const failing = { environment: throwing, url: SERVICES.url };
    const omitted = make({ profile, ...failing });
    const omittedAnswer = await omitted.run({ op: 'table.list', input: {} });
    assert.equal(omittedAnswer.error.code, CODES.OPERATION_FAILED);
    for (const name of ['diagnostics', 'sdk', 'inputs']) {
      const engine = make({ profile, ...failing, [name]: null });
      assert.deepEqual(engine.describe(), omitted.describe(), `${profile}, ${name}: null`);
      assert.deepEqual(await engine.run({ op: 'table.list', input: {} }), omittedAnswer, `${profile}, ${name}: null`);
    }
  }
});

// The overload is chosen by how many arguments were given: any call with a second argument is the earlier pair, which reads its
// profile from the second argument first, so `undefined` there refuses before the first argument is looked at.
test('a call with a second argument is the two-argument form, even when that argument is undefined', () => {
  const reads = [];
  const watched = new Proxy({ profile: 'local' }, { get(target, key) { reads.push(key); return target[key]; } });
  assert.throws(() => createEngine(watched, undefined), (e) => e instanceof TypeError && /unknown profile undefined/.test(e.message));
  assert.deepEqual(reads, [], 'the pair form reads no port before its profile');
  assert.throws(() => createEngine({ profile: 'local' }, undefined), /unknown profile undefined/);
  assert.equal(createEngine({ profile: 'local' }).describe().profile.name, 'local');
});

// describe() says what run() does: under the local profile too, the files port is a member like any other, so a host that does not
// hand it is not offered the operation that needs it, and is refused it by name.
test('the local profile without files does not offer app.plan, and refuses it by name before any option is read', async () => {
  const engine = createEngine({ profile: 'local', environment: {}, url: SERVICES.url, pluginVersion: '1.0.0' });
  assert.ok(!engine.describe().operations.some((o) => o.id === 'app.plan'));
  assert.ok(createEngine({ profile: 'local', files: {}, environment: {}, url: SERVICES.url, pluginVersion: '1.0.0' }).describe().operations.some((o) => o.id === 'app.plan'));
  const touched = [];
  const answer = await engine.run({ op: 'app.plan', input: INPUTS['app.plan'][0] }, effectfulOptions(touched));
  assert.equal(answer.error.code, CODES.CAPABILITY_UNAVAILABLE);
  assert.deepEqual(answer.error.details, { operation: 'app.plan', capability: 'files' });
  assert.deepEqual(touched, []);
});

test('the two-argument form composes the same engine as the one object', async () => {
  const { members } = memoryHost('hosting');
  const { profile, url, pluginVersion, ...ports } = members;
  const pair = createEngine(ports, { profile, capabilities: Object.keys(ports), services: { url, facts: { pluginVersion } } });
  const one = createEngine(members);
  assert.deepEqual(pair.describe(), one.describe());
  for (const request of [{ op: 'spec.validate', input: { spec: SPEC } }, { op: 'table.list', input: {} }, { op: 'dataverse.request', input: { env: ENV, method: 'GET', path: '/x' } }]) {
    assert.deepEqual(await pair.run(request), await one.run(request), request.op);
  }
  assert.equal(createEngine.length, 2);
});
