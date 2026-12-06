'use strict'; // @test area=engine-core layer=unit kind=behaviour
// The managed feature contract's three factories (engine/managed/managed-feature-contract.js, dashboard-create-answers.js,
// workflow-effect-context.js) take every port and member once, and refuse a host that lacks one — missing, null, not a function,
// or a getter that throws — by name (PORT_MISSING, with every missing name) before anything is made or sent. The send observer
// takes its receipt store's read and run once, as it acquires the store, and calls them per request: a store that changes its
// members later is never read again, so the verification read after an acknowledged create still goes out.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createManagedFeatureContract } = require('../../../../../plugins/model-apps/engine/managed/managed-feature-contract.js');
const { createDashboardCreateAnswers } = require('../../../../../plugins/model-apps/engine/managed/dashboard-create-answers.js');
const { createWorkflowEffectContext, withWorkflowEffectView } = require('../../../../../plugins/model-apps/engine/managed/workflow-effect-context.js');
const { sha256Hex } = require('../../../../../plugins/model-apps/engine/support/sha256.js');
const { decodeUtf8, UTF8_MODES } = require('../../../../../plugins/model-apps/engine/support/utf8.js');

const answerPorts = () => ({ sha256Hex, bytesText: (b) => decodeUtf8(b, UTF8_MODES.REPLACE), absolutePathname: (u) => new URL(u).pathname });
const ANSWER_MEMBERS = ['notStartedAnswer', 'dataverseErrorCode', 'receiptOwns', 'createAnswered', 'receiptRefused', 'plainGuid'];
const TOP = ['receiptStore', 'defaultTransport', 'sleep', 'newToken', 'checkDeclaration'];

function host(store, overrides = {}) {
  return {
    receiptStore: () => store,
    defaultTransport: () => { throw new Error('a test hands its transport'); },
    sleep: async () => {},
    newToken: () => 'token-1',
    workflowEffect: { withWorkflowEffectView },
    checkDeclaration: () => {},
    answers: createDashboardCreateAnswers(answerPorts()),
    ...overrides,
  };
}
const throwing = (names) => Object.defineProperties({}, Object.fromEntries(names.map((n) => [n, { enumerable: true, get() { throw new Error(`getter ${n}`); } }])));
const refused = (ports) => (e) => e instanceof TypeError && e.code === 'PORT_MISSING' && JSON.stringify(e.ports) === JSON.stringify(ports);

test('a contract host that is null, or whose every port and member is a throwing getter, is refused by name, all at once', () => {
  const all = [...TOP, ...ANSWER_MEMBERS.map((n) => `answers.${n}`), 'workflowEffect.withWorkflowEffectView'];
  assert.throws(() => createManagedFeatureContract(null), refused(all));
  assert.throws(() => createManagedFeatureContract(throwing([...TOP, 'workflowEffect', 'answers'])), refused(all));
  const answers = throwing(ANSWER_MEMBERS);
  assert.throws(() => createManagedFeatureContract(host({}, { answers, workflowEffect: throwing(['withWorkflowEffectView']) })),
    refused([...ANSWER_MEMBERS.map((n) => `answers.${n}`), 'workflowEffect.withWorkflowEffectView']));
  assert.throws(() => createManagedFeatureContract(host({}, { sleep: null })), refused(['sleep']));
});

test('a receipt store answered null, or without run, is refused by name before anything is wrapped or sent', () => {
  let sent = 0;
  const transport = async () => { sent += 1; return { statusCode: 204, headers: {}, body: '' }; };
  assert.throws(() => createManagedFeatureContract(host(null)).createAttemptSendObserver().wrap(transport), refused(['receiptStore.read', 'receiptStore.run']));
  assert.throws(() => createManagedFeatureContract(host({ read: () => undefined })).createAttemptSendObserver(), refused(['receiptStore.run']));
  assert.throws(() => createManagedFeatureContract(host(throwing(['read', 'run']))).createAttemptSendObserver(), refused(['receiptStore.read', 'receiptStore.run']));
  assert.equal(sent, 0);
});

test('a receipt store whose read is gone after an acknowledged create still sends the verification read, through the read taken first', async () => {
  let reads = 0;
  const store = { read() { reads += 1; return undefined; }, run: (v, fn) => fn() };
  const observer = createManagedFeatureContract(host(store)).createAttemptSendObserver();
  const sent = [];
  const send = observer.wrap(async (req) => { sent.push(req.method); return { statusCode: 204, headers: {}, body: '' }; });
  await send({ method: 'POST', url: 'https://contoso.crm.dynamics.com/api/data/v9.2/systemforms', headers: {}, body: '{}' });
  store.read = null;
  await send({ method: 'GET', url: 'https://contoso.crm.dynamics.com/api/data/v9.2/systemforms(11111111-1111-4111-8111-111111111111)', headers: {} });
  assert.deepEqual(sent, ['POST', 'GET']);
  assert.equal(reads, 2);
});

test('the answer rules refuse a host that is null, empty or whose ports are throwing getters, by name', () => {
  const ports = ['sha256Hex', 'bytesText', 'absolutePathname'];
  assert.throws(() => createDashboardCreateAnswers(null), refused(ports));
  assert.throws(() => createDashboardCreateAnswers({}), refused(ports));
  assert.throws(() => createDashboardCreateAnswers(throwing(ports)), refused(ports));
  assert.throws(() => createDashboardCreateAnswers({ ...answerPorts(), bytesText: null }), refused(['bytesText']));
});

test('the workflow effect context refuses a host that is null, empty or whose members are throwing getters, by name', () => {
  const all = ['kit.createWorkflowEffectGate', 'ambient.read', 'ambient.run'];
  assert.throws(() => createWorkflowEffectContext(null), refused(all));
  assert.throws(() => createWorkflowEffectContext({}), refused(all));
  assert.throws(() => createWorkflowEffectContext(throwing(['kit', 'ambient'])), refused(all));
  assert.throws(() => createWorkflowEffectContext({ kit: throwing(['createWorkflowEffectGate']), ambient: throwing(['read', 'run']) }), refused(all));
  assert.throws(() => createWorkflowEffectContext({ kit: { createWorkflowEffectGate() {} }, ambient: { read() {} } }), refused(['ambient.run']));
});
