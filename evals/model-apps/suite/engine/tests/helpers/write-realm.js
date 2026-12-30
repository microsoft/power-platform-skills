'use strict';
// The shared proof of the write operations' bare-V8 tests (engine/tests/*-bare-v8.test.js for the operations folded from the command
// line's write scripts): the engine bundled from an engine folder whose generated registry lists them (registered-engine.js),
// evaluated in a strict realm that throws on any Node global (strict-sdk-realms.js engineRealm). One file per operation, so each test
// file builds the realm only for its own cases.
const assert = require('node:assert/strict');
const { registeredEngine } = require('./registered-engine.js');
const { engineRealm } = require('./strict-sdk-realms.js');

const { engineDir } = registeredEngine();
const FACTS = { pluginVersion: '0.0.0-test' };

// The ports of one case, built the same way on Node and in the realm (evaluated there from its text). `spec` is
//   { methods: { port: [names] }, async: ['port.name', ...], callbacks: { 'port.name': { arg, sdk: [names] } } }
// Every call is recorded as [port, name, ...args] and answered by `call(port, name, argsText)` as JSON text (undefined stays undefined);
// a method listed in `async` answers a promise of it. A callback method (the throwaway SDK workspace) calls its argument `arg` with a
// `make` that records ['sdk', 'make', options] and answers an SDK whose methods (`sdk`, each async) are recorded and answered alike; the
// method answers what the callback answers. An SDK name with a dot ('dataverse.get') is a method of a nested object of the SDK.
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
            for (const method of callback.sdk) {
              const answered = (...a) => answering('sdk', method, a, true);
              const [head, tail] = method.split('.');
              if (tail) (sdk[head] = sdk[head] || {})[tail] = answered;
              else sdk[head] = answered;
            }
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
 * case's own assertions. `planted` ({ engineDir, engine }, from registeredEngine({ plant })) runs a planted copy of the engine on both
 * sides instead — the self-check that a mutant reaching a Node global is caught here (write-scripts-bare-v8.test.js).
 */
async function sameInRealmAsOnNode({ op, input, methods = {}, async: asyncMethods = [], callbacks = {}, answer = () => undefined, planted = null }) {
  const spec = { methods, async: asyncMethods, callbacks };
  const call = (port, name, argsText) => JSON.stringify(answer(port, name, JSON.parse(argsText)));
  const realms = engineRealm({ root: planted ? planted.engineDir : engineDir });
  const innerBuild = realms.realm.evaluate(`(${buildPorts.toString()})`, { filename: 'write-scripts-ports.js', owner: 'driver' });
  const driver = realms.realm.evaluate(`(${composeWrite.toString()})`, { filename: 'write-scripts-compose.js', owner: 'driver' })(
    realms.engineApi, realms.bridge.toInner({ spec: () => JSON.stringify(spec), call }), innerBuild);
  const E = planted ? planted.engine : registeredEngine().engine;
  const seen = {};
  for (const profile of ['local', 'hosting']) {
    const nodeCalls = [];
    const ports = buildPorts(spec, nodeCalls, call);
    const onNode = await E.createEngine(ports, {
      profile, capabilities: Object.keys(methods), diagnostics: profile === 'local' ? 'full' : 'safe', services: { facts: FACTS },
    }).run({ op, input });
    // The public entry does not hand back what was thrown outside the operation (a read of a Node global during admission, say): it
    // rejects with its own fixed diagnostic. What the realm refused is the realm's own record, said here with the rejection.
    const inRealm = JSON.parse(await driver.run(profile, op, JSON.stringify(input)).catch((thrown) => {
      throw new Error(`${op} ${profile}: the run in the realm rejected (${thrown && thrown.message}); the realm recorded: ${realms.realm.leaks().join('; ') || 'nothing'}`, { cause: thrown });
    }));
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

module.exports = { sameInRealmAsOnNode };
