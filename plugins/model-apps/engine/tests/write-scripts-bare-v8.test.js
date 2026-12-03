'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The operations folded from the command line's write scripts run in a bare V8 realm with no Node — the engine bundled from an engine
// folder whose generated registry lists them (helpers/registered-engine.js), evaluated in a strict realm that throws on any Node global
// (helpers/strict-sdk-realms.js engineRealm). The proof is AT THE PORT: in the realm, over in-memory port methods that answer the same
// texts, an operation calls the same methods with the same arguments in the same order and answers the same envelope as on Node under
// the `local` profile (full diagnostics); the `hosting` profile refuses it the same way on both sides (each is OFF there); and the run
// leaves nothing behind in the realm. What the command line sends for the same runs is pinned by scripts/tests/write-faults-*.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { registeredEngine } = require('./helpers/registered-engine.js');
const { engineRealm } = require('./helpers/strict-sdk-realms.js');

const { engineDir } = registeredEngine();
const FACTS = { pluginVersion: '0.0.0-test' };

// Evaluated in the engine realm. `outer.spec()` names the ports and their methods; each call is recorded and answered from outside as
// JSON text (undefined stays undefined).
function composeWrite(engineApi, outer) {
  const calls = [];
  const spec = JSON.parse(outer.spec());
  const parsed = (text) => (text === undefined ? undefined : JSON.parse(text));
  const ports = {};
  for (const [port, names] of Object.entries(spec)) {
    ports[port] = {};
    for (const name of names) ports[port][name] = (...args) => { calls.push([port, name, ...args]); return outer.call(port, name, JSON.stringify(args)).then(parsed); };
  }
  const engineFor = (profile) => engineApi.createEngine(ports, {
    profile, capabilities: Object.keys(spec), diagnostics: profile === 'local' ? 'full' : 'safe', services: { facts: { pluginVersion: '0.0.0-test' } },
  });
  return {
    run: (profile, op, input) => engineFor(profile).run({ op, input: JSON.parse(input) }).then((answer) => JSON.stringify(answer)),
    calls: () => JSON.stringify(calls.splice(0)),
  };
}

/**
 * One case: the operation, its input, the ports' methods and what each answers (a function of the port, the method and its arguments).
 * Runs it on Node and in the realm under both profiles; answers the Node envelope and calls under `local` for the case's own assertions.
 */
async function sameInRealmAsOnNode({ op, input, methods = {}, answer = () => undefined }) {
  const call = (port, name, argsText) => Promise.resolve(JSON.stringify(answer(port, name, JSON.parse(argsText))));
  const realms = engineRealm({ root: engineDir });
  const driver = realms.realm.evaluate(`(${composeWrite.toString()})`, { filename: 'write-scripts-compose.js', owner: 'driver' })(
    realms.engineApi, realms.bridge.toInner({ spec: () => JSON.stringify(methods), call }));
  const { engine: E } = registeredEngine();
  const seen = {};
  for (const profile of ['local', 'hosting']) {
    const nodeCalls = [];
    const ports = {};
    for (const [port, names] of Object.entries(methods)) {
      ports[port] = {};
      for (const name of names) ports[port][name] = (...args) => { nodeCalls.push([port, name, ...args]); return call(port, name, JSON.stringify(args)).then((t) => (t === undefined ? undefined : JSON.parse(t))); };
    }
    const onNode = await E.createEngine(ports, {
      profile, capabilities: Object.keys(methods), diagnostics: profile === 'local' ? 'full' : 'safe', services: { facts: FACTS },
    }).run({ op, input });
    const inRealm = JSON.parse(await driver.run(profile, op, JSON.stringify(input)));
    assert.deepEqual(inRealm, JSON.parse(JSON.stringify(onNode)), `${op} ${profile}`);
    assert.deepEqual(JSON.parse(driver.calls()), JSON.parse(JSON.stringify(nodeCalls)), `${op} ${profile}: the port calls`);
    seen[profile] = { answer: onNode, calls: nodeCalls };
  }
  await realms.realm.drain();
  assert.deepEqual(realms.realm.leaks(), [], 'the run left something behind in the engine realm');
  // Each is OFF under `hosting`: refused before any call, on both sides.
  assert.equal(seen.hosting.answer.ok, false, `${op} hosting`);
  assert.deepEqual(seen.hosting.calls, [], `${op} hosting: no call before the refusal`);
  return seen.local;
}

// --- dataverseOperation.list -----------------------------------------------------------------------------------------------
test('dataverseOperation.list answers the reviewed pair in the realm as on Node, and asks nothing', async () => {
  const { answer, calls } = await sameInRealmAsOnNode({ op: 'dataverseOperation.list', input: {} });
  assert.equal(answer.ok, true);
  assert.deepEqual(answer.result.operations.map((o) => o.name), ['WhoAmI', 'RetrieveVersion']);
  assert.deepEqual(calls, []);
});
