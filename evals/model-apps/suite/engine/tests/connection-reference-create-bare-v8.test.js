'use strict'; // @test area=engine-core layer=unit kind=behaviour
// connectionReference.create (folded from scripts/create-connection-reference.js) runs in a bare V8 realm with no Node
// (helpers/write-realm.js). The proof is AT THE PORT: in the realm, over in-memory port methods that answer the same texts, the
// operation calls the same methods with the same arguments in the same order and answers the same envelope as on Node under the
// `local` profile (full diagnostics); the `hosting` profile refuses it the same way on both sides (it is OFF there); and the run leaves
// nothing behind in the realm. What the command line sends for the same runs is pinned by scripts/tests/write-faults-*.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { sameInRealmAsOnNode } = require('./helpers/write-realm.js');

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
  assert.match(answer.error.message, /bound to another connection.*--authorize connectionReference:contoso_ref:connectionId added\. Nothing was written\.$/);
});
