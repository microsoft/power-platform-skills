'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The read operations the read scripts run (scripts/ai-preflight.js, …) on the engine's one pipeline, over in-memory ports:
//   - the regenerated catalogue registers each, and both profiles list it on;
//   - a host with no port, or a port without one of the pinned methods, is refused CAPABILITY_UNAVAILABLE naming the port, under
//     the safe envelope too, before any call (the in-memory port records every call, and records none);
//   - each answers what its script prints, from the port calls its script made.
// The HTTP a host sends for the same input, compared with the command line's pins, is the bare-V8 proof in write-ops-bare-v8.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { registeredEngine } = require('./helpers/registered-engine.js');

const { engine: E } = registeredEngine();
const engineOver = (profile, port) => E.createEngine(port ? { environment: port } : {}, {
  profile, capabilities: port ? ['environment'] : [], diagnostics: profile === 'local' ? 'full' : 'safe',
});

/** An in-memory port with exactly `methods`, each answered by `answer(method, ...args)`; every call recorded as plain data. */
function memoryPort(methods, answer) {
  const calls = [];
  const port = {};
  for (const method of methods) {
    port[method] = async (...args) => {
      calls.push([method, ...JSON.parse(JSON.stringify(args))]);
      return answer(method, ...args);
    };
  }
  return { port, calls };
}

const READ_OPS = [['ai.preflight', {}, ['getAiReadiness', 'queryRecords']]];

test('each read operation is registered, and both profiles list it on', () => {
  for (const profile of ['local', 'hosting']) {
    const ids = engineOver(profile, memoryPort([]).port).describe().operations.map((o) => o.id);
    for (const [id] of READ_OPS) assert.ok(ids.includes(id), `${profile} lists ${id}`);
  }
});

test('a read operation with no environment port, or one missing a method, is refused naming the port before any call', async () => {
  for (const [id, input, methods] of READ_OPS) {
    for (const profile of ['local', 'hosting']) {
      const none = await engineOver(profile, null).run({ op: id, input });
      assert.equal(none.error.code, 'CAPABILITY_UNAVAILABLE', `${id} ${profile}`);
      assert.equal(none.error.details.capability, 'environment', `${id} ${profile}`);
      // Each pinned method left out in turn: the others are there, and none of them is called.
      for (const left of methods) {
        const { port, calls } = memoryPort(methods.filter((m) => m !== left), () => { throw new Error('called'); });
        const answer = await engineOver(profile, port).run({ op: id, input });
        assert.equal(answer.ok, false, `${id} ${profile} without ${left}`);
        assert.equal(answer.error.code, 'CAPABILITY_UNAVAILABLE', `${id} ${profile} without ${left}`);
        assert.match(JSON.stringify(answer.error), /environment/, `${id} ${profile} without ${left}`);
        assert.deepEqual(calls, [], `${id} ${profile} without ${left}`);
      }
    }
  }
});

// ai.preflight: the readiness gates, then per feature the effective setting through queryRecords — here the form-fill toolbar is on
// at environment scope though its gate reads off, so it is in effect and gets no admin action.
const READINESS = {
  formFill: { enabled: false, setting: 'FormFillBarUXEnabled', value: '0' },
  nlSearch: { enabled: true, setting: 'EnableNLGridSearch', value: 'true' },
};
function settingsAnswer(method, table, options) {
  if (method === 'getAiReadiness') return READINESS;
  if (table === 'appmodule') return [];
  if (table === 'settingdefinition') {
    return /FormFillBarUXEnabled/.test(options.filter) ? [{ settingdefinitionid: '5e770000-0000-4000-8000-000000000001', defaultvalue: '0' }] : [];
  }
  if (table === 'organizationsetting') return [{ value: '2' }];
  return [];
}

test('ai.preflight answers the report the script prints, from the reads the script made', async () => {
  const { port, calls } = memoryPort(['getAiReadiness', 'queryRecords'], settingsAnswer);
  const answer = await engineOver('local', port).run({ op: 'ai.preflight', input: {} });
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  assert.equal(answer.result.appError, undefined);
  assert.deepEqual(answer.result.features[0], { feature: 'formFill', enabled: false, setting: 'FormFillBarUXEnabled', effectiveValue: '2', effectiveScope: 'environment', inEffect: true });
  assert.deepEqual(answer.result.adminActions, []);
  assert.deepEqual(calls[0], ['getAiReadiness', {}]);
  assert.ok(calls.slice(1).every(([method]) => method === 'queryRecords'), JSON.stringify(calls));
});

test('ai.preflight names the app to the gates and, when the app cannot be resolved, says why and reads no setting', async () => {
  const { port, calls } = memoryPort(['getAiReadiness', 'queryRecords'], settingsAnswer);
  const answer = await engineOver('local', port).run({ op: 'ai.preflight', input: { app: 'contoso_app' } });
  assert.equal(answer.ok, true, JSON.stringify(answer.error));
  assert.equal(typeof answer.result.appError, 'string');
  assert.deepEqual(calls.map(([method, table]) => (method === 'queryRecords' ? table : method)), ['getAiReadiness', 'appmodule']);
  assert.deepEqual(calls[0], ['getAiReadiness', { appUniqueName: 'contoso_app' }]);
  // Under the safe envelope the environment's words are marked present, the engine's kept.
  const safe = await engineOver('hosting', memoryPort(['getAiReadiness', 'queryRecords'], settingsAnswer).port).run({ op: 'ai.preflight', input: { app: 'contoso_app' } });
  assert.equal(safe.ok, true, JSON.stringify(safe.error));
  assert.deepEqual(safe.result, { features: [{ feature: 'formFill', enabled: false, setting: true }, { feature: 'nlSearch', enabled: true, setting: true }], adminActions: 1, appError: true });
});

test('ai.preflight: a failed readiness read is OPERATION_FAILED carrying the thrown error whole under full diagnostics', async () => {
  const thrown = Object.assign(new Error('refused'), { code: 'CONNECTION_ERROR' });
  const { port } = memoryPort(['getAiReadiness', 'queryRecords'], () => { throw thrown; });
  const answer = await engineOver('local', port).run({ op: 'ai.preflight', input: {} });
  assert.equal(answer.error.code, 'OPERATION_FAILED');
  assert.equal(answer.error.cause, thrown);
});
