'use strict'; // @test area=build layer=root kind=pin
// Locks on today's managed creates and updates, pinned through the build's own entry (buildModelApp, the function the command
// line runs) and the real vendored SDK over the fake Dataverse orgs, before the managed families' sends can be routed through a
// port the build root hands. Each lock passes on the code as it is; a change to one request, its order or its refusal fails it.
//   - a declared view / chart: its create at the derived id, an update of that row by a workspace that never recorded it
//     (only with the adoption approval), an ordinary update of the recorded row, and the same unrecorded row edited with no
//     approval (refused, nothing sent);
//   - a create whose answer was lost: the next builds never post it again, and the row is proved, not created twice;
//   - a protected configuration item's exact edit: its requests, in order.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createMakerSdk, createNodeWorkspaceStorage } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { createStableCreates } = require('../../../../../../plugins/model-apps/scripts/host/creates-stable-build.js');
const { createPassthroughCreates } = require('../../../../../../plugins/model-apps/scripts/host/creates-passthrough.js');
const { openManagedBindings } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { buildModelApp, authorizationKeys } = require('../helpers/build-host-for-test.js');
const { createFakeBuildOrg } = require('../helpers/fake-app-build-org.js');
const { gatedClient } = require('../helpers/gated-fake-client.js');

const ENTITIES = { contoso_item: { attributes: { contoso_name: 'String', contoso_code: 'String', contoso_kind: 'Picklist' } } };
const SOLUTION = 'ContosoStable';
const APP = 'contoso_stableids';
const VIEW_KEY = 'contoso_item/Declared Items';
const CHART_KEY = 'contoso_item/By Kind';

function stableSpec(edit = '') {
  return {
    createIdentity: 'stable-v1',
    solution: { uniqueName: SOLUTION, displayName: 'Contoso Stable', publisherPrefix: 'contoso' },
    app: { name: 'Stable Ids', uniqueName: APP },
    entities: [{
      schemaName: 'contoso_item', displayName: 'Item', existing: true, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
      columns: [{ schemaName: 'contoso_code', displayName: 'Code', type: 'Text' }, { schemaName: 'contoso_kind', displayName: 'Kind', type: 'Choice', options: ['A', 'B'] }],
    }],
    views: [{ entity: 'contoso_item', name: 'Declared Items', reconcile: 'declared', columns: ['contoso_name', 'contoso_code'], ...(edit ? { description: edit } : {}) }],
    charts: [{ entity: 'contoso_item', name: 'By Kind', chartType: 'Pie', groupBy: 'contoso_kind', reconcile: 'declared', ...(edit ? { description: edit } : {}) }],
    appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_item', title: 'Items' }] }] }] },
  };
}

const derived = (spec) => {
  const s = createStableCreates({ spec, sdk: null, store: null, basePort: createPassthroughCreates() });
  return { view: s.identityFor('view', VIEW_KEY).id, chart: s.identityFor('chart', CHART_KEY).id };
};
const storeOf = (org, dir) => openManagedBindings({ workspaceDir: dir, environment: org.origin, appUniqueName: APP, solutionUniqueName: SOLUTION });
const COLLECTIONS = { view: 'savedqueries', chart: 'savedqueryvisualizations' };
// The row writes of the two families (a create's POST, an edit's PATCH), as `METHOD /collection(<id>)`, in order.
const rowWrites = (calls) => calls.filter((c) => c.method !== 'GET' && /^\/(savedqueries|savedqueryvisualizations)(\(|$|\?)/.test(c.path))
  .map((c) => `${c.method} ${c.path.replace(/\?.*$/, '')}`);

// One invocation of the build's entry over a fresh SDK on `dir`, as a command-line run reuses its durable workspace. The
// approvals are parsed from the command-line tokens by the entry's own parser. The engine is narrowed to the two phases
// these locks are about. `before(org)` runs once the SDK is made, before anything is sent.
async function cli(org, dir, spec, { authorize = [], before } = {}) {
  const parsed = authorizationKeys(authorize.flatMap((a) => ['--authorize', a]), spec);
  assert.equal(parsed.error, null, parsed.error);
  const publicationBarrier = createPublicationBarrier();
  const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(dir), instanceUrl: org.origin, httpClient: gatedClient(org, publicationBarrier) });
  await sdk.initWorkspace();
  const restore = before ? before(org) : null;
  const mark = org.calls.length;
  let out;
  let err;
  try {
    out = await buildModelApp(spec, { apply: true, env: org.origin, workspaceDir: dir, appDir: dir, retryDelayMs: 0, ...(parsed.adopt.size ? { authorizedAdoption: parsed.adopt } : {}) },
      { sdk, provisionSdk: sdk, runBuild: (s, o) => runSdkBuild(s, { ...o, phases: ['views', 'charts'] }), publicationBarrier, warn: () => {}, log: () => {} });
  } catch (e) {
    err = e;
  } finally {
    if (restore) restore();
  }
  const calls = org.calls.slice(mark);
  return { out, err, sdk, calls, writes: calls.filter((c) => c.method !== 'GET') };
}
const okOf = (r) => (r.err ? `${r.err.code}: ${r.err.message}` : r.out.ok ? '' : JSON.stringify(r.out.errors));

test('a declared view and chart: created at the derived id, updated by an unrecorded workspace only with its approval, updated at the recorded id, and refused unsent without the approval', async () => {
  const org = createFakeBuildOrg({ entities: ENTITIES });
  const ids = derived(stableSpec());
  const recorded = makeTempDir('managed-lock-recorded-');

  const create = await cli(org, recorded, stableSpec());
  assert.equal(okOf(create), '');
  assert.deepEqual(rowWrites(create.calls), [`POST /${COLLECTIONS.view}`, `POST /${COLLECTIONS.chart}`]);
  for (const kind of ['view', 'chart']) {
    const g = storeOf(org, recorded).readGroup(kind, kind === 'view' ? VIEW_KEY : CHART_KEY);
    assert.equal(g.committed.root.id, ids[kind]);
    assert.equal(g.committed.records[0].origin, 'created');
  }

  // The recording workspace edits its own rows at their recorded ids, with no approval.
  const ordinary = await cli(org, recorded, stableSpec('Edited at the recorded id'));
  assert.equal(okOf(ordinary), '');
  assert.deepEqual(rowWrites(ordinary.calls), [`PATCH /${COLLECTIONS.view}(${ids.view})`, `PATCH /${COLLECTIONS.chart}(${ids.chart})`]);
  assert.equal(storeOf(org, recorded).readGroup('view', VIEW_KEY).committed.records[0].origin, 'created');

  // Another workspace never recorded these rows: an edit is sent to the derived id only under the adoption approval (with
  // the overwrite approval too, since to that workspace the row's text differs from the spec it declares).
  const adopter = makeTempDir('managed-lock-adopter-');
  const adopted = await cli(org, adopter, stableSpec('Edited under the adoption approval'), {
    authorize: [`adopt:view:${VIEW_KEY}`, `adopt:chart:${CHART_KEY}`, `overwrite:view:${VIEW_KEY}`, `overwrite:chart:${CHART_KEY}`],
  });
  assert.equal(okOf(adopted), '');
  assert.deepEqual(rowWrites(adopted.calls), [`PATCH /${COLLECTIONS.view}(${ids.view})`, `PATCH /${COLLECTIONS.chart}(${ids.chart})`]);
  assert.equal(storeOf(org, adopter).readGroup('view', VIEW_KEY).committed.records[0].origin, 'adopted');

  // A third workspace reusing the rows with no record of them and no approval: refused, nothing sent, nothing bound.
  const stranger = makeTempDir('managed-lock-stranger-');
  const refused = await cli(org, stranger, stableSpec('Edited with no record and no approval'));
  assert.notEqual(okOf(refused), '', 'the unrecorded rows are refused');
  assert.match(okOf(refused), /view-adoption-not-authorized/, 'the view is refused for want of the adoption approval, not for another reason');
  assert.match(okOf(refused), /chart-adoption-not-authorized/, 'the chart is refused for want of the adoption approval, not for another reason');
  assert.deepEqual(refused.writes, []);
  assert.equal(storeOf(org, stranger).readGroup('view', VIEW_KEY).committed, null);
  assert.equal(storeOf(org, stranger).readGroup('chart', CHART_KEY).committed, null);
});

// A create whose answer was lost after the fake stored the row: the transport throws once the save is done.
const loseNextCreateAnswer = (collection) => (org) => {
  const original = org.httpClient.post;
  let lost = false;
  org.httpClient.post = async (url, body, ...rest) => {
    const response = await original(url, body, ...rest);
    if (!lost && new RegExp(`/${collection}(?:\\?|$)`, 'i').test(url)) {
      lost = true;
      throw Object.assign(new Error('response lost after save'), { code: 'ECONNRESET' });
    }
    return response;
  };
  return () => { org.httpClient.post = original; };
};

for (const kind of ['view', 'chart']) {
  test(`a ${kind} create whose answer was lost is never posted again: the kept draft stops the next build, and after its discard the row is proved and bound`, async () => {
    const org = createFakeBuildOrg({ entities: ENTITIES });
    const dir = makeTempDir('managed-lock-retry-');
    const key = kind === 'view' ? VIEW_KEY : CHART_KEY;
    const only = () => { const s = stableSpec(); if (kind === 'view') s.charts = []; else s.views = []; return s; };
    const id = derived(stableSpec())[kind];

    const lost = await cli(org, dir, only(), { before: loseNextCreateAnswer(COLLECTIONS[kind]) });
    assert.match(okOf(lost), /create-local-draft-kept/);
    assert.deepEqual(rowWrites(lost.calls), [`POST /${COLLECTIONS[kind]}`]);
    assert.equal(storeOf(org, dir).readGroup(kind, key).pending.root.id, id);

    const stopped = await cli(org, dir, only(), { authorize: [`adopt:${kind}:${key}`] });
    assert.match(okOf(stopped), /create-completion-required/);
    assert.deepEqual(stopped.writes, []);

    await stopped.sdk.deleteArtifact(kind, id);
    const proved = await cli(org, dir, only(), { authorize: [`adopt:${kind}:${key}`] });
    assert.equal(okOf(proved), '');
    assert.deepEqual(rowWrites(proved.calls), [], 'proved, never created again');
    assert.equal(org.fake.rows(COLLECTIONS[kind]).length, 1);
    const g = storeOf(org, dir).readGroup(kind, key);
    assert.equal(g.pending, null);
    assert.equal(g.committed.root.id, id);
  });
}

// --- a protected configuration item's exact edit ---------------------------------------------------------------------------------
const { API, configSpec, configHarness, configPass, shapeOf } = require('../helpers/protected-config-harness.js');

test('a protected Custom API\'s exact edit sends today\'s requests in today\'s order: the root alone, and the root with a new child', async () => {
  const shapes = {};
  for (const [label, api] of [
    ['root', { ...API, description: 'Adds two numbers' }],
    ['root and child', { ...API, description: 'Adds two numbers', requestParameters: [...API.requestParameters, { uniqueName: 'B', type: 'string' }] }],
  ]) {
    const h = await configHarness();
    await configPass(h, configSpec());
    const shape = shapeOf(await configPass(h, configSpec({ customApis: [api] })));
    assert.deepEqual(h.org.unexpected, []);
    // The writes are spelled out; the whole sequence (every read included, about sixty requests) is held by its digest.
    // The newer SDK reads the provisioned languages after each expanded fetch of the API as well as before its push.
    shapes[label] = { writes: shape.filter((s) => !s.startsWith('GET ')), count: shape.length, sha256: crypto.createHash('sha256').update(shape.join('\n')).digest('hex') };
  }
  assert.deepEqual(shapes, EXACT_EDIT);
});
const EXACT_EDIT = {
  'root and child': {
    count: 64,
    sha256: '3ab606575f55f9b66eeda6df5877ffe7051485764e6f9afd6f8ae61f454eaf64',
    writes: [
      'POST /$batch',
      '  PATCH /customapis(<id1>)?$select=customapiid',
      '  POST /customapirequestparameters?$select=customapirequestparameterid',
      'POST /AddSolutionComponent',
    ],
  },
  root: {
    count: 57,
    sha256: '172ef339b458930350ab23e6acb1c9100ab82baf74f3a05c6c833176164f1a93',
    writes: ['PATCH /customapis(<id1>)?$select=customapiid'],
  },
};
