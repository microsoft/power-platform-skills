'use strict'; // @test area=engine-core layer=root kind=behaviour
// A managed view or chart create (engine/managed/view-reconcile.js and engine/managed/chart-reconcile.js, under the stable creates of
// host/creates-stable-build.js) sends through a managed create port when the build root hands one on the reconciler context
// (`ctx.managedPort.creates`): the create's pin (`materialised`) and its push run on the child the port hands the create's work, and
// nothing goes through the build's own SDK. Without one, the create runs as it always has.
//
// The pins are real: the stable creates' `materialised` over the publication barrier, and the push a POST through the plugin's
// HTTP client over the barrier's transport gate, so a push whose body is not the draft's is refused at the transport. The body a
// draft's push must carry (host/create-request-body.js expectedCreateBody) is replaced before the stable creates load, by the
// fake workspace's own answer: a draft { id, name } becomes { name, <idField>: id }.

const crb = require('../../../../../../plugins/model-apps/scripts/host/create-request-body.js');

crb.expectedCreateBody = async (sdk, family, id, artifact) => ({ name: artifact.name, [family.idField]: id });

const test = require('node:test');
const assert = require('node:assert/strict');
const { createStableCreates } = require('../../../../../../plugins/model-apps/scripts/host/creates-stable-build.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { createAzHttpClient } = require('../../../../../../plugins/model-apps/scripts/host/sdk-http-client.js');
const { applyViewReconcile } = require('../../../../../../plugins/model-apps/engine/managed/view-reconcile.js');
const { applyChartReconcile } = require('../../../../../../plugins/model-apps/engine/managed/chart-reconcile.js');

const ORG = 'https://contoso.crm.dynamics.com';
const API = `${ORG}/api/data/v9.2`;
const ROW = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
const FAMILY = { view: ['savedqueries', 'savedqueryid'], chart: ['savedqueryvisualizations', 'savedqueryvisualizationid'] };
// A store the stable creates accept (pending attempts of both families) and that `materialised` reads only as "there is a store".
const STORE = Object.freeze({ snapshot: () => ({ envelope: { attempts: [{ family: 'view' }, { family: 'chart' }] } }), readGroup: () => ({ committed: null, pending: null }) });

const tick = () => new Promise((r) => setImmediate(r));

// The workspace, one barrier, one client over its gate, and the stable creates over a base port that hands the create its row id.
// `pushed(kind, id, name)` POSTs a row's create body through the gate a tick later, as an SDK push would, and answers the push
// result the reconcilers read. `calls` lists every call on the build's own SDK and on the stable port's `materialised`.
function world() {
  const trace = [];
  const calls = [];
  const drafts = new Map();
  const barrier = createPublicationBarrier();
  const socket = async (req) => {
    trace.push(`send ${req.method} ${new URL(req.url).pathname.replace(/^\/api\/data\/v9\.\d\//, '')} ${req.body}`);
    return { statusCode: 204, headers: {}, body: '' };
  };
  const client = createAzHttpClient(ORG, { getToken: () => 'test-token', sleep: async () => {}, random: () => 0, now: () => 0, request: barrier.gateRequest(socket) });
  const pushed = async (kind, id, name) => {
    await tick();
    const [collection, idField] = FAMILY[kind];
    const res = await client.post(`${API}/${collection}`, { name, [idField]: id });
    return res && res.status >= 200 && res.status < 300 ? { saved: true, id } : { saved: false };
  };
  const sdk = {
    listArtifacts: async (type) => [...drafts.values()].filter((d) => d.kind === type).map((d) => ({ id: d.artifact.id })),
    diffArtifact: async (type, id) => ({ changes: drafts.has(id) ? [{ pointer: '', type: 'added', newValue: drafts.get(id).artifact }] : [] }),
    createArtifact: async (kind, artifact) => {
      calls.push(`sdk.createArtifact ${kind}`);
      drafts.set(artifact.id, { kind, artifact });
      return artifact;
    },
    pushArtifact: (kind, id) => {
      calls.push(`sdk.pushArtifact ${kind}`);
      return pushed(kind, id, drafts.get(id).artifact.name);
    },
    fetchArtifact: async () => null,
    getArtifact: async () => null,
  };
  const basePort = {
    run: async (request, execute) => {
      const out = await execute({ id: ROW, childIds: {} });
      return { outcome: out.outcome === 'saved' ? 'created' : out.outcome, id: ROW, childIds: {} };
    },
  };
  const stable = createStableCreates({ spec: {}, sdk, store: STORE, barrier, basePort });
  // Each create runs scoped (port.runScoped), as the build hands the reconcilers its port: its own `materialised` is handed to that
  // create's work, never found in an ambient store, so the managed port below pins through the one its row's create was handed
  // (`scopes`, by the row id).
  const scopes = new Map();
  const creates = {
    run: (request, execute) => stable.port.runScoped(request, (ids, create) => {
      scopes.set(String(ids.id).toLowerCase(), create);
      return execute(ids, Object.freeze({ ...create, materialised: (args) => (calls.push(`creates.materialised ${args.kind}`), create.materialised(args)) }));
    }),
  };
  return { trace, calls, drafts, sdk, stable, creates, scopes, pushed };
}

// A managed create port: its `run(key, work)` hands the work a child with exactly `materialised` and `pushArtifact` (reading any
// other member throws), the pin through the stable creates and the push through the world's gate, with the push's body named by
// `pushName` (the draft's own name when absent). `ended` makes it a create kept past its lease: refused before the work runs.
function portOver(w, { pushName, ended = false } = {}) {
  const port = { runs: [], childCalls: [] };
  const own = {
    materialised: (args) => (port.childCalls.push(`materialised ${args.kind} ${args.id} ${args.artifact.name}`), (w.scopes.get(String(args.id).toLowerCase()) || w.stable.port).materialised(args)),
    pushArtifact: (kind, id) => (port.childCalls.push(`pushArtifact ${kind} ${id}`), w.pushed(kind, id, pushName || w.drafts.get(id).artifact.name)),
  };
  const child = new Proxy(own, {
    get(target, member) {
      if (typeof member === 'string' && !Object.hasOwn(target, member)) throw new Error(`the create child has no ${member}`);
      return target[member];
    },
  });
  port.creates = {
    run: async (key, work) => {
      port.runs.push(key);
      if (ended) throw Object.assign(new Error('the create was kept past its lease'), { code: 'managed-lease-ended' });
      return work(child);
    },
  };
  return port;
}

const plans = {
  view: { action: 'create', refused: [], unknown: [], key: 'contoso_open', intent: { entity: 'account', name: 'Open accounts' }, createArtifact: { name: 'Open accounts' } },
  chart: { action: 'create', refused: [], unknown: [], key: 'contoso_bytype', intent: { entity: 'account', name: 'By type' }, createArtifact: { name: 'By type' } },
};
// The reconciler context as the build makes it — the stable creates' port and the managed bindings (`managed`, today's
// `{ lookup, observe }`) — with, when one is handed, the managed port on its own key (`managedPort`).
const apply = (kind, w, port, managed = w.stable.managed) => (kind === 'view' ? applyViewReconcile : applyChartReconcile)(plans[kind], { sdk: w.sdk }, { creates: w.creates, managed, ...(port ? { managedPort: { creates: port.creates } } : {}) });
const codes = (out) => [...out.refused, ...out.unknown].map((r) => r.code);

for (const kind of ['view', 'chart']) {
  test(`a managed ${kind} create pins and pushes its draft on the child the managed port hands it, never through the build's own SDK`, async () => {
    const w = world();
    const port = portOver(w);
    const out = await apply(kind, w, port);
    assert.deepEqual(out.saved.map((s) => [s.kind, s.id, s.created]), [[kind, ROW, true]], JSON.stringify(codes(out)));
    assert.deepEqual(port.runs, [{ kind, key: plans[kind].key, id: ROW }], 'one create run, named by the create\'s kind, key and row');
    assert.deepEqual(port.childCalls, [`materialised ${kind} ${ROW} ${plans[kind].createArtifact.name}`, `pushArtifact ${kind} ${ROW}`]);
    assert.deepEqual(w.calls, [`sdk.createArtifact ${kind}`], 'only the local draft is made with the build\'s SDK; its pin and push are the child\'s');
    const [collection, idField] = FAMILY[kind];
    assert.deepEqual(w.trace, [`send POST ${collection} {"name":"${plans[kind].createArtifact.name}","${idField}":"${ROW}"}`]);
  });

  test(`a managed ${kind} create's pin holds until its push through the child settles: a push of another body is refused unsent`, async () => {
    const w = world();
    const port = portOver(w, { pushName: 'Edited' });
    const out = await apply(kind, w, port);
    assert.deepEqual(codes(out), [`${kind}-create-refused`]);
    assert.deepEqual(port.childCalls.map((c) => c.split(' ')[0]), ['materialised', 'pushArtifact']);
    assert.deepEqual(w.trace, [], 'the transport never saw the edited create');
    // Once the create has ended its pin is released, so the same row's push is no longer held to the draft.
    assert.deepEqual(await w.pushed(kind, ROW, 'Later'), { saved: true, id: ROW });
  });

  test(`a managed ${kind} create kept past its lease is refused unsent, and the build's own SDK is not used instead`, async () => {
    const w = world();
    const port = portOver(w, { ended: true });
    const out = await apply(kind, w, port);
    assert.deepEqual(codes(out), [`${kind}-create-refused`]);
    assert.equal(port.runs.length, 1);
    assert.deepEqual(port.childCalls, []);
    assert.deepEqual(w.calls, [`sdk.createArtifact ${kind}`]);
    assert.deepEqual(w.trace, []);
  });

  test(`without a managed create port a ${kind} create pins through the stable creates and pushes with the build's own SDK, as before`, async () => {
    const w = world();
    const out = await apply(kind, w, null);
    assert.deepEqual(out.saved.map((s) => [s.kind, s.id]), [[kind, ROW]], JSON.stringify(codes(out)));
    assert.deepEqual(w.calls, [`sdk.createArtifact ${kind}`, `creates.materialised ${kind}`, `sdk.pushArtifact ${kind}`]);
    assert.equal(w.trace.length, 1);
  });

  test(`the managed bindings a ${kind} create's context already holds are never taken for a port, even if they gain a set or creates member`, async () => {
    const w = world();
    const port = portOver(w);
    const decoy = { ...w.stable.managed, creates: port.creates, set: () => { throw new Error('the bindings were taken for a port'); } };
    const out = await apply(kind, w, null, decoy);
    assert.deepEqual(out.saved.map((s) => [s.kind, s.id]), [[kind, ROW]], JSON.stringify(codes(out)));
    assert.deepEqual(port.runs, [], 'only the context\'s own port key hands a port');
    assert.deepEqual(w.calls, [`sdk.createArtifact ${kind}`, `creates.materialised ${kind}`, `sdk.pushArtifact ${kind}`]);
  });

  test(`a handed port that is not complete for a ${kind} create — its creates.run, or the child's materialised or pushArtifact — is refused typed, nothing pinned or sent, never the build's own SDK`, async () => {
    const getter = (o, k, v) => Object.defineProperty(o, k, { get: () => v, enumerable: true, configurable: true });
    const ports = {
      'no creates': () => ({}),
      'creates without run': () => ({ creates: {} }),
      'a run that is not a function': () => ({ creates: { run: 'run' } }),
      'creates behind a getter': (port) => getter({}, 'creates', port.creates),
      'an inherited run': (port) => ({ creates: Object.create(port.creates) }),
      'a child without materialised': (port) => ({ creates: { run: (key, work) => port.creates.run(key, (child) => work({ pushArtifact: child.pushArtifact })) } }),
      'a child without pushArtifact': (port) => ({ creates: { run: (key, work) => port.creates.run(key, (child) => work({ materialised: child.materialised })) } }),
      'a child whose pushArtifact is a getter': (port) => ({ creates: { run: (key, work) => port.creates.run(key, (child) => work(getter({ materialised: child.materialised }, 'pushArtifact', child.pushArtifact))) } }),
      'a port that swallows the refusal': (port) => ({ creates: { run: (key, work) => port.creates.run(key, (child) => Promise.resolve(work({ materialised: child.materialised })).catch(() => ({ outcome: 'saved', id: ROW }))) } }),
      'no child': (port) => ({ creates: { run: (key, work) => port.creates.run(key, () => work(undefined)) } }),
    };
    for (const [name, make] of Object.entries(ports)) {
      const w = world();
      const port = portOver(w);
      const out = await (kind === 'view' ? applyViewReconcile : applyChartReconcile)(plans[kind], { sdk: w.sdk }, { creates: w.creates, managed: w.stable.managed, managedPort: make(port) });
      assert.deepEqual(codes(out), ['creation-port-incomplete'], `${name}: ${JSON.stringify(codes(out))}`);
      assert.deepEqual(out.saved, [], name);
      assert.deepEqual(port.childCalls, [], `${name}: nothing pinned or pushed through the child`);
      assert.deepEqual(w.calls, [`sdk.createArtifact ${kind}`], `${name}: only the local draft, never the build's own pin or push`);
      assert.deepEqual(w.trace, [], `${name}: nothing sent`);
    }
  });
}
