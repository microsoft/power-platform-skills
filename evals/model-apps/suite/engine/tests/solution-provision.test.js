'use strict'; // @test area=engine-core layer=unit kind=behaviour
// solution.provision (engine/operations/solution-provision.js) run through the engine's one pipeline (createEngine: profile and
// policy, snapshot, input shape, pinned ports, redaction, the safe envelope) — under 'local', as the command line runs it
// (scripts/provision-solution.js), and under 'hosting' with its cell opened (the registered hosting profile has it off: the service
// creates the solution), where it runs when the host supplies an environment port:
//   - a catalogue that registers it (and app.list) loads: an operation that reads no App Spec (request-policy.js NO_SPEC) may
//     declare `features: 'none'`, while any other featureless operation still stops the engine at load;
//   - a host with no environment port is refused CAPABILITY_UNAVAILABLE naming it, under the safe envelope too, before any call;
//   - an invalid unique name is refused before any call, and under 'safe' its finding survives the projection;
//   - no publisher is INVALID_INPUT after the reads only; a failed create is OPERATION_FAILED with its text under 'full';
//   - each run sends its own publisher column list: a port that edits what it is handed cannot change the next run's request.
// What the command line sends over HTTP is pinned by scripts/tests/write-scripts-pinned.test.js; the same requests leaving a
// bare-V8 host are proven by engine/tests/write-ops-bare-v8.test.js.
const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { registeredEngine, commandLineEntry } = require('./helpers/registered-engine.js');

// The registered hosting profile has these cells 'later' or 'off' (engine/tests/hosted-scope.test.js); the engine here opens them
// (helpers/registered-engine.js hostingOn), so the hosted path a later change enables stays proved: safe diagnostics, the same ports.
const { engine: E, engineDir } = registeredEngine({ hostingOn: ['solution.provision'] });
const PUB = { publisherid: '2b1c0000-0000-4000-8000-0000000000a1', uniquename: 'contoso', customizationprefix: 'cto' };
const INPUT = { uniqueName: 'ContosoCore', friendlyName: 'Contoso Core', publisherUniqueName: 'contoso' };

/** An in-memory environment port answering from `publishers`; every call recorded as plain data. */
function memoryEnvironment(publishers = [PUB], fail = {}) {
  const calls = [];
  const port = {
    async queryRecords(table, options) {
      calls.push(['queryRecords', table, JSON.parse(JSON.stringify(options))]);
      if (table !== 'publisher') return [];
      if (/uniquename eq/.test(options.filter)) return publishers.filter((p) => options.filter.includes(`'${p.uniquename}'`));
      return publishers.slice(0, 1);
    },
    async createSolution(request) {
      calls.push(['createSolution', JSON.parse(JSON.stringify(request))]);
      if (fail.createSolution) throw new Error(fail.createSolution);
      return { id: '5a1e0000-0000-4000-8000-000000000001' };
    },
  };
  return { port, calls };
}
const engineOver = (profile, port, entry = E) => entry.createEngine(port ? { environment: port } : {}, {
  profile, capabilities: port ? ['environment'] : [], diagnostics: profile === 'local' ? 'full' : 'safe',
});

test('solution.provision: a catalogue that registers it loads, and both profiles list it', () => {
  for (const profile of ['local', 'hosting']) {
    const ids = engineOver(profile, memoryEnvironment().port).describe().operations.map((o) => o.id);
    assert.ok(ids.includes('solution.provision'), `${profile} lists solution.provision`);
  }
});

test('the featureless-operation guard still stops the engine at load for an operation that is neither an author nor in NO_SPEC', () => {
  const planted = fs.readFileSync(path.join(engineDir, 'operations', 'solution-provision.js'), 'utf8').replace("id: 'solution.provision'", "id: 'zz.planted'");
  const entry = { id: 'zz.planted', order: 9990, module: 'zz-planted.js', policyOnly: false, variants: [], local: { 'zz.planted': 'on' }, hosting: { 'zz.planted': 'off' }, reasons: { local: {}, hosting: { 'zz.planted': 'planted' } } };
  assert.throws(
    () => registeredEngine({ plant: { 'operations/zz-planted.js': planted, 'operations/catalog/zz.planted.json': JSON.stringify(entry) } }),
    /features 'none'.*zz\.planted/,
  );
});

test('an operation in NO_SPEC that takes a spec stops the engine at load: the policy never judges a NO_SPEC request\'s spec', () => {
  // A deliberate violation: solution.provision (in NO_SPEC) planted with a `spec` input. Were it to load, a spec the profile refuses
  // would reach the operation unjudged, because decideRequest allows a NO_SPEC request without reading its features.
  const own = fs.readFileSync(path.join(engineDir, 'operations', 'solution-provision.js'), 'utf8');
  const planted = own.replace(/properties: \{/, "properties: {\n      spec: { type: 'object' },");
  assert.notEqual(planted, own, 'the plant must change the input');
  assert.throws(() => registeredEngine({ plant: { 'operations/solution-provision.js': planted } }), /NO_SPEC.*take a spec.*solution\.provision/);
});

test('a NO_SPEC operation does not read the enabledKinds hook, which only the policy of a spec would use', async () => {
  const envelope = await engineOver('local', null).run({ op: 'app.list', input: {} }, { enabledKinds: () => {} });
  assert.notEqual(envelope.error && envelope.error.code, 'INVALID_INPUT', JSON.stringify(envelope.error));
});

test('an existing operation answers the same with the new operations registered', async () => {
  const live = require('../../../../../plugins/model-apps/engine/index.js');
  const spec = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, 'samples', 'app-spec.support-desk.json'), 'utf8'));
  const run = (api) => api.createEngine({}, { profile: 'hosting' }).run({ op: 'spec.validate', input: { spec } });
  assert.deepEqual(await run(E), await run(live));
});

test('solution.provision: with no environment port it is refused CAPABILITY_UNAVAILABLE naming the port, under the safe envelope too', async () => {
  for (const profile of ['local', 'hosting']) {
    const answer = await engineOver(profile, null).run({ op: 'solution.provision', input: INPUT });
    assert.equal(answer.ok, false);
    assert.equal(answer.error.code, 'CAPABILITY_UNAVAILABLE', profile);
    assert.equal(answer.error.outcome, 'nothing', profile);
    assert.equal(answer.error.details.capability, 'environment', profile);
  }
});

test('solution.provision: an invalid unique name is refused before any call, and its finding survives the safe envelope', async () => {
  const env = memoryEnvironment();
  const full = await engineOver('local', env.port).run({ op: 'solution.provision', input: { ...INPUT, uniqueName: '1Bad' } });
  assert.equal(full.error.code, 'INVALID_INPUT');
  assert.equal(full.error.message, 'uniqueName "1Bad" must start with a letter and contain only letters, digits, and underscores (no spaces or hyphens)');
  const safe = await engineOver('hosting', env.port).run({ op: 'solution.provision', input: { ...INPUT, uniqueName: '1Bad' } });
  assert.equal(safe.error.code, 'INVALID_INPUT');
  assert.equal(safe.error.outcome, 'nothing');
  assert.deepEqual(safe.error.details.findings.map((f) => f.path), [['uniqueName']]);
  assert.deepEqual(env.calls, []);
});

test('solution.provision: no publisher is refused after the reads; a failed create is OPERATION_FAILED with its text', async () => {
  const env = memoryEnvironment();
  const none = await engineOver('hosting', env.port).run({ op: 'solution.provision', input: { ...INPUT, publisherUniqueName: 'nobody' } });
  assert.equal(none.error.code, 'INVALID_INPUT');
  assert.deepEqual(none.error.details.findings.map((f) => f.path), [['publisherUniqueName']]);
  assert.deepEqual(env.calls.map(([m]) => m), ['queryRecords']);
  const refused = memoryEnvironment([PUB], { createSolution: 'HTTP 403 from https://contoso.crm.dynamics.com/api/data/v9.0/solutions: denied' });
  // The command line's answer (its host reads its own engine's answers: helpers/registered-engine.js commandLineEntry): the thrown
  // value is the cause. A host that embeds the engine is answered the failure's text, read, without it.
  const failed = await engineOver('local', refused.port, commandLineEntry(engineDir)).run({ op: 'solution.provision', input: INPUT });
  const embedded = await engineOver('local', memoryEnvironment([PUB], { createSolution: 'HTTP 403 from https://contoso.crm.dynamics.com/api/data/v9.0/solutions: denied' }).port).run({ op: 'solution.provision', input: INPUT });
  assert.equal(embedded.error.message, failed.error.message);
  assert.equal(Object.getOwnPropertyDescriptor(embedded.error, 'cause'), undefined);
  assert.equal(failed.error.code, 'OPERATION_FAILED');
  assert.equal(failed.error.cause.message, 'HTTP 403 from https://contoso.crm.dynamics.com/api/data/v9.0/solutions: denied');
});

test('solution.provision: each run sends its own publisher column list', async () => {
  const env = memoryEnvironment();
  const editing = { ...env.port, async queryRecords(table, options) { const rows = await env.port.queryRecords(table, options); options.select.push('extra'); return rows; } };
  const engine = engineOver('local', editing);
  assert.equal((await engine.run({ op: 'solution.provision', input: INPUT })).ok, true);
  assert.equal((await engine.run({ op: 'solution.provision', input: INPUT })).ok, true);
  const selects = env.calls.filter(([m]) => m === 'queryRecords').map(([, , o]) => o.select.join(','));
  assert.deepEqual(selects, ['publisherid,uniquename,customizationprefix', 'publisherid,uniquename,customizationprefix']);
});
