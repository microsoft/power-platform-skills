'use strict'; // @test area=engine-core layer=unit kind=behaviour
// solution.provision (engine/operations/solution-provision.js) run through the engine's one pipeline (createEngine: profile and
// policy, snapshot, input shape, pinned ports, redaction, the safe envelope) — under 'local', as the command line runs it
// (scripts/provision-solution.js), and under 'hosting' with its cell opened (the registered hosting profile has it off: the service
// creates the solution), where it runs when the host supplies an environment port:
//   - a catalogue that registers it (and app.list) loads: an operation that reads no App Spec (request-policy.js NO_SPEC) may
//     declare `features: 'none'`, while any other featureless operation is still refused: by the check of every descriptor, and
//     at every ask for it (a descriptor is loaded, and checked, when its operation is first asked for), where a host that embeds the
//     engine is rejected under 'full' with the engine's own neutral RUN_FAILED, never the defect's text or the error itself;
//   - a host with no environment port is refused CAPABILITY_UNAVAILABLE naming it, under the safe envelope too, before any call;
//   - an invalid unique name is refused before any call, and under 'safe' its finding survives the projection;
//   - no publisher is INVALID_INPUT after the reads only; a failed create is OPERATION_FAILED with its text under 'full';
//   - each run sends its own publisher column list: a port that edits what it is handed cannot change the next run's request.
// What the command line sends over HTTP is pinned by scripts/tests/cli/write-scripts-pinned.test.js; the same requests leaving a
// bare-V8 host are proven by engine/tests/write-ops-bare-v8.test.js.
const { PLUGIN_ROOT } = require('../../scripts/tests/helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { registeredEngine, commandLineEntry } = require('./helpers/registered-engine.js');
const catalog = require('../../scripts/tests/helpers/operations-catalog.js');
const { SERVICES } = require('./helpers/node-url-facts.js');
const { planSpec } = require('./helpers/plan-files.js');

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
// A public full run of an operation whose descriptor cannot be loaded or checked: a fresh rejection of the engine's making (its one
// final hand-over, engine/redaction.js finish), with none of the defect's text and no cause. The defect is named by the catalogue's check.
const outside = (defect) => (error) => error instanceof Error && error.code === 'RUN_FAILED' && Object.getOwnPropertyDescriptor(error, 'cause') === undefined
  && error.message === 'the run failed outside its operation; what was thrown is not handed back' && !defect.test(error.message);
const engineOver = (profile, port, entry = E) => entry.createEngine(port ? { environment: port } : {}, {
  profile, capabilities: port ? ['environment'] : [], diagnostics: profile === 'local' ? 'full' : 'safe',
});

test('solution.provision: a catalogue that registers it loads, and both profiles list it', () => {
  for (const profile of ['local', 'hosting']) {
    const ids = engineOver(profile, memoryEnvironment().port).describe().operations.map((o) => o.id);
    assert.ok(ids.includes('solution.provision'), `${profile} lists solution.provision`);
  }
});

// A descriptor is loaded, and checked, when its operation is first asked for (engine/operations/registry.js), so a defective one no
// longer stops the engine loading. It is stopped in the two places that matter: the check of every descriptor, which the catalogue's
// `--check` and its test run, and every ask for that operation — a run of it never starts. The public entry's runs are handed the
// engine's neutral rejection (`outside`), not the defect: the command line, which reads its own answers, is handed the defect itself
// (scripts/tests/engine-core/engine-lazy-operations.test.js).
async function refusedEverywhere(plant, op, defect) {
  const planted = registeredEngine({ plant });
  assert.throws(() => catalog.checkDescriptors(path.dirname(planted.engineDir)), defect, 'the check of every descriptor');
  const { port, calls } = memoryEnvironment();
  const engine = planted.engine.createEngine({ environment: port }, { profile: 'local', capabilities: ['environment'], diagnostics: 'full' });
  // Each run is handed a rejection of its own: one Error shared between runs would carry one run's state into the next.
  const caught = [];
  const keep = (error) => { caught.push(error); return outside(defect)(error); };
  await assert.rejects(engine.run({ op, input: INPUT }), keep, 'a run of the operation');
  await assert.rejects(engine.run({ op, input: INPUT }), keep, 'a second run of it');
  assert.equal(caught.length, 2);
  assert.notStrictEqual(caught[0], caught[1], 'the second run is handed a fresh rejection, not the first run\'s');
  assert.deepEqual(calls, [], 'nothing was called');
  // Another operation of the same engine runs, to success: one descriptor's defect is that operation's alone.
  const other = planted.engine.createEngine({}, { profile: 'local', diagnostics: 'full', services: SERVICES });
  const validated = await other.run({ op: 'spec.validate', input: { spec: planSpec() } });
  assert.deepEqual([validated.ok, validated.op, validated.result && validated.result.ok], [true, 'spec.validate', true], JSON.stringify(validated.error || validated.result));
}

test('the featureless-operation guard still refuses an operation that is neither an author nor in NO_SPEC', async () => {
  const planted = fs.readFileSync(path.join(engineDir, 'operations', 'solution-provision.js'), 'utf8').replace("id: 'solution.provision'", "id: 'zz.planted'");
  const entry = { id: 'zz.planted', order: 9990, module: 'zz-planted.js', policyOnly: false, variants: [], local: { 'zz.planted': 'on' }, hosting: { 'zz.planted': 'off' }, reasons: { local: {}, hosting: { 'zz.planted': 'planted' } } };
  await refusedEverywhere({ 'operations/zz-planted.js': planted, 'operations/catalog/zz.planted.json': JSON.stringify(entry) }, 'zz.planted', /features 'none'.*zz\.planted/);
});

// A descriptor's input must say what it takes: every operation's input names are what a refusal may quote, and an input with no
// `properties` is not a shape the engine can check a request against.
test('an operation whose input declares no properties is refused, by the check and at each run, before its port is called', async () => {
  const own = fs.readFileSync(path.join(engineDir, 'operations', 'app-list.js'), 'utf8');
  const planted = `${own}\nmodule.exports = { ...module.exports, input: { type: 'object' } };\n`;
  await refusedEverywhere({ 'operations/app-list.js': planted }, 'app.list', /app\.list.*input.*properties/);
});

// What a request is checked against is read off the input by the engine at every run (input-shape.js inputIssues: `required`, each
// property's `type` and `enum`; safe-envelope.js: the property names). A descriptor that leaves one of them out, or mis-shapes it, is
// refused where every descriptor is checked — not when a request first makes the engine read it.
for (const [what, input, defect] of [
  ['leaves out the list of what is required', "{ type: 'object', properties: module.exports.input.properties }", /app\.list.*input\.required/],
  ['requires a name it does not declare', "{ ...module.exports.input, required: ['nowhere'] }", /app\.list.*input\.required.*nowhere/],
  ['gives a property no type the engine knows', "{ ...module.exports.input, properties: { ...module.exports.input.properties, env: { type: 'text' } } }", /app\.list.*input\.properties\.env.*type/],
  ['gives a property an enum that is not a list', "{ ...module.exports.input, properties: { ...module.exports.input.properties, env: { type: 'string', enum: 'one' } } }", /app\.list.*input\.properties\.env.*enum/],
  ['lists \'any\' among a property\'s types, which the engine compares as a name no value has', "{ ...module.exports.input, properties: { ...module.exports.input.properties, env: { type: ['any'] } } }", /app\.list.*input\.properties\.env.*type/],
  ['gives a property an enum beside type \'any\', which the engine never applies', "{ ...module.exports.input, properties: { ...module.exports.input.properties, env: { type: 'any', enum: ['a'] } } }", /app\.list.*input\.properties\.env.*enum/],
]) {
  test(`an operation whose input ${what} is refused, by the check and at each run, before its port is called`, async () => {
    const own = fs.readFileSync(path.join(engineDir, 'operations', 'app-list.js'), 'utf8');
    await refusedEverywhere({ 'operations/app-list.js': `${own}\nmodule.exports = { ...module.exports, input: ${input} };\n` }, 'app.list', defect);
  });
}

// What the engine calls is checked too: a descriptor whose run is not a function is refused by the catalogue's check and at each run,
// before a port is read (the engine pins an operation's ports only once it is admitted).
test('an operation whose run is not a function is refused, by the check and at each run, before its port is read', async () => {
  const own = fs.readFileSync(path.join(engineDir, 'operations', 'app-list.js'), 'utf8');
  await refusedEverywhere({ 'operations/app-list.js': `${own}\nmodule.exports = { ...module.exports, run: null };\n` }, 'app.list', /app\.list.*run must be a function/);
});

// What the check refuses, the engine never starts on: no port of the operation is READ (the engine reads an operation's port
// methods only once its descriptor is checked and its request admitted), let alone called. The port here answers every read and
// records it; the control is the same request to the descriptor as shipped, which does read it.
for (const [what, plantedTail, defect] of [
  ['whose run is a class', 'module.exports = { ...module.exports, run: class Run {} };', /app\.list.*run must be a function/],
  ['with a hidden input property the engine could not print', "module.exports = { ...module.exports, input: { ...module.exports.input, properties: Object.defineProperty({ ...module.exports.input.properties }, 'search', { value: { type: 'string', enum: [{ toString: null }] }, enumerable: false }) } };", /app\.list.*input\.properties\.search/],
]) {
  test(`an operation ${what} is refused, by the check and at each run, before any port of it is read`, async () => {
    const own = fs.readFileSync(path.join(engineDir, 'operations', 'app-list.js'), 'utf8');
    const recorded = () => {
      const reads = [];
      const port = new Proxy({}, {
        get: (_, name) => { reads.push(String(name)); return async () => []; },
        has: () => true,
        getOwnPropertyDescriptor: (_, name) => { reads.push(String(name)); return { value: async () => [], writable: true, enumerable: true, configurable: true }; },
      });
      return { port, reads };
    };
    const request = { op: 'app.list', input: { search: 'a' } };
    const planted = registeredEngine({ plant: { 'operations/app-list.js': `${own}\n${plantedTail}\n` } });
    assert.throws(() => catalog.checkDescriptors(path.dirname(planted.engineDir)), defect, 'the check of every descriptor');
    const refused = recorded();
    const engine = planted.engine.createEngine({ environment: refused.port }, { profile: 'local', capabilities: ['environment'], diagnostics: 'full' });
    const before = refused.reads.length;
    await assert.rejects(engine.run(request), outside(defect), 'a run of the operation');
    await assert.rejects(engine.run(request), outside(defect), 'a second run of it');
    assert.deepEqual(refused.reads.slice(before), [], 'a port was read for an operation that was refused');
    const shipped = recorded();
    const real = E.createEngine({ environment: shipped.port }, { profile: 'local', capabilities: ['environment'], diagnostics: 'full' });
    const start = shipped.reads.length;
    await real.run(request).catch(() => {});
    assert.ok(shipped.reads.length > start, 'control: the shipped operation reads its port');
  });
}

// One check, wherever a checked descriptor is asked for: the registry's lookup and the engine's give the same verdict, the checks
// that are the engine's own (the services and the run context a descriptor declares) included.
test('the registry\'s lookup refuses what the engine\'s check refuses: an operation that names a service the engine does not have', () => {
  const own = fs.readFileSync(path.join(engineDir, 'operations', 'app-list.js'), 'utf8');
  const planted = registeredEngine({ plant: { 'operations/app-list.js': `${own}\nmodule.exports = { ...module.exports, services: ['no-such-service'] };\n` } });
  const registry = require(path.join(planted.engineDir, 'operations', 'registry.js'));
  assert.throws(() => planted.engine.checkedOperation('app.list'), /no-such-service/);
  assert.throws(() => registry.findOperation('app.list'), /no-such-service/);
  assert.throws(() => registry.allOperations(), /no-such-service/);
});

test('an operation in NO_SPEC that takes a spec is refused: the policy never judges a NO_SPEC request\'s spec', async () => {
  // A deliberate violation: solution.provision (in NO_SPEC) planted with a `spec` input. Were it to run, a spec the profile refuses
  // would reach the operation unjudged, because decideRequest allows a NO_SPEC request without reading its features.
  const own = fs.readFileSync(path.join(engineDir, 'operations', 'solution-provision.js'), 'utf8');
  const planted = own.replace(/properties: \{/, "properties: {\n      spec: { type: 'object' },");
  assert.notEqual(planted, own, 'the plant must change the input');
  await refusedEverywhere({ 'operations/solution-provision.js': planted }, 'solution.provision', /NO_SPEC.*take a spec.*solution\.provision/);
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
