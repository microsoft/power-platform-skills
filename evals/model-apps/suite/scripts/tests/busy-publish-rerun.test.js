'use strict'; // @test area=build layer=root kind=behaviour
// A publish the customization lock refused (a solution import or another publish was running: HTTP 429, code 0x80071151) stops the build. The
// same command run again once the lock is gone publishes what is owed and finishes the app, and creates nothing a second time - not even a
// view or chart the stopped run saved and no publish made visible, which the SDK's lookup by name does not see
// (engine/managed/named-artifacts.js). Over the REAL vendored SDK, the plugin's HTTP client and the stateful fake environment.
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
// The other instructions a stop on a publish may give, none of which holds for one the lock refused.
const OTHER_ADVICE = /repair and rerun|fetch the app|reconcile it before/i;
const TABLE = '<entities><entity>contoso_log</entity></entities>';
const APP = '<appmodules><appmodule>G</appmodule></appmodules>';

async function build(env, publish, spec = SPEC) {
  try { return (await env.harness.build(spec, { publish, verify: false, sleep: async () => {} })).result; } catch (halt) { return { halt }; }
}
const idsIn = (env) => Object.fromEntries(MADE.map((set) => [set, env.org.find(set, () => true).map((row) => JSON.stringify([row.name || row.uniquename || row.contoso_name || row.sitemapname, row.querytype, row.type])).sort()]));
const savedLookups = (env, from) => env.wire.slice(from).filter((r) => r.method === 'GET' && /\/(savedqueries|savedqueryvisualizations)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)\?.*name eq '/.test(r.where));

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
    assert.deepEqual(savedLookups(healthy, fromHealthy), [], 'a first build asks the saved layer nothing: it made the table');

    const env = environment();
    let from = env.arm({ at, answer: async () => LOCKED() });
    const { halt } = await build(env, publish);
    const sent = publishesSince(env, from).map((r) => scopes(r.xml));
    assert.equal(sent[at], refused, sent.join(' | '));
    assert.ok(halt, 'the build stops');
    assert.equal(halt.retry, 'never', 'and is not run again by itself');
    assert.ok(halt.message.endsWith(refused === APP
      ? `app-shell failed: the publish of the app was refused by the customization lock (HTTP 429) and was not sent again, and the build stopped. Everything saved before it stays saved; the app is not published. ${RUN_AGAIN}`
      : `Everything saved before that publish stays saved; count what it was to publish as not published. ${RUN_AGAIN}`), halt.message);
    assert.doesNotMatch(halt.message, OTHER_ADVICE);
    assert.equal(env.org.find('appmodules', () => true).length, appThere ? 1 : 0);

    from = env.arm();
    const again = await build(env, publish);
    assert.equal(again.ok, true, again.halt && again.halt.message);
    const published = publishesSince(env, from).map((r) => scopes(r.xml));
    for (const scope of [TABLE, APP]) if (refused.includes(scope)) assert.ok(published.some((xml) => xml.includes(scope)), `${scope} is published: ${published.join(' | ')}`);
    assert.deepEqual(env.org.unpublished().filter((row) => /^savedqueries /.test(row)), healthy.org.unpublished().filter((row) => /^savedqueries /.test(row)));
    if (publish) assert.deepEqual(env.org.unpublished(), [], 'nothing is left unpublished');
    assert.deepEqual(idsIn(env), idsIn(healthy), 'one of everything, as a build that met no lock leaves');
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

test('an unchanged rebuild asks the saved layer nothing, and two saved views of one name stop the build before it makes a third', { timeout: 240000 }, async () => {
  const env = environment();
  assert.equal((await build(env, true)).ok, true);
  const from = env.arm();
  assert.equal((await build(env, true)).ok, true);
  assert.deepEqual(savedLookups(env, from), []);

  const { findNamedArtifact } = require('../../../../../plugins/model-apps/engine/managed/named-artifacts.js');
  const asked = [];
  const sdk = (layer, answers) => ({ withTransport: (wrap) => { wrap({ get: async (url) => { asked.push(url); return {}; } }).get('/api/data/v9.0/savedqueries?$select=savedqueryid'); return sdk('saved', answers); }, findArtifact: async () => answers[layer]() });
  const twice = () => { throw Object.assign(new Error('Found 2 view rows'), { code: 'AMBIGUOUS_ARTIFACT' }); };
  await assert.rejects(findNamedArtifact(sdk('published', { published: () => null, saved: twice }), 'view', { name: 'All Logs', entity: 'contoso_log' }), { code: 'AMBIGUOUS_ARTIFACT' });
  assert.deepEqual(asked, ['/api/data/v9.0/savedqueries/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=savedqueryid']);
  assert.equal(await findNamedArtifact(sdk('published', { published: () => null, saved: twice }), 'view', { name: 'All Logs', entity: 'contoso_log' }, { madeHere: true }), null);
});