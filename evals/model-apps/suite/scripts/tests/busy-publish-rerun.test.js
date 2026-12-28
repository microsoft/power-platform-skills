'use strict'; // @test area=build layer=root kind=behaviour
// A publish the customization lock refused (a solution import or another publish was running: HTTP 429, code 0x80071151) stops the build. The
// same command run again once the lock is gone publishes what is owed and finishes the app, and creates nothing a second time - not even a
// view or chart the stopped run saved and no publish made visible, which the SDK's lookup by name does not see. It finds those by the id it
// recorded for each (engine/managed/named-artifacts.js), so another maker's unpublished view or chart of the same name is neither changed nor
// taken for its own. Over the REAL vendored SDK, the plugin's HTTP client and the stateful fake environment.
const test = require('node:test');
const assert = require('node:assert/strict');
const { environment, publishesSince, LOCKED, scopes } = require('./helpers/publish-once-env.js');

const SPEC = {
  schemaVersion: 2,
  solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso' },
  app: { name: 'Logs' },
  entities: [{
    schemaName: 'contoso_log', displayName: 'Log', pluralName: 'Logs', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
    columns: [{ schemaName: 'contoso_note', displayName: 'Note', type: 'Text', maxLength: 50 }, { schemaName: 'contoso_kind', displayName: 'Kind', type: 'Choice', options: ['A', 'B'] }],
  }],
  relationships: [],
  views: [{ entity: 'contoso_log', name: 'All Logs', columns: ['contoso_name', 'contoso_note'] }],
  charts: [{ entity: 'contoso_log', name: 'Logs by Kind', chartType: 'Pie', groupBy: 'contoso_kind', measure: 'count' }],
  forms: [{ entity: 'contoso_log', name: 'Log', layout: 'auto' }],
  sampleData: { contoso_log: [{ contoso_name: 'First' }, { contoso_name: 'Second' }] },
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_log', title: 'Logs' }] }] }] },
};
const MADE = ['publishers', 'solutions', 'savedqueries', 'savedqueryvisualizations', 'systemforms', 'webresourceset', 'contoso_logs', 'appmodules', 'sitemaps'];
const RUN_AGAIN = 'When the other customization has finished, run the same command again: it publishes that and goes on with the rest of the build.';
// What that command needs besides, after a stop that left an app this run made: the next run finds it there (build-halts.js nameWhatRerunNeeds).
const APP_IS_THERE = ' This build created the app, so the next run updates an app that exists: a run without prompts (--non-interactive) refuses that unless it is given --allow-destructive. Pass that flag only when the maker has approved updating this app, or run the build interactively.';
// The other instructions a stop on a publish may give, none of which holds for one the lock refused.
const OTHER_ADVICE = /repair and rerun|fetch the app|reconcile it before/i;
const TABLE = '<entities><entity>contoso_log</entity></entities>';
const APP = '<appmodules><appmodule>G</appmodule></appmodules>';

async function build(env, publish, spec = SPEC) {
  try { return (await env.harness.build(spec, { publish, verify: false, sleep: async () => {} })).result; } catch (halt) { return { halt }; }
}
const idsIn = (env) => Object.fromEntries(MADE.map((set) => [set, env.org.find(set, () => true).map((row) => JSON.stringify([row.name || row.uniquename || row.contoso_name || row.sitemapname, row.querytype, row.type])).sort()]));
// The reads this build makes of a view or chart it recorded: by its id, in the saved layer, with the columns that say which row it is.
const RECORDED = /^\/(savedqueries|savedqueryvisualizations)\([0-9a-f-]{36}\)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublished\(\)\?\$select=\w+id,name,\w+,ismanaged,componentstate$/;
const recordedReads = (env, from) => env.wire.slice(from).filter((r) => r.method === 'GET' && RECORDED.test(r.where));
// The creates sent, by collection: the service may answer a repeated one as if nothing happened, so they are counted where they are sent.
const creates = (env, from, to) => env.wire.slice(from, to).filter((r) => r.method === 'POST').map((r) => /^\/(\w+)(\/Microsoft\.Dynamics\.CRM\.CreateMultiple)?(\?|$)/.exec(r.where)).filter((m) => m && MADE.includes(m[1])).map((m) => m[1]).sort();
const keys = (env) => MADE.flatMap((set) => env.org.find(set, () => true).map((row) => row[Object.keys(row).find((k) => /^(publisherid|solutionid|savedqueryid|savedqueryvisualizationid|formid|webresourceid|contoso_logid|appmoduleid|sitemapid)$/.test(k))])).filter(Boolean).sort();

// [what is refused, --publish, its place among the publishes of a first build, its scopes, whether the app is there when the build stops]
const CASES = [
  ['the publish of the table\'s views, in a build without --publish', false, 0, TABLE, false],
  ['the publish of the table before the app', true, 1, TABLE, false],
  ['the app\'s first publish', true, 2, APP, false],
  ['the closing publish of the table and the app', true, 3, `${TABLE}${APP}`, true],
];

for (const [what, publish, at, refused, appThere] of CASES) {
  test(`${what} refused by the lock: the same command run again publishes it, makes the app and creates nothing twice`, { timeout: 240000 }, async () => {
    // What a build that met no lock leaves.
    const healthy = environment();
    const fromHealthy = healthy.arm();
    assert.equal((await build(healthy, publish)).ok, true);
    assert.deepEqual(recordedReads(healthy, fromHealthy), [], 'a first build looks for no view or chart it recorded: it made the table');

    const env = environment();
    let from = env.arm({ at, answer: async () => LOCKED() });
    const { halt } = await build(env, publish);
    const sent = publishesSince(env, from).map((r) => scopes(r.xml));
    assert.equal(sent[at], refused, sent.join(' | '));
    assert.ok(halt, 'the build stops');
    assert.equal(halt.retry, 'never', 'and is not run again by itself');
    assert.ok(halt.message.endsWith(refused === APP
      ? `app-shell failed: the publish of the app was refused by the customization lock (HTTP 429) and was not sent again, and the build stopped. Everything saved before it stays saved; the app is not published. ${RUN_AGAIN}`
      : `Everything saved before that publish stays saved; count what it was to publish as not published. ${RUN_AGAIN}${appThere ? APP_IS_THERE : ''}`), halt.message);
    assert.doesNotMatch(halt.message, OTHER_ADVICE);
    assert.equal(env.org.find('appmodules', () => true).length, appThere ? 1 : 0);

    const [first, before] = [creates(env, from), keys(env)];
    from = env.arm();
    const again = await build(env, publish);
    assert.equal(again.ok, true, again.halt && again.halt.message);
    const published = publishesSince(env, from).map((r) => scopes(r.xml));
    for (const scope of [TABLE, APP]) if (refused.includes(scope)) assert.ok(published.some((xml) => xml.includes(scope)), `${scope} is published: ${published.join(' | ')}`);
    assert.deepEqual(env.org.unpublished().filter((row) => /^savedqueries /.test(row)), healthy.org.unpublished().filter((row) => /^savedqueries /.test(row)));
    if (publish) assert.deepEqual(env.org.unpublished(), [], 'nothing is left unpublished');
    assert.deepEqual(idsIn(env), idsIn(healthy), 'one of everything, as a build that met no lock leaves');
    // The SDK takes back an app it made whose first publish failed, so only that app and its site map are made again.
    const undone = refused === APP ? ['appmodules', 'sitemaps'] : [];
    assert.deepEqual([...first, ...creates(env, from)].sort(), [...creates(healthy, fromHealthy), ...undone].sort(), 'and no other create is sent a second time');
    assert.deepEqual(before.filter((id) => !keys(env).includes(id)), [], 'what the stopped run made is what the app has');
  });
}

test('the publish of an app that is there already refused by the lock: one instruction, and the same command run again publishes it', { timeout: 240000 }, async () => {
  const env = environment();
  assert.equal((await build(env, false)).ok, true);
  const grown = { ...SPEC, appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_log', title: 'All the logs' }] }] }] } };
  let from = env.arm();
  assert.equal((await build(env, false, grown)).ok, true);
  const at = publishesSince(env, from).map((r) => scopes(r.xml)).indexOf(APP);
  const again = { ...SPEC, appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_log', title: 'Every log' }] }] }] } };
  from = env.arm({ at, answer: async () => LOCKED() });
  const { halt } = await build(env, false, again);
  assert.equal(scopes(publishesSince(env, from).find((r) => r.faulted).xml), APP);
  assert.ok(halt && halt.message.endsWith(RUN_AGAIN), halt && halt.message);
  assert.doesNotMatch(halt.message, OTHER_ADVICE);
  from = env.arm();
  const done = await build(env, false, again);
  assert.equal(done.ok, true, done.halt && done.halt.message);
  assert.ok(publishesSince(env, from).some((r) => scopes(r.xml) === APP));
  assert.equal(env.org.find('appmodules', () => true).length, 1);
});

test('a dashboard\'s publish refused by the lock: the stop names the dashboard and the app and gives the one instruction, and the same command run again publishes both', { timeout: 240000 }, async () => {
  const spec = { ...SPEC, dashboards: [{ name: 'Overview', tiles: [{ type: 'list', view: 'All Logs', name: 'Logs' }] }] };
  const DASHBOARD = '<dashboards><dashboard>G</dashboard></dashboards>';
  const healthy = environment();
  const start = healthy.arm();
  assert.equal((await build(healthy, true, spec)).ok, true);
  const at = publishesSince(healthy, start).map((r) => scopes(r.xml)).indexOf(DASHBOARD);

  const env = environment();
  let from = env.arm({ at, answer: async () => LOCKED() });
  const { halt } = await build(env, true, spec);
  assert.equal(scopes(publishesSince(env, from).find((r) => r.faulted).xml), DASHBOARD);
  assert.ok(halt, 'the build stops');
  assert.match(halt.message, /^app-shell failed: the app was not written or published: it goes live only after dashboard "Overview" \(its publish was refused by the customization lock, HTTP 429, and was not sent again\)\. Everything saved stays saved; that dashboard and the app are not published\. /);
  assert.ok(halt.message.endsWith(RUN_AGAIN), halt.message);
  assert.doesNotMatch(halt.message, OTHER_ADVICE);
  from = env.arm();
  const done = await build(env, true, spec);
  assert.equal(done.ok, true, done.halt && done.halt.message);
  const published = publishesSince(env, from).map((r) => scopes(r.xml));
  assert.ok(published.includes(DASHBOARD) && published.some((xml) => xml.includes(APP)), published.join(' | '));
  assert.deepEqual([env.org.find('systemforms', (row) => row.name === 'Overview').length, env.org.find('appmodules', () => true).length], [1, 1]);
});

test('an unchanged rebuild looks for no recorded view or chart', { timeout: 240000 }, async () => {
  const env = environment();
  assert.equal((await build(env, true)).ok, true);
  const from = env.arm();
  assert.equal((await build(env, true)).ok, true);
  assert.deepEqual(recordedReads(env, from), []);
});

// ---- A chart whose table only its own publish makes live ---------------------------------------------------------------------------
// The kinds table has a chart, and no view, form or place in the navigation, and joins a spec whose app is there, which so holds nothing of
// it: nothing but the chart asks for its publish.
const chartOnly = (description) => ({
  ...SPEC,
  entities: [...SPEC.entities, { schemaName: 'contoso_kind1', displayName: 'Kind', pluralName: 'Kinds', enrichDefaultViews: false, primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' }, columns: [{ schemaName: 'contoso_state', displayName: 'State', type: 'Choice', options: ['A', 'B'] }] }],
  charts: [...SPEC.charts, { entity: 'contoso_kind1', name: 'Kinds by State', chartType: 'Pie', groupBy: 'contoso_state', measure: 'count', ...(description ? { description } : {}) }],
});
const KINDS = '<entity>contoso_kind1</entity>';
const chartOf = (env) => env.org.find('savedqueryvisualizations', (row) => row.name === 'Kinds by State');
const firstWith = (env, from, scope) => publishesSince(env, from).findIndex((r) => r.xml.includes(scope));

test('a chart on a table nothing else publishes: refused by the lock, the same command run again publishes it, and the next one does not', { timeout: 240000 }, async () => {
  const env = environment();
  assert.equal((await build(env, true)).ok, true);
  let from = env.arm({ at: 0, answer: async () => LOCKED() });
  assert.ok((await build(env, true, chartOnly())).halt);
  assert.ok(publishesSince(env, from)[0].xml.includes(KINDS));
  const [made] = chartOf(env);
  from = env.arm();
  const again = await build(env, true, chartOnly());
  assert.equal(again.ok, true, again.halt && again.halt.message);
  assert.notEqual(firstWith(env, from, KINDS), -1, 'the table of the chart is published');
  assert.deepEqual([env.org.unpublished(), chartOf(env).map((row) => row.savedqueryvisualizationid)], [[], [made.savedqueryvisualizationid]]);
  assert.ok(!creates(env, from).includes('savedqueryvisualizations'));
  from = env.arm();
  assert.equal((await build(env, true, chartOnly())).ok, true);
  assert.deepEqual([firstWith(env, from, KINDS), recordedReads(env, from)], [-1, []]);

  // The same for a description written on the chart that is there: it is saved, and only a publish of the table shows it.
  from = env.arm({ at: 0, answer: async () => LOCKED() });
  assert.ok((await build(env, true, chartOnly('Kinds, by state.'))).halt);
  assert.ok(publishesSince(env, from)[0].xml.includes(KINDS));
  from = env.arm();
  assert.equal((await build(env, true, chartOnly('Kinds, by state.'))).ok, true);
  assert.notEqual(firstWith(env, from, KINDS), -1, 'the description is published');
  assert.deepEqual(env.org.unpublished(), []);
  from = env.arm();
  assert.equal((await build(env, true, chartOnly('Kinds, by state.'))).ok, true);
  assert.equal(firstWith(env, from, KINDS), -1);
});

test('a chart\'s description stays owed while no answer proves its table published: the next run publishes it', { timeout: 240000 }, async () => {
  const state = { on: false };
  const { createMakerSdk } = require('../../../../../plugins/model-apps/scripts/host/sdk-bundle.js');
  const env = environment({ createMakerSdk: (options) => {
    const sdk = createMakerSdk(options);
    const real = sdk.publishArtifacts;
    // The table's own answer says that no request was made for it, as the SDK answers what it has nothing to publish for.
    sdk.publishArtifacts = async (...args) => (await real(...args)).map((r) => (state.on && r.type === 'chart' ? { ...r, shipped: false, publish: { kind: 'notApplicable' } } : r));
    return sdk;
  } });
  assert.equal((await build(env, true)).ok, true);
  assert.equal((await build(env, true, chartOnly())).ok, true);
  state.on = true;
  assert.equal((await build(env, true, chartOnly('Kinds, by state.'))).ok, true);
  state.on = false;
  let from = env.arm();
  assert.equal((await build(env, true, chartOnly('Kinds, by state.'))).ok, true);
  assert.notEqual(firstWith(env, from, KINDS), -1, 'it is still owed');
  from = env.arm();
  assert.equal((await build(env, true, chartOnly('Kinds, by state.'))).ok, true);
  assert.equal(firstWith(env, from, KINDS), -1, 'and no more once its publish was proved');
});

test('a description change the service refuses is warned about and publishes nothing; the next run writes it', { timeout: 240000 }, async () => {
  const env = environment();
  assert.equal((await build(env, true)).ok, true);
  assert.equal((await build(env, true, chartOnly())).ok, true);
  const refuse = async (where) => (/^\/savedqueryvisualizations\(/.test(where) ? { statusCode: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'no privilege' } }) } : null);
  let from = env.arm(null, null, { write: refuse });
  const r = await build(env, true, chartOnly('Kinds, by state.'));
  assert.equal(r.ok, true, r.halt && r.halt.message);
  assert.ok(env.wire.slice(from).some((w) => w.method === 'PATCH' && /^\/savedqueryvisualizations\(/.test(w.where)), 'the change was sent');
  assert.equal(firstWith(env, from, KINDS), -1, 'nothing was saved, so its table is not published');
  from = env.arm();
  assert.equal((await build(env, true, chartOnly('Kinds, by state.'))).ok, true);
  assert.notEqual(firstWith(env, from, KINDS), -1);
  assert.equal(chartOf(env)[0].description, 'Kinds, by state.');
});

test('a view an earlier run saved and never published takes a change of the spec when the build is run again', { timeout: 240000 }, async () => {
  const env = environment();
  env.arm({ at: 1, answer: async () => LOCKED() });
  assert.ok((await build(env, true)).halt);
  const [before] = env.org.find('savedqueries', (row) => row.name === 'All Logs');
  const from = env.arm();
  const grown = { ...SPEC, views: [{ ...SPEC.views[0], description: 'Every log.', columns: ['contoso_name', 'contoso_note', 'contoso_kind'] }], charts: [{ ...SPEC.charts[0], description: 'Logs, by kind.' }] };
  const again = await build(env, true, grown);
  assert.equal(again.ok, true, again.halt && again.halt.message);
  const views = env.org.find('savedqueries', (row) => row.name === 'All Logs');
  assert.deepEqual([views.map((row) => [row.savedqueryid, row.description]), env.org.find('savedqueryvisualizations', () => true).map((row) => row.description), env.org.unpublished()], [[[before.savedqueryid, 'Every log.']], ['Logs, by kind.'], []]);
  assert.match(views[0].layoutxml, /contoso_kind/);
  assert.ok(!creates(env, from).some((set) => /^savedquer/.test(set)));
});

// ---- Another maker's unpublished work of the same name -----------------------------------------------------------------------------
const bare = { ...SPEC, views: [], charts: [] };
const post = async (env, set, body) => assert.ok((await env.org.request({ method: 'POST', url: `${env.org.origin}/api/data/v9.2/${set}`, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).statusCode < 300, set);
const THEIRS = ['0a0a0a0a-0000-4000-8000-000000000001', '0a0a0a0a-0000-4000-8000-000000000002'];
const theirs = (env) => [['savedqueries', 'savedqueryid'], ['savedqueryvisualizations', 'savedqueryvisualizationid']].map(([set, key], i) => JSON.stringify(env.org.find(set, (row) => row[key] === THEIRS[i])));
async function withTheirDrafts() {
  const env = environment();
  assert.equal((await build(env, true, bare)).ok, true);
  await post(env, 'savedqueries', { savedqueryid: THEIRS[0], name: 'All Logs', description: 'Mine, not finished', returnedtypecode: 'contoso_log', querytype: 0,
    fetchxml: '<fetch version="1.0" mapping="logical"><entity name="contoso_log"><attribute name="contoso_name" /></entity></fetch>', layoutxml: '<grid name="resultset" object="1" jump="contoso_name" select="1" icon="1" preview="1"><row name="result" id="contoso_logid"><cell name="contoso_name" width="100" /></row></grid>' });
  await post(env, 'savedqueryvisualizations', { savedqueryvisualizationid: THEIRS[1], name: 'Logs by Kind', description: 'Mine, not finished', primaryentitytypecode: 'contoso_log', datadescription: '<datadefinition />', presentationdescription: '<Chart />' });
  return env;
}
// What a plain read of each view and chart answers: 404 while it was never published.
const live = (env, [view, chart, theirView, theirChart]) => Promise.all([['savedqueries', view], ['savedqueryvisualizations', chart], ['savedqueries', theirView], ['savedqueryvisualizations', theirChart]]
  .map(async ([set, id]) => (await env.org.request({ method: 'GET', url: `${env.org.origin}/api/data/v9.2/${set}(${id})`, headers: {} })).statusCode));
const ours = (env) => [env.org.find('savedqueries', (row) => row.name === 'All Logs' && row.savedqueryid !== THEIRS[0]).map((row) => row.savedqueryid), env.org.find('savedqueryvisualizations', (row) => row.name === 'Logs by Kind' && row.savedqueryvisualizationid !== THEIRS[1]).map((row) => row.savedqueryvisualizationid)];

test('another maker\'s unpublished view and chart of the same names are never edited or taken: the build makes its own, and finds those again after a stop', { timeout: 240000 }, async () => {
  const env = await withTheirDrafts();
  const before = theirs(env);
  let from = env.arm({ at: 0, answer: async () => LOCKED() });
  assert.ok((await build(env, true)).halt);
  assert.deepEqual([recordedReads(env, from), creates(env, from).filter((set) => /^savedquer/.test(set))], [[], ['savedqueries', 'savedqueryvisualizations']]);
  assert.deepEqual(theirs(env), before);
  const mine = ours(env);
  assert.deepEqual(mine.map((ids) => ids.length), [1, 1]);
  const ids = [mine[0][0], mine[1][0], ...THEIRS];
  assert.deepEqual(await live(env, ids), [404, 404, 404, 404], 'nothing was published');
  // The run again takes the rows the stopped one recorded, by their ids, and writes nothing on the others or their place in the solution.
  from = env.arm();
  const again = await build(env, true);
  assert.equal(again.ok, true, again.halt && again.halt.message);
  assert.deepEqual([ours(env), creates(env, from).filter((set) => /^savedquer/.test(set)), recordedReads(env, from).length], [mine, [], 2]);
  // Publishing the table makes every saved row of it live, theirs too, as it always has; the row itself is as they left it.
  assert.deepEqual([await live(env, ids), env.org.unpublished()], [[200, 200, 200, 200], []]);
  const content = (rows) => rows.map((row) => row.replace(/"versionnumber":\d+/, ''));
  assert.deepEqual(content(theirs(env)), content(before));
  assert.deepEqual(env.wire.slice(from).filter((r) => r.method !== 'GET' && THEIRS.some((id) => r.where.includes(id))), []);
  assert.deepEqual(env.org.find('solutioncomponents', (row) => THEIRS.includes(row.objectid)), []);
});

// ---- What the lookups may answer ---------------------------------------------------------------------------------------------------
test('a recorded view or chart that cannot be read is not created again; one that is gone, managed, on another table or renamed is not taken', { timeout: 480000 }, async () => {
  const refused = async () => ({ statusCode: 403, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040220', message: 'no privilege' } }) });
  const gone = async () => ({ statusCode: 404, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80040217', message: 'Does Not Exist' } }) });
  const changed = (change) => async (req, forward) => { const res = await forward(req); return { ...res, body: JSON.stringify({ ...JSON.parse(res.body), ...change }) }; };
  const names = /^\/(savedqueries|savedqueryvisualizations)\?.*name eq '(All Logs|Logs by Kind)'/;
  for (const [what, match, answer, code] of [
    ['its lookup by name refused', names, refused, null],
    ['refused', RECORDED, refused, 'SAVED_ARTIFACT_UNREAD'],
    ['a 404 that does not say it is gone', RECORDED, async () => ({ statusCode: 404, headers: {}, body: '' }), 'SAVED_ARTIFACT_UNREAD'],
    ['a row without its id', RECORDED, changed({ savedqueryid: undefined, savedqueryvisualizationid: undefined }), 'SAVED_ARTIFACT_UNREAD'],
    ['a row in a state no version of the service documents', RECORDED, changed({ componentstate: 99 }), 'SAVED_ARTIFACT_UNREAD'],
    ['a row that does not say its state', RECORDED, changed({ componentstate: undefined }), 'SAVED_ARTIFACT_UNREAD'],
    ['gone', RECORDED, gone],
    ['deleted', RECORDED, changed({ componentstate: 3 })],
    ['managed', RECORDED, changed({ ismanaged: true })],
    ['on another table', RECORDED, changed({ returnedtypecode: 'contact', primaryentitytypecode: 'contact' })],
    ['renamed', RECORDED, changed({ name: 'Renamed' })],
  ]) {
    for (const [set, spec] of [['savedqueries', { ...SPEC, charts: [] }], ['savedqueryvisualizations', { ...SPEC, views: [] }]]) {
      const env = environment();
      env.arm({ at: 1, answer: async () => LOCKED() });
      assert.ok((await build(env, true, spec)).halt, what);
      const from = env.arm(null, async (where, req, forward) => (match.test(where) && where.includes(set) ? answer(req, forward) : null), { early: true });
      const r = await build(env, true, spec);
      const sent = creates(env, from).filter((name) => name === set).length;
      if (code === undefined) assert.equal(sent, 1, `${what}: the build makes its own ${set}`);
      else {
        assert.ok(r.halt, `${what}: ${set}`);
        if (code) assert.equal(r.halt.code, code, r.halt.message);
        assert.equal(sent, 0, `${what}: ${set}`);
      }
    }
  }
});
