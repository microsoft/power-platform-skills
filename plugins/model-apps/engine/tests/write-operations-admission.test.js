'use strict'; // @test area=engine-core layer=unit kind=behaviour
// What the operations folded from the command line's write scripts declare and answer before and around their run, held to the
// sibling operations' rules (connectionReference.create, app.plan, spec.lint):
//   - app.create declares the fields its command always hands on as required, so a request without them is refused INVALID_INPUT at
//     admission, before the profile or a capability is looked at, and describe() names them;
//   - entities.provision needs its environment only to apply: a dry run is admitted without it, an applied run is refused naming it;
//   - dataverseOperation.list answers a catalogue it cannot read with `details.reason: 'catalogue_unavailable'`.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const { registeredEngine } = require('./helpers/registered-engine.js');

const { engine: E, engineDir } = registeredEngine();
const FACTS = { pluginVersion: '0.0.0-test' };
const engineWith = (capabilities, profile = 'local') => E.createEngine({}, {
  profile, capabilities, diagnostics: profile === 'local' ? 'full' : 'safe', services: { facts: FACTS },
});

test('app.create requires env, name, solution and pageIds: {} is INVALID_INPUT at admission, under each profile, and describe() names them', async () => {
  const described = engineWith(['environment']).describe().operations.find((o) => o.id === 'app.create');
  assert.deepEqual(described.input.required, ['env', 'name', 'solution', 'pageIds']);
  for (const [profile, capabilities] of [['local', []], ['local', ['environment']], ['hosting', []]]) {
    const answer = await engineWith(capabilities, profile).run({ op: 'app.create', input: {} });
    assert.equal(answer.ok, false, `${profile} ${capabilities}`);
    assert.equal(answer.error.code, 'INVALID_INPUT', `${profile} ${capabilities}: ${answer.error.message}`);
  }
});

test('entities.provision asks for its environment only to apply: a dry run is admitted without it', async () => {
  const document = {
    solution: { uniqueName: 'ContosoSolution', publisherPrefix: 'cto' },
    entities: [{ schemaName: 'cto_ticket', displayName: 'Ticket', pluralName: 'Tickets', primaryAttribute: { schemaName: 'cto_name' }, columns: [] }],
    relationships: [],
  };
  const dry = await engineWith([]).run({ op: 'entities.provision', input: { document, apply: false } });
  assert.equal(dry.ok, true, dry.ok ? '' : dry.error.message);
  assert.equal(dry.result.dryRun, true);
  const applied = await engineWith([]).run({ op: 'entities.provision', input: { document, apply: true } });
  assert.equal(applied.ok, false);
  assert.equal(applied.error.code, 'CAPABILITY_UNAVAILABLE');
  const described = engineWith(['environment']).describe().operations.find((o) => o.id === 'entities.provision');
  assert.deepEqual(described.capabilities, []);
});

test('dataverseOperation.list answers a catalogue it cannot read with details.reason catalogue_unavailable', async () => {
  // The catalogue module, replaced in the module cache by one whose read throws, before the listing first loads it.
  const file = path.join(engineDir, 'contract', 'dataverse-operations.js');
  const held = require.cache[file];
  const stub = new Module(file);
  Object.assign(stub, { filename: file, loaded: true, exports: { getDataverseOperationCatalogue() { throw new Error('unreadable'); } } });
  require.cache[file] = stub;
  try {
    const answer = await engineWith([]).run({ op: 'dataverseOperation.list', input: {} });
    assert.equal(answer.ok, false);
    assert.equal(answer.error.code, 'OPERATION_FAILED');
    assert.deepEqual(answer.error.details, { reason: 'catalogue_unavailable' });
  } finally {
    if (held) require.cache[file] = held; else delete require.cache[file];
  }
});
