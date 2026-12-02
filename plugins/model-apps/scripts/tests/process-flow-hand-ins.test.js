'use strict'; // @test area=features layer=root kind=pin
// The declared rule and process flow settlements, and the workflow driver they share, take the managed feature contract, the
// workflow effect context and the URL parser as hand-ins; the Node bindings at the old paths hand in the single process-wide
// instances. Two promises are pinned here:
//   - a host that leaves out a hand-in is refused at the factory, by name, before anything is called;
//   - an ES-module importer of an old path finds the named exports it found before the move (the lists were read the same way from
//     each released module), so the bindings write their exports out rather than spreading the pure half's.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const { createWorkflowDrive } = require('../../engine/features/process-flows/workflow-drive.js');
const { createRuleSettlement } = require('../../engine/features/process-flows/rule-settlement.js');
const { createBpfSettlement } = require('../../engine/features/process-flows/bpf-settlement.js');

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
  // The driver reads the contract's withWorkflowEffect at each send, as the released module did, so it is not refused here.
  ['createWorkflowDrive', createWorkflowDrive, ['contract', 'workflowEffect', 'workflowEffect.withWorkflowEffectView', 'url', 'url.parse']],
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
  const { HTTP_SEND_HISTORY } = require('../../engine/transport/http-client.js');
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

const RELEASED = {
  'scripts/lib/workflow-drive.js': ['ACTIVE', 'COMPLETION_TOO_LARGE', 'DRAFT', 'HASH_BOUND', 'NAME_BOUND', 'STATE_BODY', 'activationDraftAt', 'answeredRefusal',
    'bindWorkflowPort', 'causeChain', 'coded', 'completionBytesFor', 'completionWithin', 'createCopyGuard', 'createWorkflowDriver', 'isTypedFinal', 'leavesOutcomeOpen',
    'workflowLifecycleRunner', 'workflowPortBound'],
  'scripts/lib/rule-settlement.js': ['EDIT_REFUSED_REMEDY', 'PROOF_SCHEMA', 'compileRuleIntent', 'editsOf', 'isAvailabilityRefusal', 'isDeclaredRule', 'projectRule',
    'ruleKey', 'ruleShapeErrors', 'settleDeclaredRule', 'validateDeclaredRule', 'wholeBodyErrors'],
  'scripts/lib/bpf-settlement.js': ['EDIT_REFUSED_REMEDY', 'PROOF_SCHEMA', 'bpfKey', 'editsOf', 'isDeclaredBpf', 'projectBpf', 'settleDeclaredBpf', 'structureErrors',
    'validateDeclaredBpf', 'wholeBodyErrors'],
};

for (const [file, names] of Object.entries(RELEASED)) {
  test(`an ES-module importer of ${file} finds the named exports it found before the move`, async () => {
    const namespace = await import(pathToFileURL(path.join(__dirname, '..', '..', file)).href);
    assert.deepEqual(Object.keys(namespace).filter((k) => k !== 'default' && k !== 'module.exports').sort(), names);
    assert.deepEqual(Object.keys(require(path.join(__dirname, '..', '..', file))).sort(), names);
  });
}
