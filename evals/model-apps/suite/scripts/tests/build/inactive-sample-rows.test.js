'use strict'; // @test area=build layer=entry kind=behaviour
// Sample rows whose status reason belongs to the Inactive state (engine/features/tables/inactive-sample-rows.js). Dataverse refuses to add such a row, and
// said so only once the solution, the tables and their columns were there. A build that has to add one now stops before its first write. A row that is
// there already, or left out, is not sent, and goes on building as it did.
const { PLUGIN_ROOT } = require('../helpers/plugin-root.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { makeTempDir } = require('../helpers/temp-dirs.js');
const { withStderrLines } = require('../helpers/stderr-lines.js');
const { createLifecycleOrg } = require('../helpers/fake-lifecycle-org.js');
const { createLifecycleHarness } = require('../helpers/lifecycle-harness.js');

const { validateAppSpec } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'app-spec.js'));
const { createMakerSdk, createNodeWorkspaceStorage } = require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-bundle.js'));
const { provisionEntities } = require(path.join(PLUGIN_ROOT, 'scripts', 'provision-entities.js'));

const TIMEOUT = { timeout: 240000 };
const spec = (rows, more = {}) => ({
  schemaVersion: 2,
  solution: { uniqueName: 'contoso', displayName: 'Contoso', publisherPrefix: 'contoso' },
  app: { name: 'Orders' },
  entities: [{
    schemaName: 'contoso_order', displayName: 'Order', pluralName: 'Orders', primaryAttribute: { schemaName: 'contoso_name', displayName: 'Name' },
    columns: [{ schemaName: 'contoso_note', displayName: 'Note', type: 'Text', maxLength: 50 }],
    statusReasons: [{ label: 'In Review', state: 'Active' }, { label: 'Shipped', state: 'Inactive' }], ...more,
  }],
  views: [{ entity: 'contoso_order', name: 'All Orders', columns: ['contoso_name'] }],
  ...(rows ? { sampleData: { contoso_order: rows } } : {}),
  appShell: { areas: [{ label: 'Work', groups: [{ label: 'Records', subAreas: [{ entity: 'contoso_order', title: 'Orders' }] }] }] },
});
const ACTIVE = { contoso_name: 'A', statusReason: 'In Review' };
const SHIPPED = { contoso_name: 'B', statusReason: 'Shipped' };
const FINDING = "sampleData['contoso_order'][1]: the status reason 'Shipped' is one of the Inactive state, and Dataverse refuses to add a row in that state.";

const isInsert = (line) => line.includes('CreateMultiple');
const TABLE_READ = "GET /EntityDefinitions(LogicalName='contoso_order')?$select=LogicalName,EntitySetName,PrimaryIdAttribute";
const ownReads = (sent) => sent.filter((l) => l === TABLE_READ || l === `${TABLE_READ},TableType` || /^GET \/contoso_orders\?/.test(l));

// One environment over a run of builds. It refuses an inactive row as Dataverse does (live).
function environment() {
  const org = createLifecycleOrg();
  let sent = [];
  let intercept = () => null;
  const request = async (req) => {
    const u = new URL(req.url);
    sent.push(`${req.method} ${decodeURIComponent(u.pathname + u.search).replace(/^\/api\/data\/v9\.\d/, '')}`);
    if (/CreateMultiple$/.test(u.pathname) && JSON.parse(req.body).Targets.some((row) => row.statecode === 1)) {
      return { statusCode: 400, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80048408', message: '100000001 is not a valid status code for state code contoso_orderState.Active on contoso_order.' } }) };
    }
    const answer = intercept(req) || await org.request(req);
    // The shared fake words a missing table in its own way; this is Dataverse's (live).
    const read = req.method === 'GET' && answer.statusCode === 404 && /^\/api\/data\/v9\.\d\/EntityDefinitions\(LogicalName='(\w+)'\)$/.exec(decodeURIComponent(u.pathname));
    return read && /0x80040217/.test(answer.body) ? { statusCode: 404, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80060888', message: `EntityMetadata With Id = LogicalName='${read[1]}' does not exist.` } }) } : answer;  };
  const harness = createLifecycleHarness({ ...org, request }, makeTempDir('inactive-rows-'));
  const outcome = async (run, answer = () => null) => {
    sent = [];
    intercept = answer;
    const out = await withStderrLines([], run).catch((thrown) => ({ thrown }));
    return { ...out, ok: Boolean(out.result && out.result.ok), sent, writes: sent.filter((l) => !l.startsWith('GET ')), said: String((out.thrown && out.thrown.message) || '') };
  };
  const build = (s, options = {}, answer) => outcome(() => harness.build(s, { verify: false, sleep: async () => {}, ...options }), answer);
  // The provision-entities command's own function, over the same environment.
  const provision = ({ solution, entities, sampleData }) => outcome(async () => {
    const make = async (extra) => {
      const sdk = createMakerSdk({ workspaceStorage: createNodeWorkspaceStorage(makeTempDir('inactive-rows-sdk-')), instanceUrl: org.origin, httpClient: require(path.join(PLUGIN_ROOT, 'scripts', 'host', 'sdk-http-client.js')).createAzHttpClient(org.origin, { getToken: () => 'test-token', request, sleep: async () => {} }), ...extra });
      await sdk.initWorkspace();
      return sdk;
    };
    const deps = { sdk: await make({ solutionUniqueName: solution.uniqueName }), provision: await make({}) };
    return { result: await provisionEntities({ solution, entities, relationships: [], sampleData }, { apply: true, sampleData: true }, deps) };
  });
  const add = async (row) => assert.equal((await org.request({ method: 'POST', url: `${org.origin}/api/data/v9.2/contoso_orders`, headers: { 'content-type': 'application/json' }, body: JSON.stringify(row) })).statusCode, 204);
  return { build, provision, add, rows: () => org.find('contoso_orders', () => true).map((row) => row.contoso_name) };
}
const refusedBeforeAnyWrite = (r, words = FINDING) => {
  assert.equal(r.ok, false);
  assert.deepEqual(r.writes, [], 'nothing is written');
  assert.ok(r.said && r.said.includes(words) && r.said.includes('Nothing was written.'), r.said);
};

test('a first build with a row of an inactive status reason stops before its first write, after one read', TIMEOUT, async () => {
  const env = environment();
  const r = await env.build(spec([ACTIVE, SHIPPED, { ...SHIPPED, contoso_name: 'C' }]));
  refusedBeforeAnyWrite(r);
  assert.match(r.said, /Give it an Active status reason or none, and deactivate the row in the app after the build\. The same goes for row 2\./);
  assert.deepEqual(ownReads(r.sent), [TABLE_READ + ',TableType']);
  assert.equal(r.thrown.code, 'SAMPLE_DATA_INACTIVE_STATUS');
  // The way forward: the same spec with an active reason.
  const active = await env.build(spec([ACTIVE, { ...SHIPPED, statusReason: 'In Review' }]));
  assert.equal(active.ok, true, active.said);
  assert.deepEqual(ownReads(active.sent.slice(0, active.sent.findIndex(isInsert))).filter((l) => l.startsWith(TABLE_READ)), [], 'no read of its own for rows that are active');
  assert.deepEqual(env.rows().sort(), ['A', 'B']);
});

test('provision-entities stops at the same row, with nothing written', TIMEOUT, async () => {
  refusedBeforeAnyWrite(await environment().provision(spec([ACTIVE, SHIPPED])));
});

test('in a table that is there, a row that is there already goes on building, and one that is missing stops the build before its first write', TIMEOUT, async () => {
  const env = environment();
  assert.equal((await env.build(spec([ACTIVE]))).ok, true);
  await env.add({ contoso_name: 'B' });
  const there = await env.build(spec([ACTIVE, SHIPPED]));
  assert.equal(there.ok, true, there.said);
  assert.deepEqual(there.sent.filter(isInsert), []);
  refusedBeforeAnyWrite(await env.build(spec([ACTIVE, { ...SHIPPED, contoso_name: 'C' }])));
});

test('rows without a key stop the build while their table is empty, and are left out as before once it has rows', TIMEOUT, async () => {
  const env = environment();
  const rows = [{ contoso_note: 'first' }, { contoso_note: 'second', statusReason: 'Shipped' }];
  assert.equal((await env.build(spec())).ok, true);
  refusedBeforeAnyWrite(await env.build(spec(rows)));
  await env.add({ contoso_note: 'first' });
  const left = await env.build(spec(rows));
  assert.equal(left.ok, true, left.said);
  assert.deepEqual(left.sent.filter(isInsert), []);
});

test('what cannot be read stops nothing: the build goes on as it did', TIMEOUT, async () => {
  const env = environment();
  assert.equal((await env.build(spec([ACTIVE]))).ok, true);
  await env.add({ contoso_name: 'B' });
  for (const [status, answer] of [[403, { statusCode: 403, headers: {}, body: '{}' }], ['a 200 that is no list', { statusCode: 200, headers: {}, body: '{}' }]]) {
    let refused = false;
    const r = await env.build(spec([ACTIVE, SHIPPED]), {}, (req) => (!refused && /\/contoso_orders\?/.test(req.url) ? (refused = true, answer) : null));
    assert.equal(refused, true);
    assert.equal(r.ok, true, `${status}: ${r.said}`);
  }
});

// Only Dataverse's own word that there is no such table says that the run makes it. A proxy's page, or the same code for another reason, says nothing.
const page404 = { statusCode: 404, headers: { 'content-type': 'text/html' }, body: '<html><body>Not found</body></html>' };
const segment404 = { statusCode: 404, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ error: { code: '0x80060888', message: "Resource not found for the segment 'EntityDefinitions'." } }) };
test('a 404 that does not say that the table is not there stops nothing, with a key and without one', TIMEOUT, async () => {
  for (const [what, rows, first] of [['with a key', [ACTIVE, SHIPPED], { contoso_name: 'B' }], ['without a key', [{ contoso_note: 'x', statusReason: 'Shipped' }], { contoso_note: 'x' }]]) {
    const env = environment();
    assert.equal((await env.build(spec())).ok, true);
    if (what === 'with a key') await env.add({ contoso_name: 'A' });
    await env.add(first);
    for (const answer of [page404, segment404]) {
      let asked = 0;
      const r = await env.build(spec(rows), {}, (req) => (/EntityDefinitions\(LogicalName='contoso_order'\)\?\$select=LogicalName,EntitySetName,PrimaryIdAttribute/.test(decodeURIComponent(req.url)) && !asked ? (asked += 1, answer) : null));
      assert.equal(asked, 1, what);
      assert.equal(r.ok, true, `${what}: ${r.said}`);
      assert.deepEqual(r.sent.filter(isInsert), []);
    }
  }
});

test('a table whose rows are read only in part is not taken for an empty one: its rows without a key are left out, as before', TIMEOUT, async () => {
  const env = environment();
  assert.equal((await env.build(spec())).ok, true);
  const partial = { statusCode: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ '@odata.count': 0, value: [], '@Microsoft.Dynamics.CRM.morerecords': true }) };
  const uncounted = { ...partial, body: JSON.stringify({ value: [] }) };
  for (const answer of [partial, uncounted]) {
    const r = await env.build(spec([{ contoso_note: 'x', statusReason: 'Shipped' }]), {}, (req) => (req.method === 'GET' && /\/contoso_orders\?/.test(req.url) ? answer : null));
    assert.equal(r.ok, true, r.said);
    assert.deepEqual(r.sent.filter(isInsert), []);
  }
});

// What the guide promises, and no more: rows found by a key on a column the spec does not declare are not looked up here.
test('rows with a text key the spec does not declare are not looked up in a table that is there: Dataverse refuses them, as the guide says', TIMEOUT, async () => {
  const env = environment();
  const code = { schemaName: 'contoso_code', displayName: 'Code', type: 'Text', maxLength: 20 };
  const keyed = (declared) => {
    const s = spec(declared ? undefined : [{ contoso_code: 'c1', contoso_name: 'B', statusReason: 'Shipped' }], { alternateKeys: [{ schemaName: 'contoso_codekey', displayName: 'Code', columns: ['contoso_code'] }] });
    if (declared) s.entities[0].columns.push(code);
    return s;
  };
  const made = await env.build(keyed(true));
  assert.equal(made.ok, true, made.said);
  const r = await env.build(keyed(false));
  assert.equal(r.ok, false);
  assert.equal(r.sent.filter(isInsert).length, 1);
  assert.match(r.said, /is not a valid status code/);
  const guide = require('node:fs').readFileSync(path.join(PLUGIN_ROOT, 'references', 'app-spec-schema.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(guide, /when they are found by a key on a column the spec does not declare, or when the environment does not answer, Dataverse refuses the row instead, after the tables were written/);
});

test('a build that adds no sample row asks nothing and goes on; the check of the spec warns wherever it is judged', TIMEOUT, async () => {
  const s = spec([ACTIVE, SHIPPED]);
  const warned = (options) => validateAppSpec(s, options).warnings.filter((w) => w.startsWith(FINDING));
  assert.equal(warned({ profile: 'deploy' }).length, 1);
  assert.equal(warned({ profile: 'deploy', sampleDataNotLoaded: true }).length, 1);
  assert.deepEqual(validateAppSpec(s, { profile: 'deploy' }).errors, []);
  assert.deepEqual(validateAppSpec(spec([ACTIVE]), { profile: 'deploy' }).warnings.filter((w) => w.includes('Inactive')), []);
  const r = await environment().build(s, { sampleData: false });
  assert.equal(r.ok, true, r.said);
  assert.deepEqual(ownReads(r.sent), []);
});
