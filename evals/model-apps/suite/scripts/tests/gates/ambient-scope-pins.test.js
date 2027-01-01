'use strict'; // @test area=gates layer=unit kind=pin
// What the seven library gates answer to a caller that hands them no scope, on Node, outside every run: the answer the
// command line gets (it never enters a gate's own run; ambient-reach.test.js), so it is kept whatever carries a run's scope.
// And the shape of each function that opens a run (kind, `.length`, native async-ness): a caller keeps calling the same
// export. A run's own scope, two runs in one process, a dropped or swapped facet, and the refusals of an ended or foreign
// one, are pinned per gate in run-scope-ambient-gates.test.js on Node and in a bare V8 realm.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { libOrHost } = require('../helpers/lib-or-host.js');
const LIB = (m) => require(libOrHost(m));
const API = 'https://contoso.crm.dynamics.com/api/data/v9.2';
const shape = (f) => [typeof f, f.constructor.name, f.length];

test('every function that opens a gate\'s run keeps its kind, length and async-ness', () => {
  const CT = LIB('configuration-transport');
  const W = LIB('workflow-effect-context');
  const M = LIB('managed-create-transport');
  const T = LIB('app-theme-reads');
  const observer = LIB('managed-feature-contract').createAttemptSendObserver();
  const barrier = LIB('publication-barrier').createPublicationBarrier();
  assert.deepEqual([
    shape(CT.withConfigurationWrite), shape(CT.inConfigurationWrite), shape(CT.configurationSendOnce),
    shape(W.runWithWorkflowEffect), shape(W.currentWorkflowEffect), shape(W.currentWorkflowContext),
    shape(M.runWithManagedCreateSet), shape(M.inManagedCreateSet),
    shape(T.withThemeReadScope), shape(observer.withDashboardCreateReceipt), shape(barrier.withSendPermit),
  ], [
    ['function', 'Function', 1], ['function', 'Function', 0], ['function', 'Function', 3],
    ['function', 'Function', 2], ['function', 'Function', 0], ['function', 'Function', 0],
    ['function', 'AsyncFunction', 2], ['function', 'Function', 0],
    ['function', 'Function', 3], ['function', 'Function', 0], ['function', 'Function', 0],
  ]);
});

test('outside every run, a gate judges a request that carries no scope as outside: not sent once, no effect, no set, no permit', async () => {
  const CT = LIB('configuration-transport');
  assert.equal(CT.inConfigurationWrite(), false);
  assert.deepEqual(['POST', 'PATCH', 'DELETE', 'GET'].map((m) => CT.configurationSendOnce(m, `${API}/x`)), [false, false, false, false]);
  assert.equal(CT.configurationSendOnce('POST', `${API}/x`, {}), false, 'a scope without the facet is outside too');

  const W = LIB('workflow-effect-context');
  assert.equal(W.currentWorkflowEffect(), null);
  assert.equal(W.currentWorkflowContext(), undefined);

  const M = LIB('managed-create-transport');
  assert.equal(M.inManagedCreateSet(), false);
  const gate = M.createDeferredManagedCreateGate();
  gate.bind(Object.freeze({ snapshot() {}, sealRowDispatch() {} }));
  assert.equal(gate.screen({ method: 'DELETE', url: `${API}/plain`, headers: {} }) || null, null);

  // A publish of a held table outside every permit is withheld (answered locally, never sent); one of an unheld table is sent.
  const barrier = LIB('publication-barrier').createPublicationBarrier();
  barrier.hold('A', [{ type: 'table', table: 'account' }], [], 'A\'s publish is being sent');
  const sent = [];
  const gated = barrier.gateRequest(async (req) => { sent.push(String(req.body).match(/<entity>(\w+)<\/entity>/)[1]); return { statusCode: 204, headers: {}, body: '' }; });
  const publish = (table) => gated({ method: 'POST', url: `${API}/PublishXml`, headers: {}, body: JSON.stringify({ ParameterXml: `<importexportxml><entities><entity>${table}</entity></entities></importexportxml>` }) });
  assert.deepEqual([(await publish('account')).statusCode, (await publish('contact')).statusCode], [204, 204]);
  assert.deepEqual(sent, ['contact']);
});

test('outside every create, the stable creates push as they are and refuse to pin a draft', async () => {
  const S = LIB('creates-stable-build');
  const drafts = new Map([['a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1', { id: 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1', name: 'A' }]]);
  const sdk = {
    listArtifacts: async () => [...drafts.values()].map((a) => ({ id: a.id })),
    diffArtifact: async (type, id) => ({ changes: drafts.has(id) ? [{ pointer: '', type: 'added', newValue: drafts.get(id) }] : [] }),
  };
  const barrier = LIB('publication-barrier').createPublicationBarrier();
  barrier.gateRequest(async () => ({ statusCode: 204, headers: {}, body: '' }));
  const store = Object.freeze({ snapshot: () => ({ envelope: { attempts: [{ family: 'view' }] } }), readGroup: () => ({ committed: null, pending: null }) });
  const { port } = S.createStableCreates({ spec: {}, sdk, store, barrier, basePort: { run: (request, execute) => execute({ id: null, childIds: {} }) } });
  assert.equal(await port.push('view', 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1', () => 'pushed'), 'pushed');
  const refusal = await port.materialised({ kind: 'view', id: 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1', artifact: drafts.get('a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1') }).then(() => null, (e) => e);
  assert.equal(refusal && refusal.code, 'create-local-draft-changed');
});
