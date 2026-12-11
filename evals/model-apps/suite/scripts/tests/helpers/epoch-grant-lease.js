'use strict';
// One build lease over the PHYSICAL port, for the two late sends the epoch hold grants (engine/gates/epoch-grants.js): a write
// root on Node's evidenced HTTP to a loopback server, the real binding store on disk, the real lease publication and managed
// lifecycle, and the REAL runManagedFeature driven by a stand-in feature through the lifecycle's bound runner. `seen` is what
// reached the server, so "nothing was sent" is read off the wire, not off a fake.
const nodeHttp = require('node:http');
const assert = require('node:assert/strict');
const { evidencedEngineHttp } = require('../../../../../../plugins/model-apps/scripts/host/node-transport.js');
const { createNodeUrl } = require('../../../../../../plugins/model-apps/scripts/host/node/url.js');
const { createCancelController } = require('../../../../../../plugins/model-apps/engine/ports/cancel.js');
const { createWriteRoot } = require('../../../../../../plugins/model-apps/engine/gates/write-root.js');
const { createManagedLifecycle } = require('../../../../../../plugins/model-apps/engine/build/managed-lifecycle.js');
const { createLeasePublication, createLeaseWorkflow } = require('../../../../../../plugins/model-apps/engine/build/apply-lease-ports.js');
const { openManagedContext } = require('../../../../../../plugins/model-apps/scripts/host/managed-bindings.js');
const { runManagedFeature } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { environmentFingerprint } = require('../../../../../../plugins/model-apps/scripts/host/page-ownership-records.js');
const D = require('./gate-pairs-dispatch.js');
const { makeTempDir } = require('./temp-dirs.js');

const ENV = 'https://contoso.crm.dynamics.com';
const APP = 'contoso_app';
const SOL = 'contoso_solution';
const MAIN = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.epoch-grant-sentinel';
const UNSIGNED = Object.freeze({ identity: () => null, read: () => ({ token: null }) });
const BASES = Object.freeze({ provision: Object.freeze({ name: 'provision' }), sdk: Object.freeze({ name: 'sdk' }) });
const H = (c) => c.repeat(64);
const ACCOUNT = { type: 'table', table: 'account' };
const halt = (phase, label, code, { cause } = {}) => Object.assign(new Error(`${label}: ${code}`), { phase, code, cause });
const settled = (p) => Promise.resolve(p).then((r) => (r && r.status) || r, (e) => e.code || `${e.name}: ${e.message}`);

// A stand-in managed feature for one form root (`key`, `id`): its plan, proof and records are fixed, its `apply` is given, and
// `extra` replaces any member.
const standInFeature = ({ barrier, apply, key = 'account/main', id = MAIN }) => (extra = {}) => ({
  phase: 'forms', family: 'form', key, knownScopes: [ACCOUNT], knownIds: [id], halt, barrier,
  preflight: async () => {},
  resolve: async () => ({}),
  plan: async () => ({ root: { kind: 'form', key, id }, expected: { proofVersion: 1, proofSchema: 'form-v1', rootId: id, baseProofSha256: null, sentProjectionSha256: H('b'), preservationSha256: H('c'), baseObservation: null, children: [] }, declarationSha256: H('e'), publication: { scope: ACCOUNT, state: 'owed' } }),
  apply,
  prove: async () => ({
    savedProof: { savedSha256: H('1') }, acknowledgedRoot: true,
    proof: { savedSha256: H('1'), semanticSha256: H('2'), preservationSha256: H('3'), expectedChildrenSha256: null }, consumerState: { declaration: {}, children: {}, proofSchema: 'form-v1' },
    records: [{ formatVersion: 1, appUniqueName: APP, environmentFingerprint: environmentFingerprint(ENV), kind: 'form', key, id, intentSha256: H('a'), origin: 'created' }],
    publication: { scope: ACCOUNT, state: 'owed', desiredSha256: H('d'), dispatchToken: null },
  }),
  ensureMembership: async () => undefined,
  ...extra,
});
// A loopback server answering 204 (or `answer(req, entry)`) to everything, keeping each request's method, path, If-Match and
// body as `entry`. `answer` gives a status, or (perhaps as a promise) `{ status, headers, body }` with a string body.
async function serve(answer = () => 204, port = 0) {
  const seen = [];
  const server = nodeHttp.createServer((req, res) => {
    const parts = [];
    req.on('data', (b) => parts.push(b));
    req.on('end', async () => {
      const entry = { method: req.method, path: req.url, ifMatch: req.headers['if-match'] || null, body: Buffer.concat(parts).toString('utf8') };
      seen.push(entry);
      const a = await answer(req, entry);
      const { status, headers = {}, body = '' } = typeof a === 'number' ? { status: a } : a;
      res.writeHead(status, { ...headers, 'Content-Length': String(Buffer.byteLength(body)) });
      res.end(body);
    });
  });
  await new Promise((resolve) => { server.listen(port, '127.0.0.1', resolve); });
  return { origin: `http://127.0.0.1:${server.address().port}`, seen, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}

// `body({ runFeature, feature, view, store, dir, origin, seen, ... })` runs inside the lease's own attempt scope. The provision SDK a
// scope derives is a stand-in over that scope's own client, as root leases derive it from the scope (build-root-leases.js); its
// addSolutionComponent posts to `path` (a $batch, to see that the scope alone grants nothing); `provision(child, standIn)` derives it
// instead. `ends`: the root's end status; `answer(req)`: the server's status for a request; `receipts`: the run and the lease
// publication are bound to the store's publication barrier, so a dashboard create's receipt can be taken. `selected(receipt)`:
// the lifecycle's selected producer answers this in place of its own `receipt` (a stand-in over the real one). `fork(child,
// workspace, url)`: the lease's fork of a registered workspace over a gate child (as the root forks it), so a dashboard scope may
// name its declared `target` and its declared work is handed its workspace facet (engine/build/dashboard-facet.js). `dryFor(binding)`:
// the root's dry-create opener for such a scope (absent: a dry create answering nothing). `derive(clients, bind)`: the root
// view's derive, as the build root's puts a fork of each registered workspace under the scope (build-root-leases.js).
// `basesOf({ view, origin })`: the lease's bases, made over the attempt's view (absent: two placeholders), handed on as `bases`.
// `storeDir`: the binding store's folder, so a later lease (the next run) reopens the store an earlier one left (absent: a new one);
// `listenPort`: the server's port, so that run's SDK workspace, bound to the origin it was made over, is the same org's (absent: any).
async function grantLease(body, { override = {}, effects, path = 'AddSolutionComponent', ends = 'ok', provision = null, answer, receipts = false, selected = null, fork = null, dryFor = () => async () => null, derive = null, basesOf = null, storeDir = null, listenPort = 0 } = {}) {
  const server = await serve(answer, listenPort);
  const now = Date.now();
  try {
    const { port, evidence } = evidencedEngineHttp(server.origin, UNSIGNED);
    const barrier = createPublicationBarrier();
    const dir = storeDir || makeTempDir('epoch-grant-');
    const real = openManagedContext({ workspaceDir: dir, environment: ENV, appUniqueName: APP, solutionUniqueName: SOL, barrier }).store;
    const store = new Proxy(real, { get: (t, k) => (Object.hasOwn(override, k) ? override[k] : (typeof t[k] === 'function' ? t[k].bind(t) : t[k])) });
    const root = createWriteRoot({
      transport: {
        http: port, clock: { now: () => now, sleep: async () => {} }, entropy: { bytes: (n) => new Uint8Array(n) }, url: createNodeUrl(),
        cancel: createCancelController().signal, dataverseOrigin: (t) => (String(t).replace(/\/+$/, '') === server.origin ? server.origin : null),
        target: server.origin, makeError: (code, message) => Object.assign(new Error(message), { code }), deadlineMs: now + 600_000, maxResponseBytes: 1_000_000,
      },
      evidence, effects: effects || real, dispatch: D.D_KIT, sources: { dataverse: { audience: 'dataverse', getToken: () => TOKEN } }, ...(receipts ? { barrier } : {}),
    });
    root.connect('dataverse');
    const top = root.views(derive);
    const url = (p) => `${server.origin}/api/data/v9.2/${p}`;
    const standIn = (child) => ({
      addSolutionComponent: (o) => child.dataverse.post(url(path), { ComponentId: o.componentId, ComponentType: o.componentType, SolutionUniqueName: o.solutionUniqueName, AddRequiredComponents: false }),
    });
    const provisionOf = provision ? (child) => provision(child, standIn) : standIn;
    try {
      // A run that ends failed (`ends`) latched a refusal its scope rejects with too; only the body's own assertion is rethrown.
      const scoped = top.withScope(root.run.attempt(), async (view) => {
        const bases = basesOf ? await basesOf({ view, origin: server.origin }) : BASES;
        const lp = createLeasePublication({ run: root.run, store: () => store, live: () => true, from: view, bases, provisionOf, ...(receipts ? { barrier } : {}), ...(fork ? { forkOf: (child, ws) => fork(child, ws, url), dryFor } : {}) });
        // The lease's workflow port as root leases compose it, its provision SDK a stand-in over the scope's own client.
        const workflow = createLeaseWorkflow({ run: root.run, view, ready: () => true, provisionOf: (child) => ({ dataverse: { httpClient: child.dataverse } }), bindLatched: () => false });
        const pick = selected && Object.freeze((sel) => { const p = lp.publication(sel); return Object.freeze({ ...p, receipt: selected(p.receipt) }); });
        const lc = createManagedLifecycle({ ...lp, ...(pick ? { publication: pick, takeOwner: (pub, sel) => lp.takeOwner(lp.publication, sel) } : {}), store: () => store, live: () => true, bases, operation: 'build', runManagedFeature, effects: workflow.runEffect });
        const feature = standInFeature({ barrier, apply: async () => ({ sent: (await view.dataverse.post(url('accounts'), { name: 'a' })).status === 204 }) });
        await body({ runFeature: lc.managed('provision'), feature, barrier, workflow, lc, lp, bases, view, top, store, real, root, url, dir, origin: server.origin, seen: server.seen });
      });
      await (ends === 'ok' ? scoped : scoped.catch((e) => { if (e instanceof assert.AssertionError) throw e; }));
    } finally {
      assert.equal((await root.end()).status, ends);
    }
  } finally {
    await server.close();
  }
}

// The paths that reached the server, by their last segment: `POST accounts`, `POST AddSolutionComponent`, `PATCH workflows(…)`.
const sent = (seen) => seen.map((s) => `${s.method} ${s.path.split('/').pop()}`);

module.exports = { grantLease, standInFeature, sent, settled, ENV, APP, MAIN, OTHER, SOL, H, BASES };
