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

// The ports of one case, built the same way on Node and in the realm (evaluated there from its text). `spec` is
//   { methods: { port: [names] }, async: ['port.name', ...], callbacks: { 'port.name': { arg, sdk: [names] } } }
// Every call is recorded as [port, name, ...args] and answered by `call(port, name, argsText)` as JSON text (undefined stays undefined);
// a method listed in `async` answers a promise of it. A callback method (the throwaway SDK workspace) calls its argument `arg` with a
// `make` that records ['sdk', 'make', options] and answers an SDK whose methods (`sdk`, each async) are recorded and answered alike; the
// method answers what the callback answers.
function buildPorts(spec, calls, call) {
  const parsed = (text) => (text === undefined ? undefined : JSON.parse(text));
  const answering = (port, name, args, isAsync) => {
    calls.push([port, name, ...args]);
    const value = parsed(call(port, name, JSON.stringify(args)));
    return isAsync ? Promise.resolve(value) : value;
  };
  const ports = {};
  for (const [port, names] of Object.entries(spec.methods)) {
    ports[port] = {};
    for (const name of names) {
      const key = port + '.' + name;
      const callback = (spec.callbacks || {})[key];
      ports[port][name] = callback
        ? (...args) => {
          calls.push([port, name, ...args]);
          const make = (options) => {
            calls.push(['sdk', 'make', options]);
            const sdk = {};
            for (const method of callback.sdk) sdk[method] = (...a) => answering('sdk', method, a, true);
            return sdk;
          };
          return args[callback.arg](make);
        }
        : (...args) => answering(port, name, args, (spec.async || []).includes(key));
    }
  }
  return ports;
}

// Evaluated in the engine realm, `buildPorts` evaluated there beside it. `outer.spec()` is the case's spec as JSON text.
function composeWrite(engineApi, outer, buildPorts) {
  const calls = [];
  const spec = JSON.parse(outer.spec());
  const ports = buildPorts(spec, calls, (port, name, argsText) => outer.call(port, name, argsText));
  const engineFor = (profile) => engineApi.createEngine(ports, {
    profile, capabilities: Object.keys(spec.methods), diagnostics: profile === 'local' ? 'full' : 'safe', services: { facts: { pluginVersion: '0.0.0-test' } },
  });
  return {
    run: (profile, op, input) => engineFor(profile).run({ op, input: JSON.parse(input) }).then((answer) => JSON.stringify(answer)),
    calls: () => JSON.stringify(calls.splice(0)),
  };
}

/**
 * One case: the operation, its input, the ports' methods (see buildPorts) and what each answers (a function of the port, the method and
 * its arguments). Runs it on Node and in the realm under both profiles; answers the Node envelope and calls under `local` for the
 * case's own assertions.
 */
async function sameInRealmAsOnNode({ op, input, methods = {}, async: asyncMethods = [], callbacks = {}, answer = () => undefined }) {
  const spec = { methods, async: asyncMethods, callbacks };
  const call = (port, name, argsText) => JSON.stringify(answer(port, name, JSON.parse(argsText)));
  const realms = engineRealm({ root: engineDir });
  const innerBuild = realms.realm.evaluate(`(${buildPorts.toString()})`, { filename: 'write-scripts-ports.js', owner: 'driver' });
  const driver = realms.realm.evaluate(`(${composeWrite.toString()})`, { filename: 'write-scripts-compose.js', owner: 'driver' })(
    realms.engineApi, realms.bridge.toInner({ spec: () => JSON.stringify(spec), call }), innerBuild);
  const { engine: E } = registeredEngine();
  const seen = {};
  for (const profile of ['local', 'hosting']) {
    const nodeCalls = [];
    const ports = buildPorts(spec, nodeCalls, call);
    const onNode = await E.createEngine(ports, {
      profile, capabilities: Object.keys(methods), diagnostics: profile === 'local' ? 'full' : 'safe', services: { facts: FACTS },
    }).run({ op, input });
    const inRealm = JSON.parse(await driver.run(profile, op, JSON.stringify(input)));
    assert.deepEqual(inRealm, JSON.parse(JSON.stringify(onNode)), `${op} ${profile}`);
    assert.deepEqual(JSON.parse(driver.calls()), JSON.parse(JSON.stringify(nodeCalls)), `${op} ${profile}: the port calls`);
    seen[profile] = { answer: onNode, calls: JSON.parse(JSON.stringify(nodeCalls)) };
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

// --- connectionReference.create --------------------------------------------------------------------------------------------
// The environment port of scripts/host/connection-reference-create-node.js, in memory: a plan that reads the reference, then an apply
// that saves it (or refuses it as bound elsewhere). The SDK the throwaway workspace makes is initialised before the plan.
const CCR_METHODS = { environment: ['client', 'withThrowawaySdk', 'refusalText', 'readDeploymentBindings', 'configurationContext', 'planConfiguration', 'applyConfiguration'] };
const CCR_INPUT = { env: 'https://contoso.crm.dynamics.com', logicalName: 'contoso_ref', connectorId: '/providers/Microsoft.PowerApps/apis/shared_sharepointonline', solution: 'ContosoSol', connectionId: 'conn-1', authorized: ['connectionReference:contoso_ref:connectionId'] };
const ccrCase = (applied) => ({
  op: 'connectionReference.create',
  input: CCR_INPUT,
  methods: CCR_METHODS,
  async: ['environment.planConfiguration', 'environment.applyConfiguration'],
  callbacks: { 'environment.withThrowawaySdk': { arg: 1, sdk: ['initWorkspace'] } },
  answer: (port, name) => ({
    client: {},
    readDeploymentBindings: { errors: [], connectionReferences: { contoso_ref: 'conn-1' } },
    configurationContext: { context: 1 },
    refusalText: null,
    planConfiguration: { unknown: [] },
    applyConfiguration: { saved: [], unchanged: [], refused: [], unknown: [], ...applied },
  })[name],
});

test('connectionReference.create makes, plans and applies the reference in the realm as on Node, in the same order', async () => {
  const { answer, calls } = await sameInRealmAsOnNode(ccrCase({ saved: [{ kind: 'connectionReference', id: '00000000-0000-4000-8000-000000000001' }] }));
  assert.deepEqual(answer.result, { ok: true, connectionReferenceId: '00000000-0000-4000-8000-000000000001', logicalName: 'contoso_ref' });
  assert.deepEqual(calls.map(([port, name]) => `${port}.${name}`), [
    'environment.readDeploymentBindings', 'environment.client', 'environment.withThrowawaySdk', 'sdk.make', 'sdk.initWorkspace',
    'environment.configurationContext', 'environment.planConfiguration', 'environment.applyConfiguration',
  ]);
  assert.deepEqual(calls[3][2], { solutionUniqueName: 'ContosoSol' });
  assert.equal(calls[5][2].solutionUniqueName, 'ContosoSol');
  assert.equal(calls[5][2].reuseNamesakes, true);
});

test('connectionReference.create answers a refused rebind as the same failure in the realm as on Node', async () => {
  const { answer } = await sameInRealmAsOnNode(ccrCase({ refused: [{ code: 'DESTRUCTIVE_CHANGE_UNAUTHORIZED', authorize: ['connectionReference:contoso_ref:connectionId'] }] }));
  assert.equal(answer.ok, false);
  assert.match(answer.error.message, /bound to another connection.*--authorize connectionReference:contoso_ref:connectionId\. Nothing was written\.$/);
});
