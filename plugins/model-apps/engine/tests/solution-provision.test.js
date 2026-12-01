'use strict'; // @test area=engine-core layer=engine kind=contract
// solution.provision (engine/operations/solution-provision.js), run through engine/direct-run.js as its command line
// (scripts/provision-solution.js) runs it: its descriptor is well formed; a host that supplies no environment port, or one without
// a method the operation calls, is refused CAPABILITY_UNAVAILABLE naming the port before any call; an invalid unique name is
// refused before any call; and — the bare-V8 proof — the operation run in a hosted realm (the hosting worker's globals only) makes
// the SAME calls on its environment port, in the same order with the same arguments, and answers the same, as it does on Node.
// The entry script is not required here (an engine test must not reach a Node host adapter); what it sends over HTTP is pinned by
// scripts/tests/write-scripts-pinned.test.js (golden/write-pins-provision-solution.json).
//
// The operation is not in the generated registry yet (engine/operations/index.js is written from catalog/*.json at integration),
// so the hosting profile's cell for it is not read here: its catalog file, catalog/solution.provision.json, turns it on.
const test = require('node:test');
const assert = require('node:assert/strict');
const op = require('../operations/solution-provision.js');
const { runDirect } = require('../direct-run.js');
const { checkDescriptor } = require('../operations/registry.js');
const { createHostedRealm } = require('./helpers/hosted-realm.js');
const { createRealmCopy } = require('./helpers/realm-copy.js');

const PUB = { publisherid: '2b1c0000-0000-4000-8000-0000000000a1', uniquename: 'contoso', customizationprefix: 'cto' };

/**
 * An in-memory environment port: answers each queryRecords from `world` and records every call as [method, ...args] (plain data,
 * so a trace made in the realm compares with one made here). `fail` names a method that rejects with an Error of that text.
 */
function memoryEnvironment(world = {}, fail = {}) {
  const calls = [];
  const port = {
    async queryRecords(table, options) {
      calls.push(['queryRecords', table, JSON.parse(JSON.stringify(options))]);
      if (fail.queryRecords) throw new Error(fail.queryRecords);
      if (table === 'solution') return world.defaultSolutionPublisher ? [{ _publisherid_value: world.defaultSolutionPublisher }] : [];
      if (table === 'publisher') {
        if (/uniquename eq/.test(options.filter)) return (world.publishers || []).filter((p) => options.filter.includes(`'${p.uniquename}'`));
        if (/publisherid eq/.test(options.filter)) return (world.publishers || []).filter((p) => options.filter.endsWith(p.publisherid));
        return (world.publishers || []).slice(0, 1);
      }
      return [];
    },
    async createSolution(request) {
      calls.push(['createSolution', JSON.parse(JSON.stringify(request))]);
      if (fail.createSolution) throw new Error(fail.createSolution);
      return { id: '5a1e0000-0000-4000-8000-000000000001' };
    },
  };
  return { port, calls };
}

const CASES = [
  { name: 'named publisher', input: { uniqueName: 'ContosoCore', friendlyName: 'Contoso Core', publisherUniqueName: 'contoso', version: '2.0.0.0', description: 'Caf\u00e9' }, world: { publishers: [PUB] } },
  { name: 'default publisher', input: { uniqueName: 'ContosoCore', friendlyName: 'Contoso Core' }, world: { publishers: [PUB], defaultSolutionPublisher: PUB.publisherid } },
  { name: 'fallback publisher', input: { uniqueName: 'ContosoCore', friendlyName: 'Contoso Core' }, world: { publishers: [PUB] } },
  { name: 'no publisher', input: { uniqueName: 'ContosoCore', friendlyName: 'Contoso Core', publisherUniqueName: 'nobody' }, world: { publishers: [PUB] } },
  { name: 'invalid unique name', input: { uniqueName: 'Contoso Core!', friendlyName: 'Contoso Core' }, world: { publishers: [PUB] } },
  { name: 'create refused', input: { uniqueName: 'ContosoCore', friendlyName: 'Contoso Core', publisherUniqueName: 'contoso' }, world: { publishers: [PUB] }, fail: { createSolution: 'HTTP 403 from https://contoso.crm.dynamics.com/api/data/v9.0/solutions: Principal user is missing prvCreateSolution privilege.' } },
];

const plainError = ({ code, message, outcome, details }) => (details === undefined ? { code, message, outcome } : { code, message, outcome, details });
async function onNode(c) {
  const env = memoryEnvironment(c.world, c.fail);
  const answer = await runDirect(op, { input: c.input, ports: { environment: env.port } });
  return { answer: answer.ok ? answer : { ok: false, error: plainError(answer.error) }, calls: env.calls };
}

test('solution.provision: its descriptor passes the registry\'s load-time checks', () => {
  assert.doesNotThrow(() => checkDescriptor(op));
  assert.deepEqual(op.calls, { environment: ['queryRecords', 'createSolution'] });
  assert.equal(op.mutates, true);
});

test('solution.provision: with no environment port, or one missing a method it calls, it is refused naming the port before any call', async () => {
  const none = await runDirect(op, { input: CASES[0].input, ports: {} });
  assert.equal(none.ok, false);
  assert.equal(none.error.code, 'CAPABILITY_UNAVAILABLE');
  assert.equal(none.error.outcome, 'nothing');
  assert.match(none.error.message, /needs the environment \(queryRecords, createSolution\) port/);
  const env = memoryEnvironment(CASES[0].world);
  const half = await runDirect(op, { input: CASES[0].input, ports: { environment: { queryRecords: env.port.queryRecords } } });
  assert.equal(half.error.code, 'CAPABILITY_UNAVAILABLE');
  assert.deepEqual(half.error.details, { operation: 'solution.provision', ports: [{ capability: 'environment', missing: ['createSolution'] }] });
  assert.deepEqual(env.calls, []);
});

test('solution.provision: refusals are typed — an invalid name before any call, no publisher after the reads, a failed create as OPERATION_FAILED', async () => {
  const bad = await onNode(CASES[4]);
  assert.deepEqual(bad.answer.error.code, 'INVALID_INPUT');
  assert.deepEqual(bad.calls, []);
  const none = await onNode(CASES[3]);
  assert.equal(none.answer.error.code, 'INVALID_INPUT');
  assert.equal(none.answer.error.message, "No publisher 'nobody' found. Specify a valid --publisher.");
  assert.ok(none.calls.every(([method]) => method === 'queryRecords'));
  const refused = await onNode(CASES[5]);
  assert.equal(refused.answer.error.code, 'OPERATION_FAILED');
  assert.equal(refused.answer.error.outcome, 'unknown');
});

test('solution.provision in bare V8: the same environment calls and the same answer as on Node, with nothing reached past the worker', async () => {
  const hosted = createHostedRealm({ entries: { direct: 'direct-run.js', op: 'operations/solution-provision.js' }, helpers: { proof: 'direct-run-proof.js' } });
  const copy = createRealmCopy({ realm: hosted.realm });
  const runInRealm = copy.toHost(hosted.helpers.proof.run);
  for (const c of CASES) {
    const env = memoryEnvironment(c.world, c.fail);
    const inRealm = await runInRealm('solution.provision', c.input, { environment: env.port });
    const node = await onNode(c);
    assert.deepEqual(JSON.parse(JSON.stringify(inRealm)), JSON.parse(JSON.stringify(node.answer)), `${c.name}: answer`);
    assert.deepEqual(env.calls, node.calls, `${c.name}: environment calls`);
  }
  const refused = await runInRealm('solution.provision', CASES[0].input, {});
  assert.equal(refused.error.code, 'CAPABILITY_UNAVAILABLE');
  assert.deepEqual(hosted.trespass(), []);
});
