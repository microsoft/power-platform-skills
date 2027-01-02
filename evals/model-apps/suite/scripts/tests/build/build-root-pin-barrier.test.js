'use strict'; // @test area=build layer=root kind=behaviour
// The build's publication barrier as the root's write root binds it (engine/gates/write-root.js createBuildWriteRoot binds the
// barrier it is handed to its run; gate-run.js hands the dispatch facets the create facets' pin binding; dispatch-facets.js
// `bindPublicationBarrier` binds the pins first and the publish screen after). The root binds nothing of its own: one barrier,
// bound once when the write root is made, screens every publish and every pinned create of the run — and a store-backed view or
// chart create pins its draft through that one barrier, never a barrier bound later.
require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { evidencedBuildRoot, serve } = require('../helpers/write-root-probe.js');
const { witness } = require('../helpers/build-root-witness.js');
const { createDryOpener } = require('../../../../../../plugins/model-apps/engine/build/dry-opener.js');
const { engineBuildParts } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const { TERMINAL_CODES } = require('../../../../../../plugins/model-apps/engine/gates/build-ports.js');
const G = require('../helpers/gate-pairs.js');
const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.build-root-pin-barrier';
const sources = () => ({ dataverse: { audience: 'dataverse', getToken: () => TOKEN } });
const failure = (p) => Promise.resolve(p).then(() => null, (e) => e);
const VIEW = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
const CHART = 'c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3';
const FAMILIES = Object.freeze({
  view: Object.freeze({ collection: 'savedqueries', idField: 'savedqueryid' }),
  chart: Object.freeze({ collection: 'savedqueryvisualizations', idField: 'savedqueryvisualizationid' }),
});

// A real barrier whose three factories are counted: a bind asks each once, a no-op rebind asks none.
function counted(barrier = createPublicationBarrier()) {
  const asks = { pinScreen: 0, publishScreen: 0, pinCreate: 0 };
  const wrapped = Object.create(barrier);
  for (const name of Object.keys(asks)) wrapped[name] = (...args) => { asks[name] += 1; return barrier[name](...args); };
  return { barrier: wrapped, asks, real: barrier };
}

async function org() {
  const server = await serve((s) => (s.method === 'POST' ? { status: 204, headers: { 'odata-entityid': `${server.origin}${s.path}(1)` } } : { status: 200, body: { value: [] } }));
  return Object.assign(server, {
    url: (set) => `${server.origin}/api/data/v9.2/${set}`,
    posts: () => server.seen.filter((s) => s.method === 'POST').map((s) => `${s.path} ${s.body.toString()}`),
  });
}

test('the build write root binds its barrier once, pins before the publish screen; the same barrier again is a no-op and another is a wiring fault that leaves the first bound', async () => {
  const server = await org();
  try {
    const first = counted();
    const { root, workflow } = evidencedBuildRoot(server.origin, sources(), { extra: { barrier: first.barrier } }).make();
    workflow.mode('off');
    root.connect('dataverse');
    assert.deepEqual(first.asks, { pinScreen: 1, publishScreen: 2, pinCreate: 0 }, 'bound when the write root is made: the pin screen and its watch, then the publish screen');
    root.run.bindPublicationBarrier(first.barrier);
    root.run.bindPinBarrier(first.barrier);
    assert.deepEqual(first.asks, { pinScreen: 1, publishScreen: 2, pinCreate: 0 }, 'the same barrier again asks nothing');
    const other = counted();
    assert.match(String(await failure(Promise.resolve().then(() => root.run.bindPublicationBarrier(other.barrier)))), /already bound to another publication barrier/);
    assert.match(String(await failure(Promise.resolve().then(() => root.run.bindPinBarrier(other.barrier)))), /already bound to another publication barrier/);
    assert.deepEqual(other.asks, { pinScreen: 0, publishScreen: 0, pinCreate: 0 }, 'another barrier is refused before any of its code runs');
    // The first stays bound: a view create's pin is placed on it, never on the refused one.
    const hook = root.run.materialisedHook({ store: Object.freeze({}), families: FAMILIES, prepare: async ({ id }) => ({ savedqueryid: id, name: 'Declared' }) });
    const top = root.views();
    await top.withScope(root.run.createRun(), (c) => hook(c, { kind: 'view', id: VIEW }));
    assert.equal(first.asks.pinCreate, 1);
    assert.equal(other.asks.pinCreate, 0);
    await root.end(null);
  } finally {
    await server.close();
  }
});

test('a store-backed view or chart create pins its draft on the one barrier: the declared body is sent, an altered one never reaches the socket, and an ordinary publish with no store is still screened by it', async () => {
  const server = await org();
  try {
    const { barrier, asks, real } = counted();
    const { root, workflow } = evidencedBuildRoot(server.origin, sources(), { extra: { barrier } }).make();
    workflow.mode('off');
    root.connect('dataverse');
    const prepare = async ({ kind, id }) => (kind === 'view' ? { savedqueryid: id, name: 'Declared' } : { savedqueryvisualizationid: id, name: 'Declared' });
    const hook = root.run.materialisedHook({ store: Object.freeze({}), families: FAMILIES, prepare });
    const top = root.views();
    const sent = await top.withScope(root.run.createRun(), async (c) => {
      await hook(c, { kind: 'view', id: VIEW });
      await hook(c, { kind: 'chart', id: CHART });
      const altered = await c.dataverse.post(server.url('savedqueries'), { savedqueryid: VIEW, name: 'Altered' }).then((r) => r.status, (e) => e.code || e.message);
      const declared = await c.dataverse.post(server.url('savedqueryvisualizations'), { savedqueryvisualizationid: CHART, name: 'Declared' });
      return { altered, declared };
    });
    assert.equal(asks.pinCreate, 2, 'one pin per draft, both on the bound barrier');
    assert.equal(sent.altered, 409, 'the altered body is answered by the pin, unsent');
    assert.ok(sent.declared && sent.declared.status < 300, 'the declared body is sent');
    assert.deepEqual(server.posts(), [`/api/data/v9.2/savedqueryvisualizations ${JSON.stringify({ savedqueryvisualizationid: CHART, name: 'Declared' })}`], 'only the declared body reached the socket');
    // With no store the hook pins nothing — and an ordinary publish is still screened by the barrier the root bound.
    const storeless = root.run.materialisedHook({ store: null, families: FAMILIES, prepare });
    await top.withScope(root.run.createRun(), (c) => storeless(c, { kind: 'view', id: VIEW }));
    assert.equal(asks.pinCreate, 2, 'no store, no pin');
    // A publish is screened by the barrier the root bound: a blocked table's publish is answered here, never sent (the barrier
    // cuts a publish of nothing), while a publish of another table leaves (control).
    real.block('contact', 'a change of contact is not proved');
    const publishOf = (table) => top.withScope(root.run.configurationWrite(), (cv) => cv.dataverse.post(server.url('PublishXml'), { ParameterXml: `<importexportxml><entities><entity>${table}</entity></entities></importexportxml>` }));
    await publishOf('contact');
    await publishOf('account');
    assert.deepEqual(server.seen.filter((x) => /PublishXml/.test(x.path)).map((x) => /<entity>(\w+)</.exec(x.body.toString())[1]), ['account'], 'only the unblocked publish reached the socket');
    await root.end(null);
  } finally {
    await server.close();
  }
});

test('the build root binds nothing of its own: one write root per build, its barrier bound once when made, and neither the store latch nor a second lease binds again', async () => {
  const { barrier, asks } = counted();
  const w = await witness({ managed: true, writeRootExtra: { barrier } });
  try {
    assert.equal(w.error, null);
    assert.deepEqual(asks, { pinScreen: 1, publishScreen: 2, pinCreate: 0 });
    assert.equal(w.built.latchBindingGroups({ store: Object.freeze({ snapshot: () => ({}) }) }), undefined, 'the latch is accepted');
    for (const kind of ['attempt', 'post']) await w.built.withAttempt(kind, async () => {});
    assert.equal(w.counts.writeRoots.length, 1, 'one write root for the build');
    assert.deepEqual(asks, { pinScreen: 1, publishScreen: 2, pinCreate: 0 }, 'nothing bound at the latch or at either lease');
  } finally {
    await w.built.settle({ r: { ok: true }, thrown: null });
    await w.server.close();
  }
});
test('the run binds the pins before it installs the publish screen: a barrier whose pins cannot be bound leaves no publish screen installed, and another barrier is bound after it', () => {
  const mode = G.explicitMode({ sdk: 'real' });
  const run = mode.runOf(mode.createClient('https://contoso.crm.dynamics.com', { getToken: () => G.TOKEN, request: async () => { throw new Error('nothing is sent'); }, sleep: async () => {}, random: () => 0, now: () => 0 }));
  const broken = counted();
  broken.barrier.pinScreen = () => { broken.asks.pinScreen += 1; return null; };
  assert.throws(() => run.bindPublicationBarrier(broken.barrier), /pinScreen\(\) answered no screen/);
  const good = counted();
  run.bindPublicationBarrier(good.barrier);
  assert.deepEqual(good.asks, { pinScreen: 1, publishScreen: 2, pinCreate: 0 }, 'the first barrier installed nothing, so this one is bound');
});

// The root's pin of its own view and chart creates (engine/build/dry-opener.js pinFor) over the write root's one bound barrier: the lease's
// dry opener with a counted capture, a create child's workspace answering the pending draft, and the readers part's own draft check.
const STORE = Object.freeze({ snapshot: () => ({}) });
const DRAFTS = Object.freeze({ view: Object.freeze({ id: VIEW, name: 'Declared' }), chart: Object.freeze({ id: CHART, name: 'Declared' }) });
const bodyOf = (kind, id) => (kind === 'view' ? { savedqueryid: id, name: 'Declared' } : { savedqueryvisualizationid: id, name: 'Declared' });
function pinning(root, origin, { store = STORE, closed = () => null, localDraft = engineBuildParts(origin).readers.localDraft } = {}) {
  const reads = [];
  const hooks = { made: 0 };
  const run = { materialisedHook: (deps) => { hooks.made += 1; return root.run.materialisedHook(deps); } };
  const opener = createDryOpener({
    env: origin, closed, store: () => store, task: (name, fn) => fn(),
    capture: async (predicted, kind, id) => { reads.push(`dry ${kind}`); return bodyOf(kind, id); },
  });
  const provisionOf = () => {
    reads.push('workspace');
    return {
      listArtifacts: async (kind) => { reads.push(`list ${kind}`); return [{ id: DRAFTS[kind].id }]; },
      diffArtifact: async (kind) => { reads.push(`diff ${kind}`); return { changes: [{ pointer: '', type: 'added', newValue: DRAFTS[kind] }] }; },
    };
  };
  const pin = opener.pinFor({ run, provisionOf, localDraft, sdk: { dataverse: { instanceUrl: origin } } });
  return { pin, reads, hooks };
}

test('the root pins a store-backed view or chart create to its pending local draft, read before its body is worked out: the declared body is sent, an altered one never reaches the socket', async () => {
  const server = await org();
  try {
    const { barrier, asks } = counted();
    const { root, workflow } = evidencedBuildRoot(server.origin, sources(), { extra: { barrier } }).make();
    workflow.mode('off');
    root.connect('dataverse');
    const { pin, reads, hooks } = pinning(root, server.origin);
    const top = root.views();
    const sent = await top.withScope(root.run.createRun(), async (c) => {
      await pin(c, { kind: 'view', id: VIEW, artifact: DRAFTS.view });
      await pin(c, { kind: 'chart', id: CHART, artifact: DRAFTS.chart });
      const altered = await c.dataverse.post(server.url('savedqueries'), { savedqueryid: VIEW, name: 'Altered' }).then((r) => r.status, (e) => e.code || e.message);
      const declared = await c.dataverse.post(server.url('savedqueryvisualizations'), bodyOf('chart', CHART));
      return { altered, declared };
    });
    assert.deepEqual(reads, ['workspace', 'list view', 'diff view', 'dry view', 'workspace', 'list chart', 'diff chart', 'dry chart'], 'each draft is read before its body is worked out');
    assert.equal(hooks.made, 1, 'one hook for the lease, over the latched store');
    assert.equal(asks.pinCreate, 2, 'one pin per draft, on the one bound barrier');
    assert.equal(sent.altered, 409, 'the altered body is answered by the pin, unsent');
    assert.ok(sent.declared && sent.declared.status < 300);
    assert.deepEqual(server.posts(), [`/api/data/v9.2/savedqueryvisualizations ${JSON.stringify(bodyOf('chart', CHART))}`], 'only the declared body reached the socket');
    await root.end(null);
  } finally {
    await server.close();
  }
});

test('the root refuses a create pin it cannot hold before its hook pins anything: no latched store before the hook is entered, a draft that is not the pending one before its body is worked out, a draft check reading another row, a kind or row it does not pin, and a closed lease', async () => {
  const server = await org();
  try {
    const { barrier, asks } = counted();
    const { root, workflow } = evidencedBuildRoot(server.origin, sources(), { extra: { barrier } }).make();
    workflow.mode('off');
    root.connect('dataverse');
    const top = root.views();
    const inCreate = (fn) => top.withScope(root.run.createRun(), fn);
    const gone = Object.assign(new Error('lease finished'), { code: 'lease-finished' });
    const cases = [
      ['no store', { store: null }, { kind: 'view', id: VIEW, artifact: DRAFTS.view }],
      ['another draft', {}, { kind: 'view', id: VIEW, artifact: { id: VIEW, name: 'Altered' } }],
      ['another row read', { localDraft: (local) => local.diffArtifact('view', CHART) }, { kind: 'view', id: VIEW, artifact: DRAFTS.view }],
      ['a dashboard', {}, { kind: 'dashboard', id: VIEW, artifact: DRAFTS.view }],
      ['no row', {}, { kind: 'view', id: 'not-a-row', artifact: DRAFTS.view }],
      ['closed', { closed: () => gone }, { kind: 'view', id: VIEW, artifact: DRAFTS.view }],
    ];
    const outcomes = [];
    for (const [name, options, draft] of cases) {
      const { pin, reads, hooks } = pinning(root, server.origin, options);
      const error = await inCreate((c) => failure(pin(c, draft)));
      outcomes.push([name, error && error.code, reads.includes('dry view'), hooks.made]);
    }
    assert.deepEqual(outcomes, [
      ['no store', TERMINAL_CODES.STORE_MISSING, false, 0],
      ['another draft', 'create-local-draft-changed', false, 1],
      ['another row read', 'dry-create-refused', false, 1],
      ['a dashboard', 'dry-create-refused', false, 0],
      ['no row', 'dry-create-refused', false, 0],
      ['closed', 'lease-finished', false, 0],
    ]);
    assert.equal(asks.pinCreate, 0, 'nothing was pinned');
    assert.deepEqual(server.seen, [], 'nothing was sent');
    await root.end(null);
  } finally {
    await server.close();
  }
});

// The lease's view and chart creation port (engine/build/create-port.js, the pin's one caller) at the assembled root: the real SDK makes
// each draft in the lease's provision workspace, the readers part's draft check and dry create work out its body, the write root's
// one barrier pins it, and the create child's own provision SDK pushes it, over a counted socket (helpers/secure-build-root.js).
const { secureBuildRoot, DEFS, ORG, control } = require('../helpers/secure-build-root.js');
const created = (r) => r.posts().filter((p) => /\/(savedqueries|savedqueryvisualizations)\b/.test(p.path)).map((p) => [/visualization/.test(p.path) ? 'chart' : 'view', JSON.parse(p.body).name, p.headers['mscrm.solutionuniquename']]);
const publishedTables = (r) => r.posts().filter((p) => /PublishXml/.test(p.path)).map((p) => /<entity>(\w+)</.exec(p.body)[1]);
const publish = (lease, table) => lease.task('publish', (task) => task.client.post(`${ORG}/api/data/v9.2/PublishXml`, { ParameterXml: `<importexportxml><entities><entity>${table}</entity></entities></importexportxml>` }));
const idField = (kind) => FAMILIES[kind].idField;

test('one barrier screens publication and creates across two real attempt leases: on each a withheld publication stays unsent while its control leaves, and an altered create body never arrives while the declared one is pushed', async () => {
  const { barrier, asks, real } = counted();
  const r = await secureBuildRoot({ barrier });
  try {
    r.built.latchBindingGroups({ store: STORE });
    real.block('contact', 'a change of contact is not proved');
    const outcomes = [];
    for (const kind of ['view', 'chart']) {
      await r.built.withAttempt('attempt', async (lease) => {
        await publish(lease, 'contact');
        await publish(lease, 'account');
        const artifact = await lease.provisionSdk.createArtifact(kind, DEFS[kind]);
        const port = r.inputs[r.inputs.length - 1].runCreate;
        outcomes.push(await port({ kind, key: kind, id: DEFS[kind].id }, async (face) => {
          await face.materialised({ kind, id: DEFS[kind].id, artifact });
          const altered = await control(lease, kind, { [idField(kind)]: DEFS[kind].id, name: 'Altered' });
          const pushed = await face.pushArtifact(kind, DEFS[kind].id);
          return [kind, altered, pushed.id];
        }));
      });
    }
    assert.deepEqual(outcomes, [['view', 409, VIEW], ['chart', 409, CHART]], 'on each lease the pin answers the altered body and the declared one is pushed');
    assert.equal(r.inputs.length, 2);
    assert.notEqual(r.inputs[0].runCreate, r.inputs[1].runCreate, 'each lease has its own port');
    assert.deepEqual(asks, { pinScreen: 1, publishScreen: 2, pinCreate: 2 }, 'the barrier bound when the write root was made, and only then, holds both leases\' pins');
    assert.deepEqual(publishedTables(r), ['account', 'account'], 'the withheld publication never left, on either lease');
    assert.deepEqual(created(r), [['view', 'Declared Items', undefined], ['chart', 'By Kind', undefined]], 'only the declared bodies reached the socket');
    assert.ok(real.withheld().some((x) => /contact/.test(JSON.stringify(x))), 'what it withheld is the one barrier\'s');
  } finally { await r.close(); }
});

test('stored view/chart pins and pushes with configuration managed=false: with no store nothing is read or sent; once one is latched each draft is checked before its body is worked out, and pinned and pushed through its child\'s provision workspace, with no solution header', async () => {
  const log = [];
  const base = engineBuildParts(ORG).readers;
  const readers = {
    ...base,
    localDraft: async (...args) => { log.push(`draft ${args[1]}`); return base.localDraft(...args); },
    dryCreate: (...made) => { const dry = base.dryCreate(...made); return async (...args) => { log.push(`dry ${args[1]}`); return dry(...args); }; },
  };
  const { barrier, asks } = counted();
  const r = await secureBuildRoot({ managed: false, readers, barrier });
  try {
    const outcomes = [];
    const createBoth = (lease, artifacts) => Promise.all(['view', 'chart'].map((kind) => r.inputs[r.inputs.length - 1].runCreate({ kind, key: kind, id: DEFS[kind].id }, async (face) => {
      await face.materialised({ kind, id: DEFS[kind].id, artifact: artifacts[kind] });
      return (await face.pushArtifact(kind, DEFS[kind].id)).id;
    }).then((id) => [kind, id], (e) => [kind, e.code])));
    await r.built.withAttempt('attempt', async (lease) => {
      const artifacts = {};
      for (const kind of ['view', 'chart']) artifacts[kind] = await lease.provisionSdk.createArtifact(kind, DEFS[kind]);
      outcomes.push(await createBoth(lease, artifacts));
      r.built.latchBindingGroups({ store: STORE });
      outcomes.push(await createBoth(lease, artifacts));
    });
    assert.deepEqual(outcomes, [
      [['view', TERMINAL_CODES.STORE_MISSING], ['chart', TERMINAL_CODES.STORE_MISSING]],
      [['view', VIEW], ['chart', CHART]],
    ]);
    assert.deepEqual(log.filter((x) => x.endsWith('view')), ['draft view', 'dry view'], 'the view\'s draft is read before its body is worked out');
    assert.deepEqual(log.filter((x) => x.endsWith('chart')), ['draft chart', 'dry chart'], 'and the chart\'s');
    assert.equal(asks.pinCreate, 2, 'one pin each, none before the store');
    assert.deepEqual(created(r).sort(), [['chart', 'By Kind', undefined], ['view', 'Declared Items', undefined]], 'each pushed once, as the provision SDK sends: no solution header');
    const bodies = r.posts().map((p) => JSON.parse(p.body));
    assert.deepEqual(bodies.map((b) => b.savedqueryid || b.savedqueryvisualizationid).sort(), [VIEW, CHART].sort(), 'at their reserved rows');
  } finally { await r.close(); }
});
