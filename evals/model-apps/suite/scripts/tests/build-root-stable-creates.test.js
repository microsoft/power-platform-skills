'use strict'; // @test area=build layer=root kind=behaviour
// A declared view's and chart's stable create (createIdentity: "stable-v1") built through the engine entry on the assembled root:
// the build body (host/sdk-build.js) is sealed by the root's own sealer, so what it is handed beside the operations is what the
// root carries for that lease. Its creation port is the lease's (the managed port's `creates`, engine/build/create-port.js), so each
// create is made once through that lease's `runCreate`, pinned on the write root's barrier and pushed through the create's own
// child, never through the build's own SDK; a build the root hands no creation port is refused at plan (creation-port-incomplete).
require('./helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEngineEntry, openBuildBindingGroups } = require('../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { runManagedFeature } = require('../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
const { secureBuildRoot, ORG, countingSeal } = require('./helpers/secure-build-root.js');
const { TERMINAL } = require('./helpers/build-root-witness.js');
const { D_KIT } = require('./helpers/gate-pairs-dispatch.js');
const { MC_KIT } = require('./helpers/gate-pairs.js');
const { engineBuildParts } = require('../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
const { TERMINAL_CODES } = require('../../../../../plugins/model-apps/engine/gates/build-ports.js');
const { makeTempDir } = require('./helpers/temp-dirs.js');
const { DECLARED_FEATURES } = require('../../../../../plugins/model-apps/engine/contract/declared-features.js');
const { savedQueryLayerSha256 } = require('../../../../../plugins/model-apps/engine/managed/savedquery-published.js');

const SPEC = Object.freeze({
  solution: { uniqueName: 'ContosoStable', displayName: 'Contoso Stable', publisherPrefix: 'contoso' },
  app: { name: 'Stable Ids', uniqueName: 'contoso_stableids' },
  createIdentity: 'stable-v1',
  entities: [{
    schemaName: 'contoso_item', displayName: 'Item', existing: true, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
    columns: [{ schemaName: 'contoso_code', displayName: 'Code', type: 'Text' }],
  }],
  views: [{ entity: 'contoso_item', name: 'Declared Items', reconcile: 'declared', columns: ['contoso_name', 'contoso_code'] }],
  charts: [{ entity: 'contoso_item', name: 'By Kind', chartType: 'Pie', groupBy: 'contoso_kind', reconcile: 'declared' }],
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_item', title: 'Items' }] }] }] },
});
const NO_PAGES = Object.freeze({ dispose: async () => ({}) });
// A managed build's lease selects its protected configuration port before the body's first write, so the root is given what that
// needs: an empty protected configuration (nothing approved, retired or bound), the write root's managed create kit and the real hookup.
const CONFIGURATION = Object.freeze({ approvals: Object.freeze([]), retirements: Object.freeze([]), bindings: null });
const VIEW = 'a1a1a1a1-a1a1-4a1a-8a1a-a1a1a1a1a1a1';
const CREATES = /^\/api\/data\/v9\.\d\/(savedqueries|savedqueryvisualizations)\b/;
// Dataverse for the build: a system table's set name (the SDK reads it before it reads that table), and a view or chart read by its
// id, answered with what its create sent once it is made, else as Dataverse answers a row that does not exist (404, its OData error).
const SETS = Object.freeze({ savedquery: 'savedqueries', savedqueryvisualization: 'savedqueryvisualizations', solution: 'solutions', solutioncomponent: 'solutioncomponents' });
const ROW = /\/(savedqueries|savedqueryvisualizations)\(([0-9a-f-]{36})\)/i;
// A view and a chart each have two layers, as in Dataverse: the saved one (read through RetrieveUnpublished) is what the create sent,
// and the published one (a plain read) changes only when a PublishXml naming the row's table puts the saved one live. Until then a
// view's shows an earlier layout, and a chart's is not there at all (404, as for a row that was never published). This fake also
// answers a chart read that selects only its id with whether the row exists, whatever its layers: that is modelled, not measured.
// Each PublishXml's ParameterXml is kept in `published`, in order.
const PUBLISH = /^\/api\/data\/v9\.\d\/PublishXml$/;
const MISSING = Object.freeze({ status: 404, body: { error: { code: '0x80040217', message: 'Does Not Exist' } } });
function org(state = { made: new Map(), live: new Map(), published: [] }) {
  const { made, live, published } = state;
  const answer = (request) => {
    const table = /EntityDefinitions\(LogicalName='([a-z]+)'\)\?\$select=EntitySetName$/.exec(request.path);
    if (table && SETS[table[1]]) return { status: 200, body: { EntitySetName: SETS[table[1]], LogicalName: table[1] } };
    const created = request.method === 'POST' && CREATES.exec(request.path);
    if (created) { const body = JSON.parse(request.body); made.set(body.savedqueryid || body.savedqueryvisualizationid, body); return null; }
    if (request.method === 'POST' && PUBLISH.test(request.path)) {
      const xml = JSON.parse(request.body).ParameterXml;
      published.push(xml);
      const tables = [...xml.matchAll(/<entity>([^<]+)<\/entity>/g)].map((m) => m[1]);
      for (const [id, body] of made) if (tables.includes(body.savedqueryid ? body.returnedtypecode : body.primaryentitytypecode)) live.set(id, body);
      return { status: 204 };
    }
    const row = request.method === 'GET' && ROW.exec(request.path);
    if (!row) return null;
    if (!made.has(row[2])) return MISSING;
    const saved = made.get(row[2]);
    if (/RetrieveUnpublished/.test(request.path) || /\?\$select=savedqueryvisualizationid$/.test(request.path)) return { status: 200, body: saved };
    if (row[1] === 'savedqueryvisualizations') return live.has(row[2]) ? { status: 200, body: live.get(row[2]) } : MISSING;
    return { status: 200, body: live.get(row[2]) || { ...saved, layoutxml: '<grid name="resultset" select="1"><row name="result" id="contoso_itemid" /></grid>' } };
  };
  return Object.assign(answer, { state });
}

// The assembled root whose sealer is an engine entry pair's (each seal's operations and lease record kept in `sealed`), its managed
// maker the production one, each create the body runs on a lease's creation port counted per lease (each call's kind and key, in
// `calls`: countingSeal), and its terminal part running the real managed feature contract. Each of `attempts` is run in one attempt as `(build, sealed)`, where
// `build(spec)` runs the views and charts phases of the build body over the lease's sealed operations, with the store the root latched.
// `answer(request, barrier)` may answer a request before that Dataverse does (secureBuildRoot's `answer`); `before(barrier)` runs
// once the root is built, before the first attempt; `spec` is the App Spec the binding groups are opened over; `concurrency` the body's.
// `dir` (the workspace store) and `dataverse` (the fake org) are fresh by default; a later invocation's fresh root is given an earlier one's.
// `phases` are the body's (the views and charts phases by default); `run` adds to the body's options (an adoption approval, say).
async function engineRoot(attempts, { answer = () => null, before = () => {}, spec = SPEC, concurrency, dir = makeTempDir('root-stable-creates-'), dataverse = org(), phases = ['views', 'charts'], run = {} } = {}) {
  const pair = createEngineEntry();
  const sealed = [];
  // `ref` is what the root seals; `carried` is the counting ref the pair's seal, and so the body, is handed.
  const counting = countingSeal((ops, ref) => { sealed.at(-1).carried = ref; return pair.seal(ops, ref); });
  const seal = (ops, ref) => { sealed.push({ ops, ref }); return counting.seal(ops, ref); };
  let barrier = null;
  const r = await secureBuildRoot({ answer: async (request) => (await answer(request, barrier)) || dataverse(request), extra: { dispatch: D_KIT, managedCreate: MC_KIT }, configuration: CONFIGURATION, seal, terminal: Object.freeze({ ...TERMINAL, runManagedFeature, protectedConfigurationFor: engineBuildParts(ORG).terminal.protectedConfigurationFor }) });
  barrier = r.built.publicationBarrier;
  const errors = [];
  let groups = null;
  try {
    groups = openBuildBindingGroups(spec, { apply: true, env: ORG, workspaceDir: dir, appDir: dir, barrier });
    r.built.latchBindingGroups(groups);
    await before(barrier);
    for (const work of attempts) {
      await r.built.withAttempt('attempt', (lease) => work((s) => pair.run(s, {
        apply: true, publish: false, workspaceDir: dir, appDir: dir, env: ORG, bindingGroups: groups, phases, genpage: NO_PAGES, warn: () => {},
        publicationSettle: Object.freeze({ delaysMs: [] }), ...(concurrency ? { concurrency } : {}), ...run,
      }, lease.ops), sealed)).catch((e) => { errors.push(e); });
    }
  } finally { await r.close(); }
  return {
    errors, groups, published: dataverse.state.published, seen: r.seen,
    calls: counting.creates.map((lease) => lease.map((t) => `${t.kind} ${t.key}`)),
    posts: r.posts().filter((p) => CREATES.test(p.path)).map((p) => p.path.match(CREATES)[1]),
    created: r.posts().filter((p) => CREATES.test(p.path)).map((p) => JSON.parse(p.body).savedqueryid || JSON.parse(p.body).savedqueryvisualizationid),
  };
}
const only = (kind) => ({ ...SPEC, ...(kind === 'view' ? { charts: [] } : { views: [] }) });
const SINGLETON = '<importexportxml><entities><entity>contoso_item</entity></entities></importexportxml>';
const VIEW_KEY = 'contoso_item/Declared Items';
const dropOn = (test) => (request) => (test(request) ? { drop: true } : null);
const isPublish = (request) => request.method === 'POST' && PUBLISH.test(request.path);
const isViewCreate = (request) => request.method === 'POST' && /\/savedqueries\b/.test(request.path);
// The table scope a sibling attempt holds: the view's table, under a token that is not the publisher's.
const SIBLING = [{ type: 'table', table: 'contoso_item' }];

// Each create is made on the lease's port and its push leaves through it, at its reserved row. A view's create is then published:
// the build body hands its managed table publisher the lease's publication producer, so the table's publish takes the lease's
// selected provision permit and is sent through that permit's child (the root's dispatch withholds a publish sent any other way,
// which ended this build managed-publication-unconfirmed before). One PublishXml names that one table, and the build ends only
// once the published layer reads back as the saved one: a 204 alone is not proof. A chart is the control: it has no table publish.
const KINDS = [['view', VIEW_KEY, 'savedqueries', [SINGLETON]], ['chart', 'contoso_item/By Kind', 'savedqueryvisualizations', []]];
for (const [kind, key, set, publishes] of KINDS) {
  test(`a stable ${kind} built through the engine entry is created once, through the lease's own creation port, and pushed once`, async () => {
    const { errors, calls, posts, published, groups } = await engineRoot([(build) => build(only(kind))]);
    assert.deepEqual(errors.map((e) => e.code), [], errors.map((e) => e.stack).join('\n'));
    assert.deepEqual(calls, [[`${kind} ${key}`]], 'one create, on the lease\'s runCreate: never refused at plan for want of a port');
    assert.deepEqual(posts, [set], 'one push');
    assert.deepEqual(published, publishes, 'one singleton PublishXml of the view\'s table, none for a chart');
    const group = groups.store.readGroup(kind, key);
    assert.ok(group.committed && !group.pending, 'committed, nothing pending');
  });
}

// The layer proof: a PublishXml the service answers 204 without putting the saved layer live is not confirmed. The published read
// still differs, so the build stops unconfirmed and the table is blocked, and nothing is sent again.
test('a view whose publish is answered 204 but whose published layer never changes stays unconfirmed, sent once', async () => {
  const { errors, published } = await engineRoot([(build) => build(only('view'))], { answer: (request) => (isPublish(request) ? { status: 204 } : null) });
  assert.deepEqual(errors.map((e) => e.code), ['managed-publication-unconfirmed']);
  assert.match(errors[0].message, /^views failed: the publish of table contoso_item/);
  assert.equal(published.length, 0, 'the fake never saw a publish it applied');
});

// Two tables, each with a declared view: each table is published by its own singleton PublishXml, never batched. Built one view at a
// time (concurrency 1); the default concurrency, the same table included, is the test below.
test('two tables\' views are each published by a singleton PublishXml of their own table', async () => {
  const other = { schemaName: 'contoso_part', displayName: 'Part', existing: true, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] };
  const spec = { ...only('view'), entities: [...SPEC.entities, other], views: [...SPEC.views, { entity: 'contoso_part', name: 'Declared Parts', reconcile: 'declared', columns: ['contoso_name'] }] };
  const { errors, calls, published } = await engineRoot([(build) => build(spec)], { spec, concurrency: 1 });
  assert.deepEqual(errors.map((e) => e.code), [], errors.map((e) => e.stack).join('\n'));
  assert.deepEqual(calls, [[`view ${VIEW_KEY}`, 'view contoso_part/Declared Parts']]);
  assert.deepEqual([...published].sort(), [SINGLETON, SINGLETON.replace('contoso_item', 'contoso_part')].sort());
});
// Two stable creates in flight at once, the same table included, at the body's default concurrency: the coordinator's lane
// (engine/managed/stable-create-lane.js) runs each create's worker whole, from its claim through its membership, commit and immediate
// publication, so each is created, joined and committed once. Each view's table is published by a singleton PublishXml after that
// view's own save, so the second view on a table gets a publish of its own (the first's never covers a later save), and its
// published layer reads back as saved. A chart adds no publish: its table's publication stays owed, not confirmed, with no publish phase.
const PART = { schemaName: 'contoso_part', displayName: 'Part', existing: true, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [] };
const SIBLINGS = Object.freeze({ ...SPEC, entities: [...SPEC.entities, PART], views: [...SPEC.views, { entity: 'contoso_item', name: 'Second Items', reconcile: 'declared', columns: ['contoso_name'] }, { entity: 'contoso_part', name: 'Declared Parts', reconcile: 'declared', columns: ['contoso_name'] }] });
const SIBLING_KEYS = [['view', VIEW_KEY], ['view', 'contoso_item/Second Items'], ['view', 'contoso_part/Declared Parts'], ['chart', 'contoso_item/By Kind']];
const PART_SINGLETON = SINGLETON.replace('contoso_item', 'contoso_part');
// Each create (by name), membership add (by component type) and PublishXml (by the tables it names) at the socket, in order.
const stepOf = (s) => {
  const p = s.path.replace(/\?.*$/, '');
  if (CREATES.test(p)) return `create ${JSON.parse(s.body).name}`;
  if (/\/AddSolutionComponent$/.test(p)) return `add ${JSON.parse(s.body).ComponentType}`;
  if (PUBLISH.test(p)) return `publish ${[...JSON.parse(s.body).ParameterXml.matchAll(/<entity>([^<]+)<\/entity>/g)].map((m) => m[1]).join(',')}`;
  return null;
};
const stepsOf = (seen) => seen.filter((s) => s.method === 'POST').map(stepOf).filter(Boolean);
const ONE_AT_A_TIME = ['create Declared Items', 'add 26', 'publish contoso_item', 'create Second Items', 'add 26', 'publish contoso_item', 'create Declared Parts', 'add 26', 'publish contoso_part', 'create By Kind', 'add 59'];
test('two stable creates in flight at once, the same table included, on the engine route: each is created, joined and committed once, and each view\'s table is published by a singleton PublishXml after its own save', async () => {
  const dataverse = org();
  const { errors, calls, created, published, seen, groups } = await engineRoot([(build) => build(SIBLINGS)], { spec: SIBLINGS, dataverse });
  assert.deepEqual(errors.map((e) => e.code), [], errors.map((e) => e.stack).join('\n'));
  assert.deepEqual(calls, [SIBLING_KEYS.map(([kind, key]) => `${kind} ${key}`)], 'each create once, on the lease\'s port, in the spec\'s order');
  assert.equal(new Set(created).size, 4, 'at ids of their own');
  assert.deepEqual(stepsOf(seen), ONE_AT_A_TIME, 'one whole create at a time: its add and its table\'s publish before the next create');
  assert.deepEqual(published, [SINGLETON, SINGLETON, PART_SINGLETON], 'one singleton per view, never batched; none for the chart');
  for (const id of created.slice(0, 3)) assert.equal(dataverse.state.live.get(id).layoutxml, dataverse.state.made.get(id).layoutxml, 'each view\'s published layer is its saved one');
  const states = SIBLING_KEYS.map(([kind, key]) => { const g = groups.store.readGroup(kind, key); return [!!g.committed, !!g.pending, g.committed.publication.state]; });
  assert.deepEqual(states.slice(0, 3), [[true, false, 'confirmed'], [true, false, 'confirmed'], [true, false, 'confirmed']], 'each view committed, its publication confirmed');
  // Saved after every view's table publish, the chart was never live, so it stays owed (its saved hash, no dispatch) though each
  // view beside it is confirmed and the build succeeded: a confirmed view never pays a chart.
  const chart = groups.store.readGroup('chart', 'contoso_item/By Kind').committed;
  assert.deepEqual([states[3].slice(0, 2), dataverse.state.live.has(chart.root.id)], [[true, false], false], 'the chart committed, not live');
  assert.deepEqual(chart.publication, { scope: SIBLING[0], state: 'owed', desiredSha256: savedQueryLayerSha256('chart', dataverse.state.made.get(chart.root.id)), dispatchToken: null });
});

// A chart is published only by a publish of its table (a build queues it for its table's publish; there is no chart publish of its
// own), so the obligation a stable chart commits is read from its own two layers, which its proof has just read by the bound id:
// equal saved and published layers owe nothing (`not-needed`, with the saved hash it proved and no dispatch), and anything else owes
// its table's publish of that saved hash (`owed`). Never `confirmed`: that is only for a publish this build dispatched and read back.
// The wire is the same either way: the proof's two layer reads, once each, and nothing more.
const CHART_KEY = 'contoso_item/By Kind';
const ADOPT_CHART = Object.freeze({ authorizedAdoption: new Set([`chart:${CHART_KEY}`]) });
const makerPublishes = (dataverse) => dataverse({ method: 'POST', path: '/api/data/v9.2/PublishXml', body: JSON.stringify({ ParameterXml: SINGLETON }) });
// Each request at the socket as `<method> <path>`, below the API root, with a row id as <id>.
const wireOf = (seen) => seen.map((s) => `${s.method} ${s.path.replace(/^\/api\/data\/v9\.\d/, '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<id>')}`);
const CHART_ROW = 'GET /savedqueryvisualizations(<id>)';
const CHART_FIELDS = '$select=savedqueryvisualizationid,name,description,datadescription,presentationdescription';
// A fresh workspace adopting the chart at its derived id: three exact-row reads, the proof's saved and published layer reads, and
// the chart's solution membership.
const ADOPTED_WIRE = [
  ...Array(3).fill([`${CHART_ROW}?$select=savedqueryvisualizationid`, `${CHART_ROW}/Microsoft.Dynamics.CRM.RetrieveUnpublished()?$select=savedqueryvisualizationid,name,description,primaryentitytypecode,datadescription,presentationdescription,charttype,type,isdefault`]).flat(),
  `${CHART_ROW}/Microsoft.Dynamics.CRM.RetrieveUnpublished()?${CHART_FIELDS}`, `${CHART_ROW}?${CHART_FIELDS}`,
  'GET /EntityDefinitions(LogicalName=\'solution\')?$select=EntitySetName', 'GET /solutions?$select=solutionid&$filter=uniquename eq \'ContosoStable\'&$top=1', 'POST /AddSolutionComponent',
];
const savedChartSha = (dataverse, id) => savedQueryLayerSha256('chart', dataverse.state.made.get(id));
for (const [what, live] of [['after its table was published, its layers equal, commits not-needed and never confirmed', true], ['that was never published stays owed', false]]) {
  test(`a stable chart adopted by a fresh workspace ${what}, from the same two layer reads`, async () => {
    const dataverse = org();
    const first = await engineRoot([(build) => build(only('chart'))], { dataverse });
    assert.deepEqual(first.errors.map((e) => e.code), [], first.errors.map((e) => e.stack).join('\n'));
    if (live) makerPublishes(dataverse);
    const { errors, groups, seen, created } = await engineRoot([(build) => build(only('chart'))], { dataverse, run: ADOPT_CHART });
    assert.deepEqual(errors.map((e) => e.code), [], errors.map((e) => e.stack).join('\n'));
    assert.deepEqual(created, [], 'adopted, not created again');
    assert.deepEqual(wireOf(seen), ADOPTED_WIRE, 'the same requests, filters and order whatever the layers show: no read or write added for the obligation');
    const { committed, pending } = groups.store.readGroup('chart', CHART_KEY);
    assert.equal(pending, null);
    assert.equal(committed.records[0].origin, 'adopted');
    const id = committed.root.id;
    assert.deepEqual(committed.publication, { scope: SIBLING[0], state: live ? 'not-needed' : 'owed', desiredSha256: savedChartSha(dataverse, id), dispatchToken: null });
  });
}

// Only a chart's obligation is read from its own layers: a stable view adopted while live as saved still commits owed, its saved
// hash with no dispatch.
test('a stable view adopted by a fresh workspace while live as saved still commits owed', async () => {
  const dataverse = org();
  const first = await engineRoot([(build) => build(only('view'))], { dataverse });
  assert.deepEqual(first.errors.map((e) => e.code), [], first.errors.map((e) => e.stack).join('\n'));
  const id = first.created[0];
  assert.equal(dataverse.state.live.get(id), dataverse.state.made.get(id), 'live as saved before the adopting build');
  const { errors, groups, created, published } = await engineRoot([(build) => build(only('view'))], { dataverse, run: { authorizedAdoption: new Set([`view:${VIEW_KEY}`]) } });
  assert.deepEqual(errors.map((e) => e.code), [], errors.map((e) => e.stack).join('\n'));
  assert.deepEqual(created, [], 'adopted, not created again');
  assert.deepEqual(published, [SINGLETON], 'only the first build\'s publish');
  const { committed } = groups.store.readGroup('view', VIEW_KEY);
  assert.equal(committed.records[0].origin, 'adopted');
  assert.deepEqual(committed.publication, { scope: SIBLING[0], state: 'owed', desiredSha256: savedQueryLayerSha256('view', dataverse.state.made.get(id)), dispatchToken: null });
});

// What the proof cannot read is no evidence either way: a published layer read refused (a 404 that is not the never-published
// answer), a published read that answers another row, or a proof read that no longer holds the adopted projection fails the proof as
// before; the chart stays pending, never committed, so neither `not-needed` nor `owed` is recorded for it.
const CHART_LAYER = /^\/api\/data\/v9\.\d\/savedqueryvisualizations\([0-9a-f-]{36}\)\?\$select=savedqueryvisualizationid,name,description,datadescription,presentationdescription$/;
const CHART_PROOF = /\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\)\?\$select=savedqueryvisualizationid,name,description,primaryentitytypecode,datadescription,/;
const UNPROVED = {
  'a published layer read refused': ['managed-publication-unverified', /the published chart [0-9a-f-]{36} could not be read \(status 404\)/, () => (request) => (request.method === 'GET' && CHART_LAYER.test(request.path) ? { status: 404, body: { error: { code: '0x80040216', message: 'Refused' } } } : null)],
  'a published layer read that answers another row': ['managed-publication-unverified', /the published chart read answered another row/, (dataverse) => (request) => (request.method === 'GET' && CHART_LAYER.test(request.path)
    ? { status: 200, body: { ...dataverse.state.live.get(ROW.exec(request.path)[2]), savedqueryvisualizationid: '00000000-0000-4000-8000-000000000001' } } : null)],
  'a proof read that no longer holds the projection': ['create-completion-required', /does not hold what its recorded change expected/, (dataverse) => {
    // The proof's own read (the third of the chart by id) answers the chart drawn as a bar, not the pie it was adopted as.
    const bar = (row) => ({ ...row, presentationdescription: row.presentationdescription.replace(/ChartType="[^"]*"/g, 'ChartType="Bar"') });
    let reads = 0;
    return (request) => (request.method === 'GET' && CHART_PROOF.test(request.path) && ++reads === 3
      ? { status: 200, body: bar(dataverse.state.made.get(ROW.exec(request.path)[2])) } : null);
  }],
};
for (const [what, [code, says, answerOf]] of Object.entries(UNPROVED)) {
  test(`a live stable chart whose proof meets ${what} is not proved: pending, never not-needed`, async () => {
    const dataverse = org();
    const first = await engineRoot([(build) => build(only('chart'))], { dataverse });
    assert.deepEqual(first.errors.map((e) => e.code), [], first.errors.map((e) => e.stack).join('\n'));
    makerPublishes(dataverse);
    const { errors, groups, created } = await engineRoot([(build) => build(only('chart'))], { dataverse, run: ADOPT_CHART, answer: answerOf(dataverse) });
    assert.deepEqual(errors.map((e) => e.code), [code], 'the build stops');
    assert.match(errors[0].message, says);
    assert.deepEqual(created, [], 'nothing created');
    const { committed, pending } = groups.store.readGroup('chart', CHART_KEY);
    assert.equal(committed, null, 'nothing committed');
    assert.ok(pending, 'the attempt stays pending');
  });
}

// A pause inside the first view's immediate publication: the second view stays queued, neither created nor claimed, until it ends.
test('while the first view\'s table publish waits for its answer, the second view stays queued: nothing else is sent', async () => {
  let during = null;
  const seenSoFar = [];
  const answer = async (request) => {
    seenSoFar.push(request);
    if (isPublish(request) && during === null) {
      const at = seenSoFar.length;
      await new Promise((resolve) => { setTimeout(resolve, 300); });
      during = stepsOf(seenSoFar.slice(at));
    }
    return null;
  };
  const { errors, seen } = await engineRoot([(build) => build(SIBLINGS)], { spec: SIBLINGS, answer });
  assert.deepEqual(errors.map((e) => e.code), [], errors.map((e) => e.stack).join('\n'));
  assert.deepEqual(during, [], 'nothing sent while the publish was out');
  assert.deepEqual(stepsOf(seen), ONE_AT_A_TIME);
});

// A sibling attempt's hold on one table withholds that table's publish only: the views of the other table publish as before, the
// held table's view is created, joined and left saved but unpublished, and the build reports the withheld table by name.
test('a sibling\'s hold on one table withholds only its publish: the other table\'s views publish, and the held one is reported by name', async () => {
  const hold = (barrier) => barrier.hold(Symbol('sibling'), [{ type: 'table', table: 'contoso_part' }], [], 'a sibling attempt that is not yet proved');
  const { errors, calls, published, seen } = await engineRoot([(build) => build(SIBLINGS)], { spec: SIBLINGS, before: hold });
  assert.deepEqual(errors.map((e) => e.code), ['publication-withheld']);
  assert.match(errors[0].message, /table contoso_part was not published/);
  assert.deepEqual(published, [SINGLETON, SINGLETON], 'no publish of the held table');
  assert.deepEqual(calls, [SIBLING_KEYS.map(([kind, key]) => `${kind} ${key}`)]);
  assert.deepEqual(stepsOf(seen), ONE_AT_A_TIME.filter((s) => s !== 'publish contoso_part'));
});
// The view's lost create (the draft retry): the first lease's create is sent and its answer lost, so the create stays pending at its
// reserved id and nothing is published; the next lease keeps that same draft and id and sends no second create and no publish.
test('a view\'s lost create keeps its draft and reserved id into the next lease: one create ever, and no publish', async () => {
  const { errors, created, published, groups } = await engineRoot([(build) => build(only('view')), (build) => build(only('view'))], { answer: dropOn(isViewCreate) });
  assert.equal(errors.length, 2, 'both leases stop');
  assert.equal(created.length, 1, 'one create at the socket, in the first lease');
  assert.deepEqual(published, [], 'no publish in either lease');
  const { pending } = groups.store.readGroup('view', VIEW_KEY);
  assert.ok(pending, 'the draft is kept');
  assert.equal(pending.root.id, created[0], 'at the reserved id its create sent');
});

// A lost publication after an acknowledged create: the PublishXml is sent and its answer lost. That obligation is uncertain, so the
// build stops unconfirmed and the next lease never sends it again: one publication ever, across leases.
test('a view\'s lost publication after its acknowledged create is sent once ever: the next lease never publishes it again', async () => {
  let sent = 0;
  const lost = (request) => (isPublish(request) ? (sent += 1, { drop: true }) : null);
  const { errors, created } = await engineRoot([(build) => build(only('view')), (build) => build(only('view'))], { answer: lost });
  assert.equal(errors[0] && errors[0].code, 'managed-publication-unconfirmed');
  assert.equal(errors.length, 2, 'both leases stop');
  assert.equal(errors[1].code, 'managed-publication-unconfirmed', 'the next lease refuses to send over the uncertain publication');
  assert.match(errors[1].message, /an earlier publish of table contoso_item may still complete; no publish was sent by this attempt; .*publication-risk:table:contoso_item\//);
  assert.equal(created.length, 1, 'one create, acknowledged');
  assert.equal(sent, 1, 'one PublishXml at the socket, in all');
});

// The next invocation after a lost publication: a fresh root and barrier over the same workspace store and the same org. The fresh
// root reads the view's two layers once at its bound id (the confirmation's own reader) and sends nothing: one PublishXml at the
// socket, ever. Applied, the read proves the publish and the dispatch is confirmed under its own token, though the table stays
// withheld for the rest of that run and no approval is offered; not applied, the dispatch stays unconfirmed and the stop names its
// exact approval, saying that this run sent no publish.
const LAYER_READ = /\/savedqueries\([0-9a-f-]{36}\)(\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\))?\?\$select=savedqueryid,name,description,fetchxml,layoutxml$/;
for (const [what, applied] of [['before the service applied it', false], ['after the service applied it', true]]) {
  test(`a view's publication whose answer was lost ${what} is never sent again by a fresh root: one read-only pass, and the stop says what was sent`, async () => {
    const dir = makeTempDir('root-stable-creates-');
    const dataverse = org();
    const lost = (request) => (isPublish(request) ? (applied && dataverse(request), { drop: true }) : null);
    const first = await engineRoot([(build) => build(only('view'))], { answer: lost, dir, dataverse });
    assert.deepEqual(first.errors.map((e) => e.code), ['managed-publication-unconfirmed']);
    assert.equal(dataverse.state.published.length, applied ? 1 : 0, 'the service applied it, or not');
    const token = first.groups.store.readGroup('view', VIEW_KEY).committed.publication.dispatchToken;
    const next = await engineRoot([(build) => build(only('view'))], { dir, dataverse });
    assert.deepEqual(next.errors.map((e) => e.code), ['publication-withheld'], next.errors.map((e) => e.stack).join('\n'));
    if (applied) {
      assert.match(next.errors[0].message, /table contoso_item was not published: previous publish verified \(dispatch [0-9a-f-]{36}\); no publish sent here; rerun for withheld work/);
      assert.doesNotMatch(next.errors[0].message, /publication-risk:|may still complete/);
    } else {
      assert.match(next.errors[0].message, /table contoso_item was not published: an earlier publish may still complete \(dispatch [0-9a-f-]{36}\); no publish was sent by this attempt; /);
      assert.ok(next.errors[0].message.includes(`"publication-risk:table:contoso_item/${token}"`), 'its own approval');
    }
    assert.equal(next.seen.filter((s) => s.method === 'GET' && LAYER_READ.test(s.path)).length, 2, 'one read of each layer at the bound id');
    assert.deepEqual(next.seen.filter((s) => s.method === 'POST').map((s) => s.path), [], 'no POST in the fresh root');
    assert.equal([...first.seen, ...next.seen].filter(isPublish).length, 1, 'one PublishXml at the socket, in all');
    const pub = next.groups.store.readGroup('view', VIEW_KEY).committed.publication;
    assert.deepEqual([pub.state, pub.dispatchToken], [applied ? 'confirmed' : 'unconfirmed', token]);
  });
}
test('a fresh root that proved a view\'s lost publication leaves nothing for the next one: it reads nothing more, sends nothing and stops nowhere', async () => {
  const dir = makeTempDir('root-stable-creates-');
  const dataverse = org();
  await engineRoot([(build) => build(only('view'))], { answer: (request) => (isPublish(request) ? (dataverse(request), { drop: true }) : null), dir, dataverse });
  await engineRoot([(build) => build(only('view'))], { dir, dataverse });
  const third = await engineRoot([(build) => build(only('view'))], { dir, dataverse });
  assert.deepEqual(third.errors.map((e) => e.code), [], third.errors.map((e) => e.stack).join('\n'));
  assert.equal(third.seen.filter((s) => s.method === 'GET' && LAYER_READ.test(s.path)).length, 0, 'no confirmation pass');
  assert.equal(third.seen.filter(isPublish).length, 0, 'the verified publish is not replayed');
  assert.equal(third.groups.store.readGroup('view', VIEW_KEY).committed.publication.state, 'confirmed');
});

// A sibling's hold on the view's table — placed before the build's coverage reads, or at the handoff (on the published read that
// is the last request before the publish) — withholds the publish: nothing is sent, the build stops and says so.
for (const [when, at] of [['before coverage', null], ['at handoff', /\?\$select=savedqueryid,name,description,fetchxml,layoutxml$/]]) {
  test(`a sibling's hold on the view's table ${when} withholds its publish: no PublishXml at the socket, the debt unpaid`, async () => {
    let reads = 0;
    const hold = (barrier) => barrier.hold(Symbol('sibling'), SIBLING, [], 'a sibling attempt that is not yet proved');
    const answer = (request, barrier) => { if (at && at.test(request.path) && (reads += 1) === 2) hold(barrier); return isPublish(request) ? { status: 500 } : null; };
    const { errors, published, groups } = await engineRoot([(build) => build(only('view'))], { answer, before: (barrier) => (at ? undefined : hold(barrier)) });
    assert.equal(errors.length, 1, 'the build stops');
    assert.match(errors[0].message, /contoso_item/);
    assert.deepEqual(published, [], 'nothing published');
    assert.ok(!(groups.store.readGroup('view', VIEW_KEY).committed || {}).published, 'not recorded as published');
  });
}
// What the root carries for a lease is that lease's own managed port's `creates`, the same each time it is asked, never an earlier
// lease's: one kept past its lease refuses before its work is called. The port kept is the counted one the body is carried, so the
// create asked on it past its lease is counted on the first lease, and forwarded to that lease's own port, which refuses it.
test('the creation port the root carries to the build body is its own lease\'s managed port\'s, and one kept past its lease refuses unrun', async () => {
  const checks = [];
  let kept = null;
  let ran = false;
  const ask = async (_build, sealed) => {
    const { ops, ref, carried } = sealed.at(-1);
    const port = ref.bound.creationPort();
    const counted = carried.bound.creationPort();
    checks.push([port === ops.managed.creates, port === ref.bound.creationPort(), counted === carried.bound.creationPort(), counted !== kept]);
    if (kept) checks.push((await kept.run({ kind: 'view', key: 'items', id: VIEW }, async () => { ran = true; }).then(() => null, (e) => e)).code);
    kept = counted;
  };
  const { errors, calls, posts } = await engineRoot([ask, ask]);
  assert.deepEqual(errors, []);
  assert.deepEqual(checks, [[true, true, true, true], [true, true, true, true], TERMINAL_CODES.LEASE]);
  assert.equal(ran, false);
  assert.deepEqual([calls, posts], [[['view items'], []], []], 'the kept port is the first lease\'s: asked once, there, and refused as that lease\'s; nothing on the second lease\'s, nothing pushed');
});
// A declared form's Dataverse: the form's set name, and its row once a create made it: the saved layer (RetrieveUnpublished) is what
// the create sent, the published one a plain read answers once a PublishXml named its table.
function formOrg() {
  let made = null;
  let live = null;
  return (request) => {
    if (/LogicalName='systemform'\)\?\$select=EntitySetName$/.test(request.path)) return { status: 200, body: { EntitySetName: 'systemforms', LogicalName: 'systemform' } };
    if (request.method === 'POST' && /\/systemforms\?/.test(request.path)) {
      const body = JSON.parse(request.body);
      made = { ...body, formid: body.formid || 'eca84054-7a8f-5d1b-91fd-0adfe0d83534' };
      return { status: 201, body: made, headers: { 'OData-EntityId': `${ORG}/api/data/v9.2/systemforms(${made.formid})` } };
    }
    if (isPublish(request) && /<entity>contoso_item<\/entity>/.test(JSON.parse(request.body).ParameterXml)) live = made;
    const row = request.method === 'GET' && /\/systemforms\([0-9a-f-]{36}\)(\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\))?/.exec(request.path);
    if (!row) return null;
    // The SDK reads a form's id before and after each fetch and save (`systemforms(<id>)?$select=formid`), and the platform answers that
    // read for a form that was never published too (live-verified; helpers/fake-lifecycle-org.js): the row exists from its create on.
    if (!row[1] && made && /\?\$select=formid$/.test(request.path)) return { status: 200, body: { formid: made.formid } };
    const layer = row[1] ? made : live;
    return layer ? { status: 200, body: { ...layer, objecttypecode: 'contoso_item', type: 2 } } : { status: 404, body: { error: { code: '0x80040217', message: 'Does Not Exist' } } };
  };
}
const FORM_SPEC = Object.freeze({
  ...SPEC, views: [], charts: [],
  forms: [{ entity: 'contoso_item', name: 'Declared Item', formType: 'Main', reconcile: 'declared', tabs: [{ name: 'general', label: 'General', sections: [{ name: 'main', label: 'Main', fields: ['contoso_name', 'contoso_code'] }] }] }],
});
// A declared form's table publish on the assembled root leaves through the lease's own table permit (engine/build/apply-lease-ports.js
// tablePermit): its ONE {post} sends the codec's PublishXml through the managed-table scope's child, the only way the root's dispatch
// lets it pass. One PublishXml names the form's table, and the form settles only once its published layer reads back as the saved one.
test('a declared form built through the engine entry on the assembled root is published once, through the lease\'s table permit, and settles on its published layer', async () => {
  const was = DECLARED_FEATURES.forms;
  DECLARED_FEATURES.forms = true;
  try {
    const { errors, published, seen, groups } = await engineRoot([(build) => build(FORM_SPEC)], { spec: FORM_SPEC, phases: ['forms'], answer: formOrg() });
    assert.deepEqual(errors.map((e) => e.code), [], errors.map((e) => e.stack).join('\n'));
    assert.deepEqual(published, [SINGLETON], 'one singleton PublishXml of the form\'s table');
    assert.equal(seen.filter(isPublish).length, 1, 'one PublishXml at the socket');
    const group = groups.store.readGroup('form', 'contoso_item/main/declared item');
    assert.ok(group && group.committed && !group.pending, 'committed, nothing pending');
  } finally { DECLARED_FEATURES.forms = was; }
});