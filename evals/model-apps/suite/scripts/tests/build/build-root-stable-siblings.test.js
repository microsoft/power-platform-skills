'use strict'; // @test area=build layer=root kind=behaviour
// Two stable creates (declared views and charts, createIdentity "stable-v1") on one build.
//
// Today's route (no build root): the views and charts phases fan their artifacts out at the build's default concurrency, and
// these locks pin what that route does, so a change made for the engine route cannot reach it:
//   - every read and write of the spec and the options the build is handed, in order;
//   - the promises the build makes (its turns), counted on a warm process;
//   - the requests it sends: their order up to the first membership add, all of them as a sorted shape (each row id masked), and
//     each row's own sequence, none of which depends on which of two workers an answer or a save reaches first;
//   - that the workers still overlap: two artifacts in flight at once.

require('../helpers/own-temp-folder.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const asyncHooks = require('node:async_hooks');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { createMakerSdk } = require('../../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
const { runSdkBuild } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
const { createPublicationBarrier } = require('../../../../../../plugins/model-apps/scripts/host/publication-barrier.js');
const { buildModelApp } = require('../helpers/build-host-for-test.js');
const { createFakeBuildOrg } = require('../helpers/fake-app-build-org.js');
const { gatedClient } = require('../helpers/gated-fake-client.js');

const COLUMNS = { attributes: { contoso_name: 'String', contoso_code: 'String', contoso_kind: 'Picklist' } };
const entity = (name) => ({
  schemaName: name, displayName: name, existing: true, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
  columns: [{ schemaName: 'contoso_code', displayName: 'Code', type: 'Text' }, { schemaName: 'contoso_kind', displayName: 'Kind', type: 'Choice', options: ['A', 'B'] }],
});
const view = (table, name) => ({ entity: table, name, reconcile: 'declared', columns: ['contoso_name', 'contoso_code'] });
const chart = (table, name) => ({ entity: table, name, chartType: 'Pie', groupBy: 'contoso_kind', reconcile: 'declared' });
const specOf = (views, charts) => ({
  createIdentity: 'stable-v1',
  solution: { uniqueName: 'ContosoStable', displayName: 'Contoso Stable', publisherPrefix: 'contoso' },
  app: { name: 'Stable Ids', uniqueName: 'contoso_stableids' },
  entities: [entity('contoso_item'), entity('contoso_other')],
  views, charts,
  appShell: { areas: [{ label: 'Main', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_item', title: 'Items' }] }] }] },
});
const FIXTURES = Object.freeze({
  'two views on one table': specOf([view('contoso_item', 'A'), view('contoso_item', 'B')], []),
  'two views on two tables': specOf([view('contoso_item', 'A'), view('contoso_other', 'B')], []),
  'a view and a chart': specOf([view('contoso_item', 'A')], [chart('contoso_other', 'B')]),
  'two charts on two tables': specOf([], [chart('contoso_item', 'A'), chart('contoso_other', 'B')]),
});

const digest = (x) => crypto.createHash('sha256').update(JSON.stringify(x)).digest('hex').slice(0, 16);
// Every member read, written, defined or deleted on `target` (string keys), in order, as `get opts.phases`.
const recording = (target, name, trace) => new Proxy(target, {
  get(t, k, r) { if (typeof k === 'string') trace.push(`get ${name}.${k}`); return Reflect.get(t, k, r); },
  set(t, k, v, r) { trace.push(`set ${name}.${String(k)}`); return Reflect.set(t, k, v, r); },
  defineProperty(t, k, d) { trace.push(`define ${name}.${String(k)}`); return Reflect.defineProperty(t, k, d); },
  deleteProperty(t, k) { trace.push(`delete ${name}.${String(k)}`); return Reflect.deleteProperty(t, k); },
});
// The SDK's workspace storage in memory, so this SDK's own saves add no thread-pool timing to the run.
const memoryStorage = (root) => {
  const files = new Map();
  const at = (parts) => parts.join('/');
  const under = (parts) => [...files.keys()].filter((f) => f === at(parts) || f.startsWith(`${at(parts)}/`));
  return {
    getRoot: () => root,
    readText: async (parts) => (files.has(at(parts)) ? files.get(at(parts)) : null),
    writeTextAtomic: async (parts, text) => { files.set(at(parts), String(text)); },
    deleteFile: async (parts) => { files.delete(at(parts)); },
    deleteByPrefix: async (parts) => { for (const f of under(parts)) files.delete(f); },
    ensureContainer: async () => {},
    exists: async (parts) => under(parts).length > 0,
  };
};
const ROW_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

// One build of `spec` on today's route: the command line's entry over a fresh SDK, narrowed to the views and charts phases, at
// the default concurrency (no `concurrency` option).
async function todays(spec) {
  const org = createFakeBuildOrg({ entities: { contoso_item: COLUMNS, contoso_other: COLUMNS }, solution: { uniqueName: 'ContosoStable' } });
  const dir = makeTempDir('stable-siblings-today-');
  const publicationBarrier = createPublicationBarrier();
  const sdk = createMakerSdk({ workspaceStorage: memoryStorage(dir), instanceUrl: org.origin, httpClient: gatedClient(org, publicationBarrier) });
  await sdk.initWorkspace();
  const trace = [];
  let turns = 0;
  let counting = false;
  let open = 0;
  let most = 0;
  const hook = asyncHooks.createHook({ init(id, type) { if (counting && type === 'PROMISE') turns += 1; } });
  // The runner's step events: a step of the views or charts phase is in flight from its start to its outcome.
  const steps = (e) => {
    if (e.phase !== 'views' && e.phase !== 'charts') return;
    if (e.status === 'start') most = Math.max(most, (open += 1)); else open -= 1;
  };
  const mark = org.calls.length;
  let out;
  let err;
  try {
    out = await buildModelApp(spec, { apply: true, env: org.origin, workspaceDir: dir, appDir: dir, retryDelayMs: 0 }, {
      sdk, provisionSdk: sdk, publicationBarrier, warn: () => {}, log: () => {},
      runBuild: async (s, o) => {
        const opts = { ...o, phases: ['views', 'charts'], emit: (e) => { steps(e); return o.emit ? o.emit(e) : undefined; } };
        hook.enable();
        counting = true;
        try { return await runSdkBuild(recording(s, 'spec', trace), recording(opts, 'opts', trace)); } finally { counting = false; hook.disable(); }
      },
    });
  } catch (e) {
    err = e;
  }
  const calls = org.calls.slice(mark).map((c) => `${c.method} ${c.path}`);
  const rows = {};
  for (const c of calls) for (const id of new Set(c.match(ROW_ID) || [])) (rows[id] = rows[id] || []).push(c.replace(ROW_ID, '<row>'));
  const shape = calls.map((c) => c.replace(ROW_ID, '<row>'));
  const joined = shape.indexOf('POST /AddSolutionComponent');
  return {
    failure: err ? `${err.code}: ${err.message}` : out.ok ? '' : JSON.stringify(out.errors),
    trace, turns, most,
    // Up to the first membership add, the order with each table masked too is the build's alone: which worker's read is answered first,
    // and from the first add on which of their saves of the workspace completes first, is the event loop's and the thread pool's.
    order: shape.slice(0, joined + 1).map((c) => c.replace(/contoso_(item|other)/g, '<table>')),
    requests: [...shape].sort(),
    rows: Object.keys(rows).sort().map((id) => `${id} ${digest(rows[id])}`),
  };
}

// Measured on the code before the engine route's stable creates were serialized. A warm process: the first build of a fixture
// also loads modules the build requires lazily, which makes promises of their own. Each turns count is 2 more since the SDK remembers
// each table's collection name: one promise keeps a lookup's answer, for each of the two lookups sent. Every request is as measured.
// The turns are Node 26's. They count Node's own promises too, and the build's file work goes through fs/promises, for which Node
// 20, 22 and 24 make more promises than Node 26 does: as measured on each, the same 244 more on every fixture here.
// On the SDK that answers typed push outcomes the requests are the same, and two things moved, both of it: the build reads
// `opts.workspaceDir` and `opts.env` once more, for the default-view holds it keeps only for a typed provisioning SDK
// (host/sdk-build.js, host/default-view-holds.js), and the SDK itself makes more promises — 502, 502, 462 and 486 more turns, the same
// on Node 24 and Node 26. The final-outcome veto then added 110 more turns on this SDK, with the same requests, reads, order and
// rows: it reads the table of each artifact a push sends, beside that push (engine/managed/final-outcome-veto.js tableBefore), so a final
// answer can still name the table to hold. On this SDK that read is local, but it waits for the artifact's own lock and reads the
// workspace copy, 55 turns a read, one read for each of the two pushes on every fixture here (with the read turned off, every
// fixture is 110 fewer). On the older bundle these pins did not move. A view's create then ran scoped (creates-stable-build.js
// runScoped, its pin scope handed to the create, never an ambient store): one turn more for each view push, the settle handler that
// tracks the push while it is in flight (create-pin-scope.js trackPush), with the same requests, reads, order and rows.
// On the bundle from SDK commit 4e3a1001250e the SDK shares an in-flight collection-name lookup on one connection: a fixture
// whose two artifacts are of one type sends ONE `EntitySetName` read of it instead of two (the order and requests move by that
// read; writes, reads of the inputs and rows are the same), and the SDK makes more promises: 318, 318, 334 and 318 more turns.
// The engine's plain Dataverse requests then went through the SDK's own request call (engine/transport/dataverse-requests.js), which
// makes more promises for each: 77, 82, 53 and 24 more turns, the same on Node 24 and Node 26, with the same requests, reads, order
// and rows.
// Reads moved when an apply that grants came to need the read-only grant admission's verdict (engine/build/grant-admission.js): the
// writer's entry and its build driver each ask whether the build grants, reading `opts.apply` then `opts.phases` (engine/support/stages.js
// grantsInBuild asks the phases first, so a build whose phases leave security out reads nothing of its spec there): two reads more at each,
// with the same turns, requests, order and rows.
// Reads moved again when the ambient entry came to refuse an apply that grants before its body runs (engine/build/entry-pair.js
// ambientGrantRefusal): it reads `opts.apply`, then `spec.personas` and `spec.roleGrants`, three reads more at its start, with the same
// turns, requests, order and rows.
// The build then came to ask whether a table is empty before it adds sample rows without a key (unkeyed-sample-rows.js): with none here it asks
// nothing, and the step that would makes 2 turns more, with the same requests, reads, order and rows.
// The saves that can meet a change made meanwhile (engine/build/writer/run-save-conflicts.js) ask three options as the run is set up, `opts.apply`,
// `opts.workspaceDir` and `opts.env`: three reads more at each, with the same turns, requests, order and rows.
// A build now asks at its start whether the workspace holds a default view whose save was never answered (engine/build/writer/call-inputs.js heldViewsOf): the SDK, `opts.apply`,
// `opts.env`, `opts.phases` and `opts.workspaceDir` once more each, with the same turns, requests, order and rows.
// Known platform collection names now save one lookup (nine turns) per artifact type.
const EARLIER_NODE_TURNS = Number(process.versions.node.split('.')[0]) >= 26 ? 0 : 244;
const TODAY = Object.freeze({
  'two views on one table': { reads: '1fa94e6ad9bc816b', turns: 3985, order: '9bd7e746b7b1a965', requests: 'e98696d3d5c4a510', rows: 'e546e3de0224b5dd' },
  'two views on two tables': { reads: '1fa94e6ad9bc816b', turns: 4008, order: '9bd7e746b7b1a965', requests: 'b8feff1934d1097b', rows: 'c17f7f2b1987eeba' },
  'a view and a chart': { reads: 'd1e55201e12b337a', turns: 3780, order: '6c0211b2596bdd31', requests: '529460da0f45c7ee', rows: '3e2500b410ea29fb' },
  'two charts on two tables': { reads: '6f5dab60538745fc', turns: 3698, order: '73c1e67012b6cd2e', requests: '38b301b47a6629bf', rows: '318fe525a83cb9de' },
});

for (const [name, spec] of Object.entries(FIXTURES)) {
  test(`today's route, ${name}: the same reads and writes of its inputs, turns and requests, and its workers overlap`, async () => {
    await todays(spec);
    const r = await todays(spec);
    assert.equal(r.failure, '');
    const seen = { reads: digest(r.trace), turns: r.turns, order: digest(r.order), requests: digest(r.requests), rows: digest(r.rows) };
    assert.deepEqual(seen, { ...TODAY[name], turns: TODAY[name].turns + EARLIER_NODE_TURNS });
    // The views phase and the charts phase run one after the other, so a view and a chart never overlap.
    if (name !== 'a view and a chart') assert.ok(r.most > 1, `two artifacts of one phase in flight at once (${r.most})`);
    assert.ok(!Object.keys(require.cache).some((f) => f.endsWith('stable-create-lane.js')), "today's route never loads the engine's lane");
  });
}

// The engine route (a sealed build root with a managed store): the same fixtures' stable creates take the coordinator's lane
// (engine/managed/stable-create-lane.js), one whole worker at a time, while each phase's fan-out keeps the default concurrency. Two in flight at
// once had both stopped at the membership handoff with nothing joined. The engine's parts are loaded here, never by the locks above.
const engine = () => {
  const { createEngineEntry, openBuildBindingGroups } = require('../../../../../../plugins/model-apps/scripts/host/sdk-build.js');
  const { runManagedFeature } = require('../../../../../../plugins/model-apps/scripts/host/managed-feature-contract.js');
  const { secureBuildRoot, ORG, countingSeal } = require('../helpers/secure-build-root.js');
  const { TERMINAL } = require('../helpers/build-root-witness.js');
  const { D_KIT } = require('../helpers/gate-pairs-dispatch.js');
  const { MC_KIT } = require('../helpers/gate-pairs.js');
  const { engineBuildParts } = require('../../../../../../plugins/model-apps/scripts/host/engine-build-parts.js');
  return { createEngineEntry, openBuildBindingGroups, runManagedFeature, secureBuildRoot, ORG, countingSeal, TERMINAL, D_KIT, MC_KIT, engineBuildParts };
};
const NO_PAGES = Object.freeze({ dispose: async () => ({}) });
const CONFIGURATION = Object.freeze({ approvals: Object.freeze([]), retirements: Object.freeze([]), bindings: null });
const CREATE = /\/api\/data\/v9\.\d\/(savedqueries|savedqueryvisualizations)$/;
const ADD = /\/api\/data\/v9\.\d\/AddSolutionComponent$/;
const ENTITY_SETS = Object.freeze({ savedquery: 'savedqueries', savedqueryvisualization: 'savedqueryvisualizations', solution: 'solutions', solutioncomponent: 'solutioncomponents' });
const HANDOFF = /was not handed off/;
// Dataverse as far as these phases ask it: each table's set name and metadata, a created row read back by its id, and the
// missing-row 404 (0x80040217) for a row not created. `hold(request)` may delay an answer (a promise) before it is given, or give its own.
function dataverseOf(hold) {
  const made = new Map();
  return async (request) => {
    const given = await hold(request);
    if (given) return given;
    const set = /EntityDefinitions\(LogicalName='([a-z]+)'\)\?\$select=EntitySetName$/.exec(request.path);
    if (set && ENTITY_SETS[set[1]]) return { status: 200, body: { EntitySetName: ENTITY_SETS[set[1]], LogicalName: set[1] } };
    const meta = /EntityDefinitions\(LogicalName='(contoso_[a-z]+)'\)/.exec(request.path);
    if (meta) return { status: 200, body: { ObjectTypeCode: meta[1] === 'contoso_item' ? 10042 : 10043, LogicalName: meta[1], PrimaryIdAttribute: `${meta[1]}id`, EntitySetName: `${meta[1]}s` } };
    if (request.method === 'POST' && CREATE.test(request.path.replace(/\?.*$/, ''))) {
      const body = JSON.parse(request.body);
      made.set(body.savedqueryid || body.savedqueryvisualizationid, body);
      return null;
    }
    const row = request.method === 'GET' && /\/(savedqueries|savedqueryvisualizations)\(([0-9a-f-]{36})\)/i.exec(request.path);
    if (row) return made.has(row[2]) ? { status: 200, body: made.get(row[2]) } : { status: 404, body: { error: { code: '0x80040217', message: 'Does Not Exist' } } };
    return null;
  };
}

// One build on a sealed engine root at the default concurrency (no `concurrency` option). `phases` defaults to the views, charts and
// publish phases with publishing on, so each table's publication is deferred to the publish phase; `opened(view)` is handed the
// run's posts, its store's attempts and its latched store, for `hold` to look at while it delays or gives an answer.
async function engineBuild(spec, { phases = ['views', 'charts', 'publish'], hold = async () => {}, opened = () => {} } = {}) {
  const e = engine();
  const pair = e.createEngineEntry();
  const counting = e.countingSeal((ops, ref) => pair.seal(ops, ref));
  const root = await e.secureBuildRoot({
    answer: dataverseOf(hold), extra: { dispatch: e.D_KIT, managedCreate: e.MC_KIT }, configuration: CONFIGURATION, seal: counting.seal,
    terminal: Object.freeze({ ...e.TERMINAL, runManagedFeature: e.runManagedFeature, protectedConfigurationFor: e.engineBuildParts(e.ORG).terminal.protectedConfigurationFor }),
  });
  const errors = [];
  let groups;
  try {
    const dir = makeTempDir('root-stable-siblings-');
    groups = e.openBuildBindingGroups(spec, { apply: true, env: e.ORG, workspaceDir: dir, appDir: dir, barrier: root.built.publicationBarrier });
    root.built.latchBindingGroups(groups);
    opened({ posts: () => writesOf(root.posts()), attempts: () => groups.store.snapshot().envelope.attempts, store: groups.store });
    await root.built.withAttempt('attempt', (lease) => pair.run(spec, {
      apply: true, publish: phases.includes('publish'), workspaceDir: dir, appDir: dir, env: e.ORG, bindingGroups: groups, phases, genpage: NO_PAGES, warn: () => {},
    }, lease.ops)).catch((err) => { errors.push(err); });
  } finally { await root.close(); }
  return { errors, writes: writesOf(root.posts()), envelope: groups.store.snapshot().envelope };
}

// Each create (its collection, name and id) and each membership add (its component id, type and solution), in the order sent.
function writesOf(posts) {
  const out = [];
  for (const p of posts) {
    const path = p.path.replace(/\?.*$/, '');
    const body = p.body ? JSON.parse(p.body) : {};
    if (CREATE.test(path)) out.push(`create ${CREATE.exec(path)[1]} ${body.name} ${body.savedqueryid || body.savedqueryvisualizationid}`);
    else if (ADD.test(path)) out.push(`add ${body.ComponentType} ${body.ComponentId} ${body.SolutionUniqueName}`);
  }
  return out;
}
const TYPE = Object.freeze({ savedqueries: 26, savedqueryvisualizations: 59 });
// What one at a time sends: each artifact in the spec's order (its views, then its charts) created once and joined once, its add
// straight after its create and before the next artifact's create.
const serial = (writes) => writes.filter((w) => w.startsWith('create ')).flatMap((w) => {
  const [, set, , id] = w.split(' ');
  return [w, `add ${TYPE[set]} ${id} ContosoStable`];
});
const namesOf = (spec) => [...(spec.views || []).map((v) => `savedqueries ${v.name}`), ...(spec.charts || []).map((c) => `savedqueryvisualizations ${c.name}`)];

for (const [name, spec] of Object.entries(FIXTURES)) {
  test(`the engine route, ${name}: each stable create is sent once and joined once, one at a time, and every group commits`, async () => {
    const r = await engineBuild(spec);
    assert.deepEqual(r.errors.filter((err) => HANDOFF.test(String(err.message))).map((err) => err.message), [], 'no sibling stopped at the membership handoff');
    const creates = r.writes.filter((w) => w.startsWith('create '));
    assert.deepEqual(creates.map((w) => w.split(' ').slice(1, 3).join(' ')), namesOf(spec), "every artifact created once, in the spec's order");
    assert.equal(new Set(creates.map((w) => w.split(' ')[3])).size, creates.length, 'under ids of their own');
    assert.deepEqual(r.writes, serial(r.writes), 'each joined once, straight after its own create');
    assert.equal(Object.keys(r.envelope.groups).length, creates.length, 'every group committed');
    assert.deepEqual(r.envelope.attempts, [], 'and no attempt left pending');
    assert.deepEqual(r.errors.map((err) => err.code), [], r.errors.map((err) => err.stack).join('\n'));
  });
}
const isCreateOf = (name) => (request) => request.method === 'POST' && CREATE.test(request.path.replace(/\?.*$/, '')) && JSON.parse(request.body).name === name;
const settled = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

test('the engine route: while the first create waits for its answer, the second neither claims nor sends, and another root goes on', async () => {
  let reach;
  const reached = new Promise((resolve) => { reach = resolve; });
  let answer;
  const answered = new Promise((resolve) => { answer = resolve; });
  let run;
  const build = engineBuild(FIXTURES['two views on two tables'], {
    hold: async (request) => { if (isCreateOf('A')(request)) { reach(); await answered; } },
    opened: (view) => { run = view; },
  });
  try {
    await reached;
    await settled(300);
    const pending = () => run.attempts().map((a) => `${a.family} ${a.key} ${a.phase}`);
    const sent = run.posts();
    assert.deepEqual(sent.map((w) => w.split(' ').slice(0, 3).join(' ')), ['create savedqueries A'], 'only the first create is sent');
    assert.deepEqual(pending(), ['view contoso_item/A sending'], 'and only its attempt is claimed: the second has not been prepared');
    // A second root, with its own lease and coordinator, is not queued behind this one.
    const other = await engineBuild(specOf([view('contoso_item', 'C')], []));
    assert.deepEqual(other.writes.map((w) => w.split(' ').slice(0, 3).join(' ')), ['create savedqueries C', `add 26 ${other.writes[0].split(' ')[3]}`]);
    assert.deepEqual(Object.keys(other.envelope.groups).length, 1);
    assert.deepEqual(run.posts(), sent, 'meanwhile the first root sent nothing more');
    assert.deepEqual(pending(), ['view contoso_item/A sending']);
  } finally {
    answer();
  }
  const r = await build;
  assert.deepEqual(r.writes.map((w) => w.split(' ').slice(0, 3).join(' ')), ['create savedqueries A', `add 26 ${r.writes[0].split(' ')[3]}`, 'create savedqueries B', `add 26 ${r.writes[2].split(' ')[3]}`]);
  assert.equal(Object.keys(r.envelope.groups).length, 2);
});

test("the engine route: when the first view's immediate publication stops it, the second view is never planned or sent", async () => {
  // Without the publish phase a view's table is published straight after the view commits, inside its worker and so inside its turn
  // in the lane. The answer to the first view's PublishXml is lost, so its publication is unconfirmed and the first view stops there,
  // after its create, add and commit; the second, queued behind it, is refused before it starts.
  const publishes = [];
  const lost = async (request) => { if (request.method === 'POST' && /\/PublishXml$/.test(request.path)) { publishes.push(request.body); return { drop: true }; } };
  const r = await engineBuild(FIXTURES['two views on two tables'], { phases: ['views', 'charts'], hold: lost });
  assert.deepEqual(r.errors.map((err) => err.code), ['managed-publication-unconfirmed']);
  assert.match(r.errors[0].message, /the publish of table contoso_item/);
  assert.equal(publishes.length, 1, 'one PublishXml, the first view\'s table');
  assert.deepEqual(r.writes.map((w) => w.split(' ').slice(0, 3).join(' ')), ['create savedqueries A', `add 26 ${r.writes[0].split(' ')[3]}`], 'the second view, queued behind the stop, is refused before it starts');
  assert.deepEqual(Object.keys(r.envelope.groups).length, 1);
  assert.deepEqual(r.envelope.attempts, []);
});// Authority is unchanged: the lane only decides when a sibling's worker starts. Each sibling claims, sends and joins under its own
// attempt, and a refusal or failure of the first stops the second before it is planned, never by sending it under the first's grant.
const ID_A = '481269c1-5f85-506d-a493-1367d9f62b99';
const pendingOf = (envelope) => envelope.attempts.map((a) => `${a.family} ${a.key} ${a.phase} ${a.root.id}`);

test('the engine route: each sibling claims and sends under its own attempt and token, the first committed before the second is claimed', async () => {
  let run;
  const seen = {};
  const r = await engineBuild(FIXTURES['two views on two tables'], {
    opened: (view) => { run = view; },
    hold: async (request) => {
      for (const name of ['A', 'B']) if (isCreateOf(name)(request)) seen[name] = run.attempts().map((a) => ({ key: a.key, phase: a.phase, token: a.token, epoch: a.sendWindow.epoch }));
      return null;
    },
  });
  assert.deepEqual(seen.A.map((a) => `${a.key} ${a.phase}`), ['contoso_item/A sending'], "the first create is sent with its own attempt alone in the store");
  assert.deepEqual(seen.B.map((a) => `${a.key} ${a.phase}`), ['contoso_other/B sending'], 'the second, only after the first was committed and left it');
  assert.notEqual(seen.B[0].token, seen.A[0].token, 'under a token of its own');
  assert.equal(seen.B[0].epoch, 1, "and its own attempt's first epoch, not the first's");
  assert.deepEqual(Object.keys(r.envelope.groups).length, 2);
});

test('the engine route: a lost create answer keeps its reserved id and local draft, and the sibling queued behind it is never sent and never replays it', async () => {
  const r = await engineBuild(FIXTURES['two views on two tables'], { hold: async (request) => (isCreateOf('A')(request) ? { drop: true } : null) });
  assert.deepEqual(r.errors.map((err) => err.code), ['view-write-unknown']);
  assert.match(r.errors[0].message, new RegExp(`create-local-draft-kept — the local draft of the view ${ID_A} was kept`));
  assert.deepEqual(r.writes, [`create savedqueries A ${ID_A}`], 'the lost create was sent once, and nothing after it');
  assert.deepEqual(pendingOf(r.envelope), [`view contoso_item/A sending ${ID_A}`], 'its attempt keeps its reserved id for the next run to settle');
  assert.deepEqual(Object.keys(r.envelope.groups), []);
});

test('the engine route: a failed membership stops the queued sibling before it is planned, and the first keeps its saved attempt', async () => {
  const failed = { status: 500, body: { error: { code: '0x80040216', message: 'An unexpected error occurred.' } } };
  const r = await engineBuild(FIXTURES['two views on two tables'], { hold: async (request) => (ADD.test(request.path) && JSON.parse(request.body).ComponentId === ID_A ? failed : null) });
  assert.deepEqual(r.errors.map((err) => err.code), ['CONNECTION_ERROR']);
  assert.match(r.errors[0].message, /HTTP 500 from \S+\/AddSolutionComponent/);
  assert.deepEqual(r.writes[0], `create savedqueries A ${ID_A}`);
  // The transport's own retries of the 500, all of the first's add; the second is never created.
  assert.deepEqual([...new Set(r.writes.slice(1))], [`add 26 ${ID_A} ContosoStable`]);
  assert.deepEqual(pendingOf(r.envelope), [`view contoso_item/A saved ${ID_A}`]);
  assert.deepEqual(Object.keys(r.envelope.groups), []);
});

test('the engine route: a write through the latched store while the first create is out costs it its membership, and nothing more is sent', async () => {
  let run;
  const r = await engineBuild(FIXTURES['two views on two tables'], {
    opened: (view) => { run = view; },
    hold: async (request) => {
      // The same handle the claiming invocation writes through, written by someone else: the attempt leaves the epoch it was marked under.
      if (isCreateOf('A')(request)) run.store.noteSaved(run.attempts()[0].token, { proof: { savedSha256: 'a'.repeat(64) }, acknowledgedRoot: true });
      return null;
    },
  });
  assert.deepEqual(r.errors.map((err) => err.code), ['CONNECTION_ERROR']);
  assert.match(r.errors[0].message, /AddSolutionComponent: a request was not handed off: the store no longer holds its attempt in the epoch it was marked under/);
  assert.deepEqual(r.writes, [`create savedqueries A ${ID_A}`], 'its add refused unsent, and the second never planned');
  assert.deepEqual(pendingOf(r.envelope), [`view contoso_item/A saved ${ID_A}`]);
  assert.deepEqual(Object.keys(r.envelope.groups), []);
});