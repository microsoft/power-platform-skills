'use strict'; // @test area=features layer=root kind=pin
// The declared rule and process flow settlements, and the workflow driver they share, take the managed feature contract, the
// workflow effect context and the URL parser as hand-ins; the Node bindings at the old paths hand in the single process-wide
// instances. Pinned here: a host that leaves out a hand-in (or hands null, or a getter that throws) is refused at the factory, ALL
// of the missing members named in one refusal, before anything is called; each member is read once, there; and the settlements
// call the driver factory bare, as the released modules did. The bare-V8 realm answers the same (workflow-settlement-golden.test.js);
// the old paths' exports are pinned by old-path-esm-exports.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { createWorkflowDrive } = require('../../../../../../plugins/model-apps/engine/features/process-flows/workflow-drive.js');
const { createRuleSettlement } = require('../../../../../../plugins/model-apps/engine/features/process-flows/rule-settlement.js');
const { createBpfSettlement } = require('../../../../../../plugins/model-apps/engine/features/process-flows/bpf-settlement.js');

// Every hand-in member, each a spy that fails the test if the factory calls it: refusing a host must do nothing at all.
function fullHost(calls) {
  const spy = (name) => (...args) => {
    calls.push(name);
    return args[0];
  };
  return {
    contract: { runManagedFeature: spy('contract.runManagedFeature'), withWorkflowEffect: spy('contract.withWorkflowEffect') },
    workflowEffect: { requestBodySha256: spy('workflowEffect.requestBodySha256'), withWorkflowEffectView: spy('workflowEffect.withWorkflowEffectView') },
    drive: { createWorkflowDriver: spy('drive.createWorkflowDriver') },
    url: { parse: spy('url.parse') },
  };
}

function without(host, dotted) {
  const [group, member] = dotted.split('.');
  const copy = { ...host, [group]: { ...host[group] } };
  if (member === undefined) delete copy[group];
  else delete copy[group][member];
  return copy;
}

const FACTORIES = [
  ['createWorkflowDrive', createWorkflowDrive, ['contract', 'contract.withWorkflowEffect', 'workflowEffect', 'workflowEffect.withWorkflowEffectView', 'url', 'url.parse']],
  ['createRuleSettlement', createRuleSettlement, ['contract', 'contract.runManagedFeature', 'workflowEffect', 'workflowEffect.requestBodySha256',
    'drive', 'drive.createWorkflowDriver', 'url', 'url.parse']],
  ['createBpfSettlement', createBpfSettlement, ['contract', 'contract.runManagedFeature', 'workflowEffect', 'workflowEffect.requestBodySha256',
    'drive', 'drive.createWorkflowDriver']],
];

for (const [name, factory, required] of FACTORIES) {
  test(`${name} refuses a host that leaves out any hand-in, by name, and calls nothing`, () => {
    const calls = [];
    for (const port of required) {
      const host = without(fullHost(calls), port);
      assert.throws(() => factory(host), (err) => {
        assert.equal(err.code, 'PORT_MISSING');
        assert.ok(err.ports.includes(port) || err.ports.some((p) => p.startsWith(`${port}.`)), `${port} named in ${err.ports.join(', ')}`);
        assert.ok(err.message.startsWith(`${name}: `), err.message);
        return true;
      }, port);
    }
    assert.throws(() => factory(undefined), { code: 'PORT_MISSING' });
    assert.deepEqual(calls, []);
    assert.ok(Object.isFrozen(factory(fullHost(calls))));
    assert.deepEqual(calls, []);
  });
}

// A switched-off rule API answers the create member with a 400 whose code says so; it is recognised by the PATH of the URL it
// answered, read through the handed-in parser (the realm has no URL of its own), and never on a URL the parser refuses.
test('the rule settlement reads the refused URL through the handed-in parser', () => {
  const { HTTP_SEND_HISTORY } = require('../../../../../../plugins/model-apps/engine/transport/http-client.js');
  const member = 'Microsoft.Dynamics.CRM.CreateProcessWithWfomJson';
  const refusal = (url) => Object.assign(new Error('HTTP 400'), {
    code: 'CONNECTION_ERROR', statusCode: 400, url,
    cause: { error: { code: '0x80040216', message: 'off' }, [HTTP_SEND_HISTORY]: { sends: 1, earlierAmbiguous: false } },
  });
  for (const [answer, expected] of [[{ pathname: `/api/data/v9.2/workflows/${member}` }, true], [{ pathname: '/api/data/v9.2/workflows' }, false], [null, false]]) {
    const parsed = [];
    const host = fullHost([]);
    host.url = { parse: (value, base) => { parsed.push([value, base]); return answer; } };
    assert.equal(createRuleSettlement(host).isAvailabilityRefusal(refusal('https://contoso.crm.dynamics.com/x')), expected);
    assert.deepEqual(parsed, [['https://contoso.crm.dynamics.com/x', 'https://placeholder.invalid']]);
  }
});

// Node's answer of process-flow-vectors.js handInAnswers on the engine's factories, handed the library's single instances.
test('one refusal names every missing member, each member is read once, and the driver factory is called bare', async () => {
  const V = require('../../../engine/tests/helpers/process-flow-vectors.js');
  const answers = await V.handInAnswers({
    createWorkflowDrive, createRuleSettlement, createBpfSettlement,
    contract: require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js'), workflowEffect: require('../../../../../../plugins/model-apps/scripts/host/workflow-effect-context.js'), url: { parse: require('../../../../../../plugins/model-apps/scripts/host/contract-host.js').parseUrlFacts },
  });
  const refused = (where, ports) => ({ name: 'TypeError', code: 'PORT_MISSING', ports, message: `${where}: the host must supply ${ports.join(', ')}` });
  assert.deepEqual(answers, {
    refusals: {
      'drive: withWorkflowEffect left out': refused('createWorkflowDrive', ['contract.withWorkflowEffect']),
      'drive: withWorkflowEffect null': refused('createWorkflowDrive', ['contract.withWorkflowEffect']),
      'drive: withWorkflowEffect a getter that throws': refused('createWorkflowDrive', ['contract.withWorkflowEffect']),
      'drive: every group unusable': refused('createWorkflowDrive', ['contract.withWorkflowEffect', 'workflowEffect.withWorkflowEffectView', 'url.parse']),
      'rule: every group unusable': refused('createRuleSettlement', ['contract.runManagedFeature', 'workflowEffect.requestBodySha256', 'drive.createWorkflowDriver', 'url.parse']),
      'bpf: every group unusable': refused('createBpfSettlement', ['contract.runManagedFeature', 'workflowEffect.requestBodySha256', 'drive.createWorkflowDriver']),
    },
    calls: [],
    reads: 1,
    receiver: { rule: { seen: ['undefined'], rejected: 'the stop' }, bpf: { seen: ['undefined'], rejected: 'the stop' } },
  });
});

// Through the old paths: the released settlements took the driver module's createWorkflowDriver when they loaded and called it
// bare, so a strict double installed on that export first sees no receiver.
test('the settlements at the old paths call the driver module\'s createWorkflowDriver bare', async () => {
  const lib = (name) => require('../helpers/lib-or-host.js').libOrHost(name);
  const drive = require(lib('workflow-drive'));
  const original = drive.createWorkflowDriver;
  const fresh = () => { delete require.cache[lib('rule-settlement')]; delete require.cache[lib('bpf-settlement')]; };
  const seen = [];
  const stop = new Error('the driver factory was reached');
  drive.createWorkflowDriver = function strictDouble() { 'use strict'; seen.push(this === undefined ? 'undefined' : typeof this); throw stop; };
  try {
    fresh();
    const { RULE, FLOW } = require('../../../engine/tests/helpers/process-flow-vectors.js');
    const store = { snapshot: () => ({ envelope: {} }) };
    await assert.rejects(require(lib('rule-settlement')).settleDeclaredRule({ rule: RULE, store }), (err) => err === stop);
    await assert.rejects(require(lib('bpf-settlement')).settleDeclaredBpf({ flow: FLOW, store }), (err) => err === stop);
    assert.deepEqual(seen, ['undefined', 'undefined']);
  } finally {
    drive.createWorkflowDriver = original;
    fresh();
  }
});