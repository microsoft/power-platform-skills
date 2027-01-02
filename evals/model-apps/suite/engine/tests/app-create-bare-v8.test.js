'use strict'; // @test area=engine-core layer=unit kind=behaviour
// app.create (folded from `apps.js create`) runs in a bare V8 realm with no Node (helpers/write-realm.js). The proof is AT THE PORT: in
// the realm, over in-memory port methods that answer the same texts, the operation calls the same methods with the same arguments in the
// same order and answers the same envelope as on Node under the `local` profile (full diagnostics); the `hosting` profile refuses it the
// same way on both sides (it is OFF there); and the run leaves nothing behind in the realm. What the command line sends for the same runs
// is pinned by scripts/tests/cli/write-faults-apps.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const { sameInRealmAsOnNode } = require('./helpers/write-realm.js');

// The environment port of scripts/host/app-create-node.js, in memory: a throwaway workspace whose SDK finds the solution, the one page,
// a free unique name and the base language, reads no table for the page, and saves, adds and publishes the app.
const PAGE = '0f8fad5b-d9cb-469f-a165-70867728950e';
const METHODS = { environment: ['withThrowawaySdk', 'readViewPins', 'randomHex', 'newId'] };
const SDK = ['dataverse.get', 'queryRecords', 'resolveArtifact', 'initWorkspace', 'createArtifact', 'pushArtifact', 'addSolutionComponent', 'publishArtifact'];
const rows = (value) => ({ status: 200, headers: {}, body: { value } });
const appCase = (input) => ({
  op: 'app.create',
  input: { env: 'https://contoso.crm.dynamics.com', name: 'Account Metrics', solution: 'ContosoCore', pageIds: [PAGE], publish: true, ...input },
  methods: METHODS,
  async: ['environment.readViewPins'],
  callbacks: { 'environment.withThrowawaySdk': { arg: 1, sdk: SDK } },
  answer: (port, name, args) => {
    if (port === 'environment') {
      return {
        readViewPins: { dataSources: [], viewIds: [], warnings: [] },
        randomHex: '1a2b3c4d',
        newId: '00000000-0000-4000-8000-000000000009',
      }[name];
    }
    if (name === 'dataverse.get') {
      const [path] = args;
      if (path.startsWith('/uxagentprojects/')) return rows([{ uxagentprojectid: PAGE, name: 'Overview', componentstate: 0 }]);
      if (path.startsWith('/EntityDefinitions(')) return { status: 200, headers: {}, body: { ObjectTypeCode: 10372, MetadataId: '00000000-0000-4000-8000-000000000006' } };
      return rows([]);
    }
    if (name === 'queryRecords') {
      return args[0] === 'solution' ? [{ solutionid: '00000000-0000-4000-8000-000000000007', uniquename: 'ContosoCore', ismanaged: false }] : [{ languagecode: 1033 }];
    }
    if (name === 'resolveArtifact') return [];
    if (name === 'createArtifact') return { id: '00000000-0000-4000-8000-000000000008', ...args[1] };
    if (name === 'pushArtifact') return { id: args[1], saved: true };
    if (name === 'publishArtifact') return { publish: { kind: 'submitted' } };
    return undefined;
  },
});

test('app.create reads, writes, adds and publishes the app in the realm as on Node, in the same order', async () => {
  const { answer, calls } = await sameInRealmAsOnNode(appCase({}));
  assert.equal(answer.ok, true);
  assert.equal(answer.result.uniqueName, 'account_metrics_1a2b3c4d');
  assert.equal(answer.result.published, true);
  assert.equal(answer.result.addedToSolution, true);
  // The reads through the first SDK, then the unique name's check, the language and the view pins; the writes through the second SDK
  // (made in the base language), the new sitemap's id taken first.
  assert.deepEqual(calls.map(([port, name]) => `${port}.${name}`), [
    'environment.withThrowawaySdk', 'sdk.make', 'sdk.queryRecords', 'sdk.dataverse.get', 'sdk.dataverse.get', 'environment.randomHex',
    'sdk.resolveArtifact', 'sdk.dataverse.get', 'sdk.queryRecords', 'environment.readViewPins', 'sdk.make', 'environment.newId',
    'sdk.initWorkspace', 'sdk.createArtifact', 'sdk.pushArtifact', 'sdk.addSolutionComponent', 'sdk.addSolutionComponent',
    'sdk.addSolutionComponent', 'sdk.publishArtifact',
  ]);
  assert.deepEqual(calls[10][2], { languageCode: 1033 });
  assert.deepEqual(calls[15][2], { componentId: '00000000-0000-4000-8000-000000000008', componentType: 80, solutionUniqueName: 'ContosoCore' });
});

test('app.create refuses an empty page list in the realm as on Node, before any port', async () => {
  const { answer, calls } = await sameInRealmAsOnNode(appCase({ pageIds: [] }));
  assert.equal(answer.ok, false);
  assert.equal(answer.error.code, 'INVALID_INPUT');
  assert.deepEqual(calls, []);
});
